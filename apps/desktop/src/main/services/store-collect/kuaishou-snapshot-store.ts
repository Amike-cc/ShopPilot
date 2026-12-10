import { randomBytes } from 'crypto'
import { getDatabase } from '../../db/database'
import {
  KUAISHOU_ADAPTER_VERSION,
  KUAISHOU_FIELDS,
  KUAISHOU_META_METRIC,
  isKuaishouValueInRange,
  kuaishouInclusiveDays,
  kuaishouMetaSchema,
  kuaishouMetricKey,
  kuaishouSourceUrlHash,
  kuaishouWriteSummarySchema,
  type KuaishouCollectPeriod,
  type KuaishouCollectPreview,
  type KuaishouMeta,
  type KuaishouMetaPeriod,
  type KuaishouPeriodType,
  type KuaishouWriteSummary
} from '@shared/kuaishou-collect'

/**
 * 快手只读采集的落库（P2.2）。
 *
 * 口径（与 docs/p2-readonly-collection-scope.md §4 一致）：
 *  - **复用 store_snapshots，不新建表**：一行一个指标，指标键带平台与口径（sales.kuaishou.7d.*）；
 *  - 金额一律**整数分**，计数整数；页面「-」写 JSON null（value_json 是 NOT NULL，所以是字符串 "null"），
 *    绝**不写 0**——0 表示"页面明确写了 0"，与"页面没给数"是两件事；
 *  - 一个周期用**一个事务**写完 5 行：7 日成功、30 日失败时，30 日的 0 行不能拖累 7 日（scope §6）；
 *  - 元数据快照 `sales.kuaishou.meta` 最后写，且**只列已提交的周期**——避免"元数据说写了两段、
 *    库里只有一段"的自相矛盾；
 *  - 周期日期范围必须是页面给的（copy 自页面），跨天数必须等于目标周期：否则该周期 0 行。
 *
 * 追溯：每条快照的 `source_run_id` 写本次采集的运行 id（`collect_*`）。这个列在库里的历史含义是
 * `task_runs.id`，但 P2.2 不虚构任务执行、也没有 task_runs 行；列**没有外键**，读取侧只把它当
 * 不透明来源标识（snapshot:list 只回传、不 join）。真正的运行上下文写在元数据快照与审计里。
 */

const SNAPSHOT_INSERT = 'INSERT INTO store_snapshots (id, store_id, metric, value_json, source_run_id, captured_at) VALUES (?,?,?,?,?,?)'
const PERIOD_DAYS: Record<KuaishouPeriodType, number> = { LAST_7_DAYS: 7, LAST_30_DAYS: 30 }

function newSnapshotId(): string {
  return 'snap_' + randomBytes(10).toString('hex')
}

function emptySummary(runId: string, reason?: string, skippedPeriods: KuaishouPeriodType[] = []): KuaishouWriteSummary {
  return kuaishouWriteSummarySchema.parse({
    runId,
    written: 0,
    metaRows: 0,
    periods: [],
    skippedPeriods,
    ...(reason ? { reason } : {})
  })
}

/**
 * 手动事务：node:sqlite 的 DatabaseSync 没有 better-sqlite3 的 `db.transaction()`，
 * 而落库逻辑必须能被单测（内存库）直接验证，所以统一用显式 BEGIN/COMMIT/ROLLBACK。
 */
function inTransaction<T>(run: () => T): T {
  const db = getDatabase()
  db.exec('BEGIN')
  try {
    const out = run()
    db.exec('COMMIT')
    return out
  } catch (error) {
    try { db.exec('ROLLBACK') } catch { /* 事务已被 SQLite 自行结束 */ }
    throw error
  }
}

/** 周期能否落库：日期必须来自页面且跨度等于目标周期；5 个字段齐全且在范围内。 */
function inspectPeriod(period: KuaishouCollectPeriod): { ok: true; nullFields: string[] } | { ok: false; reason: string } {
  const days = PERIOD_DAYS[period.periodType]
  if (!days) return { ok: false, reason: 'UNKNOWN_PERIOD' }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(period.dateStart) || !/^\d{4}-\d{2}-\d{2}$/.test(period.dateEnd)) {
    return { ok: false, reason: 'PERIOD_WITHOUT_PAGE_DATES' }
  }
  if (kuaishouInclusiveDays(period.dateStart, period.dateEnd) !== days) {
    return { ok: false, reason: 'PERIOD_DATE_RANGE_MISMATCH' }
  }
  if (period.values.length !== KUAISHOU_FIELDS.length) return { ok: false, reason: 'FIELDS_INCOMPLETE' }
  const nullFields: string[] = []
  for (const field of KUAISHOU_FIELDS) {
    const value = period.values.find(item => item.key === field.key)
    if (!value) return { ok: false, reason: 'FIELD_MISSING:' + field.key }
    if (value.status === 'VALUE' && typeof value.value !== 'number') return { ok: false, reason: 'VALUE_MISSING:' + field.key }
    const stored = value.status === 'NULL' ? null : value.value
    if (!isKuaishouValueInRange(field, stored)) return { ok: false, reason: 'VALUE_OUT_OF_RANGE:' + field.key }
    if (stored === null) nullFields.push(field.key)
  }
  return { ok: true, nullFields }
}

function insertPeriodRows(period: KuaishouCollectPeriod, storeId: string, runId: string, now: number): void {
  const db = getDatabase()
  const insert = db.prepare(SNAPSHOT_INSERT)
  for (const field of KUAISHOU_FIELDS) {
    const value = period.values.find(item => item.key === field.key)
    const stored = value && value.status === 'VALUE' ? value.value : null
    insert.run(newSnapshotId(), storeId, kuaishouMetricKey(period.periodType, field.key), JSON.stringify(stored), runId, now)
  }
}

/**
 * 把一次采集的读数写进本机快照。
 *
 * 返回的是**真实写入行数**：调用方（IPC/界面）只能按它说"写了多少"，不能按 preview 猜。
 */
export function persistKuaishouCollect(preview: KuaishouCollectPreview, runId: string, now: number = Date.now()): KuaishouWriteSummary {
  if (preview.status === 'FAILED') return emptySummary(runId, preview.reasonCode || 'COLLECT_FAILED')

  const writtenPeriods: KuaishouMetaPeriod[] = []
  const skippedPeriods: KuaishouPeriodType[] = []
  let firstSkip = ''

  for (const period of preview.periods) {
    if (writtenPeriods.some(item => item.periodType === period.periodType) || skippedPeriods.includes(period.periodType)) {
      skippedPeriods.push(period.periodType)
      firstSkip = firstSkip || 'DUPLICATE_PERIOD'
      continue
    }
    const verdict = inspectPeriod(period)
    if (!verdict.ok) {
      skippedPeriods.push(period.periodType)
      firstSkip = firstSkip || verdict.reason
      continue
    }
    try {
      inTransaction(() => insertPeriodRows(period, preview.storeId, runId, now))
    } catch {
      skippedPeriods.push(period.periodType)
      firstSkip = firstSkip || 'WRITE_FAILED'
      continue
    }
    writtenPeriods.push({
      periodType: period.periodType,
      periodStart: period.dateStart,
      periodEnd: period.dateEnd,
      criterion: period.criterion,
      fields: KUAISHOU_FIELDS.length,
      nullFields: verdict.nullFields
    })
  }

  if (!writtenPeriods.length) {
    // 跳过的是哪一段必须带出去：界面要能说「未写入：近7日（VALUE_OUT_OF_RANGE:gmv）」。
    return emptySummary(runId, firstSkip || 'NOTHING_TO_WRITE', skippedPeriods)
  }

  let metaRows = 0
  try {
    const meta: KuaishouMeta = kuaishouMetaSchema.parse({
      platform: preview.platform,
      adapterVersion: KUAISHOU_ADAPTER_VERSION,
      sourceUrlHash: kuaishouSourceUrlHash(),
      collectRunId: runId,
      collectedAt: now,
      periods: writtenPeriods
    })
    inTransaction(() => {
      getDatabase().prepare(SNAPSHOT_INSERT).run(newSnapshotId(), preview.storeId, KUAISHOU_META_METRIC, JSON.stringify(meta), runId, now)
    })
    metaRows = 1
  } catch {
    // 指标行已在库里：元数据失败只影响"这次是哪个周期/哪天"，摘要如实写 0，不回滚指标。
    metaRows = 0
  }

  return kuaishouWriteSummarySchema.parse({
    runId,
    written: writtenPeriods.length * KUAISHOU_FIELDS.length,
    metaRows,
    periods: writtenPeriods.map(item => item.periodType),
    skippedPeriods,
    ...(firstSkip ? { reason: firstSkip } : {})
  })
}

/**
 * 数据保留策略（§28 的"清理"那一半）。
 *
 * 2026-09-28 审查实测背景：这个项目里会随运行**只增不减**的对象有九类
 * （截图工件 / store_snapshots / task_runs / task_step_results / audit_logs /
 * agent_usage / agent_job_events / agent_job_results / Chromium 分区目录），
 * 而当时只有三张**最不增长**的表配了清理（proxy_checks 100 条、backups 7 份、logs 14 天）。
 * 实测 20 天 5 家店：截图 113 个文件 6.1 MB、Chromium 分区 1.5 GB（含 5 个孤儿目录）、
 * backups 目录根本不存在。按 20 店规模外推截图 ≈40 GB/年 —— 磁盘写满后 SQLite 写入
 * 会直接失败，这是**可用性**问题，不是性能问题。
 *
 * 设计口径（几条硬约束）：
 *   · **默认保守**：时间窗给 365 天、快照每店每指标留 400 条、截图按任务留最近 60 次运行。
 *     清理的目的是"不让它无限长"，不是"尽快删数据"。
 *   · **只删自己产出的东西**：截图工件是引擎写的，快照是采集写的；都不碰用户手工录入的行
 *     （`store_snapshots.source_run_id IS NULL` 的手动指标**永不删**——那是用户亲手填的数字）。
 *   · **可关**：`retention.policy.enabled = false` 即完全停用；单项也可单独关。
 *   · **留痕**：每次清理把"删了多少条/多少文件"写进审计（只写计数，不写内容）。
 *   · **不阻塞**：分步、限量（每次最多删 N 行），在启动后与定时器里跑，不与用户操作抢主线程。
 */

import { app } from 'electron'
import { existsSync, readdirSync, rmSync } from 'fs'
import { join } from 'path'
import { getDatabase } from '../db/database'
import { storeIdFromPartitionDir } from '../browser/partition-usage'
import { writeAudit } from './audit-logger'
import { logMain } from './logger'

export interface RetentionPolicy {
  enabled: boolean
  /** 每个任务保留最近多少次运行的截图工件（0 = 不按此清理） */
  artifactKeepRunsPerTask: number
  /** 每个店铺每个指标保留多少条快照（0 = 不按此清理）；手动录入的快照永不删 */
  snapshotKeepPerStoreMetric: number
  /**
   * 只读采集（`sales.kuaishou.*`）每店每指标保留多少条（0 = 不按此清理）。
   *
   * 为什么与 snapshotKeepPerStoreMetric 分开：通用快照清理只删 `source_run_id IS NOT NULL` 的行
   * （保护用户手动录入的 NULL 行），而只读采集每次运行写 5 行/指标，scope §4 定的口径是
   * 单店最多 30 次运行——比通用的 400 条紧得多，必须单独一条规则。
   */
  readonlySnapshotKeepPerStoreMetric: number
  /** 只读采集快照保留天数（0 = 不按时间清理）；默认 90 天，见 scope §4 */
  readonlySnapshotKeepDays: number
  /** 运行历史（task_runs，级联 task_step_results）保留天数（0 = 不按此清理） */
  historyKeepDays: number
  /** 审计日志保留天数（0 = 不按此清理）；合规数据，默认给到 2 年 */
  auditKeepDays: number
  /** 模型用量流水保留天数（0 = 不按此清理） */
  usageKeepDays: number
  /** 单次清理最多删除的行数（防一次事务把主线程卡住） */
  batchLimit: number
}

export const DEFAULT_RETENTION_POLICY: RetentionPolicy = {
  enabled: true,
  artifactKeepRunsPerTask: 60,
  snapshotKeepPerStoreMetric: 400,
  readonlySnapshotKeepPerStoreMetric: 30,
  readonlySnapshotKeepDays: 90,
  historyKeepDays: 365,
  auditKeepDays: 730,
  usageKeepDays: 365,
  batchLimit: 5000
}

export interface RetentionResult {
  skipped?: string
  artifactFiles: number
  snapshots: number
  readonlySnapshots: number
  runs: number
  jobEvents: number
  memoryEvents: number
  auditLogs: number
  usage: number
  orphanPartitions: number
}

/** 读取策略：`app_settings['retention.policy']` 与默认值合并（缺项/解析失败都退回默认） */
export function loadRetentionPolicy(): RetentionPolicy {
  try {
    const row = getDatabase()
      .prepare('SELECT value_json FROM app_settings WHERE key = ?')
      .get('retention.policy') as any
    if (!row) return DEFAULT_RETENTION_POLICY
    const raw = JSON.parse(row.value_json) as Partial<RetentionPolicy>
    const out = { ...DEFAULT_RETENTION_POLICY }
    for (const key of Object.keys(DEFAULT_RETENTION_POLICY) as Array<keyof RetentionPolicy>) {
      const value = raw[key]
      if (typeof value === 'boolean' && typeof out[key] === 'boolean') (out[key] as boolean) = value
      else if (typeof value === 'number' && Number.isFinite(value) && value >= 0) (out[key] as number) = Math.trunc(value)
    }
    return out
  } catch {
    return DEFAULT_RETENTION_POLICY
  }
}

/**
 * 截图工件清理：**按任务保留最近 N 次运行**的那些，其余删除文件并把列置 NULL。
 *
 * 为什么按运行次数而不是按天：任务一小时能跑好几轮，按天算的窗口在密集任务下
 * 依然会堆出几十 GB；"最近的 N 次运行"才是用户真会回看的范围。
 * 只置 NULL 不删行：步骤结果本身是运行证据，删行会让"这次运行做过什么"断档。
 */
function pruneArtifacts(policy: RetentionPolicy): number {
  if (policy.artifactKeepRunsPerTask <= 0) return 0
  const db = getDatabase()
  const rows = db.prepare(`
    SELECT r.artifact_path AS path FROM task_step_results r
    WHERE r.artifact_path IS NOT NULL
      AND r.run_id NOT IN (
        SELECT id FROM (
          SELECT id, ROW_NUMBER() OVER (PARTITION BY task_id ORDER BY rowid DESC) AS rn
          FROM task_runs
        ) WHERE rn <= ?
      )
    LIMIT ?
  `).all(policy.artifactKeepRunsPerTask, policy.batchLimit) as any[]
  if (!rows.length) return 0

  const clear = db.prepare('UPDATE task_step_results SET artifact_path = NULL, artifact_sha256 = NULL WHERE artifact_path = ?')
  // 先删盘、再开事务清列：
  //  · 旧实现把 rmSync 放进写事务，5000 个文件的磁盘 I/O 会让整个库卡在写锁上；
  //  · 旧实现即使删除失败也清空 artifact_path，文件从此没有任何行引用（永远回收不了）。
  // 现在只清"文件已不存在/删除成功"的行；失败的路径保留，下一轮维护重试。
  const removable: string[] = []
  for (const row of rows) {
    const path = String(row.path)
    try {
      if (existsSync(path)) rmSync(path, { force: true })
      removable.push(path)
    } catch { /* 被占用/权限不足：保留路径，下一轮再试 */ }
  }
  if (!removable.length) return 0
  db.transaction(() => {
    for (const path of removable) clear.run(path)
  })()
  return removable.length
}

/**
 * 快照清理：每个店铺每个指标只留最近 N 条。
 *
 * **手动录入的快照（source_run_id IS NULL）永不删** —— 那是用户亲手填的经营数字，
 * 界面专门标了"手动"徽标，删掉等于篡改用户数据。
 */
function pruneSnapshots(policy: RetentionPolicy): number {
  if (policy.snapshotKeepPerStoreMetric <= 0) return 0
  const info = getDatabase().prepare(`
    DELETE FROM store_snapshots WHERE rowid IN (
      SELECT rowid FROM (
        SELECT rowid, ROW_NUMBER() OVER (PARTITION BY store_id, metric ORDER BY rowid DESC) AS rn
        FROM store_snapshots
        WHERE source_run_id IS NOT NULL
      ) WHERE rn > ?
      LIMIT ?
    )
  `).run(policy.snapshotKeepPerStoreMetric, policy.batchLimit)
  return Number(info.changes) || 0
}

/**
 * 只读采集快照清理（P2.2）：scope §4 的「90 天 / 单店每指标 30 条」。
 *
 * 判定只用**指标命名空间**（`sales.kuaishou.`），不用 source_run_id：
 *  · 通用 pruneSnapshots 只删"有运行 id"的行，是为了保护用户手动录入（NULL）；只读采集的行
 *    虽然也带运行 id，但它是"每次运行 5 行/指标"的密集写入，通用阈值 400 条太宽；
 *  · 反过来，若按 `source_run_id IS NULL` 判定，会把采集行误认成手动录入而永不清理。
 * 所以用本次采集独占的指标前缀判定「这是我们写的东西」，删除才安全。
 * 排序用 rowid DESC（与 pruneSnapshots 一致）：同一毫秒写入的多行也有稳定先后。
 */
function pruneReadonlyCollectSnapshots(policy: RetentionPolicy): number {
  const keep = Math.max(0, policy.readonlySnapshotKeepPerStoreMetric)
  const days = Math.max(0, policy.readonlySnapshotKeepDays)
  if (keep <= 0 && days <= 0) return 0
  const cutoff = days > 0 ? Date.now() - days * 86400000 : 0
  const conditions: string[] = []
  const params: number[] = []
  if (keep > 0) { conditions.push('rn > ?'); params.push(keep) }
  if (cutoff > 0) { conditions.push('captured_at < ?'); params.push(cutoff) }
  const info = getDatabase().prepare(`
    DELETE FROM store_snapshots WHERE rowid IN (
      SELECT rowid FROM (
        SELECT rowid, captured_at, ROW_NUMBER() OVER (PARTITION BY store_id, metric ORDER BY rowid DESC) AS rn
        FROM store_snapshots
        WHERE metric LIKE 'sales.kuaishou.%'
      ) WHERE ${conditions.join(' OR ')}
      LIMIT ?
    )
  `).run(...params, policy.batchLimit)
  return Number(info.changes) || 0
}

/** 按时间窗清理一张表（时间列名与上限都由调用方给，避免拼错列静默失效） */
function pruneByAge(table: string, timeColumn: string, days: number, batchLimit: number): number {
  if (days <= 0) return 0
  const cutoff = Date.now() - days * 86400000
  const info = getDatabase().prepare(`
    DELETE FROM ${table} WHERE rowid IN (
      SELECT rowid FROM ${table} WHERE ${timeColumn} < ? LIMIT ?
    )
  `).run(cutoff, batchLimit)
  return Number(info.changes) || 0
}

/**
 * 孤儿 Chromium 分区目录清理。
 *
 * 实测：删掉店铺后 `Partitions/store_store_<id>` 不会被删（`clearStorageData` 不清 HTTP 磁盘缓存），
 * 本机已经积了 5 个孤儿目录。判定只看库里的店铺表：没有被任何店铺引用的分区目录即为孤儿。
 * 调度：随维护循环执行（启动后 ~90s 首拍 + 每 6 小时一次；B8，2026-10-15 审查修正——
 * 旧注释声称"仅启动时执行一次"，与实际调度不符）。删不掉（文件被占用）就跳过，下次再试；
 * 这是"删自己产出的东西"，任何时刻判定都成立。
 */
export function pruneOrphanStorePartitions(): number {
  try {
    const partRoot = join(app.getPath('userData'), 'Partitions')
    if (!existsSync(partRoot)) return 0
    const known = new Set(
      (getDatabase().prepare('SELECT id FROM stores').all() as any[]).map(r => String(r.id))
    )
    let removed = 0
    for (const name of readdirSync(partRoot)) {
      const storeId = storeIdFromPartitionDir(name)
      if (!storeId) continue
      // storeIdFromPartitionDir 已剥掉一个 `store_` 前缀：目录 store_store_<hex> → store_<hex>，
      // 与库里的 stores.id 同口径。比较的必须是这个完整 ID（2026-11-29 审查的 P0）。
      if (known.has(storeId)) continue
      try {
        rmSync(join(partRoot, name), { recursive: true, force: true })
        removed++
      } catch { /* 被占用就留到下次启动再试 */ }
    }
    return removed
  } catch {
    return 0
  }
}

let running = false

/**
 * 执行一轮保留策略。启动后调一次 + 每 6 小时一次（与自动备份同一个定时器）。
 * 失败不抛给调用方（清理失败不该影响使用），错误落审计便于排查。
 */
export function runRetention(): RetentionResult {
  const empty: RetentionResult = {
    artifactFiles: 0, snapshots: 0, readonlySnapshots: 0, runs: 0, jobEvents: 0, memoryEvents: 0,
    auditLogs: 0, usage: 0, orphanPartitions: 0
  }
  if (running) return { ...empty, skipped: 'running' }
  const policy = loadRetentionPolicy()
  if (!policy.enabled) return { ...empty, skipped: 'disabled' }

  running = true
  const result: RetentionResult = { ...empty }
  /**
   * 单步失败只跳过该步：旧实现里任何一张表报错（例如列名写错）都会被外层 catch 接住，
   * 导致**其后所有表**永远不清理。现在每一步独立兜底，错误进日志但不拖累后续。
   */
  const step = <T>(label: string, fn: () => T, fallback: T): T => {
    try { return fn() } catch (error: any) {
      try { logMain('warn', `[retention] ${label} 清理失败（跳过本项）：${String(error?.message || error).slice(0, 200)}`) } catch { /* ignore */ }
      return fallback
    }
  }
  try {
    result.orphanPartitions = step('孤儿分区', () => pruneOrphanStorePartitions(), 0)
    result.artifactFiles = step('截图工件', () => pruneArtifacts(policy), 0)
    result.snapshots = step('快照', () => pruneSnapshots(policy), 0)
    result.readonlySnapshots = step('只读采集快照', () => pruneReadonlyCollectSnapshots(policy), 0)
    // task_runs 没有 created_at（只有 started_at）。列名写错时 SQL 抛错，外层 catch 会把
    // **后面所有表**的清理一起跳过——2026-11-29 审查实测：审计日志/用量/销售证据从未被清理。
    result.runs = step('任务运行记录', () => pruneByAge('task_runs', 'started_at', policy.historyKeepDays, policy.batchLimit), 0)
    result.jobEvents = step('Agent Job 事件', () => pruneByAge('agent_job_events', 'created_at', policy.historyKeepDays, policy.batchLimit), 0)
    result.memoryEvents = step('Agent 记忆事件', () => pruneByAge('agent_memory_events', 'created_at', policy.historyKeepDays, policy.batchLimit), 0)
    result.usage = step('模型用量', () => pruneByAge('agent_usage', 'created_at', policy.usageKeepDays, policy.batchLimit), 0)
    result.auditLogs = step('审计日志', () => pruneByAge('audit_logs', 'created_at', policy.auditKeepDays, policy.batchLimit), 0)

    const total = result.artifactFiles + result.snapshots + result.readonlySnapshots + result.runs + result.jobEvents +
      result.memoryEvents + result.auditLogs + result.usage + result.orphanPartitions
    if (total > 0) {
      writeAudit('retention.prune', 'success', { requestId: JSON.stringify(result) })
    }
    return result
  } catch (error: any) {
    try {
      writeAudit('retention.prune', 'failure', { requestId: JSON.stringify({ message: String(error?.message || error).slice(0, 200) }) })
    } catch { /* 审计写失败也不能抛 */ }
    return result
  } finally {
    running = false
  }
}

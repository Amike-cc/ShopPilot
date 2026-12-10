import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createRequire } from 'node:module'
import { migrations } from '../../apps/desktop/src/main/db/migrations'
import {
  KUAISHOU_ADAPTER_VERSION,
  KUAISHOU_FIELDS,
  type KuaishouCollectPeriod,
  type KuaishouCollectPreview,
  type KuaishouCollectValue,
  type KuaishouFieldKey,
  type KuaishouPeriodType
} from '@shared/kuaishou-collect'

/**
 * P2.2 落库口径（2026-12-10）。
 *
 * 这些用例钉住的是**写库边界**上不能退让的几条：
 *  · 页面「-」写 JSON null，绝不写 0；
 *  · 金额整数分、计数整数、超范围整周期不写；
 *  · 周期日期必须来自页面且跨度对得上（30 日不能被存成 7 日）；
 *  · 一个周期一个事务：7 日成功不因 30 日失败而回滚；
 *  · 元数据只列**已提交**的周期。
 */

type SqliteStatement = { all(...params: unknown[]): unknown[]; get(...params: unknown[]): unknown; run(...params: unknown[]): unknown }
type SqliteDb = { exec(sql: string): void; prepare(sql: string): SqliteStatement; close(): void }

function loadSqlite(): (new (path: string) => SqliteDb) | null {
  try {
    const require_ = createRequire(import.meta.url)
    return (require_('node:sqlite') as { DatabaseSync?: new (path: string) => SqliteDb }).DatabaseSync ?? null
  } catch {
    return null
  }
}

const DatabaseSyncCtor = loadSqlite()
const realIt = DatabaseSyncCtor ? it : it.skip
const state = vi.hoisted(() => ({ db: null as SqliteDb | null }))

vi.mock('electron', () => ({ app: { getPath: () => 'C:/tmp/shopilot-test' } }))
vi.mock('../../apps/desktop/src/main/services/logger', () => ({ logMain: vi.fn() }))
vi.mock('../../apps/desktop/src/main/db/database', () => ({ getDatabase: () => state.db }))

import { persistKuaishouCollect } from '../../apps/desktop/src/main/services/store-collect/kuaishou-snapshot-store'

const DEFAULT_VALUES: Record<KuaishouFieldKey, number | null> = {
  gmv: 123450,
  paidOrders: 7,
  units: 9,
  refundAmount: 500,
  refundOrders: null
}

function collectValue(key: KuaishouFieldKey, stored: number | null): KuaishouCollectValue {
  const field = KUAISHOU_FIELDS.find(item => item.key === key)
  if (!field) throw new Error('未知字段：' + key)
  return {
    key,
    label: field.label,
    status: stored === null ? 'NULL' : 'VALUE',
    value: stored,
    unit: field.unit,
    raw: stored === null ? '-' : String(stored)
  }
}

function buildPeriod(
  periodType: KuaishouPeriodType,
  periodStart: string,
  periodEnd: string,
  patch: Partial<Record<KuaishouFieldKey, number | null>> = {}
): KuaishouCollectPeriod {
  return {
    periodType,
    label: periodType === 'LAST_7_DAYS' ? '近7日' : '近30日',
    dateStart: periodStart,
    dateEnd: periodEnd,
    criterion: 'DATE_RANGE',
    values: KUAISHOU_FIELDS.map(field => {
      const stored = Object.prototype.hasOwnProperty.call(patch, field.key)
        ? (patch[field.key] as number | null)
        : DEFAULT_VALUES[field.key]
      return collectValue(field.key, stored)
    })
  }
}

const SEVEN = () => buildPeriod('LAST_7_DAYS', '2026-12-02', '2026-12-08')
const THIRTY = () => buildPeriod('LAST_30_DAYS', '2026-11-09', '2026-12-08')

function previewOf(periods: KuaishouCollectPeriod[], status: KuaishouCollectPreview['status'] = 'SUCCEEDED'): KuaishouCollectPreview {
  return {
    storeId: 'store_a',
    storeName: '柚子货架',
    platform: '快手小店',
    startedAt: 1,
    finishedAt: 2,
    durationMs: 1,
    status,
    reasonCode: status === 'FAILED' ? 'LOGIN_REQUIRED' : 'OK',
    message: status === 'FAILED' ? '快手登录已失效' : '两个周期均按页面日期范围确认',
    periods
  }
}

function rowsOf(sql: string, ...params: unknown[]): Array<Record<string, unknown>> {
  if (!state.db) throw new Error('测试库未初始化')
  return state.db.prepare(sql).all(...params) as Array<Record<string, unknown>>
}

beforeEach(() => {
  if (!DatabaseSyncCtor) return
  const db = new DatabaseSyncCtor(':memory:')
  state.db = db
  for (const migration of migrations) migration.up(db as never)
  db.exec('PRAGMA foreign_keys = OFF')
})

afterEach(() => {
  try { state.db?.close() } catch { /* 已关闭 */ }
  state.db = null
})

describe('快手落库：指标行', () => {
  realIt('两个周期写 10 行指标 + 1 行元数据；金额整数分、「-」是 null', () => {
    const write = persistKuaishouCollect(previewOf([SEVEN(), THIRTY()]), 'collect_run1', 1765000000000)
    expect(write).toMatchObject({ runId: 'collect_run1', written: 10, metaRows: 1, periods: ['LAST_7_DAYS', 'LAST_30_DAYS'], skippedPeriods: [] })

    const rows = rowsOf("SELECT metric, value_json, source_run_id FROM store_snapshots WHERE store_id = 'store_a' AND metric LIKE 'sales.kuaishou.7d.%'")
    expect(rows).toHaveLength(5)
    const byMetric = new Map(rows.map(row => [String(row.metric), row]))
    expect(byMetric.get('sales.kuaishou.7d.gmv_minor')?.value_json).toBe('123450')
    expect(byMetric.get('sales.kuaishou.7d.paid_orders')?.value_json).toBe('7')
    expect(byMetric.get('sales.kuaishou.7d.refund_orders')?.value_json).toBe('null')
    expect(byMetric.get('sales.kuaishou.7d.gmv_minor')?.source_run_id).toBe('collect_run1')

    const metaRow = rowsOf("SELECT value_json FROM store_snapshots WHERE metric = 'sales.kuaishou.meta'")
    expect(metaRow).toHaveLength(1)
    const meta = JSON.parse(String(metaRow[0].value_json))
    expect(meta).toMatchObject({
      platform: '快手小店',
      adapterVersion: KUAISHOU_ADAPTER_VERSION,
      collectRunId: 'collect_run1',
      periods: [
        { periodType: 'LAST_7_DAYS', periodStart: '2026-12-02', periodEnd: '2026-12-08', fields: 5, nullFields: ['refundOrders'] },
        { periodType: 'LAST_30_DAYS', periodStart: '2026-11-09', periodEnd: '2026-12-08', fields: 5, nullFields: ['refundOrders'] }
      ]
    })
    expect(JSON.stringify(meta)).not.toContain('http')
  })

  realIt('近30日没切成功（PARTIAL）时只写 7 日，元数据只列 7 日', () => {
    const write = persistKuaishouCollect(previewOf([SEVEN()], 'PARTIAL'), 'collect_run2', 1765000000000)
    expect(write).toMatchObject({ written: 5, metaRows: 1, periods: ['LAST_7_DAYS'], skippedPeriods: [] })
    expect(rowsOf("SELECT metric FROM store_snapshots WHERE metric LIKE 'sales.kuaishou.30d.%'")).toHaveLength(0)
    const meta = JSON.parse(String(rowsOf("SELECT value_json FROM store_snapshots WHERE metric = 'sales.kuaishou.meta'")[0].value_json))
    expect(meta.periods).toHaveLength(1)
    expect(meta.periods[0].periodType).toBe('LAST_7_DAYS')
  })

  realIt('采集失败时一行都不写', () => {
    const write = persistKuaishouCollect(previewOf([], 'FAILED'), 'collect_run3', 1765000000000)
    expect(write).toMatchObject({ written: 0, metaRows: 0, periods: [], reason: 'LOGIN_REQUIRED' })
    expect(rowsOf('SELECT COUNT(*) AS n FROM store_snapshots')[0].n).toBe(0)
  })

  realIt('日期跨度与周期不符的周期整段不写，另一个周期照常写', () => {
    const wrong = buildPeriod('LAST_30_DAYS', '2026-12-02', '2026-12-08')
    const write = persistKuaishouCollect(previewOf([SEVEN(), wrong]), 'collect_run4', 1765000000000)
    expect(write).toMatchObject({ written: 5, periods: ['LAST_7_DAYS'], skippedPeriods: ['LAST_30_DAYS'], reason: 'PERIOD_DATE_RANGE_MISMATCH' })
    expect(rowsOf("SELECT metric FROM store_snapshots WHERE metric LIKE 'sales.kuaishou.30d.%'")).toHaveLength(0)
  })

  realIt('不可为空的字段是「-」时整周期不写（不补 0）', () => {
    const write = persistKuaishouCollect(previewOf([buildPeriod('LAST_7_DAYS', '2026-12-02', '2026-12-08', { gmv: null })]), 'collect_run5', 1765000000000)
    expect(write).toMatchObject({ written: 0, metaRows: 0, periods: [], skippedPeriods: ['LAST_7_DAYS'], reason: 'VALUE_OUT_OF_RANGE:gmv' })
    expect(rowsOf('SELECT COUNT(*) AS n FROM store_snapshots')[0].n).toBe(0)
  })

  realIt('超出金额上限的读数整周期不写', () => {
    const write = persistKuaishouCollect(
      previewOf([buildPeriod('LAST_7_DAYS', '2026-12-02', '2026-12-08', { gmv: 10000000001 })]),
      'collect_run6',
      1765000000000
    )
    expect(write).toMatchObject({ written: 0, reason: 'VALUE_OUT_OF_RANGE:gmv' })
    expect(rowsOf('SELECT COUNT(*) AS n FROM store_snapshots')[0].n).toBe(0)
  })

  realIt('两次运行各自一组快照，不覆盖历史', () => {
    persistKuaishouCollect(previewOf([SEVEN(), THIRTY()]), 'collect_run7', 1765000000000)
    persistKuaishouCollect(previewOf([SEVEN(), THIRTY()]), 'collect_run8', 1765000600000)
    expect(rowsOf("SELECT COUNT(*) AS n FROM store_snapshots WHERE metric LIKE 'sales.kuaishou.%d.%'")[0].n).toBe(20)
    expect(rowsOf("SELECT COUNT(*) AS n FROM store_snapshots WHERE metric = 'sales.kuaishou.meta'")[0].n).toBe(2)
  })
})

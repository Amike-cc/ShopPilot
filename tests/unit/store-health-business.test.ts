import { describe, expect, it, vi } from 'vitest'
import { createRequire } from 'node:module'
import {
  STORE_HEALTH_DATA_BOUNDARY,
  storeHealthReportSchema,
  type StoreHealthReport
} from '@shared/schemas/store-health'
import { collectStoreHealth } from '../../apps/desktop/src/main/services/store-health/collector'
import { analyzeStoreHealth } from '../../apps/desktop/src/main/services/store-health/analyzer'
import { buildHealthMarkdown } from '../../apps/desktop/src/main/services/store-health/markdown'
import { buildHealthText } from '../../apps/desktop/src/main/services/store-health/service'
import { buildHealthInterpretPayload } from '../../apps/desktop/src/main/services/store-health/interpret'

/**
 * P2.3：经营数据接入体检报告（2026-12-10）。
 *
 * 钉住的边界：
 *  · 没有元数据快照（日期/判据/采集时间）时**不猜口径**，整段按未采集；
 *  · 页面「-」是 null，不写 0；超范围读数按未采集；
 *  · 超过 7 天算过期：检查变 warn + 缺口提示重新采集；
 *  · 报告、Markdown、助手摘要、AI 解读负载四处都能看到同一份数字。
 */

vi.mock('electron', () => ({ app: { getPath: () => 'C:/tmp/shopilot-test' } }))
vi.mock('../../apps/desktop/src/main/db/database', () => ({ getDatabase: () => null }))
vi.mock('../../apps/desktop/src/main/services/agent-runtime', () => ({
  chatCompleteForAgent: vi.fn(),
  getAgentContextBudget: () => ({ outputTokens: 800 })
}))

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

const NOW = Date.UTC(2026, 11, 10, 10, 0, 0)
const DAY = 24 * 60 * 60 * 1000
const STORE_ID = 'store_kuaishou'

const META_PERIODS = [
  { periodType: 'LAST_7_DAYS', periodStart: '2026-12-02', periodEnd: '2026-12-08', criterion: 'DATE_RANGE', fields: 5, nullFields: ['refundOrders'] },
  { periodType: 'LAST_30_DAYS', periodStart: '2026-11-09', periodEnd: '2026-12-08', criterion: 'DATE_RANGE', fields: 5, nullFields: ['refundOrders'] }
]

function createFixture(options: { withBusiness?: boolean; collectedAt?: number; withMeta?: boolean; gmv?: number } = {}): SqliteDb {
  const { withBusiness = true, collectedAt = NOW, withMeta = true, gmv = 123450 } = options
  if (!DatabaseSyncCtor) throw new Error('node:sqlite 不可用（Node < 22.5）')
  const db = new DatabaseSyncCtor(':memory:')
  db.exec(`
    CREATE TABLE stores (id TEXT PRIMARY KEY, name TEXT, platform TEXT, admin_url TEXT, status TEXT,
      license_name TEXT, license_no TEXT, owner TEXT, region TEXT, group_name TEXT, tags_json TEXT,
      sort_order INTEGER DEFAULT 0, last_active_at INTEGER, created_at INTEGER, updated_at INTEGER, deleted_at INTEGER);
    CREATE TABLE store_snapshots (id TEXT PRIMARY KEY, store_id TEXT, metric TEXT, value_json TEXT, source_run_id TEXT, captured_at INTEGER);
  `)
  db.prepare(`INSERT INTO stores (id, name, platform, admin_url, status, license_name, license_no, owner,
    region, group_name, tags_json, sort_order, last_active_at, created_at, updated_at, deleted_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(STORE_ID, '快手小铺', '快手小店', 'https://syt.kwaixiaodian.com', 'online', '义乌市测试商行',
      '92330783MA8G7BD311', '小美', '浙江', null, '[]', 0, NOW - 2 * DAY, NOW - 30 * DAY, NOW - DAY, null)
  if (!withBusiness) return db

  const insert = db.prepare('INSERT INTO store_snapshots (id, store_id, metric, value_json, source_run_id, captured_at) VALUES (?,?,?,?,?,?)')
  const periods: Array<[string, string]> = [['7d', 'LAST_7_DAYS'], ['30d', 'LAST_30_DAYS']]
  for (const [prefix] of periods) {
    insert.run('s-' + prefix + '-gmv', STORE_ID, 'sales.kuaishou.' + prefix + '.gmv_minor', JSON.stringify(gmv), 'collect_test', collectedAt)
    insert.run('s-' + prefix + '-orders', STORE_ID, 'sales.kuaishou.' + prefix + '.paid_orders', '7', 'collect_test', collectedAt)
    insert.run('s-' + prefix + '-units', STORE_ID, 'sales.kuaishou.' + prefix + '.units', '9', 'collect_test', collectedAt)
    insert.run('s-' + prefix + '-refund', STORE_ID, 'sales.kuaishou.' + prefix + '.refund_minor', '500', 'collect_test', collectedAt)
    insert.run('s-' + prefix + '-refund-orders', STORE_ID, 'sales.kuaishou.' + prefix + '.refund_orders', 'null', 'collect_test', collectedAt)
  }
  if (withMeta) {
    const meta = {
      platform: '快手小店',
      adapterVersion: 'p2.2.1',
      sourceUrlHash: 'fnv1a-43eabc27',
      collectRunId: 'collect_test',
      collectedAt,
      periods: META_PERIODS
    }
    insert.run('s-meta', STORE_ID, 'sales.kuaishou.meta', JSON.stringify(meta), 'collect_test', collectedAt)
  }
  return db
}

function analyze(db: SqliteDb) {
  const { collected, toolIds } = collectStoreHealth(db as never, NOW)
  return { analysis: analyzeStoreHealth(collected, NOW), toolIds }
}

function reportOf(analysis: ReturnType<typeof analyzeStoreHealth>, toolIds: string[]): StoreHealthReport {
  return storeHealthReportSchema.parse({
    id: 'health_test',
    generatedAt: NOW,
    durationMs: 1,
    scope: 'all',
    storeCount: 1,
    activeStoreCount: analysis.stores.length,
    ...analysis,
    toolIds,
    dataBoundary: STORE_HEALTH_DATA_BOUNDARY
  })
}

describe('经营数据接入体检（P2.3）', () => {
  realIt('有快照时给出两段页面日期与数值，「-」保持 null', () => {
    const db = createFixture()
    try {
      const { analysis, toolIds } = analyze(db)
      expect(toolIds).toContain('store_business')
      const store = analysis.stores[0]
      expect(store.business?.periods).toHaveLength(2)
      expect(store.business?.periods[0]).toMatchObject({ periodType: 'LAST_7_DAYS', periodStart: '2026-12-02', periodEnd: '2026-12-08' })
      const values = store.business?.periods[0].values || []
      expect(values.find(item => item.key === 'gmv')).toMatchObject({ status: 'VALUE', value: 123450, unit: 'MINOR_CNY' })
      expect(values.find(item => item.key === 'paidOrders')).toMatchObject({ status: 'VALUE', value: 7, unit: 'COUNT' })
      expect(values.find(item => item.key === 'refundOrders')).toMatchObject({ status: 'NULL', value: null })
      expect(store.business?.ageDays).toBe(0)
      expect(store.business?.stale).toBe(false)
      const check = store.checks.find(item => item.id === 'business')
      expect(check?.level).toBe('ok')
      expect(check?.detail).toContain('今天采集')
      expect(analysis.gaps.some(gap => gap.id.includes('business_missing'))).toBe(false)
    } finally { db.close() }
  })

  realIt('超过 7 天变 warn 并提示重新采集', () => {
    const db = createFixture({ collectedAt: NOW - 20 * DAY })
    try {
      const { analysis } = analyze(db)
      const store = analysis.stores[0]
      expect(store.business?.ageDays).toBe(20)
      expect(store.business?.stale).toBe(true)
      expect(store.checks.find(item => item.id === 'business')?.level).toBe('warn')
      const gap = analysis.gaps.find(item => item.dimension === 'business')
      expect(gap?.label).toContain('已过期')
      expect(gap?.suggestedAction).toContain('重新采集')
    } finally { db.close() }
  })

  realIt('没有快照就是未采集，并给快手店一条可执行的缺口', () => {
    const db = createFixture({ withBusiness: false })
    try {
      const { analysis } = analyze(db)
      const store = analysis.stores[0]
      expect(store.business).toBeNull()
      expect(store.checks.find(item => item.id === 'business')).toMatchObject({ level: 'unknown', detail: '未采集' })
      const gap = analysis.gaps.find(item => item.id === `gap_business_missing:${STORE_ID}`)
      expect(gap?.suggestedAction).toContain('采集经营数据')
    } finally { db.close() }
  })

  realIt('只有数值没有元数据时不猜口径（整段不回退）', () => {
    const db = createFixture({ withMeta: false })
    try {
      const { analysis } = analyze(db)
      expect(analysis.stores[0].business).toBeNull()
      expect(analysis.stores[0].checks.find(item => item.id === 'business')?.level).toBe('unknown')
    } finally { db.close() }
  })

  realIt('超范围的读数按未采集，不落成 0 或大数', () => {
    const db = createFixture({ gmv: 10000000001 })
    try {
      const { analysis } = analyze(db)
      const gmv = analysis.stores[0].business?.periods[0].values.find(item => item.key === 'gmv')
      expect(gmv).toMatchObject({ status: 'NULL', value: null })
    } finally { db.close() }
  })

  realIt('报告、Markdown、助手摘要与 AI 解读负载口径一致', () => {
    const db = createFixture()
    try {
      const { analysis, toolIds } = analyze(db)
      const report = reportOf(analysis, toolIds)
      expect(report.stores[0].business?.periods).toHaveLength(2)

      const markdown = buildHealthMarkdown(report)
      expect(markdown).toContain('## 经营数据（只读采集）')
      expect(markdown).toContain('2026-12-02～2026-12-08')
      expect(markdown).toContain('¥1234.50')
      expect(markdown).toContain('未采集')

      const text = buildHealthText(report)
      expect(text).toContain('经营数据（只读采集）：')
      expect(text).toContain('近7日 成交 ¥1234.50 / 7 单 / 退款 ¥5.00 / 退款单未采集')

      const payload = buildHealthInterpretPayload(report)
      expect(payload.businessSummary?.[0]).toContain('2026-12-02～2026-12-08')
      expect(payload.businessSummary?.[0]).toContain('¥1234.50')
      expect(payload.businessSummary?.[0]).toContain('采集')
      expect(payload.business).toHaveLength(1)
      expect(payload.business[0]).toMatchObject({ store: '快手小铺', ageDays: 0, stale: false })
      expect(payload.business[0].periods[0].values.find(item => item.label === '成交金额')).toMatchObject({ value: 123450, unit: 'MINOR_CNY' })
    } finally { db.close() }
  })
})

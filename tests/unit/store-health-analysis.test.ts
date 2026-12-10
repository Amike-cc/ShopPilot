import { describe, expect, it } from 'vitest'
import { createRequire } from 'node:module'
import type Database from 'better-sqlite3'
import { collectStoreHealth } from '../../apps/desktop/src/main/services/store-health/collector'
import { analyzeStoreHealth } from '../../apps/desktop/src/main/services/store-health/analyzer'

// better-sqlite3 在本仓库按 Electron ABI 编译，纯 Node 下加载会 ERR_DLOPEN_FAILED；
// 体检只用到 prepare/exec 的子集，所以用 node:sqlite 的内存库验证（与 migrations.test 同一做法）。
type SqliteStatement = { all(...params: unknown[]): unknown[]; get(...params: unknown[]): unknown; run(...params: unknown[]): unknown }
type SqliteDb = { exec(sql: string): void; prepare(sql: string): SqliteStatement; close(): void }
type SqliteCtor = new (path: string) => SqliteDb

function loadSqlite(): SqliteCtor | null {
  try {
    const require_ = createRequire(import.meta.url)
    return (require_('node:sqlite') as { DatabaseSync?: SqliteCtor }).DatabaseSync ?? null
  } catch {
    return null
  }
}

const DatabaseSync = loadSqlite()
const realDbIt = DatabaseSync ? it : it.skip

const NOW = Date.UTC(2026, 11, 11, 10, 0, 0)
const HOUR = 60 * 60 * 1000
const DAY = 24 * HOUR

function openDb(): SqliteDb {
  if (!DatabaseSync) throw new Error('node:sqlite 不可用（Node < 22.5）')
  return new DatabaseSync(':memory:')
}

function createFixture(): SqliteDb {
  const db = openDb()
  db.exec(`
    CREATE TABLE stores (id TEXT PRIMARY KEY, name TEXT, platform TEXT, admin_url TEXT, status TEXT,
      license_name TEXT, license_no TEXT, owner TEXT, region TEXT, group_name TEXT, tags_json TEXT,
      sort_order INTEGER DEFAULT 0, last_active_at INTEGER, created_at INTEGER, updated_at INTEGER, deleted_at INTEGER);
    CREATE TABLE browser_profiles (store_id TEXT PRIMARY KEY, locked INTEGER, language TEXT, timezone TEXT,
      screen_width INTEGER, screen_height INTEGER, config_version INTEGER, updated_at INTEGER);
    CREATE TABLE store_proxies (store_id TEXT PRIMARY KEY, proxy_id TEXT, mode TEXT, updated_at INTEGER);
    CREATE TABLE store_snapshots (id TEXT PRIMARY KEY, store_id TEXT, metric TEXT, value_json TEXT, captured_at INTEGER);
    CREATE TABLE customer_message_checks (id TEXT PRIMARY KEY, store_id TEXT, status TEXT, unread_count INTEGER,
      conversation_count INTEGER, reason_code TEXT, message TEXT, evidence_json TEXT, captured_at INTEGER);
    CREATE TABLE task_runs (id TEXT PRIMARY KEY, task_id TEXT, store_id TEXT, status TEXT, error_code TEXT,
      error_message TEXT, started_at INTEGER, finished_at INTEGER);
    CREATE TABLE agent_jobs (id TEXT PRIMARY KEY, store_id TEXT, status TEXT, risk TEXT, goal TEXT, created_at INTEGER);
    CREATE TABLE audit_logs (id TEXT PRIMARY KEY, action TEXT, result TEXT, created_at INTEGER);
  `)

  const store = db.prepare(`INSERT INTO stores (id, name, platform, admin_url, status, license_name, license_no, owner,
    region, group_name, tags_json, sort_order, last_active_at, created_at, updated_at, deleted_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
  // 正常店：主体齐全、负责人已设、环境完整、有主体快照、客服有 3 条未读、近 14 天任务全成功。
  store.run('store_a', '柚子货架', '拼多多', 'https://mms.pinduoduo.com', 'online',
    '东阳市花小朵电子商务商行', '92330783MA8G7BD310', '小美', '浙江', null, '[]', 0, NOW - DAY, NOW - 30 * DAY, NOW - DAY, null)
  // 待登录店：缺主体、缺负责人、没有环境、没有客服检查、近 30 天有权限受阻的 Agent 派单。
  store.run('store_b', '嘉年华福气满满', '抖店', 'https://fxg.jinritemai.com', 'needs_login',
    null, null, null, null, 'A组', '["女装"]', 1, NOW - 50 * DAY, NOW - 40 * DAY, NOW - 2 * DAY, null)
  // 已删除与已归档都不进体检。
  store.run('store_c', '1111', '抖店', '', 'needs_login', null, null, null, null, null, '[]', 2, NOW, NOW, NOW, NOW - DAY)
  store.run('store_d', '旧店', '快手小店', 'https://s.kwaixiaodian.com', 'archived', null, null, null, null, null, '[]', 3, NOW, NOW, NOW, null)

  db.prepare(`INSERT INTO browser_profiles (store_id, locked, language, timezone, screen_width, screen_height, config_version, updated_at)
    VALUES ('store_a', 0, 'zh-CN', 'Asia/Shanghai', 1920, 1080, 3, ?)`).run(NOW - DAY)
  db.prepare("INSERT INTO store_snapshots (id, store_id, metric, value_json, captured_at) VALUES ('snap1', 'store_a', 'entity.name', '\"x\"', ?)").run(NOW - DAY)
  db.prepare("INSERT INTO store_snapshots (id, store_id, metric, value_json, captured_at) VALUES ('snap2', 'store_a', 'entity.no', '\"y\"', ?)").run(NOW - DAY)
  db.prepare(`INSERT INTO customer_message_checks (id, store_id, status, unread_count, conversation_count, reason_code, message, evidence_json, captured_at)
    VALUES ('chk1', 'store_a', 'ok', 3, 5, null, 'SECRET_BODY_XYZ', 'SECRET_EVIDENCE_XYZ', ?)`).run(NOW - HOUR)
  for (let index = 0; index < 4; index += 1) {
    db.prepare(`INSERT INTO task_runs (id, task_id, store_id, status, error_code, error_message, started_at, finished_at)
      VALUES (?, 'task_a', 'store_a', 'succeeded', null, 'SECRET_TASK_ERROR_XYZ', ?, ?)`)
      .run(`run_${index}`, NOW - 2 * DAY + index * HOUR, NOW - 2 * DAY + index * HOUR + 1000)
  }
  db.prepare(`INSERT INTO agent_jobs (id, store_id, status, risk, goal, created_at)
    VALUES ('job1', 'store_b', 'blocked_permission', 'high', 'SECRET_GOAL_XYZ', ?)`).run(NOW - DAY)
  db.prepare("INSERT INTO audit_logs (id, action, result, created_at) VALUES ('a1', 'task.run', 'failure', ?)").run(NOW - DAY)
  db.prepare("INSERT INTO audit_logs (id, action, result, created_at) VALUES ('a2', 'task.run', 'failure', ?)").run(NOW - 2 * DAY)
  return db
}

describe('只读全店体检：确定性分析', () => {
  realDbIt('排除已删除/已归档店铺，并把待登录标成 P0', () => {
    const db = createFixture()
    try {
      const { collected, toolIds } = collectStoreHealth(db as unknown as Database.Database, NOW)
      const analysis = analyzeStoreHealth(collected, NOW)
      expect(toolIds).toContain('stores')
      expect(toolIds).toContain('task_runs')
      expect(toolIds).toContain('catalog')
      expect(analysis.stores.map(store => store.name)).toEqual(['柚子货架', '嘉年华福气满满'])
      expect(analysis.counts.p0).toBe(1)
      const p0 = analysis.risks.find(risk => risk.severity === 'P0')
      expect(p0?.title).toContain('嘉年华福气满满')
      expect(p0?.action).toContain('登录')
      // 没有任何风险时也不该凭空造风险。
      expect(analysis.risks.some(risk => risk.title.includes('柚子货架') && risk.severity !== 'P2')).toBe(false)
      // 风险必须按 P0 → P2 排序：第一屏先看到今天要处理的事。
      const order: Record<string, number> = { P0: 0, P1: 1, P2: 2 }
      const ranks = analysis.risks.map(risk => order[risk.severity])
      expect(ranks).toEqual([...ranks].sort((a, b) => a - b))
    } finally { db.close() }
  })

  realDbIt('把缺失的数据表写成「未采集」，不补 0', () => {
    const db = createFixture()
    try {
      const { collected } = collectStoreHealth(db as unknown as Database.Database, NOW)
      const analysis = analyzeStoreHealth(collected, NOW)
      const dimensions = analysis.gaps.map(gap => gap.dimension)
      expect(dimensions).toEqual(expect.arrayContaining(['orders', 'sales_metrics', 'products', 'platform']))
      expect(analysis.gaps.some(gap => gap.label.includes('订单'))).toBe(true)
      expect(analysis.gaps.some(gap => gap.label.includes('经营指标'))).toBe(true)
      // 客服/任务/主体三个「从未采集」缺口也要如实出现。
      expect(dimensions).toEqual(expect.arrayContaining(['service', 'tasks', 'subject']))
      expect(analysis.gaps.find(gap => gap.dimension === 'orders')?.reason).toContain('不打开平台后台')
    } finally { db.close() }
  })

  realDbIt('评分公式公开，未采集维度不进分母，且总分在可解释范围', () => {
    const db = createFixture()
    try {
      const { collected } = collectStoreHealth(db as unknown as Database.Database, NOW)
      const analysis = analyzeStoreHealth(collected, NOW)
      expect(analysis.score.formula).toContain('未采集')
      expect(analysis.score.formula).toContain('状态系数')
      expect(analysis.score.totalWeight).toBeGreaterThan(analysis.score.coveredWeight)
      expect(analysis.score.value).not.toBeNull()
      expect(analysis.score.value!).toBeGreaterThanOrEqual(0)
      expect(analysis.score.value!).toBeLessThanOrEqual(100)
      expect(analysis.score.excludedDimensions.length).toBeGreaterThan(0)
      const healthy = analysis.stores.find(store => store.name === '柚子货架')
      expect(healthy?.score).toBeGreaterThan(90)
      const weak = analysis.stores.find(store => store.name === '嘉年华福气满满')
      expect(weak?.score).toBeLessThan(60)
    } finally { db.close() }
  })

  realDbIt('每条结论的证据编号都能在证据索引里找到', () => {
    const db = createFixture()
    try {
      const { collected } = collectStoreHealth(db as unknown as Database.Database, NOW)
      const analysis = analyzeStoreHealth(collected, NOW)
      const known = new Set(analysis.evidence.map(item => item.id))
      expect(known.size).toBeGreaterThan(0)
      for (const finding of analysis.risks) expect(finding.evidenceIds.length).toBeGreaterThan(0)
      for (const finding of [...analysis.observations, ...analysis.opportunities]) {
        for (const id of finding.evidenceIds) expect(known.has(id)).toBe(true)
      }
      for (const action of analysis.actions) {
        for (const id of action.evidenceIds) expect(known.has(id)).toBe(true)
      }
      for (const store of analysis.stores) {
        const ids = new Set([...analysis.risks, ...analysis.observations, ...analysis.opportunities].map(item => item.id))
        for (const id of store.findingIds) expect(ids.has(id)).toBe(true)
      }
    } finally { db.close() }
  })

  realDbIt('报告不携带页面正文、任务错误详情、Agent 目标或证据 JSON', () => {
    const db = createFixture()
    try {
      const { collected } = collectStoreHealth(db as unknown as Database.Database, NOW)
      const serialized = JSON.stringify(analyzeStoreHealth(collected, NOW))
      expect(serialized).not.toContain('SECRET_BODY_XYZ')
      expect(serialized).not.toContain('SECRET_EVIDENCE_XYZ')
      expect(serialized).not.toContain('SECRET_TASK_ERROR_XYZ')
      expect(serialized).not.toContain('SECRET_GOAL_XYZ')
    } finally { db.close() }
  })

  realDbIt('空库不崩溃：所有工具都记成未采集，不给分', () => {
    const db = openDb()
    try {
      const { collected, toolIds } = collectStoreHealth(db as unknown as Database.Database, NOW)
      expect(toolIds).toEqual(['catalog'])
      const analysis = analyzeStoreHealth(collected, NOW)
      expect(analysis.stores).toEqual([])
      expect(analysis.score.value).toBeNull()
      expect(analysis.verdict).toContain('还没有在营店铺')
      expect(analysis.gaps.length).toBeGreaterThanOrEqual(9)
      expect(analysis.gaps.every(gap => gap.reason.length > 0)).toBe(true)
    } finally { db.close() }
  })
})

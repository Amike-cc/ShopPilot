import type Database from 'better-sqlite3'

/**
 * 只读工具注册表（P1 体检专用）。
 *
 * 每条工具都声明 `level: 'read'` 与 `requires`：collect 只执行 SELECT/PRAGMA 读取，
 * 表不存在时返回 `TABLE_MISSING`，由上层的「未采集」逻辑如实记录，而不是让整次体检失败。
 * 列白名单写死在这里——不要把页面正文、消息内容、URL、Cookie、登录态或分区字段带出来。
 */

export type StoreHealthToolId =
  | 'stores'
  | 'browser_profiles'
  | 'store_proxies'
  | 'store_snapshots'
  | 'customer_checks'
  | 'task_runs'
  | 'agent_jobs'
  | 'audit_failures'
  | 'catalog'
  | 'store_business'

export type ReadToolFailureReason = 'TABLE_MISSING' | 'QUERY_FAILED'

export type ReadToolOutcome<T = Record<string, unknown>> =
  | { ok: true; rows: number; data: T }
  | { ok: false; reason: ReadToolFailureReason; message: string }

export type StoreHealthReadTool = {
  id: StoreHealthToolId
  label: string
  level: 'read'
  requires: readonly string[]
  collect: (db: Database.Database, now: number) => ReadToolOutcome
}

export type StoreHealthStoreRow = {
  id: string
  name: string
  platform: string
  status: string
  adminUrl: string
  licenseName: string | null
  licenseNo: string | null
  owner: string | null
  region: string | null
  groupName: string | null
  tagsJson: string
  lastActiveAt: number | null
  createdAt: number
  updatedAt: number
  deletedAt: number | null
}

export type StoreHealthProfileRow = {
  storeId: string
  locked: boolean
  language: string
  timezone: string
  screenWidth: number
  screenHeight: number
  configVersion: number
  updatedAt: number
}

export type StoreHealthProxyRow = {
  storeId: string
  proxyId: string | null
  mode: string
  proxyStatus: string | null
  updatedAt: number
}

export type StoreHealthSnapshotRow = {
  storeId: string
  metric: string
  capturedAt: number
}

export type StoreHealthServiceRow = {
  storeId: string
  status: string
  unreadCount: number
  conversationCount: number
  reasonCode: string | null
  capturedAt: number
}

export type StoreHealthTaskStatsRow = {
  storeId: string
  total: number
  succeeded: number
  failed: number
  lastStartedAt: number | null
}

export type StoreHealthRecentFailureRow = {
  runId: string
  taskId: string
  storeId: string | null
  errorCode: string | null
  startedAt: number
}

export type StoreHealthAgentJobRow = {
  id: string
  storeId: string | null
  status: string
  risk: string
  createdAt: number
}

export type StoreHealthAuditRow = { action: string; count: number }

export type StoreHealthCatalogEntry = { table: string; label: string; exists: boolean; rows: number | null }

/** 经营数据快照行：按 (store, metric) 只取最新一条，value 已解析成数字 / null / 元数据对象。 */
export type StoreHealthBusinessRow = {
  storeId: string
  metric: string
  value: unknown
  capturedAt: number
}

export function hasTable(db: Database.Database, table: string): boolean {
  try {
    return !!db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").get(table)
  } catch {
    return false
  }
}

function collectStores(db: Database.Database): ReadToolOutcome<{ stores: StoreHealthStoreRow[] }> {
  if (!hasTable(db, 'stores')) return { ok: false, reason: 'TABLE_MISSING', message: '缺少数据表：stores' }
  try {
    const rows = db.prepare(`
      SELECT id, name, platform, status, admin_url, license_name, license_no, owner, region,
             group_name, tags_json, last_active_at, created_at, updated_at, deleted_at
      FROM stores ORDER BY sort_order ASC, created_at DESC LIMIT 500
    `).all() as any[]
    return {
      ok: true,
      rows: rows.length,
      data: {
        stores: rows.map(row => ({
          id: String(row.id),
          name: String(row.name),
          platform: String(row.platform),
          status: String(row.status),
          adminUrl: String(row.admin_url || ''),
          licenseName: row.license_name ? String(row.license_name) : null,
          licenseNo: row.license_no ? String(row.license_no) : null,
          owner: row.owner ? String(row.owner) : null,
          region: row.region ? String(row.region) : null,
          groupName: row.group_name ? String(row.group_name) : null,
          tagsJson: String(row.tags_json || '[]'),
          lastActiveAt: row.last_active_at == null ? null : Number(row.last_active_at),
          createdAt: Number(row.created_at),
          updatedAt: Number(row.updated_at),
          deletedAt: row.deleted_at == null ? null : Number(row.deleted_at)
        }))
      }
    }
  } catch (error) {
    return { ok: false, reason: 'QUERY_FAILED', message: error instanceof Error ? error.message.slice(0, 160) : '查询店铺失败' }
  }
}

function collectProfiles(db: Database.Database): ReadToolOutcome<{ profiles: StoreHealthProfileRow[] }> {
  if (!hasTable(db, 'browser_profiles')) return { ok: false, reason: 'TABLE_MISSING', message: '缺少数据表：browser_profiles' }
  try {
    const rows = db.prepare(`
      SELECT store_id, locked, language, timezone, screen_width, screen_height, config_version, updated_at
      FROM browser_profiles LIMIT 500
    `).all() as any[]
    return {
      ok: true,
      rows: rows.length,
      data: {
        profiles: rows.map(row => ({
          storeId: String(row.store_id),
          locked: Number(row.locked) === 1,
          language: String(row.language || ''),
          timezone: String(row.timezone || ''),
          screenWidth: Number(row.screen_width || 0),
          screenHeight: Number(row.screen_height || 0),
          configVersion: Number(row.config_version || 0),
          updatedAt: Number(row.updated_at || 0)
        }))
      }
    }
  } catch (error) {
    return { ok: false, reason: 'QUERY_FAILED', message: error instanceof Error ? error.message.slice(0, 160) : '查询浏览器环境失败' }
  }
}

function collectProxies(db: Database.Database): ReadToolOutcome<{ bindings: StoreHealthProxyRow[] }> {
  if (!hasTable(db, 'store_proxies')) return { ok: false, reason: 'TABLE_MISSING', message: '缺少数据表：store_proxies' }
  try {
    const hasProxyTable = hasTable(db, 'proxies')
    const rows = db.prepare(hasProxyTable
      ? `SELECT s.store_id, s.proxy_id, s.mode, s.updated_at, p.status AS proxy_status
         FROM store_proxies s LEFT JOIN proxies p ON p.id = s.proxy_id LIMIT 500`
      : `SELECT store_id, proxy_id, mode, updated_at, NULL AS proxy_status FROM store_proxies LIMIT 500`
    ).all() as any[]
    return {
      ok: true,
      rows: rows.length,
      data: {
        bindings: rows.map(row => ({
          storeId: String(row.store_id),
          proxyId: row.proxy_id ? String(row.proxy_id) : null,
          mode: String(row.mode || ''),
          proxyStatus: row.proxy_status ? String(row.proxy_status) : null,
          updatedAt: Number(row.updated_at || 0)
        }))
      }
    }
  } catch (error) {
    return { ok: false, reason: 'QUERY_FAILED', message: error instanceof Error ? error.message.slice(0, 160) : '查询代理绑定失败' }
  }
}

function collectSnapshots(db: Database.Database): ReadToolOutcome<{ snapshots: StoreHealthSnapshotRow[] }> {
  if (!hasTable(db, 'store_snapshots')) return { ok: false, reason: 'TABLE_MISSING', message: '缺少数据表：store_snapshots' }
  try {
    const rows = db.prepare(`
      SELECT store_id, metric, MAX(captured_at) AS captured_at
      FROM store_snapshots
      WHERE metric IN ('entity.name', 'entity.no')
      GROUP BY store_id, metric LIMIT 500
    `).all() as any[]
    return {
      ok: true,
      rows: rows.length,
      data: {
        snapshots: rows.map(row => ({
          storeId: String(row.store_id),
          metric: String(row.metric),
          capturedAt: Number(row.captured_at || 0)
        }))
      }
    }
  } catch (error) {
    return { ok: false, reason: 'QUERY_FAILED', message: error instanceof Error ? error.message.slice(0, 160) : '查询主体快照失败' }
  }
}

function collectCustomerChecks(db: Database.Database): ReadToolOutcome<{ checks: StoreHealthServiceRow[] }> {
  if (!hasTable(db, 'customer_message_checks')) return { ok: false, reason: 'TABLE_MISSING', message: '缺少数据表：customer_message_checks' }
  try {
    // 只取每店最后一条检查摘要：不读消息正文、证据 JSON 或页面地址。
    const rows = db.prepare(`
      SELECT c.store_id, c.status, c.unread_count, c.conversation_count, c.reason_code, c.captured_at
      FROM customer_message_checks c
      JOIN (
        SELECT store_id, MAX(captured_at) AS latest
        FROM customer_message_checks GROUP BY store_id
      ) latest ON latest.store_id = c.store_id AND latest.latest = c.captured_at
      GROUP BY c.store_id LIMIT 200
    `).all() as any[]
    return {
      ok: true,
      rows: rows.length,
      data: {
        checks: rows.map(row => ({
          storeId: String(row.store_id),
          status: String(row.status),
          unreadCount: Number(row.unread_count || 0),
          conversationCount: Number(row.conversation_count || 0),
          reasonCode: row.reason_code ? String(row.reason_code) : null,
          capturedAt: Number(row.captured_at || 0)
        }))
      }
    }
  } catch (error) {
    return { ok: false, reason: 'QUERY_FAILED', message: error instanceof Error ? error.message.slice(0, 160) : '查询客服检查失败' }
  }
}

function collectTaskRuns(db: Database.Database, now: number): ReadToolOutcome<{ stats: StoreHealthTaskStatsRow[]; recentFailures: StoreHealthRecentFailureRow[] }> {
  if (!hasTable(db, 'task_runs')) return { ok: false, reason: 'TABLE_MISSING', message: '缺少数据表：task_runs' }
  try {
    const since = now - 14 * 24 * 60 * 60 * 1000
    const stats = db.prepare(`
      SELECT store_id,
             COUNT(*) AS total,
             SUM(CASE WHEN status = 'succeeded' THEN 1 ELSE 0 END) AS succeeded,
             SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed,
             MAX(started_at) AS last_started_at
      FROM task_runs
      WHERE started_at >= ? AND store_id IS NOT NULL
      GROUP BY store_id LIMIT 200
    `).all(since) as any[]
    const failures = db.prepare(`
      SELECT id, task_id, store_id, error_code, started_at
      FROM task_runs
      WHERE status = 'failed' AND started_at >= ?
      ORDER BY started_at DESC LIMIT 20
    `).all(since) as any[]
    return {
      ok: true,
      rows: stats.length + failures.length,
      data: {
        stats: stats.map(row => ({
          storeId: String(row.store_id),
          total: Number(row.total || 0),
          succeeded: Number(row.succeeded || 0),
          failed: Number(row.failed || 0),
          lastStartedAt: row.last_started_at == null ? null : Number(row.last_started_at)
        })),
        recentFailures: failures.map(row => ({
          runId: String(row.id),
          taskId: String(row.task_id),
          storeId: row.store_id ? String(row.store_id) : null,
          errorCode: row.error_code ? String(row.error_code).slice(0, 60) : null,
          startedAt: Number(row.started_at || 0)
        }))
      }
    }
  } catch (error) {
    return { ok: false, reason: 'QUERY_FAILED', message: error instanceof Error ? error.message.slice(0, 160) : '查询任务运行失败' }
  }
}

function collectAgentJobs(db: Database.Database, now: number): ReadToolOutcome<{ jobs: StoreHealthAgentJobRow[] }> {
  if (!hasTable(db, 'agent_jobs')) return { ok: false, reason: 'TABLE_MISSING', message: '缺少数据表：agent_jobs' }
  try {
    const since = now - 30 * 24 * 60 * 60 * 1000
    const rows = db.prepare(`
      SELECT id, store_id, status, risk, created_at
      FROM agent_jobs WHERE created_at >= ?
      ORDER BY created_at DESC LIMIT 200
    `).all(since) as any[]
    return {
      ok: true,
      rows: rows.length,
      data: {
        jobs: rows.map(row => ({
          id: String(row.id),
          storeId: row.store_id ? String(row.store_id) : null,
          status: String(row.status),
          risk: String(row.risk || 'low'),
          createdAt: Number(row.created_at || 0)
        }))
      }
    }
  } catch (error) {
    return { ok: false, reason: 'QUERY_FAILED', message: error instanceof Error ? error.message.slice(0, 160) : '查询 Agent 记录失败' }
  }
}

function collectAuditFailures(db: Database.Database, now: number): ReadToolOutcome<{ total: number; actions: StoreHealthAuditRow[] }> {
  if (!hasTable(db, 'audit_logs')) return { ok: false, reason: 'TABLE_MISSING', message: '缺少数据表：audit_logs' }
  try {
    const since = now - 7 * 24 * 60 * 60 * 1000
    const actions = db.prepare(`
      SELECT action, COUNT(*) AS count FROM audit_logs
      WHERE result = 'failure' AND created_at >= ?
      GROUP BY action ORDER BY count DESC LIMIT 12
    `).all(since) as any[]
    return {
      ok: true,
      rows: actions.length,
      data: {
        total: actions.reduce((sum, row) => sum + Number(row.count || 0), 0),
        actions: actions.map(row => ({ action: String(row.action), count: Number(row.count || 0) }))
      }
    }
  } catch (error) {
    return { ok: false, reason: 'QUERY_FAILED', message: error instanceof Error ? error.message.slice(0, 160) : '查询审计失败记录失败' }
  }
}

/**
 * 经营数据（P2.2 只读采集落库的 `sales.kuaishou.*`）。
 *
 * 只取每个 (store, metric) 的最新一条：报告要的是"当前口径"，不是历史序列。
 * 只读 value_json / captured_at；不带 source_run_id（那是运行标识，报告不需要），
 * 也不读任何页面内容。没有这一段时上层按「未采集」处理。
 */
function parseSnapshotValue(raw: unknown): unknown {
  try { return JSON.parse(String(raw ?? 'null')) } catch { return null }
}

function collectBusiness(db: Database.Database): ReadToolOutcome<{ business: StoreHealthBusinessRow[] }> {
  if (!hasTable(db, 'store_snapshots')) return { ok: false, reason: 'TABLE_MISSING', message: '缺少数据表：store_snapshots' }
  try {
    const rows = db.prepare(`
      SELECT store_id, metric, value_json, captured_at FROM (
        SELECT store_id, metric, value_json, captured_at,
               ROW_NUMBER() OVER (PARTITION BY store_id, metric ORDER BY rowid DESC) AS rn
        FROM store_snapshots
        WHERE metric LIKE 'sales.kuaishou.%'
      ) WHERE rn = 1 LIMIT 600
    `).all() as any[]
    return {
      ok: true,
      rows: rows.length,
      data: {
        business: rows.map(row => ({
          storeId: String(row.store_id),
          metric: String(row.metric),
          value: parseSnapshotValue(row.value_json),
          capturedAt: Number(row.captured_at || 0)
        }))
      }
    }
  } catch (error) {
    return { ok: false, reason: 'QUERY_FAILED', message: error instanceof Error ? error.message.slice(0, 160) : '查询经营数据快照失败' }
  }
}

const CATALOG_TABLES: ReadonlyArray<{ table: string; label: string }> = [
  { table: 'orders', label: '订单' },
  { table: 'sales_metrics', label: '经营指标' },
  { table: 'products', label: '商品' },
  { table: 'commerce_growth_plans', label: '投放/活动计划' },
  { table: 'commerce_customer_drafts', label: '客服草稿' }
]

function collectCatalog(db: Database.Database): ReadToolOutcome<{ entries: StoreHealthCatalogEntry[] }> {
  const entries: StoreHealthCatalogEntry[] = []
  for (const item of CATALOG_TABLES) {
    const exists = hasTable(db, item.table)
    let rows: number | null = null
    if (exists) {
      try { rows = Number((db.prepare(`SELECT COUNT(*) AS c FROM ${item.table}`).get() as any)?.c || 0) } catch { rows = null }
    }
    entries.push({ table: item.table, label: item.label, exists, rows })
  }
  return { ok: true, rows: entries.length, data: { entries } }
}

export const STORE_HEALTH_READ_TOOLS: readonly StoreHealthReadTool[] = [
  { id: 'stores', label: '店铺清单', level: 'read', requires: ['stores'], collect: db => collectStores(db) },
  { id: 'browser_profiles', label: '浏览器环境', level: 'read', requires: ['browser_profiles'], collect: db => collectProfiles(db) },
  { id: 'store_proxies', label: '网络绑定', level: 'read', requires: ['store_proxies'], collect: db => collectProxies(db) },
  { id: 'store_snapshots', label: '主体快照', level: 'read', requires: ['store_snapshots'], collect: db => collectSnapshots(db) },
  { id: 'customer_checks', label: '客服检查', level: 'read', requires: ['customer_message_checks'], collect: db => collectCustomerChecks(db) },
  { id: 'task_runs', label: '任务运行', level: 'read', requires: ['task_runs'], collect: (db, now) => collectTaskRuns(db, now) },
  { id: 'agent_jobs', label: 'Agent 记录', level: 'read', requires: ['agent_jobs'], collect: (db, now) => collectAgentJobs(db, now) },
  { id: 'audit_failures', label: '审计失败', level: 'read', requires: ['audit_logs'], collect: (db, now) => collectAuditFailures(db, now) },
  { id: 'catalog', label: '经营数据表', level: 'read', requires: [], collect: db => collectCatalog(db) },
  { id: 'store_business', label: '经营数据快照', level: 'read', requires: ['store_snapshots'], collect: db => collectBusiness(db) }
]

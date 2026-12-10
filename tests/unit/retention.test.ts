import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createRequire } from 'node:module'
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { migrations } from '../../apps/desktop/src/main/db/migrations'
import { storeIdFromPartitionDir } from '../../apps/desktop/src/main/browser/partition-usage'

/**
 * 数据保留策略（2026-11-29 审查回归）。
 *
 * 两个真实缺陷：
 *  ① 孤儿分区判定把 `store_store_<hex>` 截成 `<hex>`，与库里的 `store_<hex>` 永不相等，
 *    每 6 小时的维护会把**在用店铺**的 Chromium 分区删掉（登录态/localStorage/IndexedDB）；
 *  ② 清理 task_runs 时用了不存在的 `created_at` 列，SQL 抛错后外层 catch 把后面所有表
 *    （审计日志、模型用量、销售证据）一起跳过——它们从未被清理过。
 */
const state = vi.hoisted(() => ({ root: '', db: null as any }))
vi.mock('electron', () => ({ app: { getPath: () => state.root } }))
vi.mock('../../apps/desktop/src/main/db/database', () => ({ getDatabase: () => state.db }))
vi.mock('../../apps/desktop/src/main/services/audit-logger', () => ({ writeAudit: vi.fn() }))

import { pruneOrphanStorePartitions, runRetention } from '../../apps/desktop/src/main/services/retention'

interface SqliteStatement {
  all(...params: unknown[]): unknown[]
  get(...params: unknown[]): unknown
  run(...params: unknown[]): unknown
}
interface SqliteDb {
  exec(sql: string): void
  prepare(sql: string): SqliteStatement
  close(): void
}

function loadSqlite(): (new (path: string) => SqliteDb) | null {
  try {
    const require_ = createRequire(import.meta.url)
    return (require_('node:sqlite') as { DatabaseSync?: new (path: string) => SqliteDb }).DatabaseSync ?? null
  } catch {
    return null
  }
}

const DatabaseSyncCtor = loadSqlite()

beforeEach(() => {
  state.root = mkdtempSync(join(tmpdir(), 'shopilot-retention-'))
  state.db = null
})

afterEach(() => {
  try { state.db?.close() } catch { /* 已关闭 */ }
  state.db = null
  try { rmSync(state.root, { recursive: true, force: true }) } catch { /* best effort */ }
})

describe('孤儿店铺分区判定', () => {
  it('目录 store_store_<hex> 映射回店铺 id store_<hex>（只剥一个 store_ 前缀）', () => {
    expect(storeIdFromPartitionDir('store_store_abc123')).toBe('store_abc123')
    expect(storeIdFromPartitionDir('store_store_abc123')).not.toBe('abc123')
  })

  it('非店铺分区不参与清理', () => {
    expect(storeIdFromPartitionDir('legacy_other')).toBeNull()
    expect(storeIdFromPartitionDir('store_abc123')).toBeNull()
    expect(storeIdFromPartitionDir('')).toBeNull()
  })

  it('只删真正没有店铺引用的分区目录', () => {
    const parts = join(state.root, 'Partitions')
    const live = join(parts, 'store_store_live')
    const orphan = join(parts, 'store_store_gone')
    const unrelated = join(parts, 'legacy_other')
    for (const dir of [live, orphan, unrelated]) mkdirSync(dir, { recursive: true })
    state.db = { prepare: () => ({ all: () => [{ id: 'store_live' }] }) }

    expect(pruneOrphanStorePartitions()).toBe(1)
    expect(existsSync(live)).toBe(true)
    expect(existsSync(orphan)).toBe(false)
    expect(existsSync(unrelated)).toBe(true)
  })
})

describe('runRetention 按真实列名清理', () => {
  it('task_runs 用 started_at；且不会因单表报错跳过审计/用量', () => {
    if (!DatabaseSyncCtor) throw new Error('node:sqlite 不可用：引擎要求 Node >= 22.13')
    const db = new DatabaseSyncCtor(':memory:')
    state.db = db
    for (const migration of migrations) migration.up(db as never)
    // 本用例只验证删除口径，不构造完整店铺/任务/Agent 依赖链。
    db.exec('PRAGMA foreign_keys = OFF')

    const old = Date.now() - 800 * 86400000
    db.prepare("INSERT INTO task_runs (id, task_id, store_id, status, started_at) VALUES ('run-old','task-1','store-1','succeeded',?)").run(old)
    db.prepare("INSERT INTO audit_logs (id, actor, action, result, request_id, created_at) VALUES ('audit-old','test','task.run','success','req-1',?)").run(old)
    db.prepare("INSERT INTO agent_usage (id, agent_id, status, created_at) VALUES ('usage-old','agent-1','succeeded',?)").run(old)

    const result = runRetention()

    expect(result.runs).toBe(1)
    expect(result.auditLogs).toBe(1)
    expect(result.usage).toBe(1)
    expect(Number((db.prepare('SELECT COUNT(*) AS n FROM task_runs').get() as { n: number }).n)).toBe(0)
    expect(Number((db.prepare('SELECT COUNT(*) AS n FROM audit_logs').get() as { n: number }).n)).toBe(0)
    expect(Number((db.prepare('SELECT COUNT(*) AS n FROM agent_usage').get() as { n: number }).n)).toBe(0)
  })

  it('单张表结构异常只跳过该项，后续审计/用量照常清理', () => {
    if (!DatabaseSyncCtor) throw new Error('node:sqlite 不可用：引擎要求 Node >= 22.13')
    const db = new DatabaseSyncCtor(':memory:')
    state.db = db
    for (const migration of migrations) migration.up(db as never)
    // 模拟"旧库/结构漂移"：task_runs 没有 started_at，对应步骤会报错
    db.exec('DROP INDEX IF EXISTS idx_task_runs_started_at')
    db.exec('ALTER TABLE task_runs DROP COLUMN started_at')

    const old = Date.now() - 800 * 86400000
    db.prepare("INSERT INTO audit_logs (id, actor, action, result, request_id, created_at) VALUES ('audit-old-2','test','task.run','success','req-2',?)").run(old)

    const result = runRetention()

    expect(result.runs).toBe(0)
    expect(result.auditLogs).toBe(1)
    expect(Number((db.prepare('SELECT COUNT(*) AS n FROM audit_logs').get() as { n: number }).n)).toBe(0)
  })
})

describe('只读采集快照（P2.2）：90 天 / 每店每指标 30 条', () => {
  it('按指标前缀清理超额与过期行，不碰手动行与其他指标', () => {
    if (!DatabaseSyncCtor) throw new Error('node:sqlite 不可用：引擎要求 Node >= 22.13')
    const db = new DatabaseSyncCtor(':memory:')
    state.db = db
    for (const migration of migrations) migration.up(db as never)
    db.exec('PRAGMA foreign_keys = OFF')

    const now = Date.now()
    const insert = db.prepare('INSERT INTO store_snapshots (id, store_id, metric, value_json, source_run_id, captured_at) VALUES (?,?,?,?,?,?)')
    for (let index = 0; index < 35; index += 1) {
      insert.run('gmv-' + index, 'store-1', 'sales.kuaishou.7d.gmv_minor', '0', 'collect_' + index, now - index * 1000)
    }
    insert.run('paid-old', 'store-1', 'sales.kuaishou.7d.paid_orders', '0', 'collect_old', now - 200 * 86400000)
    insert.run('paid-new', 'store-1', 'sales.kuaishou.7d.paid_orders', '0', 'collect_new', now - 1000)
    insert.run('manual', 'store-1', 'sales.kuaishou.7d.units', '0', null, now)
    insert.run('entity-old', 'store-1', 'entity.name', '"x"', 'run-1', now - 200 * 86400000)

    const result = runRetention()

    // 35 条 gmv 只留最新 30 条（删 5）+ 200 天前的 paid_orders（删 1）
    expect(result.readonlySnapshots).toBe(6)
    expect(Number((db.prepare("SELECT COUNT(*) AS n FROM store_snapshots WHERE metric = 'sales.kuaishou.7d.gmv_minor'").get() as { n: number }).n)).toBe(30)
    expect(Number((db.prepare("SELECT COUNT(*) AS n FROM store_snapshots WHERE metric = 'sales.kuaishou.7d.paid_orders'").get() as { n: number }).n)).toBe(1)
    // 手动行（source_run_id IS NULL）与其他命名空间的老快照不在本规则范围内
    expect(Number((db.prepare("SELECT COUNT(*) AS n FROM store_snapshots WHERE id IN ('manual','entity-old')").get() as { n: number }).n)).toBe(2)
  })
})

import { describe, expect, it } from 'vitest'
import { createRequire } from 'node:module'
import { getCurrentVersion, migrate, migrations } from '../../apps/desktop/src/main/db/migrations'

// 迁移函数只依赖 exec()/prepare()，所以可以用 Node 内置的 node:sqlite 在真实数据库上验证。
// 不用 better-sqlite3：它在本仓库里是为 Electron ABI 编译的，纯 Node 下加载会 ERR_DLOPEN_FAILED。
type MigrationDb = Parameters<(typeof migrations)[number]['up']>[0]

/** node:sqlite / better-sqlite3 在本测试里用到的公共子集。 */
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

type SqliteCtor = new (path: string) => SqliteDb

// 必须走 createRequire：Vite 会剥掉 "node:" 前缀导致 import('node:sqlite') 解析失败。
// node:sqlite 需要 Node >= 22.5；缺失时退化为只校验 SQL 文本，不让整套单测挂掉。
function loadSqlite(): SqliteCtor | null {
  try {
    const require_ = createRequire(import.meta.url)
    return (require_('node:sqlite') as { DatabaseSync?: SqliteCtor }).DatabaseSync ?? null
  } catch {
    return null
  }
}

const DatabaseSyncCtor = loadSqlite()
const realDbIt = DatabaseSyncCtor ? it : it.skip

/**
 * 打开一个内存库。
 * node:sqlite 缺失（Node < 22.5）时相关用例由 realDbIt 跳过、根本不会执行，
 * 所以这里的抛错是"用例不该跑"的防御；用显式窄化而不是到处写非空断言。
 */
function openMemoryDb(): SqliteDb {
  if (!DatabaseSyncCtor) throw new Error('node:sqlite 不可用（Node < 22.5）：该用例应被 realDbIt 跳过')
  return new DatabaseSyncCtor(':memory:')
}

function apply(db: SqliteDb, version: number): void {
  const migration = migrations.find(m => m.version === version)
  if (!migration) throw new Error(`缺少 v${version} 迁移`)
  migration.up(db as MigrationDb)
}

function indexNames(db: SqliteDb, table: string): string[] {
  const rows = db
    .prepare(`SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = ? AND name NOT LIKE 'sqlite_%'`)
    .all(table) as Array<{ name: string }>
  return rows.map(r => r.name)
}

// migrate() 用到 better-sqlite3 的 db.transaction(fn)() 语法；node:sqlite 没有，
// 这里补一层最小适配，让测试能走真实 migrate() 代码路径（含 schema_migrations 记账）。
function withTransactionShim(db: SqliteDb): SqliteDb & { transaction: (fn: (...args: unknown[]) => unknown) => (...args: unknown[]) => unknown } {
  return {
    exec: (sql: string) => db.exec(sql),
    prepare: (sql: string) => db.prepare(sql),
    close: () => db.close(),
    transaction: (fn: (...args: unknown[]) => unknown) => (...args: unknown[]) => {
      db.exec('BEGIN')
      try {
        const result = fn(...args)
        db.exec('COMMIT')
        return result
      } catch (error) {
        db.exec('ROLLBACK')
        throw error
      }
    }
  }
}

/** 复刻"已升到 v3 但还没跑 v4"的旧库：任务表存在，缺两个查询索引。 */
function createLegacyV3Database(): SqliteDb {
  const db = openMemoryDb()
  db.exec(`
    CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at INTEGER NOT NULL);
    CREATE TABLE task_runs (
      id TEXT PRIMARY KEY,
      task_id TEXT NOT NULL,
      store_id TEXT NOT NULL,
      status TEXT NOT NULL,
      current_step INTEGER,
      started_at INTEGER,
      finished_at INTEGER,
      error_code TEXT,
      error_message TEXT,
      status_reason TEXT
    );
    CREATE TABLE task_step_results (
      id TEXT PRIMARY KEY,
      run_id TEXT NOT NULL,
      step_index INTEGER NOT NULL,
      kind TEXT NOT NULL,
      payload_json TEXT,
      artifact_path TEXT,
      artifact_sha256 TEXT,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX idx_task_runs_task_id ON task_runs(task_id);
    CREATE INDEX idx_task_runs_store_id ON task_runs(store_id);
    CREATE INDEX idx_task_step_results_run_id ON task_step_results(run_id);
    CREATE TABLE store_snapshots (
      id TEXT PRIMARY KEY,
      store_id TEXT NOT NULL,
      metric TEXT NOT NULL,
      value_json TEXT NOT NULL,
      source_run_id TEXT,
      captured_at INTEGER NOT NULL
    );
    -- v15（hot_query_indexes）会给这两张表补索引，真实 v3 库里它们由 v1/v5 建好，
    -- 夹具必须一并造出来（否则"旧库升级"用例会在一个现实中不存在的半成品库上跑）
    CREATE TABLE audit_logs (
      id TEXT PRIMARY KEY,
      action TEXT NOT NULL,
      result TEXT NOT NULL,
      store_id TEXT,
      request_id TEXT,
      detail_json TEXT,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE agent_usage (
      id TEXT PRIMARY KEY,
      agent_id TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    INSERT INTO schema_migrations (version, name, applied_at) VALUES
      (1, 'initial_schema', 0),
      (2, 'task_engine_columns', 0),
      (3, 'store_license_columns', 0);
  `)
  return db
}

describe('数据库迁移', () => {
  it('迁移链连续、命名稳定，且最新版本跟随代码（不再硬编码版本号）', () => {
    const versions = migrations.map(migration => migration.version)
    // 严格递增且不跳号：跳号通常意味着历史迁移被改动，老库会漏升级。
    expect(versions).toEqual(versions.map((_, index) => index + 1))
    expect(migrations[migrations.length - 1].version).toBe(versions.length)
    // 记忆治理链必须都在：v9 上下文窗口 / v10 自动学习 / v11 近重复指纹
    expect(migrations.find(m => m.version === 9)?.name).toBe('agent_model_context_window')
    expect(migrations.find(m => m.version === 10)?.name).toBe('agent_memory_learning_governance')
    expect(migrations.find(m => m.version === 11)?.name).toBe('agent_memory_dedupe')
  })

  it('v4 全部语句都带 IF NOT EXISTS（可安全重复执行）', () => {
    const migration = migrations.find(x => x.version === 4)!
    const statements: string[] = []
    migration.up({ exec: (sql: string) => { statements.push(sql) } } as unknown as MigrationDb)
    expect(statements).toHaveLength(2)
    expect(statements.every(sql => sql.includes('IF NOT EXISTS'))).toBe(true)
  })

  realDbIt('旧库升到 v3 后缺任务查询索引，v4 会补齐（真实 SQLite）', () => {
    const db = createLegacyV3Database()
    expect(indexNames(db, 'task_runs')).not.toContain('idx_task_runs_status')
    expect(indexNames(db, 'task_step_results')).not.toContain('idx_task_step_results_run_step')

    apply(db, 4)

    expect(indexNames(db, 'task_runs')).toContain('idx_task_runs_status')
    expect(indexNames(db, 'task_step_results')).toContain('idx_task_step_results_run_step')
    // 重复执行 v4 不能因为索引已存在而失败
    expect(() => apply(db, 4)).not.toThrow()
    db.close()
  })

  realDbIt('生产 migrate() 能把 v3 旧库自动升到最新版本并补索引、写 Agent 台账（真实 SQLite）', () => {
    const db = createLegacyV3Database()
    const shim = withTransactionShim(db)
    expect(getCurrentVersion(shim as MigrationDb)).toBe(3)

    expect(() => migrate(shim as MigrationDb)).not.toThrow()

    const latestVersion = migrations[migrations.length - 1].version
    expect(getCurrentVersion(shim as MigrationDb)).toBe(latestVersion)
    expect(indexNames(db, 'task_runs')).toContain('idx_task_runs_status')
    expect(indexNames(db, 'task_step_results')).toContain('idx_task_step_results_run_step')

    const applied = db
      .prepare('SELECT version, name FROM schema_migrations WHERE version = 4')
      .all() as Array<{ version: number; name: string }>
    expect(applied).toEqual([{ version: 4, name: 'task_query_indexes' }])

    const agentMigration = db
      .prepare('SELECT version, name FROM schema_migrations WHERE version = 5')
      .all() as Array<{ version: number; name: string }>
    expect(agentMigration).toEqual([{ version: 5, name: 'agent_runtime_baseline' }])
    const agentJobMigration = db
      .prepare('SELECT version, name FROM schema_migrations WHERE version = 6')
      .all() as Array<{ version: number; name: string }>
    expect(agentJobMigration).toEqual([{ version: 6, name: 'agent_job_confirmation_and_leases' }])
    const agentPricingMigration = db
      .prepare('SELECT version, name FROM schema_migrations WHERE version = 7')
      .all() as Array<{ version: number; name: string }>
    expect(agentPricingMigration).toEqual([{ version: 7, name: 'agent_model_pricing' }])
    const agentSkillMigration = db
      .prepare('SELECT version, name FROM schema_migrations WHERE version = 8')
      .all() as Array<{ version: number; name: string }>
    expect(agentSkillMigration).toEqual([{ version: 8, name: 'agent_skills_and_plugins' }])
    const agentContextMigration = db
      .prepare('SELECT version, name FROM schema_migrations WHERE version = 9')
      .all() as Array<{ version: number; name: string }>
    expect(agentContextMigration).toEqual([{ version: 9, name: 'agent_model_context_window' }])
    const agentMemoryMigration = db
      .prepare('SELECT version, name FROM schema_migrations WHERE version = 10')
      .all() as Array<{ version: number; name: string }>
    expect(agentMemoryMigration).toEqual([{ version: 10, name: 'agent_memory_learning_governance' }])
    const agentMemoryDedupeMigration = db
      .prepare('SELECT version, name FROM schema_migrations WHERE version = 11')
      .all() as Array<{ version: number; name: string }>
    expect(agentMemoryDedupeMigration).toEqual([{ version: 11, name: 'agent_memory_dedupe' }])
    // v11 的真实列与索引必须落到旧库上（防迁移写错列名/漏建索引）
    const memoryColumns = (db.prepare('PRAGMA table_info(agent_memory_records)').all() as Array<{ name: string }>).map(c => c.name)
    expect(memoryColumns).toContain('dedupe_key')
    expect(memoryColumns).toContain('repeat_count')
    expect(indexNames(db, 'agent_memory_records')).toContain('idx_agent_memory_dedupe')

    // 幂等：再跑一次不会重复插入或报错
    expect(() => migrate(shim as MigrationDb)).not.toThrow()
    const rows = db.prepare('SELECT COUNT(*) AS n FROM schema_migrations WHERE version = 8').get() as { n: number }
    expect(rows.n).toBe(1)
    db.close()
  })

  realDbIt('全新库按 v1→v4 顺序执行能建出索引且不重复建列（真实 SQLite）', () => {
    const db = openMemoryDb()
    expect(() => {
      for (const migration of migrations) migration.up(db as MigrationDb)
    }).not.toThrow()

    expect(indexNames(db, 'task_runs')).toEqual(
      expect.arrayContaining(['idx_task_runs_task_id', 'idx_task_runs_store_id', 'idx_task_runs_status'])
    )
    expect(indexNames(db, 'task_step_results')).toEqual(
      expect.arrayContaining(['idx_task_step_results_run_id', 'idx_task_step_results_run_step'])
    )

    const storeColumns = (db.prepare('PRAGMA table_info(stores)').all() as Array<{ name: string }>).map(c => c.name)
    expect(storeColumns.filter(c => c === 'license_name')).toHaveLength(1)
    expect(storeColumns.filter(c => c === 'license_no')).toHaveLength(1)

    const runColumns = (db.prepare('PRAGMA table_info(task_runs)').all() as Array<{ name: string }>).map(c => c.name)
    expect(runColumns.filter(c => c === 'status_reason')).toHaveLength(1)
    const profileColumns = (db.prepare('PRAGMA table_info(agent_model_profiles)').all() as Array<{ name: string }>).map(c => c.name)
    expect(profileColumns.filter(c => c === 'pricing_json')).toHaveLength(1)

    // v40：达人邀约功能彻底移除 —— 功能列与专属表都不该再出现在最终库结构里
    const taskColumns = (db.prepare('PRAGMA table_info(tasks)').all() as Array<{ name: string }>).map(c => c.name)
    expect(taskColumns).not.toContain('kind')
    expect(taskColumns).not.toContain('source')
    expect(taskColumns).not.toContain('campaign_id')
    const inviteTables = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('invite_campaigns','invite_records','creator_profiles','invite_scripts','invite_product_sets','invite_events','invite_history')").all() as Array<{ name: string }>).map(r => r.name)
    expect(inviteTables).toEqual([])
    db.close()
  })

  realDbIt('v33 回填旧前缀任务，并把 invite_history 复制成逐人记录（真实 SQLite）', () => {
    const db = openMemoryDb()
    db.exec(`
      CREATE TABLE tasks (id TEXT PRIMARY KEY, name TEXT NOT NULL, created_at INTEGER NOT NULL);
      CREATE TABLE invite_history (
        id TEXT PRIMARY KEY, store_id TEXT NOT NULL, platform TEXT NOT NULL, nickname TEXT NOT NULL,
        finder_username TEXT, task_id TEXT, run_id TEXT, invited_at INTEGER NOT NULL
      );
      INSERT INTO tasks (id, name, created_at) VALUES
        ('t1', '达人邀约 · 抖店 · 美妆 · 最多 40 位', 1000),
        ('t2', '普通采集任务', 2000);
      INSERT INTO invite_history VALUES
        ('inv_1', 's1', '抖店', '力哥', NULL, 't1', 'r1', 3000),
        ('inv_2', 's1', '抖店', '九零后老母亲', 'finder_9', 't1', 'r1', 4000);
    `)
    apply(db, 33)

    const kinds = db.prepare('SELECT id, kind FROM tasks ORDER BY id').all() as Array<{ id: string; kind: string }>
    expect(kinds).toEqual([{ id: 't1', kind: 'creator_invite' }, { id: 't2', kind: 'custom' }])

    const records = db.prepare('SELECT nickname, creator_key, identity_level, status, status_source FROM invite_records ORDER BY nickname').all() as Array<{ nickname: string; creator_key: string; identity_level: string; status: string; status_source: string }>
    expect(records).toHaveLength(2)
    expect(records).toEqual(expect.arrayContaining([
      { nickname: '力哥', creator_key: 'n:力哥', identity_level: 'nickname', status: 'sent', status_source: 'local' },
      { nickname: '九零后老母亲', creator_key: 'u:finder_9', identity_level: 'username', status: 'sent', status_source: 'local' }
    ]))
    db.close()
  })

  realDbIt('v40 删除达人邀约的任务/运行/结果与专属表，普通任务原样保留（真实 SQLite）', () => {
    const db = openMemoryDb()
    db.exec(`
      CREATE TABLE tasks (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, store_scope TEXT, status TEXT NOT NULL,
        schedule_json TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
        last_fired_at INTEGER, kind TEXT NOT NULL DEFAULT 'custom',
        source TEXT NOT NULL DEFAULT 'manual', campaign_id TEXT
      );
      CREATE TABLE task_steps (id TEXT PRIMARY KEY, task_id TEXT NOT NULL, step_index INTEGER NOT NULL, type TEXT NOT NULL, input_json TEXT NOT NULL, timeout_ms INTEGER NOT NULL, retry_limit INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE task_runs (id TEXT PRIMARY KEY, task_id TEXT NOT NULL, store_id TEXT NOT NULL, status TEXT NOT NULL, current_step INTEGER, started_at INTEGER, finished_at INTEGER, error_code TEXT, error_message TEXT, status_reason TEXT);
      CREATE TABLE task_step_results (id TEXT PRIMARY KEY, run_id TEXT NOT NULL, step_index INTEGER NOT NULL, kind TEXT NOT NULL, payload_json TEXT, artifact_path TEXT, artifact_sha256 TEXT, created_at INTEGER NOT NULL);
      CREATE TABLE invite_history (id TEXT PRIMARY KEY, store_id TEXT NOT NULL, platform TEXT NOT NULL, nickname TEXT NOT NULL, invited_at INTEGER NOT NULL);
      INSERT INTO tasks (id, name, status, created_at, updated_at, kind) VALUES
        ('invite_task', '达人邀约 · 抖店', 'active', 1, 1, 'creator_invite'),
        ('normal_task', '普通采集任务', 'active', 2, 2, 'custom');
      INSERT INTO task_steps (id, task_id, step_index, type, input_json, timeout_ms) VALUES
        ('invite_step', 'invite_task', 0, 'navigate', '{}', 1000),
        ('normal_step', 'normal_task', 0, 'navigate', '{}', 1000);
      INSERT INTO task_runs (id, task_id, store_id, status) VALUES
        ('invite_run', 'invite_task', 's1', 'succeeded'),
        ('normal_run', 'normal_task', 's1', 'succeeded');
      INSERT INTO task_step_results (id, run_id, step_index, kind, created_at) VALUES
        ('invite_result', 'invite_run', 0, 'executed', 1),
        ('normal_result', 'normal_run', 0, 'executed', 1);
    `)
    apply(db, 40)

    expect(db.prepare("SELECT id FROM tasks WHERE id='invite_task'").get()).toBeUndefined()
    expect(db.prepare("SELECT id FROM task_steps WHERE task_id='invite_task'").get()).toBeUndefined()
    expect(db.prepare("SELECT id FROM task_runs WHERE task_id='invite_task'").get()).toBeUndefined()
    expect(db.prepare("SELECT id FROM task_step_results WHERE id='invite_result'").get()).toBeUndefined()
    // 普通任务与它的步骤/运行/结果一条都不能少
    expect(db.prepare("SELECT id FROM tasks WHERE id='normal_task'").get()).toEqual({ id: 'normal_task' })
    expect(db.prepare("SELECT id FROM task_steps WHERE task_id='normal_task'").get()).toEqual({ id: 'normal_step' })
    expect(db.prepare("SELECT id FROM task_runs WHERE task_id='normal_task'").get()).toEqual({ id: 'normal_run' })
    expect(db.prepare("SELECT id FROM task_step_results WHERE id='normal_result'").get()).toEqual({ id: 'normal_result' })
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'invite_%'").all()
    expect(tables).toEqual([])
    const columns = (db.prepare('PRAGMA table_info(tasks)').all() as Array<{ name: string }>).map(c => c.name)
    expect(columns).not.toContain('kind')
    expect(columns).not.toContain('source')
    expect(columns).not.toContain('campaign_id')
    db.close()
  })

  realDbIt('索引列与查询实际用到的列一致（防索引写错列）', () => {
    const db = createLegacyV3Database()
    apply(db, 4)

    const runIndexCols = (db.prepare('PRAGMA index_info(idx_task_runs_status)').all() as Array<{ name: string }>).map(c => c.name)
    expect(runIndexCols).toEqual(['status', 'task_id'])

    const stepIndexCols = (db.prepare('PRAGMA index_info(idx_task_step_results_run_step)').all() as Array<{ name: string }>).map(c => c.name)
    expect(stepIndexCols).toEqual(['run_id', 'step_index'])
    db.close()
  })

  realDbIt('getCurrentVersion：schema_migrations 不存在（新库）按 0 处理，不抛错（真实 SQLite）', () => {
    const db = openMemoryDb()
    // 不建任何表：SELECT 报 "no such table" 必须被识别为"新库"（返回 0），而不是启动失败
    expect(getCurrentVersion(db as MigrationDb)).toBe(0)
    db.close()
  })

  it('getCurrentVersion：非"表不存在"的读失败（如 SQLITE_BUSY）原样上抛，绝不误判成新库', () => {
    // 模拟杀软/同步盘短暂锁库：prepare() 正常返回语句，get() 抛 SQLITE_BUSY。
    // 旧行为会把这类瞬时失败 catch 成"新库"（返回 0）→ 从 v1 重放迁移 → 健康库上必炸。
    const busyError = Object.assign(new Error('database is locked'), { code: 'SQLITE_BUSY' })
    const db = {
      exec: () => undefined,
      prepare: () => ({
        all: () => { throw busyError },
        get: () => { throw busyError },
        run: () => { throw busyError }
      }),
      close: () => undefined
    }
    expect(() => getCurrentVersion(db as unknown as MigrationDb)).toThrow(busyError)
  })
})

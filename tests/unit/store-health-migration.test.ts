import { describe, expect, it } from 'vitest'
import { createRequire } from 'node:module'
import { migrations } from '../../apps/desktop/src/main/db/migrations'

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

describe('迁移 49：store_health_reports', () => {
  it('版本号唯一且严格递增，报告表迁移排在最后', () => {
    const versions = migrations.map(migration => migration.version)
    expect(new Set(versions).size).toBe(versions.length)
    expect([...versions].sort((a, b) => a - b)).toEqual(versions)
    expect(migrations[migrations.length - 1].name).toBe('store_health_reports')
  })

  realDbIt('能在空库上建表并保存一条报告索引', () => {
    if (!DatabaseSync) throw new Error('node:sqlite 不可用')
    const db = new DatabaseSync(':memory:')
    try {
      const migration = migrations.find(item => item.version === 49)
      expect(migration).toBeDefined()
      migration!.up(db as never)
      db.prepare(`INSERT INTO store_health_reports (id, scope, store_count, active_store_count, finding_count, score, report_json, created_at)
        VALUES ('health_1', 'all', 4, 3, 9, 71, '{}', 1000)`).run()
      const row = db.prepare('SELECT score, store_count FROM store_health_reports WHERE id = ?').get('health_1') as { score: number; store_count: number }
      expect(row.score).toBe(71)
      expect(row.store_count).toBe(4)
      migration!.down(db as never)
      expect(db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='store_health_reports'").get()).toBeUndefined()
    } finally { db.close() }
  })
})

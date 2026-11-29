/**
 * 数据库连接管理
 * 使用 better-sqlite3 (§2.1)
 */

import { app } from 'electron'
import { join } from 'path'
import { copyFileSync, mkdirSync, readdirSync, rmSync, statSync } from 'fs'
import { getCurrentVersion, migrate, migrations } from './migrations'
import { logMain } from '../services/logger'
import type Database from 'better-sqlite3'

let db: Database.Database | null = null

/**
 * 获取数据库路径
 */
export function getDatabasePath(): string {
  return join(app.getPath('userData'), 'shopilot.db')
}

/**
 * 初始化数据库连接
 */
export function initDatabase(): Database.Database {
  if (db) {
    return db
  }

  // 动态导入 better-sqlite3 以避免类型错误
  const Database = require('better-sqlite3')
  const dbPath = getDatabasePath()
  
  db = new Database(dbPath) as Database.Database

  // §5 前言：连接级 PRAGMA，必须在事务外执行
  db.pragma('journal_mode = WAL')
  db.pragma('foreign_keys = ON')
  // busy_timeout：默认是 0，意味着**一旦有第二个连接持锁就立刻抛 SQLITE_BUSY**
  // （实测本机 busy_timeout=0）。本项目确实会出现第二个连接：备份/恢复/巡检用只读连接打开
  // 同一个库文件（backup-manager），杀软与同步盘偶尔也会碰一下。表现为随机"保存失败"，
  // 7×24 挂机下极难复现定位（2026-09-28 审查确认）。
  db.pragma('busy_timeout = 5000')
  // synchronous：显式写死 FULL。默认值在 WAL 下历史变过口径，业务库宁可慢一点也别赌默认。
  db.pragma('synchronous = FULL')

  // 迁移前把当前库另存一份（只在"确有待执行迁移"时做，正常启动零成本）。
  // 迁移是单向的：v37 删商品表、v40 删邀约数据，一次失败或误升级都没有回头路。
  backupBeforeMigration(db, dbPath)

  // 执行迁移
  migrate(db)
  
  return db
}

/**
 * 迁移前快照：`userData/pre-migration/shopilot-v<当前版本>.db`。
 *
 * 为什么必须做：migrate() 的每个版本虽然各自在事务里，但"应用到一半失败"会把库留在
 * 中间版本；而 v37/v40 这类删除型迁移一旦提交就无法回滚。此前只能指望用户恰好有
 * 24h 自动备份。快照用 checkpoint + 文件复制（启动期没有其它连接，复制到的就是一致态）。
 * 只保留最近 3 份，避免每次升级都长期占一份整库大小。失败不阻断启动，但如实记日志。
 */
function backupBeforeMigration(database: Database.Database, dbPath: string): void {
  try {
    const current = getCurrentVersion(database)
    const latest = migrations[migrations.length - 1].version
    if (current <= 0 || current >= latest) return
    const dir = join(app.getPath('userData'), 'pre-migration')
    mkdirSync(dir, { recursive: true })
    // 把 WAL 里已提交的内容并回主文件，复制才不会漏最近写入
    try { database.pragma('wal_checkpoint(TRUNCATE)') } catch { /* 复制主文件仍可用 */ }
    const target = join(dir, `shopilot-v${current}.db`)
    copyFileSync(dbPath, target)
    logMain('info', `[migration] 已创建迁移前快照 v${current} → ${target}`)
    // 只留最近 3 份（按 mtime），其余删掉；单个删不掉不影响本次迁移
    const keep = readdirSync(dir)
      .filter(name => /^shopilot-v\d+\.db$/.test(name))
      .map(name => ({ name, mtime: statSync(join(dir, name)).mtimeMs }))
      .sort((a, b) => b.mtime - a.mtime)
      .slice(3)
    for (const item of keep) {
      try { rmSync(join(dir, item.name), { force: true }) } catch { /* 下次再清 */ }
    }
  } catch (error: any) {
    try { logMain('warn', `[migration] 迁移前快照失败（继续迁移）：${String(error?.message || error).slice(0, 200)}`) } catch { /* ignore */ }
  }
}

/**
 * 获取数据库实例
 */
export function getDatabase(): Database.Database {
  if (!db) {
    throw new Error('Database not initialized. Call initDatabase() first.')
  }
  return db
}

/**
 * 关闭数据库连接
 */
export function closeDatabase(): void {
  if (db) {
    db.close()
    db = null
  }
}

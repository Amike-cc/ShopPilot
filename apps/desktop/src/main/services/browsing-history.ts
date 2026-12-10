/**
 * 浏览历史（2026-12-10）：按店铺隔离，同一 URL 只留一行（访问次数 + 最近访问时间）。
 *
 * 为什么按店铺：两家店是不同登录身份，B 店不该看到 A 店去过哪些后台页面。
 * 为什么同一 URL 合并：后台首页会被反复打开，逐条堆积既没用又让列表不可读；
 * Chrome 同样按 URL 合并并显示访问次数。
 *
 * 所有查询函数都把 `db` 作为可注入参数（默认 getDatabase()），单测可以用内存库直接跑。
 */
import type Database from 'better-sqlite3'
import { randomUUID } from 'crypto'
import { getDatabase } from '../db/database'
import { logMain } from './logger'

/** 每店最多保留的条数：超出后按 visited_at 淘汰最旧的（防止无上限增长） */
export const MAX_HISTORY_ROWS_PER_STORE = 2000
export const DEFAULT_HISTORY_LIMIT = 200

export interface HistoryRow {
  id: string
  storeId: string
  url: string
  title: string
  visitedAt: number
  visitCount: number
}

/**
 * 可以记录的 URL：只认 http/https。
 * 内建页（about:blank）、本地文件、data: 都不是"浏览过的网页"，写进去只会污染列表。
 */
export function normalizeHistoryUrl(url: unknown): string | null {
  const raw = String(url ?? '').trim()
  if (!raw) return null
  try {
    const parsed = new URL(raw)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
    return parsed.toString()
  } catch { return null }
}

export interface RecordVisitInput { storeId: string; url: string; title?: string | null }

/** 记录一次访问：同店同 URL 合并（时间与次数更新），之后按上限淘汰最旧的行。 */
export function recordVisit(input: RecordVisitInput, db: Database.Database = getDatabase()): void {
  const url = normalizeHistoryUrl(input.url)
  if (!url || !input.storeId) return
  const title = String(input.title ?? '').trim().slice(0, 300)
  const now = Date.now()
  try {
    db.prepare(`
      INSERT INTO browsing_history(id, store_id, url, title, visited_at, visit_count)
      VALUES(?, ?, ?, ?, ?, 1)
      ON CONFLICT(store_id, url) DO UPDATE SET
        visited_at = excluded.visited_at,
        visit_count = browsing_history.visit_count + 1,
        title = CASE WHEN excluded.title <> '' THEN excluded.title ELSE browsing_history.title END
    `).run(randomUUID(), input.storeId, url, title, now)
    db.prepare(`
      DELETE FROM browsing_history WHERE store_id = ? AND id NOT IN (
        SELECT id FROM browsing_history WHERE store_id = ? ORDER BY visited_at DESC LIMIT ?
      )
    `).run(input.storeId, input.storeId, MAX_HISTORY_ROWS_PER_STORE)
  } catch (error) {
    // 历史只是辅助功能：写失败不能影响页面导航
    logMain('warn', `[history] 记录失败 store=${input.storeId}: ${String((error as Error)?.message || error).slice(0, 160)}`)
  }
}

/** 标题是异步到达的（page-title-updated 晚于 did-navigate）：只补标题，不增加访问次数。 */
export function updateHistoryTitle(input: RecordVisitInput, db: Database.Database = getDatabase()): void {
  const url = normalizeHistoryUrl(input.url)
  const title = String(input.title ?? '').trim().slice(0, 300)
  if (!url || !input.storeId || !title) return
  try {
    db.prepare('UPDATE browsing_history SET title = ? WHERE store_id = ? AND url = ?').run(title, input.storeId, url)
  } catch { /* 同上：辅助功能失败不影响导航 */ }
}

export interface ListHistoryInput { storeId?: string; query?: string; limit?: number }

export function listHistory(input: ListHistoryInput = {}, db: Database.Database = getDatabase()): HistoryRow[] {
  const limit = Math.min(1000, Math.max(1, Number(input.limit) || DEFAULT_HISTORY_LIMIT))
  const clauses: string[] = []
  const params: unknown[] = []
  if (input.storeId) { clauses.push('store_id = ?'); params.push(input.storeId) }
  const query = String(input.query ?? '').trim()
  if (query) { clauses.push('(url LIKE ? OR title LIKE ?)'); params.push(`%${query}%`, `%${query}%`) }
  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''
  const rows = db.prepare(`SELECT id, store_id, url, title, visited_at, visit_count FROM browsing_history ${where} ORDER BY visited_at DESC LIMIT ?`).all(...params, limit) as Array<Record<string, unknown>>
  return rows.map(row => ({
    id: String(row.id),
    storeId: String(row.store_id),
    url: String(row.url),
    title: String(row.title || ''),
    visitedAt: Number(row.visited_at) || 0,
    visitCount: Number(row.visit_count) || 1
  }))
}

export function deleteHistory(id: string, db: Database.Database = getDatabase()): boolean {
  const info = db.prepare('DELETE FROM browsing_history WHERE id = ?').run(String(id))
  return Number(info.changes) > 0
}

export function clearHistory(storeId: string | undefined, db: Database.Database = getDatabase()): number {
  const info = storeId
    ? db.prepare('DELETE FROM browsing_history WHERE store_id = ?').run(storeId)
    : db.prepare('DELETE FROM browsing_history').run()
  return Number(info.changes) || 0
}

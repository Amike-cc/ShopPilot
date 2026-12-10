/**
 * 书签管理器
 * §5.8 bookmarks 表
 */

import { getDatabase } from '../db/database'
import { randomBytes } from 'crypto'
import { platformEntryRoutes } from '@shared/constants/platforms'

export interface Bookmark {
  id: string
  storeId: string | null
  title: string
  url: string
  /** 所属文件夹；null = 根级（单层文件夹，不做树） */
  folderId: string | null
  orderIndex: number
  source: string
  createdAt: number
}

export interface BookmarkFolder {
  id: string
  storeId: string | null
  name: string
  orderIndex: number
  createdAt: number
}

/**
 * 生成书签 ID
 */
function generateBookmarkId(): string {
  return `bookmark_${randomBytes(16).toString('hex')}`
}

function mapBookmarkRow(r: any): Bookmark {
  return {
    id: r.id,
    storeId: r.store_id ?? null,
    title: r.title,
    url: r.url,
    folderId: r.folder_id ?? null,
    orderIndex: r.order_index,
    source: r.source,
    createdAt: r.created_at
  }
}

/**
 * 列出书签 - §6.2
 */
export function listBookmarks(storeId?: string): Bookmark[] {
  const db = getDatabase()
  
  if (storeId) {
    return (db.prepare(`
      SELECT * FROM bookmarks 
      WHERE store_id = ? OR store_id IS NULL
      ORDER BY order_index ASC
    `).all(storeId) as any[]).map(mapBookmarkRow)
  } else {
    return (db.prepare(`
      SELECT * FROM bookmarks 
      WHERE store_id IS NULL
      ORDER BY order_index ASC
    `).all() as any[]).map(mapBookmarkRow)
  }
}

/**
 * 创建书签 - §6.2
 */
export function createBookmark(input: {
  storeId?: string
  url: string
  title: string
  folderId?: string | null
}): Bookmark {
  const db = getDatabase()
  const now = Date.now()
  const bookmarkId = generateBookmarkId()
  
  // 获取下一个 order_index
  const maxOrder = db.prepare(`
    SELECT MAX(order_index) as max_order 
    FROM bookmarks 
    WHERE store_id IS ? OR (store_id IS NULL AND ? IS NULL)
  `).get(input.storeId || null, input.storeId || null) as { max_order: number } | undefined
  
  const orderIndex = (maxOrder?.max_order ?? -1) + 1
  
  const bookmark = {
    id: bookmarkId,
    storeId: input.storeId || null,
    title: input.title,
    url: input.url,
    folderId: input.folderId || null,
    orderIndex,
    source: 'manual',
    createdAt: now
  }
  
  db.prepare(`
    INSERT INTO bookmarks (id, store_id, title, url, folder_id, order_index, source, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    bookmark.id,
    bookmark.storeId,
    bookmark.title,
    bookmark.url,
    bookmark.folderId,
    bookmark.orderIndex,
    bookmark.source,
    bookmark.createdAt
  )
  
  return bookmark
}

/**
 * 删除书签 - §6.2
 */
export function deleteBookmark(bookmarkId: string): boolean {
  const db = getDatabase()
  const info = db.prepare('DELETE FROM bookmarks WHERE id = ?').run(bookmarkId)
  return info.changes > 0
}

/**
 * 编辑书签（标题/网址/所属文件夹）。
 *
 * 只更新传进来的字段：undefined = 不改，folderId 显式 null = 移到根级。
 * 返回更新后的整行（界面据此就地刷新，不必整表重读）。
 */
export function updateBookmark(
  bookmarkId: string,
  patch: { title?: string; url?: string; folderId?: string | null },
  db = getDatabase()
): Bookmark | null {
  const sets: string[] = []
  const params: unknown[] = []
  if (typeof patch.title === 'string') { sets.push('title = ?'); params.push(patch.title.trim().slice(0, 300)) }
  if (typeof patch.url === 'string') { sets.push('url = ?'); params.push(patch.url.trim()) }
  if (patch.folderId !== undefined) {
    sets.push('folder_id = ?')
    params.push(patch.folderId === null ? null : String(patch.folderId))
  }
  if (!sets.length) return null
  const info = db.prepare(`UPDATE bookmarks SET ${sets.join(', ')} WHERE id = ?`).run(...params, bookmarkId)
  if (!Number(info.changes)) return null
  const row = db.prepare('SELECT * FROM bookmarks WHERE id = ?').get(bookmarkId) as any
  return row ? mapBookmarkRow(row) : null
}

function mapFolderRow(r: any): BookmarkFolder {
  return {
    id: r.id,
    storeId: r.store_id ?? null,
    name: r.name,
    orderIndex: r.order_index,
    createdAt: r.created_at
  }
}


export interface BookmarkWithScope extends Bookmark {
  /** LEFT JOIN：店铺被彻底删除后书签仍在（收藏比店重要），此时为 null */
  storeName: string | null
  storePlatform: string | null
  folderName: string | null
}

export interface BookmarkQuery {
  /** 只看这家店（不含全局）；省略 = 全部 */
  storeId?: string
  /** 关键词：标题或网址 */
  query?: string
}

/**
 * 全部书签（书签全局视图）。
 *
 * 与 listBookmarks 的区别：那个按"当前店铺可见性"取（该店 + 全局），给右侧栏用；
 * 这个跨店铺取全部并带店铺名与文件夹名，给 shopilot://bookmarks 页面用。
 */
export function listAllBookmarks(filter: BookmarkQuery = {}, db = getDatabase()): BookmarkWithScope[] {
  const clauses: string[] = []
  const params: string[] = []
  if (filter.storeId) { clauses.push('b.store_id = ?'); params.push(filter.storeId) }
  const keyword = String(filter.query ?? '').trim()
  if (keyword) {
    clauses.push("(b.title LIKE ? OR b.url LIKE ?)")
    params.push(`%${keyword}%`, `%${keyword}%`)
  }
  const where = clauses.length ? 'WHERE ' + clauses.join(' AND ') : ''
  const rows = db.prepare(`
    SELECT b.*, s.name AS store_name, s.platform AS store_platform, f.name AS folder_name
    FROM bookmarks b
    LEFT JOIN stores s ON s.id = b.store_id
    LEFT JOIN bookmark_folders f ON f.id = b.folder_id
    ${where}
    ORDER BY b.store_id IS NOT NULL, s.name ASC, b.order_index ASC, b.created_at ASC
  `).all(...params) as any[]
  return rows.map(row => ({
    ...mapBookmarkRow(row),
    storeName: row.store_name == null ? null : String(row.store_name),
    storePlatform: row.store_platform == null ? null : String(row.store_platform),
    folderName: row.folder_name == null ? null : String(row.folder_name)
  }))
}

/** 全部文件夹（含各店铺的），带店铺名；给全局视图分组用 */
export function listAllBookmarkFolders(db = getDatabase()): Array<BookmarkFolder & { storeName: string | null }> {
  const rows = db.prepare(`
    SELECT f.*, s.name AS store_name
    FROM bookmark_folders f
    LEFT JOIN stores s ON s.id = f.store_id
    ORDER BY f.store_id IS NOT NULL, s.name ASC, f.order_index ASC
  `).all() as any[]
  return rows.map(row => ({ ...mapFolderRow(row), storeName: row.store_name == null ? null : String(row.store_name) }))
}
/** 列出文件夹（storeId 给定时 = 该店铺 + 全局） */
export function listBookmarkFolders(storeId?: string, db = getDatabase()): BookmarkFolder[] {
  const rows = storeId
    ? db.prepare('SELECT * FROM bookmark_folders WHERE store_id = ? OR store_id IS NULL ORDER BY order_index ASC').all(storeId)
    : db.prepare('SELECT * FROM bookmark_folders WHERE store_id IS NULL ORDER BY order_index ASC').all()
  return (rows as any[]).map(mapFolderRow)
}

export function createBookmarkFolder(input: { storeId?: string; name: string }, db = getDatabase()): BookmarkFolder {
  const storeId = input.storeId || null
  const maxOrder = db.prepare('SELECT MAX(order_index) AS max_order FROM bookmark_folders WHERE store_id IS ? OR (store_id IS NULL AND ? IS NULL)').get(storeId, storeId) as { max_order?: number } | undefined
  const folder: BookmarkFolder = {
    id: `folder_${randomBytes(12).toString('hex')}`,
    storeId,
    name: input.name.trim().slice(0, 80),
    orderIndex: (maxOrder?.max_order ?? -1) + 1,
    createdAt: Date.now()
  }
  db.prepare('INSERT INTO bookmark_folders(id, store_id, name, order_index, created_at) VALUES(?, ?, ?, ?, ?)')
    .run(folder.id, folder.storeId, folder.name, folder.orderIndex, folder.createdAt)
  return folder
}

export function renameBookmarkFolder(folderId: string, name: string, db = getDatabase()): boolean {
  const trimmed = name.trim().slice(0, 80)
  if (!trimmed) return false
  const info = db.prepare('UPDATE bookmark_folders SET name = ? WHERE id = ?').run(trimmed, folderId)
  return Number(info.changes) > 0
}

/** 删除文件夹：里面的书签**回到根级**（不连带删除，收藏比结构重要） */
export function deleteBookmarkFolder(folderId: string, db = getDatabase()): boolean {
  const dbx = db
  const moved = dbx.prepare('UPDATE bookmarks SET folder_id = NULL WHERE folder_id = ?').run(folderId)
  const info = dbx.prepare('DELETE FROM bookmark_folders WHERE id = ?').run(folderId)
  return Number(info.changes) > 0 || Number(moved.changes) > 0
}

/**
 * 获取平台入口路由（来自适配器）
 * §16 平台适配层 + §5.8 source=entry_route
 *
 * 入口清单集中定义在 shared/constants/platforms.ts（国内四家：拼多多/微信小店/快手小店/抖店），
 * 这里的返回值为只读展示缓存，不写入 bookmarks 表（避免与用户自建收藏重复）。
 */
export function getEntryRoutes(platform: string): Bookmark[] {
  const routes = platformEntryRoutes(platform)

  return routes.map((route, index) => ({
    id: `entry_${platform}_${index}`,
    storeId: null,
    title: route.title,
    url: route.url,
    folderId: null,
    orderIndex: index,
    source: 'entry_route',
    createdAt: Date.now()
  }))
}

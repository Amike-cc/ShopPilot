/**
 * 书签编辑与单层文件夹（2026-12-10）。
 *
 * 用真实 SQLite 内存库 + 生产迁移：文件夹的删除语义（书签回到根级、不连带删除）最容易写错，
 * 必须在真实 SQL 上验证。
 */
import { describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { migrate } from '../../apps/desktop/src/main/db/migrations'
import {
  createBookmarkFolder,
  deleteBookmarkFolder,
  listBookmarkFolders,
  renameBookmarkFolder,
  updateBookmark
} from '../../apps/desktop/src/main/browser/bookmark-manager'

function makeDb(): Database.Database {
  const db = new Database(':memory:')
  migrate(db)
  return db
}

function seedBookmark(db: Database.Database, id: string, title = '后台', url = 'https://a.example.com/') {
  db.prepare('INSERT INTO bookmarks(id, store_id, title, url, folder_id, order_index, source, created_at) VALUES(?, NULL, ?, ?, NULL, 0, ?, ?)')
    .run(id, title, url, 'manual', Date.now())
}

describe('书签 · 编辑', () => {
  it('改标题/网址/文件夹，返回更新后的整行', () => {
    const db = makeDb()
    seedBookmark(db, 'b1')
    const folder = createBookmarkFolder({ name: '经营' }, db)
    const updated = updateBookmark('b1', { title: '商品管理', url: 'https://a.example.com/goods', folderId: folder.id }, db)
    expect(updated).toMatchObject({ title: '商品管理', url: 'https://a.example.com/goods', folderId: folder.id })
    db.close()
  })

  it('folderId 显式 null 表示移回根级；不存在的书签返回 null', () => {
    const db = makeDb()
    seedBookmark(db, 'b2')
    const folder = createBookmarkFolder({ name: '临时' }, db)
    updateBookmark('b2', { folderId: folder.id }, db)
    expect(updateBookmark('b2', { folderId: null }, db)?.folderId).toBeNull()
    expect(updateBookmark('missing', { title: 'x' }, db)).toBeNull()
    db.close()
  })
})

describe('书签 · 单层文件夹', () => {
  it('新建按顺序追加，可重命名', () => {
    const db = makeDb()
    const first = createBookmarkFolder({ name: '经营' }, db)
    const second = createBookmarkFolder({ name: '客服' }, db)
    expect(listBookmarkFolders(undefined, db).map(f => f.name)).toEqual(['经营', '客服'])
    expect(first.orderIndex).toBeLessThan(second.orderIndex)
    expect(renameBookmarkFolder(first.id, '  经营数据  ', db)).toBe(true)
    expect(listBookmarkFolders(undefined, db)[0].name).toBe('经营数据')
    // 空白名称必须拒绝，不能把文件夹改成空串
    expect(renameBookmarkFolder(second.id, '   ', db)).toBe(false)
    db.close()
  })

  it('删除文件夹时里面的书签回到根级，不连带删除', () => {
    const db = makeDb()
    seedBookmark(db, 'b3')
    const folder = createBookmarkFolder({ name: '归档' }, db)
    updateBookmark('b3', { folderId: folder.id }, db)
    expect(deleteBookmarkFolder(folder.id, db)).toBe(true)
    expect(listBookmarkFolders(undefined, db)).toHaveLength(0)
    const row = db.prepare('SELECT folder_id FROM bookmarks WHERE id = ?').get('b3') as { folder_id: string | null }
    expect(row.folder_id).toBeNull()
    db.close()
  })
})

/**
 * 书签全局视图（2026-12-10）：跨店铺取全部书签与文件夹。
 *
 * 关键差异点：右侧栏的 listBookmarks 是"当前店铺可见"（该店 + 全局），
 * 全局视图必须是"全部 + 带店铺名/文件夹名"，两套语义混淆就会出现"某家店的收藏在全局视图里消失"。
 */
import { describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { migrate } from '../../apps/desktop/src/main/db/migrations'
import { listAllBookmarks, listAllBookmarkFolders } from '../../apps/desktop/src/main/browser/bookmark-manager'

function makeDb(): Database.Database {
  const db = new Database(':memory:')
  migrate(db)
  db.pragma('foreign_keys = OFF')
  return db
}

function seedStore(db: Database.Database, id: string, name: string, platform = "抖店"): void {
  db.prepare("INSERT OR REPLACE INTO stores(id, name, platform, admin_url, status, avatar_color, created_at, updated_at) VALUES(?,?,?,?,?,?,?,?)")
    .run(id, name, platform, 'https://example.com/admin', 'online', '#6d4aff', Date.now(), Date.now())
}

function seedFolder(db: Database.Database, id: string, storeId: string | null, name: string, order = 0): void {
  db.prepare("INSERT OR REPLACE INTO bookmark_folders(id, store_id, name, order_index, created_at) VALUES(?,?,?,?,?)")
    .run(id, storeId, name, order, Date.now())
}

function seedBookmark(db: Database.Database, row: { id: string; storeId: string | null; title: string; url?: string; folderId?: string | null; order?: number }): void {
  db.prepare("INSERT OR REPLACE INTO bookmarks(id, store_id, title, url, folder_id, order_index, source, created_at) VALUES(?,?,?,?,?,?,?,?)")
    .run(row.id, row.storeId, row.title, row.url || 'https://fxg.jinritemai.com/ffa/home', row.folderId ?? null, row.order ?? 0, 'manual', Date.now())
}

describe('全部书签', () => {
  it('跨店铺取全：全局排最前，其余按店铺名，并带上店铺名与文件夹名', () => {
    const db = makeDb()
    seedStore(db, 's1', '柚子货架')
    seedStore(db, 's2', 'AAA 旗舰店')
    seedFolder(db, 'f1', 's1', '经营数据')
    seedBookmark(db, { id: 'g1', storeId: null, title: '全局入口' })
    seedBookmark(db, { id: 'a1', storeId: 's1', title: '商品管理', folderId: 'f1' })
    seedBookmark(db, { id: 'b1', storeId: 's2', title: '订单管理' })
    const rows = listAllBookmarks({}, db)
    expect(rows.map(row => row.id)).toEqual(['g1', 'b1', 'a1'])
    expect(rows[0].storeName).toBeNull()
    expect(rows[1].storeName).toBe('AAA 旗舰店')
    expect(rows[2].folderName).toBe('经营数据')
    expect(rows[2].storePlatform).toBe('抖店')
    db.close()
  })

  it('店铺被彻底删除后书签仍在，店铺名回落 null', () => {
    const db = makeDb()
    seedBookmark(db, { id: 'orphan', storeId: 'ghost', title: '孤儿收藏' })
    const rows = listAllBookmarks({}, db)
    expect(rows).toHaveLength(1)
    expect(rows[0].storeName).toBeNull()
    db.close()
  })

  it('按店铺筛选只看那家店（不含全局）', () => {
    const db = makeDb()
    seedStore(db, 's1', 'A 店')
    seedBookmark(db, { id: 'g1', storeId: null, title: '全局' })
    seedBookmark(db, { id: 'a1', storeId: 's1', title: 'A 的收藏' })
    expect(listAllBookmarks({ storeId: 's1' }, db).map(row => row.id)).toEqual(['a1'])
    db.close()
  })

  it('关键词同时匹配标题与网址', () => {
    const db = makeDb()
    seedBookmark(db, { id: 'x', storeId: null, title: '订单管理', url: 'https://fxg.jinritemai.com/ffa/order/list' })
    seedBookmark(db, { id: 'y', storeId: null, title: '商品管理', url: 'https://fxg.jinritemai.com/ffa/goods/list' })
    expect(listAllBookmarks({ query: '订单' }, db).map(row => row.id)).toEqual(['x'])
    expect(listAllBookmarks({ query: 'goods' }, db).map(row => row.id)).toEqual(['y'])
    db.close()
  })
})

describe('全部文件夹', () => {
  it('包含各店铺与全局的文件夹，并带店铺名，全局排最前', () => {
    const db = makeDb()
    seedStore(db, 's1', '柚子货架')
    seedFolder(db, 'f1', null, '通用')
    seedFolder(db, 'f2', 's1', '经营数据')
    const rows = listAllBookmarkFolders(db)
    expect(rows.map(row => row.id)).toEqual(['f1', 'f2'])
    expect(rows[0].storeName).toBeNull()
    expect(rows[1].storeName).toBe('柚子货架')
    db.close()
  })
})

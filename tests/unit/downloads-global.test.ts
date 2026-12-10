/**
 * 下载全局视图（2026-12-10）：跨店铺列出下载记录，按状态/店铺/关键词筛。
 *
 * 用真实 SQLite 内存库 + 生产迁移跑：这里最容易错的是"状态分组与 SQL 的 IN 列表不一致"和
 * "清空把进行中的也删了"，两种都只有真 SQL 才能测出来。
 */
import { describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { migrate } from '../../apps/desktop/src/main/db/migrations'
import { DOWNLOAD_STATE_GROUPS, downloadStateGroup, downloadStateGroupLabel, formatFileSize } from '../../packages/shared/src/browser-tools'
import { clearDownloadRecords, listAllDownloads } from '../../apps/desktop/src/main/browser/download-manager'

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

function seedDownload(db: Database.Database, row: { id: string; storeId: string; fileName?: string; state?: string; createdAt?: number; pageUrl?: string | null }): void {
  db.prepare("INSERT OR REPLACE INTO downloads(id, store_id, page_url, file_name, file_path, size_bytes, state, created_at, completed_at) VALUES(?,?,?,?,?,?,?,?,?)")
    .run(
      row.id,
      row.storeId,
      row.pageUrl === undefined ? "https://example.com/page" : row.pageUrl,
      row.fileName || 'file.pdf',
      'C:/downloads/' + (row.fileName || 'file.pdf'),
      2048,
      row.state || 'completed',
      row.createdAt || Date.now(),
      Date.now()
    )
}

describe('下载状态分组与文案', () => {
  it('进行中 / 已完成 / 未完成三组，脏值归未完成', () => {
    for (const state of ['progressing', 'in_progress', 'paused']) expect(downloadStateGroup(state)).toBe('active')
    expect(downloadStateGroup('completed')).toBe('done')
    for (const state of ['cancelled', 'interrupted', 'whatever', '', undefined]) expect(downloadStateGroup(state)).toBe('failed')
  })

  it('分组与 SQL 用的状态列表必须一致（否则筛选和清空会各按一套口径）', () => {
    for (const state of DOWNLOAD_STATE_GROUPS.active) expect(downloadStateGroup(state)).toBe('active')
    for (const state of DOWNLOAD_STATE_GROUPS.done) expect(downloadStateGroup(state)).toBe('done')
    for (const state of DOWNLOAD_STATE_GROUPS.failed) expect(downloadStateGroup(state)).toBe('failed')
  })

  it('文案：三组有中文，未知回落全部', () => {
    expect(downloadStateGroupLabel('active')).toBe('进行中')
    expect(downloadStateGroupLabel('done')).toBe('已完成')
    expect(downloadStateGroupLabel('failed')).toBe('未完成')
    expect(downloadStateGroupLabel('all')).toBe('全部')
  })

  it('文件大小：未知不冒充 0 B，跨单位换挡', () => {
    expect(formatFileSize(null)).toBe('—')
    expect(formatFileSize(-1)).toBe('—')
    expect(formatFileSize('abc')).toBe('—')
    expect(formatFileSize(512)).toBe('512 B')
    expect(formatFileSize(2048)).toBe('2.0 KB')
    expect(formatFileSize(5 * 1048576)).toBe('5.0 MB')
    expect(formatFileSize(3 * 1073741824)).toBe('3.00 GB')
  })
})

describe('跨店铺下载列表', () => {
  it('默认列出所有店铺，带店铺名，按时间倒序', () => {
    const db = makeDb()
    seedStore(db, 's1', '柚子货架')
    seedStore(db, 's2', '嘉年华', '微信小店')
    seedDownload(db, { id: 'a', storeId: 's1', fileName: 'a.pdf', createdAt: 1000 })
    seedDownload(db, { id: 'b', storeId: 's2', fileName: 'b.mp4', createdAt: 2000 })
    const rows = listAllDownloads({}, db)
    expect(rows.map(row => row.id)).toEqual(['b', 'a'])
    expect(rows[0].storeName).toBe('嘉年华')
    expect(rows[0].storePlatform).toBe('微信小店')
    db.close()
  })

  it('店铺已被彻底删除时记录仍在，店铺名回落 null（历史不该凭空消失）', () => {
    const db = makeDb()
    seedDownload(db, { id: 'orphan', storeId: 'ghost' })
    const rows = listAllDownloads({}, db)
    expect(rows).toHaveLength(1)
    expect(rows[0].storeName).toBeNull()
    db.close()
  })

  it('按店铺 / 状态 / 关键词筛选，三个条件可以叠加', () => {
    const db = makeDb()
    seedStore(db, 's1', 'A 店')
    seedStore(db, 's2', 'B 店')
    seedDownload(db, { id: 'a1', storeId: 's1', fileName: '面单.pdf', state: 'completed' })
    seedDownload(db, { id: 'a2', storeId: 's1', fileName: '视频.mp4', state: 'progressing' })
    seedDownload(db, { id: 'b1', storeId: 's2', fileName: '面单-2.pdf', state: 'completed' })
    expect(listAllDownloads({ storeId: 's1' }, db).map(r => r.id).sort()).toEqual(['a1', 'a2'])
    expect(listAllDownloads({ group: 'active' }, db).map(r => r.id)).toEqual(['a2'])
    expect(listAllDownloads({ query: '面单' }, db).map(r => r.id).sort()).toEqual(['a1', 'b1'])
    expect(listAllDownloads({ storeId: 's2', group: 'done', query: '面单' }, db).map(r => r.id)).toEqual(['b1'])
    db.close()
  })

  it('关键词也匹配来源页地址（用户记得"从哪下的"）', () => {
    const db = makeDb()
    seedDownload(db, { id: 'x', storeId: 's1', fileName: 'a.bin', pageUrl: 'https://fxg.jinritemai.com/order/list' })
    expect(listAllDownloads({ query: 'order/list' }, db).map(r => r.id)).toEqual(['x'])
    db.close()
  })

  it('上限生效且不超过 500', () => {
    const db = makeDb()
    for (let i = 0; i < 8; i++) seedDownload(db, { id: 'd' + i, storeId: 's1', createdAt: 1000 + i })
    expect(listAllDownloads({ limit: 3 }, db)).toHaveLength(3)
    expect(listAllDownloads({ limit: 9999 }, db)).toHaveLength(8)
    db.close()
  })
})

describe('清空下载记录', () => {
  it('默认只清已结束的：进行中的记录必须留下（否则用户再也停不掉它）', () => {
    const db = makeDb()
    seedDownload(db, { id: 'done', storeId: 's1', state: 'completed' })
    seedDownload(db, { id: 'cancel', storeId: 's1', state: 'cancelled' })
    seedDownload(db, { id: 'run', storeId: 's1', state: 'progressing' })
    expect(clearDownloadRecords({}, db)).toBe(2)
    expect(listAllDownloads({}, db).map(r => r.id)).toEqual(['run'])
    db.close()
  })

  it('指定进行中分组时一条都不清（返回 0，不偷偷违规）', () => {
    const db = makeDb()
    seedDownload(db, { id: 'run', storeId: 's1', state: 'paused' })
    expect(clearDownloadRecords({ group: 'active' }, db)).toBe(0)
    expect(listAllDownloads({}, db)).toHaveLength(1)
    db.close()
  })

  it('按店铺清空时不碰别的店', () => {
    const db = makeDb()
    seedDownload(db, { id: 'a', storeId: 's1', state: 'completed' })
    seedDownload(db, { id: 'b', storeId: 's2', state: 'completed' })
    expect(clearDownloadRecords({ storeId: 's1' }, db)).toBe(1)
    expect(listAllDownloads({}, db).map(r => r.id)).toEqual(['b'])
    db.close()
  })

  it('只清失败分组时保留已完成的', () => {
    const db = makeDb()
    seedDownload(db, { id: 'done', storeId: 's1', state: 'completed' })
    seedDownload(db, { id: 'bad', storeId: 's1', state: 'interrupted' })
    expect(clearDownloadRecords({ group: 'failed' }, db)).toBe(1)
    expect(listAllDownloads({}, db).map(r => r.id)).toEqual(['done'])
    db.close()
  })
})

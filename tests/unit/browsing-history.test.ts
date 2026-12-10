/**
 * 浏览历史（2026-12-10）：按店铺隔离、同 URL 合并、超出上限淘汰最旧。
 *
 * 用真实 SQLite 内存库 + 生产迁移跑，避免"SQL 写错但单测用假对象全绿"。
 */
import { describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { migrate } from '../../apps/desktop/src/main/db/migrations'
import {
  MAX_HISTORY_ROWS_PER_STORE,
  clearHistory,
  deleteHistory,
  listHistory,
  normalizeHistoryUrl,
  recordVisit,
  updateHistoryTitle
} from '../../apps/desktop/src/main/services/browsing-history'

function makeDb(): Database.Database {
  const db = new Database(':memory:')
  migrate(db)
  return db
}

describe('浏览历史 · URL 归一', () => {
  it('只接受 http/https；内建页、本地文件与 data 不记录', () => {
    expect(normalizeHistoryUrl('https://fxg.jinritemai.com/ffa/home?x=1#a')).toBe('https://fxg.jinritemai.com/ffa/home?x=1#a')
    expect(normalizeHistoryUrl('http://127.0.0.1:8080/a')).toBe('http://127.0.0.1:8080/a')
    for (const bad of ['about:blank', 'file:///C:/x.html', 'data:text/html,hi', '', '   ', 'not a url']) {
      expect(normalizeHistoryUrl(bad), bad).toBeNull()
    }
  })
})

describe('浏览历史 · 记录与查询', () => {
  it('同店同 URL 合并成一行：次数累加、标题取最新非空值', () => {
    const db = makeDb()
    recordVisit({ storeId: 's1', url: 'https://a.example.com/x', title: '' }, db)
    recordVisit({ storeId: 's1', url: 'https://a.example.com/x', title: '商品页' }, db)
    const rows = listHistory({ storeId: 's1' }, db)
    expect(rows).toHaveLength(1)
    expect(rows[0].visitCount).toBe(2)
    expect(rows[0].title).toBe('商品页')
    db.close()
  })

  it('按店铺隔离：A 店的历史不出现在 B 店列表里', () => {
    const db = makeDb()
    recordVisit({ storeId: 's1', url: 'https://a.example.com/1', title: 'A' }, db)
    recordVisit({ storeId: 's2', url: 'https://b.example.com/1', title: 'B' }, db)
    expect(listHistory({ storeId: 's1' }, db).map(r => r.title)).toEqual(['A'])
    expect(listHistory({ storeId: 's2' }, db).map(r => r.title)).toEqual(['B'])
    db.close()
  })

  it('关键词同时匹配标题与网址', () => {
    const db = makeDb()
    recordVisit({ storeId: 's1', url: 'https://a.example.com/order', title: '订单管理' }, db)
    recordVisit({ storeId: 's1', url: 'https://a.example.com/goods', title: '商品管理' }, db)
    expect(listHistory({ storeId: 's1', query: '订单' }, db)).toHaveLength(1)
    expect(listHistory({ storeId: 's1', query: 'goods' }, db)).toHaveLength(1)
    expect(listHistory({ storeId: 's1', query: '不存在' }, db)).toHaveLength(0)
    db.close()
  })

  it('标题异步到达时只补标题，不增加访问次数', () => {
    const db = makeDb()
    recordVisit({ storeId: 's1', url: 'https://a.example.com/x', title: '' }, db)
    updateHistoryTitle({ storeId: 's1', url: 'https://a.example.com/x', title: '后台首页' }, db)
    const rows = listHistory({ storeId: 's1' }, db)
    expect(rows[0].title).toBe('后台首页')
    expect(rows[0].visitCount).toBe(1)
    db.close()
  })

  it('删除单条与按店铺清空互不越界', () => {
    const db = makeDb()
    recordVisit({ storeId: 's1', url: 'https://a.example.com/1' }, db)
    recordVisit({ storeId: 's1', url: 'https://a.example.com/2' }, db)
    recordVisit({ storeId: 's2', url: 'https://b.example.com/1' }, db)
    const first = listHistory({ storeId: 's1' }, db)[0]
    expect(deleteHistory(first.id, db)).toBe(true)
    expect(listHistory({ storeId: 's1' }, db)).toHaveLength(1)
    expect(clearHistory('s1', db)).toBe(1)
    expect(listHistory({ storeId: 's1' }, db)).toHaveLength(0)
    expect(listHistory({ storeId: 's2' }, db)).toHaveLength(1)
    db.close()
  })

  it('超过每店上限时淘汰最旧的行', () => {
    const db = makeDb()
    const insert = db.prepare('INSERT INTO browsing_history(id, store_id, url, title, visited_at, visit_count) VALUES(?, ?, ?, ?, ?, 1)')
    for (let i = 0; i < MAX_HISTORY_ROWS_PER_STORE + 5; i += 1) {
      insert.run('h' + i, 's1', 'https://a.example.com/' + i, 'p' + i, 1000 + i)
    }
    recordVisit({ storeId: 's1', url: 'https://a.example.com/newest' }, db)
    const total = (db.prepare('SELECT COUNT(*) c FROM browsing_history WHERE store_id = ?').get('s1') as { c: number }).c
    expect(total).toBe(MAX_HISTORY_ROWS_PER_STORE)
    // 最新的那条一定还在，被淘汰的是最旧的（p0/p4）
    expect(listHistory({ storeId: 's1', limit: 1 }, db)[0].url.endsWith('/newest')).toBe(true)
    expect(listHistory({ storeId: 's1', query: 'p0' }, db)).toHaveLength(0)
    db.close()
  })
})

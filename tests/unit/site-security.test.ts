/**
 * 站点安全面板（连接协议 / 本站权限记录 / 移除）。
 *
 * 权限记录的读写走真实 SQLite 内存库 + 生产迁移：
 * "按 origin 删、按单条删"这种条件拼装最容易出错，用假对象测不出来。
 */
import { describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { migrate } from '../../apps/desktop/src/main/db/migrations'
import { describeBrowserConnection, sitePermissionDecisionLabel, sitePermissionLabel } from '../../packages/shared/src/browser-tools'
import { sitePermissionForgetSchema } from '../../packages/shared/src/schemas/browser'
import { clearSitePermissions, listSitePermissions, setSitePermission } from '../../apps/desktop/src/main/services/site-permissions'

function makeDb(): Database.Database {
  const db = new Database(':memory:')
  migrate(db)
  return db
}

describe('连接协议口径', () => {
  it('https 才算加密，并给出可用的 origin', () => {
    const info = describeBrowserConnection('https://fxg.jinritemai.com/ffa/home?x=1')
    expect(info.kind).toBe('secure')
    expect(info.secure).toBe(true)
    expect(info.origin).toBe('https://fxg.jinritemai.com')
    expect(info.label).toBe('加密连接')
  })

  it('http 是明文：不显示成安全，但仍给出 origin（清理/权限要按它作用）', () => {
    const info = describeBrowserConnection('http://127.0.0.1:8080/a')
    expect(info.kind).toBe('insecure')
    expect(info.secure).toBe(false)
    expect(info.origin).toBe('http://127.0.0.1:8080')
    expect(info.label).toBe('明文连接')
  })

  it('内部页/本地文件不算站点：origin 为 null，不能拿来清数据', () => {
    for (const url of ['about:blank', 'shopilot://workbench', 'file:///C:/x.html']) {
      const info = describeBrowserConnection(url)
      expect(info.origin, url).toBeNull()
      expect(info.secure, url).toBe(false)
    }
    expect(describeBrowserConnection('shopilot://newtab').kind).toBe('internal')
    expect(describeBrowserConnection('file:///C:/x.html').kind).toBe('local')
  })

  it('空地址与非 http(s) 协议不冒充站点', () => {
    expect(describeBrowserConnection('').label).toBe('空白页')
    expect(describeBrowserConnection(undefined).kind).toBe('unknown')
    expect(describeBrowserConnection('not a url').kind).toBe('unknown')
    const js = describeBrowserConnection('javascript:alert(1)')
    expect(js.kind).toBe('unknown')
    expect(js.origin).toBeNull()
  })
})

describe('权限文案', () => {
  it('已记住的 media 同时覆盖摄像头与麦克风', () => {
    expect(sitePermissionLabel('media')).toBe('摄像头/麦克风')
    expect(sitePermissionLabel('geolocation')).toBe('位置信息')
    // 未知权限原样返回，不编造中文名
    expect(sitePermissionLabel('usb')).toBe('usb')
    expect(sitePermissionLabel('')).toBe('未知权限')
  })

  it('决策只有 allow 显示为允许，脏值回落阻止', () => {
    expect(sitePermissionDecisionLabel('allow')).toBe('允许')
    expect(sitePermissionDecisionLabel('block')).toBe('阻止')
    expect(sitePermissionDecisionLabel(undefined)).toBe('阻止')
  })
})

describe('权限记录读写', () => {
  it('按店铺隔离：A 店的记录不出现在 B 店列表里', () => {
    const db = makeDb()
    setSitePermission('s1', 'https://a.example.com', 'media', 'allow', db)
    setSitePermission('s2', 'https://b.example.com', 'media', 'block', db)
    expect(listSitePermissions('s1', db)).toEqual([{ origin: 'https://a.example.com', permission: 'media', decision: 'allow', updatedAt: expect.any(Number) }])
    expect(listSitePermissions('s2', db).map(row => row.decision)).toEqual(['block'])
    db.close()
  })

  it('同店同 origin 同权限只留一行：再次写入是更新决策而不是追加', () => {
    const db = makeDb()
    setSitePermission('s1', 'https://a.example.com', 'media', 'allow', db)
    setSitePermission('s1', 'https://a.example.com', 'media', 'block', db)
    const rows = listSitePermissions('s1', db)
    expect(rows).toHaveLength(1)
    expect(rows[0].decision).toBe('block')
    db.close()
  })

  it('移除单条：只删指定 origin + permission，其它记录不受影响', () => {
    const db = makeDb()
    setSitePermission('s1', 'https://a.example.com', 'media', 'allow', db)
    setSitePermission('s1', 'https://b.example.com', 'media', 'allow', db)
    expect(clearSitePermissions('s1', 'https://a.example.com', 'media', db)).toBe(1)
    expect(listSitePermissions('s1', db).map(row => row.origin)).toEqual(['https://b.example.com'])
    db.close()
  })

  it('只给 origin 时清掉该站点的全部权限，别的站点留着', () => {
    const db = makeDb()
    setSitePermission('s1', 'https://a.example.com', 'media', 'allow', db)
    setSitePermission('s1', 'https://a.example.com', 'notifications', 'block', db)
    setSitePermission('s1', 'https://b.example.com', 'media', 'allow', db)
    expect(clearSitePermissions('s1', 'https://a.example.com', undefined, db)).toBe(2)
    expect(listSitePermissions('s1', db)).toHaveLength(1)
    db.close()
  })

  it('什么都不给时清空该店铺，不跨店', () => {
    const db = makeDb()
    setSitePermission('s1', 'https://a.example.com', 'media', 'allow', db)
    setSitePermission('s2', 'https://b.example.com', 'media', 'allow', db)
    expect(clearSitePermissions('s1', undefined, undefined, db)).toBe(1)
    expect(listSitePermissions('s1', db)).toHaveLength(0)
    expect(listSitePermissions('s2', db)).toHaveLength(1)
    db.close()
  })

  it('删不存在的记录回报 0，而不是假装成功', () => {
    const db = makeDb()
    expect(clearSitePermissions('s1', 'https://nope.example.com', undefined, db)).toBe(0)
    db.close()
  })
})

describe('permission:forget 参数', () => {
  it('省略 origin 表示整店清理', () => {
    expect(sitePermissionForgetSchema.safeParse({ storeId: 's1' }).success).toBe(true)
  })

  it('只给 permission 不给 origin 必须拒绝：否则会清掉整店的同名权限', () => {
    const parsed = sitePermissionForgetSchema.safeParse({ storeId: 's1', permission: 'media' })
    expect(parsed.success).toBe(false)
  })

  it('未知字段与非站点协议一律拒绝', () => {
    expect(sitePermissionForgetSchema.safeParse({ storeId: 's1', extra: 1 }).success).toBe(false)
    expect(sitePermissionForgetSchema.safeParse({ storeId: 's1', origin: 'not-a-url' }).success).toBe(false)
    // 非 http/https 的 origin 没有站点身份可谈：放过它只会删 0 条却回报成功
    expect(sitePermissionForgetSchema.safeParse({ storeId: 's1', origin: 'file:///C:/x.html' }).success).toBe(false)
    expect(sitePermissionForgetSchema.safeParse({ storeId: 's1', origin: 'https://a.example.com', permission: 'media' }).success).toBe(true)
  })
})

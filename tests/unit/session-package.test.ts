import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { cookieSetDetailsFromPackage, packSession, unpackSession, SessionPackageError, MAGIC, SCRYPT, type SessionCookieEntry } from '../../apps/desktop/src/main/services/session-package'

// 注意：密文是随机字节，"值不得出现在文件里"的断言必须用足够长的标记，
// 否则 2 字节短值有 ~1% 概率随机命中密文造成偶发误报（曾实测到一次）。
const cookies: SessionCookieEntry[] = [
  { name: 'SID', domain: '.example.com', path: '/', value: 'SID_VALUE_3f9a1c7e5b2d8a4097c6', secure: true, httpOnly: true, expirationDate: null, sameSite: 'Lax' },
  { name: 'PLAIN', domain: 'example.com', path: '/a', value: 'PLAIN_VALUE_a71b93c2e6f4d5081234', secure: false, httpOnly: false, expirationDate: 1893456000, sameSite: null }
]

const base = {
  srcStoreId: 'store_1',
  srcStoreName: '测试店铺',
  srcPlatform: '拼多多',
  profile: { timezone: 'Asia/Shanghai', screenWidth: 1920 },
  cookies
}

describe('会话包格式（§10.2）', () => {
  it('打包后可原样解回，魔数/KDF 参数/有效期字段齐全', () => {
    const { file, expiresAt } = packSession('pw-12345678', base, 30, 1700000000000)
    expect(file.subarray(0, 4).toString('ascii')).toBe(MAGIC)
    const headerLen = file.readUInt32LE(4)
    const header = JSON.parse(file.subarray(8, 8 + headerLen).toString('utf8'))
    expect(header.kdf).toBe('scrypt')
    expect(header.N).toBe(SCRYPT.N)
    expect(header.r).toBe(SCRYPT.r)
    expect(header.p).toBe(SCRYPT.p)
    expect(header.keyLen).toBe(SCRYPT.keyLen)
    expect(typeof header.salt).toBe('string')
    expect(header.expiresAt).toBe(expiresAt)
    expect(expiresAt).toBe(1700000000000 + 30 * 86400000)

    const out = unpackSession('pw-12345678', file, 1700000000000)
    expect(out.payload.cookies).toHaveLength(2)
    expect(out.payload.cookies[0].httpOnly).toBe(true)
    expect(out.payload.srcStoreName).toBe('测试店铺')
    expect(out.payload.profile).toEqual(base.profile)
  })

  it('密文边界：Cookie 值不明文可见；包头仅暴露来源店铺/平台/有效期（供导入前确认来源）', () => {
    const { file } = packSession('pw-12345678', base, 30, 1700000000000)
    const headerLen = file.readUInt32LE(4)
    const headerText = file.subarray(8, 8 + headerLen).toString('utf8')
    // 敏感载荷（Cookie 值与域、指纹配置）必须在密文内
    expect(file.includes(Buffer.from('SID_VALUE_3f9a1c7e5b2d8a4097c6'))).toBe(false)
    expect(file.includes(Buffer.from('PLAIN_VALUE_a71b93c2e6f4d5081234'))).toBe(false)
    expect(file.includes(Buffer.from('.example.com'))).toBe(false)
    expect(file.includes(Buffer.from('Asia/Shanghai'))).toBe(false)
    // 明文头只含来源元信息（导入前需向用户展示），不含 Cookie 内容
    expect(headerText).toContain('测试店铺')
    expect(headerText).toContain('"kdf":"scrypt"')
  })

  it('口令错误 → 认证失败（不泄露明文）', () => {
    const { file } = packSession('pw-12345678', base, 30, 1700000000000)
    let err: any = null
    try { unpackSession('wrong-password', file, 1700000000000) } catch (e) { err = e }
    expect(err).toBeInstanceOf(SessionPackageError)
    expect(err.code).toBe('SESSION_IMPORT_INVALID')
    expect(String(err.message)).toContain('认证失败')
  })

  it('密文被篡改 1 字节 → 拒绝导入', () => {
    const { file } = packSession('pw-12345678', base, 30, 1700000000000)
    const tampered = Buffer.from(file)
    tampered[tampered.length - 20] ^= 0xff
    expect(() => unpackSession('pw-12345678', tampered, 1700000000000)).toThrow(SessionPackageError)
  })

  it('头部被篡改（AAD 绑定）→ 拒绝导入', () => {
    const { file } = packSession('pw-12345678', base, 30, 1700000000000)
    const headerLen = file.readUInt32LE(4)
    const header = JSON.parse(file.subarray(8, 8 + headerLen).toString('utf8'))
    header.expiresAt = header.expiresAt + 86400000 // 试图延长有效期
    const forged = Buffer.from(JSON.stringify(header), 'utf8')
    const tampered = Buffer.concat([Buffer.from(MAGIC, 'ascii'), u32(forged.length), forged, file.subarray(8 + headerLen)])
    let err: any = null
    try { unpackSession('pw-12345678', tampered, 1700000000000) } catch (e) { err = e }
    expect(err?.code).toBe('SESSION_IMPORT_INVALID')
  })

  it('结构截断 → 包结构异常', () => {
    const { file } = packSession('pw-12345678', base, 30, 1700000000000)
    const truncated = file.subarray(0, file.length - 4)
    let err: any = null
    try { unpackSession('pw-12345678', truncated, 1700000000000) } catch (e) { err = e }
    expect(err?.code).toBe('SESSION_IMPORT_INVALID')
    expect(String(err.message)).toContain('包结构异常')
  })

  it('损坏包的 cookies/profile 形状：明确拒绝，不把 TypeError 留给确认框/updateProfile', () => {
    const corrupted = (over: Record<string, unknown>): Parameters<typeof packSession>[1] =>
      ({ ...base, ...over }) as unknown as Parameters<typeof packSession>[1]
    const badCookies = packSession('pw-12345678', corrupted({ cookies: 'x' }), 30, 1700000000000).file
    expect(() => unpackSession('pw-12345678', badCookies, 1700000000000)).toThrow(/SESSION_IMPORT_INVALID/)
    const badProfile = packSession('pw-12345678', corrupted({ profile: ['x'] }), 30, 1700000000000).file
    expect(() => unpackSession('pw-12345678', badProfile, 1700000000000)).toThrow(/SESSION_IMPORT_INVALID/)
    // Cookie 条目本身也要是对象且字段类型正确，否则导入循环只能记 failed
    const badCookieEntry = packSession('pw-12345678', corrupted({ cookies: [{ name: 'x' }] }), 30, 1700000000000).file
    expect(() => unpackSession('pw-12345678', badCookieEntry, 1700000000000)).toThrow(/SESSION_IMPORT_INVALID/)
    // 合法包不受影响
    const good = packSession('pw-12345678', base, 30, 1700000000000).file
    expect(unpackSession('pw-12345678', good, 1700000000000).payload.cookies).toHaveLength(2)
  })

  it('过期包 → SESSION_PACKAGE_EXPIRED（§14 强制有效期）', () => {
    const { file, expiresAt } = packSession('pw-12345678', base, 1, 1700000000000)
    const out = unpackSession('pw-12345678', file, expiresAt - 1000)
    expect(out.payload.cookies).toHaveLength(2)
    let err: any = null
    try { unpackSession('pw-12345678', file, expiresAt + 1000) } catch (e) { err = e }
    expect(err).toBeInstanceOf(SessionPackageError)
    expect(err.code).toBe('SESSION_PACKAGE_EXPIRED')
  })

  it('非本程序文件 → 明确拒绝', () => {
    let err: any = null
    try { unpackSession('pw', Buffer.from('PK\x03\x04 totally not a session package')) } catch (e) { err = e }
    expect(err?.code).toBe('SESSION_IMPORT_INVALID')
    expect(String(err.message)).toContain('不是有效的 ShopPilot 会话包')
  })

  it('每次打包 salt/nonce 不同（同口令同载荷密文也不同）', () => {
    const a = packSession('pw-12345678', base, 30, 1700000000000).file
    const b = packSession('pw-12345678', base, 30, 1700000000000).file
    expect(a.equals(b)).toBe(false)
  })
})

describe('会话包 v2：站点本地存储', () => {
  const storage = [
    { origin: 'https://fxg.jinritemai.com', items: [{ name: 'token', value: 'TOKEN_VALUE_9d1f7c3a5e2b8046' }] },
    { origin: 'https://jinritemai.com', items: [{ name: 'shop', value: 'SHOP_VALUE_4a8c2f6d1e9b3570' }] }
  ]

  it('storage 随包往返，且密文里看不到值', () => {
    const { file } = packSession('pw-12345678', { ...base, storage }, 30, 1700000000000)
    const out = unpackSession('pw-12345678', file, 1700000000000)
    expect(out.payload.storage).toEqual(storage)
    expect(file.includes(Buffer.from('TOKEN_VALUE_9d1f7c3a5e2b8046'))).toBe(false)
    expect(file.includes(Buffer.from('SHOP_VALUE_4a8c2f6d1e9b3570'))).toBe(false)
    expect(file.includes(Buffer.from('fxg.jinritemai.com'))).toBe(false)
  })

  it('没有 storage 段时保持缺省（不凭空造一个空数组）', () => {
    const { file } = packSession('pw-12345678', base, 30, 1700000000000)
    const out = unpackSession('pw-12345678', file, 1700000000000)
    expect(out.payload.storage).toBeUndefined()
  })

  it('v1 旧包仍能导入（用户手上没过期的包必须还能用）', () => {
    const { file } = packSession('pw-12345678', base, 30, 1700000000000, { version: 1 })
    const out = unpackSession('pw-12345678', file, 1700000000000)
    expect(out.payload.v).toBe(1)
    expect(out.payload.storage).toBeUndefined()
    expect(out.payload.cookies).toHaveLength(2)
  })

  it('包内超大值在解包时被再收口一次（防止手工造包撑爆目标机）', () => {
    const huge = 'z'.repeat(200 * 1024)
    const { file } = packSession('pw-12345678', {
      ...base,
      storage: [{ origin: 'https://a.com', items: [{ name: 'huge', value: huge }, { name: 'ok', value: '1' }] }]
    }, 30, 1700000000000)
    const out = unpackSession('pw-12345678', file, 1700000000000)
    expect(out.payload.storage).toHaveLength(1)
    expect(out.payload.storage![0].items.map(item => item.name)).toEqual(['ok'])
  })
})

describe('会话包 Cookie 恢复参数（2026-12-07 逐字审查 P1）', () => {
  const hostOnly: SessionCookieEntry = {
    name: 'SID', domain: 'fxg.jinritemai.com', path: '/', value: 'v',
    secure: true, httpOnly: true, expirationDate: null, sameSite: null
  }

  it('host-only Cookie 不带 domain（否则 Electron 会放宽到子域）', () => {
    const details = cookieSetDetailsFromPackage(hostOnly)
    expect(details.domain).toBeUndefined()
    expect(details.url).toBe('https://fxg.jinritemai.com/')
    expect(details.expirationDate).toBeUndefined() // 会话级 Cookie 不落过期时间
  })

  it('带前导点的域 Cookie 保留 domain，url 去掉前导点', () => {
    const details = cookieSetDetailsFromPackage({ ...hostOnly, domain: '.jinritemai.com', path: '/a' })
    expect(details.domain).toBe('.jinritemai.com')
    expect(details.url).toBe('https://jinritemai.com/a')
  })

  it('显式 hostOnly 优先于前导点（Electron 的 domain 可能被规范化成带点）', () => {
    const host = cookieSetDetailsFromPackage({ ...hostOnly, domain: '.jinritemai.com', hostOnly: true })
    expect(host.domain).toBeUndefined()
    expect(host.url).toBe('https://jinritemai.com/')
    const domainCookie = cookieSetDetailsFromPackage({ ...hostOnly, domain: 'jinritemai.com', hostOnly: false })
    expect(domainCookie.domain).toBe('jinritemai.com')
  })
})

describe('会话导入顺序（2026-12-07 逐帧审查 P1）', () => {
  it('写导入 Cookie 前先作废旧快照，避免旧 Cookie 回灌覆盖登录态', () => {
    const source = readFileSync('apps/desktop/src/main/services/session-exporter.ts', 'utf8').replace(/\r\n/g, '\n')
    const importFn = source.slice(source.indexOf('export async function importSessionPackage'))
    expect(importFn.length).toBeGreaterThan(0)
    const clear = importFn.indexOf("await ses.clearStorageData({ storages: ['cookies'] })")
    const invalidate = importFn.indexOf('clearStoreSessionSnapshot(storeId)')
    const firstWrite = importFn.indexOf('await ses.cookies.set({')
    // localStorage 阶段的 waitForStoreSessionReady 会顺带触发 restoreStoreSession；
    // 只“先恢复”挡不住恢复失败后重试成功的情况，必须在写入新 Cookie 前删快照。
    expect(clear).toBeGreaterThan(-1)
    expect(invalidate).toBeGreaterThan(clear)
    expect(firstWrite).toBeGreaterThan(invalidate)
  })

  it('导出前先恢复快照再读 Cookie（会话级 Cookie 只存在快照里）', () => {
    const source = readFileSync('apps/desktop/src/main/services/session-exporter.ts', 'utf8').replace(/\r\n/g, '\n')
    const exportFn = source.slice(source.indexOf('export async function exportSessionPackage'), source.indexOf('export async function importSessionPackage'))
    const restore = exportFn.indexOf('await restoreSnapshotBeforeExport(storeId)')
    const read = exportFn.indexOf('const raw = await ses.cookies.get({})')
    expect(restore).toBeGreaterThan(-1)
    expect(read).toBeGreaterThan(restore)
  })
})

function u32(n: number): Buffer {
  const b = Buffer.alloc(4)
  b.writeUInt32LE(n, 0)
  return b
}

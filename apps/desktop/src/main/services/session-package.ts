/**
 * 会话包格式与加解密（纯函数，无 Electron 依赖，便于单元测试）- §10.2
 *
 * 格式：'SHSP'(4B) | u32le headerLen | header(JSON，同时作为 GCM AAD) | u32le ctLen | AES-256-GCM 密文 | tag(16B)
 * 安全要点：
 *  - KDF 参数（scrypt N/r/p/keyLen + 随机 salt）随包携带；随机 12B nonce。
 *  - header 作为 AAD 参与认证：改有效期、改来源名都会导致解密失败。
 *  - 有效期由明文 header 与密文载荷双重承载，过期一律拒绝。
 */

import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'crypto'
import { sanitizeStorageEntries, type SessionStorageEntry } from '@shared/session-storage'

export const MAGIC = 'SHSP'
/**
 * v1：Cookie + 指纹配置；v2：追加站点 localStorage。
 * 新包一律写 v2，但**必须能读 v1**——用户手上已经导出过的包没过期就还得能导入。
 */
export const PKG_VERSION = 2
export const SUPPORTED_PKG_VERSIONS = [1, 2] as const
export const SCRYPT = { N: 16384, r: 8, p: 1, keyLen: 32 }
const MAXMEM = 64 * 1024 * 1024
/** 包内站点数硬上限：正常导出最多 8 个，这里留一倍余量防止恶意包把内存吃满 */
const MAX_STORAGE_ORIGINS = 16

export interface SessionCookieEntry {
  name: string; domain: string; path: string; value: string
  secure: boolean; httpOnly: boolean
  expirationDate: number | null
  sameSite: string | null
  /**
   * Electron `cookies.get()` 的显式 host-only 标志。旧包/旧快照没有该字段，
   * 读取方回退到“domain 是否带前导点”的推断。
   */
  hostOnly?: boolean
}

/** 会话包里的 Cookie 必须是可用的形状：否则确认框/导入循环只能得到 TypeError。 */
export function isCookieEntryLike(value: unknown): value is SessionCookieEntry {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const c = value as Record<string, unknown>
  if (typeof c.name !== 'string' || typeof c.domain !== 'string' || typeof c.value !== 'string') return false
  if (c.path !== undefined && typeof c.path !== 'string') return false
  if (c.secure !== undefined && typeof c.secure !== 'boolean') return false
  if (c.httpOnly !== undefined && typeof c.httpOnly !== 'boolean') return false
  if (c.expirationDate !== undefined && c.expirationDate !== null && typeof c.expirationDate !== 'number') return false
  if (c.sameSite !== undefined && c.sameSite !== null && typeof c.sameSite !== 'string') return false
  if (c.hostOnly !== undefined && typeof c.hostOnly !== 'boolean') return false
  return true
}

/** 会话包 Cookie → `Session.cookies.set` 的参数（type 与 Electron 的 `CookiesSetDetails` 兼容）。 */
export interface CookieSetDetailsLike {
  url: string
  name: string
  value: string
  domain?: string
  path: string
  secure: boolean
  httpOnly: boolean
  expirationDate?: number
  sameSite?: string
}

/**
 * **host-only Cookie 必须省略 domain**：Electron 文档明确“传 domain 会规范化成带前导点的
 * 域 Cookie（对子域也生效）”。会话包里不带前导点的 Cookie 是 host-only（微信小店的登录
 * 凭据就是这种），导入时若照搬 domain，会把凭据作用域悄悄放宽到子域——与 2026-11-30
 * `restoreSession` 修过的是同一个坑，导入路径此前漏了（2026-12-07 逐字审查）。
 */
export function cookieSetDetailsFromPackage(c: SessionCookieEntry): CookieSetDetailsLike {
  const domain = String(c.domain || '')
  // 以显式 hostOnly 为准：Electron 的 domain 文档说会被“规范化成带前导点”，
  // 单看前导点可能把 host-only 判成域 Cookie；旧包没有该字段时才回退到前导点推断。
  const hostOnly = c.hostOnly ?? !domain.startsWith('.')
  return {
    url: `${c.secure ? 'https' : 'http'}://${domain.replace(/^\./, '')}${c.path || '/'}`,
    name: c.name,
    value: c.value,
    path: c.path || '/',
    ...(hostOnly ? {} : { domain }),
    secure: c.secure,
    httpOnly: c.httpOnly,
    expirationDate: c.expirationDate ?? undefined,
    sameSite: c.sameSite || undefined
  }
}

export interface SessionPackagePayload {
  v: number
  srcStoreId: string
  srcStoreName: string
  srcPlatform: string
  exportedAt: number
  expiresAt: number
  profile: Record<string, unknown> | null
  cookies: SessionCookieEntry[]
  /** v2 起：站点 localStorage（v1 包没有该字段，按空数组处理） */
  storage?: SessionStorageEntry[]
}

export type SessionPackageErrorCode = 'SESSION_IMPORT_INVALID' | 'SESSION_PACKAGE_EXPIRED'

export class SessionPackageError extends Error {
  code: SessionPackageErrorCode
  constructor(code: SessionPackageErrorCode, message: string) {
    super(`${code}: ${message}`)
    this.code = code
  }
}

function packU32(n: number): Buffer {
  const b = Buffer.alloc(4)
  b.writeUInt32LE(n, 0)
  return b
}

function deriveKey(password: string, salt: Buffer, params: { N: number; r: number; p: number; keyLen: number }): Buffer {
  return scryptSync(password, salt, params.keyLen, { N: params.N, r: params.r, p: params.p, maxmem: MAXMEM })
}

/** 打包（含有效期计算）。validDays 允许为负，用于验收过期路径。 */
export function packSession(
  password: string,
  payload: Omit<SessionPackagePayload, 'v' | 'exportedAt' | 'expiresAt'>,
  validDays: number,
  now: number = Date.now(),
  /** version 仅用于单测构造 v1 包，验证向后兼容；生产一律默认 PKG_VERSION。 */
  opts: { version?: 1 | 2 } = {}
): { file: Buffer; expiresAt: number } {
  const version = opts.version ?? PKG_VERSION
  const expiresAt = now + validDays * 24 * 3600 * 1000
  const body: SessionPackagePayload = { v: version, ...payload, exportedAt: now, expiresAt }

  const salt = randomBytes(32)
  const nonce = randomBytes(12)
  const key = deriveKey(password, salt, SCRYPT)
  const header = Buffer.from(JSON.stringify({
    v: version, kdf: 'scrypt', N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p, keyLen: SCRYPT.keyLen,
    salt: salt.toString('base64'), nonce: nonce.toString('base64'),
    exportedAt: now, expiresAt, srcStoreName: body.srcStoreName, srcPlatform: body.srcPlatform
  }), 'utf8')

  const cipher = createCipheriv('aes-256-gcm', key, nonce)
  cipher.setAAD(header)
  const ct = Buffer.concat([cipher.update(JSON.stringify(body), 'utf8'), cipher.final()])
  const tag = cipher.getAuthTag()

  return { file: Buffer.concat([Buffer.from(MAGIC, 'ascii'), packU32(header.length), header, packU32(ct.length), ct, tag]), expiresAt }
}

export interface UnpackedPackage {
  payload: SessionPackagePayload
  headerMeta: { exportedAt: number; expiresAt: number; srcStoreName: string; srcPlatform: string }
}

/** 解包：结构/版本/认证/有效期任一不合规即抛出对应错误码。 */
export function unpackSession(password: string, buf: Buffer, now: number = Date.now()): UnpackedPackage {
  if (buf.length < MAGIC.length + 8 || buf.subarray(0, 4).toString('ascii') !== MAGIC) {
    throw new SessionPackageError('SESSION_IMPORT_INVALID', '不是有效的 ShopPilot 会话包')
  }

  const invalid = (why: string) => new SessionPackageError('SESSION_IMPORT_INVALID', why)

  let off = 4
  if (buf.length < off + 4) throw invalid('包结构异常')
  const headerLen = buf.readUInt32LE(off); off += 4
  if (headerLen <= 0 || off + headerLen + 4 > buf.length) throw invalid('包结构异常')
  const header = buf.subarray(off, off + headerLen); off += headerLen
  const ctLen = buf.readUInt32LE(off); off += 4
  if (ctLen <= 0 || off + ctLen + 16 !== buf.length) throw invalid('包结构异常')
  const ct = buf.subarray(off, off + ctLen); off += ctLen
  const tag = buf.subarray(off, off + 16)

  let h: any
  try { h = JSON.parse(header.toString('utf8')) } catch { throw invalid('包头无法解析') }
  if (!(SUPPORTED_PKG_VERSIONS as readonly number[]).includes(Number(h.v)) || h.kdf !== 'scrypt') {
    throw invalid('不支持的包版本或 KDF')
  }
  if (typeof h.N !== 'number' || typeof h.r !== 'number' || typeof h.p !== 'number' || typeof h.keyLen !== 'number') {
    throw invalid('缺少 KDF 参数')
  }
  // 包头里的 KDF 参数是**包自己带来的**：不设上限的话，一个 N=2^30 / p=64 的包能让 scrypt
  // 在解密前就把 CPU 和内存吃满（拒绝服务）。这里按实际导出参数（N=16384,r=8,p=1,keyLen=32）
  // 给一个宽松但有界、且贴合 scrypt 自身约束的范围（N 必须是 2 的幂且 > 1）。
  if (!Number.isInteger(h.N) || h.N < 1024 || h.N > 1 << 20 || (h.N & (h.N - 1)) !== 0 ||
      !Number.isInteger(h.r) || h.r < 1 || h.r > 32 ||
      !Number.isInteger(h.p) || h.p < 1 || h.p > 16 ||
      !Number.isInteger(h.keyLen) || h.keyLen < 16 || h.keyLen > 64) {
    throw invalid('KDF 参数超出允许范围')
  }
  const salt = Buffer.from(String(h.salt || ''), 'base64')
  const nonce = Buffer.from(String(h.nonce || ''), 'base64')
  if (salt.length !== 32 || nonce.length !== 12) throw invalid('包头缺少盐或随机数')

  let plain: string
  try {
    const key = deriveKey(password, salt, { N: h.N, r: h.r, p: h.p, keyLen: h.keyLen })
    const decipher = createDecipheriv('aes-256-gcm', key, nonce)
    decipher.setAAD(header)
    decipher.setAuthTag(tag)
    plain = Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8')
  } catch {
    throw invalid('密码错误或包已被篡改（认证失败）')
  }

  let payload: SessionPackagePayload
  try { payload = JSON.parse(plain) } catch { throw invalid('载荷无法解析') }
  // 包头与载荷版本必须一致：否则 AAD 保护的版本号与实际内容可以各说各话
  if (Number(payload.v) !== Number(h.v)) throw invalid('载荷版本异常')
  // 包是不可信输入：确认框会直接读 payload.cookies.length，updateProfile 也只接受对象。
  // 形状不对时在这里给明确错误，不要等到 TypeError 被外层吞成"包解析失败"。
  if (!Array.isArray(payload.cookies)) throw invalid('缺少 Cookie 段')
  if (!payload.cookies.every(isCookieEntryLike)) throw invalid('Cookie 段不合法')
  if (payload.profile !== undefined && payload.profile !== null &&
      (typeof payload.profile !== 'object' || Array.isArray(payload.profile))) {
    throw invalid('指纹段不合法')
  }
  if (payload.storage !== undefined) {
    if (!Array.isArray(payload.storage) || payload.storage.length > MAX_STORAGE_ORIGINS) throw invalid('本地存储段不合法')
    // 二次收口：包可能是别人手工造的，超大值/超多站点在这里挡住，别等到写进目标店铺才发现
    payload.storage = sanitizeStorageEntries(payload.storage).entries
  }
  if (typeof payload.expiresAt !== 'number' || typeof h.expiresAt !== 'number') throw invalid('缺少有效期')
  // 有效期双重校验：明文头被 AAD 保护，载荷内再核一次，取更早者
  const effective = Math.min(payload.expiresAt, h.expiresAt)
  if (effective <= now) throw new SessionPackageError('SESSION_PACKAGE_EXPIRED', '会话包已过期，拒绝导入')

  return {
    payload,
    headerMeta: { exportedAt: h.exportedAt, expiresAt: h.expiresAt, srcStoreName: h.srcStoreName, srcPlatform: h.srcPlatform }
  }
}

/**
 * 环境配置管理器 - §4.4 / §5.2 / §6.6 profile:*
 * browser_profiles 一行一店铺；locked=1 时拒绝更新；config_version 随更新递增。
 */

import { randomBytes, createHash } from 'crypto'
import { getDatabase } from '../db/database'
import { seedUniqueProfileValues, type SeededProfileValues } from './profile-seed'
import { parseUaClientHints } from '../browser/fingerprint-injector'

export interface BrowserProfile {
  id: string
  storeId: string
  name: string
  browserVersion: string
  osDisplay: string
  userAgent: string
  uaClientHintsJson: string | null
  language: string
  timezone: string
  screenWidth: number
  screenHeight: number
  colorDepth: number | null
  hardwareConcurrency: number | null
  webglVendor: string | null
  webglRenderer: string | null
  profilePartition: string
  configVersion: number
  configDigest: string
  profileSchemaVersion: number
  locked: boolean
  createdAt: number
  updatedAt: number
}

function mapProfileRow(row: any): BrowserProfile | null {
  if (!row) return null
  return {
    id: row.id,
    storeId: row.store_id,
    name: row.name,
    browserVersion: row.browser_version,
    osDisplay: row.os_display,
    userAgent: row.user_agent,
    uaClientHintsJson: row.ua_client_hints_json ?? null,
    language: row.language,
    timezone: row.timezone,
    screenWidth: row.screen_width,
    screenHeight: row.screen_height,
    colorDepth: row.color_depth ?? null,
    hardwareConcurrency: row.hardware_concurrency ?? null,
    webglVendor: row.webgl_vendor ?? null,
    webglRenderer: row.webgl_renderer ?? null,
    profilePartition: row.profile_partition,
    configVersion: row.config_version,
    // 摘要从真实 9 列现算，不直接回库里的 config_digest：旧版本（0.4.32 前）存的是旧结构摘要，
    // 升级库没回填——店铺页的隔离状态条按它判重，会把"实际指纹完全相同"的两家店都标成
    // 「指纹独立」（2026-12-05 审查）。
    configDigest: profileConfigDigest({
      userAgent: String(row.user_agent || ''),
      language: String(row.language || ''),
      timezone: String(row.timezone || ''),
      screenWidth: Number(row.screen_width) || 0,
      screenHeight: Number(row.screen_height) || 0,
      colorDepth: row.color_depth == null ? null : Number(row.color_depth),
      hardwareConcurrency: row.hardware_concurrency == null ? null : Number(row.hardware_concurrency),
      webglVendor: row.webgl_vendor == null ? null : String(row.webgl_vendor),
      webglRenderer: row.webgl_renderer == null ? null : String(row.webgl_renderer)
    }),
    profileSchemaVersion: row.profile_schema_version,
    locked: row.locked === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  }
}

function digestOf(config: Record<string, unknown>): string {
  return createHash('sha256').update(JSON.stringify(config)).digest('hex').slice(0, 16)
}

function profileConfigForDigest(profile: Pick<BrowserProfile, 'userAgent' | 'language' | 'timezone' | 'screenWidth' | 'screenHeight' | 'colorDepth' | 'hardwareConcurrency' | 'webglVendor' | 'webglRenderer'>): Record<string, unknown> {
  return {
    userAgent: profile.userAgent,
    language: profile.language,
    timezone: profile.timezone,
    screenWidth: profile.screenWidth,
    screenHeight: profile.screenHeight,
    colorDepth: profile.colorDepth,
    hardwareConcurrency: profile.hardwareConcurrency,
    webglVendor: profile.webglVendor,
    webglRenderer: profile.webglRenderer
  }
}

export function profileConfigDigest(profile: Pick<BrowserProfile, 'userAgent' | 'language' | 'timezone' | 'screenWidth' | 'screenHeight' | 'colorDepth' | 'hardwareConcurrency' | 'webglVendor' | 'webglRenderer'>): string {
  return digestOf(profileConfigForDigest(profile))
}

/**
 * 店铺创建时同步建默认环境（§8.1 步骤3）
 */
export function ensureProfileForStore(storeId: string, storeName: string): BrowserProfile {
  const db = getDatabase()
  const existing = db.prepare('SELECT * FROM browser_profiles WHERE store_id = ?').get(storeId)
  if (existing) return mapProfileRow(existing)!

  const now = Date.now()
  const id = `prof_${randomBytes(12).toString('hex')}`
  const partition = `persist:store_${storeId}`
  // 每店独立播种（2026-10-16 指纹审查 P0）：UA/分辨率/核心数/显卡都从档位池按 storeId 取值，
  // 同店永远同值、跨店互不相同；不再给 hardware_concurrency/webgl_* 写 null（那是"不覆盖"，
  // 页面会读到宿主真实的核数与显卡）。
  //
  // 2026-11-30 严格隔离：哈希取档位会碰撞，建店时再查一次已用指纹，碰撞就按确定性顺序换一组。
  // 不能直接比库里的 config_digest：旧版本（0.4.32 前）存的是旧结构摘要，升级库没回填，
  // 用它判断会把"实际指纹完全相同"的两家店当成不同。这里从真实列重新算摘要。
  const usedRows = db.prepare(`
    SELECT user_agent, language, timezone, screen_width, screen_height,
           color_depth, hardware_concurrency, webgl_vendor, webgl_renderer
    FROM browser_profiles WHERE store_id <> ?
  `).all(storeId) as Array<Record<string, unknown>>
  const usedDigests = new Set(usedRows.map(row => profileConfigDigest({
    userAgent: String(row.user_agent || ''),
    language: String(row.language || ''),
    timezone: String(row.timezone || ''),
    screenWidth: Number(row.screen_width) || 0,
    screenHeight: Number(row.screen_height) || 0,
    colorDepth: row.color_depth == null ? null : Number(row.color_depth),
    hardwareConcurrency: row.hardware_concurrency == null ? null : Number(row.hardware_concurrency),
    webglVendor: row.webgl_vendor == null ? null : String(row.webgl_vendor),
    webglRenderer: row.webgl_renderer == null ? null : String(row.webgl_renderer)
  })))
  const digestForSeed = (values: SeededProfileValues): string => profileConfigDigest({
    userAgent: values.userAgent,
    language: values.language,
    timezone: values.timezone,
    screenWidth: values.screenWidth,
    screenHeight: values.screenHeight,
    colorDepth: values.colorDepth,
    hardwareConcurrency: values.hardwareConcurrency,
    webglVendor: values.webglVendor,
    webglRenderer: values.webglRenderer
  })
  const seeded = seedUniqueProfileValues(storeId, process.versions.chrome || '', usedDigests, digestForSeed)
  const defaults = {
    browserVersion: process.versions.chrome || '126.0.0.0',
    osDisplay: seeded.osDisplay,
    language: seeded.language,
    timezone: seeded.timezone,
    screenWidth: seeded.screenWidth,
    screenHeight: seeded.screenHeight
  }
  const userAgent = seeded.userAgent
  const configDigest = profileConfigDigest({
    userAgent,
    language: defaults.language,
    timezone: defaults.timezone,
    screenWidth: defaults.screenWidth,
    screenHeight: defaults.screenHeight,
    colorDepth: seeded.colorDepth,
    hardwareConcurrency: seeded.hardwareConcurrency,
    webglVendor: seeded.webglVendor,
    webglRenderer: seeded.webglRenderer
  })

  db.prepare(`
    INSERT INTO browser_profiles (
      id, store_id, name, browser_version, os_display, user_agent, ua_client_hints_json,
      language, timezone, screen_width, screen_height, color_depth, hardware_concurrency,
      webgl_vendor, webgl_renderer, profile_partition, config_version, config_digest,
      profile_schema_version, locked, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id, storeId, `${storeName} 环境`, defaults.browserVersion, defaults.osDisplay, userAgent,
    // UA-CH 落库（此前这列永远为 null）：让"实际会发的 CH 头"有据可查，而不是每次现推
    JSON.stringify(parseUaClientHints(userAgent)),
    defaults.language, defaults.timezone, defaults.screenWidth, defaults.screenHeight,
    seeded.colorDepth, seeded.hardwareConcurrency,
    seeded.webglVendor, seeded.webglRenderer, partition, 1, configDigest, 1, 0, now, now
  )

  return getProfile(storeId)!
}

export function getProfile(storeId: string): BrowserProfile | null {
  const db = getDatabase()
  return mapProfileRow(db.prepare('SELECT * FROM browser_profiles WHERE store_id = ?').get(storeId))
}

export class ProfileLockedError extends Error {
  constructor() { super('PROFILE_LOCKED'); this.name = 'ProfileLockedError' }
}

export interface ProfilePatch {
  userAgent?: string
  language?: string
  timezone?: string
  screenWidth?: number
  screenHeight?: number
  hardwareConcurrency?: number
  colorDepth?: number
  webglVendor?: string
  webglRenderer?: string
}

function containsControlCharacter(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i)
    if (code < 0x20 || code === 0x7f) return true
  }
  return false
}

/** Profile 值会直接进入 Chromium Session/页面注入，不能只做长度校验。 */
export function isValidProfileUserAgent(value: unknown): value is string {
  if (typeof value !== 'string' || containsControlCharacter(value)) return false
  const ua = value.trim()
  if (ua.length < 16 || ua.length > 512 || !/^Mozilla\/5\.0 \([^)]{1,240}\)/.test(ua)) return false
  return /(?:Chrome|Chromium|CriOS|Edg|OPR)\/\d+\.\d+\.\d+\.\d+/.test(ua) && /Safari\/\d+(?:\.\d+)+/.test(ua)
}

export function isValidIanaTimezone(value: unknown): value is string {
  if (typeof value !== 'string' || containsControlCharacter(value)) return false
  const timezone = value.trim()
  if (!timezone || timezone.length > 100) return false
  // Intl 负责真实 IANA 解析；UTC/GMT 是 Chromium/Intl 的合法别名但不在
  // supportedValuesOf 列表中，单独放行这两个标准值。
  try { new Intl.DateTimeFormat('en-US', { timeZone: timezone }).format() } catch { return false }
  if (timezone === 'UTC' || timezone === 'GMT') return true
  try {
    const supported = (Intl as typeof Intl & { supportedValuesOf?: (key: string) => string[] }).supportedValuesOf
    return typeof supported === 'function' && supported('timeZone').includes(timezone)
  } catch { return false }
}

export function assertValidProfilePatch(patch: ProfilePatch): void {
  if (patch.userAgent !== undefined && !isValidProfileUserAgent(patch.userAgent)) throw new Error('INVALID_ARGUMENT: userAgent 格式不合法')
  if (patch.timezone !== undefined && !isValidIanaTimezone(patch.timezone)) throw new Error('INVALID_ARGUMENT: timezone 必须是有效的 IANA 时区')
}

/**
 * 更新环境配置：locked 拒绝；config_version+1；重算 digest（§6.6）
 */
export function updateProfile(storeId: string, patch: ProfilePatch): BrowserProfile {
  assertValidProfilePatch(patch)
  const db = getDatabase()
  const current = getProfile(storeId)
  if (!current) throw new Error('PROFILE_NOT_FOUND')
  if (current.locked) throw new ProfileLockedError()

  const updates: string[] = []
  const values: any[] = []
  const fieldMap: Record<keyof ProfilePatch, string> = {
    userAgent: 'user_agent', language: 'language', timezone: 'timezone',
    screenWidth: 'screen_width', screenHeight: 'screen_height',
    hardwareConcurrency: 'hardware_concurrency', colorDepth: 'color_depth',
    webglVendor: 'webgl_vendor', webglRenderer: 'webgl_renderer'
  }
  for (const key of Object.keys(patch) as Array<keyof ProfilePatch>) {
    if (patch[key] !== undefined && fieldMap[key]) {
      updates.push(`${fieldMap[key]} = ?`)
      values.push(patch[key])
    }
  }

  const nextVersion = current.configVersion + 1
  const merged = { ...current, ...patch }
  // 无改动保存直接返回：旧版本可能已经存在重复指纹，若每次都跑冲突查询，
  // 用户"打开编辑器什么都不改点保存"会被 PROFILE_DUPLICATE 挡住。
  const changed = (Object.keys(patch) as Array<keyof ProfilePatch>)
    .some(key => patch[key] !== undefined && patch[key] !== (current as unknown as Record<string, unknown>)[key])
  if (!changed) return current
  const nextDigest = profileConfigDigest(merged)
  /**
   * 严格店铺隔离（2026-11-30）：手工把两家店的环境改成完全相同，会让平台多一条
   * 设备关联线索。建店时已经避开碰撞；编辑时同样拒绝与另一家店完全相同的组合。
   * 比较真实字段而不是库里的 config_digest：旧版本的摘要结构不同，不能作为唯一依据。
   */
  const duplicate = db.prepare(`
    SELECT s.name AS name FROM browser_profiles p
    LEFT JOIN stores s ON s.id = p.store_id
    WHERE p.store_id <> ?
      AND p.user_agent IS ? AND p.language IS ? AND p.timezone IS ?
      AND p.screen_width IS ? AND p.screen_height IS ? AND p.color_depth IS ?
      AND p.hardware_concurrency IS ? AND p.webgl_vendor IS ? AND p.webgl_renderer IS ?
    LIMIT 1
  `).get(storeId, merged.userAgent, merged.language, merged.timezone, merged.screenWidth, merged.screenHeight,
    merged.colorDepth, merged.hardwareConcurrency, merged.webglVendor, merged.webglRenderer) as { name?: string } | undefined
  if (duplicate) {
    throw new Error(`PROFILE_DUPLICATE: 该环境与「${duplicate.name || '另一家店铺'}」完全相同；严格隔离要求每家店铺使用不同指纹`)
  }
  // UA-CH 是 UA 的派生配置，不能让旧的落库 JSON 继续代表新 UA。
  updates.push('ua_client_hints_json = ?', 'config_version = ?', 'config_digest = ?', 'updated_at = ?')
  const hints = merged.userAgent ? parseUaClientHints(merged.userAgent) : null
  values.push(hints ? JSON.stringify(hints) : null,
    nextVersion, nextDigest, Date.now(), storeId)

  db.prepare(`UPDATE browser_profiles SET ${updates.join(', ')} WHERE store_id = ?`).run(...values)
  return getProfile(storeId)!
}

/**
 * 锁定/解锁环境（§6.6 / F-ENV-003）
 */
export function lockProfile(storeId: string, locked: boolean): BrowserProfile {
  const db = getDatabase()
  const info = db.prepare('UPDATE browser_profiles SET locked = ?, updated_at = ? WHERE store_id = ?')
    .run(locked ? 1 : 0, Date.now(), storeId)
  if (info.changes === 0) throw new Error('PROFILE_NOT_FOUND')
  return getProfile(storeId)!
}

export interface ProfileVerifyItem {
  field: string
  expected: string | number | null
  actual: string | number | null
  state: 'verified' | 'unverified'
}

/**
 * 环境校验（§6.6 逐字段 实际值/期望值/已验证|未验证）
 * M2 接入页内探测后回填 actual；当前按未验证返回，字段结构与前端约定一致。
 */
export function verifyProfile(storeId: string): ProfileVerifyItem[] {
  const p = getProfile(storeId)
  if (!p) throw new Error('PROFILE_NOT_FOUND')
  return [
    { field: 'userAgent', expected: p.userAgent, actual: null, state: 'unverified' },
    { field: 'language', expected: p.language, actual: null, state: 'unverified' },
    { field: 'timezone', expected: p.timezone, actual: null, state: 'unverified' },
    { field: 'screen', expected: `${p.screenWidth}x${p.screenHeight}`, actual: null, state: 'unverified' }
  ]
}

/**
 * 复制配置（店铺右键"复制配置"，§6.6）
 * 只复制指纹配置字段，绝不复制 partition / locked / 凭据。
 */
export function copyProfileConfig(
  sourceStoreId: string,
  targetStoreIds: string[]
): { copied: number; skipped: Array<{ storeId: string; reason: string }> } {
  // 严格隔离（2026-11-30）：跨店复制指纹配置就是主动制造关联，入口整体拒绝。
  // 需要相似机型时请分别建店（播种会给出不同组合）或手工逐店配置。
  if (targetStoreIds.some(storeId => storeId !== sourceStoreId)) {
    throw new Error('ISOLATION_BLOCKED: 严格隔离禁止跨店铺复制指纹配置；每家店请单独设置环境')
  }
  const db = getDatabase()
  const source = getProfile(sourceStoreId)
  if (!source) throw new Error('PROFILE_NOT_FOUND')

  let copied = 0
  const skipped: Array<{ storeId: string; reason: string }> = []
  const now = Date.now()
  for (const targetId of targetStoreIds) {
    // 目标店铺可能从未打开过浏览器（环境记录按需创建）：先补建，再复制，
    // 否则旧实现是静默跳过——界面报"已复制"实际什么都没变。
    let target = getProfile(targetId)
    if (!target) {
      const store = db.prepare('SELECT name FROM stores WHERE id = ?').get(targetId) as { name?: string } | undefined
      if (!store) { skipped.push({ storeId: targetId, reason: 'STORE_NOT_FOUND' }); continue }
      target = ensureProfileForStore(targetId, store.name || '店铺')
    }
    if (target.locked) { skipped.push({ storeId: targetId, reason: 'PROFILE_LOCKED' }); continue }
    db.prepare(`
      UPDATE browser_profiles
      SET user_agent = ?, language = ?, timezone = ?, screen_width = ?, screen_height = ?,
          color_depth = ?, hardware_concurrency = ?, webgl_vendor = ?, webgl_renderer = ?,
          ua_client_hints_json = ?,
          config_version = config_version + 1, config_digest = ?, updated_at = ?
      WHERE store_id = ?
    `).run(source.userAgent, source.language, source.timezone, source.screenWidth, source.screenHeight,
      source.colorDepth, source.hardwareConcurrency, source.webglVendor, source.webglRenderer,
      source.uaClientHintsJson || (parseUaClientHints(source.userAgent) ? JSON.stringify(parseUaClientHints(source.userAgent)) : null),
      profileConfigDigest(source), now, targetId)
    copied++
  }
  return { copied, skipped }
}

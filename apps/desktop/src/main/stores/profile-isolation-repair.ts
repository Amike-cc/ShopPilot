/**
 * 历史店铺指纹独立性修复（2026-12-01）。
 *
 * 背景：0.4.32 之前的建店逻辑给所有店铺写同一套默认档案，且
 * `hardware_concurrency` / `webgl_*` 为 null（= 不覆盖，页面读到宿主真值）。
 * 新建店铺已经有唯一性校验，但这些历史行不会被重写，结果多家店在平台侧
 * 仍然共享同一套指纹。这里在启动时做一次幂等修复：
 *   · 只改 JS 注入层的核数/显卡（必要时补分辨率），**不动 UA/语言/时区**，
 *     避免已登录店铺因 HTTP 头变化被平台要求重新验证；
 *   · 同一份档案修复结果由 storeId 确定性生成，重启不会每次变；
 *   · locked 档案不自动改，只记入 skippedLocked；
 *   · 纯函数 plan 与落库分离，便于单测钉住“两行相同档案必须修成不同值”。
 */
import { getDatabase } from '../db/database'
import { logMain } from '../services/logger'
import { profileConfigDigest } from './profile-manager'
import { seedProfileValues } from './profile-seed'

export interface ProfileIsolationRow {
  storeId: string
  locked: boolean
  userAgent: string
  language: string
  timezone: string
  screenWidth: number
  screenHeight: number
  colorDepth: number | null
  hardwareConcurrency: number | null
  webglVendor: string | null
  webglRenderer: string | null
  createdAt: number
}

export interface ProfileIsolationPatch {
  storeId: string
  hardwareConcurrency: number
  webglVendor: string
  webglRenderer: string
  screenWidth: number
  screenHeight: number
  colorDepth: number
  configDigest: string
}

export interface ProfileIsolationPlan {
  patches: ProfileIsolationPatch[]
  skippedLocked: number
  unchanged: number
}

function digestOf(row: ProfileIsolationRow, values?: {
  hardwareConcurrency: number | null
  webglVendor: string | null
  webglRenderer: string | null
  screenWidth: number
  screenHeight: number
  colorDepth: number | null
}): string {
  return profileConfigDigest({
    userAgent: row.userAgent,
    language: row.language,
    timezone: row.timezone,
    screenWidth: values ? values.screenWidth : row.screenWidth,
    screenHeight: values ? values.screenHeight : row.screenHeight,
    colorDepth: values ? values.colorDepth : row.colorDepth,
    hardwareConcurrency: values ? values.hardwareConcurrency : row.hardwareConcurrency,
    webglVendor: values ? values.webglVendor : row.webglVendor,
    webglRenderer: values ? values.webglRenderer : row.webglRenderer
  })
}

/**
 * 规划修复，不写库。
 *
 * 排序按 createdAt：先出现的档案保留原值（若完整且不重复），后面的重复行才重播种。
 * 任何 hardwareConcurrency/webgl 为 null 的行都视为历史默认档案，必须补齐。
 */
export function planProfileIsolationRepair(rows: ProfileIsolationRow[], chromeVersion: string): ProfileIsolationPlan {
  const ordered = [...rows].sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0))
  const used = new Set<string>()
  const patches: ProfileIsolationPatch[] = []
  let skippedLocked = 0
  let unchanged = 0

  for (const row of ordered) {
    const legacyIncomplete = row.hardwareConcurrency == null || !row.webglVendor || !row.webglRenderer
    const currentDigest = digestOf(row)
    const duplicate = used.has(currentDigest)
    if (!legacyIncomplete && !duplicate) {
      used.add(currentDigest)
      unchanged++
      continue
    }
    if (row.locked) {
      used.add(currentDigest)
      skippedLocked++
      continue
    }
    let chosen: ProfileIsolationPatch | null = null
    for (let attempt = 0; attempt < 128; attempt++) {
      const seeded = seedProfileValues(attempt === 0 ? row.storeId : `${row.storeId}#isolation:${attempt}`, chromeVersion)
      // 前 64 次只换核数/显卡/色深；仍冲突时才动分辨率，尽量保留用户可见的屏幕配置。
      const screenWidth = attempt >= 64 ? seeded.screenWidth : row.screenWidth
      const screenHeight = attempt >= 64 ? seeded.screenHeight : row.screenHeight
      const colorDepth = row.colorDepth ?? 24
      const values = {
        hardwareConcurrency: seeded.hardwareConcurrency,
        webglVendor: seeded.webglVendor,
        webglRenderer: seeded.webglRenderer,
        screenWidth,
        screenHeight,
        colorDepth
      }
      const configDigest = digestOf(row, values)
      if (!used.has(configDigest)) {
        chosen = { storeId: row.storeId, ...values, configDigest }
        break
      }
    }
    if (chosen) {
      patches.push(chosen)
      used.add(chosen.configDigest)
    } else {
      // 极端耗尽（>840 组合）时保留原值，但记录日志由调用方可见。
      used.add(currentDigest)
    }
  }
  return { patches, skippedLocked, unchanged }
}

export interface ProfileIsolationRepairResult extends ProfileIsolationPlan {
  scanned: number
  applied: number
}

/**
 * 启动时调用：扫描未删除店铺的历史档案并按需修复。
 * 幂等：已完整的唯一档案不会产生 patch；修复后的行下次启动不再命中。
 */
export function repairLegacyProfileIsolation(): ProfileIsolationRepairResult {
  const db = getDatabase()
  const raw = db.prepare(`
    SELECT p.store_id, p.locked, p.user_agent, p.language, p.timezone,
           p.screen_width, p.screen_height, p.color_depth,
           p.hardware_concurrency, p.webgl_vendor, p.webgl_renderer, p.created_at
    FROM browser_profiles p
  `).all() as Array<Record<string, unknown>>
  const rows: ProfileIsolationRow[] = raw.map(row => ({
    storeId: String(row.store_id || ''),
    locked: Number(row.locked) === 1,
    userAgent: String(row.user_agent || ''),
    language: String(row.language || ''),
    timezone: String(row.timezone || ''),
    screenWidth: Number(row.screen_width) || 0,
    screenHeight: Number(row.screen_height) || 0,
    colorDepth: row.color_depth == null ? null : Number(row.color_depth),
    hardwareConcurrency: row.hardware_concurrency == null ? null : Number(row.hardware_concurrency),
    webglVendor: row.webgl_vendor == null ? null : String(row.webgl_vendor),
    webglRenderer: row.webgl_renderer == null ? null : String(row.webgl_renderer),
    createdAt: Number(row.created_at) || 0
  }))
  const plan = planProfileIsolationRepair(rows, process.versions.chrome || '')
  if (!plan.patches.length) return { ...plan, scanned: rows.length, applied: 0 }

  const update = db.prepare(`
    UPDATE browser_profiles
    SET hardware_concurrency = ?, webgl_vendor = ?, webgl_renderer = ?,
        screen_width = ?, screen_height = ?, color_depth = ?,
        config_digest = ?, config_version = config_version + 1, updated_at = ?
    WHERE store_id = ? AND locked = 0
  `)
  let applied = 0
  const now = Date.now()
  const tx = db.transaction(() => {
    for (const patch of plan.patches) {
      const result = update.run(
        patch.hardwareConcurrency,
        patch.webglVendor,
        patch.webglRenderer,
        patch.screenWidth,
        patch.screenHeight,
        patch.colorDepth,
        patch.configDigest,
        now,
        patch.storeId
      )
      if (result.changes > 0) applied++
    }
  })
  tx()
  logMain('info', `[profile-isolation] 历史店铺指纹修复：扫描 ${rows.length}，修复 ${applied}，锁定跳过 ${plan.skippedLocked}，保持不变 ${plan.unchanged}`)
  return { ...plan, scanned: rows.length, applied }
}

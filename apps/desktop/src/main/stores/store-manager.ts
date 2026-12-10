/**
 * 店铺管理器 - §4.2 Main 职责
 * 负责店铺的 CRUD 操作和状态管理
 */

import { randomBytes } from 'crypto'
import { app } from 'electron'
import { rmSync } from 'fs'
import { join } from 'path'
import { getDatabase } from '../db/database'
import { ensureProfileForStore } from './profile-manager'
import { writeAudit } from '../services/audit-logger'
import { closeStoreBrowser, getOpenStoreIds, getStandaloneWindowCount } from '../browser/window-manager'
import * as ShopSessionManager from '../browser/shop-session-manager'
import type { Store, StoreCreateInput, StoreUpdateInput } from '@shared/schemas/store'
import { normalizeLicenseName, normalizeLicenseNo } from '@shared/store-license'
import { storeIdentityKey } from '@shared/store-identity'
import { StoreStatus } from '@shared/enums/store-status'

// 店铺状态监听集合已移到叶子模块 store-status-bus.ts（2026-10-15 修复循环导入 TDZ：
// window-manager 在模块顶层注册监听，本文件又 import window-manager，vitest5/vite7 的
// 求值顺序下会在集合初始化前访问它——见 bus 模块头注释）。保留同名再导出，调用方零改动。
import { emitStoreStatusChanged } from './store-status-bus'
export { onStoreStatusChanged, emitStoreStatusChanged } from './store-status-bus'
export type { StoreStatusListener } from './store-status-bus'

/**
 * 生成店铺 ID
 */
function generateStoreId(): string {
  return `store_${randomBytes(16).toString('hex')}`
}

/**
 * 生成店铺头像颜色 - §5.1 按 ID 哈希分配
 */
function generateAvatarColor(storeId: string): string {
  const colors = [
    '#3B82F6', // blue
    '#8B5CF6', // purple
    '#EC4899', // pink
    '#F59E0B', // amber
    '#10B981', // emerald
    '#06B6D4', // cyan
    '#F97316', // orange
    '#6366F1'  // indigo
  ]
  
  // 简单哈希
  let hash = 0
  for (let i = 0; i < storeId.length; i++) {
    hash = ((hash << 5) - hash) + storeId.charCodeAt(i)
    hash = hash & hash
  }
  
  return colors[Math.abs(hash) % colors.length]
}

/**
 * 数据库行（snake_case）→ Store（camelCase）
 * SELECT * 返回的是列名原样，必须映射，否则渲染层 avatarColor/adminUrl 为 undefined
 */
function mapStoreRow(row: any): Store | null {
  if (!row) return null
  return {
    id: row.id,
    name: row.name,
    platform: row.platform,
    adminUrl: row.admin_url,
    status: row.status,
    avatarColor: row.avatar_color,
    sortOrder: row.sort_order,
    groupName: row.group_name ?? null,
    externalCode: row.external_code ?? null,
    owner: row.owner ?? null,
    region: row.region ?? null,
    licenseName: row.license_name ?? null,
    licenseNo: row.license_no ?? null,
    tagsJson: row.tags_json,
    notes: row.notes ?? null,
    lastActiveAt: row.last_active_at ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    deletedAt: row.deleted_at ?? null
  }
}

/**
 * 同身份店铺（名称 + 平台 + 后台地址）查找：建店与改名共用。
 *
 * 为什么在内存里比而不是写 SQL：归一规则（trim + 小写）在 shared/store-identity 里，
 * SQL 里再写一遍 LOWER(TRIM()) 就等于两套口径；店铺量级最多几百条，全量比一遍足够快。
 * excludeId 用于"改名时排除自己"。
 */
function findDuplicateStore(input: { name: string; platform: string; adminUrl: string }, excludeId?: string): Store | null {
  const key = storeIdentityKey(input)
  const rows = getDatabase().prepare('SELECT * FROM stores WHERE deleted_at IS NULL AND id <> ?').all(excludeId || '') as any[]
  const hit = rows.find(row => storeIdentityKey({ name: String(row.name), platform: String(row.platform), adminUrl: String(row.admin_url ?? '') }) === key)
  return hit ? mapStoreRow(hit) : null
}
/**
 * 列出所有店铺
 */
export function listStores(): Store[] {
  const db = getDatabase()
  const stmt = db.prepare(`
    SELECT * FROM stores 
    WHERE deleted_at IS NULL 
    ORDER BY sort_order ASC, created_at DESC
  `)
  
  return stmt.all().map(mapStoreRow) as Store[]
}

/**
 * 回收站列表（软删除店铺）- §11.2 F-STORE-004
 */
export function listTrashStores(): Store[] {
  const db = getDatabase()
  const stmt = db.prepare(`
    SELECT * FROM stores
    WHERE deleted_at IS NOT NULL
    ORDER BY deleted_at DESC
  `)
  return stmt.all().map(mapStoreRow) as Store[]
}

/**
 * 获取单个店铺
 */
export function getStore(storeId: string): Store | null {
  const db = getDatabase()
  const stmt = db.prepare('SELECT * FROM stores WHERE id = ? AND deleted_at IS NULL')
  
  return mapStoreRow(stmt.get(storeId))
}

/**
 * 创建店铺 - §8.1
 */
export function createStore(input: StoreCreateInput): Store {
  const db = getDatabase()
  const now = Date.now()
  // 手工建店与 CSV 导入同一判据：同名 + 同平台 + 同地址就是同一家店。
  // 此前只有导入判重，手工能建出一模一样的两家，环境/标签/统计全部分叉（2026-12-10 审查 P2-1）。
  const duplicate = findDuplicateStore({
    name: String(input.name || ''),
    platform: String(input.platform || ''),
    adminUrl: String(input.adminUrl || '')
  })
  if (duplicate) throw new Error(`STORE_DUPLICATE: 与已存在的店铺「${duplicate.name}」同平台、同后台地址且同名`)
  const storeId = generateStoreId()
  const avatarColor = generateAvatarColor(storeId)
  // 新店排在最后：以前恒为 0，手动排序后新店会和第一位并列，顺序取决于创建时间（P2-3）
  const maxOrder = (db.prepare('SELECT MAX(sort_order) AS max_order FROM stores WHERE deleted_at IS NULL').get() as { max_order?: number } | undefined)?.max_order
  const nextSortOrder = (typeof maxOrder === 'number' ? maxOrder : -1) + 1
  
  const store = {
    id: storeId,
    name: input.name,
    platform: input.platform,
    adminUrl: input.adminUrl || '',  // 规范 NOT NULL；向导中可选 → 空串兜底
    status: StoreStatus.INCOMPLETE,
    avatarColor,
    sortOrder: nextSortOrder,
    groupName: null,
    externalCode: input.externalCode || null,
    owner: input.owner || null,
    region: input.region || null,
    // 归一化后再落库：否则"上海 XX 有限公司"与"上海XX有限公司"会被当成两个主体，
    // 同一主体必须按统一规则归一，否则会被拆成两份（归一化规则见 shared/store-license.ts）
    licenseName: normalizeLicenseName(input.licenseName) || null,
    licenseNo: normalizeLicenseNo(input.licenseNo) || null,
    tagsJson: JSON.stringify(input.tags || []),
    notes: input.notes || null,
    lastActiveAt: null,
    createdAt: now,
    updatedAt: now,
    deletedAt: null
  }
  
  const stmt = db.prepare(`
    INSERT INTO stores (
      id, name, platform, admin_url, status, avatar_color,
      sort_order, group_name, external_code, owner, region,
      license_name, license_no,
      tags_json, notes, last_active_at, created_at, updated_at, deleted_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `)
  
  // 店铺和默认 Profile 必须是一个原子操作：否则 profile 插入失败时会留下
  // 一个看似可用、实际没有环境配置的半成品店铺。
  db.transaction(() => {
    stmt.run(
      store.id, store.name, store.platform, store.adminUrl, store.status,
      store.avatarColor, store.sortOrder, store.groupName, store.externalCode,
      store.owner, store.region, store.licenseName, store.licenseNo,
      store.tagsJson, store.notes, store.lastActiveAt,
      store.createdAt, store.updatedAt, store.deletedAt
    )
    ensureProfileForStore(storeId, input.name)
  })()

  writeAudit('store.create', 'success', { storeId })

  return store as Store
}

/**
 * 更新店铺
 */
export function updateStore(input: StoreUpdateInput): Store | null {
  const db = getDatabase()
  const existing = getStore(input.storeId)
  
  if (!existing) {
    return null
  }
  // 改名/换平台/换地址都可能"改成和另一家一模一样"：与建店同一判据，排除自己（P2-1）
  if (input.patch.name !== undefined || input.patch.platform !== undefined || input.patch.adminUrl !== undefined) {
    const duplicate = findDuplicateStore({
      name: input.patch.name ?? existing.name,
      platform: input.patch.platform ?? existing.platform,
      adminUrl: input.patch.adminUrl ?? existing.adminUrl
    }, input.storeId)
    if (duplicate) throw new Error(`STORE_DUPLICATE: 与已存在的店铺「${duplicate.name}」同平台、同后台地址且同名`)
  }
  
  const updates: string[] = []
  const values: any[] = []
  
  if (input.patch.name !== undefined) {
    updates.push('name = ?')
    values.push(input.patch.name)
  }
  if (input.patch.platform !== undefined) {
    updates.push('platform = ?')
    values.push(input.patch.platform)
  }
  if (input.patch.adminUrl !== undefined) {
    updates.push('admin_url = ?')
    values.push(input.patch.adminUrl)
  }
  if (input.patch.tags !== undefined) {
    updates.push('tags_json = ?')
    values.push(JSON.stringify(input.patch.tags))
  }
  if (input.patch.notes !== undefined) {
    updates.push('notes = ?')
    values.push(input.patch.notes)
  }
  if (input.patch.externalCode !== undefined) {
    updates.push('external_code = ?')
    values.push(input.patch.externalCode)
  }
  if (input.patch.owner !== undefined) {
    updates.push('owner = ?')
    values.push(input.patch.owner)
  }
  if (input.patch.region !== undefined) {
    updates.push('region = ?')
    values.push(input.patch.region)
  }
  if (input.patch.groupName !== undefined) {
    updates.push('group_name = ?')
    values.push(input.patch.groupName)
  }
  // 营业执照：空串 = 清空（落到 NULL，界面据此显示"未填写"）
  if (input.patch.licenseName !== undefined) {
    updates.push('license_name = ?')
    values.push(normalizeLicenseName(input.patch.licenseName) || null)
  }
  if (input.patch.licenseNo !== undefined) {
    updates.push('license_no = ?')
    values.push(normalizeLicenseNo(input.patch.licenseNo) || null)
  }
  
  if (updates.length === 0) {
    return existing
  }
  
  updates.push('updated_at = ?')
  values.push(Date.now())
  values.push(input.storeId)
  
  const stmt = db.prepare(`
    UPDATE stores SET ${updates.join(', ')} WHERE id = ?
  `)
  
  stmt.run(...values)
  writeAudit('store.update', 'success', {
    storeId: input.storeId,
    requestId: JSON.stringify({ fields: Object.keys(input.patch).slice(0, 20) })
  })
  return getStore(input.storeId)
}

/**
 * 恢复店铺 - §9.1 archived -> offline；回收站（deleted_at）→ offline
 */
export function restoreStore(storeId: string): boolean {
  const db = getDatabase()
  const info = db.prepare(`
    UPDATE stores 
    SET status = ?, deleted_at = NULL, updated_at = ?
    WHERE id = ? AND (status = ? OR deleted_at IS NOT NULL)
  `).run(StoreStatus.OFFLINE, Date.now(), storeId, StoreStatus.ARCHIVED)
  if (info.changes > 0) {
    writeAudit('store.restore', 'success', { storeId })
    // 状态事件要发：侧栏/托盘/Agent 缓存都据它更新，不然恢复后仍显示"已归档"（P2-5）
    emitStoreStatusChanged(storeId, StoreStatus.OFFLINE)
  }
  return info.changes > 0
}

/**
 * 归档店铺 - §9.1 any -> archived
 */
export function archiveStore(storeId: string): boolean {
  const db = getDatabase()
  // 已归档/已删除直接拒绝：重复执行不该再关一次运行时、也不该再写一条审计
  const existing = db.prepare('SELECT status, deleted_at FROM stores WHERE id = ?').get(storeId) as { status?: string; deleted_at?: number | null } | undefined
  if (!existing || existing.deleted_at != null || existing.status === StoreStatus.ARCHIVED) return false

  /**
   * 归档 = 退出日常使用，必须**在主进程里**收口运行时（2026-12-10 审查 P1）。
   *
   * 以前只改 status：渲染层顺手关浏览器时看不出问题，但任何非界面调用方
   * （Agent 动作、将来别的入口）直接归档，就会留下"已归档但页面还在跑、任务还能派单"
   * 的店铺。关闭失败按 PROFILE_IN_USE 抛出，让调用方先关浏览器再重试。
   */
  releaseStoreRuntime(storeId)

  const stmt = db.prepare(`
    UPDATE stores 
    SET status = ?, updated_at = ?
    WHERE id = ? AND deleted_at IS NULL
  `)
  const info = stmt.run(StoreStatus.ARCHIVED, Date.now(), storeId)
  if (info.changes > 0) {
    writeAudit('store.archive', 'success', { storeId })
    emitStoreStatusChanged(storeId, StoreStatus.ARCHIVED)
  }
  return info.changes > 0
}

/**
 * 收敛店铺的浏览器运行时（视图 + 会话）：删除记录前必须做，否则内存里会留下
 * 指向已删店铺的 browserStates/activeSessions 残留（页面还能跑、任务引擎还会排队），
 * 且 session partition 的清理会被活动会话挡住。
 *
 * 关闭失败一律抛错而不是留下半删状态：调用方按错误返回，用户可以先关浏览器再重试。
 * 错误前缀用 PROFILE_IN_USE（"店铺浏览器正在运行"），IPC 层据此给出可行动提示。
 */
export function releaseStoreRuntime(storeId: string, options: { preserveSession?: boolean } = {}): void {
  try {
    closeStoreBrowser(storeId)
    ShopSessionManager.closeStoreSession(storeId, {
      // 软删除需要保留登录环境；物理删除会在 destroyStoreSession 中清理。
      preserveLogin: options.preserveSession !== false,
      allowDeleted: true
    })
    ShopSessionManager.closeCustomerServiceSession(storeId, {
      // 软删除保留登录快照，彻底删除会在 destroyStoreSession 中再次以 false 收敛。
      preserveLogin: options.preserveSession !== false,
      allowDeleted: true
    })
  } catch (error: any) {
    throw new Error(`PROFILE_IN_USE: 店铺运行环境未能关闭（${String(error?.message || error)}），已中止删除`)
  }
  if (getOpenStoreIds().includes(storeId) || ShopSessionManager.hasActiveSession(storeId) || getStandaloneWindowCount(storeId) > 0) {
    throw new Error('PROFILE_IN_USE: 店铺浏览器仍在运行，已中止删除；请先关闭该店铺浏览器')
  }
}

/**
 * 移入回收站（软删除）- §6.1 store:deletePermanent
 */
/**
 * 该店是否在回收站（deleted_at 非空）。
 * B1（2026-10-15 审查）：`store:purge` 的"任务清理 + 删店铺"组合动作必须先过这道校验——
 * 对活动店铺误执行不可撤销的清理是不可接受的；purgeStore 内部仍有同样判据兜底。
 */
export function isStoreInTrash(storeId: string): boolean {
  return !!getDatabase().prepare('SELECT 1 FROM stores WHERE id = ? AND deleted_at IS NOT NULL').get(storeId)
}

/**
 * 移入回收站（软删除）。
 *
 * 注意命名是历史遗留：早年语义为"从活动列表永久移除"，真正不可撤销的彻底删除是
 * `purgeStore`（B8，2026-10-15 审查保留函数名以避免无谓 churn，加此说明防误读）。
 * 软删**刻意不清理任务**——回收站恢复后任务要继续可用；任务清理发生在彻底删除时（B1）。
 */
export function deleteStorePermanent(storeId: string): boolean {
  const db = getDatabase()

  // 该操作是“移入回收站”，已在回收站的店铺不能重复执行并伪造一次删除审计。
  const existing = db.prepare('SELECT id FROM stores WHERE id = ? AND deleted_at IS NULL').get(storeId)
  if (!existing) return false

  // 先收敛浏览器运行时：店铺被移出列表后用户就没有关闭入口了，留下的视图/会话
  // 会继续跑（任务引擎也会继续往这个店铺派单）
  releaseStoreRuntime(storeId)

  // 软删除标记
  const stmt = db.prepare(`
    UPDATE stores 
    SET deleted_at = ?, updated_at = ?
    WHERE id = ? AND deleted_at IS NULL
  `)
  
  const info = stmt.run(Date.now(), Date.now(), storeId)
  if (info.changes > 0) writeAudit('store.deletePermanent', 'success', { storeId })
  return info.changes > 0
}

/**
 * 彻底删除（回收站内"删除不可撤销"，§10.2 / §27）
 * 物理删除 stores 及级联行、session partition、店铺下载目录。
 */
export async function purgeStore(storeId: string): Promise<boolean> {
  const db = getDatabase()
  const row = db.prepare('SELECT id FROM stores WHERE id = ? AND deleted_at IS NOT NULL').get(storeId)
  if (!row) return false

  // 删记录前先收敛运行时（视图/会话），否则 partition 被活动会话占着清不干净
  releaseStoreRuntime(storeId, { preserveSession: false })

  // 先写审计（此时 stores 行仍在，满足 audit_logs.store_id 外键；
  // 删除 store 后该行 store_id 依 ON DELETE SET NULL 置空，审计记录本身保留）
  writeAudit('store.purge', 'success', { storeId })

  // Session 的 partition 和会话级 Cookie 快照由统一 Facade 清理，
  // 避免关闭流程异步快照把已经删除的登录环境重新写回来。
  await ShopSessionManager.destroyStoreSession(storeId)

  // 级联删除依赖行（foreign_keys ON，ON DELETE CASCADE 覆盖 tabs/bookmarks/downloads/browser_profiles/store_proxies）
  db.prepare('DELETE FROM stores WHERE id = ?').run(storeId)

  // 清理店铺下载目录
  try {
    rmSync(join(app.getPath('userData'), 'stores', storeId), { recursive: true, force: true })
  } catch { /* ignore */ }

  return true
}

/**
 * 重新排序店铺 - §6.1
 */
export function reorderStores(orderedStoreIds: string[]): boolean {
  const db = getDatabase()
  const liveStoreIds = (db.prepare('SELECT id FROM stores WHERE deleted_at IS NULL').all() as Array<{ id: string }>).map(row => row.id)
  const liveSet = new Set(liveStoreIds)
  // Main 进程边界不接受子集、未知 ID 或包含已删除店铺的排序请求，
  // 否则会留下重复/不连续的 sort_order，下一次列表查询的顺序就不稳定。
  if (orderedStoreIds.length !== liveStoreIds.length || orderedStoreIds.some(id => !liveSet.has(id))) return false

  db.transaction(() => {
    const stmt = db.prepare('UPDATE stores SET sort_order = ?, updated_at = ? WHERE id = ?')
    
    orderedStoreIds.forEach((storeId, index) => {
      stmt.run(index, Date.now(), storeId)
    })
  })()
  writeAudit('store.reorder', 'success', {
    requestId: JSON.stringify({ count: orderedStoreIds.length })
  })
  return true
}

/**
 * 设置店铺分组 - §6.1
 */
export function setStoreGroup(storeId: string, groupName: string | null): boolean {
  const db = getDatabase()
  const stmt = db.prepare(`
    UPDATE stores 
    SET group_name = ?, updated_at = ?
    WHERE id = ? AND deleted_at IS NULL
  `)
  
  const info = stmt.run(groupName, Date.now(), storeId)
  if (info.changes > 0) {
    writeAudit('store.setGroup', 'success', {
      storeId,
      requestId: JSON.stringify({ grouped: !!groupName })
    })
  }
  return info.changes > 0
}

/**
 * 更新店铺最后活动时间 - §8.2
 */
export function updateStoreLastActive(storeId: string): void {
  const db = getDatabase()
  const stmt = db.prepare(`
    UPDATE stores 
    SET last_active_at = ?, updated_at = ?
    WHERE id = ?
  `)
  
  stmt.run(Date.now(), Date.now(), storeId)
}

/**
 * 更新店铺状态 - §9.1 状态机
 */
export function updateStoreStatus(storeId: string, status: StoreStatus): boolean {
  const db = getDatabase()
  const stmt = db.prepare(`
    UPDATE stores 
    SET status = ?, updated_at = ?
    WHERE id = ?
  `)
  
  const info = stmt.run(status, Date.now(), storeId)
  if (info.changes > 0) {
    emitStoreStatusChanged(storeId, status)
  }
  return info.changes > 0
}

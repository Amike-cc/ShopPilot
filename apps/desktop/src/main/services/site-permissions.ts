/**
 * 站点权限（按店铺 + origin 记忆）。
 *
 * 背景：权限处理此前是"只放行剪贴板写入，其余一律拒绝"（安全默认）。但商家实际会用到
 * 摄像头/麦克风（直播、拍图上传）与通知；一律拒绝且不给提示，用户只会看到"点了没反应"。
 * 现在只对**可询问**的权限（media / notifications）走"询问 → 记住"，其余仍默认拒绝。
 *
 * 为什么键里必须有 storeId：同平台不同店铺是不同身份（各自 Session/分区/登录态），
 * A 店允许摄像头不等于 B 店也应允许；origin 再区分同一店铺内的不同站点。
 */
import type Database from 'better-sqlite3'
import { randomUUID } from 'crypto'
import { getDatabase } from '../db/database'

export type SitePermissionDecision = 'allow' | 'block'

/**
 * 允许弹出询问的权限。其余权限（通知/HID/串口/USB/屏幕共享等）仍按安全默认直接拒绝。
 *
 * 为什么只有 media：Electron 的权限检查（setPermissionCheckHandler）只能返回"允许/拒绝"，
 * 没有"待询问"这一态；通知类 API 会先走检查，检查返回 false 就直接把页面判成 denied，
 * 请求处理器根本不会被调用。若为了让通知弹窗而让检查返回 true，等于**未经确认就放行**——
 * 比直接拒绝更糟。摄像头/麦克风走的是 getUM 请求路径，能稳定到达请求处理器，因此只对它询问。
 */
export const ASKABLE_PERMISSIONS = ['media'] as const
export type AskablePermission = (typeof ASKABLE_PERMISSIONS)[number]

export function isAskablePermission(permission: string): permission is AskablePermission {
  return (ASKABLE_PERMISSIONS as readonly string[]).includes(permission)
}

/** 权限的中文名（提示框与日志共用；未知权限原样返回，不编造文案） */
export function permissionLabel(permission: string, mediaTypes?: readonly string[]): string {
  if (permission === 'media') {
    const types = (mediaTypes || []).map(String)
    if (types.includes('video') && types.includes('audio')) return '摄像头和麦克风'
    if (types.includes('video')) return '摄像头'
    if (types.includes('audio')) return '麦克风'
    return '摄像头/麦克风'
  }
  if (permission === 'notifications') return '桌面通知'
  return permission
}

/** origin 归一：解析失败（about:blank / 已销毁页面）返回 null，调用方按拒绝处理 */
export function normalizeOrigin(url: string): string | null {
  try {
    const parsed = new URL(String(url || ''))
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
    return parsed.origin
  } catch { return null }
}

export function getSitePermission(storeId: string, origin: string, permission: string, db: Database.Database = getDatabase()): SitePermissionDecision | null {
  try {
    const row = db
      .prepare('SELECT decision FROM site_permissions WHERE store_id = ? AND origin = ? AND permission = ?')
      .get(storeId, origin, permission) as { decision?: string } | undefined
    return row?.decision === 'allow' || row?.decision === 'block' ? row.decision : null
  } catch { return null }
}

export function setSitePermission(storeId: string, origin: string, permission: string, decision: SitePermissionDecision, db: Database.Database = getDatabase()): void {
  const now = Date.now()
  db.prepare(`
    INSERT INTO site_permissions(id, store_id, origin, permission, decision, created_at, updated_at)
    VALUES(?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(store_id, origin, permission) DO UPDATE SET decision = excluded.decision, updated_at = excluded.updated_at
  `).run(randomUUID(), storeId, origin, permission, decision, now, now)
}

export interface SitePermissionRow { origin: string; permission: string; decision: SitePermissionDecision; updatedAt: number }

export function listSitePermissions(storeId: string, db: Database.Database = getDatabase()): SitePermissionRow[] {
  const rows = db
    .prepare('SELECT origin, permission, decision, updated_at FROM site_permissions WHERE store_id = ? ORDER BY updated_at DESC')
    .all(storeId) as Array<Record<string, unknown>>
  return rows.map(row => ({
    origin: String(row.origin),
    permission: String(row.permission),
    decision: String(row.decision) === 'allow' ? 'allow' : 'block',
    updatedAt: Number(row.updated_at) || 0
  }))
}

/**
 * 移除已记住的站点权限。
 *
 * 条件按"给了才加"拼，而不是三段 SQL 分支：origin / permission 都是可省参数，
 * 分支写法很容易漏掉"只给了 permission"这种组合，最后一条都没删掉却回报成功。
 */
export function clearSitePermissions(storeId: string, origin?: string, permission?: string, database: Database.Database = getDatabase()): number {
  const db = database
  const clauses = ['store_id = ?']
  const params: string[] = [storeId]
  if (origin) { clauses.push('origin = ?'); params.push(origin) }
  if (permission) { clauses.push('permission = ?'); params.push(permission) }
  const info = db.prepare(`DELETE FROM site_permissions WHERE ${clauses.join(' AND ')}`).run(...params)
  return Number(info.changes) || 0
}

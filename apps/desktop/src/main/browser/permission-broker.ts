/**
 * 权限询问的"主进程 ↔ 渲染层"桥（2026-12-10）。
 *
 * 为什么要有超时：权限回调是 Chromium 等在那里的（页面拿不到摄像头就一直 pending）。
 * 渲染层可能正在重载、窗口可能已隐藏、用户可能离开——任何一条都**不能**让回调永远挂着，
 * 所以 15 秒没答复一律按拒绝处理（安全默认），并留一条日志说明是超时而不是用户点拒绝。
 *
 * 单例模块：同一时刻可能有多个请求（两家店各一个），用 requestId 区分；
 * 答复只能消费一次（resolvePermissionDecision 返回是否命中），防止渲染层重放。
 */
import { BrowserWindow } from 'electron'
import { randomUUID } from 'crypto'
import { EVENT_CHANNELS } from '@shared/contracts/ipc'
import { logMain } from '../services/logger'
import { setSitePermission } from '../services/site-permissions'

export const PERMISSION_PROMPT_TIMEOUT_MS = 15_000

interface PendingEntry {
  /** 同一 (store, origin, permission) 的多个请求共享一次询问：页面可以连续调用两次 requestPermission，
   *  用户不该看到两个一模一样的弹窗 */
  input: PermissionPromptInput
  timer: NodeJS.Timeout
  resolvers: Array<(allow: boolean) => void>
}
const pending = new Map<string, PendingEntry>()
/** 归一键：同一店铺 + 站点 + 权限只保留一个在途询问 */
const pendingKeys = new Map<string, string>()
function promptKey(input: PermissionPromptInput): string {
  return `${input.storeId}|\u0000${input.origin}|\u0000${input.permission}`
}

export interface PermissionPromptInput {
  storeId: string
  origin: string
  permission: string
  /** 中文名（摄像头/麦克风/桌面通知），由 site-permissions.permissionLabel 生成 */
  label: string
  mediaTypes?: readonly string[]
}

/** 通知渲染层"这个请求已经不需要答复了"（超时/发送失败/退出），把卡片收掉 */
function notifyClosed(requestId: string): void {
  const wc = hostWebContents()
  if (!wc || wc.isDestroyed()) return
  try { wc.send(EVENT_CHANNELS.PERMISSION_REQUEST_CLOSED, { requestId }) } catch { /* 窗口已销毁 */ }
}

function hostWebContents(): Electron.WebContents | null {
  const focused = BrowserWindow.getFocusedWindow()
  if (focused && !focused.isDestroyed()) return focused.webContents
  const fallback = BrowserWindow.getAllWindows().find(win => !win.isDestroyed() && !win.webContents.isDestroyed())
  return fallback ? fallback.webContents : null
}

/** 向渲染层发一次询问；没有可用窗口、发送失败或超时都按拒绝返回。 */
export function requestPermissionDecision(input: PermissionPromptInput): Promise<boolean> {
  // 同一 (store, origin, permission) 已在询问中：合流到同一个答复，不再弹第二个窗
  const mergedRequestId = pendingKeys.get(promptKey(input))
  if (mergedRequestId) {
    const existing = pending.get(mergedRequestId)
    if (existing) return new Promise<boolean>(resolve => { existing.resolvers.push(resolve) })
  }
  const wc = hostWebContents()
  if (!wc) { logMain('warn', `[permission] 无可用窗口，按拒绝处理 store=${input.storeId} permission=${input.permission}`); return Promise.resolve(false) }
  const requestId = randomUUID()
  return new Promise<boolean>(resolve => {
    const pendingResolvers = [resolve]
    const timer = setTimeout(() => {
      pending.delete(requestId)
      pendingKeys.delete(promptKey(input))
      logMain('info', `[permission] 询问超时（${PERMISSION_PROMPT_TIMEOUT_MS}ms）按拒绝 store=${input.storeId} permission=${input.permission}`)
      // 主进程已经按拒绝收口，渲染层那张卡片必须一起收掉，否则用户点到的是过期请求
      notifyClosed(requestId)
      for (const listener of pendingResolvers) listener(false)
    }, PERMISSION_PROMPT_TIMEOUT_MS)
    if (typeof timer.unref === 'function') timer.unref()
    pending.set(requestId, { input, timer, resolvers: pendingResolvers })
    pendingKeys.set(promptKey(input), requestId)
    try {
      wc.send(EVENT_CHANNELS.PERMISSION_REQUEST, {
        requestId,
        storeId: input.storeId,
        origin: input.origin,
        permission: input.permission,
        label: input.label,
        mediaTypes: [...(input.mediaTypes || [])],
        requestedAt: Date.now()
      })
    } catch (error) {
      pending.delete(requestId)
      pendingKeys.delete(promptKey(input))
      clearTimeout(timer)
      notifyClosed(requestId)
      logMain('warn', `[permission] 发送询问失败，按拒绝处理：${String((error as Error)?.message || error).slice(0, 160)}`)
      resolve(false)
    }
  })
}

/** 渲染层的答复：只有仍挂着的请求会被消费（幂等、防重放）。 */
export function resolvePermissionDecision(requestId: string, allow: boolean, remember = false): boolean {
  const entry = pending.get(requestId)
  if (!entry) return false
  pending.delete(requestId)
  pendingKeys.delete(promptKey(entry.input))
  clearTimeout(entry.timer)
  // 「记住」只写这一次询问对应的 store+origin+permission，不碰其它店铺/站点
  if (remember) {
    try {
      setSitePermission(entry.input.storeId, entry.input.origin, entry.input.permission, allow ? 'allow' : 'block')
      logMain('info', `[permission] 已记住 store=${entry.input.storeId} origin=${entry.input.origin} permission=${entry.input.permission} decision=${allow ? 'allow' : 'block'}`)
    } catch (error) {
      logMain('warn', `[permission] 记住权限失败（本次仍然按答复执行）：${String((error as Error)?.message || error).slice(0, 160)}`)
    }
  }
  for (const resolve of entry.resolvers) resolve(allow)
  return true
}

/** 退出/切店时把挂着的询问全部按拒绝收口（否则要等 15 秒超时） */
export function dismissPermissionPrompts(): void {
  for (const [requestId, entry] of [...pending]) {
    pending.delete(requestId)
    pendingKeys.delete(promptKey(entry.input))
    clearTimeout(entry.timer)
    notifyClosed(requestId)
    for (const resolve of entry.resolvers) resolve(false)
  }
}

export function pendingPermissionPromptCount(): number { return pending.size }

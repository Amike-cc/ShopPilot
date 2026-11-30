/**
 * 店铺页面的进程级隔离策略（2026-11-30 严格隔离）。
 *
 * 分区隔离解决了 Cookie/localStorage，但 WebRTC 仍可能绕过代理直接暴露本机/内网 IP，
 * 平台可以把多家店并到同一出口。这里对每个承载店铺页面的 WebContents 统一设置
 * `disable_non_proxied_udp`：只允许经代理的 UDP；没有代理时 WebRTC 不会绕出去。
 *
 * 只做这一项：Canvas/Audio 噪声与 UA/屏幕/WebGL 已由 fingerprint-injector 按店铺注入，
 * 不在这里重复覆盖。
 */
import type { WebContents } from 'electron'

const zoomLocked = new WeakSet<WebContents>()

export function applyStoreIsolationPolicies(webContents: WebContents): void {
  if (!webContents || webContents.isDestroyed()) return
  try {
    webContents.setWebRTCIPHandlingPolicy('disable_non_proxied_udp')
  } catch {
    // 旧 Electron / 已销毁的 guest：策略设置失败不能阻塞页面本身
  }
  /**
   * 网页缩放已按产品要求移除（2026-11-30）：Electron 44 的 setZoomMode('disabled')
   * 会在跨导航时持续忽略所有缩放（包括旧 session 按 origin 记忆的缩放），
   * 再辅以 setZoomFactor(1) 与 zoom-changed 兜底。键盘快捷键在 before-input-event
   * 里直接吞掉，应用菜单也不再提供 Zoom In/Out 角色。
   */
  try { webContents.setZoomMode('disabled') } catch { /* 旧 Electron */ }
  try { webContents.setZoomFactor(1) } catch { /* ignore */ }
  try {
    const limited = webContents.setVisualZoomLevelLimits(1, 1)
    if (limited && typeof (limited as Promise<void>).catch === 'function') {
      void (limited as Promise<void>).catch(() => undefined)
    }
  } catch { /* ignore */ }
  if (!zoomLocked.has(webContents)) {
    zoomLocked.add(webContents)
    try {
      webContents.on('zoom-changed', (event: Electron.Event) => {
        event.preventDefault()
        try { webContents.setZoomFactor(1) } catch { /* page destroyed */ }
      })
    } catch { /* ignore */ }
  }
}

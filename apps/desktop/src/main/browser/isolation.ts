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
   * 网页缩放已按产品要求移除（2026-11-30）：禁用 pinch 视觉缩放，把缩放因子锁在 100%，
   * 并拦截 Ctrl+滚轮触发的 zoom-changed。键盘快捷键在 before-input-event 里直接吞掉，
   * 应用菜单也不再提供 Zoom In/Out 角色。
   */
  try { webContents.setVisualZoomLevelLimits(1, 1) } catch { /* ignore */ }
  try { webContents.setZoomFactor(1) } catch { /* ignore */ }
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

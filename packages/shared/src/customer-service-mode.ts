/**
 * 客服后台监控总开关（2026-12-04）。
 *
 * 默认关：只有打开客服工作区才启动监控，离开即停，避免为每家店常驻隐藏页。
 * 用户显式开启后，应用启动即开始监控，关闭客服工作区也不停，以便继续收到
 * 未读提醒（代价是每店一个隐藏页，约 150–300MB）。
 */
export const CUSTOMER_BACKGROUND_MONITOR_SETTING = 'customerService.backgroundMonitor'

export function parseCustomerBackgroundMonitor(raw: unknown): boolean {
  if (raw === true || raw === 1) return true
  if (typeof raw === 'string') {
    const text = raw.trim().toLowerCase()
    return text === 'true' || text === '1'
  }
  return false
}

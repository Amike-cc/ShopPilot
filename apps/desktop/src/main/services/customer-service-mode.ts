import { getDatabase } from '../db/database'
import {
  CUSTOMER_BACKGROUND_MONITOR_SETTING,
  parseCustomerBackgroundMonitor
} from '@shared/customer-service-mode'

export { CUSTOMER_BACKGROUND_MONITOR_SETTING, parseCustomerBackgroundMonitor }

export function isCustomerBackgroundMonitorEnabled(): boolean {
  try {
    const row = getDatabase()
      .prepare('SELECT value_json FROM app_settings WHERE key = ?')
      .get(CUSTOMER_BACKGROUND_MONITOR_SETTING) as { value_json?: string } | undefined
    if (!row?.value_json) return false
    return parseCustomerBackgroundMonitor(JSON.parse(row.value_json))
  } catch {
    // 设置读不到时停在安全侧：不常驻后台监控
    return false
  }
}

import { describe, expect, it } from 'vitest'
import {
  CUSTOMER_BACKGROUND_MONITOR_SETTING,
  parseCustomerBackgroundMonitor
} from '@shared/customer-service-mode'

describe('客服后台监控设置', () => {
  it('设置键稳定，供主进程与渲染层共用', () => {
    expect(CUSTOMER_BACKGROUND_MONITOR_SETTING).toBe('customerService.backgroundMonitor')
  })

  it('布尔/数字/字符串都按显式开启解析，缺省与非法值一律关', () => {
    expect(parseCustomerBackgroundMonitor(true)).toBe(true)
    expect(parseCustomerBackgroundMonitor(1)).toBe(true)
    expect(parseCustomerBackgroundMonitor('true')).toBe(true)
    expect(parseCustomerBackgroundMonitor(' 1 ')).toBe(true)
    expect(parseCustomerBackgroundMonitor(false)).toBe(false)
    expect(parseCustomerBackgroundMonitor(0)).toBe(false)
    expect(parseCustomerBackgroundMonitor('false')).toBe(false)
    expect(parseCustomerBackgroundMonitor(undefined)).toBe(false)
    expect(parseCustomerBackgroundMonitor({})).toBe(false)
  })
})

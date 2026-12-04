import { describe, expect, it } from 'vitest'
import { formatValue } from '../../apps/desktop/src/renderer/src/features/workbench/use-invoice-detail'

/**
 * 数据中心指标文案（2026-12-03 真实用户测试）：
 * 没有采集数据时平台对比曾显示「¥ 0 / 0 / ¥ 0」，看起来像当天真的零销售；
 * 未采集必须显示「—」，真实的 0 仍然显示 0。
 */
describe('数据中心指标文案', () => {
  it('未采集（null / 空串 / 非数字）显示 —', () => {
    expect(formatValue(null, 'biz.gmv')).toBe('—')
    expect(formatValue(undefined, 'biz.orders')).toBe('—')
    expect(formatValue('', 'biz.adSpend')).toBe('—')
    expect(formatValue(Number.NaN, 'biz.gmv')).toBe('—')
  })

  it('真实的 0 不被当成未采集', () => {
    expect(formatValue(0, 'biz.gmv')).toBe('¥ 0')
    expect(formatValue(0, 'biz.orders')).toBe('0')
  })
})

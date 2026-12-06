import { describe, expect, it } from 'vitest'
import type { SalesMetrics } from '@shared/contracts/sales-metrics'
import { salesMetricsPeriodBounds } from '@shared/sales-metrics-rules'
import { pickCurrentCollectedMetric } from '../../apps/desktop/src/renderer/src/features/workbench/overview-collected-period'

/**
 * 总览 KPI 只认"当前窗口"的采集记录（2026-12-05 审查）。
 *
 * 采集按天对齐、同一天原地更新，所以每店的最新一条未必属于当前窗口：调度停过一天时，
 * 「今日」口径下拿到的其实是昨天的整日数字，卡片却照常写成今日成交额。
 */

const DAY = 86_400_000
/** 本机时区的某个固定"现在"：2026-12-05 10:30 */
const NOW = new Date(2026, 11, 5, 10, 30, 0).getTime()

function metric(periodType: SalesMetrics['periodType'], endOffsetDays: number, gross: number): SalesMetrics {
  const endOfDay = (days: number): number => {
    const d = new Date(NOW)
    return new Date(d.getFullYear(), d.getMonth(), d.getDate() + days).getTime() + DAY - 1
  }
  return {
    platform: '抖店',
    storeId: 'store-1',
    periodType,
    periodStart: endOfDay(endOffsetDays) - DAY + 1,
    periodEnd: endOfDay(endOffsetDays),
    collectedAt: endOfDay(endOffsetDays) - 3_600_000 * 6,
    metricDefinitionVersion: 'v1',
    grossSalesAmountMinor: gross,
    paidOrderCount: 1,
    refundAmountMinor: null,
    refundOrderCount: null,
    adSpendMinor: null
  } as unknown as SalesMetrics
}

describe('pickCurrentCollectedMetric：每店只取当前窗口的那一条', () => {
  it('TODAY：昨天采的"当日"记录不算今天的（此前直接取 series[0]，卡片会把昨天整日的数字当今天）', () => {
    const series = [metric('TODAY', -1, 999_00), metric('TODAY', -2, 500_00)]
    expect(pickCurrentCollectedMetric(series, 'TODAY', NOW)).toBeNull()
    expect(pickCurrentCollectedMetric([metric('TODAY', 0, 120_00), ...series], 'TODAY', NOW)?.grossSalesAmountMinor).toBe(120_00)
  })

  it('YESTERDAY：窗口必须正好是昨天；前天采的"昨日"记录不算', () => {
    expect(pickCurrentCollectedMetric([metric('YESTERDAY', -2, 700_00)], 'YESTERDAY', NOW)).toBeNull()
    expect(pickCurrentCollectedMetric([metric('YESTERDAY', -1, 800_00)], 'YESTERDAY', NOW)?.grossSalesAmountMinor).toBe(800_00)
  })

  it('滚动窗口（近 7 日 / 近 30 日）：昨天采的仍保留（有 6/7 重叠），更早的丢弃', () => {
    expect(pickCurrentCollectedMetric([metric('LAST_7_DAYS', 0, 10)], 'LAST_7_DAYS', NOW)?.grossSalesAmountMinor).toBe(10)
    expect(pickCurrentCollectedMetric([metric('LAST_7_DAYS', -1, 11)], 'LAST_7_DAYS', NOW)?.grossSalesAmountMinor).toBe(11)
    expect(pickCurrentCollectedMetric([metric('LAST_7_DAYS', -2, 12)], 'LAST_7_DAYS', NOW)).toBeNull()
    expect(pickCurrentCollectedMetric([metric('LAST_30_DAYS', -1, 13)], 'LAST_30_DAYS', NOW)?.grossSalesAmountMinor).toBe(13)
    expect(pickCurrentCollectedMetric([metric('LAST_30_DAYS', -3, 14)], 'LAST_30_DAYS', NOW)).toBeNull()
  })

  it('按 series 顺序取第一条合格的（列表本就按 period_end / collected_at 倒序），越过不合格的旧窗口', () => {
    const series = [metric('LAST_7_DAYS', 0, 21), metric('LAST_7_DAYS', -1, 22), metric('LAST_7_DAYS', -4, 23)]
    expect(pickCurrentCollectedMetric(series, 'LAST_7_DAYS', NOW)?.grossSalesAmountMinor).toBe(21)
    const onlyOld = [metric('LAST_7_DAYS', -1, 31), metric('LAST_7_DAYS', -5, 32)]
    expect(pickCurrentCollectedMetric(onlyOld, 'LAST_7_DAYS', NOW)?.grossSalesAmountMinor).toBe(31)
  })

  it('没有记录、或窗口结束时间不是数字时返回 null', () => {
    expect(pickCurrentCollectedMetric([], 'TODAY', NOW)).toBeNull()
    const broken = { ...metric('TODAY', 0, 1), periodEnd: Number.NaN } as SalesMetrics
    expect(pickCurrentCollectedMetric([broken], 'TODAY', NOW)).toBeNull()
  })

  it('CUSTOM 口径不按窗口过滤，保持取最新一条', () => {
    expect(pickCurrentCollectedMetric([metric('CUSTOM', -9, 44)], 'CUSTOM', NOW)?.grossSalesAmountMinor).toBe(44)
  })

  it('窗口边界与本机时区一致：跨过午夜后"今天"的判断跟着换日', () => {
    const lateNight = new Date(2026, 11, 5, 23, 59, 0).getTime()
    const nextMidnight = new Date(2026, 11, 6, 0, 1, 0).getTime()
    const todayRecord = metric('TODAY', 0, 77)
    expect(pickCurrentCollectedMetric([todayRecord], 'TODAY', lateNight)).toBe(todayRecord)
    // 过了午夜，同一条记录属于"昨天"的窗口，不再算今天
    expect(pickCurrentCollectedMetric([todayRecord], 'TODAY', nextMidnight)).toBeNull()
    // 与唯一的周期边界实现同源
    expect(salesMetricsPeriodBounds('TODAY', nextMidnight).start).toBe(new Date(2026, 11, 6).getTime())
  })
})

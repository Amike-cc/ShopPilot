import type { SalesMetrics, SalesMetricsPeriodType } from '@shared/contracts/sales-metrics'
import { salesMetricsPeriodBounds } from '@shared/sales-metrics-rules'

const DAY_MS = 86_400_000
/** 有夏令时的时区里"一天"可能是 23/25 小时：按天比较时留出这一小时的余量 */
const DST_SLACK_MS = 3_600_000

/**
 * 某口径下"当前窗口"的那一条采集记录（纯函数，供总览 KPI 与单测使用）。
 *
 * 采集按天对齐、同一天原地更新，所以每店的最新一条**未必属于当前窗口**：调度停过一天、
 * 或某家店连续失败/熔断时，「今日」口径下拿到的其实是昨天的整日数字，卡片却照常写成
 * 今日成交额（2026-12-05 审查）。规则：
 * · TODAY / YESTERDAY：窗口结束日必须与当前窗口是同一天（精确匹配）；
 * · LAST_7_DAYS / LAST_30_DAYS：窗口结束日不得早于昨天——昨天采的近 7 日仍有 6/7 重叠，
 *   保留（卡片上的"N 小时前"照常提示），更早的丢弃。
 * 没有合格记录返回 null，由卡片如实显示「未采集到该字段」或回落任务快照并标注来源。
 */
export function pickCurrentCollectedMetric(
  series: readonly SalesMetrics[],
  periodType: SalesMetricsPeriodType,
  now: number = Date.now()
): SalesMetrics | null {
  if (periodType === 'CUSTOM') return series[0] ?? null
  const expected = salesMetricsPeriodBounds(periodType, now)
  const tolerance = (periodType === 'TODAY' || periodType === 'YESTERDAY' ? 0 : DAY_MS) + DST_SLACK_MS
  for (const metric of series) {
    if (!metric) continue
    const end = Number(metric.periodEnd)
    if (!Number.isFinite(end)) continue
    if (end > expected.end) continue
    if (expected.end - end > tolerance) continue
    return metric
  }
  return null
}

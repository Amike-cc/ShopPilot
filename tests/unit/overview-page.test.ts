import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'

const PAGE = readFileSync(
  'apps/desktop/src/renderer/src/features/workbench/components/DashboardOverviewPage.vue',
  'utf8'
)
const DATA = readFileSync(
  'apps/desktop/src/renderer/src/features/workbench/use-dashboard-overview.ts',
  'utf8'
)

describe('经营总览重构', () => {
  it('保留销售概览主线与刷新入口', () => {
    expect(PAGE).toContain('data-test="overview-refresh"')
    expect(PAGE).toContain('data-test="overview-summary"')
    expect(PAGE).toContain('销售概览')
    expect(PAGE).toContain('销售趋势')
    expect(PAGE).toContain('v-for="kpi in kpiRow"')
    expect(PAGE).toContain('trendPlot')
  })

  it('删除快捷操作、右栏平台同步和 AI 推广卡', () => {
    expect(PAGE).not.toContain('quick-action-analytics')
    expect(PAGE).not.toContain('id="quick-start"')
    expect(PAGE).not.toContain('id="platform-sync"')
    expect(PAGE).not.toContain('id="ai-assistant"')
    expect(PAGE).not.toContain('ov-rail')
    expect(PAGE).not.toContain('ov-card-dark')
  })

  it('待开发票只保留紧凑待办条，没有待办时不占位', () => {
    expect(PAGE).toContain('data-test="overview-invoice-todo"')
    expect(PAGE).toContain('invoiceTodoState !== \'loading\' && pendingInvoices.length')
    expect(PAGE).toContain('待开发票 {{ pendingInvoices.length }} 家店铺')
    expect(PAGE).not.toContain('id="invoice-todo"')
  })

  it('空趋势使用紧凑提示而不是大块空白', () => {
    expect(PAGE).toContain('ov-trend-empty')
    expect(PAGE).toContain('去数据分析')
    expect(PAGE).not.toContain('暂无可用趋势数据')
  })

  it('数据陈旧时显示年龄提醒，刷新会跳过归档店', () => {
    expect(PAGE).toContain('data-test="overview-data-age"')
    expect(PAGE).toContain('dataStale ? \'ui-chip--warning\' : \'ui-chip--soft\'')
    expect(DATA).toContain('const dataStale = computed(')
    expect(DATA).toContain('Date.now() - latestDataAt.value > 30 * 60 * 1000')
    expect(DATA).toContain('store.status !== \'archived\'')
  })

  it('每个 KPI 使用自己的最新采集时间，不用全局最新时间掩盖旧字段', () => {
    expect(DATA).toContain('freshestAt: number | null')
    expect(DATA).toContain('${relativeTime(stat.freshestAt ?? null)}')
    expect(DATA).toContain('${roi.covered}/${roi.total} 家 · ${relativeTime(roi.freshestAt)}')
  })

  it('趋势图有订单数右轴，并明确今日口径画的是最近 7 天每日总额', () => {
    expect(PAGE).toContain('chartYAxisOrders')
    expect(PAGE).toContain('订单数（右轴）')
    expect(PAGE).toContain('chart-y-label--right')
    expect(PAGE).toContain('viewBox="0 0 920 260"')
    expect(DATA).toContain('const chartYAxisOrders = computed(')
    expect(DATA).toContain('每日总额 · 最近 7 天')
    expect(PAGE).toContain('trendScopeLabel')
  })

  it('快速切换口径有请求序号防串档，归档店铺不参与快照/KPI/平台统计', () => {
    expect(DATA).toContain('collectedLoadSeq')
    expect(DATA).toContain('if (seq !== collectedLoadSeq) return')
    expect(DATA).toContain('snapshotLoadSeq')
    expect(DATA).toContain('activeStores.value.map(async store =>')
    expect(DATA).toContain('store.status !== \'archived\'')
    expect(DATA).toContain('activeStores.value.length || snapshots.value.length')
  })

  it('30 天趋势会抽稀横轴标签，平台筛选失效时回落全部平台', () => {
    expect(DATA).toContain('const labelEvery = points.length <= 8 ? 1 : Math.ceil(points.length / 8)')
    expect(DATA).toContain('showLabel: index === 0 || index === points.length - 1 || index % labelEvery === 0')
    expect(PAGE).toContain('v-if="point.showLabel"')
    expect(DATA).toContain('watch(platformOptions, options =>')
    expect(DATA).toContain("selectedPlatform.value = 'all'")
  })
})

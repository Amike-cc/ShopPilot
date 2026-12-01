import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'

const PAGE = readFileSync(
  'apps/desktop/src/renderer/src/features/workbench/components/DashboardOverviewPage.vue',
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
})

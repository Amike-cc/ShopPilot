import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { StoreHealthReport } from '@shared/schemas/store-health'

const mocks = vi.hoisted(() => ({
  chat: vi.fn(),
  budget: vi.fn(() => ({ historyChars: 4000, outputTokens: 900 }))
}))

vi.mock('../../apps/desktop/src/main/services/agent-runtime', () => ({
  chatCompleteForAgent: mocks.chat,
  getAgentContextBudget: mocks.budget
}))

import { buildHealthMarkdown } from '../../apps/desktop/src/main/services/store-health/markdown'
import { buildHealthInterpretPayload, interpretStoreHealth } from '../../apps/desktop/src/main/services/store-health/interpret'

const AT = Date.UTC(2026, 11, 9, 14, 0, 0)

function fixture(): StoreHealthReport {
  return {
    id: 'health_test',
    generatedAt: AT,
    durationMs: 9,
    scope: 'all',
    storeCount: 1,
    activeStoreCount: 1,
    stores: [{
      storeId: 'store_a',
      name: 'A|B 小店',
      platform: '抖店',
      status: 'needs_login',
      statusLabel: '登录失效',
      score: 68,
      scoreFormula: '覆盖 12/17 权重，得分 68',
      checks: [
        { id: 'login', label: '登录态', level: 'risk', detail: '登录失效', weight: 3, evidenceIds: ['ev_1'] },
        { id: 'backend', label: '后台地址', level: 'ok', detail: '已填写', weight: 2, evidenceIds: ['ev_1'] }
      ],
      findingIds: ['risk_1']
    }],
    score: { value: 68, formula: '得分 = Σ(检查权重 × 状态系数) ÷ Σ(已覆盖权重) × 100', coveredWeight: 12, totalWeight: 17, excludedDimensions: ['经营指标'] },
    verdict: '1 家在营店铺，健康分 68/100。',
    counts: { p0: 1, p1: 0, p2: 0, observations: 0, gaps: 1, opportunities: 1 },
    risks: [{
      id: 'risk_1',
      severity: 'P0',
      title: '「A|B 小店」需要重新登录',
      detail: '店铺状态为登录失效 <b>不是 HTML</b>',
      storeIds: ['store_a'],
      evidenceIds: ['ev_1'],
      action: '在店铺工作台完成登录后重试。'
    }],
    observations: [],
    opportunities: [{
      id: 'opp_1',
      severity: 'OBS',
      title: '有 1 条未读咨询',
      detail: '响应速度影响体验。',
      storeIds: ['store_a'],
      evidenceIds: [],
      action: '进入客服工作区处理。'
    }],
    actions: [{ id: 'act_1', day: 1, title: '登录', detail: '完成扫码登录', storeIds: ['store_a'], evidenceIds: ['ev_1'] }],
    gaps: [{ id: 'gap_orders', dimension: 'orders', label: '订单数据未采集', reason: '本机没有订单表', suggestedAction: '需要时手工导入', evidenceIds: [] }],
    evidence: [{ id: 'ev_1', source: 'stores', ref: 'store_a', field: 'status', observedAt: AT, note: '店铺基础信息（不含页面与登录态）' }],
    toolIds: ['stores'],
    dataBoundary: '本次体检只读本机数据库，不打开店铺页面、不读取平台后台、不做任何写操作。'
  }
}

describe('体检报告：Markdown 与 AI 解读边界', () => {
  it('Markdown 覆盖结论文本、风险、行动、缺口与证据索引', () => {
    const markdown = buildHealthMarkdown(fixture())
    expect(markdown).toContain('# 全店体检报告')
    expect(markdown).toContain('## 风险与处理（1）')
    expect(markdown).toContain('### P0 ·')
    expect(markdown).toContain('## 7 日行动（1）')
    expect(markdown).toContain('## 未采集（1）')
    expect(markdown).toContain('## 证据索引（1）')
    expect(markdown).toContain('ev_1')
    expect(markdown).toContain('由 ShopPilot「只读全店体检」生成。')
  })

  it('店铺名里的竖线与 HTML 被转义，不会破坏文档结构', () => {
    const markdown = buildHealthMarkdown(fixture())
    expect(markdown).toContain('A\\|B 小店')
    expect(markdown).toContain('&lt;b&gt;不是 HTML&lt;/b&gt;')
    expect(markdown).not.toContain('<b>')
  })

  it('解读载荷只带报告事实：不含行级 id、主体代码、URL 或边界文本', () => {
    const payload = JSON.stringify(buildHealthInterpretPayload(fixture()))
    expect(payload).toContain('A|B 小店')
    expect(payload).toContain('登录失效')
    expect(payload).toContain('ev_1')
    expect(payload).not.toContain('store_a')
    expect(payload).not.toContain('license')
    expect(payload).not.toContain('http')
    expect(payload).not.toContain('dataBoundary')
    expect(payload.length).toBeLessThan(14000)
  })

  beforeEach(() => {
    vi.clearAllMocks()
    mocks.chat.mockResolvedValue({ text: '今天先做：把两家待登录店铺登录上。', model: 'fixture-chat', elapsedMs: 12 })
  })

  it('解读提示词明确禁止编造，未采集不得当 0', async () => {
    const result = await interpretStoreHealth(fixture())
    expect(result.text).toContain('今天先做')
    expect(result.model).toBe('fixture-chat')
    const request = mocks.chat.mock.calls[0][1]
    expect(request.system).toContain('不得编造')
    expect(request.system).toContain('不要把「未采集」当成 0')
    expect(JSON.parse(request.user).stores[0].name).toBe('A|B 小店')
  })

  it('模型输出过长会截断，空输出给出显式错误码', async () => {
    mocks.chat.mockResolvedValueOnce({ text: 'x'.repeat(9000), model: 'fixture-chat', elapsedMs: 1 })
    const long = await interpretStoreHealth(fixture())
    expect(long.text.length).toBeLessThanOrEqual(4000)

    mocks.chat.mockResolvedValueOnce({ text: '   ', model: 'fixture-chat', elapsedMs: 1 })
    await expect(interpretStoreHealth(fixture())).rejects.toMatchObject({ code: 'AGENT_HEALTH_EMPTY_INTERPRETATION' })
  })
})

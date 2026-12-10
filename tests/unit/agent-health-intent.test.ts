import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  chat: vi.fn(),
  budget: vi.fn(() => ({ historyChars: 4000, outputTokens: 1600 })),
  runHealth: vi.fn()
}))

vi.mock('../../apps/desktop/src/main/services/agent-runtime', () => ({
  chatCompleteForAgent: mocks.chat,
  getAgentContextBudget: mocks.budget
}))
vi.mock('../../apps/desktop/src/main/services/store-health/service', () => ({
  runStoreHealthCheck: mocks.runHealth,
  getLatestHealthReport: vi.fn(() => null)
}))

import { generateAgentChat } from '../../apps/desktop/src/main/services/agent-chat-service'
import { agentChatInputSchema } from '@shared/schemas/agent'

function fakeReport() {
  return { id: 'health_test', generatedAt: 1, durationMs: 2, scope: 'all', storeCount: 1, activeStoreCount: 1 } as never
}

describe('AI 电商助手：只读体检意图', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.runHealth.mockReturnValue({ report: fakeReport(), text: '全店体检完成：1 家在营店铺。', elapsedMs: 12 })
    mocks.chat.mockResolvedValue({ text: '普通回复', model: 'fixture', elapsedMs: 3 })
  })

  it('一次提问直接跑本地体检，不依赖模型（模型不会被调用）', async () => {
    const result = await generateAgentChat({ message: '先做只读全店体检', history: [] })
    expect(mocks.runHealth).toHaveBeenCalledTimes(1)
    expect(mocks.chat).not.toHaveBeenCalled()
    expect(result.model).toBe('本地只读体检')
    expect(result.report).toEqual(fakeReport())
    expect(result.text).toContain('全店体检完成')
  })

  it('「所有店铺…体检」也能触发，不被「直接操作」拦截挡回', async () => {
    const result = await generateAgentChat({ message: '帮我查询所有店铺并做体检', history: [] })
    expect(mocks.runHealth).toHaveBeenCalledTimes(1)
    expect(result.report).toBeDefined()
  })

  it('问做法时只回答文字，不误触发体检', async () => {
    const result = await generateAgentChat({ message: '店铺体检一般怎么做，有哪些步骤', history: [] })
    expect(mocks.runHealth).not.toHaveBeenCalled()
    expect(mocks.chat).toHaveBeenCalledTimes(1)
    expect(result.text).toBe('普通回复')
  })

  it('普通对话不会触发体检，且仍受输入契约约束', async () => {
    await generateAgentChat({ message: '你好，帮我看看新品怎么定价', history: [] })
    expect(mocks.runHealth).not.toHaveBeenCalled()
    expect(mocks.chat).toHaveBeenCalledTimes(1)
    expect(agentChatInputSchema.safeParse({ message: '', history: [] }).success).toBe(false)
  })
})

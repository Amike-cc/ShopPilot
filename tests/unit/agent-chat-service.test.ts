import { beforeEach, describe, expect, it, vi } from 'vitest'

const runtime = vi.hoisted(() => ({
  getAgentContextBudget: vi.fn(),
  chatCompleteForAgent: vi.fn()
}))

vi.mock('../../apps/desktop/src/main/services/agent-runtime', () => runtime)
// 体检服务会拉起本机 SQLite（Electron ABI）；这个文件只测对话，不加载它。
vi.mock('../../apps/desktop/src/main/services/store-health/service', () => ({ runStoreHealthCheck: vi.fn() }))

import { generateAgentChat } from '../../apps/desktop/src/main/services/agent-chat-service'

describe('plain Agent conversation service', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    runtime.getAgentContextBudget.mockReturnValue({ historyChars: 4000, outputTokens: 800 })
    runtime.chatCompleteForAgent.mockResolvedValue({ text: '你好，我可以和你讨论这个问题。', model: 'fixture-chat', elapsedMs: 17 })
  })

  it('sends only conversation history, the current message and the selected scene to the model', async () => {
    const result = await generateAgentChat({
      message: '你好',
      history: [{ role: 'user', text: '嗨' }, { role: 'assistant', text: '你好。' }]
    })

    expect(runtime.chatCompleteForAgent).toHaveBeenCalledTimes(1)
    const [agentId, request] = runtime.chatCompleteForAgent.mock.calls[0]
    expect(agentId).toBe('root-ceo')
    expect(request.system).toContain('AI 电商助手')
    expect(request.system).toContain('电商运营顾问')
    expect(request.system).toContain('只读全店体检')
    expect(request.system).toContain('没有查看页面')
    expect(request.system).toContain('不输出 JSON、工具调用、操作计划或执行状态')
    expect(request).not.toHaveProperty('tools')
    expect(request).not.toHaveProperty('imageDataUrl')
    expect(Object.keys(JSON.parse(request.user))).toEqual(['conversationHistory', 'currentMessage', 'mode'])
    expect(JSON.parse(request.user).currentMessage).toBe('你好')
    expect(JSON.parse(request.user).mode).toBe('general')
    expect(result).toEqual({ text: '你好，我可以和你讨论这个问题。', model: 'fixture-chat', elapsedMs: 17 })
  })

  it('adds the selected scene guide and the explicitly selected store context', async () => {
    await generateAgentChat({
      message: '帮我给防晒衫写标题',
      mode: 'listing',
      store: { name: '夏日小店', platform: '抖店' }
    })
    const request = runtime.chatCompleteForAgent.mock.calls[0][1]
    expect(request.system).toContain('3 个标题')
    expect(request.system).toContain('用户显式选择的店铺名称/平台')
    const payload = JSON.parse(request.user)
    expect(payload.mode).toBe('listing')
    expect(payload.storeContext).toEqual({ name: '夏日小店', platform: '抖店' })
  })

  it('rejects operation context fields instead of silently forwarding them', async () => {
    await expect(generateAgentChat({ message: '查看商品', stores: [{ id: 'store-1' }] }))
      .rejects.toMatchObject({ name: 'ZodError' })
    await expect(generateAgentChat({ message: '运行任务', actions: [{ type: 'runTask' }] }))
      .rejects.toMatchObject({ name: 'ZodError' })
    await expect(generateAgentChat({ message: '看看', page: { url: 'https://shop.example' } }))
      .rejects.toMatchObject({ name: 'ZodError' })
    await expect(generateAgentChat({ message: '看看', mode: 'unknown-mode' }))
      .rejects.toMatchObject({ name: 'ZodError' })
    await expect(generateAgentChat({ message: '看看', store: { platform: '抖店' } }))
      .rejects.toMatchObject({ name: 'ZodError' })
    await expect(generateAgentChat({ message: '看看', store: { name: '店铺', extra: true } }))
      .rejects.toMatchObject({ name: 'ZodError' })
    expect(runtime.chatCompleteForAgent).not.toHaveBeenCalled()
  })

  it('does not send direct store-operation commands to a model, but still points to manual steps', async () => {
    const result = await generateAgentChat({ message: '帮我查看当前店铺的商品状态' })
    expect(result.text).toContain('只能给文字建议')
    expect(result.text).toContain('手动步骤')
    expect(runtime.chatCompleteForAgent).not.toHaveBeenCalled()
  })

  it('still answers how-to questions and redacts sensitive values from history', async () => {
    runtime.chatCompleteForAgent.mockResolvedValue({ text: '可以按页面里的商品列表筛选。', model: 'fixture-chat', elapsedMs: 4 })
    await generateAgentChat({
      message: '怎么查看当前店铺的商品状态？',
      history: [{ role: 'user', text: '旧 Key 是 sk-proj-1234567890abcdefghijklmnop' }]
    })
    const request = runtime.chatCompleteForAgent.mock.calls[0][1]
    expect(JSON.parse(request.user).conversationHistory[0].text).toContain('[密钥已隐藏]')
  })

  it('returns plain text only and redacts sensitive model output', async () => {
    runtime.chatCompleteForAgent.mockResolvedValue({ text: '请使用 sk-proj-1234567890abcdefghijklmnop', model: 'fixture-chat', elapsedMs: 2 })
    const result = await generateAgentChat({ message: '这是什么密钥？' })
    expect(result.text).toContain('[密钥已隐藏]')
    expect(result).not.toHaveProperty('actions')
    expect(result).not.toHaveProperty('executed')
    expect(result).not.toHaveProperty('jobIds')
  })
})

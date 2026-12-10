import { beforeEach, describe, expect, it, vi } from 'vitest'
import { IPC_CHANNELS } from '@shared/contracts/ipc'

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (...args: any[]) => any>(),
  generateAgentChat: vi.fn(),
  getAgentUiState: vi.fn(),
  setAgentUiState: vi.fn(),
  runHealth: vi.fn(),
  latestHealth: vi.fn(),
  interpretHealth: vi.fn(),
  markdownHealth: vi.fn(),
  writeAudit: vi.fn(),
  auditRequestId: vi.fn((requestId: string) => requestId)
}))

vi.mock('electron', () => ({
  ipcMain: {
    handle: vi.fn((channel: string, handler: (...args: any[]) => any) => mocks.handlers.set(channel, handler))
  }
}))
vi.mock('../../apps/desktop/src/main/services/agent-chat-service', () => ({ generateAgentChat: mocks.generateAgentChat }))
vi.mock('../../apps/desktop/src/main/services/agent-service', () => ({
  getAgentUiState: mocks.getAgentUiState,
  setAgentUiState: mocks.setAgentUiState
}))
// 体检服务会拉起本机 SQLite（Electron ABI），单测只验证 IPC 边界，用替身隔离。
vi.mock('../../apps/desktop/src/main/services/store-health/service', () => ({
  runStoreHealthCheck: mocks.runHealth,
  getLatestHealthReport: mocks.latestHealth
}))
vi.mock('../../apps/desktop/src/main/services/store-health/interpret', () => ({ interpretStoreHealth: mocks.interpretHealth }))
vi.mock('../../apps/desktop/src/main/services/store-health/markdown', () => ({ buildHealthMarkdown: mocks.markdownHealth }))
vi.mock('../../apps/desktop/src/main/services/audit-logger', () => ({ writeAudit: mocks.writeAudit, auditRequestId: mocks.auditRequestId }))
vi.mock('../../apps/desktop/src/main/services/renderer-trust', () => ({ assertTrustedRenderer: vi.fn() }))

import { registerAgentHandlers } from '../../apps/desktop/src/main/ipc/agent-handlers'

describe('Agent Main IPC in plain conversation mode', () => {
  beforeEach(() => {
    mocks.handlers.clear()
    vi.clearAllMocks()
    mocks.generateAgentChat.mockResolvedValue({ text: '普通文字回复', model: 'fixture', elapsedMs: 3 })
    mocks.getAgentUiState.mockReturnValue({ drawerOpen: false })
    mocks.setAgentUiState.mockImplementation(state => state)
    mocks.runHealth.mockReturnValue({
      report: { activeStoreCount: 1, counts: { p0: 0 } },
      text: '全店体检完成',
      elapsedMs: 1
    })
    mocks.latestHealth.mockReturnValue(null)
    registerAgentHandlers()
  })

  it('offers one text chat handler and rejects legacy observation and execution handlers', async () => {
    const event = {} as Electron.IpcMainInvokeEvent
    const chat = await mocks.handlers.get(IPC_CHANNELS.AGENT_CHAT)?.(event, { message: '你好', history: [] })
    expect(chat).toMatchObject({ ok: true, data: { text: '普通文字回复' } })

    for (const channel of [
      IPC_CHANNELS.AGENT_PAGE_OBSERVE,
      IPC_CHANNELS.AGENT_PLAN_GENERATE,
      IPC_CHANNELS.AGENT_JOB_FOLLOW_UP,
      IPC_CHANNELS.AGENT_PLAN_VALIDATE,
      IPC_CHANNELS.AGENT_SOFTWARE_CONTEXT,
      IPC_CHANNELS.AGENT_SOFTWARE_VALIDATE,
      IPC_CHANNELS.AGENT_SOFTWARE_EXECUTE
    ]) {
      const result = await mocks.handlers.get(channel)?.(event, {})
      expect(result).toMatchObject({ ok: false, error: { code: 'AGENT_OPERATION_NOT_ALLOWED' } })
    }
    expect(mocks.generateAgentChat).toHaveBeenCalledTimes(1)
  })

  it('体检是只读、无参数的独立通道，带参数会被拒绝', async () => {
    const event = {} as Electron.IpcMainInvokeEvent
    const ok = await mocks.handlers.get(IPC_CHANNELS.AGENT_HEALTH_RUN)?.(event)
    expect(ok).toMatchObject({ ok: true })
    expect(mocks.runHealth).toHaveBeenCalledTimes(1)

    const rejected = await mocks.handlers.get(IPC_CHANNELS.AGENT_HEALTH_RUN)?.(event, { storeId: 'store_x' })
    expect(rejected).toMatchObject({ ok: false, error: { code: 'AGENT_INVALID_INPUT' } })
    expect(mocks.runHealth).toHaveBeenCalledTimes(1)

    const latest = await mocks.handlers.get(IPC_CHANNELS.AGENT_HEALTH_LATEST)?.(event)
    expect(latest).toMatchObject({ ok: true, data: null })
  })

  it('解读与 Markdown 只接受完整报告结构，非法载荷不会触达服务', async () => {
    const event = {} as Electron.IpcMainInvokeEvent
    const badInterpret = await mocks.handlers.get(IPC_CHANNELS.AGENT_HEALTH_INTERPRET)?.(event, { report: { id: 'x' } })
    expect(badInterpret).toMatchObject({ ok: false, error: { code: 'AGENT_INVALID_INPUT' } })
    expect(mocks.interpretHealth).not.toHaveBeenCalled()

    const badMarkdown = await mocks.handlers.get(IPC_CHANNELS.AGENT_HEALTH_MARKDOWN)?.(event, { report: null })
    expect(badMarkdown).toMatchObject({ ok: false, error: { code: 'AGENT_INVALID_INPUT' } })
    expect(mocks.markdownHealth).not.toHaveBeenCalled()
  })

  it('validates chat payloads and never forwards action or page context', async () => {
    const event = {} as Electron.IpcMainInvokeEvent
    const result = await mocks.handlers.get(IPC_CHANNELS.AGENT_CHAT)?.(event, {
      message: '帮我点击按钮',
      history: [],
      page: { url: 'https://shop.example' },
      actions: [{ type: 'click' }]
    })
    expect(result).toMatchObject({ ok: false, error: { code: 'AGENT_INVALID_INPUT' } })
    expect(mocks.generateAgentChat).not.toHaveBeenCalled()
  })
})


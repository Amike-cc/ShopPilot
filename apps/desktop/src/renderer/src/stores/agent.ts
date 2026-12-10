import { defineStore } from 'pinia'
import type { AgentChatMode, AgentUiState } from '@shared/schemas/agent'
import type { StoreHealthReport } from '@shared/schemas/store-health'
import { formatKuaishouCollectResult } from '@shared/kuaishou-collect'
import { AGENT_CONVERSATION_HISTORY_MAX, AGENT_UI_MESSAGE_TEXT_MAX, DEFAULT_AGENT_UI_STATE } from '@shared/schemas/agent'

let initializePromise: Promise<void> | null = null
let uiWriteInFlight = false
let uiPendingSnapshot: AgentUiState | null = null

export type AgentChatStoreContext = { name: string; platform?: string }
export type AgentChatOptions = { mode?: AgentChatMode; store?: AgentChatStoreContext }

type AgentMessage = { id: string; role: 'user' | 'assistant'; text: string; at: number; meta?: string; report?: StoreHealthReport }

/**
 * 重启后只用摘要恢复历史：体检报告有结构化卡片，把整份文本再存一遍会在对话里刷屏。
 * 摘要保留首行结论，并指向「上次报告」入口。
 */
function persistedSummary(message: AgentMessage): string {
  if (!message.report) return message.text.slice(0, AGENT_UI_MESSAGE_TEXT_MAX)
  const head = message.text.split('\n')[0]?.trim() || '全店体检完成'
  return `${head.slice(0, 120)}（完整报告可用「上次报告」查看）`.slice(0, AGENT_UI_MESSAGE_TEXT_MAX)
}

/** 把主进程错误码翻译成用户能直接照做的下一步；未知错误不硬编建议。 */
function errorSuggestion(code: string): string {
  if (code === 'AI_NOT_CONFIGURED') return '请先在「设置 → AI 配置」填写文本接口地址、模型名与 API Key。'
  if (code === 'AI_BAD_ENDPOINT') return '接口地址格式不对，请在 AI 配置里填写完整的 http(s) 地址。'
  if (code === 'AI_TIMEOUT') return '模型响应超时，可以稍后重试，或换一个更快的模型。'
  if (code === 'AI_RATE_LIMITED' || code === 'AI_PROVIDER_OVERLOADED') return '请求过于频繁或服务商繁忙，请稍后重试。'
  if (code === 'AI_EMPTY_OUTPUT') return '模型这次没有返回正文，可以直接重试一次。'
  if (code === 'AI_REQUEST_FAILED') return '请检查网络、接口地址与 Key；确认后再重试。'
  if (code === 'AGENT_HEALTH_DB_UNAVAILABLE') return '本机数据库暂时不可读，重启软件后再试一次。'
  if (code === 'STORE_NOT_VISIBLE') return '采集页没有挂载或视口为 0；先打开该店铺页面，再重试。'
  if (code === 'LOGIN_REQUIRED') return '快手登录已失效，先在店铺浏览器里完成登录。'
  if (code === 'STORE_NOT_ELIGIBLE') return '只支持在线的快手小店；请确认店铺平台与状态。'
  if (code === 'BROWSER_NOT_READY') return '店铺页面还没准备好，重试一次。'
  if (code === 'PERIOD_NOT_APPLIED') return '周期页签没有生效；稍后重试，仍失败说明页面改版。'
  return '可以重试一次；仍失败请检查 AI 配置与网络。'
}

export const useAgentStore = defineStore('agent', {
  state: () => ({
    status: 'idle' as 'idle' | 'thinking' | 'failed',
    initialized: false,
    uiLoaded: false,
    aiConfigured: null as boolean | null,
    ui: { ...DEFAULT_AGENT_UI_STATE, orbPosition: { ...DEFAULT_AGENT_UI_STATE.orbPosition }, messageSummaries: [] } as AgentUiState,
    messages: [] as AgentMessage[],
    busy: false,
    error: null as { code: string; message: string } | null,
    lastRequest: null as { message: string; options: AgentChatOptions } | null
  }),

  getters: {
    stateLabel(state): string {
      return state.status === 'thinking' ? '思考中' : state.status === 'failed' ? '对话失败' : '在线'
    },
    errorSuggestion(state): string {
      return state.error ? errorSuggestion(state.error.code) : ''
    },
    canRetry(state): boolean {
      return !state.busy && state.status === 'failed' && state.messages.some(message => message.role === 'user')
    }
  },

  actions: {
    /** 设置浮层关闭后重读"是否已配置 Key"：否则刚保存完仍显示「待配置 AI」。 */
    async refreshAiConfigured() {
      try {
        const ai = await window.shopilot.ai.configGet()
        this.aiConfigured = !!(ai.ok && ai.data?.hasKey)
      } catch { /* 读失败保持原状态，不把已配置误报成未配置 */ }
    },

    async initialize() {
      if (!initializePromise) {
        const loading = (async () => {
          if (!this.uiLoaded) {
            const result = await window.shopilot.agent.uiGet()
            if (result.ok && result.data) {
              this.ui = result.data
              this.messages = result.data.messageSummaries.map((item, index) => ({
                id: `restored-${item.at}-${index}`,
                role: item.role,
                text: item.summary,
                at: item.at
              }))
              this.uiLoaded = true
            } else {
              // 读失败时**不**标记 uiLoaded：否则下一次 addMessage/setOrbPosition 会拿默认
              // state 覆盖磁盘上的历史会话（一次瞬时失败 → 记录被清空）。界面照常可用，
              // 只是本轮不持久化；下次进入页面会重新尝试读取。
              this.uiLoaded = false
            }
          }
          if (this.aiConfigured === null) {
            try {
              const ai = await window.shopilot.ai.configGet()
              this.aiConfigured = !!(ai.ok && ai.data?.hasKey)
            } catch {
              this.aiConfigured = false
            }
          }
          this.initialized = true
        })()
        initializePromise = loading
        try {
          await loading
        } catch (error) {
          if (initializePromise === loading) initializePromise = null
          throw error
        }
        // UI 状态没读到（瞬时失败）不算初始化完成：下次进入页面要能重试，
        // 不能因为 Promise 已缓存就永远不再读。
        if (!this.uiLoaded) initializePromise = null
      } else await initializePromise
    },

    persistUi() {
      if (!this.uiLoaded) return
      this.ui.messageSummaries = this.messages.slice(-AGENT_CONVERSATION_HISTORY_MAX).map(message => ({
        role: message.role,
        summary: persistedSummary(message),
        at: message.at
      }))
      uiPendingSnapshot = JSON.parse(JSON.stringify(this.ui)) as AgentUiState
      if (!uiWriteInFlight) void this.flushUiWrites()
    },

    async flushUiWrites() {
      if (uiWriteInFlight) return
      uiWriteInFlight = true
      try {
        while (uiPendingSnapshot) {
          const snapshot = uiPendingSnapshot
          uiPendingSnapshot = null
          try { await window.shopilot.agent.uiSet(snapshot) } catch { /* UI remains usable if persistence is temporarily unavailable. */ }
        }
      } finally { uiWriteInFlight = false }
    },

    addMessage(role: AgentMessage['role'], text: string, meta?: string, report?: StoreHealthReport) {
      this.messages.push({
        id: `${Date.now()}-${Math.random().toString(16).slice(2)}`,
        role,
        text: String(text).slice(0, AGENT_UI_MESSAGE_TEXT_MAX),
        at: Date.now(),
        meta,
        ...(report ? { report } : {})
      })
      this.messages = this.messages.slice(-AGENT_CONVERSATION_HISTORY_MAX)
      this.persistUi()
    },

    setOrbPosition(position: { x: number; y: number }) {
      this.ui.orbPosition = { x: Math.min(Math.max(position.x, 0), 1), y: Math.min(Math.max(position.y, 0), 1) }
      this.persistUi()
    },

    setDrawerOpen(open: boolean) {
      this.ui.drawerOpen = open
      this.persistUi()
    },

    clearConversation() {
      if (this.busy) return
      this.messages = []
      this.error = null
      this.status = 'idle'
      this.lastRequest = null
      this.persistUi()
    },

    async sendMessage(message: string, options: AgentChatOptions = {}) {
      const trimmed = message.trim()
      if (!trimmed || this.busy) return
      this.error = null
      this.status = 'thinking'
      this.busy = true
      this.addMessage('user', trimmed)
      const history = this.messages.slice(0, -1).map(item => ({ role: item.role, text: item.text }))
      this.lastRequest = { message: trimmed, options }
      // Pinia 会把 lastRequest 变成响应式 Proxy；contextBridge 不能克隆 Proxy，重试时必须用纯对象。
      const requestOptions = JSON.parse(JSON.stringify(options)) as AgentChatOptions

      try {
        const result = await window.shopilot.agent.chat(trimmed, history, requestOptions)
        if (!result.ok) throw result.error
        this.addMessage('assistant', result.data.text, `${result.data.model} · ${result.data.elapsedMs} ms`, result.data.report)
        // 体检是本地能力，没配模型也能跑：不能因为一次体检就把「待配置 AI」翻成已配置。
        if (!result.data.report) this.aiConfigured = true
        this.status = 'idle'
      } catch (error: any) {
        this.error = {
          code: String(error?.code || 'AGENT_CHAT_FAILED'),
          message: String(error?.message || '对话请求失败')
        }
        if (this.error.code === 'AI_NOT_CONFIGURED') this.aiConfigured = false
        this.status = 'failed'
      } finally {
        this.busy = false
      }
    },

    /**
     * 只读全店体检：不走模型，直接叫主进程读本机数据库并回传结构化报告。
     * 体检失败与对话失败共用一套错误展示与重试。
     */
    async runHealthCheck() {
      if (this.busy) return
      this.error = null
      this.status = 'thinking'
      this.busy = true
      this.addMessage('user', '做一次全店体检（只读）')
      try {
        const result = await window.shopilot.agent.healthRun()
        if (!result.ok) throw result.error
        this.addMessage('assistant', result.data.text, `本地只读体检 · ${result.data.elapsedMs} ms`, result.data.report)
        this.status = 'idle'
      } catch (error: any) {
        this.error = {
          code: String(error?.code || 'AGENT_HEALTH_FAILED'),
          message: String(error?.message || '体检失败')
        }
        this.status = 'failed'
      } finally {
        this.busy = false
      }
    },

    /**
     * P2.2 手动派发：快手小店只读经营数据 → 本机快照。
     * 不走模型；采集结果与**真实写入行数**一起作为一条消息返回。
     */
    async collectKuaishou(store: { id: string; name: string }) {
      if (this.busy) return
      this.error = null
      this.status = 'thinking'
      this.busy = true
      this.addMessage('user', `采集「${store.name}」快手经营数据（只读，写入本机快照）`)
      try {
        // 采集器自己负责显示店铺/建可见临时标签，并在结束时关闭；这里不预切视图。
        const result = await window.shopilot.collector.kuaishouCollect(store.id)
        if (!result.ok) throw result.error
        const collected = result.data
        this.addMessage(
          'assistant',
          formatKuaishouCollectResult(collected),
          `只读采集 · 写入 ${collected.write.written} 条快照 · ${collected.collect.durationMs} ms`
        )
        this.status = 'idle'
      } catch (error: any) {
        this.error = {
          code: String(error?.code || 'COLLECT_FAILED'),
          message: String(error?.message || '采集失败')
        }
        this.status = 'failed'
      } finally {
        this.busy = false
      }
    },

    /** 查看本机留档的上次体检报告（不重新执行）。 */
    async showLatestHealthReport() {
      if (this.busy) return
      this.error = null
      this.status = 'thinking'
      this.busy = true
      try {
        const result = await window.shopilot.agent.healthLatest()
        if (!result.ok) throw result.error
        if (!result.data) {
          this.addMessage('assistant', '本机还没有保存过体检报告，先点「全店体检」跑一次。')
        } else {
          this.addMessage('assistant', '这是本机留档的上次体检报告，没有重新执行。', '本地留档 · 只读', result.data)
        }
        this.status = 'idle'
      } catch (error: any) {
        this.error = {
          code: String(error?.code || 'AGENT_HEALTH_FAILED'),
          message: String(error?.message || '读取上次体检失败')
        }
        this.status = 'failed'
      } finally {
        this.busy = false
      }
    },

    /** 重试上一条失败请求：不重复插入用户消息，沿用当时的场景/店铺背景。 */
    async retryLast() {
      if (this.busy) return
      let lastUserIndex = -1
      for (let index = this.messages.length - 1; index >= 0; index -= 1) {
        if (this.messages[index].role === 'user') { lastUserIndex = index; break }
      }
      if (lastUserIndex < 0) return
      const lastUser = this.messages[lastUserIndex]
      const options = this.lastRequest?.message === lastUser.text ? this.lastRequest.options : {}
      // 从 Pinia 取回的是响应式 Proxy：先降级成纯 JSON 再交给 contextBridge。
      const requestOptions = JSON.parse(JSON.stringify(options)) as AgentChatOptions
      this.error = null
      this.status = 'thinking'
      this.busy = true
      const history = this.messages.slice(0, lastUserIndex).map(item => ({ role: item.role, text: item.text }))
      try {
        const result = await window.shopilot.agent.chat(lastUser.text, history, requestOptions)
        if (!result.ok) throw result.error
        this.addMessage('assistant', result.data.text, `${result.data.model} · ${result.data.elapsedMs} ms`, result.data.report)
        if (!result.data.report) this.aiConfigured = true
        this.status = 'idle'
      } catch (error: any) {
        this.error = {
          code: String(error?.code || 'AGENT_CHAT_FAILED'),
          message: String(error?.message || '对话请求失败')
        }
        if (this.error.code === 'AI_NOT_CONFIGURED') this.aiConfigured = false
        this.status = 'failed'
      } finally {
        this.busy = false
      }
    }
  }
})

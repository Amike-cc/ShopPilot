import type { StoreHealthReport } from '@shared/schemas/store-health'
import type { AgentUiStatus } from './job-status'

export type ConversationTone = 'neutral' | 'info' | 'pending' | 'success' | 'danger'

export type ConversationMessage = {
  id?: string
  at?: number
  role: 'user' | 'assistant'
  text: string
  thought?: boolean
  meta?: string
  /** 只有只读全店体检的回复会带结构化报告。 */
  report?: StoreHealthReport
}

const STATUS_LABELS: Record<string, string> = {
  idle: '就绪',
  thinking: '思考中',
  observing: '观察页面',
  plan_ready: '计划待确认',
  validating: '校验计划',
  creating_task: '准备执行',
  executing_software: '操作软件中',
  running: '执行中',
  paused: '已暂停',
  waiting_confirmation: '等待确认',
  succeeded: '已完成',
  failed: '需要处理',
  cancelled: '已取消',
  recovery_required: '需要恢复',
  blocked_budget: '预算受阻',
  blocked_permission: '权限受阻',
  not_verified: '未验证'
}

export function conversationStatusLabel(status: string | AgentUiStatus): string {
  return STATUS_LABELS[status] || status
}

export function conversationStatusTone(status: string | AgentUiStatus): ConversationTone {
  if (['succeeded'].includes(status)) return 'success'
  if (['failed', 'cancelled', 'recovery_required', 'blocked_budget', 'blocked_permission'].includes(status)) return 'danger'
  if (['thinking', 'observing', 'creating_task', 'executing_software', 'running'].includes(status)) return 'info'
  if (['waiting_confirmation', 'plan_ready', 'paused', 'not_verified'].includes(status)) return 'pending'
  return 'neutral'
}

export function messageRoleLabel(message: ConversationMessage): string {
  if (message.role === 'user') return '你'
  if (message.thought) return '分析过程'
  return 'root-ceo'
}

/**
 * 历史/异常回合里，模型偶尔会把 {thought,reply} 原样落库（截断或解析失败）。
 * 气泡里不能直接展示这段 JSON——尽量抽出 reply，抽不到才退回原文。
 */
function jsonStringField(raw: string, key: string): string {
  const match = raw.match(new RegExp(`"${key}"\\s*:\\s*"((?:\\\\.|[^"\\\\])*)"?`))
  if (!match?.[1]) return ''
  const value = match[1]
  try { return JSON.parse(`"${value}"`) as string } catch {
    return value.replace(/\\n/g, '\n').replace(/\\"/g, '"').replace(/\\\\/g, '\\')
  }
}

export function displayMessageText(message: ConversationMessage): string {
  const text = String(message.text || '')
  if (message.role !== 'assistant') return text
  const trimmed = text.trim()
  if (!trimmed.startsWith('{') || !trimmed.includes('"reply"')) return text
  return jsonStringField(trimmed, 'reply') || text
}

export function messageTone(message: ConversationMessage): ConversationTone {
  if (message.role === 'user') return 'info'
  if (message.thought) return 'neutral'
  if (message.report) {
    const { p0, p1, gaps } = message.report.counts
    if (p0 > 0) return 'danger'
    if (p1 > 0 || gaps > 0) return 'pending'
    return 'success'
  }
  const text = message.text.toLowerCase()
  if (/失败|未完成|错误|阻塞|恢复|未验证|not_verified/.test(text)) return 'danger'
  if (/确认|等待|待审核|需要你/.test(text)) return 'pending'
  if (/完成|成功|已读取|已观察/.test(text)) return 'success'
  return 'neutral'
}

/**
 * 把助手的纯文本回复渲染成**受限的**富文本：只支持标题、无序/有序列表、粗体、行内代码。
 *
 * 安全边界：先整体 HTML 转义，再插入我们自己生成的标签，模型输出里的任何标签/属性
 * 都只会以文字形式出现。不要在这里引入第三方 markdown 库或 linkify——链接/图片/HTML
 * 都是不需要且会扩大攻击面的能力。
 */
export function formatAssistantHtml(raw: string): string {
  const escaped = String(raw || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
  const inline = (value: string) => value
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/`([^`]+)`/g, '<code>$1</code>')
  const lines = escaped.split(/\r?\n/)
  const out: string[] = []
  let paragraph: string[] = []
  let listTag: 'ul' | 'ol' | null = null
  const closeList = () => {
    if (listTag) out.push(`</${listTag}>`)
    listTag = null
  }
  const flushParagraph = () => {
    if (paragraph.length) out.push(`<p>${inline(paragraph.join('<br>'))}</p>`)
    paragraph = []
  }
  const openList = (tag: 'ul' | 'ol') => {
    if (listTag === tag) return
    closeList()
    out.push(`<${tag}>`)
    listTag = tag
  }
  for (const line of lines) {
    const trimmed = line.trim()
    const heading = /^#{1,4}\s+(.+)$/.exec(trimmed)
    if (heading) {
      flushParagraph(); closeList()
      out.push(`<div class="md-heading">${inline(heading[1])}</div>`)
      continue
    }
    const bullet = /^[-*]\s+(.+)$/.exec(trimmed)
    if (bullet) {
      flushParagraph(); openList('ul')
      out.push(`<li>${inline(bullet[1])}</li>`)
      continue
    }
    const ordered = /^\d+[.、)]\s+(.+)$/.exec(trimmed)
    if (ordered) {
      flushParagraph(); openList('ol')
      out.push(`<li>${inline(ordered[1])}</li>`)
      continue
    }
    if (!trimmed) {
      flushParagraph(); closeList()
      out.push('<div class="md-gap"></div>')
      continue
    }
    closeList()
    paragraph.push(trimmed)
  }
  flushParagraph()
  closeList()
  return out.join('')
}

export function groupThoughtMessages(messages: ConversationMessage[]): Array<ConversationMessage | { thoughtGroup: ConversationMessage[] }> {
  const output: Array<ConversationMessage | { thoughtGroup: ConversationMessage[] }> = []
  let group: ConversationMessage[] = []
  const flush = () => {
    if (group.length) output.push({ thoughtGroup: group })
    group = []
  }
  for (const message of messages) {
    if (message.thought) group.push(message)
    else { flush(); output.push(message) }
  }
  flush()
  return output
}

export function recoveryHint(status: string, errorMessage?: string | null): string {
  if (status === 'recovery_required') return '先回读平台状态，再选择安全恢复或取消；不要盲目重试。'
  if (status === 'blocked_permission') return '检查店铺、平台能力和人工确认权限后，再重新派发。'
  if (status === 'blocked_budget') return '检查 Agent 日预算或模型配置，再决定是否重新运行。'
  return errorMessage || '查看 Job 事件和证据后决定下一步。'
}

/**
 * 大模型客户端（OpenAI 兼容 /chat/completions）- §4.4
 *
 * 位置：只在主进程。渲染层 CSP 是 `connect-src 'self'`，本来就发不出外部请求；
 * API Key 经 safeStorage 加密存储，只在主进程内存中使用，绝不回传渲染层、绝不写日志。
 *
 * 如实声明的边界：
 * - **直连出网，不走店铺代理**（Chromium 的 session 代理管不到主进程 fetch）；
 * - 固定超时（默认 30s，可配 3–120s），失败按固定错误码返回，**不自动重试、不降级、不假装成功**；
 * - 接口地址须为 https://（仅本机 127.0.0.1/localhost 允许 http://，便于接本地模型）；
 * - 「获取可用模型」是只读 GET /models，地址由 /chat/completions 推导，推不出来就如实报错（不猜地址）。
 */

import { net } from 'electron'
import { getDatabase } from '../db/database'
import { getAiKey, hasAiKey } from './credential-store'
import { logMain } from './logger'
import { ModelGovernanceError, assertMeteredBudget, recordModelUsage, resolveMeteringTarget } from './model-governance'
import { buildChatRequestBody, buildChatRequestHeaders, buildVisionUserContent, clampMaxOutputTokens, DEFAULT_TEMPERATURE } from './model-request'

/**
 * 出网 fetch（2026-11-17）。
 *
 * 为什么不用全局 `fetch`：Node/undici 的**连接超时固定 10 秒**（`connect.timeout` 默认值），
 * 跨境慢接口会在 TLS 握手阶段被它掐断，报 `fetch failed`——我们的 20 秒 / 600 秒超时根本还没到。
 * 实测 `api.image2pro.top` 建连约 9 秒：curl 能拿到响应，Node fetch 直接 `UND_ERR_CONNECT_TIMEOUT`。
 * Electron 的 `net.fetch` 走 Chromium 网络栈，没有这个 10 秒硬限，同时遵守系统代理设置。
 */
const doFetch: typeof fetch = ((input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) =>
  net.fetch(input as any, init as any)) as typeof fetch

export {
  DEFAULT_AI_ENDPOINT, DEFAULT_AI_MODEL, DEFAULT_AI_TIMEOUT_MS,
  AI_TIMEOUT_MIN_MS, AI_TIMEOUT_MAX_MS, normalizeAiEndpoint, modelsUrlFromChat
} from '@shared/constants/ai'
import {
  DEFAULT_AI_ENDPOINT, DEFAULT_AI_MODEL, DEFAULT_AI_TIMEOUT_MS,
  AI_TIMEOUT_MIN_MS, AI_TIMEOUT_MAX_MS, normalizeAiEndpoint, modelsUrlFromChat
} from '@shared/constants/ai'

export interface AiConfig {
  /** 用户填写的原始地址（可能是"基础地址"，如 https://api.xxx.com/v1） */
  endpoint: string
  /** 规范化后**实际请求**的补全地址（界面据此展示"实际请求地址"） */
  resolvedEndpoint: string
  model: string
  timeoutMs: number
  /** 仅告知"是否已配置"，绝不回传 Key 本身 */
  hasKey: boolean
}

export class AiError extends Error {
  constructor(public code: string, message: string) {
    super(`${code}: ${message}`)
  }
}

function readSetting(key: string): unknown {
  try {
    const row = getDatabase().prepare('SELECT value_json FROM app_settings WHERE key = ?').get(key) as any
    return row ? JSON.parse(row.value_json) : null
  } catch {
    return null
  }
}

export function getAiConfig(): AiConfig {
  const endpoint = String(readSetting('ai.endpoint') ?? '').trim() || DEFAULT_AI_ENDPOINT
  const model = String(readSetting('ai.model') ?? '').trim() || DEFAULT_AI_MODEL
  const rawTimeout = Number(readSetting('ai.timeoutMs') ?? DEFAULT_AI_TIMEOUT_MS)
  const timeoutMs = Number.isFinite(rawTimeout)
    ? Math.min(Math.max(Math.round(rawTimeout), AI_TIMEOUT_MIN_MS), AI_TIMEOUT_MAX_MS)
    : DEFAULT_AI_TIMEOUT_MS
  // 中转站/自建网关常只给"基础地址"：统一规范化后再用（拼接规则见 shared/constants/ai.ts）
  return {
    endpoint,
    resolvedEndpoint: normalizeAiEndpoint(endpoint),
    model,
    timeoutMs,
    hasKey: hasAiKey()
  }
}

function assertEndpointUsable(endpoint: string): void {
  if (/^https:\/\//i.test(endpoint)) return
  // 仅本机地址允许 http（接本地模型），其余必须 https —— 避免把 Key 明文发到公网
  const isLoopback = /^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?(\/|$)/i.test(endpoint)
  if (isLoopback) return
  throw new AiError('AI_BAD_ENDPOINT', '接口地址须为 https://（仅 127.0.0.1 / localhost 允许 http://）')
}

/**
 * legacy 文本补全（chatComplete）的输出 token 上限。
 *
 * 为什么不是 1200（原值）：推理型模型会把预算先花在 `reasoning_content`（思考）上，
 * 1200 用尽时 `finish_reason=length`、`content` 为空——真机实测（2026-10-03）长文本
 * 生成任务就因此恒定失败在「输出为空」这一步。
 * 放宽到 8192 只影响"调用方主动申请更大预算"的场景，默认值仍是 400。
 */
const LEGACY_CHAT_MAX_OUTPUT_TOKENS = 8192

export interface AiChatResult {
  text: string
  model: string
  elapsedMs: number
  inputTokens: number
  outputTokens: number
}

/**
 * 单轮补全。system/user 都由本文件或调用方构造，不接受渲染层传入的任意角色/消息数组。
 *
 * 计量（审计 P1）：这条 legacy 链路原先既不计入 `agent_usage`、也不受日预算约束，
 * 现在与 Agent 链路共用 services/model-governance 的口径：请求前按"本次最大输出"预留校验日预算，
 * 响应后（成功/失败都）写一条用量记录，单价取自主 Agent 绑定的那个 Profile。
 * 未绑定 Profile 时如实跳过计量并记一条 warn —— 不假装已经计过。
 */
export async function chatComplete(opts: { system: string; user: string; maxTokens?: number; timeoutMs?: number; safeErrors?: boolean; images?: Array<{ mimeType: string; b64Json: string }> }): Promise<AiChatResult> {
  const cfg = getAiConfig()
  const key = getAiKey()
  if (!key || !key.trim()) throw new AiError('AI_NOT_CONFIGURED', '未配置大模型 API Key（设置 → AI 配置）')
  assertEndpointUsable(cfg.resolvedEndpoint)

  /**
   * 输出预算上限。原先写死 1200，对**推理型模型**不够用：
   * 实测该网关（api.deepseek.com）上的 `deepseek-flash` / `deepseek-v4-pro` 都是推理型，
   * 会先把思考写进 `reasoning_content`、正文才轮到 `content`；预算用尽时返回
   * `finish_reason=length` + 空 `content`（实测 800 → 思考 1249 字；1200 → 思考 1860 字，均无正文），
   * 于是长文本生成恒定失败（用户 2026-10-03 09:57 的任务就折在这一步）。
   * 这里只放宽**上限**：默认仍是 400，调用方按需申请。
   */
  const maxTokens = clampMaxOutputTokens(opts.maxTokens ?? 400, 64, LEGACY_CHAT_MAX_OUTPUT_TOKENS)
  const target = resolveMeteringTarget()
  if (target) {
    // 预算不足时如实拒绝：宁可让用户看到"今日预算已用完"，也不静默消耗
    assertMeteredBudget(target, maxTokens)
  } else {
    logMain('warn', '[ai] 未解析到计量目标（主 Agent 未绑定模型 Profile），本次调用不计入用量与日预算')
  }

  const timeoutMs = opts.timeoutMs ?? cfg.timeoutMs
  const ac = new AbortController()
  const timer = setTimeout(() => ac.abort(), timeoutMs)
  const t0 = Date.now()
  try {
    const res = await doFetch(cfg.resolvedEndpoint, {
      method: 'POST',
      headers: buildChatRequestHeaders(key, cfg.resolvedEndpoint),
      body: JSON.stringify(buildChatRequestBody({
        model: cfg.model,
        system: opts.system,
        user: opts.user,
        temperature: DEFAULT_TEMPERATURE,
        maxTokens,
        // 有图时走多模态（content 数组）；没图时保持原来的纯字符串，行为不变
        userContent: opts.images?.length ? buildVisionUserContent(opts.user, opts.images) : undefined,
        stream: false
      })),
      signal: ac.signal
    })
    const bodyText = await res.text()
    if (!res.ok) throw new AiError('AI_REQUEST_FAILED', opts.safeErrors ? `HTTP ${res.status}` : `HTTP ${res.status} ${bodyText.slice(0, 180)}`)
    let data: any = null
    try {
      data = JSON.parse(bodyText)
    } catch {
      throw new AiError('AI_REQUEST_FAILED', '响应不是合法 JSON')
    }
    const text = String(data?.choices?.[0]?.message?.content ?? '').trim()
    if (!text) {
      /**
       * 空内容时把"为什么空"带出来（2026-10-03 真机实测驱动）。
       *
       * 原先只报「模型返回了空内容」，看不出是超长截断、内容审核还是**推理型模型把正文写进了
       * `reasoning_content`**（后者实测遇到：同一个 Key，短提示词的「测试连接」能过，而中等长度
       * 的提示词 content 恒为空）。这里只记录 finish_reason 与各字段**长度**，
       * 不落正文（可能含商品/店铺信息）。
       */
      const choice = data?.choices?.[0] || {}
      const message = choice?.message || {}
      const reasoningLen = String(message.reasoning_content ?? '').length
      const refusal = String(message.refusal ?? '').length
      const detail = [
        `finish_reason=${String(choice?.finish_reason ?? '未知')}`,
        `message 字段=[${Object.keys(message).join(',') || '无'}]`,
        reasoningLen ? `reasoning_content ${reasoningLen} 字` : '',
        refusal ? `refusal ${refusal} 字` : ''
      ].filter(Boolean).join('，')
      logMain('warn', `[ai] 空内容 model=${String(data?.model || cfg.model)} ${detail}`)
      throw new AiError('AI_EMPTY_OUTPUT', `模型返回了空内容（${detail}）`)
    }
    if (target) recordModelUsage({ agentId: target.agentId, profileId: target.profileId, parsed: data, status: 'succeeded' })
    return {
      text,
      model: String(data?.model || cfg.model),
      elapsedMs: Date.now() - t0,
      inputTokens: usageTokensFrom(data, 'prompt_tokens'),
      outputTokens: usageTokensFrom(data, 'completion_tokens')
    }
  } catch (e: any) {
    if (target && !(e instanceof AiError && e.code === 'AI_NOT_CONFIGURED')) {
      // 失败也留痕（§7.3）：网络/超时/HTTP 错误都要能解释"这次调用没白试"
      recordModelUsage({ agentId: target.agentId, profileId: target.profileId, status: 'failed', errorCode: e?.code || 'AI_REQUEST_FAILED' })
    }
    if (e instanceof AiError) throw e
    if (e instanceof ModelGovernanceError) throw new AiError(e.code, e.message)
    if (e?.name === 'AbortError') throw new AiError('AI_TIMEOUT', `请求超过 ${timeoutMs}ms 未返回`)
    throw new AiError('AI_REQUEST_FAILED', [String(e?.message || e).slice(0, 180), describeNetworkCause(e)].filter(Boolean).join(' · '))
  } finally {
    clearTimeout(timer)
  }
}

/** 服务商 usage 的两种命名都认（与 Main 其它链路同一口径）。 */
function usageTokensFrom(payload: unknown, key: 'prompt_tokens' | 'completion_tokens'): number {
  const usage = (payload as { usage?: Record<string, unknown> } | null | undefined)?.usage
  const value = Number(usage?.[key] ?? usage?.[key === 'prompt_tokens' ? 'input_tokens' : 'output_tokens'])
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : 0
}

/** 设置里的「测试连接」：一次最小请求，如实回报成功/失败与耗时 */
export async function testAiConnection(): Promise<{ ok: true; model: string; elapsedMs: number } | { ok: false; code: string; message: string }> {
  try {
    const r = await chatComplete({
      system: '你是连通性测试助手。',
      user: '只回复两个字：可用',
      maxTokens: 16,
      timeoutMs: Math.min(getAiConfig().timeoutMs, 20000)
    })
    logMain('info', `[ai] 测试连接成功 model=${r.model} ${r.elapsedMs}ms`)
    return { ok: true, model: r.model, elapsedMs: r.elapsedMs }
  } catch (e: any) {
    const code = e instanceof AiError ? e.code : 'AI_REQUEST_FAILED'
    const message = String(e?.message || e).replace(/^[A-Z_]+:\s*/, '')
    logMain('warn', `[ai] 测试连接失败 ${code}: ${message}`)
    return { ok: false, code, message }
  }
}

/**
 * 从 chat/completions 地址推出 OpenAI 兼容的模型列表地址（`…/models`）。
 * 只在能明确推导时返回——推不出来就如实报错，不猜、不拼一个可能打不通的地址。
 */
export function modelsUrlFor(endpoint: string): string {
  const url = modelsUrlFromChat(endpoint)
  if (!url) throw new AiError('AI_BAD_ENDPOINT', '接口地址无法推导出 /models 地址（请填基础地址或完整的 /chat/completions 地址）')
  return url
}

/**
 * 拉取可用模型列表（OpenAI 兼容 GET /models）。
 * 只读接口：失败按固定错误码如实返回，不返回任何编造的模型名。
 * Key 不出主进程，也不进日志。
 */
export async function listModels(): Promise<{ models: string[]; elapsedMs: number }> {
  const cfg = getAiConfig()
  const key = getAiKey()
  if (!key || !key.trim()) throw new AiError('AI_NOT_CONFIGURED', '未配置大模型 API Key（设置 → AI 配置）')
  assertEndpointUsable(cfg.resolvedEndpoint)
  const url = modelsUrlFor(cfg.endpoint)

  const ac = new AbortController()
  const timeoutMs = Math.min(cfg.timeoutMs, 20000)
  const timer = setTimeout(() => ac.abort(), timeoutMs)
  const t0 = Date.now()
  try {
    const res = await doFetch(url, { method: 'GET', headers: { Authorization: `Bearer ${key}` }, signal: ac.signal })
    const bodyText = await res.text()
    if (!res.ok) throw new AiError('AI_REQUEST_FAILED', `HTTP ${res.status} ${bodyText.slice(0, 180)}`)
    let data: any = null
    try {
      data = JSON.parse(bodyText)
    } catch {
      throw new AiError('AI_REQUEST_FAILED', '响应不是合法 JSON')
    }
    // OpenAI 兼容：{ data: [{ id }] }；部分网关直接给数组
    const arr = Array.isArray(data) ? data : Array.isArray(data?.data) ? data.data : null
    if (!arr) throw new AiError('AI_REQUEST_FAILED', '响应里没有模型列表（期望 { data: [{ id }] }）')
    const models = [...new Set(arr.map((x: any) => String(x?.id ?? x?.name ?? x ?? '').trim()).filter(Boolean))].sort() as string[]
    if (!models.length) throw new AiError('AI_EMPTY_OUTPUT', '接口没有返回任何可用模型')
    logMain('info', `[ai] 获取可用模型成功 count=${models.length} ${Date.now() - t0}ms`)
    return { models, elapsedMs: Date.now() - t0 }
  } catch (e: any) {
    if (e instanceof AiError) throw e
    if (e?.name === 'AbortError') throw new AiError('AI_TIMEOUT', `请求超过 ${timeoutMs}ms 未返回`)
    throw new AiError('AI_REQUEST_FAILED', [String(e?.message || e).slice(0, 180), describeNetworkCause(e)].filter(Boolean).join(' · '))
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Node's fetch intentionally collapses many socket/TLS failures into the
 * unhelpful message "fetch failed". Keep the user-facing error stable, but
 * retain the non-sensitive cause and request phase in the local log so a real
 * generation failure can be diagnosed without ever recording the API key or
 * prompt contents.
 */
function describeNetworkCause(error: any): string {
  const cause = error?.cause
  const code = String(cause?.code || error?.code || '').trim()
  const message = String(cause?.message || '').replace(/\s+/g, ' ').trim().slice(0, 180)
  return [code ? `causeCode=${code}` : '', message ? `causeMessage=${message}` : ''].filter(Boolean).join(' ')
}

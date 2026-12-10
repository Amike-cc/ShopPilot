/**
 * 大模型（AI）配置 IPC - §4.4
 *
 * 安全约定：
 * - **AI Key 只在主进程**：`ai:config:get` 只返回 `hasKey: boolean`，任何通道都不回传 Key 明文；
 * - 非敏感项（endpoint/model/timeoutMs）走 app_settings 明文存储，与其它设置一致；
 * - 失败一律如实返回错误码（`AI_NOT_CONFIGURED` / `AI_BAD_ENDPOINT` / `AI_TIMEOUT` / `AI_REQUEST_FAILED` …），
 *   不做静默重试或假装成功。
 */

import { ipcMain, type IpcMainInvokeEvent } from 'electron'
import { randomUUID } from 'crypto'
import { IPC_CHANNELS, type IPCResult } from '@shared/contracts/ipc'
import { getDatabase } from '../db/database'
import * as AiClient from '../services/ai-client'
import { deleteAiKey, hasAiKey, saveAiKey } from '../services/credential-store'
import { writeAudit, auditRequestId } from '../services/audit-logger'
import { logMain } from '../services/logger'
import { describeAiFailure } from '../services/ai-failure-text'
import { syncMainAgentProfileFromAiConfig } from '../services/agent-runtime'
import { assertTrustedRenderer } from '../services/renderer-trust'
import { ipcOk, ipcFail } from './envelope'

const success = <T>(data: T): IPCResult<T> => ipcOk(data, randomUUID())
const failure = (code: string, message: string): IPCResult => ipcFail(code, message, randomUUID())

/**
 * 可信调用方校验（审计 P1）：这一族通道原来没有任何校验，而它们能改 AI 配置、写/清 API Key。
 * 校验失败时不再落到各 handler 自己的错误码上，而是如实回 APP/AI 家族的错误码。
 */
function assertTrusted(event: IpcMainInvokeEvent): void {
  assertTrustedRenderer(event, { forbiddenCode: 'AI_FORBIDDEN', feature: 'AI 配置' })
}

/** 把可信校验抛出的错误映射成 IPC 失败结果；不是这类错误则返回 null（交给原 handler 的错误处理）。 */
function deniedResult(error: unknown): IPCResult | null {
  const code = String((error as any)?.code || '')
  if (code === 'AI_FORBIDDEN' || code === 'APP_LOCKED') return failure(code, String((error as any)?.message || '调用被拒绝'))
  return null
}

function putSetting(key: string, value: unknown): void {
  getDatabase().prepare(`
    INSERT INTO app_settings (key, value_json, updated_at) VALUES (?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at
  `).run(key, JSON.stringify(value), Date.now())
}

export function registerAiHandlers(): void {
  ipcMain.handle(IPC_CHANNELS.AI_CONFIG_GET, (event: IpcMainInvokeEvent): IPCResult => {
    try {
      assertTrusted(event)
      return success(AiClient.getAiConfig())
    } catch (e: any) {
      return deniedResult(e) ?? failure('AI_CONFIG_FAILED', String(e?.message || e))
    }
  })

  ipcMain.handle(IPC_CHANNELS.AI_CONFIG_SET, (event: IpcMainInvokeEvent, input: { endpoint?: string; model?: string; timeoutMs?: number }): IPCResult => {
    // 改模型地址/模型名会直接改变"哪个模型在替用户干活"，属于必须留痕的配置变更
    // （审计 P2：这条通道此前既无审计也无日志），requestId 里带上变更字段名。
    const requestId = randomUUID()
    const changed: string[] = []
    try {
      assertTrusted(event)
      if (input?.endpoint !== undefined) { putSetting('ai.endpoint', String(input.endpoint).trim().slice(0, 500)); changed.push('endpoint') }
      if (input?.model !== undefined) { putSetting('ai.model', String(input.model).trim().slice(0, 120)); changed.push('model') }
      if (input?.timeoutMs !== undefined) {
        const t = Number(input.timeoutMs)
        if (!Number.isFinite(t)) {
          writeAudit('ai.config', 'failure', { requestId: auditRequestId(requestId, 'AI_BAD_INPUT') })
          return failure('AI_BAD_INPUT', '超时必须是数字（毫秒）')
        }
        putSetting('ai.timeoutMs', Math.min(Math.max(Math.round(t), 3000), 120000))
        changed.push('timeoutMs')
      }
      // The visible root-ceo Agent uses the dedicated Profile backed by this
      // legacy AI configuration.  Child Agents without an explicit binding
      // resolve to that Profile in Main at Job/chat snapshot time.
      syncMainAgentProfileFromAiConfig()
      if (changed.length) {
        writeAudit('ai.config', 'success', { requestId: auditRequestId(requestId, changed.join(',')) })
        logMain('info', `[ai] 模型配置已更新：${changed.join(',')}（不含 API Key）`)
      }
      return success(AiClient.getAiConfig())
    } catch (e: any) {
      const denied = deniedResult(e)
      if (denied) return denied
      writeAudit('ai.config', 'failure', { requestId: auditRequestId(requestId, String(e?.code || 'AI_CONFIG_FAILED')) })
      return failure('AI_CONFIG_FAILED', String(e?.message || e))
    }
  })

  ipcMain.handle(IPC_CHANNELS.AI_KEY_SET, (event: IpcMainInvokeEvent, input: { key: string }): IPCResult => {
    const requestId = randomUUID()
    try {
      assertTrusted(event)
      const key = String(input?.key || '').trim()
      if (key.length < 8) {
        writeAudit('ai.keySet', 'failure', { requestId: auditRequestId(requestId, 'AI_BAD_INPUT') })
        return failure('AI_BAD_INPUT', 'API Key 过长或过短，请检查')
      }
      saveAiKey(key)
      writeAudit('ai.keySet', 'success', { requestId })
      logMain('info', '[ai] API Key 已更新（safeStorage 加密存储，不回显）')
      return success({ hasKey: hasAiKey() })
    } catch (e: any) {
      writeAudit('ai.keySet', 'failure', { requestId: auditRequestId(requestId, String(e?.code || 'AI_KEY_SAVE_FAILED')) })
      return deniedResult(e) ?? failure('AI_KEY_SAVE_FAILED', String(e?.message || e))
    }
  })

  ipcMain.handle(IPC_CHANNELS.AI_KEY_CLEAR, (event: IpcMainInvokeEvent): IPCResult => {
    const requestId = randomUUID()
    try {
      assertTrusted(event)
      deleteAiKey()
      writeAudit('ai.keyClear', 'success', { requestId })
      return success({ hasKey: false })
    } catch (e: any) {
      writeAudit('ai.keyClear', 'failure', { requestId: auditRequestId(requestId, String(e?.code || 'AI_KEY_CLEAR_FAILED')) })
      return deniedResult(e) ?? failure('AI_KEY_CLEAR_FAILED', String(e?.message || e))
    }
  })

  /** 文本大模型连通性与模型列表：只读 GET /models，不产生生成费用。 */
  ipcMain.handle(IPC_CHANNELS.AI_TEST, async (event: IpcMainInvokeEvent): Promise<IPCResult> => {
    try {
      assertTrusted(event)
      const result = await AiClient.testAiConnection()
      if (!result.ok) {
        // 走一次中文映射：底层 "fetch failed" 原样上屏等于什么都没说
        const mapped = describeAiFailure({ code: result.code, message: result.message })
        return failure(mapped.code, mapped.message)
      }
      return success(result)
    } catch (e: any) {
      const { code, message } = describeAiFailure(e)
      return deniedResult(e) ?? failure(code, message)
    }
  })

  ipcMain.handle(IPC_CHANNELS.AI_MODELS_LIST, async (event: IpcMainInvokeEvent): Promise<IPCResult> => {
    try {
      assertTrusted(event)
      return success(await AiClient.listModels())
    } catch (e: any) {
      const { code, message } = describeAiFailure(e)
      return deniedResult(e) ?? failure(code, message)
    }
  })
}

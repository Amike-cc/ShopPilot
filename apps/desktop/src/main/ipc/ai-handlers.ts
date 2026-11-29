/**
 * 大模型（AI）配置 IPC - §4.4
 *
 * 安全约定：
 * - **AI Key 只在主进程**：`ai:config:get` 只返回 `hasKey: boolean`，任何通道都不回传 Key 明文；
 * - 非敏感项（endpoint/model/timeoutMs）走 app_settings 明文存储，与其它设置一致；
 * - 失败一律如实返回错误码（`AI_NOT_CONFIGURED` / `AI_BAD_ENDPOINT` / `AI_TIMEOUT` / `AI_REQUEST_FAILED` …），
 *   不做静默重试或假装成功。
 */

import { app, BrowserWindow, dialog, ipcMain, shell, type IpcMainInvokeEvent } from 'electron'
import { randomUUID } from 'crypto'
import { writeFileSync } from 'fs'
import { join } from 'path'
import { IPC_CHANNELS, type IPCResult } from '@shared/contracts/ipc'
import { AI_IMAGE_SETTING_KEYS, AI_IMAGE_TIMEOUT_MAX_MS, AI_TIMEOUT_MIN_MS } from '@shared/constants/ai'
import { getDatabase } from '../db/database'
import * as AiClient from '../services/ai-client'
import { deleteAiImageKey, deleteAiKey, hasAiImageKey, hasAiKey, saveAiImageKey, saveAiKey } from '../services/credential-store'
import { writeAudit, auditRequestId } from '../services/audit-logger'
import { logMain } from '../services/logger'
import { describeAiFailure } from '../services/ai-failure-text'
import { syncMainAgentProfileFromAiConfig } from '../services/agent-runtime'
import { assertTrustedRenderer } from '../services/renderer-trust'
import { assertSafeImageRevealPath, assertSafeImageSavePath } from '../services/safe-image-save'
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

/**
 * 正在进行的生图请求（2026-11-17）：渲染层给 `cancelKey`，主进程据此中断 fetch。
 *
 * 为什么放在主进程：Key 与网络请求都只在这里，取消必须作用在**这一层**才真的停下上游请求
 * （只在渲染层丢结果＝额度已经花掉、上游还在跑）。key 由渲染层生成（主进程的 requestId 是
 * 事后审计用的，调用方拿不到），同名 key 后到者覆盖前者，避免并发时取消错对象。
 */
const inFlightImageRequests = new Map<string, AbortController>()

/**
 * 先到的取消（2026-11-29 验收实测的竞态）。
 *
 * 渲染层在发起 `generateImage` 后立刻就能看到「取消」按钮；用户点得够快时，
 * `ai:image:cancel` 可能先于 generate handler 把 controller 注册进 map 到达，
 * 旧实现直接回 `{cancelled:false}`，请求照跑到底（验收里 5 秒慢请求完整返回了图片）。
 * 这里把"还没对应请求的 cancelKey"记下来，generate 注册 controller 时立即消费并 abort。
 * 键有 TTL，避免用户在请求真正开始前取消后留下永久集合。
 */
const pendingImageCancels = new Set<string>()

function rememberPendingCancel(cancelKey: string): void {
  if (!cancelKey) return
  pendingImageCancels.add(cancelKey)
  const timer = setTimeout(() => pendingImageCancels.delete(cancelKey), 60_000)
  if (typeof timer.unref === 'function') timer.unref()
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

  /**
   * 大模型连通性与模型列表（2026-11-17 补）。
   *
   * 这两个通道**早就定义在契约里、preload 也在调**，但主进程从未注册过 handler：
   * 界面上「测试生图接口 / 获取生图模型」一点就报
   * `No handler registered for 'ai:image:test'` ——用户实报的"模型设置不能用"就是它。
   * 两者都是只读 GET /models，不产生图片费用。
   */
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

  ipcMain.handle(IPC_CHANNELS.AI_IMAGE_TEST, async (event: IpcMainInvokeEvent): Promise<IPCResult> => {
    try {
      assertTrusted(event)
      const result = await AiClient.testImageConnection()
      if (!result.ok) {
        const mapped = describeAiFailure({ code: result.code, message: result.message })
        return failure(mapped.code, mapped.message)
      }
      return success(result)
    } catch (e: any) {
      const { code, message } = describeAiFailure(e)
      return deniedResult(e) ?? failure(code, message)
    }
  })

  ipcMain.handle(IPC_CHANNELS.AI_IMAGE_MODELS_LIST, async (event: IpcMainInvokeEvent): Promise<IPCResult> => {
    try {
      assertTrusted(event)
      return success(await AiClient.listImageModels())
    } catch (e: any) {
      const { code, message } = describeAiFailure(e)
      return deniedResult(e) ?? failure(code, message)
    }
  })

  // 生图配置单独保存：不会同步到主 Agent，也不会覆盖文本 AI 配置。
  ipcMain.handle(IPC_CHANNELS.AI_IMAGE_CONFIG_GET, (event: IpcMainInvokeEvent): IPCResult => {
    try {
      assertTrusted(event)
      return success(AiClient.getAiConfig())
    } catch (e: any) {
      return deniedResult(e) ?? failure('AI_CONFIG_FAILED', String(e?.message || e))
    }
  })

  ipcMain.handle(IPC_CHANNELS.AI_IMAGE_CONFIG_SET, (event: IpcMainInvokeEvent, input: { endpoint?: string; model?: string; timeoutMs?: number }): IPCResult => {
    const requestId = randomUUID()
    const changed: string[] = []
    try {
      assertTrusted(event)
      if (input?.endpoint !== undefined) { putSetting(AI_IMAGE_SETTING_KEYS.endpoint, String(input.endpoint).trim().slice(0, 500)); changed.push('endpoint') }
      if (input?.model !== undefined) { putSetting(AI_IMAGE_SETTING_KEYS.model, String(input.model).trim().slice(0, 120)); changed.push('model') }
      if (input?.timeoutMs !== undefined) {
        const t = Number(input.timeoutMs)
        if (!Number.isFinite(t)) {
          writeAudit('ai.imageConfig', 'failure', { requestId: auditRequestId(requestId, 'AI_BAD_INPUT') })
          return failure('AI_BAD_INPUT', '生图超时必须是数字（毫秒）')
        }
        putSetting(AI_IMAGE_SETTING_KEYS.timeoutMs, Math.min(Math.max(Math.round(t), AI_TIMEOUT_MIN_MS), AI_IMAGE_TIMEOUT_MAX_MS))
        changed.push('timeoutMs')
      }
      if (changed.length) {
        writeAudit('ai.imageConfig', 'success', { requestId: auditRequestId(requestId, changed.join(',')) })
        logMain('info', `[ai:image] 生图配置已更新：${changed.join(',')}（不含 API Key）`)
      }
      return success(AiClient.getAiConfig())
    } catch (e: any) {
      const denied = deniedResult(e)
      if (denied) return denied
      writeAudit('ai.imageConfig', 'failure', { requestId: auditRequestId(requestId, String(e?.code || 'AI_IMAGE_CONFIG_FAILED')) })
      return failure('AI_IMAGE_CONFIG_FAILED', String(e?.message || e))
    }
  })

  ipcMain.handle(IPC_CHANNELS.AI_IMAGE_KEY_SET, (event: IpcMainInvokeEvent, input: { key: string }): IPCResult => {
    const requestId = randomUUID()
    try {
      assertTrusted(event)
      const key = String(input?.key || '').trim()
      if (key.length < 8) {
        writeAudit('ai.imageKeySet', 'failure', { requestId: auditRequestId(requestId, 'AI_BAD_INPUT') })
        return failure('AI_BAD_INPUT', '生图 API Key 过长或过短，请检查')
      }
      saveAiImageKey(key)
      writeAudit('ai.imageKeySet', 'success', { requestId })
      logMain('info', '[ai:image] 生图 API Key 已更新（safeStorage 加密存储，不回显）')
      return success({ hasImageKey: hasAiImageKey() })
    } catch (e: any) {
      writeAudit('ai.imageKeySet', 'failure', { requestId: auditRequestId(requestId, String(e?.code || 'AI_IMAGE_KEY_SAVE_FAILED')) })
      return deniedResult(e) ?? failure('AI_IMAGE_KEY_SAVE_FAILED', String(e?.message || e))
    }
  })

  ipcMain.handle(IPC_CHANNELS.AI_IMAGE_KEY_CLEAR, (event: IpcMainInvokeEvent): IPCResult => {
    const requestId = randomUUID()
    try {
      assertTrusted(event)
      deleteAiImageKey()
      writeAudit('ai.imageKeyClear', 'success', { requestId })
      return success({ hasImageKey: false })
    } catch (e: any) {
      writeAudit('ai.imageKeyClear', 'failure', { requestId: auditRequestId(requestId, String(e?.code || 'AI_IMAGE_KEY_CLEAR_FAILED')) })
      return deniedResult(e) ?? failure('AI_IMAGE_KEY_CLEAR_FAILED', String(e?.message || e))
    }
  })

  // 图片生成：只接受受限的提示词和用户明确选择的图片数据，API Key 和网络请求始终留在主进程。
  // 是否产生第三方费用由渲染层在调用前向用户明确确认；这里不自动重试、不伪造结果。
  ipcMain.handle(IPC_CHANNELS.AI_IMAGE_GENERATE, async (event: IpcMainInvokeEvent, input: { prompt?: string; size?: string; n?: number; confirmed?: boolean; cancelKey?: string; sourceImages?: Array<{ name?: string; mimeType?: string; b64Json?: string }> }): Promise<IPCResult> => {
    const requestId = randomUUID()
    try {
      assertTrusted(event)
      if (input?.confirmed !== true) {
        writeAudit('ai.generate', 'failure', { requestId: auditRequestId(requestId, 'AI_CONFIRM_REQUIRED') })
        return failure('AI_CONFIRM_REQUIRED', '图片生成请求需要先完成费用与模型确认')
      }
      const prompt = String(input?.prompt || '').trim()
      if (!prompt || prompt.length > 4000) return failure('AI_BAD_INPUT', '图片描述不能为空且不能超过 4000 个字符')
      const size = String(input?.size || '1024x1024')
      const n = Number(input?.n ?? 1)
      if (!['1024x1024', '1536x1024', '1024x1536'].includes(size) || !Number.isInteger(n) || n < 1 || n > 4) {
        return failure('AI_BAD_INPUT', '图片尺寸或生成数量不受支持')
      }
      const sourceImages = Array.isArray(input?.sourceImages) ? input.sourceImages.slice(0, 10).map((source) => ({
        name: String(source?.name || 'reference-image'),
        mimeType: String(source?.mimeType || ''),
        b64Json: String(source?.b64Json || '')
      })) : []
      // model 字段不从渲染层透传；AiClient 会从设置中心读取唯一生图模型。
      const cancelKey = typeof input?.cancelKey === 'string' ? input.cancelKey.slice(0, 64) : ''
      const controller = new AbortController()
      if (cancelKey) {
        inFlightImageRequests.set(cancelKey, controller)
        // 取消可能比本 handler 先到（见 pendingImageCancels 注释）：立刻中断，不发起付费请求。
        if (pendingImageCancels.delete(cancelKey)) controller.abort()
      }
      try {
        const result = await AiClient.generateImage({ prompt, size, n, sourceImages, signal: controller.signal })
        writeAudit('ai.generate', 'success', { requestId: auditRequestId(requestId, `${result.model}/${result.images.length}张`) })
        return success(result)
      } finally {
        // 只删自己那一份：并发场景下同一个 key 可能已被后来的请求覆盖
        if (cancelKey && inFlightImageRequests.get(cancelKey) === controller) inFlightImageRequests.delete(cancelKey)
      }
    } catch (e: any) {
      const denied = deniedResult(e)
      if (denied) return denied
      const { code, message } = describeAiFailure(e)
      writeAudit('ai.generate', 'failure', { requestId: auditRequestId(requestId, code) })
      logMain('warn', `[ai] 图片生成失败 ${code}: ${message}`)
      return failure(code, message)
    }
  })

  /**
   * 取消正在进行的生图请求（2026-11-17）。
   *
   * 语义：只中断**这一次**网络请求，不删已生成的结果、不写"失败"审计（用户取消不是故障）。
   * 没有对应请求时返回 `{ cancelled: false }`——不抛错，因为"刚点了取消，请求恰好先结束"
   * 是正常竞态，不是错误。
   */
  ipcMain.handle(IPC_CHANNELS.AI_IMAGE_CANCEL, async (event: IpcMainInvokeEvent, input?: { cancelKey?: string }): Promise<IPCResult> => {
    try {
      assertTrusted(event)
      const cancelKey = typeof input?.cancelKey === 'string' ? input.cancelKey.slice(0, 64) : ''
      const controller = cancelKey ? inFlightImageRequests.get(cancelKey) : null
      if (!controller) {
        if (cancelKey) rememberPendingCancel(cancelKey)
        return success({ cancelled: false, queued: Boolean(cancelKey) })
      }
      inFlightImageRequests.delete(cancelKey)
      controller.abort()
      logMain('info', `[ai] 图片生成已由用户取消 key=${cancelKey.slice(0, 8)}…`)
      return success({ cancelled: true })
    } catch (e: any) {
      return deniedResult(e) ?? failure('AI_CANCEL_FAILED', String(e?.message || e))
    }
  })

  /**
   * 保存生成结果到本地。
   *
   * 为什么必须有这条：生成结果此前只以 data URL 活在渲染层内存里——页面一切走就没了，
   * 用户拿不到图（"生成成功但用不了"）。这里把它落盘，并且**如实返回真实写入路径**。
   *
   * `outputPath` 与其它导出通道（发票 CSV / 诊断包 / 会话包）一致：验收脚本可以直传路径，
   * 界面不传就走系统"另存为"对话框。只接受受信任渲染层调用，写入内容限图片类型与大小。
   */
  ipcMain.handle(IPC_CHANNELS.AI_IMAGE_SAVE, async (event: IpcMainInvokeEvent, input: { b64Json?: string; mimeType?: string; suggestedName?: string; outputPath?: string }): Promise<IPCResult> => {
    const requestId = randomUUID()
    try {
      assertTrusted(event)
      const b64 = String(input?.b64Json || '')
      if (!b64) return failure('AI_BAD_INPUT', '没有可保存的图片数据')
      // B5（2026-10-15 审查）：先严格校验 base64 字符集——`Buffer.from(x,'base64')` 是**宽松解码**，
      // 非法输入不抛错，以前会把乱码静默存成"图片"。长度 %4==1 不可能是合法 base64（容忍无填充）。
      const cleaned = b64.replace(/\s+/g, '')
      if (!/^[A-Za-z0-9+/]+={0,2}$/.test(cleaned) || cleaned.length % 4 === 1) {
        return failure('AI_BAD_INPUT', '图片数据不是合法 base64')
      }
      let buffer: Buffer
      try { buffer = Buffer.from(cleaned, 'base64') } catch { return failure('AI_BAD_INPUT', '图片数据不是合法 base64') }
      if (!buffer.length) return failure('AI_BAD_INPUT', '图片数据为空')
      if (buffer.length > 24 * 1024 * 1024) return failure('AI_BAD_INPUT', '图片超过 24MB，已拒绝保存')
      const mimeType = String(input?.mimeType || 'image/png').split(';')[0].trim().toLowerCase()
      const ext = mimeType === 'image/jpeg' ? 'jpg' : mimeType === 'image/webp' ? 'webp' : mimeType === 'image/png' ? 'png' : ''
      if (!ext) return failure('AI_BAD_INPUT', `不支持的图片类型：${mimeType || '未知'}`)
      // 文件名只保留安全字符，避免用户输入拼出奇怪路径
      const safeName = String(input?.suggestedName || '').replace(/[^\w\u4e00-\u9fa5.-]/g, '').slice(0, 60)
      const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19)

      let targetPath = String(input?.outputPath || '').trim()
      if (!targetPath) {
        const win = BrowserWindow.getFocusedWindow() || BrowserWindow.getAllWindows()[0]
        const res = await dialog.showSaveDialog(win, {
          title: '保存生成的商品图',
          defaultPath: join(app.getPath('pictures'), `${safeName || '商品图'}-${stamp}.${ext}`),
          filters: [{ name: ext.toUpperCase() + ' 图片', extensions: [ext] }]
        })
        if (res.canceled || !res.filePath) return success({ canceled: true })
        targetPath = res.filePath
      } else {
        /**
         * B5（2026-10-15 审查）：渲染层直传的 outputPath 必须过边界校验——与诊断导出同一套规则
         * （用户目录 / 系统临时目录；非打包态额外放行应用目录，设计留档脚本写仓库用）。
         * 校验同时负责补扩展名（脚本直传时避免存出没有后缀的文件）并做路径归一化。
         * 对话框返回的路径是用户亲手选的，不额外设限（与发票导出等其它落盘通道一致）。
         */
        targetPath = assertSafeImageSavePath(targetPath, ext)
      }
      writeFileSync(targetPath, buffer)
      writeAudit('ai.imageSave', 'success', { requestId: auditRequestId(requestId, `${Math.round(buffer.length / 1024)}KB`) })
      logMain('info', `[ai:image] 生成结果已保存 ${Math.round(buffer.length / 1024)}KB`)
      return success({ canceled: false, path: targetPath, bytes: buffer.length })
    } catch (e: any) {
      const denied = deniedResult(e)
      if (denied) return denied
      const message = String(e?.message || e)
      // B5：路径/数据类校验错误如实回 AI_BAD_INPUT，不要把参数问题伪装成"保存失败"
      if (message.startsWith('AI_BAD_INPUT')) {
        return failure('AI_BAD_INPUT', message.replace(/^AI_BAD_INPUT:\s*/, ''))
      }
      writeAudit('ai.imageSave', 'failure', { requestId: auditRequestId(requestId, String(e?.code || 'AI_IMAGE_SAVE_FAILED')) })
      return failure('AI_IMAGE_SAVE_FAILED', message)
    }
  })

  /** 在文件管理器里定位刚保存的图片（用户点了"打开所在文件夹"）。 */
  ipcMain.handle(IPC_CHANNELS.AI_IMAGE_REVEAL, async (event: IpcMainInvokeEvent, input: { path?: string }): Promise<IPCResult> => {
    try {
      assertTrusted(event)
      const target = String(input?.path || '').trim()
      if (!target) return failure('AI_BAD_INPUT', '没有要定位的文件路径')
      const safeTarget = assertSafeImageRevealPath(target)
      shell.showItemInFolder(safeTarget)
      return success({ path: safeTarget })
    } catch (e: any) {
      const denied = deniedResult(e)
      if (denied) return denied
      return failure('AI_IMAGE_REVEAL_FAILED', String(e?.message || e))
    }
  })
}

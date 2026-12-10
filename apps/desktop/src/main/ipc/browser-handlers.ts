/**
 * 浏览器相关的 IPC 处理器
 * §6.2 浏览器和标签页接口
 */

import { familyHandle } from './family-handle'
import { IpcMainInvokeEvent, app } from 'electron'
import { IPC_CHANNELS } from '@shared/contracts/ipc'
import type { IPCResult } from '@shared/contracts/ipc'
import { ERROR_CODES } from '@shared/errors/error-codes'
import * as WindowManager from '../browser/window-manager'
import * as StoreManager from '../stores/store-manager'
import { readStoreNameFromTab } from '../browser/store-name-reader'
import { printTab, saveTabPdf } from '../browser/tab-print'
import { readPdfPreview } from '../browser/pdf-preview'
import { resolvePermissionDecision } from '../browser/permission-broker'
import { clearSitePermissions, listSitePermissions, normalizeOrigin } from '../services/site-permissions'
import { clearHistory, deleteHistory, listHistory } from '../services/browsing-history'
import { clearStoreData, cleanStorePartition, listStorePartitionUsage } from '../browser/session-manager'
import { randomUUID } from 'crypto'
import { ipcOk as success, ipcFail as error, ipcErrFromUnknown } from './envelope'
import { mkdirSync } from 'fs'
import { writeAudit } from '../services/audit-logger'
import { logMain } from '../services/logger'
import { writeFile } from 'fs/promises'
import { join } from 'path'
import {
  browserCaptureSchema,
  browserPreviewPdfSchema,
  browserClearDataSchema,
  browserDisplaySchema,
  browserNavigateSchema,
  browserOpenSchema,
  browserOpenWindowSchema,
  browserReadStoreNameSchema,
  browserPickElementSchema,
  browserRegisterWebviewSchema,
  browserStoreIdSchema,
  browserTabControlSchema,
  browserTabCreateSchema,
  browserTabInputSchema,
  browserTabPinnedSchema,
  browserTabMutedSchema,
  sitePermissionListSchema,
  sitePermissionForgetSchema,
  browserPrintSchema,
  browserSavePdfSchema,
  permissionRespondSchema,
  historyListSchema,
  historyDeleteSchema,
  historyClearSchema,
  browserTabsCloseManySchema,
  browserTabReorderSchema,
  browserViewsObscuredSchema,
  browserViewportSchema
} from '@shared/schemas/browser'

function generateRequestId(): string {
  return randomUUID()
}

/** 标签页运行态（只读）：渲染层重载后恢复按钮/loading 状态用，不暴露页面内容。 */
function tabRuntimeState(tab: any): { loading: boolean; canGoBack: boolean; canGoForward: boolean } {
  try {
    const wc = tab?.webContents
    if (!wc || wc.isDestroyed()) return { loading: false, canGoBack: false, canGoForward: false }
    return { loading: wc.isLoading(), canGoBack: wc.canGoBack(), canGoForward: wc.canGoForward() }
  } catch {
    return { loading: false, canGoBack: false, canGoForward: false }
  }
}

/**
 * 浏览器层错误映射：window-manager 抛的是人话 Error，
 * 这里按关键字归到契约错误码，别一律 INTERNAL_ERROR。
 */
function browserError(err: any, requestId: string): IPCResult {
  const msg = String(err?.message || err)
  if (msg.includes('Navigation blocked')) {
    return error(ERROR_CODES.NAVIGATION_BLOCKED.code, ERROR_CODES.NAVIGATION_BLOCKED.message, requestId)
  }
  if (msg.includes('BROWSER_NOT_READY')) {
    return error('BROWSER_NOT_READY', msg.replace(/^BROWSER_NOT_READY:\s*/, '') || '店铺标签页尚未就绪', requestId)
  }
  // 归档店不能打开浏览器：给出可识别的码，别让界面收到 INTERNAL_ERROR + 前缀（P1 修复的收尾）
  if (msg.includes('STORE_ARCHIVED')) {
    return error(ERROR_CODES.STORE_ARCHIVED.code, msg.replace(/^.*STORE_ARCHIVED:\s*/, '') || ERROR_CODES.STORE_ARCHIVED.message, requestId)
  }
  if (msg.includes('IPC_FORBIDDEN')) {
    return error(ERROR_CODES.IPC_FORBIDDEN.code, '不允许注册该店铺页面', requestId)
  }
  if (msg.includes('Tab not found')) {
    return error(ERROR_CODES.TASK_INVALID_STEP.code, '标签页不存在（可能已被关闭）', requestId)
  }
  if (msg.includes('Browser not open') || msg.includes('Host window not available')) {
    return error(ERROR_CODES.BROWSER_CLOSED.code, '店铺浏览器未打开', requestId)
  }
  // 兜底走共享脱敏（P1-2）：窗口/webContents 异常常带内部路径与 Electron 错误串
  return ipcErrFromUnknown(err, requestId, { fallback: '浏览器操作失败' })
}

/**
 * 注册所有浏览器相关的 IPC 处理器
 */
const handle = familyHandle('浏览器')

export function registerBrowserHandlers(): void {
  // browser:open
  handle(IPC_CHANNELS.BROWSER_OPEN, async (_event: IpcMainInvokeEvent, input: { storeId: string; display?: boolean }): Promise<IPCResult> => {
    const requestId = generateRequestId()
    const parsed = browserOpenSchema.safeParse(input)
    if (!parsed.success) return error(ERROR_CODES.INVALID_ARGUMENT.code, '浏览器店铺参数不合法', requestId)
    try {
      // display=false：批量采集/后台动作只要"店铺打开"（建 session、放行排队任务），
      // 不要把原生视图盖到用户当前所在的页面上（默认 true = 用户点开店，当然要显示）
      // source:'renderer'：这次显示是渲染层自己请求的，它不需要"跟随自己的动作再切页"
      WindowManager.openStoreBrowser(parsed.data.storeId, { display: parsed.data.display !== false, source: 'renderer' })
      return success({ success: true }, requestId)
    } catch (err: any) {
      return browserError(err, requestId)
    }
  })
  
  // browser:registerWebview - 由主窗口 Renderer 的 DOM <webview> did-attach 发起。
  // familyHandle 已校验 sender 是可信主窗口；这里再检查宿主 webContents，避免未来把该通道
  // 挪到别的 IPC 家族后失去 sender 边界。
  handle(IPC_CHANNELS.BROWSER_REGISTER_WEBVIEW, async (event: IpcMainInvokeEvent, input: { storeId: string; tabId: string; webContentsId: number }): Promise<IPCResult> => {
    const requestId = generateRequestId()
    const parsed = browserRegisterWebviewSchema.safeParse(input)
    if (!parsed.success) return error(ERROR_CODES.INVALID_ARGUMENT.code, 'storeId、tabId 和 webContentsId 无效', requestId)
    try {
      const host = WindowManager.getBrowserHostWindow()
      if (!host || host.isDestroyed() || event.sender !== host.webContents) {
        return error(ERROR_CODES.IPC_FORBIDDEN.code, '只有主窗口渲染层可以注册店铺 webview', requestId)
      }
      const data = await WindowManager.registerWebview(parsed.data.storeId, parsed.data.tabId, parsed.data.webContentsId)
      return success(data, requestId)
    } catch (err: any) {
      // 注册失败是「店铺打不开」的关键现场（2026-10-16 审查 P2-6）：browserError 只映射
      // 文案不记日志，这里补一条（脱敏：只记 store/tab 前缀，不记凭据）
      logMain('warn', `[webview] register failed store=${String(parsed.data.storeId).slice(0, 16)} tab=${String(parsed.data.tabId).slice(0, 16)} reason=${String(err?.message || err).slice(0, 160)}`)
      return browserError(err, requestId)
    }
  })

  // browser:close
  handle(IPC_CHANNELS.BROWSER_CLOSE, async (_event: IpcMainInvokeEvent, input: { storeId: string }): Promise<IPCResult> => {
    const requestId = generateRequestId()
    const parsed = browserStoreIdSchema.safeParse(input)
    if (!parsed.success) return error(ERROR_CODES.INVALID_ARGUMENT.code, 'storeId 无效', requestId)
    try {
      WindowManager.closeStoreBrowser(parsed.data.storeId)
      return success({ success: true }, requestId)
    } catch (err: any) {
      return browserError(err, requestId)
    }
  })
  
  // browser:tab:create
  handle(IPC_CHANNELS.BROWSER_TAB_CREATE, async (_event: IpcMainInvokeEvent, input: { storeId: string, url?: string, activate?: boolean }): Promise<IPCResult> => {
    const requestId = generateRequestId()
    const parsed = browserTabCreateSchema.safeParse(input)
    if (!parsed.success) return error(ERROR_CODES.INVALID_ARGUMENT.code, '新建标签页参数不合法', requestId)
    try {
      const tabId = WindowManager.createTab(parsed.data.storeId, parsed.data.url, { activate: parsed.data.activate !== false })
      return success({ tabId }, requestId)
    } catch (err: any) {
      return browserError(err, requestId)
    }
  })
  
  // browser:tab:activate
  handle(IPC_CHANNELS.BROWSER_TAB_ACTIVATE, async (_event: IpcMainInvokeEvent, input: { storeId: string, tabId: string }): Promise<IPCResult> => {
    const requestId = generateRequestId()
    const parsed = browserTabInputSchema.safeParse(input)
    if (!parsed.success) return error(ERROR_CODES.INVALID_ARGUMENT.code, '店铺或标签页参数不合法', requestId)
    try {
      WindowManager.activateTab(parsed.data.storeId, parsed.data.tabId)
      return success({ success: true }, requestId)
    } catch (err: any) {
      return browserError(err, requestId)
    }
  })
  
  // browser:tab:close
  handle(IPC_CHANNELS.BROWSER_TAB_CLOSE, async (_event: IpcMainInvokeEvent, input: { storeId: string, tabId: string }): Promise<IPCResult> => {
    const requestId = generateRequestId()
    const parsed = browserTabInputSchema.safeParse(input)
    if (!parsed.success) return error(ERROR_CODES.INVALID_ARGUMENT.code, '店铺或标签页参数不合法', requestId)
    try {
      // worker 页（后台工作页）的生命周期由主进程按用途统一释放，渲染层无权关闭
      const workerTab = WindowManager.getStoreTabs(parsed.data.storeId).find(t => t.id === parsed.data.tabId && t.worker === true)
      if (workerTab) return error(ERROR_CODES.INVALID_ARGUMENT.code, '后台运行页由系统管理，不允许关闭', requestId)
      // 采集专用页同理：关掉它会把正在跑的采集/任务页抽走（批量关闭已保护，单页关闭也必须一致）
      const internalTab = WindowManager.getStoreTabs(parsed.data.storeId).find(t => t.id === parsed.data.tabId && t.internal === true)
      if (internalTab) return error(ERROR_CODES.INVALID_ARGUMENT.code, '采集专用页由系统管理，不允许关闭', requestId)
      WindowManager.closeTab(parsed.data.storeId, parsed.data.tabId)
      return success({ success: true }, requestId)
    } catch (err: any) {
      return browserError(err, requestId)
    }
  })
  
  // browser:tab:closeMany —— 批量关闭（多选 / 关闭其他 / 关闭全部）
  handle(IPC_CHANNELS.BROWSER_TAB_CLOSE_MANY, async (_event: IpcMainInvokeEvent, input: unknown): Promise<IPCResult> => {
    const requestId = generateRequestId()
    const parsed = browserTabsCloseManySchema.safeParse(input)
    if (!parsed.success) {
      return error(ERROR_CODES.INVALID_ARGUMENT.code, parsed.error.issues[0]?.message || '批量关闭参数不合法', requestId)
    }
    try {
      const result = WindowManager.closeTabs(parsed.data.storeId, parsed.data)
      return success(result, requestId)
    } catch (err: any) {
      return browserError(err, requestId)
    }
  })

  // browser:tab:reopen —— 恢复最近关闭的标签页（Ctrl+Shift+T / 标签右键）
  handle(IPC_CHANNELS.BROWSER_TAB_REOPEN, async (_event: IpcMainInvokeEvent, input: { storeId: string }): Promise<IPCResult> => {
    const requestId = generateRequestId()
    const parsed = browserStoreIdSchema.safeParse(input)
    if (!parsed.success) return error(ERROR_CODES.INVALID_ARGUMENT.code, 'storeId 无效', requestId)
    try {
      return success(WindowManager.reopenClosedTab(parsed.data.storeId), requestId)
    } catch (err: any) {
      return browserError(err, requestId)
    }
  })

  // browser:tab:setPinned
  handle(IPC_CHANNELS.BROWSER_TAB_SET_PINNED, async (_event: IpcMainInvokeEvent, input: { storeId: string, tabId: string, pinned: boolean }): Promise<IPCResult> => {
    const requestId = generateRequestId()
    const parsed = browserTabPinnedSchema.safeParse(input)
    if (!parsed.success) return error(ERROR_CODES.INVALID_ARGUMENT.code, '标签页固定参数不合法', requestId)
    try {
      WindowManager.setTabPinned(parsed.data.storeId, parsed.data.tabId, parsed.data.pinned)
      return success({ success: true }, requestId)
    } catch (err: any) {
      return browserError(err, requestId)
    }
  })
  
  // history:list —— 浏览历史（按店铺/关键词过滤；只读）
  handle(IPC_CHANNELS.HISTORY_LIST, async (_event: IpcMainInvokeEvent, input: unknown): Promise<IPCResult> => {
    const requestId = generateRequestId()
    const parsed = historyListSchema.safeParse(input ?? {})
    if (!parsed.success) return error(ERROR_CODES.INVALID_ARGUMENT.code, '历史查询参数不合法', requestId)
    try { return success({ items: listHistory(parsed.data) }, requestId) } catch (err: any) { return browserError(err, requestId) }
  })

  // history:delete —— 删除单条历史
  handle(IPC_CHANNELS.HISTORY_DELETE, async (_event: IpcMainInvokeEvent, input: unknown): Promise<IPCResult> => {
    const requestId = generateRequestId()
    const parsed = historyDeleteSchema.safeParse(input)
    if (!parsed.success) return error(ERROR_CODES.INVALID_ARGUMENT.code, '历史删除参数不合法', requestId)
    try { return success({ deleted: deleteHistory(parsed.data.id) }, requestId) } catch (err: any) { return browserError(err, requestId) }
  })

  // history:clear —— 清空（按店铺；不带 storeId 时清全部）
  handle(IPC_CHANNELS.HISTORY_CLEAR, async (_event: IpcMainInvokeEvent, input: unknown): Promise<IPCResult> => {
    const requestId = generateRequestId()
    const parsed = historyClearSchema.safeParse(input ?? {})
    if (!parsed.success) return error(ERROR_CODES.INVALID_ARGUMENT.code, '历史清空参数不合法', requestId)
    try {
      const cleared = clearHistory(parsed.data.storeId)
      writeAudit('browser.historyClear', 'success', { storeId: parsed.data.storeId, requestId: JSON.stringify({ cleared }) })
      return success({ cleared }, requestId)
    } catch (err: any) { return browserError(err, requestId) }
  })

  // permission:respond —— 渲染层答复站点权限询问（允许/阻止 + 是否记住）
  handle(IPC_CHANNELS.PERMISSION_RESPOND, async (_event: IpcMainInvokeEvent, input: unknown): Promise<IPCResult> => {
    const requestId = generateRequestId()
    const parsed = permissionRespondSchema.safeParse(input)
    if (!parsed.success) return error(ERROR_CODES.INVALID_ARGUMENT.code, '权限答复参数不合法', requestId)
    try {
      // accepted=false：请求已超时/已答复过（重放或页面已关），按"没有可答复的询问"如实回报
      const accepted = resolvePermissionDecision(parsed.data.requestId, parsed.data.allow, parsed.data.remember === true)
      return success({ accepted }, requestId)
    } catch (err: any) {
      return browserError(err, requestId)
    }
  })



/** PDF 预览失败的原因码 → 用户能看懂的一句话（原因不明确时如实报原码，不编造） */
const PDF_PREVIEW_REASON_TEXT: Record<string, string> = {
  'not-found': '找不到这条下载记录',
  'not-ready': '文件还没下载完成，稍后再试',
  'not-pdf': '只有 PDF 文件能在应用内预览',
  'missing': '文件已被移动或删除',
  'not-authorized': '只能预览应用自己下载或导出的 PDF',
  'too-large': '文件太大，请用系统阅读器打开'
}
  // permission:list —— 站点安全面板列出本店铺已记住的权限（只读，不投影到界面之外的任何地方）
  handle(IPC_CHANNELS.PERMISSION_LIST, async (_event: IpcMainInvokeEvent, input: unknown): Promise<IPCResult> => {
    const requestId = generateRequestId()
    const parsed = sitePermissionListSchema.safeParse(input)
    if (!parsed.success) return error(ERROR_CODES.INVALID_ARGUMENT.code, '权限列表参数不合法', requestId)
    try { return success({ items: listSitePermissions(parsed.data.storeId) }, requestId) } catch (err: any) { return browserError(err, requestId) }
  })

  // permission:forget —— 移除已记住的权限（origin / 单条）；清掉的记录必须能被用户感知，因此写审计
  handle(IPC_CHANNELS.PERMISSION_FORGET, async (_event: IpcMainInvokeEvent, input: unknown): Promise<IPCResult> => {
    const requestId = generateRequestId()
    const parsed = sitePermissionForgetSchema.safeParse(input)
    if (!parsed.success) return error(ERROR_CODES.INVALID_ARGUMENT.code, '权限移除参数不合法', requestId)
    try {
      // schema 已保证 origin 是 http/https；这里再用同一份 normalizeOrigin 收成 origin 形态，
      // 避免调用方传了带路径的 URL 而"删 0 条"。
      // 归一失败必须直接报错：把 null 当 undefined 往下传会变成"清空整店"，那是最坏的结果。
      const origin = parsed.data.origin ? (normalizeOrigin(parsed.data.origin) ?? undefined) : undefined
      if (parsed.data.origin && !origin) return error(ERROR_CODES.INVALID_ARGUMENT.code, '权限移除的 origin 不合法', requestId)
      const removed = clearSitePermissions(parsed.data.storeId, origin, parsed.data.permission)
      writeAudit('browser.permissionForget', 'success', { storeId: parsed.data.storeId, requestId: JSON.stringify({ origin: parsed.data.origin, permission: parsed.data.permission, removed }) })
      return success({ removed }, requestId)
    } catch (err: any) {
      return browserError(err, requestId)
    }
  })
  // browser:previewPdf —— 本地 PDF 预览（白名单校验后把字节交给渲染层，用 pdfjs 自渲染）
  handle(IPC_CHANNELS.BROWSER_PREVIEW_PDF, async (_event: IpcMainInvokeEvent, input: unknown): Promise<IPCResult> => {
    const requestId = generateRequestId()
    const parsed = browserPreviewPdfSchema.safeParse(input)
    if (!parsed.success) return error(ERROR_CODES.INVALID_ARGUMENT.code, '预览 PDF 参数不合法', requestId)
    try {
      return success(readPdfPreview(parsed.data), requestId)
    } catch (err: any) {
      const raw = String(err?.message || err || '')
      const reason = raw.startsWith('PDF_PREVIEW_INVALID: ') ? raw.slice('PDF_PREVIEW_INVALID: '.length).trim() : ''
      if (reason) return error(ERROR_CODES.INVALID_ARGUMENT.code, PDF_PREVIEW_REASON_TEXT[reason] || `无法预览（${reason}）`, requestId)
      return browserError(err, requestId)
    }
  })
  // browser:tab:setMuted —— 标签页静音（Chrome 的标签音频静音）
  handle(IPC_CHANNELS.BROWSER_TAB_SET_MUTED, async (_event: IpcMainInvokeEvent, input: unknown): Promise<IPCResult> => {
    const requestId = generateRequestId()
    const parsed = browserTabMutedSchema.safeParse(input)
    if (!parsed.success) return error(ERROR_CODES.INVALID_ARGUMENT.code, '标签页静音参数不合法', requestId)
    try {
      WindowManager.setTabMuted(parsed.data.storeId, parsed.data.tabId, parsed.data.muted)
      return success({ storeId: parsed.data.storeId, tabId: parsed.data.tabId, muted: parsed.data.muted }, requestId)
    } catch (err: any) {
      return browserError(err, requestId)
    }
  })

  // browser:print —— 打印当前标签页（系统打印对话框；不阻塞 IPC）
  handle(IPC_CHANNELS.BROWSER_PRINT, async (_event: IpcMainInvokeEvent, input: unknown): Promise<IPCResult> => {
    const requestId = generateRequestId()
    const parsed = browserPrintSchema.safeParse(input)
    if (!parsed.success) return error(ERROR_CODES.INVALID_ARGUMENT.code, '打印参数不合法', requestId)
    try {
      const result = printTab(parsed.data.storeId, parsed.data.tabId)
      if (!result.requested) return browserError(new Error('BROWSER_NOT_READY: 页面尚未就绪，无法打印（请稍后重试）'), requestId)
      return success(result, requestId)
    } catch (err: any) {
      return browserError(err, requestId)
    }
  })

  // browser:savePdf —— 另存为 PDF（保存对话框 + printToPDF；成功与落盘由主进程回报）
  handle(IPC_CHANNELS.BROWSER_SAVE_PDF, async (_event: IpcMainInvokeEvent, input: unknown): Promise<IPCResult> => {
    const requestId = generateRequestId()
    const parsed = browserSavePdfSchema.safeParse(input)
    if (!parsed.success) return error(ERROR_CODES.INVALID_ARGUMENT.code, 'PDF 导出参数不合法', requestId)
    try {
      const result = await saveTabPdf(parsed.data.storeId, parsed.data.tabId, parsed.data.filePath)
      if (result.canceled) return success({ canceled: true }, requestId)
      writeAudit('browser.exportPdf', 'success', { storeId: parsed.data.storeId, requestId: JSON.stringify({ bytes: result.bytes }) })
      return success(result, requestId)
    } catch (err: any) {
      return browserError(err, requestId)
    }
  })

  // browser:tab:reorder
  handle(IPC_CHANNELS.BROWSER_TAB_REORDER, async (_event: IpcMainInvokeEvent, input: { storeId: string, orderedTabIds: string[] }): Promise<IPCResult> => {
    const requestId = generateRequestId()
    const parsed = browserTabReorderSchema.safeParse(input)
    if (!parsed.success) return error(ERROR_CODES.INVALID_ARGUMENT.code, '标签页排序参数不合法', requestId)
    try {
      WindowManager.reorderTabs(parsed.data.storeId, parsed.data.orderedTabIds)
      return success({ success: true }, requestId)
    } catch (err: any) {
      return browserError(err, requestId)
    }
  })
  
  // browser:navigate
  handle(IPC_CHANNELS.BROWSER_NAVIGATE, async (_event: IpcMainInvokeEvent, input: { storeId: string, tabId: string, url: string }): Promise<IPCResult> => {
    const requestId = generateRequestId()
    const parsed = browserNavigateSchema.safeParse(input)
    if (!parsed.success) return error(ERROR_CODES.INVALID_ARGUMENT.code, '导航参数不合法', requestId)
    try {
      const internalTab = WindowManager.getStoreTabs(parsed.data.storeId).find(t => t.id === parsed.data.tabId && t.internal === true)
      if (internalTab) return error(ERROR_CODES.INVALID_ARGUMENT.code, '采集专用页由系统管理，不允许导航', requestId)
      WindowManager.navigateTab(parsed.data.storeId, parsed.data.tabId, parsed.data.url)
      return success({ success: true }, requestId)
    } catch (err: any) {
      return browserError(err, requestId)
    }
  })
  
  handle(IPC_CHANNELS.BROWSER_CLEAR_DATA, async (_event: IpcMainInvokeEvent, input: { storeId: string, types: string[], origin?: string }): Promise<IPCResult> => {
    const requestId = generateRequestId()
    const parsed = browserClearDataSchema.safeParse(input)
    if (!parsed.success) return error(ERROR_CODES.INVALID_ARGUMENT.code, '数据清理参数不合法', requestId)

    try {
      if (!StoreManager.getStore(parsed.data.storeId)) {
        return error(ERROR_CODES.STORE_NOT_FOUND.code, ERROR_CODES.STORE_NOT_FOUND.message, requestId)
      }
      if (parsed.data.origin) {
        // clearStorageData 的 origins 参数必须是 origin，不是带路径/查询的页面 URL。
        // 先解析并规范化，避免合法页面地址被 Chromium 静默当成无效清理范围。
        let parsedUrl: URL
        try { parsedUrl = new URL(parsed.data.origin) } catch {
          return error(ERROR_CODES.INVALID_ARGUMENT.code, 'origin 必须是合法的 http(s) 地址', requestId)
        }
        if (parsedUrl.protocol !== 'https:' && parsedUrl.protocol !== 'http:') {
          return error(ERROR_CODES.INVALID_ARGUMENT.code, 'origin 必须是 http(s) 地址', requestId)
        }
        if (parsedUrl.username || parsedUrl.password || parsedUrl.origin === 'null') {
          return error(ERROR_CODES.INVALID_ARGUMENT.code, 'origin 不得包含凭据或无效主机', requestId)
        }
        parsed.data.origin = parsedUrl.origin
      }
      await clearStoreData(parsed.data.storeId, parsed.data.types, parsed.data.origin)
      return success({ success: true }, requestId)
    } catch (err: any) {
      return browserError(err, requestId)
    }
  })
  
  // browser:capture - 真实截图：落盘到该店铺的 artifacts 目录，并回报真实路径。
  // 为什么在主进程写：渲染层此前用 <a download> 触发保存对话框，无论用户是否保存都会立刻
  // 提示"已截图并保存"（取消保存框也报成功）。写文件必须由拿到像素的一侧完成才能如实回报。
  handle(IPC_CHANNELS.BROWSER_CAPTURE, async (_event: IpcMainInvokeEvent, input: { storeId: string, tabId: string, format: string }): Promise<IPCResult> => {
    const requestId = generateRequestId()
    const parsed = browserCaptureSchema.safeParse(input)
    if (!parsed.success) return error(ERROR_CODES.INVALID_ARGUMENT.code, '截图参数不合法', requestId)

    try {
      // storeId 参与拼盘符目录（userData/stores/<id>/artifacts）：先确认店铺存在，
      // 否则任意字符串（含 ..\ 路径片段）都能在 userData 外递归建目录写文件
      if (!StoreManager.getStore(parsed.data.storeId)) {
        return error(ERROR_CODES.STORE_NOT_FOUND.code, ERROR_CODES.STORE_NOT_FOUND.message, requestId)
      }
      const format = parsed.data.format
      const dataUrl = await WindowManager.captureTab(parsed.data.storeId, parsed.data.tabId, format)
      const base64 = String(dataUrl || '').replace(/^data:image\/\w+;base64,/, '')
      const buf = Buffer.from(base64, 'base64')
      if (!buf.length) return error(ERROR_CODES.INTERNAL_ERROR.code, 'CAPTURE_EMPTY: 视口未渲染，截图为空', requestId)
      const dir = join(app.getPath('userData'), 'stores', parsed.data.storeId, 'artifacts')
      mkdirSync(dir, { recursive: true })
      // 扩展名跟着真实格式走（jpeg 写进 .png 会打不开）；文件名带随机后缀，
      // 否则同一毫秒连点两次会同名覆盖，而 savedPath 是"已保存"的唯一凭据
      const ext = format === 'jpeg' ? 'jpg' : 'png'
      const savedPath = join(dir, `capture_${Date.now()}_${randomUUID().slice(0, 8)}.${ext}`)
      await writeFile(savedPath, buf)
      return success({ format, data: dataUrl, savedPath, bytes: buf.length }, requestId)
    } catch (err: any) {
      return browserError(err, requestId)
    }
  })

  // browser:pickElement - 编排器「拾取元素」：在店铺页面上点一下取锚点（自定义任务用）
  handle(IPC_CHANNELS.BROWSER_PICK_ELEMENT, async (_event: IpcMainInvokeEvent, input: { storeId: string, mode: 'selector' | 'text' }): Promise<IPCResult> => {
    const requestId = generateRequestId()
    const parsed = browserPickElementSchema.safeParse(input)
    if (!parsed.success) return error(ERROR_CODES.INVALID_ARGUMENT.code, '元素拾取参数不合法', requestId)
    try {
      const result = await WindowManager.pickElementFromActiveTab(parsed.data.storeId, parsed.data.mode)
      return success(result, requestId)
    } catch (err: any) {
      return browserError(err, requestId)
    }
  })

  // browser:tab:list - UI 读取当前店铺标签页
  handle(IPC_CHANNELS.BROWSER_TAB_LIST, async (_event: IpcMainInvokeEvent, input: { storeId: string }): Promise<IPCResult> => {
    const requestId = generateRequestId()
    const parsed = browserStoreIdSchema.safeParse(input)
    if (!parsed.success) return error(ERROR_CODES.INVALID_ARGUMENT.code, 'storeId 无效', requestId)
    try {
      // worker / 采集专用页对渲染层标签栏不可见——这里是与 emitTabs/browser:state 同口径的
      // 第四个出口，漏过滤会让渲染层拿到 tabId 再借 tab:close/navigate 伤害后台任务
      const tabs = WindowManager.getStoreTabs(parsed.data.storeId).filter(t => t.worker !== true && t.internal !== true).map(t => ({
        id: t.id, url: t.url, title: t.title, isPinned: t.isPinned, muted: t.muted === true, orderIndex: t.orderIndex,
        guestAttached: t.guestAttached === true && !!t.webContents && !t.webContents.isDestroyed()
      }))
      return success({ tabs }, requestId)
    } catch (err: any) {
      return browserError(err, requestId)
    }
  })

  // browser:state - 只读：渲染层重载/崩溃恢复后据它补齐"哪些店铺已打开、各自的标签页与活动页、
  // 当前显示的是哪家"。此前没有这条通道，渲染层只能猜（猜错会把 welcome 页换掉、或让截图落到别的标签）
  handle(IPC_CHANNELS.BROWSER_STATE, async (): Promise<IPCResult> => {
    const requestId = generateRequestId()
    try {
      const stores = WindowManager.getOpenStoreIds().map(storeId => {
        const keepAliveIds = WindowManager.getTabKeepAliveIds(storeId)
        return {
          storeId,
          activeTabId: WindowManager.getActiveTabId(storeId),
          tabs: WindowManager.getStoreTabs(storeId).filter(t => t.worker !== true).map(t => ({
            // muted 必须带上：渲染层重载后要靠它恢复静音图标；
            // tab:list 一直有，state 漏了会让"静音着但图标消失"，用户以为没静音
            id: t.id, url: t.url, title: t.title, isPinned: t.isPinned, muted: t.muted === true, orderIndex: t.orderIndex,
            keepAlive: keepAliveIds.has(t.id),
            ...tabRuntimeState(t),
            guestAttached: t.guestAttached === true && !!t.webContents && !t.webContents.isDestroyed(),
            // 采集专用页必须把标记带给渲染层：渲染层据此"挂隐藏 webview 但不进标签栏"，
            // 少了这个字段，渲染层重载后会把专用页当成用户的标签页画出来
            internal: t.internal === true
          }))
        }
      })
      return success({ displayedStoreId: WindowManager.getDisplayedStoreId(), stores }, requestId)
    } catch (err: any) {
      return browserError(err, requestId)
    }
  })

  // browser:memoryDiagnostics - 只读性能采样，不返回 Cookie、页面正文或凭据。
  handle(IPC_CHANNELS.BROWSER_MEMORY_DIAGNOSTICS, async (): Promise<IPCResult> => {
    const requestId = generateRequestId()
    try {
      return success(await WindowManager.getMemoryDiagnostics(), requestId)
    } catch (err: any) {
      return browserError(err, requestId)
    }
  })

  // browser:readStoreName - 从店铺页面读真实店铺名（只读页面；返回的是建议值，改名仍走 store:update 由人确认）
  handle(IPC_CHANNELS.BROWSER_READ_STORE_NAME, async (_event: IpcMainInvokeEvent, input: { storeId: string, tabId?: string }): Promise<IPCResult> => {
    const requestId = generateRequestId()
    const parsed = browserReadStoreNameSchema.safeParse(input)
    if (!parsed.success) return error(ERROR_CODES.INVALID_ARGUMENT.code, '店铺名读取参数不合法', requestId)
    try {
      return success(await readStoreNameFromTab(parsed.data.storeId, parsed.data.tabId), requestId)
    } catch (err: any) {
      return browserError(err, requestId)
    }
  })

  // browser:openWindow - §14 独立窗口逃生入口
  handle(IPC_CHANNELS.BROWSER_OPEN_WINDOW, async (_event: IpcMainInvokeEvent, input: { storeId: string, tabId?: string }): Promise<IPCResult> => {
    const requestId = generateRequestId()
    const parsed = browserOpenWindowSchema.safeParse(input)
    if (!parsed.success) return error(ERROR_CODES.INVALID_ARGUMENT.code, '独立窗口参数不合法', requestId)
    try {
      WindowManager.openStandaloneWindow(parsed.data.storeId, parsed.data.tabId)
      return success({ success: true }, requestId)
    } catch (err: any) {
      return browserError(err, requestId)
    }
  })

  // browser:display - 切换显示的店铺（§8.2）
  handle(IPC_CHANNELS.BROWSER_DISPLAY, async (_event: IpcMainInvokeEvent, input: { storeId: string | null }): Promise<IPCResult> => {
    const requestId = generateRequestId()
    const parsed = browserDisplaySchema.safeParse(input)
    if (!parsed.success) return error(ERROR_CODES.INVALID_ARGUMENT.code, '显示店铺参数不合法', requestId)
    try {
      // source:'renderer'：渲染层自己请求的显示（ws.showStore/openStore 已经改过自己的状态），
      // 事件里带上来源，界面据此决定"要不要跟随切页"——跟随只对主进程单方面显示有意义
      WindowManager.displayStore(parsed.data.storeId, 'renderer')
      return success({ success: true, displayedStoreId: WindowManager.getDisplayedStoreId() }, requestId)
    } catch (err: any) {
      return browserError(err, requestId)
    }
  })

  // browser:setViewport - 渲染层上报 BrowserViewport 区域
  handle(IPC_CHANNELS.BROWSER_SET_VIEWPORT, async (_event: IpcMainInvokeEvent, input: { x: number, y: number, width: number, height: number }): Promise<IPCResult> => {
    const requestId = generateRequestId()
    const parsed = browserViewportSchema.safeParse(input)
    if (!parsed.success) return error(ERROR_CODES.INVALID_ARGUMENT.code, '视口参数不合法', requestId)
    try {
      WindowManager.setViewportBounds(parsed.data)
      return success({ success: true }, requestId)
    } catch (err: any) {
      return browserError(err, requestId)
    }
  })
  handle(IPC_CHANNELS.BROWSER_PARTITION_USAGE, async (): Promise<IPCResult> => {
    const requestId = generateRequestId()
    try { return success(listStorePartitionUsage(), requestId) } catch (e) { return error(ERROR_CODES.INTERNAL_ERROR.code, '读取分区占用失败', requestId) }
  })

  handle(IPC_CHANNELS.BROWSER_PARTITION_CLEAN, async (_e: IpcMainInvokeEvent, raw: unknown): Promise<IPCResult> => {
    const requestId = generateRequestId()
    const storeId = String((raw as { storeId?: unknown })?.storeId ?? '').trim()
    if (!/^store_[0-9a-f]{8,64}$/i.test(storeId)) return error(ERROR_CODES.INVALID_ARGUMENT.code, '店铺标识不合法', requestId)
    try {
      const result = await cleanStorePartition(storeId)
      // 先执行再记成功：旧实现先写 success 审计，店铺不存在/清理失败也会留下"成功"证据。
      writeAudit('browser.partition.clean', 'success', { requestId: JSON.stringify({ storeId: storeId.slice(0, 8) }) })
      return success(result, requestId)
    } catch (e) {
      writeAudit('browser.partition.clean', 'failure', { requestId: JSON.stringify({ storeId: storeId.slice(0, 8) }) })
      return ipcErrFromUnknown(e, requestId, { fallback: '分区清理失败' })
    }
  })


  // browser:setViewsObscured - 渲染层弹层遮挡：摘除/恢复原生视图挂载
  handle(IPC_CHANNELS.BROWSER_SET_VIEWS_OBSCURED, async (_event: IpcMainInvokeEvent, input: { obscured: boolean, reason?: 'modal' | 'agent' }): Promise<IPCResult> => {
    const requestId = generateRequestId()
    const parsed = browserViewsObscuredSchema.safeParse(input)
    if (!parsed.success) return error(ERROR_CODES.INVALID_ARGUMENT.code, '视图遮挡参数不合法', requestId)
    try {
      const obscured = parsed.data.obscured
      const reason = parsed.data.reason === 'agent' ? 'agent' : 'modal'
      WindowManager.setBrowserViewsObscured(obscured, reason)
      return success({ obscured, reason }, requestId)
    } catch (err: any) {
      return browserError(err, requestId)
    }
  })

  // browser:tab:control - 地址栏 前进/后退/重载/停止/硬刷新
  handle(IPC_CHANNELS.BROWSER_TAB_CONTROL, async (_event: IpcMainInvokeEvent, input: { storeId: string, tabId: string, action: 'back' | 'forward' | 'reload' | 'stop' | 'hard-reload' }): Promise<IPCResult> => {
    const requestId = generateRequestId()
    const parsed = browserTabControlSchema.safeParse(input)
    if (!parsed.success) return error(ERROR_CODES.INVALID_ARGUMENT.code, '标签页导航参数不合法', requestId)
    try {
      const internalTab = WindowManager.getStoreTabs(parsed.data.storeId).find(t => t.id === parsed.data.tabId && t.internal === true)
      if (internalTab) return error(ERROR_CODES.INVALID_ARGUMENT.code, '采集专用页由系统管理，不允许控制', requestId)
      WindowManager.tabNavigationControl(parsed.data.storeId, parsed.data.tabId, parsed.data.action)
      return success({ success: true }, requestId)
    } catch (err: any) {
      return browserError(err, requestId)
    }
  })
}

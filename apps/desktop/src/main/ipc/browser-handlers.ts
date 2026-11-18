/**
 * 浏览器相关的 IPC 处理器
 * §6.2 浏览器和标签页接口
 */

import { familyHandle } from './family-handle'
import { IpcMainInvokeEvent, app } from 'electron'
import { IPC_CHANNELS } from '@shared/contracts/ipc'
import type { IPCResult } from '@shared/contracts/ipc'
import { normalizeDouyinCategoryTree } from '@shared/douyin-category-tree'
import { DOUDIAN_FINDER_MAP } from '@shared/constants/invite'
import { ERROR_CODES } from '@shared/errors/error-codes'
import * as WindowManager from '../browser/window-manager'
import * as StoreManager from '../stores/store-manager'
import { readStoreNameFromTab } from '../browser/store-name-reader'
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
  browserClearDataSchema,
  browserDisplaySchema,
  browserInviteSquareSchema,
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
  handle(IPC_CHANNELS.BROWSER_TAB_CREATE, async (_event: IpcMainInvokeEvent, input: { storeId: string, url?: string }): Promise<IPCResult> => {
    const requestId = generateRequestId()
    const parsed = browserTabCreateSchema.safeParse(input)
    if (!parsed.success) return error(ERROR_CODES.INVALID_ARGUMENT.code, '新建标签页参数不合法', requestId)
    try {
      const tabId = WindowManager.createTab(parsed.data.storeId, parsed.data.url)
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
      // worker 页（邀约后台页）的生命周期由主进程在批次终态统一释放，渲染层无权关闭
      const workerTab = WindowManager.getStoreTabs(parsed.data.storeId).find(t => t.id === parsed.data.tabId && t.worker === true)
      if (workerTab) return error(ERROR_CODES.INVALID_ARGUMENT.code, '后台运行页由系统管理，不允许关闭', requestId)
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
  // browser:inviteClickAt — 在店铺当前标签页的视口坐标注入受信任鼠标点击（邀约专用）。
  // 动机见 @shared/contracts/ipc.ts BROWSER_INVITE_CLICK_AT 注释：达人广场的沟通按钮
  // 带 isTrusted 校验，只有主进程 sendInputEvent 走原生输入管线能真正点中。
  handle(IPC_CHANNELS.BROWSER_INVITE_CLICK_AT, async (_event: IpcMainInvokeEvent, input: { storeId: string; x: number; y: number }): Promise<IPCResult> => {
    const requestId = generateRequestId()
    const storeId = String((input as { storeId?: unknown })?.storeId || '')
    const x = Number((input as { x?: unknown })?.x)
    const y = Number((input as { y?: unknown })?.y)
    if (!storeId || !Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0) {
      return error(ERROR_CODES.INVALID_ARGUMENT.code, '点击坐标参数不合法', requestId)
    }
    try {
      const tabId = WindowManager.getActiveTabId(storeId)
      if (!tabId) return error(ERROR_CODES.INTERNAL_ERROR.code, '店铺没有当前标签页', requestId)
      const wc = await WindowManager.waitForTabWebContents(storeId, tabId)
      WindowManager.activateTab(storeId, tabId)
      // 与微信分支 realClick 同款序列：move → down → up（受信任、走原生输入管线）
      wc.sendInputEvent({ type: 'mouseMove', x: Math.round(x), y: Math.round(y) })
      wc.sendInputEvent({ type: 'mouseDown', x: Math.round(x), y: Math.round(y), button: 'left', clickCount: 1 })
      wc.sendInputEvent({ type: 'mouseUp', x: Math.round(x), y: Math.round(y), button: 'left', clickCount: 1 })
      return success({ success: true, clicked: { x: Math.round(x), y: Math.round(y) } }, requestId)
    } catch (err: any) {
      return browserError(err, requestId)
    }
  })

  handle(IPC_CHANNELS.BROWSER_NAVIGATE, async (_event: IpcMainInvokeEvent, input: { storeId: string, tabId: string, url: string }): Promise<IPCResult> => {
    const requestId = generateRequestId()
    const parsed = browserNavigateSchema.safeParse(input)
    if (!parsed.success) return error(ERROR_CODES.INVALID_ARGUMENT.code, '导航参数不合法', requestId)
    try {
      WindowManager.navigateTab(parsed.data.storeId, parsed.data.tabId, parsed.data.url)
      return success({ success: true }, requestId)
    } catch (err: any) {
      return browserError(err, requestId)
    }
  })
  
  // browser:prepareInviteSquare — 达人广场筛选应用（用户仍需人工进入达人详情）
  /**
   * 抖店达人广场分支（2026-10-21 真机实测固化，与微信分支的结构完全不同）：
   *   · 实测 `https://buyin.jinritemai.com/dashboard/servicehall/daren-square` 落地是**筛选表单页**
   *     （主推类目 / 内容类型 / 达人类型 radio / 带货数据等 32 个表单项），**点「搜索」后列表才渲染**；
   *     微信分支等「详情」文本就绪的探针在这里永远超时。
   *   · 达人类型 radio 的真实文案是「全部达人 / 视频达人 / 直播达人 / 图文达人 / 橱窗达人」
   *     （不是微信的「全部带货者」页签）；radio 按 label 自有文本合成 click 即生效（实测选中回读通过）。
   *   · 列表卡片没有「详情」入口，真实操作按钮是「**加入达人库**」和「**在线沟通**」；
   *     卡片含昵称/类目地区/合作标签/粉丝与结算区间——这是「候选预览」的数据源。
   *   · 销售额档是 checkbox 且自身 label 文本为空（文本在兄弟/父级），按文案合成点击后回读
   *     `input.checked`，没选上就如实报——不假装成功。
   */
  const prepareDoudianSquare = async (wc: Electron.WebContents, tabId: string, input: {
    url: string, finderType?: string, categories?: string[], salesTiers?: string[], otherFilters?: string[]
  }): Promise<IPCResult> => {
    const requestId = generateRequestId()
    /**
     * 就绪等待 + 登录/角色选择检测（抖店口径）。
     *
     * `loadURL` 后平台可能先跳 `/mpa/account/roles-select` 再跳广场；只做一次"加载后 2 秒"
     * 的登录检测会漏掉这次重定向（2026-11-02 实测）。所以每一轮都同时看：
     *   · 是否停在登录/角色选择页 → 立即如实返回，不要白等 15 秒；
     *   · 筛选表单是否已出现 → 继续后续点击。
     */
    const readyDeadline = Date.now() + 15000
    let pageState = { ready: false, roleSelect: false, login: false, url: '' }
    for (;;) {
      pageState = await wc.executeJavaScript(`(() => {
        const t = String(document.body ? document.body.innerText : '')
        const own = (el) => [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join('').trim()
        let ready = false
        for (const el of document.querySelectorAll('button,input,label,span,div')) {
          const o = own(el)
          if ((o === '搜索' && el.tagName === 'BUTTON') || o === '全部达人') {
            const r = el.getBoundingClientRect()
            if (r.width > 0 && r.height > 0) { ready = true; break }
          }
        }
        const roleSelect = /\\/roles-select\\b/.test(location.href) || /请选择您要登录的角色|选择商家角色/.test(t)
        // 登录失效时广场会重定向到抖音电商营销站（实测 www.douyinec.com）或登录页，
        // 不认这两个地址就要白等 15 秒才报"未出现筛选表单"。
        const login = roleSelect || /douyinec\\.com/.test(location.href) || /登录商家工作台|请重新登录|扫码登录/.test(t) || /\\/login\\//.test(location.href)
        return { ready, roleSelect, login, url: location.href }
      })()`).catch(() => ({ ready: false, roleSelect: false, login: false, url: '' })) as typeof pageState
      if (pageState.login) {
        return error(ERROR_CODES.INTERNAL_ERROR.code, pageState.roleSelect
          ? '抖店达人广场需要先选择商家角色：请在店铺窗口完成角色选择后重试'
          : '抖店达人广场未登录：请在店铺窗口完成商家工作台登录后重试', requestId, { url: pageState.url })
      }
      if (pageState.ready || Date.now() >= readyDeadline) break
      await new Promise(r => setTimeout(r, 500))
    }
    if (!pageState.ready) {
      return error(
        ERROR_CODES.INTERNAL_ERROR.code,
        `抖店达人广场未出现筛选表单（当前地址 ${pageState.url || '未知'}）——可能未登录、停在角色选择页或页面还没加载完，请在店铺窗口确认后重试`,
        requestId,
        { url: pageState.url }
      )
    }
    // 达人类型：微信档案文案 → 抖店 radio 文案映射；未知值按原文尝试（平台改版时仍有机会命中）
    // 文案映射收敛到 shared 单一事实来源（渲染层 chips 同用）
    const FINDER_MAP: Record<string, string> = DOUDIAN_FINDER_MAP
    const applyRadio = async (needle: string): Promise<{ ok: boolean, reason?: string }> => {
      for (let attempt = 0; attempt < 4; attempt++) {
        const raw = await wc.executeJavaScript(`(() => {
          const NEEDLE = ${JSON.stringify(needle)}
          const own = (el) => [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join('').trim()
          const checkedLabel = (() => { const c = [...document.querySelectorAll('input[type=radio]')].find((r) => r.checked); if (!c) return ''; const l = c.closest('label') || c.parentElement; return l ? l.innerText.replace(/\\s+/g, ' ').trim() : '' })()
          if (checkedLabel === NEEDLE) return JSON.stringify({ ok: true, already: true })
          const hits = [...document.querySelectorAll('span,div,label')].filter((x) => { const o = own(x); return o === NEEDLE && x.children.length <= 3 })
          hits.sort((a, b) => own(a).length - own(b).length)
          const hit = hits[0]
          if (!hit) return JSON.stringify({ ok: false, reason: 'NOT_FOUND' })
          const r = hit.getBoundingClientRect()
          if (!(r.width > 0 && r.height > 0)) return JSON.stringify({ ok: false, reason: 'INVISIBLE' })
          ;(hit.closest('label') || hit).click()
          return JSON.stringify({ ok: true, clicked: true })
        })()`).catch(() => JSON.stringify({ ok: false, reason: 'EVAL_FAILED' }))
        const parsed = (() => { try { return JSON.parse(String(raw)) } catch { return { ok: false, reason: 'EVAL_FAILED' } } })() as { ok: boolean, reason?: string, already?: boolean, clicked?: boolean }
        if (parsed.ok) {
          await new Promise(r => setTimeout(r, parsed.clicked ? 800 : 0))
          const after = await wc.executeJavaScript(`(() => {
            const NEEDLE = ${JSON.stringify(needle)}
            const c = [...document.querySelectorAll('input[type=radio]')].find((r) => r.checked)
            if (!c) return JSON.stringify({ selected: false })
            const l = c.closest('label') || c.parentElement
            return JSON.stringify({ selected: l ? l.innerText.replace(/\\s+/g, ' ').trim() === NEEDLE : false })
          })()`).catch(() => '{"selected":false}') as string
          if (JSON.parse(String(after)).selected) return { ok: true }
          continue
        }
        if (parsed.reason === 'NOT_FOUND' || parsed.reason === 'INVISIBLE') { await new Promise(r => setTimeout(r, 800)); continue }
        return { ok: false, reason: parsed.reason === 'EVAL_FAILED' ? '页面脚本执行失败' : parsed.reason }
      }
      return { ok: false, reason: '点击后未确认选中' }
    }
    // 抖店筛选项通用应用：按文案找到元素 → 合成点击（label 容器优先）→ 回读最近的 checkbox 勾选态
    const applyDoudianCheck = async (needle: string): Promise<{ ok: boolean, reason?: string }> => {
      for (let attempt = 0; attempt < 4; attempt++) {
        const raw = await wc.executeJavaScript(`(() => {
          const NEEDLE = ${JSON.stringify(needle)}
          const own = (el) => [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join('').trim()
          const checkedNow = (() => {
            const hits = [...document.querySelectorAll('span,div,label')].filter((x) => own(x) === NEEDLE && x.children.length <= 3)
            hits.sort((a, b) => own(a).length - own(b).length)
            for (const h of hits) { const box = (h.closest('label') && h.closest('label').querySelector('input[type=checkbox]')) || (h.parentElement && h.parentElement.querySelector('input[type=checkbox]')); if (box) return box.checked }
            return null
          })()
          if (checkedNow === true) return JSON.stringify({ ok: true, already: true })
          const hits = [...document.querySelectorAll('span,div,label')].filter((x) => own(x) === NEEDLE && x.children.length <= 3)
          hits.sort((a, b) => own(a).length - own(b).length)
          const hit = hits[0]
          if (!hit) return JSON.stringify({ ok: false, reason: 'NOT_FOUND' })
          const r = hit.getBoundingClientRect()
          if (!(r.width > 0 && r.height > 0)) return JSON.stringify({ ok: false, reason: 'INVISIBLE' })
          ;(hit.closest('label') || hit.parentElement || hit).click()
          return JSON.stringify({ ok: true, clicked: true })
        })()`).catch(() => JSON.stringify({ ok: false, reason: 'EVAL_FAILED' }))
        const parsed = (() => { try { return JSON.parse(String(raw)) } catch { return { ok: false, reason: 'EVAL_FAILED' } } })() as { ok: boolean, reason?: string, already?: boolean, clicked?: boolean }
        if (parsed.ok) {
          await new Promise(r => setTimeout(r, parsed.clicked ? 800 : 0))
          const state = await wc.executeJavaScript(`(() => {
            const NEEDLE = ${JSON.stringify(needle)}
            const own = (el) => [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join('').trim()
            const hits = [...document.querySelectorAll('span,div,label')].filter((x) => own(x) === NEEDLE && x.children.length <= 3)
            hits.sort((a, b) => own(a).length - own(b).length)
            for (const h of hits) { const box = (h.closest('label') && h.closest('label').querySelector('input[type=checkbox]')) || (h.parentElement && h.parentElement.querySelector('input[type=checkbox]')); if (box) return JSON.stringify({ found: true, checked: box.checked }) }
            return JSON.stringify({ found: false, checked: false })
          })()`).catch(() => '{"found":false,"checked":false}') as string
          const s = JSON.parse(String(state)) as { found: boolean, checked: boolean }
          if (s.checked) return { ok: true }
          if (!s.found) return { ok: false, reason: '选项中找不到该文案（平台可能改版）' }
          continue
        }
        if (parsed.reason === 'NOT_FOUND' || parsed.reason === 'INVISIBLE') { await new Promise(r => setTimeout(r, 800)); continue }
        return { ok: false, reason: parsed.reason === 'EVAL_FAILED' ? '页面脚本执行失败' : parsed.reason }
      }
      return { ok: false, reason: '点击后未确认选中' }
    }
    const typeNeedle = input.finderType ? (FINDER_MAP[input.finderType] || input.finderType) : ''
    const typeRes = typeNeedle ? await applyRadio(typeNeedle) : { ok: true }
    const catRes: Array<{ name: string, ok: boolean, reason?: string }> = []
    for (const c of (input.categories || [])) catRes.push({ name: c, ...(await applyDoudianCheck(c)) })
    const salesRes: Array<{ name: string, ok: boolean, reason?: string }> = []
    for (const t of (input.salesTiers || [])) salesRes.push({ name: t, ...(await applyDoudianCheck(t)) })
    const otherRes: Array<{ name: string, ok: boolean, reason?: string }> = []
    for (const f of (input.otherFilters || [])) otherRes.push({ name: f, ...(await applyDoudianCheck(f)) })
    // 搜索提交（列表只在搜索后渲染——实测 2026-10-21）。
    // 实测「搜索」是 SPAN 而非 button（探针19），所以不限标签，只要可见文本精确命中即可点。
    const searchRes = await (async (): Promise<{ ok: boolean, reason?: string }> => {
      for (let attempt = 0; attempt < 3; attempt++) {
        const clicked = await wc.executeJavaScript(`(() => {
          const own = (el) => [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join('').trim()
          const btn = [...document.querySelectorAll('button,span,div,[role=button]')].find((b) => own(b) === '搜索')
          if (!btn) return JSON.stringify({ ok: false, reason: 'NOT_FOUND' })
          const r = btn.getBoundingClientRect()
          if (!(r.width > 0 && r.height > 0)) return JSON.stringify({ ok: false, reason: 'INVISIBLE' })
          btn.click()
          return JSON.stringify({ ok: true })
        })()`).catch(() => '{"ok":false}')
        if (JSON.parse(String(clicked)).ok) return { ok: true }
        await new Promise(r => setTimeout(r, 800))
      }
      return { ok: false, reason: '找不到「搜索」按钮（平台可能改版）' }
    })()
    // 等列表渲染：出现「在线沟通」/「加入达人库」卡片操作（实测列表卡片真实按钮）
    let listReady = false
    const listDeadline = Date.now() + 12000
    while (Date.now() < listDeadline) {
      listReady = await wc.executeJavaScript(`(() => {
        const own = (el) => [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join('').trim()
        for (const el of document.querySelectorAll('button,span,div')) {
          if (own(el) !== '在线沟通') continue
          const r = el.getBoundingClientRect()
          if (r.width > 0 && r.height > 0) return true
        }
        return false
      })()`).catch(() => false)
      if (listReady) break
      await new Promise(r => setTimeout(r, 600))
    }
    // 候选预览读取（实测：卡片 = 同时含「加入达人库」与「在线沟通」的最小容器；昵称是第一行文本）
    const candidatesRaw = await wc.executeJavaScript(`(() => {
      const own = (el) => [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join('').trim()
      const anchors = [...document.querySelectorAll('button,span,div')].filter((el) => own(el) === '在线沟通')
      const seen = new Set()
      const out = []
      let disabledCount = 0
      for (const a of anchors) {
        /**
         * 禁用态「在线沟通」不是可邀约候选：旧预览把它算进去，会显示"候选 15 位"，
         * 实际运行第 2 步就会跳过这些行。预览只统计当前可沟通的人，另给一个 disabled 计数说明。
         */
        if (a.disabled === true || a.getAttribute('aria-disabled') === 'true' || a.closest('[class*="disabled"]')) {
          disabledCount += 1
          continue
        }
        let card = a
        for (let i = 0; i < 8 && card; i++, card = card.parentElement) {
          const t = card.innerText || ''
          if (t.includes('加入达人库') && t.length > 60) break
        }
        if (!card || seen.has(card)) continue
        seen.add(card)
        const lines = (card.innerText || '').split('\\n').map((s) => s.trim())
          .filter(Boolean)
          // 卡片操作按钮不是达人信息：预览里去掉，避免"昵称 / 加入达人库 / 在线沟通"挤成一串。
          .filter((line) => !/^(加入达人库|在线沟通|继续沟通|详情)$/.test(line))
        if (!lines.length) continue
        out.push({ nickname: lines[0].slice(0, 40), summary: lines.slice(1).join(' / ').slice(0, 160) })
        if (out.length >= 20) break
      }
      return JSON.stringify({ list: out, disabled: disabledCount })
    })()`).catch(() => '{"list":[],"disabled":0}') as string
    let candidates: Array<{ nickname: string, summary: string }> = []
    let disabledCandidates = 0
    try {
      const parsed = JSON.parse(String(candidatesRaw)) as Array<{ nickname: string, summary: string }> | { list?: Array<{ nickname: string, summary: string }>, disabled?: number }
      if (Array.isArray(parsed)) candidates = parsed
      else {
        candidates = parsed?.list || []
        disabledCandidates = Math.max(0, Number(parsed?.disabled) || 0)
      }
    } catch { candidates = [] }
    const allOk = typeRes.ok && catRes.every(x => x.ok) && salesRes.every(x => x.ok) && otherRes.every(x => x.ok) && searchRes.ok
    // 列表就绪即达成目的：radio 切换可能自动触发列表刷新（实测点击 radio 后无需点搜索列表就出现），
    // 「找不到搜索按钮」在列表已就绪时不算失败，否则 applied 会被误标 false。
    const listOk = searchRes.ok || listReady
    return success({
      tabId,
      applied: allOk && listOk && listReady,
      // 语义沿用微信分支的"可见候选数"：抖店没有「详情」入口，用列表卡片数
      detailLinks: candidates.length,
      finderType: { name: input.finderType || '', ...typeRes },
      categories: catRes,
      salesTiers: salesRes,
      otherFilters: otherRes,
      search: searchRes,
      listReady,
      candidates,
      /** 当前屏里「在线沟通」是禁用态、没有计入 candidates 的人数（如实转述，不当候选） */
      disabledCandidates
    }, requestId)
  }

  handle(IPC_CHANNELS.BROWSER_PREPARE_INVITE_SQUARE, async (_event: IpcMainInvokeEvent, input: {
    storeId: string, url: string, finderType?: string, categories?: string[], salesTiers?: string[], otherFilters?: string[],
    loadCategoryTree?: boolean
  }): Promise<IPCResult> => {
    const requestId = generateRequestId()
    const parsed = browserInviteSquareSchema.safeParse(input)
    if (!parsed.success) return error(ERROR_CODES.INVALID_ARGUMENT.code, '达人广场参数不合法', requestId)
    input = parsed.data
    try {
      const tabId = WindowManager.getActiveTabId(input.storeId)
      if (!tabId) return error(ERROR_CODES.INTERNAL_ERROR.code, '店铺没有当前标签页', requestId)
      // 页面句柄要等 guest 注册：店铺刚打开/渲染层刚重载时标签页存在但 webview 还没挂上，
      // 这时既不能当成"已关闭"（BROWSER_CLOSED），也不能静默跳过——等待或如实报未就绪。
      const wc = await WindowManager.waitForTabWebContents(input.storeId, tabId)
      WindowManager.activateTab(input.storeId, tabId)
      // input.url 来自渲染层，同样过协议白名单（与 navigateTab 一致）
      let safeUrl: string
      try {
        safeUrl = WindowManager.assertNavigableUrl(String(input.url))
      } catch (err: any) {
        return error(ERROR_CODES.NAVIGATION_BLOCKED.code, ERROR_CODES.NAVIGATION_BLOCKED.message, requestId)
      }
      await wc.loadURL(safeUrl)
      await new Promise(r => setTimeout(r, 2000))
      // 平台分支：抖店达人广场的真实结构与微信完全不同（筛选表单页 + 搜索后出列表 +
      // radio 文案不同 + 卡片无「详情」入口，实测 2026-10-21），走专属流程
      if (/buyin\.jinritemai\.com/.test(safeUrl)) {
        return prepareDoudianSquare(wc, tabId, input)
      }
      if (input.loadCategoryTree) {
        const pageState = await wc.executeJavaScript(`(() => {
          const text = String(document.body ? document.body.innerText : '')
          const login = /请选择您要登录的角色|登录商家工作台|账号未登录|请重新登录/.test(text) ||
            /roles-select|\\/login\\//.test(location.href)
          return { ok: !login, url: location.href }
        })()`) as { ok: boolean, url: string }
        if (!pageState.ok) {
          return error(
            ERROR_CODES.INTERNAL_ERROR.code,
            '抖店达人广场未登录：请在店铺窗口打开达人广场并完成商家工作台登录后重试',
            requestId,
            { url: pageState.url }
          )
        }
        const raw = await wc.executeJavaScript(`(async () => {
          const pathname = location.pathname || ''
          const currentPrefix = pathname.startsWith('/ffa/buyin') ? '/ffa/buyin' : ''
          const prefixes = [...new Set([currentPrefix, '/ffa/buyin', ''])]
          const suffixes = [
            '/square_doudian_pc_api/square/filter',
            '/square_pc_api/square/filter'
          ]
          const attempts = []
          for (const prefix of prefixes) {
            for (const suffix of suffixes) {
              const url = prefix + suffix + '?type=1&req_scene=1'
              try {
                const res = await fetch(url, {
                  method: 'GET',
                  credentials: 'include',
                  headers: { accept: 'application/json, text/plain, */*' }
                })
                const text = await res.text()
                let json = null
                try { json = JSON.parse(text) } catch { /* 非 JSON 多为登录/风控页，继续换入口 */ }
                attempts.push({ url, status: res.status, json, text: json ? '' : text.slice(0, 180) })
                if (json && json.code === 0) return { ok: true, attempts }
              } catch (err) {
                attempts.push({ url, error: String(err && err.message || err) })
              }
            }
          }
          return { ok: false, attempts }
        })()`) as { ok: boolean, attempts: any[] }
        if (!raw.ok) {
          const detail = raw.attempts?.map(a => `${a.url}: ${a.status || a.error || '非 JSON'}`).join('；') || '无响应'
          return error(ERROR_CODES.INTERNAL_ERROR.code, `读取抖店类目失败：${detail}`, requestId)
        }
        const payload = raw.attempts.find(a => a.json?.code === 0)?.json
        const categoryTree = normalizeDouyinCategoryTree(payload)
        if (!categoryTree.length) {
          return error(ERROR_CODES.INTERNAL_ERROR.code, '抖店筛选接口已返回，但未找到「主推类目」三级数据', requestId)
        }
        return success({ tabId, categoryTree }, requestId)
      }
      // 登录态检测：微信会话很短（实测数十分钟），过期时页面只渲染「登录超时，请重新登录」，
      // 此时筛选根本无从点起。必须明确报"登录已过期"，否则用户看到的是"筛选没生效"。
      const loginExpired = await wc.executeJavaScript(
        `(() => { const t = String(document.body ? document.body.innerText : ''); return /登录超时|请重新\\s*登录|扫码进入我的小店/.test(t) })()`
      ).catch(() => false)
      if (loginExpired) {
        return error(ERROR_CODES.INTERNAL_ERROR.code, '微信小店登录已过期：请在店铺窗口打开 store.weixin.qq.com 扫码重新登录后再试', requestId)
      }
      // 就绪等待：广场是 micro-app 微应用，导航回来那一刻外壳先到、**微应用还没挂载**。
      // 此时点筛选项会被丢弃（实测「直播带货者」三次重试都落在挂载前，类目却因为排在后面反而成功——
      // 表现成"类型没选上、类目选上了"）。等到列表真的渲染出来（出现「详情」链接）再动手。
      const readyExpr = `(() => {
        const out = []
        const walk = (root) => { for (const el of root.querySelectorAll('*')) { out.push(el); if (el.shadowRoot) walk(el.shadowRoot) } }
        walk(document)
        const own = el => [...el.childNodes].filter(n => n.nodeType === 3).map(n => n.textContent).join('').trim()
        for (const el of out) {
          if (own(el) !== '详情') continue
          const r = el.getBoundingClientRect()
          if (r.width > 0 && r.height > 0) return true
        }
        return false
      })()`
      const readyDeadline = Date.now() + 25000
      for (;;) {
        const ready = await wc.executeJavaScript(readyExpr).catch(() => false)
        if (ready) break
        if (Date.now() >= readyDeadline) break // 超时也继续：后续每步都会如实报"找不到/没选中"
        await new Promise(r => setTimeout(r, 500))
      }
      // 微应用（micro-app ShadowRoot）不吃合成 click：先定位元素坐标，再发**受信任鼠标事件**
      // （与微信表单必须 typeText 同理；实测合成 click 后筛选项勾选状态不变）
      // 注意：needle 必须注入进脚本字符串——直接引用会抛 ReferenceError，
      // 被 catch 成 null 后表现为"永远定位不到"（实测踩过）。
      //
      // 返回一个**未被遮挡**的可点坐标：窗口较窄时页面布局会重叠（实测 776px 宽下
      // 「美妆护肤」整块被另一个筛选块压住），按元素中心点会点在浮层上、勾选永不生效。
      // 因此在元素矩形内取多个采样点，用 elementFromPoint（穿 ShadowRoot）确认命中的
      // 是目标自身/其后代/同一 label，命中即用；全被遮挡则如实报告遮挡者。
      const locatePoint = (needle: string) => wc.executeJavaScript(`(() => {
        const NEEDLE = ${JSON.stringify(needle)}
        const out = []
        const walk = (root) => { for (const el of root.querySelectorAll('*')) { out.push(el); if (el.shadowRoot) walk(el.shadowRoot) } }
        walk(document)
        const own = el => [...el.childNodes].filter(n => n.nodeType === 3).map(n => n.textContent).join('').trim()
        const deepAt = (x, y) => { let el = document.elementFromPoint(x, y); while (el && el.shadowRoot) { const inner = el.shadowRoot.elementFromPoint(x, y); if (!inner || inner === el) break; el = inner } return el }
        for (const el of out) {
          if (own(el) !== NEEDLE) continue
          const r = el.getBoundingClientRect()
          if (!(r.width > 0 && r.height > 0)) continue
          const cs = getComputedStyle(el)
          if (cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0') continue
          const labelEl = el.closest('label') || el.parentElement || el
          const xs = [0.12, 0.3, 0.5, 0.7, 0.88].map(f => Math.round(r.left + r.width * f))
          const ys = [0.5, 0.25, 0.75].map(f => Math.round(r.top + r.height * f))
          for (const x of xs) {
            for (const y of ys) {
              const hit = deepAt(x, y)
              if (hit && (hit === el || el.contains(hit) || hit.contains(el) || labelEl.contains(hit) || hit.contains(labelEl))) {
                return JSON.stringify({ ok: true, x, y })
              }
            }
          }
          const blocker = deepAt(Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2))
          return JSON.stringify({ ok: false, coveredBy: blocker ? blocker.tagName + '.' + String(blocker.className || '').slice(0, 40) : 'unknown' })
        }
        return JSON.stringify({ ok: false, missing: true })
      })()`) as Promise<string>
      const realClick = (x: number, y: number) => {
        wc.sendInputEvent({ type: 'mouseMove', x, y })
        wc.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 })
        wc.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 })
      }
      // 点完必须回读"是否真的选中"：真实页面点一下可能被遮挡/重排/自定义控件吃掉，
      // 不校验就会把"点过了"当成"筛上了"（实测 美妆护肤 点了没选上）。
      // 选中判定：最近 label 的 input.checked，或元素/父/祖父 class 带
      // on|active|current|checked|selected（微信类型页签的选中态是父 LI 的 nav_current）。
      //
      // 注意：**同一段文案在页面上会出现多次**（页签本身 + 表格行里的类目文本 + 筛选摘要），
      // 只看第一个匹配元素会误判（实测「直播带货者」页签明明已选中，却因为先命中别处而报未选上）。
      // 因此遍历**所有可见匹配元素**，任一呈现选中态即算选中。
      const stateOf = (needle: string) => wc.executeJavaScript(`(() => {
        const NEEDLE = ${JSON.stringify(needle)}
        const out = []
        const walk = (root) => { for (const el of root.querySelectorAll('*')) { out.push(el); if (el.shadowRoot) walk(el.shadowRoot) } }
        walk(document)
        const own = el => [...el.childNodes].filter(n => n.nodeType === 3).map(n => n.textContent).join('').trim()
        const RE = /(^|[\\s_-])(on|active|current|checked|selected)([\\s_-]|$)/i
        let found = false
        for (const el of out) {
          if (own(el) !== NEEDLE) continue
          const r = el.getBoundingClientRect()
          if (!(r.width > 0 && r.height > 0)) continue
          const cs = getComputedStyle(el)
          if (cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0') continue
          found = true
          const label = el.closest('label') || null
          const inp = label && label.querySelector('input')
          let on = !!(inp && inp.checked)
          let node = el
          for (let i = 0; i < 3 && node && !on; i++, node = node.parentElement) {
            if (RE.test(String(node.className || ''))) on = true
          }
          if (on) return JSON.stringify({ selected: true, cls: String((label || el).className || '').slice(0, 60) })
        }
        return JSON.stringify({ selected: false, ...(found ? {} : { missing: true }) })
      })()`) as Promise<string>
      /** 点击并按回读结果校验，未选中则重试（最多 4 次）；返回是否**确认选中** */
      const clickAndVerify = async (needle: string): Promise<{ ok: boolean, reason?: string }> => {
        for (let attempt = 0; attempt < 4; attempt++) {
          const st = JSON.parse(await stateOf(needle).catch(() => '{"selected":false}'))
          if (st.selected) return { ok: true }
          const pt = JSON.parse(await locatePoint(needle).catch(() => '{"ok":false}'))
          if (!pt.ok) {
            if (pt.coveredBy) return { ok: false, reason: `被「${pt.coveredBy}」遮挡` }
            // 还没渲染出来（missing）：多等一会儿再试，别把"没挂载"当成"点不动"
            await new Promise(r => setTimeout(r, 900))
            continue
          }
          realClick(pt.x!, pt.y!)
          await new Promise(r => setTimeout(r, 1100))
          const after = JSON.parse(await stateOf(needle).catch(() => '{"selected":false}'))
          if (after.selected) return { ok: true }
        }
        return { ok: false, reason: '点击后未确认选中' }
      }
      const typeRes = input.finderType ? await clickAndVerify(input.finderType) : { ok: true }
      /**
       * 复选框型筛选项（带货类目 / 带货销售总额区间 / 其他筛选）：**页内 click + 回读 checked**。
       *
       * 为什么不用上面的受信任鼠标（2026-10-02 真机实测后改）：
       * 类目行**折叠时只显示第一行**，其余 chip 落在行的盒子之外、被下一行盖住——
       * 受信任鼠标按坐标点会落到别的元素上（实测点「其他」没反应），locatePoint 的
       * elementFromPoint 也不会命中它（会如实报「被遮挡」）。而**合成 click 在折叠态一样生效**
       * （实测：折叠下点「其他」「美妆护肤」，复选框状态真的变了），所以这一类型改用页内点击。
       *
       * 回读是必须的：平台把"筛选生效没有"只表达在控件勾选态上（这一版页面没有「已筛选」摘要），
       * 点了没选上就如实报出来，绝不把"点过了"当成"筛上了"。
       *
       * scopeLabel/climb：把查找限定在这一行里（类目名/短文案在达人卡片与别的下拉里也有同名项）。
       * 行锚点取"自有文本最短"的命中元素再上溯 climb 层——与任务引擎 __scopeRoots 同一套规则。
       */
      /** 回读某项筛选的勾选态（与 applyCheck 同一套范围规则：行锚点自有文本最短 → 上溯 climb 层） */
      const executeCheckState = (target: Electron.WebContents, needle: string, scopeLabel: string, climb: number) => target.executeJavaScript(`(() => {
        const all = []
        const walk = (root) => { for (const el of root.querySelectorAll('*')) { all.push(el); if (el.shadowRoot) walk(el.shadowRoot) } }
        walk(document)
        const own = el => [...el.childNodes].filter(n => n.nodeType === 3).map(n => n.textContent).join('').trim()
        const anchors = all.filter(el => { const o = own(el); return o === ${JSON.stringify(scopeLabel)} || (o.includes(${JSON.stringify(scopeLabel)}) && o.length <= ${JSON.stringify(scopeLabel)}.length + 12) })
        anchors.sort((a, b) => own(a).length - own(b).length)
        let root = anchors[0]
        for (let i = 0; i < ${climb} && root; i++) root = root.parentElement
        if (!root) return JSON.stringify({ found: false, checked: false })
        const pool = [root, ...root.querySelectorAll('*')]
        const cands = pool.filter(el => own(el).includes(${JSON.stringify(needle)}))
        cands.sort((a, b) => own(a).length - own(b).length)
        const hit = cands[0]
        if (!hit) return JSON.stringify({ found: false, checked: false })
        const label = hit.closest('label')
        const inp = (label && label.querySelector('input[type=checkbox]')) || hit.querySelector('input[type=checkbox]')
        return JSON.stringify({ found: true, checked: !!(inp && inp.checked) })
      })()`)

      const applyCheck = async (needle: string, scopeLabel: string, climb: number): Promise<{ ok: boolean, reason?: string }> => {
        for (let attempt = 0; attempt < 4; attempt++) {
          const raw = await wc.executeJavaScript(`(() => {
            const all = []
            const walk = (root) => { for (const el of root.querySelectorAll('*')) { all.push(el); if (el.shadowRoot) walk(el.shadowRoot) } }
            walk(document)
            const own = el => [...el.childNodes].filter(n => n.nodeType === 3).map(n => n.textContent).join('').trim()
            let root = null
            const anchors = all.filter(el => { const o = own(el); return o === ${JSON.stringify(scopeLabel)} || (o.includes(${JSON.stringify(scopeLabel)}) && o.length <= ${JSON.stringify(scopeLabel)}.length + 12) })
            anchors.sort((a, b) => own(a).length - own(b).length)
            if (!anchors.length) return JSON.stringify({ ok: false, reason: 'SCOPE_NOT_FOUND' })
            root = anchors[0]
            for (let i = 0; i < ${climb}; i++) root = root && root.parentElement
            if (!root) return JSON.stringify({ ok: false, reason: 'SCOPE_NOT_FOUND' })
            const pool = [root, ...root.querySelectorAll('*')]
            const cands = pool.filter(el => own(el).includes(${JSON.stringify(needle)}))
            if (!cands.length) return JSON.stringify({ ok: false, reason: 'NOT_FOUND' })
            cands.sort((a, b) => own(a).length - own(b).length)
            const hit = cands[0]
            const label = hit.closest('label')
            const inp = (label && label.querySelector('input[type=checkbox]')) || hit.querySelector('input[type=checkbox]')
            if (!inp) return JSON.stringify({ ok: false, reason: 'NO_CHECKBOX' })
            if (inp.checked) return JSON.stringify({ ok: true, already: true })
            ;(hit.closest('label') || hit).click()
            return JSON.stringify({ ok: true, clicked: true })
          })()`).catch(() => JSON.stringify({ ok: false, reason: 'EVAL_FAILED' }))
          const parsed = (() => { try { return JSON.parse(String(raw)) } catch { return { ok: false, reason: 'EVAL_FAILED' } } })() as { ok: boolean, reason?: string, already?: boolean, clicked?: boolean }
          if (parsed.ok) {
            await new Promise(r => setTimeout(r, parsed.clicked ? 900 : 0))
            const state = JSON.parse(await executeCheckState(wc, needle, scopeLabel, climb).catch(() => '{"checked":false}')) as { checked: boolean, found?: boolean }
            if (state.checked) return { ok: true }
            if (!state.found) return { ok: false, reason: '选项中找不到该文案（平台可能改版）' }
            continue
          }
          if (parsed.reason === 'SCOPE_NOT_FOUND') {
            // 筛选区还没渲染出来：多等一会儿再试，别把"没挂载"当成"点不动"
            await new Promise(r => setTimeout(r, 900))
            continue
          }
          if (parsed.reason === 'NOT_FOUND') {
            await new Promise(r => setTimeout(r, 700))
            continue
          }
          return { ok: false, reason: parsed.reason === 'NO_CHECKBOX' ? '该筛选项不是复选框（平台改版）' : '页面脚本执行失败' }
        }
        return { ok: false, reason: '点击后未确认选中' }
      }
      const catRes: Array<{ name: string, ok: boolean, reason?: string }> = []
      for (const c of (input.categories || [])) catRes.push({ name: c, ...(await applyCheck(c, '带货类目', 2)) })
      const salesRes: Array<{ name: string, ok: boolean, reason?: string }> = []
      for (const t of (input.salesTiers || [])) salesRes.push({ name: t, ...(await applyCheck(t, '带货销售总额', 1)) })
      const otherRes: Array<{ name: string, ok: boolean, reason?: string }> = []
      for (const f of (input.otherFilters || [])) otherRes.push({ name: f, ...(await applyCheck(f, '其他筛选', 2)) })
      const allOk = typeRes.ok && catRes.every(x => x.ok) && salesRes.every(x => x.ok) && otherRes.every(x => x.ok)
      /**
       * 跑前自检（2026-10-03 加）：顺带回报**列表里可见的「详情」条数**。
       *
       * 为什么：这条流程里"点「详情」挑人"是入口，如果列表没渲染出来（微应用没挂载、
       * 平台改版把「详情」换成别的文案、或登录态刚过期），用户点「开始邀约」后会在
       * 第 1 轮第 3~5 步才以 TASK_SELECTOR_CHANGED 失败——那时已经在页面上折腾半天了。
       * 在这里数一次、如实回给面板，就能在开跑前说清"平台可能改版/页面没就绪"。
       */
      const detailLinks = await wc.executeJavaScript(`(() => {
        const out = []
        const walk = (root) => { for (const el of root.querySelectorAll('*')) { out.push(el); if (el.shadowRoot) walk(el.shadowRoot) } }
        walk(document)
        const own = el => [...el.childNodes].filter(n => n.nodeType === 3).map(n => n.textContent).join('').trim()
        let n = 0
        for (const el of out) {
          if (own(el) !== '详情') continue
          const r = el.getBoundingClientRect()
          if (r.width > 0 && r.height > 0) n++
        }
        return n
      })()`).catch(() => 0) as number
      return success({ tabId, applied: allOk, detailLinks, finderType: { name: input.finderType || '', ...typeRes }, categories: catRes, salesTiers: salesRes, otherFilters: otherRes }, requestId)
    } catch (err: any) {
      return error(ERROR_CODES.INTERNAL_ERROR.code, err.message, requestId)
    }
  })

  // browser:clearData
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
      // worker 页（邀约后台页）对渲染层不可见——这里是与 emitTabs/browser:state 同口径的
      // 第四个出口，漏过滤会让渲染层拿到 tabId 再借 tab:close/navigate 伤害后台任务
      const tabs = WindowManager.getStoreTabs(parsed.data.storeId).filter(t => t.worker !== true).map(t => ({
        id: t.id, url: t.url, title: t.title, isPinned: t.isPinned, orderIndex: t.orderIndex,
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
            id: t.id, url: t.url, title: t.title, isPinned: t.isPinned, orderIndex: t.orderIndex,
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
      writeAudit('browser.partition.clean', 'success', { requestId: JSON.stringify({ storeId: storeId.slice(0, 8) }) })
      const result = await cleanStorePartition(storeId)
      return success(result, requestId)
    } catch (e) { return ipcErrFromUnknown(e, requestId, { fallback: '分区清理失败' }) }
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
      WindowManager.tabNavigationControl(parsed.data.storeId, parsed.data.tabId, parsed.data.action)
      return success({ success: true }, requestId)
    } catch (err: any) {
      return browserError(err, requestId)
    }
  })
}

/**
 * 浏览器核心：店铺页面开关/显示、标签页与 guest 生命周期、标签栏事件与持久化、
 * 右键菜单与快捷键、页面导航、元素拾取与独立窗口
 * （2026-10-19 P1 重构：由 window-manager.ts 等价搬迁，实现逐字保留）。
 *
 * 为什么"店铺页面开关"和"标签页生命周期"在同一个模块：两者互相调用
 * （关店要关标签页 closeStoreBrowser → closeTab/closeTabs；切标签要触发店铺级节流与回收
 * activateTab → applyStoreBackgroundThrottling/scheduleStoreReap），拆开会形成模块环，
 * 因此保持内聚；跨模块复用的原语都下沉到了 window-state.ts。
 */

import { BrowserWindow, Menu, clipboard, webContents } from 'electron'
import { getSession, waitForSessionReady } from './shop-session-manager'
import { StorePageLeases } from './page-lease'
import { registerFingerprintTarget, setFingerprintTargetActive, unregisterFingerprintTarget, waitForFingerprintReady } from './fingerprint-injector'
import { buildStoreContextMenu, runStoreMenuAction, toStoreMenuInput, toElectronMenuTemplate } from './store-context-menu'
import type { StoreContextMenuParams, StoreMenuDeps } from './store-context-menu'
import { buildElementProbeScript, formatElementProbe } from './element-probe'
import { printTab, savePdfFromWebContents, saveTabPdf } from './tab-print'
import { recordVisit, updateHistoryTitle } from '../services/browsing-history'
import type { ElementProbeResult } from './element-probe'
import { buildElementPickerScript, describePickResult } from './element-picker'
import type { ElementPickResult, PickMode } from './element-picker'
import { getDatabase } from '../db/database'
import { getStore, updateStoreStatus, updateStoreLastActive } from '../stores/store-manager'
import { onStoreStatusChanged } from '../stores/store-status-bus'
import { StoreStatus } from '@shared/enums/store-status'
import { clampTabKeepAliveLimit, clampWarmStoreLimit, TAB_KEEP_ALIVE_LIMITS } from '@shared/browser-tools'
import { assertNavigableUrl } from '@shared/navigation'
import { EVENT_CHANNELS } from '@shared/contracts/ipc'
import { classifyLoadFailure, formatViewUrl, isProxyLoadFailure } from '@shared/view-state'
import { logMain } from '../services/logger'
import { isStoreDownloadActive } from './download-manager'
import { planTabClose } from './tab-close-plan'
import { selectKeepAliveTabIds } from './tab-keep-alive'
import { restoreTabsFromRows } from './tab-restore'
import { applyStoreIsolationPolicies } from './isolation'
import { peekClosedTab, popClosedTab, pushClosedTab, shouldRememberClosedTab } from './closed-tab-stack'
import type { ClosedTabEntry } from './closed-tab-stack'
import {
  destroyBackgroundPageTab,
  forgetBackgroundPages,
  hasBackgroundPages,
  setBackgroundPageLifecycleHook
} from './background-page'
import { STORE_COLD_SLEEP_AFTER_MS, STORE_REAP_BLOCK_RETRY_MS, STORE_WARM_CACHE_LIMIT, TAB_RELOAD_MIN_INTERVAL_MS, browserStates, clearStoreReapTimer, describeBeforeInput, generateTabId, getCurrentStoreWebContents, getStandaloneWindowCount, guestTabs, guestWaiters, inPageSaveAt, inPageSaveTimers, isAllowedPageNavigation, logInputDiagnostic, notifyGuestWaiters, pageLeases, pendingGuestCloseTimers, setStoreLifecycleBlockInternal, standaloneWindows, storeLifecycle, storeLifecycleBlocks, storeOpenListeners, storeReapTimers, tabKey, tabReloadGuard, taskAwakeStores } from './window-state'
import type { Tab, ViewportBounds, StoreLifecycleBlockReason, BrowserState } from './window-state'

export let hostWindow: BrowserWindow | null = null
export let displayedStoreId: string | null = null
let viewport: ViewportBounds = { x: 0, y: 0, width: 0, height: 0 }
/**
 * 每家店最近关闭的标签页（栈顶 = 最近关的）。
 * 不落库：恢复是"这一次操作关错了"的撤销，跨重启保留旧 URL 反而容易在登录态变化后
 * 打开一堆过期页面；店铺重开后仍可从栈里恢复本次会话关掉的页面。
 */
const closedTabsByStore = new Map<string, ClosedTabEntry[]>()
export function storeLifecycleBlockReasons(storeId: string): string[] {
  const reasons = new Set<string>(storeLifecycleBlocks.get(storeId)?.keys() || [])
  if (taskAwakeStores.has(storeId)) reasons.add('task')
  if (pageLeases.isBorrowed(storeId)) reasons.add('page-lease')
  if (getCollectionTabId(storeId)) reasons.add('collection')
  if (hasBackgroundPages(storeId)) reasons.add('background-page')
  if (isStoreDownloadActive(storeId)) reasons.add('download')
  if (getStandaloneWindowCount(storeId) > 0) reasons.add('standalone-window')
  return Array.from(reasons).sort()
}

function isStoreLifecycleBlocked(storeId: string): boolean {
  return storeLifecycleBlockReasons(storeId).length > 0
}

/** 离开店铺后的"稍后再关"定时器（店铺被任务占用时用） */
const idleCloseTimers = new Map<string, ReturnType<typeof setInterval>>()

function clearIdleCloseTimer(storeId: string): void {
  const timer = idleCloseTimers.get(storeId)
  if (timer) {
    clearInterval(timer)
    idleCloseTimers.delete(storeId)
  }
}

/**
 * 用户切到别的店铺后，把刚才那家关干净（2026-10-16 用户要求：离开就关、回来是干净的）。
 *
 * 两条边界：
 *   ① **不打断正在用它的东西**：采集任务、采集专用页、下载、独立窗口都会在
 *      storeLifecycleBlockReasons 里留下理由——有理由就先不关，每 5 秒回看一眼，
 *      等它自己空下来再关（最多等 10 分钟，超时交给既有 reap 机制，绝不强杀任务）。
 *   ② 用户又切回来了（displayedStoreId 变回它）→ 立刻放弃关闭，别把用户正在看的页面关掉。
 */
function closeStoreWhenIdle(storeId: string): void {
  if (!browserStates.has(storeId) || displayedStoreId === storeId) return
  clearIdleCloseTimer(storeId)
  if (!isStoreLifecycleBlocked(storeId)) {
    closeStoreBrowser(storeId)
    return
  }
  const deadline = Date.now() + 10 * 60 * 1000
  const timer = setInterval(() => {
    if (!browserStates.has(storeId) || displayedStoreId === storeId) return clearIdleCloseTimer(storeId)
    if (isStoreLifecycleBlocked(storeId)) {
      // 还在被任务用着：继续等；超时就不再自己关，交回既有 reap 机制
      if (Date.now() >= deadline) clearIdleCloseTimer(storeId)
      return
    }
    clearIdleCloseTimer(storeId)
    closeStoreBrowser(storeId)
  }, 5000)
  if (typeof (timer as any).unref === 'function') (timer as any).unref()
  idleCloseTimers.set(storeId, timer)
}

/**
 * 后台温缓存店铺数上限（2026-11-08 起可在设置中心调整，默认 1 家）。
 * 调大 = 切店更快，但每家常驻 ~150MB；调小 = 更快释放内存。
 */
let storeWarmCacheLimit: number = STORE_WARM_CACHE_LIMIT

/** 同店标签页保活数（含活动页，默认 3）：只在当前显示店铺上额外挂后台标签。 */
let tabKeepAliveLimit: number = TAB_KEEP_ALIVE_LIMITS.defaultValue

export function getTabKeepAliveLimit(): number {
  return tabKeepAliveLimit
}

/** 写入新上限并立即重算各店 keepAlive（渲染层据此挂载/卸载后台 webview）。 */
export function setTabKeepAliveLimit(limit: unknown): number {
  const next = clampTabKeepAliveLimit(limit)
  if (next === tabKeepAliveLimit) return next
  tabKeepAliveLimit = next
  logMain('info', `[browser] 同店标签页保活数调整为 ${next} 个/店`)
  for (const storeId of browserStates.keys()) emitTabs(storeId)
  return next
}

export function getStoreWarmCacheLimit(): number {
  return storeWarmCacheLimit
}

/** 写入新上限并立即重排回收队列；返回真正生效的值（越界由 clamp 收口）。 */
export function setStoreWarmCacheLimit(limit: unknown): number {
  const next = clampWarmStoreLimit(limit)
  if (next === storeWarmCacheLimit) return next
  storeWarmCacheLimit = next
  logMain('info', `[browser] 后台保活店铺数调整为 ${next} 家`)
  // 调小：超出的店铺要从"温"降级，进入冷休眠倒计时；
  // 调大：本来快被回收的店铺重新纳入温缓存，必须重新调度一次。
  scheduleAllStoreReaps()
  return next
}

function getWarmStoreIdsForReap(): Set<string> {
  return new Set(storeLifecycle.getWarmStoreIds(displayedStoreId, storeWarmCacheLimit))
}

function scheduleStoreReap(storeId: string): void {
  clearStoreReapTimer(storeId)
  if (!browserStates.has(storeId) || displayedStoreId === storeId) return

  const record = storeLifecycle.get(storeId)
  if (!record) return
  if (getWarmStoreIdsForReap().has(storeId)) return
  const delay = Math.max(0, record.lastUsedAt + STORE_COLD_SLEEP_AFTER_MS - Date.now())
  const timer = setTimeout(() => {
    storeReapTimers.delete(storeId)
    reapStoreIfEligible(storeId)
  }, Math.max(1, delay))
  if (typeof (timer as any).unref === 'function') (timer as any).unref()
  storeReapTimers.set(storeId, timer)
}

function scheduleAllStoreReaps(): void {
  for (const storeId of browserStates.keys()) scheduleStoreReap(storeId)
}

function reapStoreIfEligible(storeId: string): void {
  if (!browserStates.has(storeId) || displayedStoreId === storeId) return
  if (getWarmStoreIdsForReap().has(storeId)) return
  if (!storeLifecycle.isIdle(storeId, Date.now(), STORE_COLD_SLEEP_AFTER_MS)) {
    scheduleStoreReap(storeId)
    return
  }
  if (isStoreLifecycleBlocked(storeId)) {
    // 阻塞解除时 setStoreTaskActivity/setStoreLifecycleBlock/租约归还会重新调度；
    // 这里保留一个低频兜底，防止第三方生命周期标记没有走解除回调导致永久常驻。
    const timer = setTimeout(() => {
      storeReapTimers.delete(storeId)
      reapStoreIfEligible(storeId)
    }, STORE_REAP_BLOCK_RETRY_MS)
    if (typeof (timer as any).unref === 'function') (timer as any).unref()
    storeReapTimers.set(storeId, timer)
    return
  }
  try {
    closeStoreBrowser(storeId)
    logMain('info', `[browser] 店铺冷休眠完成 store=${storeId} idleMs>=${STORE_COLD_SLEEP_AFTER_MS}`)
  } catch (error) {
    logMain('warn', `[browser] 店铺冷休眠失败 store=${storeId}: ${String((error as Error)?.message || error).slice(0, 180)}`)
    scheduleStoreReap(storeId)
  }
}

function applyBackgroundThrottling(tab: Tab): void {
  const wc = tab.webContents
  if (!wc || wc.isDestroyed()) return
  // 后台工作页永远不节流：它本来就是隐藏窗口，节流会让平台的弹层/rAF 停摆。
  if (tab.worker === true) {
    try { wc.setBackgroundThrottling(false) } catch { /* 页面正在销毁 */ }
    return
  }
  const state = browserStates.get(tab.storeId)
  const isActiveVisibleTab = displayedStoreId === tab.storeId && state?.activeTabId === tab.id
  const shouldThrottle = !isActiveVisibleTab && !taskAwakeStores.has(tab.storeId)
  try { wc.setBackgroundThrottling(shouldThrottle) } catch { /* 页面正在销毁 */ }
}

function applyStoreBackgroundThrottling(storeId: string): void {
  const state = browserStates.get(storeId)
  if (!state) return
  for (const tab of state.tabs.values()) applyBackgroundThrottling(tab)
}

/** 任务引擎调用：后台任务期间暂不节流该店铺页面。 */
export function setStoreTaskActivity(storeId: string, active: boolean): void {
  if (active) taskAwakeStores.add(storeId)
  else taskAwakeStores.delete(storeId)
  // 任务结束也算一次后台使用：给页面一个完整冷休眠窗口，避免刚写完结果就被回收。
  if (browserStates.has(storeId)) storeLifecycle.used(storeId, 'background')
  applyStoreBackgroundThrottling(storeId)
  scheduleAllStoreReaps()
}

/**
 * 供需要长时间占用页面的主进程服务使用（例如上传/详情采集）。
 * 这是显式生命周期门禁，不把页面内部状态或任意 DOM 活动猜成“正在使用”。
 */
export function setStoreLifecycleBlock(
  storeId: string,
  reason: StoreLifecycleBlockReason,
  active: boolean
): void {
  setStoreLifecycleBlockInternal(storeId, reason, active)
  if (active && browserStates.has(storeId)) storeLifecycle.used(storeId, 'background')
  scheduleAllStoreReaps()
}

// 店铺状态由 Main 统一计算，Renderer 只接收安全的 storeId/status 摘要。
// 部分纯适配器单测会替换 store-manager 模块，只提供 CRUD 方法；兼容该最小 mock。
if (typeof onStoreStatusChanged === 'function') {
  onStoreStatusChanged((storeId, status) => {
    emit(EVENT_CHANNELS.STORE_STATUS_CHANGED, { storeId, status })
  })
}

/**
 * 打开/关闭店铺浏览器只说明"窗口开没开"，**不是**登录证据。
 *
 * 登录结论只由平台适配器给出（`platform-login-service.storeStatusForLoginResult`）：
 * 明确证据 → `online` / `needs_login`；拿不到证据 → **不改状态**。
 * 所以这里**不能**无条件写 `offline`（2026-10-02 修）——适配器的正向证据只存在于后台首页
 * （经营数据锚点），店铺停在订单页/发票页/其它后台页面时永远拿不到证据，无条件写
 * `offline` 会让"明明登录着、页面刚操作成功"的店铺被永久显示成离线。
 * 这与"未知证据不得当作否定证据"是同一条纪律。
 *
 * 唯一要在这里推进的是**从未确认过登录**的新店：`incomplete -> offline`（§9.1 状态机的起点），
 * 否则新店会一直停在 `incomplete`。
 */
function markBrowserWindowState(storeId: string): void {
  let current: string | undefined
  try { current = getStore(storeId)?.status } catch { return /* 取不到就什么都不改 */ }
  if (current === StoreStatus.INCOMPLETE) updateStoreStatus(storeId, StoreStatus.OFFLINE)
}

/** §8.2：注入宿主（主）窗口 */
export function setBrowserHostWindow(win: BrowserWindow): void {
  hostWindow = win
  scheduleAllStoreReaps()
  win.on('closed', () => {
    hostWindow = null
    displayedStoreId = null
    for (const storeId of storeReapTimers.keys()) clearStoreReapTimer(storeId)
    guestTabs.clear()
    guestWaiters.forEach(waiters => waiters.forEach(resolve => resolve(null)))
    guestWaiters.clear()
  })
}

export function getBrowserHostWindow(): BrowserWindow | null {
  return hostWindow
}

/** 渲染层上报 BrowserViewport 区域（DIP，相对内容区） */
export function setViewportBounds(bounds: ViewportBounds): void {
  // 渲染层数值直接透传 setBounds：NaN/Infinity 会抛错，先洗成有限数并限幅
  const clean = (v: unknown) => Number.isFinite(v) ? Number(v) : 0
  viewport = {
    x: clean(bounds?.x),
    y: clean(bounds?.y),
    width: Math.min(Math.max(clean(bounds?.width), 0), 16384),
    height: Math.min(Math.max(clean(bounds?.height), 0), 16384)
  }
  // DOM <webview> 自己由 Renderer 的 CSS 约束尺寸；该 IPC 只保留给旧页面与诊断日志。
  logMain('info', `browser:setViewport（兼容记录）x=${viewport.x} y=${viewport.y} w=${viewport.width} h=${viewport.height} 近似可见区=${effectiveViewport().width}×${effectiveViewport().height}`)
}

/** 向渲染层推送事件（§7：带 entityId，前端按实体更新） */
function emit(channel: string, payload: any): void {
  if (hostWindow && !hostWindow.isDestroyed()) {
    hostWindow.webContents.send(channel, payload)
  }
}

function canNavigate(tab: Tab, direction: 'back' | 'forward'): boolean {
  try {
    if (!tab.webContents || tab.webContents.isDestroyed()) return false
    return direction === 'back' ? tab.webContents.canGoBack() : tab.webContents.canGoForward()
  } catch {
    return false
  }
}

function tabSnapshot(tab: Tab, keepAliveIds: Set<string>) {
  let loading = false
  try { loading = !!tab.webContents && !tab.webContents.isDestroyed() && tab.webContents.isLoading() } catch { /* ignore */ }
  return {
    id: tab.id,
    url: tab.url,
    title: tab.title,
    isPinned: tab.isPinned,
    muted: tab.muted === true,
    orderIndex: tab.orderIndex,
    loading,
    // 前进/后退按钮的真实可用性：没有 guest、或处于历史边界时界面应置灰
    canGoBack: canNavigate(tab, 'back'),
    canGoForward: canNavigate(tab, 'forward'),
    /**
     * 渲染层据此决定是否给非活动标签也挂 webview（保活）。只有当前显示店铺的
     * 活动页 + 固定页 + 最近使用的后台页为 true；切店后其它店铺只保活动页。
     */
    keepAlive: keepAliveIds.has(tab.id),
    guestAttached: !!tab.webContents && !tab.webContents.isDestroyed() && tab.guestAttached === true,
    // 采集专用标签页：渲染层据此"挂隐藏 webview 但不进标签栏、不当作活动页"
    internal: tab.internal === true,
    // 后台工作页（会话维护等）：主进程隐藏窗口承载，渲染层连隐藏 webview 都不该挂
    worker: tab.worker === true
  }
}

export function getTabKeepAliveIds(storeId: string): Set<string> {
  const state = browserStates.get(storeId)
  if (!state) return new Set()
  return selectKeepAliveTabIds(
    Array.from(state.tabs.values()),
    state.activeTabId,
    tabKeepAliveLimit,
    displayedStoreId === storeId
  )
}

function emitTabs(storeId: string): void {
  const state = browserStates.get(storeId)
  if (!state) {
    emit(EVENT_CHANNELS.BROWSER_TAB_UPDATED, { storeId, tabs: [], activeTabId: null })
    return
  }
  // 后台工作页对渲染层**完全不存在**：既不出现在标签栏，也不该让渲染层误以为
  // "这家店被用户打开了"，更不能让渲染层给它挂 webview（那会把隐藏窗口的页面抢走）。
  const keepAliveIds = getTabKeepAliveIds(storeId)
  const tabs = Array.from(state.tabs.values())
    .filter(tab => tab.worker !== true)
    .sort((a, b) => a.orderIndex - b.orderIndex)
    .map(tab => tabSnapshot(tab, keepAliveIds))
  emit(EVENT_CHANNELS.BROWSER_TAB_UPDATED, { storeId, tabs, activeTabId: state.activeTabId })
}

/**
 * 打开（或显示）店铺浏览器：确保已打开并置为显示状态
 */
export function openStoreBrowser(storeId: string, opts: { display?: boolean; source?: 'renderer' | 'main' } = {}): void {
  if (!hostWindow || hostWindow.isDestroyed()) {
    throw new Error('Host window not available')
  }
  // 已归档店铺不能打开：归档=退出日常使用，界面动作与任务派单都不该再把它拉起来（P1）
  if (getStore(storeId)?.status === StoreStatus.ARCHIVED) {
    throw new Error('STORE_ARCHIVED: 店铺已归档，请先在「店铺管理」里恢复后再打开')
  }

  // 由 ShopSessionManager 统一校验店铺并建立/复用底层 Session；
  // 浏览器状态创建前先拒绝不存在或已删除的 storeId。
  getSession(storeId)

  if (!browserStates.has(storeId)) {
    const state: BrowserState = { tabs: new Map(), activeTabId: null }
    browserStates.set(storeId, state)
    storeLifecycle.opened(storeId)
    try {
      // 启动中是**店铺级**瞬态：只在从未确认在线/未登录的店铺上标记，
      // 成功加载后回 offline，登录检测再决定 online/needs_login；失败回 offline。
      const currentStatus = getStore(storeId)?.status
      if (currentStatus === StoreStatus.OFFLINE || currentStatus === StoreStatus.INCOMPLETE || currentStatus === StoreStatus.PROXY_ERROR) {
        updateStoreStatus(storeId, StoreStatus.LAUNCHING)
      }
      openInitialStoreTabs(storeId)
      // 打开浏览器只代表 Session 已建立，不能据此推断平台已登录——但**同样不能据此断言未登录**。
      // 只有平台适配器给出明确证据才会切换为 online / needs_login（见 markBrowserWindowState）。
      markBrowserWindowState(storeId)
      // 唤醒等待该店铺的排队任务 run（§4.4：不静默拉起，但已拉起后要放行队列）
      queueMicrotask(() => storeOpenListeners.forEach(cb => { try { cb(storeId) } catch { /* ignore */ } }))
    } catch (error) {
      // 目标店铺打开失败时回滚半初始化状态，保留调用方当前显示店铺和其 guest。
      try {
        if (getStore(storeId)?.status === StoreStatus.LAUNCHING) updateStoreStatus(storeId, StoreStatus.OFFLINE)
      } catch { /* 店铺已删除 */ }
      browserStates.delete(storeId)
      storeLifecycle.forget(storeId)
      clearStoreReapTimer(storeId)
      throw error
    }
  }
  updateStoreLastActive(storeId)
  storeLifecycle.used(storeId, opts.display === false ? 'background' : 'displayed')
  for (const id of browserStates.keys()) applyStoreBackgroundThrottling(id)
  // 界面自己开的店铺（渲染层入口）＝ 用户在用它：标记成"用户接手"，后台采集结束不得自动关
  if (opts.source === 'renderer') pageLeases.claimByUser(storeId)
  // display:false = 只把店铺"打开"（建 session/标签、放行排队任务），**不把它显示出来**。
  // ⚠ 只给"不需要用户看着"的调用方用：渲染层会把它的 webview 留着但隐藏（DOM overlay 只
  // 影响可见性，不再摘除页面），需要真实点击的自动化（采集任务等）应当显示店铺，
  // 否则用户看不到点击落在哪，页面被平台因"不可见"而停摆时也无从判断。
  if (opts.display === false) {
    scheduleStoreReap(storeId)
    return
  }
  displayStore(storeId, opts.source === 'renderer' ? 'renderer' : 'main')
}

/** 主窗口是否在前台（客服监控据此选检测节奏；窗口不可用时按"不在前台"处理） */
export function isHostWindowFocused(): boolean {
  return !!hostWindow && !hostWindow.isDestroyed() && hostWindow.isFocused()
}

/**
 * 切换当前显示店铺。DOM <webview> 的可见性由 Renderer 依据这些状态控制，
 * 主进程不再把 guest 挂到 BrowserWindow.contentView。
 */
export function displayStore(storeId: string | null, source: 'renderer' | 'main' = 'main'): void {
  if (!hostWindow || hostWindow.isDestroyed()) return
  const previousStoreId = displayedStoreId
  if (storeId === null) {
    displayedStoreId = null
    for (const id of browserStates.keys()) {
      applyStoreBackgroundThrottling(id)
      // 没有显示店铺时所有店铺都退化为"只保活动页"，后台标签由渲染层卸载释放内存
      emitTabs(id)
    }
    emit(EVENT_CHANNELS.BROWSER_DISPLAY_CHANGED, { storeId: null, source })
    scheduleAllStoreReaps()
    return
  }
  if (!browserStates.has(storeId)) {
    openStoreBrowser(storeId, { display: true, source })
    return
  }
  const existingState = browserStates.get(storeId)!
  const hasVisibleTabs = Array.from(existingState.tabs.values()).some(tab => tab.internal !== true)
  // 采集专用页可以暂时是店铺唯一的页面：不能销毁它，但用户重新显示该店铺时
  // 仍要补一张普通首页标签，不能把内部页当成活动标签。
  if (!hasVisibleTabs) {
    if (existingState.tabs.size === 0) {
      // 兼容旧版本/渲染层重载留下的空状态：走完整关闭+初始化路径，确保会话不动，
      // 但 browserState 与相关 guest 不会以空壳形式继续存活。
      closeStoreBrowser(storeId)
      openStoreBrowser(storeId, { display: true, source })
      return
    }
    createFreshStoreTab(storeId)
  }
  // 先记住旧店铺，再切换目标；目标打开/状态更新失败时，调用方仍保留原来的显示店铺。
  displayedStoreId = storeId
  // 页面被显示出来了（用户切过去/界面打开/主进程为可交互任务打开）：它归用户。
  // 后台采集借用的页面一旦被显示过，采集结束后就不再自动关闭——否则用户正看着的页面会凭空消失。
  pageLeases.claimByUser(storeId)
  storeLifecycle.used(storeId, 'displayed')
  const state = browserStates.get(storeId)!
  if (!state.activeTabId) {
    const first = Array.from(state.tabs.values()).sort((a, b) => a.orderIndex - b.orderIndex)[0]
    if (first) state.activeTabId = first.id
  }
  updateStoreLastActive(storeId)
  for (const id of browserStates.keys()) applyStoreBackgroundThrottling(id)
  emitTabs(storeId)
  // 旧店铺退到后台：它的后台标签保活集合要收缩到只留活动页（渲染层据此卸载多余 webview）
  if (previousStoreId && previousStoreId !== storeId) emitTabs(previousStoreId)
  emit(EVENT_CHANNELS.BROWSER_DISPLAY_CHANGED, { storeId, source })
  // 用户切到别的店铺 = 离开刚才那家：立刻把它关干净（被任务占用时不打断，等空了再关）。
  // 只认渲染层发起（用户点的）；主进程为任务临时显示的店铺不算"用户离开"。
  if (source === 'renderer' && previousStoreId && previousStoreId !== storeId) closeStoreWhenIdle(previousStoreId)
  scheduleAllStoreReaps()
}

/** 应用锁期间由 Renderer 隐藏 webview，主进程仍禁止任务/Agent 操作。 */
let viewsHiddenForLock = false
export function setBrowserViewsVisible(visible: boolean): void {
  viewsHiddenForLock = !visible
  logMain('info', `店铺 DOM webview ${visible ? '恢复可见性' : '进入锁定隐藏状态'}`)
}

/** DOM overlay 不再需要摘除原生 View；保留状态字段供兼容调用方与诊断。 */
let viewsHiddenForOverlay = false
let viewsHiddenForAgent = false
export type BrowserViewObscuredReason = 'modal' | 'agent'
export function setBrowserViewsObscured(obscured: boolean, reason: BrowserViewObscuredReason = 'modal'): void {
  if (reason === 'agent') viewsHiddenForAgent = obscured
  else viewsHiddenForOverlay = obscured
  logMain('info', `DOM 店铺 webview overlay=${obscured ? 'open' : 'closed'} reason=${reason}`)
}

/**
 * 页面内可见区域的**近似**尺寸（DIP），只用于日志/诊断。
 * DOM <webview> 后主进程看不到真实元素尺寸，需要精确尺寸的场景一律以页面自己的
 * `window.innerWidth/innerHeight` 为准（任务引擎的落点判定就是这么做的）。
 */
function effectiveViewport(): ViewportBounds {
  let bounds = viewport
  if (bounds.width < 50 || bounds.height < 50) {
    try {
      const cb = hostWindow?.getContentBounds()
      if (cb) bounds = { x: 0, y: 0, width: cb.width, height: cb.height }
    } catch { /* keep the last renderer-reported bounds */ }
  }
  return bounds
}

/**
 * 关闭店铺浏览器：销毁其全部标签页 view 与内存状态，但**保留 tabs 表里的标签行**。
 * 下次打开同一店铺会按这些行恢复标签并重新加载页面（2026-11-30 用户要求）。
 * 店铺被彻底删除时由 tabs.store_id 的 ON DELETE CASCADE 清理。
 */
export function closeStoreBrowser(storeId: string): void {
  clearStoreReapTimer(storeId)
  clearIdleCloseTimer(storeId)
  storeLifecycle.forget(storeId)
  storeLifecycleBlocks.delete(storeId)
  // 独立窗口不在 browserStates 里，必须显式销毁：否则会出现"店铺已删、独立窗口还放着那家店的页面"，
  // 彻底删除时还会连带清掉这个窗口正在使用的 partition
  for (const win of standaloneWindows.get(storeId) || []) {
    try { if (!win.isDestroyed()) win.destroy() } catch { /* ignore */ }
  }
  standaloneWindows.delete(storeId)

  taskAwakeStores.delete(storeId)
  collectionTabs.delete(storeId)
  forgetBackgroundPages(storeId)
  pageLeases.forget(storeId)
  const state = browserStates.get(storeId)
  if (!state) return

  // 不再 DELETE tabs：标签行是下次打开时恢复标签的唯一依据。
  // 用户在标签栏主动关闭某个标签时仍走 closeTab 删除单行；彻底删除店铺走 FK 级联。
  state.tabs.forEach(tab => {
    // 后台工作页的隐藏窗口不在 contentView 里，detach 的异步 close 不够：必须显式销毁。
    if (tab.workerWindow && !tab.workerWindow.isDestroyed()) {
      try { tab.workerWindow.destroy() } catch { /* 窗口已销毁 */ }
    }
    detachGuestWebContents(tab)
    // tabReloadGuard 只在 closeTab 里清过；关店铺这条路径漏了 → 长期开关店铺 + 偶发页面崩溃
    // 会让这个 Map 只增不减（tabId 是随机串，等于慢性泄漏，2026-09-28 审查确认）
    tabReloadGuard.delete(tab.id)
    inPageSaveAt.delete(tab.id)
    const pendingSave = inPageSaveTimers.get(tab.id)
    if (pendingSave) clearTimeout(pendingSave)
    inPageSaveTimers.delete(tab.id)
  })
  browserStates.delete(storeId)

  if (displayedStoreId === storeId) {
    displayedStoreId = null
    const next = Array.from(browserStates.keys())[0]
    if (next) displayStore(next)
    else emit(EVENT_CHANNELS.BROWSER_DISPLAY_CHANGED, { storeId: null, source: 'main' })
  }

  const loginTimer = loginDetectionTimers.get(storeId)
  if (loginTimer) {
    clearTimeout(loginTimer)
    loginDetectionTimers.delete(storeId)
  }
  // 关掉窗口不代表登录失效（Cookie 仍在分区里），所以这里不写状态：
  // 关一次窗口就把"已确认登录/需要登录"的结论抹成 offline，界面会显示成"登录没了"。
  emitTabs(storeId)
  scheduleAllStoreReaps()
}

/**
 * 后台采集**借用**店铺页面（2026-10-02 用户要求「采集任务完成后关闭网页，优化占用」）。
 *
 * 无人值守的采集（经营数据每 10 分钟、发票每 3 小时）为了拿到页面句柄会自己把店铺浏览器
 * 后台开起来（`display:false`，不抢用户当前页）。以前没人关它 —— 一轮轮下来每个店铺都留下
 * 一个常驻渲染进程。这里把"开"和"关"配成一对：
 *
 *   · 借用时：页面本来没开才开（不抢当前页），并记下"这个页面是后台任务开的"；
 *   · 归还时：只有"我们开的 + 没有别的借用者 + 用户期间没接手过"才真的关掉。
 *
 * 判据全部在 `page-lease.ts`（纯状态机，单测逐条钉住）。用户自己开着/看过一眼的页面
 * 不会被这次采集归还顺手关闭；店铺级冷休眠仍会在独立的空闲策略下回收非当前页面。
 *
 * 用法：`const release = borrowStorePage(storeId); try { ...采集... } finally { release() }`
 */
export function borrowStorePage(storeId: string): () => void {
  const openedByUs = !browserStates.has(storeId)
  if (openedByUs) openStoreBrowser(storeId, { display: false, source: 'main' })
  pageLeases.borrow(storeId, openedByUs)
  storeLifecycle.used(storeId, 'background')
  scheduleAllStoreReaps()
  let released = false
  return () => {
    if (released) return
    released = true
    if (!pageLeases.release(storeId)) return
    // 正在前台显示 = 用户看着它（正常路径下 displayStore 已经标成用户接手，这里再挡一道时序缝隙）
    if (displayedStoreId === storeId) { pageLeases.claimByUser(storeId); return }
    if (!browserStates.has(storeId)) return
    // 租约归还本身只说明“这次采集不用页面了”，不能绕过店铺级生命周期门禁。
    // 例如下载、上传、人工确认或另一个主进程服务仍在使用该店铺时，直接 closeStoreBrowser
    // 会把正在使用的 guest 一并关掉。门禁解除后由各自的回调重新调度冷休眠。
    if (isStoreLifecycleBlocked(storeId)) {
      scheduleAllStoreReaps()
      return
    }
    try {
      closeStoreBrowser(storeId)
      logMain('info', `[browser] 后台采集结束，已关闭借用的店铺页面 store=${storeId}`)
    } catch (error) {
      // 关不掉不是采集的错：如实留日志，不把异常抛回采集流程
      logMain('warn', `[browser] 关闭借用的店铺页面失败 store=${storeId}: ${String((error as Error)?.message || error).slice(0, 160)}`)
    }
    scheduleAllStoreReaps()
  }
}

/** 借用/接手状态快照：内存诊断据此说明"页面为什么还开着"。 */
export function getStorePageLeaseSnapshot(): ReturnType<StorePageLeases['snapshot']> {
  return pageLeases.snapshot()
}

/** 采集专用标签页：storeId → tabId。它不占活动位、不落库、不进标签栏，只服务采集。 */
const collectionTabs = new Map<string, string>()

/** 取当前有效的采集专用标签页 id（已被关掉/店铺已关则返回 null）。 */
export function getCollectionTabId(storeId: string): string | null {
  const tabId = collectionTabs.get(storeId)
  if (!tabId) return null
  const state = browserStates.get(storeId)
  if (!state || !state.tabs.has(tabId)) { collectionTabs.delete(storeId); return null }
  return tabId
}

/** 取（必要时建）采集专用标签页。**不激活**：用户正在看的页面不会被切走。 */
export function acquireCollectionTab(storeId: string): string {
  const existing = getCollectionTabId(storeId)
  if (existing) return existing
  const tabId = createTab(storeId, 'about:blank', { activate: false, internal: true })
  collectionTabs.set(storeId, tabId)
  return tabId
}

/** 关掉采集专用标签页（采集结束调用；重复调用是空操作）。 */
export function releaseCollectionTab(storeId: string, tabId?: string): void {
  const current = collectionTabs.get(storeId)
  if (!current) return
  if (tabId && tabId !== current) return
  collectionTabs.delete(storeId)
  try { closeTab(storeId, current) } catch { /* 标签页已经不在了 */ }
  scheduleAllStoreReaps()
}

/**
 * 借一个**采集专用**的店铺页面（2026-10-02 用户要求「采集任务时不要影响浏览器使用」）。
 *
 * 与 `borrowStorePage` 的区别：这里给的页面是**独立标签页**，不是用户正在用的那个。
 * 采集的导航、点击、读值全部落在自己的标签页上，用户的标签页（URL、表单、滚动位置）
 * 一点没动；它也不占活动位、不进标签栏（渲染层只挂一个隐藏 webview 给它）。
 *
 * 为什么必须独立标签页：采集会把页面导航到经营数据页、还会点周期控件。以前它直接用
 * "该店铺的活动标签页"，于是每 10 分钟一轮的自动采集会把用户正在填的表单导航走——
 * 用户看到的就是"采集一跑，我的页面就跳了"。
 *
 * 归还（release）：关掉专用标签页；若店铺页面本来就是这次采集开的，再按 `borrowStorePage`
 * 的租约规则决定关不关整个店铺页面（用户自己开着/看过的页面永远不关）。
 *
 * 用法：`const page = borrowCollectionPage(storeId); try { const wc = await page.waitForWebContents(); ... } finally { page.release() }`
 */
export function borrowCollectionPage(storeId: string): {
  waitForWebContents: (timeoutMs?: number) => Promise<Electron.WebContents | null>
  release: () => void
} {
  const releaseBorrowedStore = borrowStorePage(storeId)
  let tabId: string | null = null
  let released = false
  return {
    async waitForWebContents(timeoutMs = 15_000): Promise<Electron.WebContents | null> {
      if (released) return null
      if (!tabId) {
        /**
         * **自己的**内部标签页，不复用 `acquireCollectionTab`。
         *
         * 那张 map 被任务引擎长期占用（任务运行页在整轮执行期间一直拿着它，且不主动归还）。
         * 经营采集若复用同一个 tab，会：① 把任务正在读的页面导航走；② 采集结束调
         * `releaseCollectionTab` 把任务正在执行的页关掉（2026-11-29 审查确认的交叉干扰）。
         * 采集本来每轮都是"新建 → 用完关闭"的冷路径，独立 tab 不增加常驻成本。
         */
        try { tabId = createTab(storeId, 'about:blank', { activate: false, internal: true }) } catch { return null }
      }
      try {
        return await waitForTabWebContents(storeId, tabId, timeoutMs)
      } catch {
        return null
      }
    },
    release(): void {
      if (released) return
      released = true
      if (tabId) {
        try { closeTab(storeId, tabId) } catch { /* 标签页已经不在了 */ }
        tabId = null
      }
      releaseBorrowedStore()
    }
  }
}

/**
 * 新建标签页
 *
 * @param opts.activate false = 建完**不**设为活动标签页（采集专用页用它：用户的当前页不被切走）
 * @param opts.internal true = 采集专用页（渲染层挂隐藏 webview，不进标签栏）
 */
export function createTab(storeId: string, url?: string, opts: { activate?: boolean; internal?: boolean } = {}): string {
  const state = browserStates.get(storeId)
  if (!state) throw new Error('Browser not open for this store')

  // 建页入口收敛：非法 scheme 退化为空白页；真正导航由已注册的 DOM guest 执行。
  let safeUrl = 'about:blank'
  if (url) {
    try { safeUrl = assertNavigableUrl(url) } catch { /* 非法地址退化为空白页 */ }
  }
  getSession(storeId)

  const tab: Tab = {
    id: generateTabId(),
    storeId,
    url: safeUrl,
    title: '新标签页',
    isPinned: false,
    muted: false,
    orderIndex: state.tabs.size,
    guestAttached: false,
    internal: opts.internal === true
  }
  state.tabs.set(tab.id, tab)

  // 内部页（采集专用）**永不**抢活动位：活动位是用户正在看的那个页面。
  const shouldActivate = opts.activate !== false && opts.internal !== true &&
    (state.activeTabId === null || displayedStoreId === storeId)
  if (shouldActivate) activateTab(storeId, tab.id)
  saveTabToDatabase(tab)
  emitTabs(storeId)
  return tab.id
}

/**
 * 把 Renderer 创建的 DOM <webview> guest 绑定到一个已存在的标签页。
 * 注册前的校验由 IPC handler 负责 sender；这里负责 store/tab/session/重复占用校验。
 */
export async function registerWebview(
  storeId: string,
  tabId: string,
  webContentsId: number
): Promise<{ storeId: string; tabId: string; webContentsId: number; guestAttached: true; pendingUrl: string; url: string }> {
  const state = browserStates.get(storeId)
  const tab = state?.tabs.get(tabId)
  if (!state || !tab) throw new Error('Tab not found')
  // 后台工作页的页面在隐藏 BrowserWindow 里，渲染层一旦挂 webview 就会把 guest 抢走，
  // 正在跑的后台任务立刻失去页面。这里直接拒绝，而不是让两边打架。
  if (tab.worker === true) throw new Error('IPC_FORBIDDEN: 后台工作页不接受渲染层挂载')
  if (!Number.isInteger(webContentsId) || webContentsId <= 0) throw new Error('INVALID_ARGUMENT: webContentsId 无效')

  const guest = webContents.fromId(webContentsId)
  if (!guest || guest.isDestroyed()) throw new Error('BROWSER_NOT_READY: webview guest 不存在')
  if (!hostWindow || hostWindow.isDestroyed()) throw new Error('Host window not available')
  try {
    if (guest.hostWebContents !== hostWindow.webContents) {
      throw new Error('IPC_FORBIDDEN: guest 不属于主窗口')
    }
  } catch (err) {
    if (String((err as any)?.message || err).startsWith('IPC_FORBIDDEN')) throw err
    throw new Error('BROWSER_NOT_READY: guest 宿主关系不可验证')
  }
  const expectedSession = getSession(storeId)
  // Electron 为同一个 persist partition 返回同一个 Session 单例；Session 类型本身不暴露
  // partition 字段，因此用实例身份校验，避免把 Renderer 传入的 partition 当成信任边界。
  if (guest.session !== expectedSession) {
    throw new Error('IPC_FORBIDDEN: guest session 与店铺分区不匹配')
  }
  const existing = guestTabs.get(webContentsId)
  if (existing && existing !== tab) throw new Error('IPC_FORBIDDEN: guest 已被其他标签页注册')
  if (tab.webContents && tab.webContents !== guest) {
    if (tab.webContents.isDestroyed()) {
      detachGuestWebContents(tab, false)
    } else {
      // 渲染层重挂（切页回来、渲染层重载）时旧元素可能还没来得及销毁，旧 guest 就成了孤儿：
      // 认新的一定要连带关掉旧的，否则一个标签页留下两个渲染进程，且事件监听会重复触发。
      // 只记一条 warn：这是可恢复的时序，不是安全事件（安全边界由 sender + session 校验承担）。
      logMain('warn', `[webview] 标签页 guest 被重新注册 store=${storeId} tab=${tabId} old=${tab.webContents.id} new=${guest.id}`)
      detachGuestWebContents(tab, true)
    }
  }

  try {
    await waitForSessionReady(storeId)
  } catch (error) {
    // 代理不可用等首次配置失败时，openStoreBrowser 已把店铺标成 LAUNCHING；
    // 不在这里收口，界面会永远停在“启动中”（2026-12-07 审查 P2）。
    try {
      if (getStore(storeId)?.status === StoreStatus.LAUNCHING) {
        const message = String((error as Error)?.message || error)
        updateStoreStatus(storeId, /proxy|PROXY/.test(message) ? StoreStatus.PROXY_ERROR : StoreStatus.OFFLINE)
      }
    } catch { /* 店铺已删除 */ }
    throw error
  }
  attachGuestWebContents(tab, guest)
  const currentUrl = guest.getURL() || 'about:blank'
  // 只有"新建的空 guest 即将首次导航"才需要等钩子；重挂一个已经加载过真实页面的 guest
  // 不会再发生首次导航，等 1.5 秒只会让切页/渲染层重载变慢。
  const firstNavigationPending = !!tab.url && tab.url !== 'about:blank' && currentUrl === 'about:blank'
  const pendingUrl = firstNavigationPending ? tab.url : currentUrl
  if (firstNavigationPending) {
    // 首次导航必须等时区覆盖与 document-start 钩子装完：渲染层是收到本次返回值才 loadURL 的，
    // 这里不等，页面脚本（含平台风控 SDK）就会跑在注入前面读到宿主真值（2026-12-05 真机实测）。
    await waitForFingerprintReady(guest)
  }
  return {
    storeId,
    tabId,
    webContentsId,
    guestAttached: true,
    pendingUrl,
    url: pendingUrl
  }
}

/** 页面 guest 注册前，等待真实 Electron.WebContents；超时如实返回 BROWSER_NOT_READY。 */
export async function waitForTabWebContents(storeId: string, tabId: string, timeoutMs = 15000): Promise<Electron.WebContents> {
  const tab = browserStates.get(storeId)?.tabs.get(tabId)
  if (!tab) throw new Error('BROWSER_CLOSED: 店铺浏览器或任务标签页已被关闭')
  if (tab.webContents && !tab.webContents.isDestroyed() && tab.guestAttached) return tab.webContents
  const timeout = Math.max(100, Math.min(Number(timeoutMs) || 15000, 120000))
  return await new Promise<Electron.WebContents>((resolve, reject) => {
    const key = tabKey(storeId, tabId)
    const waiters = guestWaiters.get(key) || new Set<(wc: Electron.WebContents | null) => void>()
    const timer = setTimeout(() => {
      waiters.delete(done)
      if (waiters.size === 0) guestWaiters.delete(key)
      reject(new Error(`BROWSER_NOT_READY: 店铺标签页 guest 在 ${timeout}ms 内未注册`))
    }, timeout)
    const done = (wc: Electron.WebContents | null) => {
      clearTimeout(timer)
      waiters.delete(done)
      if (waiters.size === 0) guestWaiters.delete(key)
      if (wc && !wc.isDestroyed()) resolve(wc)
      else reject(new Error('BROWSER_NOT_READY: 店铺标签页 guest 已断开'))
    }
    waiters.add(done)
    guestWaiters.set(key, waiters)
  })
}

/**
 * 采集/登录检测这类"需要页面但没有页面也是一种可解释状态"的入口：
 * 等该店铺活动标签页的 guest 注册完成，超时或店铺没开时如实返回 null。
 *
 * 为什么不直接返回错误：这些服务对外暴露的是 PAGE_NOT_READY 这个**业务状态**
 * （界面显示"请先打开店铺页面"），不是异常；而店铺刚打开时 guest 还在注册路上，
 * 直接判 null 会把"正在打开"误报成"没打开"。
 */
export async function waitForStoreWebContents(storeId: string, timeoutMs = 15000): Promise<Electron.WebContents | null> {
  const immediate = getCurrentStoreWebContents(storeId)
  if (immediate) return immediate
  const state = browserStates.get(storeId)
  const tabId = state?.activeTabId
    || (state ? Array.from(state.tabs.values()).sort((a, b) => a.orderIndex - b.orderIndex)[0]?.id : undefined)
  if (!state || !tabId) return null
  try {
    return await waitForTabWebContents(storeId, tabId, timeoutMs)
  } catch {
    return null
  }
}

function attachGuestWebContents(tab: Tab, wc: Electron.WebContents): void {
  // 幂等：同一个 guest 重复注册必须直接返回。下面每个 on(...) / setWindowOpenHandler
  // 每执行一次就多一份监听器——重复注册会变成"点一次开 N 个标签页"、emitTabs 风暴与
  // 内存泄漏（渲染层的 did-attach + dom-ready 双触发、重试按钮都可能走到这里）。
  if (tab.guestAttached && tab.webContents === wc && !wc.isDestroyed()) return
  tab.webContents = wc
  tab.guestWebContentsId = wc.id
  tab.guestAttached = true
  guestTabs.set(wc.id, tab)
  applyStoreIsolationPolicies(wc)
  // webview 内点击不会冒泡到宿主 document：单独通知渲染层收起扩展/下载等浮层。
  wc.on('focus', () => {
    try { emit(EVENT_CHANNELS.BROWSER_GUEST_FOCUSED, { storeId: tab.storeId, tabId: tab.id }) } catch { /* ignore */ }
  })
  applyBackgroundThrottling(tab)
  // 静音是标签页状态而不是页面状态：guest 重挂（休眠唤醒/切页重建）后必须按 tab.muted 重新套用，
  // 否则"我明明静音了，切回来又开始响"。
  try { wc.setAudioMuted(tab.muted === true) } catch { /* ignore */ }
  // 页面请求全屏（直播 / 视频）：<webview> 需要宿主窗口配合，否则全屏请求会被静默忽略。
  // 离开时按事件恢复；不记忆用户原来的窗口状态——与 Chrome 一致（全屏是一次性的进入/退出）。
  wc.on('enter-html-full-screen', () => { try { toggleHostWindowFullscreen(true) } catch { /* ignore */ } })
  wc.on('leave-html-full-screen', () => { try { toggleHostWindowFullscreen(false) } catch { /* ignore */ } })

  wc.setWindowOpenHandler(({ url: targetUrl, disposition }) => {
    // 页面里 target=_blank 的链接、window.open、以及外站"在新标签页打开"都走这里。
    // 关键：**不能把 createTab 的异常吞掉**——吞了以后表现为"点了没反应"，
    // 现场只剩一个空白页，既没有日志也没有提示（2026-09-29 用户实报"浏览器不能打开新标签页"）。
    // Ctrl+点击 / 中键会带 background-tab：新标签要在后台开，不能把用户正在看的页面切走。
    try {
      const tabId = createTab(tab.storeId, targetUrl, { activate: disposition !== 'background-tab' })
      logMain('info', `[window-open] 已开新标签页 store=${tab.storeId} tab=${tabId} disposition=${String(disposition)} target=${String(targetUrl).slice(0, 160)}`)
    } catch (error) {
      logMain('warn', `[window-open] 开新标签页失败 store=${tab.storeId} target=${String(targetUrl).slice(0, 160)}: ${String((error as Error)?.message || error).slice(0, 200)}`)
    }
    return { action: 'deny' }
  })
  wc.on('will-navigate', (event, targetUrl) => {
    if (isAllowedPageNavigation(targetUrl)) return
    event.preventDefault()
    logMain('warn', `[nav] 页面主动跳转被拦截 store=${tab.storeId} tab=${tab.id} target=${String(targetUrl).slice(0, 200)}`)
  })
  // 服务端 30x 走 will-redirect，不经过 will-navigate；同样必须拦，否则白名单可被重定向绕过。
  wc.on('will-redirect', (event, targetUrl) => {
    if (isAllowedPageNavigation(targetUrl)) return
    event.preventDefault()
    logMain('warn', `[nav] 页面重定向被拦截 store=${tab.storeId} tab=${tab.id} target=${String(targetUrl).slice(0, 200)}`)
  })
  wc.on('page-title-updated', (_e, title) => {
    tab.title = title
    // 标题晚于导航到达：只补标题，不增加访问次数（采集专用页不进历史）
    if (!tab.internal) {
      try { updateHistoryTitle({ storeId: tab.storeId, url: wc.getURL(), title }) } catch { /* 历史失败不影响页面 */ }
    }
    saveTabToDatabase(tab)
    emitTabs(tab.storeId)
  })
  attachStoreContextMenu(wc, () => ({
    wc,
    openUrl: (u) => { try { createTab(tab.storeId, assertNavigableUrl(u)) } catch { /* ignore */ } },
    copyText: (t) => clipboard.writeText(t),
    probeElement: (pt) => { void probeElementAt(wc, pt) },
    print: () => { const r = printTab(tab.storeId, tab.id); if (!r.requested) logMain('warn', `[browser:print] 右键打印失败 store=${tab.storeId} tab=${tab.id} reason=${r.reason || ''}`) },
    savePdf: () => { void saveTabPdf(tab.storeId, tab.id).catch(err => logMain('warn', `[browser:savePdf] 右键导出失败 store=${tab.storeId} tab=${tab.id}: ${String((err as Error)?.message || err).slice(0, 160)}`)) },
    openStandalone: () => { try { openStandaloneWindow(tab.storeId, tab.id) } catch { /* ignore */ } }
  }))
  attachStoreReloadShortcuts(wc)
  attachTabCloseShortcuts(wc, tab.storeId, tab.id)
  attachBrowserToolShortcuts(wc, tab.storeId, tab.id)
  wc.on('did-navigate', (_e, newUrl) => {
    // guest 挂载时 Chromium 会先落一次 about:blank：那不是用户的导航目标，**不许**拿它覆盖
    // 刚恢复出来的真实 URL —— 否则 registerWebview 依 tab.url 算出的 pendingUrl 会变成
    // about:blank、恢复出来的页面永远不导航（2026-10-16 实报"连接不到店铺网页"的第二个成因），
    // 而且会把 about:blank 写回库里，把用户标签页的 URL 永久洗成空白页。
    if (newUrl !== 'about:blank' || tab.url === 'about:blank') {
      tab.url = newUrl
      saveTabToDatabase(tab)
    }
    // 浏览历史：只记用户看得到的店铺页（采集专用页/后台工作页不进历史）
    if (!tab.internal && !tab.worker) {
      try { recordVisit({ storeId: tab.storeId, url: newUrl, title: tab.title }) } catch { /* 历史失败不影响导航 */ }
    }
    emitTabs(tab.storeId)
    scheduleLoginDetection(tab.storeId)
  })
  wc.on('did-navigate-in-page', (_e, newUrl, isMainFrame) => {
    if (!isMainFrame) return
    tab.url = newUrl
    if (!tab.internal && !tab.worker) {
      try { recordVisit({ storeId: tab.storeId, url: newUrl, title: tab.title }) } catch { /* 历史失败不影响导航 */ }
    }
    emitTabs(tab.storeId)
    const now = Date.now()
    const last = inPageSaveAt.get(tab.id) || 0
    const persist = () => {
      inPageSaveTimers.delete(tab.id)
      if (tab.webContents !== wc || wc.isDestroyed()) return
      inPageSaveAt.set(tab.id, Date.now())
      saveTabToDatabase(tab)
    }
    if (now - last >= 2000) persist()
    else {
      const pending = inPageSaveTimers.get(tab.id)
      if (pending) clearTimeout(pending)
      inPageSaveTimers.set(tab.id, setTimeout(persist, Math.max(1, 2000 - (now - last))))
    }
    scheduleLoginDetection(tab.storeId)
  })
  wc.on('did-finish-load', () => {
    // 主框架成功加载 → 启动中/之前的代理异常都已结束；回到 offline，
    // 登录检测会再决定 online/needs_login。
    // 但失败加载后的错误页也可能补发 finish：用 URL 标记跳过那一次，别把刚写的 proxy_error 抹掉。
    let finishedUrl = ''
    try { finishedUrl = wc.getURL() } catch { /* ignore */ }
    if (!failedLoadUrls.delete(finishedUrl)) {
      try {
        const status = getStore(tab.storeId)?.status
        if (status === StoreStatus.PROXY_ERROR || status === StoreStatus.LAUNCHING) {
          updateStoreStatus(tab.storeId, StoreStatus.OFFLINE)
        }
      } catch { /* 店铺已删除时忽略 */ }
    }
    scheduleLoginDetection(tab.storeId)
  })
  wc.on('did-start-loading', () => {
    if (displayedStoreId === tab.storeId) emit(EVENT_CHANNELS.BROWSER_LOADING_CHANGED, { storeId: tab.storeId, tabId: tab.id, isLoading: true })
    // 标签栏的 loading 点/地址栏的刷新→停止按钮都读 tabSnapshot：只在导航完成后 emit 会让
    // 用户在整个加载期间看到"没在加载"，停止按钮也就永远不出现。
    emitTabs(tab.storeId)
  })
  wc.on('did-stop-loading', () => {
    if (displayedStoreId === tab.storeId) emit(EVENT_CHANNELS.BROWSER_LOADING_CHANGED, { storeId: tab.storeId, tabId: tab.id, isLoading: false })
    emitTabs(tab.storeId)
    scheduleLoginDetection(tab.storeId)
  })
  // 页面加载失败在主进程侧留痕（2026-10-16 审查 P2-6）：渲染层诊断浮层只活在当前渲染进程，
  // 重启即消失；这里记录让诊断包里的 app.log 也能查到「哪个店、哪个标签页、因为什么失败」。
  // 判据与浮层同源（@shared/view-state.classifyLoadFailure）：子框架失败、被取消的加载都不算整页失败。
  wc.on('did-fail-load', (_e, code, desc, url, isMainFrame) => {
    const reason = classifyLoadFailure({ errorCode: code, errorDescription: desc, isMainFrame })
    if (!reason) return
    // 代理/隧道/认证类失败是店铺级问题：写进状态机，让店铺徽标显示「代理异常」，
    // 而不是只留一条日志。did-finish-load 成功后会清回 offline。
    if (isMainFrame && isProxyLoadFailure(desc)) {
      failedLoadUrls.add(String(url || ''))
      try { updateStoreStatus(tab.storeId, StoreStatus.PROXY_ERROR) } catch { /* 店铺已删除 */ }
    } else if (isMainFrame) {
      // 非代理类整页失败也要结束「启动中」，否则徽标会一直停在启动中。
      try {
        if (getStore(tab.storeId)?.status === StoreStatus.LAUNCHING) updateStoreStatus(tab.storeId, StoreStatus.OFFLINE)
      } catch { /* 店铺已删除 */ }
    }
    logMain('warn', `[webview] load failed store=${tab.storeId.slice(0, 16)} tab=${tab.id.slice(0, 16)} code=${code} reason=${reason.slice(0, 120)} url=${formatViewUrl(url).slice(0, 120)}`)
  })
  wc.on('render-process-gone', (_e, details) => {
    // 主动冷回收/关标签页会先从 Tab 上解绑 guest，再调用 wc.close()。
    // Electron 随后仍可能发出 render-process-gone；这不是页面崩溃，不能让
    // 已经不在 browserStates 的旧 guest 进入自动 reload，否则会重新拉起孤儿
    // renderer，表现为店铺已回收但 WebContents/内存不降反升。
    const currentState = browserStates.get(tab.storeId)
    if (tab.webContents !== wc || currentState?.tabs.get(tab.id) !== tab) return
    logMain('error', `store tab renderer gone store=${tab.storeId} tab=${tab.id} reason=${details.reason} exitCode=${details.exitCode} url=${String(tab.url).slice(0, 120)}`)
    emit(EVENT_CHANNELS.BROWSER_CRASHED, { storeId: tab.storeId, tabId: tab.id, reason: details.reason })
    if (details.reason === 'clean-exit') return
    const now = Date.now()
    if (now - (tabReloadGuard.get(tab.id) || 0) < TAB_RELOAD_MIN_INTERVAL_MS) {
      logMain('warn', `store tab ${tab.id} 短时间内再次崩溃，跳过自动重载（防重载死循环）`)
      return
    }
    tabReloadGuard.set(tab.id, now)
    try { if (!wc.isDestroyed()) wc.reload() } catch { /* ignore */ }
  })
  wc.on('unresponsive', () => logMain('error', `store tab unresponsive store=${tab.storeId} tab=${tab.id} url=${String(tab.url).slice(0, 120)}`))
  wc.on('responsive', () => logMain('info', `store tab responsive store=${tab.storeId} tab=${tab.id}`))
  wc.once('destroyed', () => {
    if (tab.webContents === wc) detachGuestWebContents(tab, false)
  })
  try {
    registerFingerprintTarget(tab.storeId, tab.id, wc)
    setFingerprintTargetActive(tab.storeId, tab.id, browserStates.get(tab.storeId)?.activeTabId === tab.id)
  } catch { /* ignore */ }
  notifyGuestWaiters(tab)
  saveTabToDatabase(tab)
  emitTabs(tab.storeId)
  scheduleLoginDetection(tab.storeId)
}

const loginDetectionTimers = new Map<string, ReturnType<typeof setTimeout>>()
/**
 * 失败加载的 URL 标记（2026-11-10）：Electron 在主框架加载失败后还可能补发
 * did-finish-load（错误页），如果无条件在那里清 proxy_error，刚写进去的状态会被立刻抹掉。
 * 失败时记下 URL，错误页那次 finish 消费标记并跳过清理；下一次真正成功的加载才清。
 */
const failedLoadUrls = new Set<string>()

/** 页面完成导航后自动复核登录态；未确认登录的店铺保持 offline。 */
function scheduleLoginDetection(storeId: string, delayMs = 300): void {
  const previous = loginDetectionTimers.get(storeId)
  if (previous) clearTimeout(previous)
  const timer = setTimeout(() => {
    loginDetectionTimers.delete(storeId)
    // 动态导入避免 window-manager ↔ platform-login-service 的模块初始化环。
    void import('../platform-adapters/platform-login-service')
      .then(({ detectStoreLoginStatus }) => detectStoreLoginStatus(storeId))
      .then(result => {
        // 扫码/验证码登录可能只更新当前页面状态而不触发导航；未确认登录时继续
        // 低频复核，直到店铺关闭或检测到 LOGGED_IN。
        if (browserStates.has(storeId) && result.status !== 'LOGGED_IN') scheduleLoginDetection(storeId, 3000)
      })
      .catch(() => { /* 页面未就绪/平台未支持时保持 offline */ })
  }, delayMs)
  loginDetectionTimers.set(storeId, timer)
}

function scheduleGuestClose(wc: Electron.WebContents): void {
  if (wc.isDestroyed()) return
  const existing = pendingGuestCloseTimers.get(wc.id)
  if (existing) clearTimeout(existing)
  // BROWSER_DISPLAY_CHANGED/BROWSER_TAB_UPDATED must reach the host Renderer first so
  // Vue can remove the corresponding <webview>. The timeout is only a leak guard for
  // a stale element or a host render that is already recovering.
  const timer = setTimeout(() => {
    pendingGuestCloseTimers.delete(wc.id)
    try { if (!wc.isDestroyed()) wc.close() } catch { /* guest 已由 DOM 卸载 */ }
  }, 250)
  if (typeof (timer as any).unref === 'function') (timer as any).unref()
  pendingGuestCloseTimers.set(wc.id, timer)
  wc.once('destroyed', () => {
    const pending = pendingGuestCloseTimers.get(wc.id)
    if (pending) {
      clearTimeout(pending)
      pendingGuestCloseTimers.delete(wc.id)
    }
  })
}

function detachGuestWebContents(tab: Tab, close = true): void {
  const wc = tab.webContents
  if (wc) {
    if (guestTabs.get(wc.id) === tab) guestTabs.delete(wc.id)
    try { unregisterFingerprintTarget(tab.storeId, tab.id) } catch { /* ignore */ }
    tab.webContents = undefined
    tab.guestWebContentsId = undefined
    tab.guestAttached = false
    if (close) {
      scheduleGuestClose(wc)
    }
  } else {
    tab.guestAttached = false
  }
  notifyGuestWaiters(tab)
  emitTabs(tab.storeId)
}


/**
 * 激活标签页：只更新"当前活动页"的元数据并发事件。
 * 页面可见性由 Renderer 依据这些状态切换 webview 的显示层级，主进程不再挂/摘原生 View。
 */
export function activateTab(storeId: string, tabId: string): void {
  const state = browserStates.get(storeId)
  if (!state) throw new Error('Browser not open for this store')
  const tab = state.tabs.get(tabId)
  if (!tab) throw new Error('Tab not found')
  // 内部页（采集专用页 / 后台工作页）不是用户的标签页，不能被激活成"当前页"：
  // 否则标签栏会高亮一个看不见的页，截图/地址栏也会指错对象。
  if (tab.internal === true) {
    storeLifecycle.used(storeId, 'background')
    // 静默空操作排障困难：留一条 debug 级痕迹，谁在激活内部页一眼可见（2026-10-21 审查 P2）
    logMain('info', `[browser] activateTab 落在内部页，忽略 store=${storeId} tab=${tabId} internal=true worker=${tab.worker === true}`)
    return
  }

  state.activeTabId = tabId
  tab.lastActiveAt = Date.now()
  for (const item of state.tabs.values()) setFingerprintTargetActive(storeId, item.id, item.id === tabId)
  storeLifecycle.used(storeId, displayedStoreId === storeId ? 'displayed' : 'background')
  applyStoreBackgroundThrottling(storeId)
  scheduleStoreReap(storeId)

  const db = getDatabase()
  db.prepare('UPDATE tabs SET last_active_at = ?, updated_at = ? WHERE id = ?')
    .run(Date.now(), Date.now(), tabId)
  emitTabs(storeId)
}

/**
 * 关闭标签页
 */
export function closeTab(storeId: string, tabId: string): void {
  const state = browserStates.get(storeId)
  /**
   * 店铺浏览器没开着（或这张页已不在内存）时收到关闭：IPC 仍会回 success。
   * 此前这里直接 return，库里的 tabs 行还在——下次开店/重启这张页又"复活"，等于一次静默的假关闭
   * （2026-12-05 审查）。现在把该店名下的这一行一并清掉，关闭请求永不落空。
   */
  const forgetStoredRow = (): void => {
    try { getDatabase().prepare('DELETE FROM tabs WHERE id = ? AND store_id = ?').run(tabId, storeId) } catch { /* 库不可用时保持原行为 */ }
  }
  if (!state) { forgetStoredRow(); return }
  const tab = state.tabs.get(tabId)
  if (!tab) { forgetStoredRow(); return }

  /**
   * 后台页（worker）不是用户的标签页：没有 DOM guest、没有落库行、也不参与标签栏重排。
   * 直接交给后台页模块销毁窗口与登记；它会通知生命周期钩子在「最后一个页面关掉」时
   * 回收 browserState。
   */
  if (tab.worker === true) {
    destroyBackgroundPageTab(storeId, tabId, { destroyWindow: true })
    return
  }

  // 关之前记一笔：Ctrl+Shift+T / 标签右键「重新打开」从这里取。采集页与空白页不记。
  if (shouldRememberClosedTab(tab)) {
    closedTabsByStore.set(storeId, pushClosedTab(closedTabsByStore.get(storeId) || [], {
      url: tab.url,
      title: tab.title,
      closedAt: Date.now()
    }))
  }

  detachGuestWebContents(tab)
  tabReloadGuard.delete(tabId)
  inPageSaveAt.delete(tabId)
  const pendingSave = inPageSaveTimers.get(tabId)
  if (pendingSave) clearTimeout(pendingSave)
  inPageSaveTimers.delete(tabId)

  state.tabs.delete(tabId)
  getDatabase().prepare('DELETE FROM tabs WHERE id = ?').run(tabId)
  // 采集专用页被关掉（用户手动关/采集归还）：同步清掉登记，避免拿着死 id 去找页面
  if (collectionTabs.get(storeId) === tabId) collectionTabs.delete(storeId)

  // 重排只改内存会让"重启恢复顺序"错乱：orderIndex 同步落库
  const db = getDatabase()
  const orderStmt = db.prepare('UPDATE tabs SET order_index = ?, updated_at = ? WHERE id = ?')
  let idx = 0
  for (const t of Array.from(state.tabs.values()).sort((a, b) => a.orderIndex - b.orderIndex)) {
    t.orderIndex = idx
    try { orderStmt.run(idx, Date.now(), t.id) } catch { /* 落库失败不阻塞关闭 */ }
    idx++
  }

  if (state.activeTabId === tabId) {
    state.activeTabId = null
    // internal 采集页不属于用户标签栏，也不能成为 activeTabId；
    // 关闭最后一个可见页时保留采集 browserState，但活动页必须保持为空。
    const next = Array.from(state.tabs.values())
      .filter(item => item.internal !== true)
      .sort((a, b) => a.orderIndex - b.orderIndex)[0]
    if (next) activateTab(storeId, next.id)
  }
  const hasVisibleTabs = Array.from(state.tabs.values()).some(item => item.internal !== true)
  const hasInternalTabs = Array.from(state.tabs.values()).some(item => item.internal === true)
  if (!hasVisibleTabs && !hasInternalTabs) {
    // 关闭最后一个可见标签时释放空 browserState/WebContents；店铺 Session、Cookie 和持久化
    // 会话数据不在这里清理。此时该店 tabs 行也已被 closeTab 清空，下次打开会新建首页。
    closeStoreBrowser(storeId)
    return
  }
  emitTabs(storeId)
}

export interface CloseTabsInput {
  mode: 'ids' | 'others' | 'all'
  tabIds?: string[]
  keepTabId?: string
  includePinned?: boolean
}

export interface CloseTabsResult {
  closed: number
  /** 因「一键操作默认保留固定标签」而跳过的数量，渲染层要如实告诉用户 */
  skippedPinned: number
  remaining: number
  /** 没有可关闭的标签页（空标签栏 / 选中的都已不存在） */
  nothingToClose: boolean
}

/**
 * 批量关闭标签页（多选 / 关闭其他 / 关闭全部）。
 *
 * 规则：
 *   · 只作用于该店铺自己的标签；采集专用页（internal）不参与，关掉它会打断正在跑的采集；
 *   · `ids` 是用户明确点选的集合，固定标签也关；
 *   · `others` / `all` 是一键操作，默认保留固定标签（`includePinned=true` 才一起关）；
 *   · 关闭集合在 Main 侧按当前真实标签计算，不信任渲染层可能过期的列表。
 *
 * 「关哪些 / 保留哪些 / 跳过多少」的纯决策在 `./tab-close-plan`（零 electron/node 依赖、可单测）；
 * 这里只负责取快照、依次执行、按执行后的真实 state 统计，并保持对外契约不变。
 */
export function closeTabs(storeId: string, input: CloseTabsInput): CloseTabsResult {
  const state = browserStates.get(storeId)
  if (!state) return { closed: 0, skippedPinned: 0, remaining: 0, nothingToClose: true }

  // 先取快照（先拷贝再逐个关：closeTab 会改 state.tabs，遍历 Map 时删元素不可靠）。
  // worker 页（后台工作页）永远不进关闭候选：它对渲染层不可见，「关闭全部/关闭其他」
  // 的语义是"用户的标签页"，绝不能把正在跑的后台任务顺手杀掉。
  const plan = planTabClose(Array.from(state.tabs.values()).filter(tab => tab.worker !== true), input)
  const includePinned = input.includePinned === true
  for (const tabId of plan.targetIds) closeTab(storeId, tabId)

  const remaining = Array.from(state.tabs.values()).filter(tab => tab.internal !== true).length
  const result: CloseTabsResult = {
    closed: plan.targetIds.length,
    skippedPinned: plan.skippedPinnedIds.length,
    remaining,
    nothingToClose: plan.nothingToClose
  }
  logMain('info', `[tabs] closeMany store=${storeId} mode=${input.mode} asked=${input.tabIds?.length ?? '-'} includePinned=${includePinned} -> closed=${result.closed} skippedPinned=${result.skippedPinned} remaining=${result.remaining}`)
  return result
}

export interface ReopenClosedTabResult {
  reopened: boolean
  tabId?: string
  url?: string
  /** none = 没有关闭记录；store_closed = 店铺已关，先打开店铺再恢复 */
  reason?: 'none' | 'store_closed'
}

/**
 * 恢复最近关闭的标签页（Ctrl+Shift+T / 右键菜单）。
 *
 * 只从栈里取**最近一条**；店铺已经整体关闭时不擅自拉起浏览器（会跳过用户的打开流程），
 * 如实回 `store_closed`，由界面提示先打开店铺。
 */
export function reopenClosedTab(storeId: string): ReopenClosedTabResult {
  const stack = closedTabsByStore.get(storeId) || []
  const entry = peekClosedTab(stack)
  if (!entry) return { reopened: false, reason: 'none' }
  if (!browserStates.has(storeId)) return { reopened: false, reason: 'store_closed' }
  try {
    const tabId = createTab(storeId, entry.url)
    closedTabsByStore.set(storeId, popClosedTab(stack))
    logMain('info', `[tabs] reopen store=${storeId} tab=${tabId} url=${formatViewUrl(entry.url)}`)
    return { reopened: true, tabId, url: entry.url }
  } catch (error) {
    logMain('warn', `[tabs] reopen failed store=${storeId}: ${String((error as Error)?.message || error).slice(0, 160)}`)
    return { reopened: false, reason: 'none' }
  }
}

/** 固定标签页 */
export function setTabPinned(storeId: string, tabId: string, pinned: boolean): void {  const state = browserStates.get(storeId)
  if (!state) return
  const tab = state.tabs.get(tabId)
  if (!tab) return
  // worker 页不是用户的标签页：没有落库行，pin 它毫无意义还可能把状态写歪（对 activateTab 的 internal 空操作同款口径）
  if (tab.worker === true) return
  tab.isPinned = pinned
  getDatabase().prepare('UPDATE tabs SET is_pinned = ?, updated_at = ? WHERE id = ?')
    .run(pinned ? 1 : 0, Date.now(), tabId)
  emitTabs(storeId)
}

/** 标签页重排 */
export function reorderTabs(storeId: string, orderedTabIds: string[]): void {
  const state = browserStates.get(storeId)
  if (!state) return
  const db = getDatabase()
  const stmt = db.prepare('UPDATE tabs SET order_index = ?, updated_at = ? WHERE id = ?')
  // 传入不完整时，未传入的按原顺序排后面——避免 order 重复导致恢复顺序错乱
  const seen = new Set<string>()
  let index = 0
  for (const tabId of orderedTabIds) {
    const tab = state.tabs.get(tabId)
    // worker 页不参与重排（无落库行、不进标签栏；写它的 orderIndex 是在动看不见的状态）
    if (tab && tab.worker !== true && !seen.has(tabId)) {
      seen.add(tabId)
      tab.orderIndex = index
      stmt.run(index, Date.now(), tabId)
      index++
    }
  }
  for (const tab of Array.from(state.tabs.values()).filter(item => item.worker !== true).sort((a, b) => a.orderIndex - b.orderIndex)) {
    if (seen.has(tab.id)) continue
    tab.orderIndex = index
    try { stmt.run(index, Date.now(), tab.id) } catch { /* ignore */ }
    index++
  }
  emitTabs(storeId)
}

/**
 * 标签页导航（§10.1 scheme 白名单：assertNavigableUrl 见 @shared/navigation）
 */
export function navigateTab(storeId: string, tabId: string, url: string): void {
  const state = browserStates.get(storeId)
  if (!state) throw new Error('Browser not open for this store')
  const tab = state.tabs.get(tabId)
  if (!tab) throw new Error('Tab not found')
  // worker 页（后台工作页）的导航由后台页模块自己管理；渲染层不允许把隐藏页导走——
  // 否则一次渲染层状态错乱就能把正在跑的后台任务劫持到任意 URL（2026-10-21 审查 P1-6）。
  if (tab.worker === true) throw new Error('后台运行页由系统管理，不允许导航')

  const safeUrl = assertNavigableUrl(url)
  tab.url = safeUrl
  saveTabToDatabase(tab)
  emitTabs(storeId)
  if (tab.webContents && !tab.webContents.isDestroyed()) {
    void tab.webContents.loadURL(safeUrl).catch(() => { /* 错误由页面呈现 */ })
  }
}

/**
 * 采集落点元素的定位信息（右键「元素定位信息」）。
 *
 * 做三件事：页面内高亮目标元素（让用户看清选中的是哪一层）、把整理好的锚点写进系统剪贴板
 * （用户直接粘进档案常量文件）、并留一条日志（事后能查"当时采到的原始数据是什么"）。
 *
 * 为什么把结果写**剪贴板 + 日志**而不是弹对话框：
 * ① 弹原生对话框要打断用户，而取锚点往往要连续采好几个元素，一次一弹很烦；
 * ② 剪贴板是"抄进代码"最短的路径；
 * ③ 日志记一条**结构化摘要**（命中/未命中 + 锚点数量）保证"采过"这件事可追溯——
 *    原始 DOM 文本与页面 URL 不进日志（那是把店铺业务数据写进日志文件）。
 */
async function probeElementAt(wc: Electron.WebContents, point: { x: number; y: number }): Promise<void> {
  try {
    const result = await wc.executeJavaScript(buildElementProbeScript(point.x, point.y)) as ElementProbeResult
    const text = formatElementProbe(result)
    if (result.ok) {
      clipboard.writeText(text)
      // 只记结构化摘要：原始结果含页面 DOM 文本与整段 URL，落盘即是把业务数据写进日志
      logMain('info', `[probe] 元素定位信息已采集并写入剪贴板 tab=${wc.id} hit=true tag=${result.tag || ''} anchors=${countProbeAnchors(result)}`)
    } else {
      // 采集失败（落点没元素）不当异常：页面还没加载完、点到空白处都是正常情况，
      // 留痕即可，别打断用户
      logMain('warn', `[probe] 元素定位信息采集未命中 tab=${wc.id} hit=false reason=${result.reason || 'unknown'} point=${point.x},${point.y}`)
    }
  } catch (err) {
    // 注入失败（页面正在导航/崩溃）如实留痕，不抛给 Electron 的事件回调
    logMain('warn', `[probe] 元素定位信息采集失败 tab=${wc.id}: ${String(err)}`)
  }
}

/** 探针可用锚点计数（文案/属性/稳定类名三层），只用于日志摘要 */
function countProbeAnchors(result: ElementProbeResult): number {
  return (result.textAnchor ? 1 : 0)
    + Object.keys(result.attrs || {}).length
    + (result.stableClasses || []).length
}

/**
 * 在店铺页面上启动「拾取元素」，等用户点一下目标元素后返回锚点。
 *
 * 与 probeElementAt（右键采集）的关系：两者共用同一份锚点提取逻辑（element-anchor-js），
 * 保证"右键看到的"和"拾取填进去的"是同一条选择器。区别在触发方式——右键是即取即走，
 * 拾取是编排器里的按钮，走 IPC 把结果送回渲染层直接填进参数框。
 *
 * 调用方（渲染层）负责先切到 picker-mode：编排器贴右保留，原生视图重挂并让出
 * 右侧 560px。这里只做"页面里已经可见"之后的等待，不负责布局。
 */
export async function pickElementFromActiveTab(storeId: string, mode: PickMode): Promise<ElementPickResult> {
  const state = browserStates.get(storeId)
  if (!state) return { ok: false, reason: 'NO_STORE_PAGE' }
  const tab = state.activeTabId ? state.tabs.get(state.activeTabId) : null
  const wc = tab?.webContents
  if (!wc || wc.isDestroyed() || !tab?.guestAttached) return { ok: false, reason: 'BROWSER_NOT_READY' }

  try {
    // 先把键盘焦点交给页面：拾取层挂在页面里，Esc 取消也只监听页面内的 keydown。
    // 视图刚被重新挂上时焦点往往还在主窗口的渲染层上，不主动聚焦的话用户按 Esc
    // 页面上毫无反应，只能干等到 120s 超时——而"以为按了取消、其实没有"是最糟的组合。
    wc.focus()
    // 拾取期间页面导航（用户点了链接/页面自己跳）会让注入的等待层丢失，
    // 主进程侧没有取消通道，只能等 120s 超时。监听导航并在页面里主动 finish，
    // 让拾取立刻返回 PICK_NAVIGATED 而不是干等两分钟。
    const NAVIGATED_RESULT = '__shopilot_pick_navigated__'
    const onNav = () => {
      try {
        void wc.executeJavaScript(
          `(window.${NAVIGATED_RESULT} && window.${NAVIGATED_RESULT}({ ok: false, reason: 'PICK_NAVIGATED' }))`
        ).catch(() => undefined)
      } catch { /* 页面已销毁就等注入 promise 自然失败 */ }
    }
    wc.on('did-start-navigation', onNav)
    try {
      const result = await wc.executeJavaScript(buildElementPickerScript(mode, 120000, NAVIGATED_RESULT)) as ElementPickResult
      logMain('info', `元素拾取 store=${storeId} mode=${mode} :: ${describePickResult(result, mode)}`)
      return result
    } finally {
      wc.removeListener('did-start-navigation', onNav)
    }
  } catch (err) {
    // 注入失败（页面正在导航/崩溃）如实返回原因，不让异常冒到 IPC 层变成 INTERNAL_ERROR
    logMain('warn', `元素拾取失败 store=${storeId} mode=${mode}: ${String(err)}`)
    return { ok: false, reason: 'INJECT_FAILED' }
  } finally {
    // 焦点交还工作台：拾取前把焦点给了页面，回填后用户要立刻在编排器里打字。
    // 渲染层 finally 里也会 window.focus()，这里是主进程侧的双保险。
    try {
      if (hostWindow && !hostWindow.isDestroyed()) hostWindow.webContents.focus()
    } catch { /* ignore */ }
  }
}

/**
 * 给一个店铺页面挂上右键菜单（主窗口标签页与独立窗口共用）。
 *
 * `deps` 传函数而不是对象：动作要用的 wc 与回调都在运行期才确定（标签页会被切换/关闭），
 * 挂载时先不求值更不容易被后续改动引到过期对象上。
 *
 * 与平台自带右键菜单的关系（如实说明，别指望"完全接管"）：
 * 本监听器由浏览器进程在 `context-menu` 事件上回调，**若页面自己 `preventDefault()` 了这个事件，
 * 浏览器就不会走到这里**（Electron/Chromium 的既有行为），此时本菜单不会弹出——
 * 所以「重新加载 / 强制重新加载」在封右键的页面上不可用（工具条上的 ⟳ 与 Ctrl+R 不受影响，仍可用）。
 */
function attachStoreContextMenu(
  wc: Electron.WebContents,
  deps: () => StoreMenuDeps,
  opts?: { isStandalone?: boolean }
): void {
  wc.on('context-menu', (_e, params: StoreContextMenuParams) => {
    // 菜单弹在窗口上：窗口已被销毁时不弹（避免"无主菜单"卡住主进程）
    const win = BrowserWindow.fromWebContents(wc)
    if (!win || win.isDestroyed()) return
    try {
      const input = toStoreMenuInput(params, {
        canGoBack: wc.canGoBack(),
        canGoForward: wc.canGoForward()
      }, { isStandalone: opts?.isStandalone })
      const items = buildStoreContextMenu(input)
      // 翻译成 Electron 模板（enabled 契约见 toElectronMenuTemplate 的说明）
      const menu = Menu.buildFromTemplate(toElectronMenuTemplate(items, (id) => {
        try { runStoreMenuAction(id, deps(), { linkUrl: input.linkUrl, probePoint: input.probePoint }) }
        catch (err) { logMain('warn', `store context menu action ${id} failed: ${String(err)}`) }
      }))
      menu.popup({ window: win })
    } catch (err) {
      // 这个回调是 Electron 从浏览器进程同步调起的：异常逃出去会变成主进程 uncaughtException，
      // 表现为"菜单静默不出现"而用户毫无线索。这里兜住并留痕（页面本身不受影响）。
      logMain('error', `store context menu build/popup failed tab=${wc.id}: ${String(err)}`)
    }
  })
}

/**
 * 给店铺页面挂上键盘快捷键：Ctrl+R 重新加载、Ctrl+Shift+R 强制重新加载。
 *
 * 为什么要有这一道（与右键菜单并存）：右键菜单的触发依赖页面**没有**吞掉 `contextmenu`
 * 事件（详见 attachStoreContextMenu 的说明），一旦某个平台页面 `preventDefault()` 了它，
 * 菜单就不会弹，用户就完全没有"重载"的入口了。键盘事件走的是 `before-input-event`，
 * 在页面拿到按键**之前**由主进程处理，不受页面脚本影响，所以它才是那项能力的可靠兜底。
 * （工具条上的 ⟳ 也是兜底之一，但用户点进页面后手在键盘上时这个更顺手。）
 */
function attachStoreReloadShortcuts(wc: Electron.WebContents): void {
  wc.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return
    // 按住不放会连续 keyDown：只认第一次，否则会连着重载（在跑自动化的页面上尤其难受）
    if (input.isAutoRepeat) return
    // 只认 Ctrl+R / Ctrl+Shift+R（macOS 上是 Cmd，语义与浏览器一致）
    const mod = process.platform === 'darwin' ? input.meta : input.control
    if (!mod) return
    // 用 code（物理键位）判断，避免非拉丁键盘布局下 key 不是 'r' 而漏判；
    // code 缺失时退回 key 判断（两者取或，宁可多认也别漏）
    const isR = input.code === 'KeyR' || String(input.key).toLowerCase() === 'r'
    if (!isR) return
    event.preventDefault()
    try {
      if (input.shift) wc.reloadIgnoringCache()
      else wc.reload()
    } catch (err) {
      logMain('warn', `store reload shortcut failed tab=${wc.id}: ${String(err)}`)
    }
  })
}

/**
 * 店铺页面内的「关闭标签页」快捷键。
 *
 * 和重载快捷键同一个理由：页面脚本可以吞掉 keydown，但吞不掉 before-input-event，
 * 所以用户点进店铺页面后（焦点在 guest 里）仍然能关标签：
 *   Ctrl+W       关当前标签（与浏览器一致，不需要确认）
 *   Ctrl+Shift+W 关闭全部（批量 → 交给渲染层弹二次确认）
 *   Ctrl+Alt+W   关闭其他（批量 → 同上）
 *
 * 独立窗口不挂这一套：它没有多标签，Ctrl+W 的语义应该是关窗口，不在本能力范围内。
 */
function attachTabCloseShortcuts(wc: Electron.WebContents, storeId: string, tabId: string): void {
  wc.on('before-input-event', (event, input) => {
    logInputDiagnostic(`before-input-event wc=${wc.id} store=${storeId} tab=${tabId} ${describeBeforeInput(input)}`)
    if (input.type !== 'keyDown') return
    if (input.isAutoRepeat) return
    const mod = process.platform === 'darwin' ? input.meta : input.control
    if (!mod) return
    const isW = input.code === 'KeyW' || String(input.key).toLowerCase() === 'w'
    if (!isW) return
    event.preventDefault()
    try {
      if (input.shift) {
        logInputDiagnostic(`shortcut action=close-all wc=${wc.id} store=${storeId} tab=${tabId} prevented=true`)
        emitToRenderer(EVENT_CHANNELS.BROWSER_TAB_CLOSE_REQUESTED, { storeId, tabId, mode: 'all' })
      } else if (input.alt) {
        logInputDiagnostic(`shortcut action=close-others wc=${wc.id} store=${storeId} tab=${tabId} prevented=true`)
        emitToRenderer(EVENT_CHANNELS.BROWSER_TAB_CLOSE_REQUESTED, { storeId, tabId, mode: 'others' })
      } else {
        logInputDiagnostic(`shortcut action=close-current wc=${wc.id} store=${storeId} tab=${tabId} prevented=true`)
        closeTab(storeId, tabId)
      }
    } catch (err) {
      logMain('warn', `store close-tab shortcut failed tab=${wc.id}: ${String(err)}`)
    }
  })
}

/**
 * 页面内「浏览工具」快捷键（2026-11-08）。
 *
 *   Ctrl+F        打开页面内查找条
 *   Esc           通知宿主收起扩展/下载等浮层（页面自己的 Esc 逻辑仍可执行）
 *
 * 缩放已按产品要求移除（0.9.57），Ctrl+ +/-/0 在这里直接吞掉，不再转发。
 *
 * 和重载/关标签同一个理由：焦点在 guest 里时，keydown 会被页面脚本吞掉（平台后台
 * 普遍注册了自己的快捷键），只有 before-input-event 能在页面之前拦到。
 */
function attachBrowserToolShortcuts(wc: Electron.WebContents, storeId: string, tabId: string): void {
  wc.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return
    // 按住不放会连发 keyDown：查找条若跟着连开/缩放跟着连跳，手感会很差
    if (input.isAutoRepeat) return
    const mod = process.platform === 'darwin' ? input.meta : input.control
    // code（物理键位）优先，避免非拉丁布局下 key 不是 f / = / - 而漏判；缺失时退回 key
    const code = String(input.code || '')
    const key = String(input.key || '').toLowerCase()
    const emitShortcut = (action: string, index?: number): void => {
      event.preventDefault()
      emitToRenderer(EVENT_CHANNELS.BROWSER_SHORTCUT, {
        storeId,
        tabId,
        action,
        ...(typeof index === 'number' ? { index } : {})
      })
    }

    // F5 刷新 / Alt+←→ 前进后退：不带 Ctrl，先于下面的 mod 判断
    if (key === 'f5') { emitShortcut('reload'); return }
    if (!mod && !input.alt && !input.shift && (key === 'escape' || code === 'Escape')) {
      // 不 preventDefault：页面自己的 Esc 关闭弹窗仍要能用；宿主只收起自己的浮层。
      emitToRenderer(EVENT_CHANNELS.BROWSER_DISMISS_OVERLAYS, { storeId, tabId })
    }
    if (input.alt && !mod) {
      if (key === 'arrowleft') { emitShortcut('back'); return }
      if (key === 'arrowright') { emitShortcut('forward'); return }
    }

    // F11：窗口全屏（Chrome 同键位）。不带 Ctrl，所以放在 mod 判断之前。
    if (key === 'f11') { event.preventDefault(); toggleHostWindowFullscreen(); return }

    if (!mod) return

    // Ctrl+P：打印当前页。对话框由 Electron 直接弹，不经过渲染层——焦点在页面里时也立刻生效。
    if (!input.shift && !input.alt && (code === 'KeyP' || key === 'p')) {
      event.preventDefault()
      const printed = printTab(storeId, tabId)
      if (!printed.requested) logMain('warn', `[browser:print] 快捷键打印失败 store=${storeId} tab=${tabId} reason=${printed.reason || ''}`)
      return
    }

    // Ctrl+Shift+T：恢复最近关闭的标签页（浏览器通行快捷键）
    if (input.shift && !input.alt && (code === 'KeyT' || key === 't')) { emitShortcut('reopen-tab'); return }

    // 浏览器级动作：新建标签 / 定位地址栏 / 收藏当前页 / 数字键切标签
    if (!input.shift && !input.alt) {
      if (code === 'KeyT' || key === 't') { emitShortcut('new-tab'); return }
      if (code === 'KeyL' || key === 'l') { emitShortcut('focus-address'); return }
      // Ctrl+K 与 Ctrl+L 同义：Chrome 两者都能定位地址栏
      if (code === 'KeyK' || key === 'k') { emitShortcut('focus-address'); return }
      if (code === 'KeyD' || key === 'd') { emitShortcut('bookmark'); return }
      const digit = /^Digit([1-9])$/.exec(code) || /^([1-9])$/.exec(key)
      if (digit) { emitShortcut('activate-tab', Number(digit[1]) - 1); return }
    }
    if (key === 'tab') { emitShortcut(input.shift ? 'prev-tab' : 'next-tab'); return }

    if (code === 'KeyF' || key === 'f') {
      event.preventDefault()
      emitToRenderer(EVENT_CHANNELS.BROWSER_FIND_REQUESTED, { storeId, tabId })
      return
    }

    // 网页缩放已移除：吞掉 Ctrl+ +/-/0，避免 Chromium 默认缩放或菜单角色生效。
    if (!input.shift && !input.alt && (
      code === 'Equal' || code === 'NumpadAdd' || key === '+' || key === '=' ||
      code === 'Minus' || code === 'NumpadSubtract' || key === '-' ||
      code === 'Digit0' || code === 'Numpad0' || key === '0'
    )) {
      event.preventDefault()
      return
    }
  })
}

/**
 * 导航控制（地址栏 前进/后退/刷新/停止/硬刷新）
 */
/** 标签页静音（Chrome 的标签音频静音）：只作用于该 guest，并立刻广播给标签栏。 */
export function setTabMuted(storeId: string, tabId: string, muted: boolean): void {
  const state = browserStates.get(storeId)
  const tab = state?.tabs.get(tabId)
  if (!tab) throw new Error('Tab not found')
  tab.muted = muted
  try {
    if (tab.webContents && !tab.webContents.isDestroyed()) tab.webContents.setAudioMuted(muted)
  } catch { /* guest 正在销毁：状态仍然记下，重挂时会按 tab.muted 重新套用 */ }
  emitTabs(storeId)
}

/** 窗口全屏（F11 与页面 HTML5 全屏共用）：force 缺省 = 切换。返回切换后的状态。 */
export function toggleHostWindowFullscreen(force?: boolean): boolean {
  if (!hostWindow || hostWindow.isDestroyed()) return false
  const next = typeof force === 'boolean' ? force : !hostWindow.isFullScreen()
  try { hostWindow.setFullScreen(next) } catch { return hostWindow.isFullScreen() }
  return next
}

export function tabNavigationControl(storeId: string, tabId: string, action: 'back' | 'forward' | 'reload' | 'stop' | 'hard-reload'): void {
  const state = browserStates.get(storeId)
  const tab = state?.tabs.get(tabId)
  if (!tab) throw new Error('Tab not found')
  const wc = tab.webContents
  if (!wc || wc.isDestroyed() || !tab.guestAttached) throw new Error('BROWSER_NOT_READY: 标签页 guest 尚未注册')
  if (action === 'back' && wc.canGoBack()) wc.goBack()
  if (action === 'forward' && wc.canGoForward()) wc.goForward()
  if (action === 'reload') wc.reload()
  // 停止只在真的在加载时调用：否则给用户一种"点了没反应"的错觉
  if (action === 'stop' && wc.isLoading()) wc.stop()
  if (action === 'hard-reload') wc.reloadIgnoringCache()
}

/** 独立窗口的「另存为 PDF」：与标签页同一套保存对话框与命名规则 */
async function saveStandalonePdf(win: BrowserWindow): Promise<void> {
  try {
    await savePdfFromWebContents(win.webContents)
  } catch (err) {
    logMain('warn', `[browser:savePdf] 独立窗口导出失败: ${String((err as Error)?.message || err).slice(0, 160)}`)
  }
}

/** 在独立窗口打开当前页（F-BROWSER-004 / §14 逃生入口） */
export function openStandaloneWindow(storeId: string, tabId?: string): void {
  // 独立窗口继续使用原有 persist:store_<storeId> partition；
  // 这里只通过 Facade 校验店铺并确保底层 Session 已登记，不改变窗口实现。
  getSession(storeId)
  const state = browserStates.get(storeId)
  const tab = tabId ? state?.tabs.get(tabId) : null
  const url = tab?.url && tab.url !== 'about:blank' ? tab.url : undefined

  const win = new BrowserWindow({
    width: 1200,
    height: 800,
    title: `ShopPilot - 独立窗口`,
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      // 独立窗口默认允许节流；只有可见交互或任务页面需要时再解除。
      backgroundThrottling: true,
      partition: `persist:store_${storeId}`
    }
  })
  applyStoreIsolationPolicies(win.webContents)
  const fingerprintTargetId = `standalone:${win.webContents.id}`
  try { registerFingerprintTarget(storeId, fingerprintTargetId, win.webContents) } catch (error) {
    logMain('warn', `[fingerprint] 独立窗口注入注册失败 store=${storeId}：${String((error as Error)?.message || error).slice(0, 160)}`)
  }

  // tab.url 建页时已过白名单；window.open 的 targetUrl 来自页面，必须再过一遍。
  // 首次导航要等 Session 就绪：代理/UA/客户端提示都在异步配置里，先加载会漏真实出口。
  if (url) {
    void waitForSessionReady(storeId).then(async () => {
      // 与主窗口 guest 同一条规矩：先等钩子装完再首次导航。
      await waitForFingerprintReady(win.webContents)
      try { win.loadURL(assertNavigableUrl(url)).catch(() => { /* 错误由页面呈现 */ }) } catch { /* 非法地址保持空白窗口 */ }
    }).catch(() => { /* Session 未就绪：保持空白窗口，不静默加载错误出口 */ })
  }
  win.webContents.setWindowOpenHandler(({ url: targetUrl }) => {
    try { win.loadURL(assertNavigableUrl(targetUrl)).catch(() => { /* 错误由页面呈现 */ }) } catch { /* 非法地址忽略 */ }
    return { action: 'deny' }
  })
  // 独立窗口的页面同样能主动导航：与主窗口标签页同一套白名单
  win.webContents.on('will-navigate', (event, targetUrl) => {
    if (isAllowedPageNavigation(targetUrl)) return
    event.preventDefault()
    logMain('warn', `[nav] 独立窗口页面主动跳转被拦截 store=${storeId} target=${String(targetUrl).slice(0, 200)}`)
  })
  // 独立窗口同样要拦服务端重定向（will-navigate 不覆盖 30x）。
  win.webContents.on('will-redirect', (event, targetUrl) => {
    if (isAllowedPageNavigation(targetUrl)) return
    event.preventDefault()
    logMain('warn', `[nav] 独立窗口页面重定向被拦截 store=${storeId} target=${String(targetUrl).slice(0, 200)}`)
  })

  // 独立窗口同样给右键菜单与重载快捷键：导航/重新加载/强制重新加载/编辑/链接/元素定位信息。
  // isStandalone=true → 不出现「在独立窗口打开当前标签页」（已经在这里了）。
  attachStoreContextMenu(win.webContents, () => ({
    wc: win.webContents,
    // 独立窗口没有多标签页，链接就在本窗口打开（与它自己的 window.open 策略一致）；
    // 同样过协议白名单
    openUrl: (u) => { try { win.loadURL(assertNavigableUrl(u)).catch(() => { /* 错误由页面呈现 */ }) } catch { /* ignore */ } },
    copyText: (t) => clipboard.writeText(t),
    probeElement: (pt) => { void probeElementAt(win.webContents, pt) },
    // 独立窗口没有标签 id：打印/导出直接作用在这个窗口的 WebContents 上（同一套 Electron API）
    print: () => { try { win.webContents.print({ printBackground: true, silent: false }) } catch (err) { logMain('warn', `[browser:print] 独立窗口打印失败: ${String((err as Error)?.message || err).slice(0, 160)}`) } },
    savePdf: () => { void saveStandalonePdf(win) },
    openStandalone: () => { /* 已在独立窗口，无需再用 */ }
  }), { isStandalone: true })
  attachStoreReloadShortcuts(win.webContents)

  // 登记独立窗口：删除/归档店铺时要能一起收敛（closeStoreBrowser 会销毁它们）
  const list = standaloneWindows.get(storeId) || new Set<BrowserWindow>()
  list.add(win)
  standaloneWindows.set(storeId, list)
  win.on('closed', () => {
    try { unregisterFingerprintTarget(storeId, fingerprintTargetId) } catch { /* 窗口关闭时幂等 */ }
    const current = standaloneWindows.get(storeId)
    current?.delete(win)
    if (current && current.size === 0) standaloneWindows.delete(storeId)
    scheduleAllStoreReaps()
  })
}

/**
 * 应用锁定时关闭所有独立店铺窗口。
 *
 * 独立窗口不在主窗口的 DOM 里，`setBrowserViewsVisible(false)` 管不到它；不关的话，
 * 锁屏之上仍留着一个已登录的店铺页，锁形同虚设（2026-11-29 审查）。锁定语义就是
 * "收起敏感界面"，这里与隐藏店铺视图一致，直接关闭（解锁后用户可重新打开）。
 */
export function closeStandaloneWindows(): number {
  let closed = 0
  for (const [, windows] of standaloneWindows) {
    for (const win of windows) {
      try {
        if (!win.isDestroyed()) { win.close(); closed += 1 }
      } catch { /* 单窗口关闭失败不阻塞其它窗口 */ }
    }
  }
  standaloneWindows.clear()
  return closed
}

/** Agent 观察只允许读取当前店铺的活动 guest；不接收任意 WebContents。 */
export function isBrowserTabMounted(storeId: string, tabId: string): boolean {
  const tab = browserStates.get(storeId)?.tabs.get(tabId)
  return !!tab?.webContents && tab.guestAttached === true &&
    !tab.webContents.isDestroyed() &&
    displayedStoreId === storeId &&
    browserStates.get(storeId)?.activeTabId === tabId &&
    !viewsHiddenForLock && !viewsHiddenForOverlay && !viewsHiddenForAgent
}

/** Agent drawer 是 DOM overlay，不影响主进程读取当前活动 guest。 */
export function isBrowserTabReadableForAgent(storeId: string, tabId: string): boolean {
  const tab = browserStates.get(storeId)?.tabs.get(tabId)
  return !!tab?.webContents && tab.guestAttached === true &&
    !tab.webContents.isDestroyed() &&
    displayedStoreId === storeId &&
    browserStates.get(storeId)?.activeTabId === tabId &&
    !viewsHiddenForLock
}

/** 任务事件推送通道（供 main/tasks 使用） */
export function emitToRenderer(channel: string, payload: unknown): void {
  emit(channel, payload)
}

/** 店铺浏览器打开监听（供任务引擎唤醒排队 run；单向依赖，避免环） */
export function getDisplayedStoreId(): string | null {
  return displayedStoreId
}

/**
 * 打开店铺时恢复上次保留的标签页（2026-11-30 用户要求：离开后保留、回来重新加载）。
 *
 * 旧口径（2026-10-16）是离开即关、回来只给一张干净首页；现在改为：
 *   · 关闭店铺浏览器只销毁 guest/内存状态，**保留 tabs 表里的标签行**；
 *   · 再次打开时按 order_index 恢复标签，活动页取 last_active_at 最新的一张；
 *   · URL 只在库里保存安全地址（非法 scheme 仍退化为 about:blank）；
 *   · 真正导航由渲染层挂载活动 tab 的 guest 后，用 registerWebview 返回的 pendingUrl 触发。
 *
 * 没有任何标签行时才创建一张店铺后台首页。
 */
function openInitialStoreTabs(storeId: string): void {
  const db = getDatabase()
  const rows = db.prepare(`
    SELECT id, url, title, is_pinned, order_index, last_active_at
    FROM tabs WHERE store_id = ? ORDER BY order_index ASC, created_at ASC
  `).all(storeId) as Parameters<typeof restoreTabsFromRows>[0]
  const state = browserStates.get(storeId)
  if (!state) return

  if (rows.length > 0) {
    const restored = restoreTabsFromRows(rows)
    for (const item of restored.tabs) {
      state.tabs.set(item.id, { ...item, storeId, guestAttached: false })
    }
    state.activeTabId = restored.activeTabId
    emitTabs(storeId)
    return
  }

  createFreshStoreTab(storeId)
}

/**
 * 建一张干净的店铺后台首页（仅在没有任何可恢复标签时调用）。
 * 地址非法时 createTab 自己会退化成 about:blank。
 */
function createFreshStoreTab(storeId: string): void {
  const db = getDatabase()
  const store = db.prepare('SELECT admin_url FROM stores WHERE id = ?').get(storeId) as { admin_url?: string } | undefined
  const tabId = createTab(storeId, store?.admin_url || undefined)
  const state = browserStates.get(storeId)
  if (state) state.activeTabId = tabId
}

function saveTabToDatabase(tab: Tab): void {
  // 采集专用页是**临时**的：不落库，否则下次开店/重启会被当成用户的标签页恢复出来
  if (tab.internal === true) return
  const db = getDatabase()
  const now = Date.now()
  const existing = db.prepare('SELECT id FROM tabs WHERE id = ?').get(tab.id)
  if (existing) {
    db.prepare(`
      UPDATE tabs SET url = ?, title = ?, is_pinned = ?, order_index = ?, last_active_at = COALESCE(?, last_active_at), updated_at = ?
      WHERE id = ?
    `).run(tab.url, tab.title, tab.isPinned ? 1 : 0, tab.orderIndex, tab.lastActiveAt ?? null, now, tab.id)
  } else {
    db.prepare(`
      INSERT INTO tabs (id, store_id, url, title, is_pinned, order_index, last_active_at, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(tab.id, tab.storeId, tab.url, tab.title, tab.isPinned ? 1 : 0, tab.orderIndex, tab.lastActiveAt ?? null, now, now)
  }
}

/**
 * 后台页与浏览器状态的衔接：最后一个后台页关掉后回收 browserState；
 * 还有页面（用户标签页或其它用途后台页）时只重新调度冷休眠。
 *
 * 重入防护：closeStoreBrowser → workerWindow.destroy() → 'closed' 回调 → destroyBackgroundPageTab
 * → 本钩子 → 「tabs 已空」再调 closeStoreBrowser，是同步重入链。closeStoreBrowser 幂等所以
 * 目前无害，但 DELETE/emitTabs/reap 会被执行两遍——显式挡掉，避免后续改动踩进真递归。
 */
let backgroundPageHookReentry = false
setBackgroundPageLifecycleHook((storeId: string) => {
  if (backgroundPageHookReentry) return
  const state = browserStates.get(storeId)
  if (!state) return
  if (state.tabs.size === 0) {
    backgroundPageHookReentry = true
    try { closeStoreBrowser(storeId) } finally { backgroundPageHookReentry = false }
  } else {
    scheduleAllStoreReaps()
  }
})

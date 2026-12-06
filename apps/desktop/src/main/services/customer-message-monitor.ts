import { createHash, randomUUID } from 'node:crypto'
import { BrowserWindow } from 'electron'
import type { WebContents } from 'electron'
import { onCustomerServiceSessionClosed, registerCustomerServiceWebContents, waitForCustomerServiceSessionReady } from '../browser/session-manager'
import { registerFingerprintTarget, unregisterFingerprintTarget, waitForFingerprintReady } from '../browser/fingerprint-injector'
import { applyStoreIsolationPolicies } from '../browser/isolation'
import { getStore, listStores } from '../stores/store-manager'
import { getDatabase } from '../db/database'
import { displayStore as displayStoreInMain, emitToRenderer, getDisplayedStoreId, isHostWindowFocused } from '../browser/window-manager'
import { EVENT_CHANNELS } from '@shared/contracts/ipc'
import {
  createCustomerAlertState,
  decideCustomerAlert,
  pickCustomerCheckDelayMs,
  type CustomerAlertDecision,
  type CustomerAlertState
} from '@shared/customer-message-alert'
import { Notification } from 'electron'
import {
  CUSTOMER_SERVICE_PLATFORMS,
  customerServiceSessionPartition,
  isAllowedCustomerServiceUrl,
  isCustomerMessageCheckFresh
} from '@shared/contracts/customer-service'
import { isAppLocked } from './security-manager'
import type {
  CustomerMessageCheck,
  CustomerMessageEvidence,
  CustomerMessageFreshness,
  CustomerMessageStatus,
  CustomerMessageStatusList
} from '@shared/contracts/customer-service'
import { logMain } from './logger'

export interface CustomerMessageProbeResult {
  documentReady: boolean
  messageContext: boolean
  unreadCount: number | null
  conversationCount: number | null
  unreadSignals: number
  conversationSignals: number
  loginSignals: number
}

/**
 * 后台页面最多等待一轮页面异步渲染：客服页面通常先渲染壳，再通过接口填充
 * 会话列表和未读徽标。没有数量证据时不能把「壳已出现」当成最终结果。
 */
export const CUSTOMER_MESSAGE_PROBE_TIMEOUT_MS = 15_000

/**
 * 失败结果的"冷却时间"：页面本身读不到消息时，没必要每 12/45 秒重新建隐藏页并加载平台。
 * 2026-11-02 内存优化：每家店的隐藏监控页约 150–300MB，4 家店常驻可达 900MB；
 * 登录失效/页面改版/无可核对计数这类结果按下面的节奏重试，其余时间释放隐藏页。
 * 用户手动点「刷新消息状态」或切到该店铺时仍然会立即检查（不走冷却）。
 */
export const CUSTOMER_MONITOR_RETRY_LOGIN_MS = 15 * 60_000
export const CUSTOMER_MONITOR_RETRY_CHANGED_MS = 5 * 60_000
export const CUSTOMER_MONITOR_RETRY_ERROR_MS = 2 * 60_000

export function customerMonitorRetryDelayMs(item: { status?: string | null } | null | undefined): number {
  const status = String(item?.status || '')
  if (!status || status === 'AVAILABLE' || status === 'CHECKING') return 0
  if (status === 'LOGIN_REQUIRED') return CUSTOMER_MONITOR_RETRY_LOGIN_MS
  if (status === 'PAGE_CHANGED' || status === 'NOT_VERIFIED') return CUSTOMER_MONITOR_RETRY_CHANGED_MS
  return CUSTOMER_MONITOR_RETRY_ERROR_MS
}

/**
 * 采集脚本只回传计数和布尔信号，绝不回传 body.innerText、聊天正文、昵称或完整 DOM。
 * 选择器只使用语义属性/关键词；平台的构建哈希 class 不会写入长期适配规则。
 */
/**
 * 注入客服页的"未读变化即上报"脚本（2026-10-16「实时检测店铺消息」）。
 *
 * 只在**数字真的变了**时才 console 一次，避免平台页面频繁重绘刷爆通道；
 * 取数顺序：标题里的未读数（多数平台都写标题）→ class/属性带 unread 的徽标（取最大）。
 * 取不到就不上报——宁可让轮询兜底，也不上报一个猜测值。
 */
export function buildCustomerUnreadWatcherScript(): string {
  return `(() => {
  if (window.__shopilotUnreadWatcher) return 'already'
  window.__shopilotUnreadWatcher = true
  const report = () => {
    let value = null
    const title = String(document.title || '')
    const patterns = [/[（(\\[]\\s*(\\d{1,4})\\s*[)）\\]]/, /(\\d{1,4})\\s*条?未读/]
    for (const pattern of patterns) {
      const hit = pattern.exec(title)
      if (hit) { value = Number(hit[1]); break }
    }
    if (value === null) {
      const nodes = Array.from(document.querySelectorAll('[class*=unread i],[class*=Unread],[data-unread]')).slice(0, 20)
      const counts = []
      for (const node of nodes) {
        const digits = /^(\\d{1,4})$/.exec(String(node.textContent || '').trim())
        if (digits) counts.push(Number(digits[1]))
      }
      if (counts.length) value = Math.max.apply(null, counts)
    }
    if (value === null || !isFinite(value) || value < 0) return
    if (value === window.__shopilotLastUnread) return
    window.__shopilotLastUnread = value
    console.log('__CUSTOMER_UNREAD__:' + value)
  }
  const observer = new MutationObserver(() => report())
  try { observer.observe(document.documentElement, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['class', 'title'] }) } catch (error) { /* 观察不到就靠轮询 */ }
  try { document.addEventListener('visibilitychange', report) } catch (error) { /* 同上 */ }
  report()
  return 'installed'
})()`
}

export function buildCustomerMessageProbeScript(keywords: readonly string[]): string {
  return `(() => {
    const normalize = value => String(value == null ? '' : value).replace(/\\s+/g, ' ').trim();
    const visible = el => {
      try {
        const rect = el.getBoundingClientRect();
        if (!(rect.width > 0 && rect.height > 0)) return false;
        const style = getComputedStyle(el);
        return style.display !== 'none' && style.visibility !== 'hidden' && style.opacity !== '0';
      } catch { return false; }
    };
    const parseExactCount = value => {
      const text = normalize(value);
      if (!text || /\\+/.test(text)) return null;
      const match = text.match(/(?:^|[^0-9])([0-9]{1,5})(?:$|[^0-9])/);
      if (!match) return null;
      const count = Number(match[1]);
      return Number.isSafeInteger(count) && count >= 0 && count <= 99999 ? count : null;
    };
    const walk = (root, out) => {
      if (!root || !root.querySelectorAll) return;
      for (const el of root.querySelectorAll('*')) {
        out.push(el);
        if (el.shadowRoot) walk(el.shadowRoot, out);
      }
    };
    const nodes = [];
    walk(document, nodes);
    const bodyText = normalize(document.body && document.body.innerText).slice(0, 12000).toLowerCase();
    const terms = ${JSON.stringify(keywords.map(value => String(value).toLowerCase()))};
    const contextTerms = ['客服', '会话', '消息', '聊天', '接待', 'customer service', 'conversation', 'chat', 'inbox'];
    const contextHits = [...new Set([...terms, ...contextTerms])].filter(term => term && bodyText.includes(term)).length;
    const loginTerms = ['请登录', '立即登录', '扫码登录', '登录后', '重新登录', 'sign in', 'log in', 'login'];
    const loginHits = loginTerms.filter(term => bodyText.includes(term)).length;
    const unreadNodes = nodes.filter(el => {
      if (!visible(el)) return false;
      const marker = normalize([el.id, el.className, el.getAttribute && el.getAttribute('aria-label'), el.getAttribute && el.getAttribute('data-testid'), el.getAttribute && el.getAttribute('data-test')].join(' ')).toLowerCase();
      return /unread|未读|消息数|待回复/.test(marker);
    });
    const unreadValues = unreadNodes.map(el => parseExactCount(el.innerText || el.textContent)).filter(value => value != null);
    const unreadCount = unreadValues.length ? Math.max(...unreadValues) : null;
    const conversationMarkers = /conversation|session|chat|message-list|客服|会话|接待|dialog/;
    const conversationNodes = nodes.filter(el => {
      if (!visible(el)) return false;
      const marker = normalize([el.id, el.className, el.getAttribute && el.getAttribute('role'), el.getAttribute && el.getAttribute('data-testid')].join(' ')).toLowerCase();
      return conversationMarkers.test(marker);
    });
    const itemNodes = nodes.filter(el => {
      if (!visible(el)) return false;
      const marker = normalize([el.id, el.className, el.getAttribute && el.getAttribute('role'), el.getAttribute && el.getAttribute('data-testid')].join(' ')).toLowerCase();
      return /conversation[-_ ]?item|session[-_ ]?item|chat[-_ ]?item|message[-_ ]?item|role=listitem/.test(marker);
    });
    const conversationCount = itemNodes.length ? Math.min(itemNodes.length, 99999) : null;
    return {
      documentReady: !!document && !!document.body,
      messageContext: contextHits > 0 || conversationNodes.length > 0 || unreadNodes.length > 0,
      unreadCount,
      conversationCount,
      unreadSignals: unreadNodes.length,
      conversationSignals: conversationNodes.length,
      loginSignals: loginHits
    };
  })()`
}

export function interpretCustomerMessageProbe(
  probe: Partial<CustomerMessageProbeResult> | null | undefined,
  _capturedAt = Date.now()
): Pick<CustomerMessageCheck, 'status' | 'unreadCount' | 'conversationCount' | 'reasonCode' | 'message' | 'evidence'> {
  const evidence: CustomerMessageEvidence = {
    documentReady: probe?.documentReady === true,
    messageContext: probe?.messageContext === true,
    unreadSignals: Number.isFinite(probe?.unreadSignals) ? Math.max(0, Number(probe?.unreadSignals)) : 0,
    conversationSignals: Number.isFinite(probe?.conversationSignals) ? Math.max(0, Number(probe?.conversationSignals)) : 0,
    loginSignals: Number.isFinite(probe?.loginSignals) ? Math.max(0, Number(probe?.loginSignals)) : 0
  }
  const unreadCount = Number.isInteger(probe?.unreadCount) && Number(probe?.unreadCount) >= 0 ? Number(probe?.unreadCount) : null
  const conversationCount = Number.isInteger(probe?.conversationCount) && Number(probe?.conversationCount) >= 0 ? Number(probe?.conversationCount) : null
  if (!evidence.documentReady) return { status: 'ERROR', unreadCount: null, conversationCount: null, reasonCode: 'PAGE_NOT_READY', message: '客服页面尚未完成加载', evidence }
  if (evidence.loginSignals > 0 && unreadCount == null && conversationCount == null && evidence.unreadSignals === 0 && evidence.conversationSignals === 0) return { status: 'LOGIN_REQUIRED', unreadCount: null, conversationCount: null, reasonCode: 'LOGIN_REQUIRED', message: '平台客服页面需要登录', evidence }
  if (!evidence.messageContext) return { status: 'PAGE_CHANGED', unreadCount: null, conversationCount: null, reasonCode: 'MESSAGE_CONTEXT_NOT_FOUND', message: '未找到客服消息区域，可能是未登录或页面已改版', evidence }
  if (unreadCount == null && conversationCount == null) return { status: 'NOT_VERIFIED', unreadCount: null, conversationCount: null, reasonCode: 'COUNT_EVIDENCE_NOT_FOUND', message: '已找到客服页面，但没有可核验的数量证据', evidence }
  return { status: 'AVAILABLE', unreadCount, conversationCount, reasonCode: 'DOM_EVIDENCE_CAPTURED', message: '已从平台客服页面读取消息摘要', evidence }
}

interface MonitorRuntime {
  now: () => number
  borrowPage: (storeId: string) => { waitForWebContents: (timeoutMs?: number) => Promise<WebContents | null>; release: () => void }
  emit: (channel: string, payload: unknown) => void
  closeAll?: () => void
  isLocked?: () => boolean
  /** 主窗口是否在前台：前台检测更勤，后台降低频率但**不中断**（2026-10-16 用户要求常驻含后台） */
  isWindowFocused?: () => boolean
  /** 系统通知被点击时切到该店铺（null 安全；失败不影响监控循环） */
  displayStore?: (storeId: string) => void
  /** 当前主窗口显示的店铺：它不参与失败冷却，且失败时也保留隐藏页方便用户登录 */
  displayedStoreId?: () => string | null
}

/**
 * 后台客服检查使用隐藏 BrowserWindow + 当前店铺的共享 partition。
 * 窗口按店铺复用，检查结束只释放租约，
 * 直到监控停止时才销毁，从而保留平台页面的登录与连接状态。
 */
const customerServiceMonitorWindows = new Map<string, BrowserWindow>()
const customerServiceMonitorNeedsReload = new Set<string>()

/** 隐藏监控窗同样承载远程页面，不能因为它不可见就放宽导航边界。 */
function isAllowedCustomerMonitorNavigation(storeId: string, url: unknown): boolean {
  const store = getStore(storeId)
  return !!store && isAllowedCustomerServiceUrl(store.platform, url)
}

function installCustomerMonitorWindowSecurity(monitorWindow: BrowserWindow, storeId: string): void {
  const wc = monitorWindow.webContents
  try { registerCustomerServiceWebContents(wc, storeId) } catch {
    logMain('warn', 'customer-service monitor: shared session guard registration failed')
  }
  try {
    wc.setWindowOpenHandler(({ url }: { url: string }) => {
      // 监控页面没有用户可操作的弹窗宿主；拒绝所有 window.open，避免远程页
      // 借隐藏窗口创建未受控的原生窗口。登录仍由可见客服工作区完成。
      logMain('warn', `customer-service monitor: blocked popup protocol=${(() => { try { return new URL(url).protocol } catch { return '<invalid>' } })()}`)
      return { action: 'deny' }
    })
  } catch { /* Electron 版本没有该 API 时仍继续安装导航钩子 */ }
  const allowNavigation = (event: Electron.Event, url: string): void => {
    if (isAllowedCustomerMonitorNavigation(storeId, url)) return
    event.preventDefault()
    logMain('warn', 'customer-service monitor: blocked unsafe navigation')
  }
  try { wc.on('will-navigate', allowNavigation) } catch { /* 页面销毁时幂等 */ }
  try { wc.on('will-redirect', allowNavigation) } catch { /* 页面销毁时幂等 */ }
  try {
    wc.on('did-fail-load', (_event: Electron.Event, errorCode: number, _description: string, _url: string, isMainFrame: boolean) => {
      if (isMainFrame && errorCode !== -3) customerServiceMonitorNeedsReload.add(storeId)
    })
    wc.on('did-finish-load', () => customerServiceMonitorNeedsReload.delete(storeId))
  } catch { /* 页面销毁时幂等 */ }
}

function getCustomerServiceMonitorWindow(storeId: string): BrowserWindow {
  const existing = customerServiceMonitorWindows.get(storeId)
  if (existing && !existing.isDestroyed()) return existing
  const monitorWindow = new BrowserWindow({
    show: false,
    width: 1280,
    height: 820,
    webPreferences: {
      partition: customerServiceSessionPartition(storeId),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false
    }
  })
  applyStoreIsolationPolicies(monitorWindow.webContents)
  monitorWindow.webContents.setBackgroundThrottling(false)
  const fingerprintTargetId = `customer-monitor:${storeId}:${monitorWindow.webContents.id}`
  try { registerFingerprintTarget(storeId, fingerprintTargetId, monitorWindow.webContents) } catch (error) {
    logMain('warn', `[fingerprint] 客服监控窗口注入注册失败 store=${storeId}：${String((error as Error)?.message || error).slice(0, 160)}`)
  }
  installCustomerMonitorWindowSecurity(monitorWindow, storeId)
  monitorWindow.on('closed', () => {
    try { unregisterFingerprintTarget(storeId, fingerprintTargetId) } catch { /* 窗口关闭时幂等 */ }
    if (customerServiceMonitorWindows.get(storeId) === monitorWindow) customerServiceMonitorWindows.delete(storeId)
  })
  customerServiceMonitorWindows.set(storeId, monitorWindow)
  return monitorWindow
}

function borrowCustomerServicePage(storeId: string): MonitorRuntime['borrowPage'] extends (storeId: string) => infer R ? R : never {
  // 店铺删除与定时检查可能同时发生。check() 先读取到店铺后，删除流程
  // 仍可能在下一次调度前将它移入回收站；创建隐藏窗口前再做一次同步存在性
  // 检查，避免 closeCustomerServiceSession() 已经发出关闭通知后才生成孤儿窗口。
  if (!getStore(storeId)) {
    return {
      async waitForWebContents(): Promise<WebContents | null> { return null },
      release(): void { /* 无窗口可释放 */ }
    }
  }
  // check() 与真正创建隐藏窗口之间没有异步边界，但锁定事件可能已经在
  // check() 的首次判定之后到达。创建前再挡一次，避免锁定态懒创建新的
  // BrowserWindow/Session；否则 pauseForAppLock() 先跑完后，新窗口会漏过
  // closeAll()，一直留到应用退出。
  if (isAppLocked()) {
    return {
      async waitForWebContents(): Promise<WebContents | null> { return null },
      release(): void { /* 无窗口可释放 */ }
    }
  }
  const monitorWindow = getCustomerServiceMonitorWindow(storeId)
  let released = false
  return {
    async waitForWebContents(timeoutMs = 15_000): Promise<WebContents | null> {
      if (released || isAppLocked() || monitorWindow.isDestroyed()) return null
      try {
        await Promise.race([
          waitForCustomerServiceSessionReady(storeId),
          new Promise<never>((_, reject) => setTimeout(() => reject(new Error('SESSION_TIMEOUT')), timeoutMs))
        ])
      } catch (error) {
        // 窗口在 waitForWebContents() 之前已被创建，而删除流程可能在这里
        // 先一步移除店铺；此时还没有客服 Session 关闭监听可以代为回收窗口。
        if (String((error as Error)?.message || error).includes('STORE_NOT_FOUND')) {
          closeCustomerServiceMonitorWindow(storeId)
        }
        return null
      }
      return released || isAppLocked() || monitorWindow.isDestroyed() ? null : monitorWindow.webContents
    },
    release(): void { released = true }
  }
}

function closeCustomerServiceMonitorWindows(): void {
  for (const monitorWindow of customerServiceMonitorWindows.values()) {
    try { if (!monitorWindow.isDestroyed()) monitorWindow.destroy() } catch { /* 关闭时幂等 */ }
  }
  customerServiceMonitorWindows.clear()
  customerServiceMonitorNeedsReload.clear()
}

/** 店铺移入回收站或彻底删除时，只回收该店铺的隐藏监控窗口。 */
function closeCustomerServiceMonitorWindow(storeId: string): void {
  const monitorWindow = customerServiceMonitorWindows.get(storeId)
  if (!monitorWindow) return
  customerServiceMonitorWindows.delete(storeId)
  customerServiceMonitorNeedsReload.delete(storeId)
  try { if (!monitorWindow.isDestroyed()) monitorWindow.destroy() } catch { /* 幂等清理 */ }
}

// Session 生命周期由 Main 统一协调；避免店铺管理器直接依赖本服务，减少循环依赖。
onCustomerServiceSessionClosed((storeId) => {
  closeCustomerServiceMonitorWindow(storeId)
  // 店铺移入回收站/彻底删除后，它的未读红点与提醒状态一起清掉：
  // 别让工作台给一家已经不在的店一直留着未读数（2026-12-05 审查）。
  try { customerMessageMonitor.forgetStore(storeId) } catch { /* 清理失败不影响关窗 */ }
})

function defaultRuntime(): MonitorRuntime {
  return {
    now: () => Date.now(),
    borrowPage: borrowCustomerServicePage,
    emit: emitToRenderer,
    closeAll: closeCustomerServiceMonitorWindows,
    // 安全状态读取失败时监控应停在安全侧，不能在数据库/锁状态异常时继续碰远程页。
    isLocked: () => { try { return isAppLocked() } catch { return true } },
    // 主窗口在前台就查得更勤（12s），不在前台降到 45s 但**继续查**（用户要求常驻含后台）
    isWindowFocused: () => { try { return isHostWindowFocused() } catch { return false } },
    // 系统通知被点击时切到那家店（用户要求：不自动切店，只在点击时切）
    displayStore: (storeId: string) => { try { displayStoreInMain(storeId, 'main') } catch { /* 窗口可能已关 */ } },
    displayedStoreId: () => { try { return getDisplayedStoreId() } catch { return null } }
  }
}

function sourceHash(url: string | null): string | null {
  return url ? createHash('sha256').update(url).digest('hex') : null
}

interface CustomerMessageCheckRow {
  store_id: string
  platform: string
  status: string
  unread_count: number | null
  conversation_count: number | null
  reason_code: string
  message: string
  captured_at: number
  source_url_hash: string | null
  evidence_json: string | null
}

function mapRow(row: CustomerMessageCheckRow, now: number): CustomerMessageCheck {
  let evidence: CustomerMessageEvidence | null = null
  try { evidence = row.evidence_json ? JSON.parse(row.evidence_json) : null } catch { evidence = null }
  return {
    storeId: String(row.store_id), platform: String(row.platform), status: String(row.status) as CustomerMessageStatus,
    unreadCount: row.unread_count == null ? null : Number(row.unread_count),
    conversationCount: row.conversation_count == null ? null : Number(row.conversation_count),
    reasonCode: String(row.reason_code), message: String(row.message), capturedAt: Number(row.captured_at),
    freshness: isCustomerMessageCheckFresh(Number(row.captured_at), now) ? 'FRESH' : 'STALE',
    sourceUrlHash: row.source_url_hash ? String(row.source_url_hash) : null, evidence
  }
}

export class CustomerMessageMonitor {
  private readonly runtime: MonitorRuntime
  private timer: NodeJS.Timeout | null = null
  private started = false
  /** 锁定时只在原本运行过的实例上恢复，手动 stop 不会被解锁动作偷偷重启。 */
  private pausedForLock = false
  private lifecycleVersion = 0
  private readonly inFlight = new Set<string>()

  constructor(runtime: MonitorRuntime = defaultRuntime()) { this.runtime = runtime }

  list(storeId?: string, limit = 100): CustomerMessageStatusList {
    const computedAt = this.runtime.now()
    const rows = getDatabase().prepare(`
      SELECT c.* FROM customer_message_checks c
      JOIN stores s ON s.id = c.store_id AND s.deleted_at IS NULL
      WHERE c.id = (SELECT c2.id FROM customer_message_checks c2 WHERE c2.store_id = c.store_id ORDER BY c2.captured_at DESC, c2.rowid DESC LIMIT 1)
      ${storeId ? 'AND c.store_id = ?' : ''}
      ORDER BY c.captured_at DESC LIMIT ?
    `).all(...(storeId ? [storeId, Math.min(1000, Math.max(1, limit))] : [Math.min(1000, Math.max(1, limit))])) as CustomerMessageCheckRow[]
    return { computedAt, items: rows.map(row => mapRow(row, computedAt)) }
  }

  async check(storeId: string): Promise<CustomerMessageCheck> {
    if (this.isPaused()) return this.lockedResult(storeId)
    // 先确认店铺仍是活动记录，再判断是否已有同店铺检查在途。
    // 删除竞态下不能因为旧检查还没结束就给已删除店铺返回 CHECKING。
    const store = getStore(storeId)
    if (!store) throw new Error('STORE_NOT_FOUND')
    if (this.inFlight.has(storeId)) {
      const checking = this.transient(storeId, store?.platform || '未知平台', 'CHECKING', 'CHECK_ALREADY_RUNNING', '消息检查正在进行', null)
      this.emit(checking)
      return checking
    }
    const lifecycleVersion = this.lifecycleVersion
    const config = CUSTOMER_SERVICE_PLATFORMS[store.platform]
    if (!config) return this.record(storeId, store.platform, {
      status: 'NOT_VERIFIED', unreadCount: null, conversationCount: null,
      reasonCode: 'PLATFORM_UNSUPPORTED', message: '该平台暂未配置客服消息检查入口', evidence: null
    }, null, lifecycleVersion)
    this.inFlight.add(storeId)
    if (this.isPaused(lifecycleVersion)) {
      this.inFlight.delete(storeId)
      return this.lifecycleResult(storeId, store.platform, lifecycleVersion)
    }
    this.emit(this.transient(storeId, store.platform, 'CHECKING', 'CHECK_IN_PROGRESS', '正在检查平台客服页面', config.url))
    try {
      let lease: ReturnType<MonitorRuntime['borrowPage']> | null = null
      try {
        lease = this.runtime.borrowPage(storeId)
        const wc = await lease.waitForWebContents(20_000)
        if (this.isPaused(lifecycleVersion)) return this.lifecycleResult(storeId, store.platform, lifecycleVersion)
        if (!wc || wc.isDestroyed()) return await this.record(storeId, store.platform, {
          status: 'ERROR', unreadCount: null, conversationCount: null, reasonCode: 'PAGE_NOT_READY', message: '隐藏客服页面未就绪，请稍后重试', evidence: null
        }, config.url, lifecycleVersion)
        let currentUrl = ''
        try { currentUrl = wc.getURL() } catch { /* WebContents may be between navigations */ }
        // 页面拿到手就挂"变化即推送"的观察器（2026-10-16「实时检测」）：
        // 之后未读徽标/标题一变，页面自己把数字报回来，不必等下一个轮询周期
        this.attachUnreadWatcher(storeId, store.platform, wc)
        if (customerServiceMonitorNeedsReload.has(storeId) || !isAllowedCustomerServiceUrl(store.platform, currentUrl)) {
          try {
            // 首次导航前等时区覆盖与 document-start 钩子装完（与主窗口 guest 同一条规矩）。
            await waitForFingerprintReady(wc)
            if (this.isPaused(lifecycleVersion)) return this.lifecycleResult(storeId, store.platform, lifecycleVersion)
            await this.withTimeout(wc.loadURL(config.url), 25_000)
            customerServiceMonitorNeedsReload.delete(storeId)
          } catch (error) {
            customerServiceMonitorNeedsReload.add(storeId)
            throw error
          }
        }
        if (this.isPaused(lifecycleVersion)) return this.lifecycleResult(storeId, store.platform, lifecycleVersion)
        const probe = await this.waitForProbe(wc, config.keywords, CUSTOMER_MESSAGE_PROBE_TIMEOUT_MS, lifecycleVersion)
        if (this.isPaused(lifecycleVersion)) return this.lifecycleResult(storeId, store.platform, lifecycleVersion)
        return await this.record(storeId, store.platform, interpretCustomerMessageProbe(probe, this.runtime.now()), config.url, lifecycleVersion)
      } catch (error) {
        const message = String((error as Error)?.message || error)
        const timeout = message.includes('TIMEOUT')
        return await this.record(storeId, store.platform, {
          status: timeout ? 'ERROR' : 'ERROR', unreadCount: null, conversationCount: null,
          reasonCode: timeout ? 'PAGE_TIMEOUT' : 'PAGE_LOAD_FAILED', message: timeout ? '客服页面加载超时' : '客服页面读取失败', evidence: null
        }, config.url, lifecycleVersion)
      } finally { try { lease?.release() } catch { /* 页面关闭时释放租约必须幂等 */ } }
    } finally { this.inFlight.delete(storeId) }
  }

  /**
   * 用户进入/离开客服工作区时启停监控。
   *
   * 2026-12-03 真实用户走查：此前应用一启动就 start()，即使从未打开电商客服，
   * 也会在后台为抖店等平台常驻隐藏客服页并轮询登录状态。改为按需启动：
   * 只有用户真的进入客服工作区才开工，离开即停并释放隐藏页。
   */
  setActive(active: boolean): void {
    if (active) this.start()
    else this.stop()
  }

  /** 当前是否真的在后台跑（应用锁/暂停态返回 false）。 */
  getActive(): boolean {
    return this.started && !this.isPaused()
  }

  start(): void {
    if (this.started || this.isLocked()) return
    this.pausedForLock = false
    this.started = true
    this.emitMonitorState(true)
    this.scheduleNextCheck(15_000)
  }

  stop(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    this.started = false
    this.pausedForLock = false
    this.lifecycleVersion += 1
    try { this.runtime.closeAll?.() } catch { /* 监控停止不应阻塞应用退出 */ }
    // 停止后读数不再更新，但它是"最后一眼"而不是 0：保留红点并广播暂停状态，
    // 让工作台显示"监控已暂停，最后读数"；读不到/删店的逐店清零仍走 syncUnreadBadge(null)。
    this.emitMonitorState(false)
  }

  /** 应用锁钩子：停止调度并销毁隐藏页面，防止锁定态继续读取远程内容。 */
  pauseForAppLock(): void {
    const shouldResume = this.started
    this.pausedForLock = shouldResume
    this.lifecycleVersion += 1
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    this.started = false
    try { this.runtime.closeAll?.() } catch { /* 锁定清理必须幂等 */ }
    this.emitMonitorState(false)
  }

  /** 解锁钩子：只恢复锁定前已经运行的监控实例。 */
  resumeAfterAppUnlock(): void {
    if (!this.pausedForLock || this.isLocked()) return
    this.pausedForLock = false
    this.start()
  }

  async checkAll(): Promise<void> {
    if (this.isPaused()) return
    const lifecycleVersion = this.lifecycleVersion
    let ids: string[]
    try { ids = listStores().map(store => store.id) } catch (error) {
      logMain('warn', `[customer-service] 读取店铺列表失败: ${String((error as Error)?.message || error).slice(0, 160)}`)
      return
    }
    /**
     * 失败结果冷却 + 释放隐藏页（2026-11-02 内存优化）：
     * 只有当前显示店铺和"上次有效/已到重试时间"的店铺才检查；其余店铺的隐藏页立即释放。
     * 这样 4 家店里 3 家登录/页面异常时，不会长期常驻 3 个 150–300MB 的 Chromium 页面。
     */
    const displayedStoreId = this.runtime.displayedStoreId?.() || null
    const latest = new Map<string, CustomerMessageCheck>()
    try {
      for (const item of this.list(undefined, 1000).items) latest.set(item.storeId, item)
    } catch { /* 读不到历史就按全部到期处理（宁可多检查一次，不漏消息） */ }
    const now = this.runtime.now()
    const due: string[] = []
    let skipped = 0
    for (const id of ids) {
      if (id === displayedStoreId) { due.push(id); continue }
      const last = latest.get(id)
      if (!last) { due.push(id); continue }
      const delay = customerMonitorRetryDelayMs(last)
      if (delay === 0 || now - last.capturedAt >= delay) due.push(id)
      else {
        skipped += 1
        // 手动"刷新消息状态"可能正在用这个隐藏页：不能把它从下面抽走。
        if (!this.inFlight.has(id)) closeCustomerServiceMonitorWindow(id)
      }
    }
    if (skipped) logMain('info', `[customer-service] 本轮跳过 ${skipped} 家（上次结果仍在冷却期），已释放隐藏页`)
    for (let index = 0; index < due.length; index += 2) {
      // stop() 会递增 lifecycleVersion：用户离开客服工作区时这一轮 sweep 可能才跑到一半，
      // 不认它的话，剩下的店会各自新建隐藏页、加载平台页并常驻（2026-12-05 审查）。
      if (lifecycleVersion !== this.lifecycleVersion || this.isPaused()) return
      await Promise.all(due.slice(index, index + 2).map(id => this.check(id).catch(error => {
        logMain('warn', `[customer-service] 检查失败 store=${id}: ${String((error as Error)?.message || error).slice(0, 160)}`)
      })))
    }
  }

  /** Schedule from the end of the previous sweep so a slow sweep never overlaps itself. */
  private scheduleNextCheck(delayMs: number): void {
    if (!this.started || this.isPaused()) return
    if (this.timer) clearTimeout(this.timer)
    this.timer = setTimeout(() => {
      this.timer = null
      void this.runScheduledCheck()
    }, delayMs)
    if (typeof this.timer.unref === 'function') this.timer.unref()
  }

  private async runScheduledCheck(): Promise<void> {
    if (!this.started || this.isPaused()) return
    try {
      await this.checkAll()
    } catch (error) {
      logMain('warn', `[customer-service] 调度失败: ${String((error as Error)?.message || error).slice(0, 160)}`)
    }
    if (this.started && !this.isPaused()) {
      // 前台（用户正看着）12s 一轮、后台 45s 一轮，后台不停——见 @shared/customer-message-alert
      const focused = this.runtime.isWindowFocused?.() === true
      this.scheduleNextCheck(pickCustomerCheckDelayMs(focused))
    }
  }

  private isPaused(version?: number): boolean {
    return this.isLocked() || this.pausedForLock || (version !== undefined && version !== this.lifecycleVersion)
  }

  private isLocked(): boolean {
    try { return this.runtime.isLocked?.() === true } catch { return true }
  }

  private lockedResult(storeId: string, platform = '未知平台'): CustomerMessageCheck {
    return this.transient(storeId, platform, 'ERROR', 'APP_LOCKED', '应用已锁定，客服监控已暂停', null)
  }

  /**
   * 手动停止/店铺生命周期变化与应用锁都可能让一次检查失效。
   * 失效结果只能返回给当前调用方，不能写入台账或广播；手动停止不能伪装成锁定。
   */
  private lifecycleResult(storeId: string, platform: string, version: number): CustomerMessageCheck {
    if (this.isLocked() || this.pausedForLock) return this.lockedResult(storeId, platform)
    if (version !== this.lifecycleVersion) return this.transient(storeId, platform, 'ERROR', 'MONITOR_STOPPED', '客服监控已停止，本次检查结果已丢弃', null)
    return this.lockedResult(storeId, platform)
  }

  private async waitForProbe(wc: WebContents, keywords: readonly string[], timeoutMs: number, lifecycleVersion?: number): Promise<CustomerMessageProbeResult> {
    const deadline = this.runtime.now() + timeoutMs
    let last: CustomerMessageProbeResult = { documentReady: false, messageContext: false, unreadCount: null, conversationCount: null, unreadSignals: 0, conversationSignals: 0, loginSignals: 0 }
    while (this.runtime.now() < deadline) {
      // 锁定/停止可能发生在两次探针之间；不要再对远程页面发起下一次
      // executeJavaScript，调用方随后会把本次结果收敛为 APP_LOCKED。
      if (this.isPaused(lifecycleVersion) || wc.isDestroyed()) return last
      const raw = await wc.executeJavaScript(buildCustomerMessageProbeScript(keywords), true).catch(() => null)
      if (this.isPaused(lifecycleVersion)) return last
      if (raw && typeof raw === 'object') {
        last = raw as CustomerMessageProbeResult
        // 登录页已经有明确的否定证据，可以立即结束；客服外壳本身还不够，
        // 必须等到至少一个可核验数字出现，或等超时后如实报告未验证。
        if (last.documentReady && last.loginSignals > 0 && !last.messageContext && last.unreadCount == null && last.conversationCount == null) return last
        if (last.documentReady && last.messageContext && (last.unreadCount != null || last.conversationCount != null)) return last
      }
      await new Promise(resolve => setTimeout(resolve, 500))
    }
    return last
  }

  private async withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
    let timer: NodeJS.Timeout | null = null
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('PAGE_TIMEOUT')), timeoutMs)
      if (typeof timer.unref === 'function') timer.unref()
    })
    return await Promise.race([promise, timeout]).finally(() => { if (timer) clearTimeout(timer) })
  }

  private async record(storeId: string, platform: string, result: Pick<CustomerMessageCheck, 'status' | 'unreadCount' | 'conversationCount' | 'reasonCode' | 'message' | 'evidence'>, url: string | null, lifecycleVersion: number): Promise<CustomerMessageCheck> {
    // 锁定或暂停可能发生在探针返回与写库之间；此时不应把锁定期间的
    // 远程页面结果落入本地台账，也不应继续向 Renderer 广播旧页面证据。
    if (this.isPaused(lifecycleVersion)) return this.lifecycleResult(storeId, platform, lifecycleVersion)
    const capturedAt = this.runtime.now()
    const freshness: CustomerMessageFreshness = isCustomerMessageCheckFresh(capturedAt, capturedAt) ? 'FRESH' : 'STALE'
    const item: CustomerMessageCheck = { storeId, platform, ...result, capturedAt, freshness, sourceUrlHash: sourceHash(url) }
    // DB 写入是同步操作；在进入它之前再校验一次版本，避免 stop() 已经发生后把
    // 旧页面结果落盘。广播前也重复校验，防止未来改成异步 DB 驱动时回归。
    if (this.isPaused(lifecycleVersion)) return this.lifecycleResult(storeId, platform, lifecycleVersion)
    // 用 INSERT ... SELECT 把“仍是活动店铺”的检查和写入放在同一条 SQLite
    // 语句里。彻底删除可能与后台检查并发；先 SELECT 再 INSERT 会在外键级联后
    // 抛错，导致一次本应被丢弃的迟到页面结果冒泡成 IPC INTERNAL_ERROR。
    const inserted = getDatabase().prepare(`
      INSERT INTO customer_message_checks(
        id,store_id,platform,status,unread_count,conversation_count,reason_code,message,source_url_hash,evidence_json,captured_at
      )
      SELECT ?,s.id,?,?,?,?,?,?,?,?,?
      FROM stores s
      WHERE s.id = ? AND s.deleted_at IS NULL
    `).run(
      randomUUID(), item.platform, item.status, item.unreadCount, item.conversationCount,
      item.reasonCode, item.message, item.sourceUrlHash, item.evidence ? JSON.stringify(item.evidence) : null,
      item.capturedAt, item.storeId
    )
    if (!inserted.changes) {
      return this.transient(storeId, platform, 'ERROR', 'STORE_NOT_FOUND', '店铺不存在或已删除', url)
    }
    // 客服监控只需要最近一周的状态轨迹，避免周期检查长期增长本地台账。
    try {
      getDatabase().prepare('DELETE FROM customer_message_checks WHERE store_id = ? AND captured_at < ?').run(item.storeId, capturedAt - 7 * 24 * 60 * 60 * 1000)
    } catch { /* 清理失败不影响本次摘要返回 */ }
    if (this.isPaused(lifecycleVersion)) return this.lifecycleResult(storeId, platform, lifecycleVersion)
    this.emit(item)
    /**
     * 读不到有效结果（登录失效/改版/无计数证据/错误）时，隐藏页继续常驻没有任何收益：
     * 下一轮会被冷却跳过，页面只会白占 150–300MB。非当前显示店铺立即释放；
     * 当前显示店铺保留（用户可能正要在里面登录/排查）。
     */
    const displayedStoreId = this.runtime.displayedStoreId?.() || null
    // 监控没在运行（用户已离开工作区 / 只点了单店刷新）时，AVAILABLE 的页也没有下一轮可用：
    // 同样立即释放，否则每手动刷新一次就多常驻一个 150–300MB 的隐藏页。
    if ((item.status !== 'AVAILABLE' || !this.started) && displayedStoreId !== storeId) {
      closeCustomerServiceMonitorWindow(storeId)
      logMain('info', `[customer-service] ${item.status}，已释放隐藏页 store=${storeId}`)
    }
    return item
  }

  private transient(storeId: string, platform: string, status: CustomerMessageStatus, reasonCode: string, message: string, url: string | null): CustomerMessageCheck {
    const capturedAt = this.runtime.now()
    return {
      storeId,
      platform,
      status,
      unreadCount: null,
      conversationCount: null,
      reasonCode,
      message,
      capturedAt,
      freshness: 'FRESH',
      sourceUrlHash: sourceHash(url),
      evidence: null
    }
  }

  private readonly alertStates = new Map<string, CustomerAlertState>()
  /** 工作台红点当前显示着未读的店铺：监控停止/锁定时按这份名单把红点清干净。 */
  private readonly badgeUnreadStores = new Set<string>()
  /** 已经挂过观察器的 guest：同一个 WebContents 只挂一次（重复挂会 N 倍回调） */
  private readonly watchedWebContents = new Set<number>()

  /**
   * 在客服页里装一个 MutationObserver：未读徽标或标题一变就立刻把数字报回来。
   *
   * 为什么用 console 通道：guest 页里没有我们的 preload，没法直接 invoke 主进程；
   * 注入脚本 `console.log('__CUSTOMER_UNREAD__:n')` + 主进程监听 console-message 是
   * 无侵入的做法（不改平台页面、不需要额外 IPC 白名单）。轮询仍然保留，作为兜底。
   */
  private attachUnreadWatcher(storeId: string, platform: string, wc: WebContents): void {
    if (this.watchedWebContents.has(wc.id)) return
    this.watchedWebContents.add(wc.id)
    // 隐藏页可能被"失败冷却"释放：销毁时把 id 移出集合，避免长期运行后 Set 只增不减。
    try { wc.once('destroyed', () => { this.watchedWebContents.delete(wc.id) }) } catch { /* 已销毁 */ }
    try {
      wc.on('console-message', (event: unknown, ...legacy: unknown[]) => {
        // Electron 37+ 传事件对象；更早的版本是 (event, level, message, ...)
        const message = String(
          (event as { message?: unknown })?.message
          ?? (typeof legacy[1] === 'string' ? legacy[1] : '')
          ?? ''
        )
        const match = /__CUSTOMER_UNREAD__:(\d+)/.exec(message)
        if (!match) return
        const unread = Number(match[1])
        if (!Number.isFinite(unread) || unread < 0) return
        this.applyUnreadAlert({ storeId, platform, unreadCount: unread })
      })
    } catch { /* 拿不到 console 通道就算了，轮询兜底 */ }
    void wc.executeJavaScript(buildCustomerUnreadWatcherScript(), true)
      .then(() => { logMain('info', `[customer-service] 已装未读观察器 store=${storeId}`) })
      .catch((error: unknown) => { logMain('warn', `[customer-service] 未读观察器注入失败 store=${storeId}: ${String((error as Error)?.message || error).slice(0, 120)}`) })
  }

  private emit(item: CustomerMessageCheck): void {
    try { this.runtime.emit(EVENT_CHANNELS.CUSTOMER_SERVICE_STATUS_CHANGED, item) } catch { /* 窗口尚未创建或已关闭 */ }
    // 只有真读到未读数才谈提醒：CHECKING/错误这些 transient 结果 unreadCount 是 null
    if (typeof item.unreadCount === 'number') { this.applyUnreadAlert(item); return }
    // 读不到有效结果的终态（登录失效/页面改版/无计数证据/出错）要把工作台红点清掉——
    // 口径是"读不到的店按 0 算、绝不虚报"。CHECKING 是过程态，不动红点，否则每轮检查都闪一下。
    if (item.status !== 'CHECKING') this.syncUnreadBadge(item.storeId, item.platform, null)
  }

  /**
   * 未读变化 → 决定要不要提醒（2026-10-16「实时检测店铺消息」）。
   * 判据全在 @shared/customer-message-alert（未读从少变多才提醒、60s 节流、读掉即解禁），
   * 这里只负责两件"有副作用"的事：弹系统通知、把提醒事件发给界面（红点+提示音）。
   */
  private applyUnreadAlert(item: { storeId: string; platform: string; unreadCount: number | null }): void {
    const state = this.alertStates.get(item.storeId) || createCustomerAlertState()
    const decision = decideCustomerAlert({
      unread: item.unreadCount,
      now: this.runtime.now(),
      state,
      windowFocused: this.runtime.isWindowFocused?.() === true
    })
    this.alertStates.set(item.storeId, decision.nextState)
    // 红点数据每次读数都要同步，与是否提醒无关：此前只有"提醒"时才发事件，用户把消息读掉后
    // （read-reset / no-increase / throttled 都不提醒）工作台红点一直停在旧数字，直到下一次
    // 未读增长才被动刷新（2026-12-05 审查）。
    this.syncUnreadBadge(item.storeId, item.platform, item.unreadCount, decision)
    if (!decision.notify && !decision.sound) return

    if (decision.notify) {
      // 窗口不在前台才弹系统通知；点一下切到那家店（用户明确要求"不做自动切店"，所以只在点击时切）
      try {
        const notification = new Notification({
          title: `客服有新消息 · ${item.platform}`,
          body: `${this.storeDisplayName(item.storeId)}：未读 ${item.unreadCount} 条`
        })
        notification.on('click', () => { try { this.runtime.displayStore?.(item.storeId) } catch { /* 窗口可能已关 */ } })
        notification.show()
      } catch (error) {
        logMain('warn', `[customer-service] 系统通知失败 store=${item.storeId}: ${String((error as Error)?.message || error).slice(0, 120)}`)
      }
    }
    logMain('info', `[customer-service] 新消息提醒 store=${item.storeId} unread=${item.unreadCount} reason=${decision.reason} desktop=${decision.notify}`)
  }

  private storeDisplayName(storeId: string): string {
    try { return listStores().find(store => store.id === storeId)?.name || storeId } catch { return storeId /* 取名字失败不影响提醒 */ }
  }

  /**
   * 把某家店这次的未读读数（null = 没读到）同步给工作台红点。载荷形状与"新消息提醒"事件一致：
   * 界面按 unreadCount 更新红点，只有 sound=true 才响铃——不带 decision 的同步永远不响。
   */
  private syncUnreadBadge(storeId: string, platform: string, unreadCount: number | null, decision?: CustomerAlertDecision): void {
    if (typeof unreadCount === 'number' && unreadCount > 0) this.badgeUnreadStores.add(storeId)
    else this.badgeUnreadStores.delete(storeId)
    try {
      this.runtime.emit(EVENT_CHANNELS.CUSTOMER_SERVICE_NEW_MESSAGE, {
        storeId,
        platform,
        storeName: this.storeDisplayName(storeId),
        unreadCount,
        desktopNotified: decision?.notify ?? false,
        sound: decision?.sound ?? false,
        reason: decision?.reason ?? 'no-data'
      })
    } catch { /* 窗口尚未创建或已关闭 */ }
  }

  /** 广播监控启停：界面据此把未读红点标成"暂停/最后读数"，不再把数字清零。 */
  private emitMonitorState(active: boolean): void {
    try {
      this.runtime.emit(EVENT_CHANNELS.CUSTOMER_SERVICE_MONITOR_STATE_CHANGED, { active })
    } catch { /* 窗口尚未创建或已关闭 */ }
  }

  /** 店铺被删除：丢掉它的提醒状态与工作台红点。 */
  forgetStore(storeId: string): void {
    this.alertStates.delete(storeId)
    if (this.badgeUnreadStores.has(storeId)) this.syncUnreadBadge(storeId, '', null)
  }
}

export const customerMessageMonitor = new CustomerMessageMonitor()

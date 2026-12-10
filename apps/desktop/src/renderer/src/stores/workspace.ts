/**
 * 工作台状态中枢（Pinia）- §4.5 Renderer 状态
 * 店铺列表、当前显示店铺、标签页、下载、书签、Toast、回收站。
 * 主进程是唯一数据源；事件驱动增量更新（§7）。
 */

import { defineStore } from 'pinia'
import { EVENT_CHANNELS } from '@shared/contracts/ipc'
import { normalizeSearchEngineKey } from '@shared/search-engines'
import { PLATFORM_CATALOG } from '@shared/constants/platforms'
import type { TaskView } from '@shared/schemas/task'
import type { TabInfo } from '../env'
import { initCustomerMessageSound, playCustomerMessageBeep } from '../features/customer-service/customer-message-sound'
// 店铺分组的输入口径（trim / 折叠空白 / 空→null / 字符白名单）与店铺页共用同一个纯模块
import { normalizeGroupName } from '../features/stores/store-group'

/**
 * 「其他」平台筛选项的哨兵值：内置平台目录之外的自定义平台聚合成一个 chip
 * （判别只能用 `BUILTIN_PLATFORM_NAMES.has(s.platform)`——哨兵值不等于任何真实平台名，
 * 直接拿它跟 `s.platform` 比相等永远匹配不到店铺；见下面 filteredStores 的实现）。
 */
export const OTHER_PLATFORM_FILTER = '__other__'

const BUILTIN_PLATFORM_NAMES = new Set(PLATFORM_CATALOG.map(p => p.name))

/** 事件监听只挂一次：热重载/重复 init 时重复挂会让每个事件被处理多遍（重复 toast、重复刷新） */
let eventsSubscribed = false
/**
 * 已登记的事件监听（P1-10，2026-10-15 审查）：preload 的 off() 依赖回调引用相等，
 * 匿名函数无法卸载——统一登记后由 unsubscribeEvents() 精确卸载，杜绝 HMR/重挂载后的重复处理。
 */
let eventHandlers: Array<{ channel: string; handler: (payload: any) => void }> = []

const MAX_LIVE_RUNS = 128
const MAX_TASK_LOG_RUNS = 96

function pruneRunRecordMap(map: Record<string, any>, max: number): Record<string, any> {
  const entries = Object.entries(map)
  if (entries.length <= max) return map
  const ranked = entries.slice().map((entry, index) => ({ entry, index }))
    .sort((a, b) => (Number(b.entry[1]?.updatedAt || 0) || b.index) - (Number(a.entry[1]?.updatedAt || 0) || a.index))
  const keep = new Set(ranked.slice(0, max).map(({ entry: [id] }) => id))
  const next: Record<string, any> = {}
  for (const [id, value] of entries) if (keep.has(id)) next[id] = value
  return next
}

export interface StoreRow {
  id: string
  name: string
  platform: string
  adminUrl: string
  status: string
  avatarColor: string
  sortOrder: number
  groupName: string | null
  tags: string[]
  /** 软删除时间：只有回收站列表的行有值（界面据此显示"删除于 …"） */
  deletedAt?: number | null
  owner?: string | null
  region?: string | null
  /** 外部编码/备注：店铺完整编辑要用，侧栏不展示 */
  externalCode?: string | null
  notes?: string | null
  /** 营业执照主体名称与统一社会信用代码（店铺主体识别用；两字段都可为空 = 未填写） */
  licenseName?: string | null
  licenseNo?: string | null
  lastActiveAt: number | null
}

export interface ToastItem {
  id: number
  kind: 'info' | 'success' | 'error'
  text: string
}

let toastSeq = 1

function parseTags(row: any): string[] {
  try { return JSON.parse(row.tagsJson || '[]') } catch { return [] }
}

/**
 * 店铺搜索的匹配文本：名称 / 平台 / 分组 / 标签 / 营业执照（名称与代码）。
 * 带上营业执照是为了「按主体找店」——同一家公司开了好几家店时，搜公司名就能把它们全捞出来。
 */
function storeMatchesQuery(s: StoreRow, q: string): boolean {
  return [
    s.name, s.platform, s.groupName || '', s.tags.join(' '), s.licenseName || '', s.licenseNo || ''
  ].join(' ').toLowerCase().includes(q)
}

function toRow(row: any): StoreRow {
  return {
    id: row.id, name: row.name, platform: row.platform, adminUrl: row.adminUrl,
    status: row.status, avatarColor: row.avatarColor || '#3B82F6',
    sortOrder: Number(row.sortOrder) || 0,
    groupName: row.groupName ?? null, tags: parseTags(row),
    owner: row.owner ?? null, region: row.region ?? null,
    externalCode: row.externalCode ?? null, notes: row.notes ?? null,
    licenseName: row.licenseName ?? null, licenseNo: row.licenseNo ?? null,
    lastActiveAt: row.lastActiveAt ?? null
  }
}

export const useWorkspaceStore = defineStore('workspace', {
  state: () => ({
    stores: [] as StoreRow[],
    search: '',
    filterPlatform: '',
    /** 客服未读数（storeId → 未读条数）：来自「实时检测店铺消息」的提醒事件，用于侧栏红点 */
    customerUnread: {} as Record<string, number>,
    /** 客服监控是否在实时读数；false 时 customerUnread 只是最后一次读数（界面标注"监控已暂停"） */
    customerMonitorActive: false,
    selectedStoreId: null as string | null,
    /** 当前内嵌显示的店铺（null = 欢迎页） */
    displayedStoreId: null as string | null,
    /**
     * 最近一次显示切换的来源：'main' = 主进程单方面显示（Agent/开店自动显示）→ 界面应跟随切页；
     * 'renderer' = 界面自己请求的（它已在正确页面上，跟随反而会打乱自己的导航）。
     */
    displaySource: 'renderer' as 'renderer' | 'main',
    /** 已打开浏览器的店铺集合 */
    openStoreIds: [] as string[],
    /** 正在打开工作区的店铺：卡片/侧栏显示「正在打开…」，避免重复点击与无反馈等待 */
    openingStoreId: null as string | null,
    /** 各店铺标签页（事件驱动） */
    tabsByStore: {} as Record<string, TabInfo[]>,
    activeTabIdByStore: {} as Record<string, string | null>,
    /** 各店铺正在加载的标签页（`storeId:tabId`）：loadingTab 必须按店铺区分，
     *  否则 A 店的加载结束会把 B 店的转圈清掉 */
    loadingTabs: [] as string[],
    /** 右栏 */
    rightPanel: 'bookmarks' as 'bookmarks' | 'downloads' | 'env',
    bookmarks: [] as any[],
    /** 书签全局视图（shopilot://bookmarks）：跨店铺全部书签与文件夹 */
    allBookmarks: [] as Array<{ id: string; storeId: string | null; title: string; url: string; folderId: string | null; orderIndex: number; source: string; createdAt: number; storeName: string | null; storePlatform: string | null; folderName: string | null }>,
    allBookmarkFolders: [] as Array<{ id: string; storeId: string | null; name: string; orderIndex: number; createdAt: number; storeName: string | null }>,
    allBookmarksLoading: false,
    allBookmarksError: '',
    bookmarkQuery: '',
    bookmarkFilterStoreId: '',
    /** 书签文件夹（单层；与书签同样按店铺可见） */
    bookmarkFolders: [] as any[],
    bookmarksStoreId: null as string | null,
    /** 浏览历史（当前店铺） */
    history: [] as Array<{ id: string; storeId: string; url: string; title: string; visitedAt: number; visitCount: number }>,
    historyStoreId: null as string | null,
    downloads: [] as any[],
    downloadsStoreId: null as string | null,
    downloadsLoading: false,
    downloadsError: '',
    /** 下载全局视图（右侧栏「下载」页签）：跨店铺，按状态/店铺/关键词筛选 */
    allDownloads: [] as Array<{ id: string; storeId: string; pageUrl: string | null; fileName: string; filePath: string; sizeBytes: number | null; state: string; createdAt: number; completedAt: number | null; storeName: string | null; storePlatform: string | null }>,
    allDownloadsLoading: false,
    allDownloadsError: '',
    downloadFilterGroup: 'all' as 'all' | 'active' | 'done' | 'failed',
    downloadFilterStoreId: '' as string,
    downloadQuery: '',
    /** 进行中下载的最新进度（来自 BROWSER_DOWNLOAD_PROGRESS，用于 Chrome 风格浮动下载面板的进度条） */
    downloadProgress: {} as Record<string, { receivedBytes: number; totalBytes: number; state: string }>,
    /** 任务引擎 - §6.4/§6.6（事件驱动实时态） */
    tasks: [] as TaskView[],
    runLive: {} as Record<string, any>,
    taskLogs: {} as Record<string, any[]>,
    confirmations: {} as Record<string, any>,
    /** 地址栏搜索引擎（browser.searchEngine，默认百度） */
    searchEngine: 'baidu',
    /** 应用锁 - §6.5 */
    appLocked: false,
    securityEnabled: false,
    idleMinutes: 0,
    /** 站点权限询问队列（摄像头/麦克风、通知）：由主进程 permission:request 驱动，见 PermissionPrompt */
    permissionQueue: [] as Array<{ requestId: string; storeId: string; origin: string; permission: string; label: string; mediaTypes?: string[]; requestedAt: number }>,
    /** 站点安全面板：本店铺已记住的站点权限（按更新时间倒序；含所有 origin） */
    sitePermissions: [] as Array<{ origin: string; permission: string; decision: 'allow' | 'block'; updatedAt: number }>,
    /** 上面这份记录属于哪个店铺：切店铺时据此判断要不要重读，避免把 A 店记录显示在 B 店面板上 */
    sitePermissionsStoreId: null as string | null,
    sitePermissionsLoading: false,
    /** 代理健康事件计数（环境面板据此刷新） */
    proxyEpoch: 0,
    /** 回收站 */
    trashOpen: false,
    trashStores: [] as StoreRow[],
    /** 新建店铺对话框 */
    createDialogOpen: false,
    toasts: [] as ToastItem[],
    ready: false
  }),

  getters: {
    filteredStores(state): StoreRow[] {
      let rows = state.stores
      // 「其他」比较的是**平台是否属于内置目录**，不能拿哨兵值与 s.platform 直接比相等
      if (state.filterPlatform === OTHER_PLATFORM_FILTER) {
        rows = rows.filter(s => !BUILTIN_PLATFORM_NAMES.has(s.platform))
      } else if (state.filterPlatform) {
        rows = rows.filter(s => s.platform === state.filterPlatform)
      }
      const q = state.search.trim().toLowerCase()
      if (q) rows = rows.filter(s => storeMatchesQuery(s, q))
      return rows
    },
    platformCounts(): Record<string, number> {
      // 在应用平台筛选之前，按搜索后的结果统计各平台店铺数
      let rows = this.stores
      const q = this.search.trim().toLowerCase()
      if (q) rows = rows.filter(s => storeMatchesQuery(s, q))
      const counts: Record<string, number> = {}
      for (const s of rows) {
        counts[s.platform] = (counts[s.platform] || 0) + 1
      }
      return counts
    },
    groupedStores(): Array<{ group: string; items: StoreRow[] }> {
      const map = new Map<string, StoreRow[]>()
      for (const s of this.filteredStores) {
        const g = s.groupName || '未分组'
        if (!map.has(g)) map.set(g, [])
        map.get(g)!.push(s)
      }
      return Array.from(map.entries())
        .map(([group, items]) => ({ group, items }))
        .sort((a, b) => (a.group === '未分组' ? 1 : b.group === '未分组' ? -1 : a.group.localeCompare(b.group)))
    },
    displayedTabs(state): TabInfo[] {
      const tabs = state.displayedStoreId ? (state.tabsByStore[state.displayedStoreId] || []) : []
      // 采集专用页是主进程的内部页面：不进用户的标签栏（用户没开过它，就不该看见它出现/消失）
      return tabs.filter(tab => tab.internal !== true)
    },
    activeTab(state): TabInfo | null {
      if (!state.displayedStoreId) return null
      const activeId = state.activeTabIdByStore[state.displayedStoreId]
      const tabs = (state.tabsByStore[state.displayedStoreId] || []).filter(tab => tab.internal !== true)
      return tabs.find(t => t.id === activeId) || tabs[0] || null
    },
    selectedStore(state): StoreRow | null {
      return state.stores.find(s => s.id === state.selectedStoreId) || null
    }
  },

  actions: {
    toast(text: string, kind: ToastItem['kind'] = 'info', ms = 3500) {
      const id = toastSeq++
      this.toasts.push({ id, kind, text })
      setTimeout(() => { this.toasts = this.toasts.filter(t => t.id !== id) }, ms)
    },

    subscribeEvents() {
      if (eventsSubscribed) return
      eventsSubscribed = true
      // P1-10：所有订阅统一经此登记（见 eventHandlers 注释），卸载走 unsubscribeEvents()
      const on = (channel: string, handler: (payload: any) => void): void => {
        eventHandlers.push({ channel, handler })
        window.shopilot.on(channel, handler)
      }
      on(EVENT_CHANNELS.CUSTOMER_SERVICE_NEW_MESSAGE, (payload: any) => {
        // 客服未读读数到达（2026-10-16「实时检测店铺消息」）：主进程已经把"要不要提醒"判好了
        // （未读从少变多 + 60s 节流 + 读掉即解禁），这里只做两件界面事：更新红点、响提示音。
        // 2026-12-05 审查：每次读数都会到达（不只是提醒时），读不到时为 null——红点清掉，
        // 否则用户把消息读完、或登录失效后，工作台红点会一直停在旧数字。
        if (!payload || !payload.storeId) return
        const raw = payload.unreadCount
        if (raw !== null && (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0)) return
        const unread = raw === null ? 0 : Number(raw)
        this.customerUnread = { ...this.customerUnread, [payload.storeId]: unread }
        if (payload.sound === true) playCustomerMessageBeep()
      })
      on(EVENT_CHANNELS.CUSTOMER_SERVICE_MONITOR_STATE_CHANGED, (payload: any) => {
        // 监控停了不把未读清零（清零会让人以为已经读完）：保留最后读数，
        // 只把"是否实时"标出来，工作台据此显示"监控已暂停，最后读数"。
        this.customerMonitorActive = payload?.active === true
      })
      on(EVENT_CHANNELS.BROWSER_TAB_UPDATED, (payload: any) => {
        if (!payload || !payload.storeId) return
        this.tabsByStore[payload.storeId] = payload.tabs || []
        this.activeTabIdByStore[payload.storeId] = payload.activeTabId ?? null
        if (!this.openStoreIds.includes(payload.storeId) && (payload.tabs || []).length > 0) {
          this.openStoreIds.push(payload.storeId)
        }
        if ((payload.tabs || []).length === 0) {
          this.openStoreIds = this.openStoreIds.filter(id => id !== payload.storeId)
          delete this.tabsByStore[payload.storeId]
          delete this.activeTabIdByStore[payload.storeId]
          if (this.displayedStoreId === payload.storeId) {
            this.displayedStoreId = null
            this.downloads = []
            this.downloadsStoreId = null
            this.bookmarks = []
            this.bookmarksStoreId = null
            void window.shopilot.browser.display(null)
          }
        }
      })
      // 主进程单方面切换了"当前显示哪家店"（采集任务批量开店铺、Agent 逐店动作都会走
      // openStoreBrowser → displayStore）：渲染层必须跟上，否则原生店铺视图会盖在当前 UI 上，
      // 而左栏高亮/标签栏/地址栏都停在旧状态。DashboardView 会据 displayedStoreId 切到浏览器页。
      on(EVENT_CHANNELS.BROWSER_DISPLAY_CHANGED, (payload: any) => {
        const storeId = payload?.storeId ?? null
        // 来源决定界面要不要"跟随切页"：只有主进程单方面显示（Agent 动作/开店后自动显示）
        // 才需要切页；渲染层自己请求的显示，界面本来就在正确的页上（跟随会打乱它自己的导航时序）
        this.displaySource = payload?.source === 'main' ? 'main' : 'renderer'
        if (storeId) {
          if (!this.openStoreIds.includes(storeId)) this.openStoreIds = [...this.openStoreIds, storeId]
          this.selectedStoreId = storeId
        } else if (this.selectedStoreId && !this.openStoreIds.includes(this.selectedStoreId)) {
          this.selectedStoreId = null
        }
        this.displayedStoreId = storeId
        void Promise.all([this.refreshBookmarks(), this.refreshDownloads(), this.refreshHistory()])
      })
      on(EVENT_CHANNELS.BROWSER_LOADING_CHANGED, (payload: any) => {
        const key = `${payload?.storeId || ''}:${payload?.tabId || ''}`
        if (payload.isLoading) {
          if (!this.loadingTabs.includes(key)) this.loadingTabs = [...this.loadingTabs, key]
        } else {
          this.loadingTabs = this.loadingTabs.filter(k => k !== key)
        }
      })
      on(EVENT_CHANNELS.BROWSER_CRASHED, (payload: any) => {
        this.toast(`页面异常已恢复（${payload.reason}）`, 'error')
      })
      on(EVENT_CHANNELS.STORE_STATUS_CHANGED, (payload: any) => {
        const storeId = String(payload?.storeId || '')
        const status = String(payload?.status || '')
        if (!storeId || !status) return
        const index = this.stores.findIndex(store => store.id === storeId)
        if (index < 0) return
        this.stores[index] = { ...this.stores[index], status }
      })
      // 下载：创建与进度都由主进程推送（2026-09-28 前主进程从不发送，面板只能手动刷新）。
      // 新下载 → 若正看着那家店的下载列表就刷新，并给一条轻提示；失败终态 → 明确告知。
      on(EVENT_CHANNELS.BROWSER_DOWNLOAD_CREATED, (payload: any) => {
        if (!payload?.storeId) return
        if (this.displayedStoreId === payload.storeId) void this.refreshDownloads()
      })
      on(EVENT_CHANNELS.BROWSER_DOWNLOAD_PROGRESS, (payload: any) => {
        if (!payload?.id) return
        this.downloadProgress = {
          ...this.downloadProgress,
          [payload.id]: {
            receivedBytes: Number(payload.receivedBytes) || 0,
            totalBytes: Number(payload.totalBytes) || 0,
            state: String(payload.state || '')
          }
        }
        const known = this.downloads.some(d => d.id === payload.id)
        if (this.displayedStoreId === payload.storeId && (known || payload.state !== 'progressing')) {
          void this.refreshDownloads()
        }
        // 下载面板正开着时，状态变化（完成/中断/取消）也要让它跟上；progressing 太密，跳过
        if (payload.state !== 'progressing' && this.allDownloads.some(row => row.id === payload.id)) {
          void this.refreshAllDownloads()
        }
        // 终态且不是完成 → 失败必须让用户看见（此前 done 只写库，界面上什么都没有）
        if (payload.state === 'interrupted' || payload.state === 'cancelled') {
          const name = (this.downloads.find(d => d.id === payload.id) as any)?.fileName || '文件'
          this.toast(`下载${payload.state === 'cancelled' ? '已取消' : '中断'}：${name}`, 'error')
        }
      })
      // ---- 任务事件 - §6.6 ----
      on(EVENT_CHANNELS.TASK_PROGRESS, (ev: any) => {
        const prev = this.runLive[ev.runId] || {}
        this.runLive = pruneRunRecordMap({
          ...this.runLive,
          [ev.runId]: { ...prev, status: ev.status, phase: ev.phase, stepIndex: ev.stepIndex ?? prev.stepIndex ?? null, message: ev.message || prev.message || '', updatedAt: Date.now() }
        }, MAX_LIVE_RUNS)
        const log = (this.taskLogs[ev.runId] || []).concat([{ ...ev, at: Date.now() }])
        this.taskLogs = pruneRunRecordMap({ ...this.taskLogs, [ev.runId]: log.slice(-80) }, MAX_TASK_LOG_RUNS)
        if (['succeeded', 'failed', 'cancelled'].includes(ev.status)) this.clearConfirmation(ev.runId)
        if (ev.phase === 'finished' || ev.phase === 'failed') { this.refreshTasks() }
      })
      on(EVENT_CHANNELS.TASK_CONFIRMATION_REQUIRED, (ev: any) => {
        this.confirmations = { ...this.confirmations, [ev.runId]: ev }
        this.toast(`任务「${ev.message}」等待人工确认`, 'info')
      })
      on(EVENT_CHANNELS.TASK_SCHEDULED_FIRED, (ev: any) => {
        this.toast(ev.message, 'info')
        this.refreshTasks()
      })
      // ---- 安全/健康事件 ----
      on(EVENT_CHANNELS.SECURITY_LOCKED, (ev: any) => {
        this.appLocked = !!ev?.locked
        if (this.appLocked) this.toast('应用已锁定', 'info')
      })
      // ---- 站点权限询问（摄像头/麦克风、通知）----
      // 放在 store 而不是弹窗组件里：store 的订阅在 app 启动时只挂一次，且已有 off() 登记；
      // 组件重挂/热更新都不会丢监听，弹窗只负责渲染。
      on(EVENT_CHANNELS.PERMISSION_REQUEST, (payload: any) => {
        if (!payload?.requestId) return
        if (this.permissionQueue.some(item => item.requestId === payload.requestId)) return
        // 锁屏时没人能确认：直接按拒绝答复，不把弹窗压在锁屏上
        if (this.appLocked) { void this.respondPermission(payload.requestId, false, false); return }
        this.permissionQueue = [...this.permissionQueue, payload]
      })
      on(EVENT_CHANNELS.PERMISSION_REQUEST_CLOSED, (payload: any) => {
        const requestId = payload?.requestId
        if (!requestId) return
        this.permissionQueue = this.permissionQueue.filter(item => item.requestId !== requestId)
      })
      on(EVENT_CHANNELS.PROXY_HEALTH_CHANGED, (ev: any) => {
        this.proxyEpoch++
        if (ev?.status === 'error') {
          this.toast(`代理体检失败${ev.errorCode ? '（' + ev.errorCode + '）' : ''}：出口异常。按规范不会自动切换或降级，请在环境面板检查。`, 'error')
        }
      })
    },

    /**
     * 卸载全部事件订阅（P1-10）。应用退出/组件树销毁时调用；可被 subscribeEvents() 重新建立。
     */
    unsubscribeEvents() {
      for (const { channel, handler } of eventHandlers) {
        try { window.shopilot?.off?.(channel, handler) } catch { /* preload 缺失/已卸载：忽略 */ }
      }
      eventHandlers = []
      eventsSubscribed = false
    },

    /**
     * 答复一次站点权限询问。
     *
     * 先把卡片从队列移除再发 IPC：即使主进程已经超时收口（accepted:false），界面也不会留一张
     * 点不动的卡片。remember 由调用方传入（弹窗里的"记住我的选择"）。
     */
    async respondPermission(requestId: string, allow: boolean, remember: boolean) {
      this.permissionQueue = this.permissionQueue.filter(item => item.requestId !== requestId)
      try {
        await window.shopilot.permissions.respond({ requestId, allow, remember })
      } catch { /* 主进程已按超时拒绝：界面不需要再报错 */ }
    },


    /**
     * 读取当前店铺已记住的站点权限（站点安全面板）。
     *
     * 与收藏/历史同样的迟到应答保护：请求期间切了店铺，迟到的结果不能覆盖当前店铺的列表。
     */
    async refreshSitePermissions() {
      const sid = this.displayedStoreId || null
      if (!sid) { this.sitePermissions = []; this.sitePermissionsStoreId = null; return }
      this.sitePermissionsLoading = true
      try {
        const res = await window.shopilot.permissions.list(sid)
        if ((this.displayedStoreId || null) !== sid) return
        if (!res.ok) { this.toast('读取站点权限失败: ' + res.error.message, 'error'); return }
        this.sitePermissions = res.data?.items || []
        this.sitePermissionsStoreId = sid
      } catch (err: any) {
        this.toast('读取站点权限失败: ' + (err?.message || '未知错误'), 'error')
      } finally {
        if ((this.displayedStoreId || null) === sid) this.sitePermissionsLoading = false
      }
    },

    /**
     * 移除已记住的权限记录。
     *
     * 不做乐观更新：主进程回报的 removed 才是真删了几条（origin/permission 组合写错时可能是 0），
     * 因此统一按重新读取的结果刷新列表，界面不自己猜。
     */
    async forgetSitePermission(input: { origin?: string; permission?: string }): Promise<number> {
      const sid = this.displayedStoreId
      if (!sid) return 0
      try {
        const res = await window.shopilot.permissions.forget({ storeId: sid, ...input })
        if (!res.ok) { this.toast('移除权限记录失败: ' + res.error.message, 'error'); return 0 }
        await this.refreshSitePermissions()
        return res.data?.removed || 0
      } catch (err: any) {
        this.toast('移除权限记录失败: ' + (err?.message || '未知错误'), 'error')
        return 0
      }
    },

    /**
     * 读一份本地 PDF 供应用内预览：路径白名单与体积上限都在主进程，渲染层只拿字节。
     *
     * 返回 null 表示没读到（原因已经 toast 过）：调用方不要自己再编一句失败文案。
     */
    async readPdfPreview(input: { downloadId?: string; filePath?: string }): Promise<{ fileName: string; data: string } | null> {
      const sid = this.displayedStoreId
      if (!sid) { this.toast('先选择店铺再预览 PDF', 'info'); return null }
      try {
        const res = await window.shopilot.browser.previewPdf({ storeId: sid, ...input })
        if (!res.ok) { this.toast('预览 PDF 失败：' + res.error.message, 'error'); return null }
        return { fileName: res.data.fileName, data: res.data.data }
      } catch (err: any) {
        this.toast('预览 PDF 失败：' + (err?.message || '未知错误'), 'error')
        return null
      }
    },
    /**
     * 清除"本站数据"：只针对一个 origin 的 Cookie / 本地存储 / 缓存。
     *
     * 不走整店清理：整店清理会连会话快照一起重拍，属于"换环境"级操作；
     * 这里只解决"这个站点的登录态/本地状态脏了"。
     */
    async clearOriginData(origin: string): Promise<boolean> {
      const sid = this.displayedStoreId
      if (!sid || !origin) return false
      try {
        const res = await window.shopilot.browser.clearData(sid, ['cookies', 'localStorage', 'cache'], origin)
        if (!res.ok) { this.toast('清除本站数据失败: ' + res.error.message, 'error'); return false }
        return true
      } catch (err: any) {
        this.toast('清除本站数据失败: ' + (err?.message || '未知错误'), 'error')
        return false
      }
    },
    /** 读取地址栏搜索引擎（脏值回落默认，不因设置损坏让地址栏搜不了） */
    async loadSearchEngine() {
      try {
        const res = await window.shopilot.settings.get('browser.searchEngine')
        if (res.ok) this.searchEngine = normalizeSearchEngineKey(res.data?.value)
      } catch { /* 读取失败保持默认 */ }
    },

    /** 切换搜索引擎：先乐观更新界面，写失败再回退并提示 */
    async setSearchEngine(key: string) {
      const next = normalizeSearchEngineKey(key)
      const previous = this.searchEngine
      this.searchEngine = next
      const res = await window.shopilot.settings.set('browser.searchEngine', next)
      if (!res.ok) {
        this.searchEngine = previous
        this.toast('保存搜索引擎失败: ' + res.error.message, 'error')
      }
    },

    async refreshSecurity() {
      const res = await window.shopilot.security.status()
      if (res.ok) {
        this.appLocked = !!res.data.locked
        this.securityEnabled = !!res.data.enabled
        this.idleMinutes = res.data.idleMinutes ?? 0
      }
    },

    async unlockApp(credential: string): Promise<boolean> {
      const res = await window.shopilot.security.unlock(credential)
      if (!res.ok) return false
      this.appLocked = false
      await Promise.all([this.refreshStores(), this.refreshTasks()])
      return true
    },

    async refreshTasks() {
      const res = await window.shopilot.task.list()
      if (res.ok) this.tasks = res.data || []
    },

    clearConfirmation(runId: string) {
      const next = { ...this.confirmations }
      delete next[runId]
      this.confirmations = next
    },

    /**
     * 对齐后台客服监控的真实状态。
     * 状态变化事件只在"变"的时候发；渲染层重载/应用重启后收不到历史事件，
     * 不同步的话工作台会把正在跑的监控画成"已暂停，显示最后读数"。
     */
    async syncCustomerMonitorState() {
      try {
        const res = await window.shopilot.customerService.getMonitorState()
        if (res.ok) this.customerMonitorActive = (res.data as { active?: unknown } | null)?.active === true
      } catch {
        // 读取失败不阻塞工作区；红点维持事件驱动的默认状态
      }
    },

    async init() {
      this.subscribeEvents()
      try {
        await this.loadSearchEngine()
        await this.refreshSecurity()
        await this.refreshStores()
        await this.syncCustomerMonitorState()
        // 新消息提示音开关：启动就按设置应用（默认开），否则"关掉后重启又响了"
        void initCustomerMessageSound()
        // 回收站徽标（左栏底栏 / 收起后的窄轨角标）依赖 trashStores，必须启动就加载，
        // 否则库里已有回收站店铺时徽标仍是空的（原先只在点开抽屉时才拉）。
        await this.refreshTrash()
        // 渲染层重载/崩溃恢复后主进程仍持有已打开的店铺视图，但事件是"发过就没了"，
        // 必须主动补齐一次，否则左栏会显示"未打开"、点店铺只回欢迎页（页面却还在上面盖着）。
        await this.hydrateBrowserState()
      } catch (error) {
        // 任何一步 IPC 拒绝都不能让 ready 永远为 false（界面会卡在"正在读取店铺…"）。
        this.toast('工作区初始化失败：' + String((error as Error)?.message || error), 'error')
      } finally {
        this.ready = true
      }
    },

    /**
     * 与主进程对齐"哪些店铺已打开、标签页与活动页、当前显示的是哪一家"。
     *
     * 渲染层重载/崩溃恢复后事件不会补发，只能主动问一次。用主进程的**权威状态**而不是
     * 在渲染层猜：猜 display 会把用户刻意停留的欢迎页换成某家店铺的页面，猜活动标签页
     * 会让截图/关闭落到另一个标签上。
     */
    async hydrateBrowserState() {
      const res = await window.shopilot.browser.state()
      if (!res.ok) return
      const data = res.data as { displayedStoreId: string | null; stores: Array<{ storeId: string; activeTabId: string | null; tabs: TabInfo[] }> }
      for (const item of data?.stores || []) {
        if (!item?.storeId || !(item.tabs || []).length) continue
        this.tabsByStore[item.storeId] = item.tabs
        if (item.activeTabId) this.activeTabIdByStore[item.storeId] = item.activeTabId
        if (!this.openStoreIds.includes(item.storeId)) this.openStoreIds.push(item.storeId)
      }
      const displayed = data?.displayedStoreId || null
      // 主进程没在显示任何店铺（用户停在欢迎页）→ 保持欢迎页，不要替他打开
      if (displayed && this.stores.some(s => s.id === displayed)) {
        this.displayedStoreId = displayed
        this.selectedStoreId = displayed
        await Promise.all([this.refreshBookmarks(), this.refreshDownloads(), this.refreshHistory()])
      }
    },

    async refreshStores() {
      const res = await window.shopilot.store.list()
      if (res.ok) this.stores = (res.data || []).map(toRow)
      else this.toast('加载店铺失败: ' + res.error.message, 'error')
      // 彻底删除 / 备份恢复后店铺可能已经不在了：留下旧的 selected/displayed 会让界面
      // 显示一个不存在的店铺（右栏、首页地址、显示中的原生视图都对不上）
      const alive = new Set(this.stores.map(s => s.id))
      if (this.selectedStoreId && !alive.has(this.selectedStoreId)) this.selectedStoreId = null
      if (this.displayedStoreId && !alive.has(this.displayedStoreId)) {
        this.displayedStoreId = null
        this.openStoreIds = this.openStoreIds.filter(id => alive.has(id))
        this.downloads = []
        this.downloadsStoreId = null
        void window.shopilot.browser.display(null)
      }
    },

    async reorderStores(orderedStoreIds: string[]): Promise<boolean> {
      const previous = this.stores
      const byId = new Map(previous.map(store => [store.id, store]))
      const optimistic = orderedStoreIds
        .map((id, index) => {
          const store = byId.get(id)
          return store ? { ...store, sortOrder: index } : null
        })
        .filter((store): store is StoreRow => store !== null)

      if (optimistic.length !== previous.length) {
        this.toast('保存排序失败: 店铺列表已变化，请重试', 'error')
        return false
      }

      this.stores = optimistic
      const res = await window.shopilot.store.reorder(orderedStoreIds)
      if (!res.ok) {
        this.stores = previous
        this.toast('保存排序失败: ' + res.error.message, 'error')
        return false
      }

      await this.refreshStores()
      return true
    },

    /**
     * 读取当前店铺的浏览历史（最近 200 条）。
     *
     * 与收藏同样的迟到应答保护：请求期间切了店铺，迟到的结果不能覆盖当前店铺的列表。
     */
    async refreshHistory(query = '') {
      const sid = this.displayedStoreId || null
      const res = await window.shopilot.history.list({ ...(sid ? { storeId: sid } : {}), ...(query ? { query } : {}), limit: 200 })
      if (!res.ok) return
      if ((this.displayedStoreId || null) !== sid) return
      this.historyStoreId = sid
      this.history = res.data.items
    },

    /** 删除单条历史 */
    async removeHistory(id: string) {
      const res = await window.shopilot.history.remove(id)
      if (!res.ok) { this.toast('删除历史失败: ' + res.error.message, 'error'); return }
      this.history = this.history.filter(item => item.id !== id)
    },

    /** 清空当前店铺的浏览历史 */
    async clearHistory() {
      const sid = this.displayedStoreId || undefined
      const res = await window.shopilot.history.clear(sid)
      if (!res.ok) { this.toast('清空历史失败: ' + res.error.message, 'error'); return }
      this.history = []
      this.toast(res.data.cleared ? `已清空 ${res.data.cleared} 条浏览历史` : '当前店铺没有浏览历史', 'info')
    },


    /**
     * 读取下载全局视图（跨店铺）。筛选条件用请求参数而不是本地过滤：
     * 记录可能有几千条，本地全量拉回来再筛既慢又容易和"最多 500 条"的上限打架。
     */
    async refreshAllDownloads(): Promise<void> {
      this.allDownloadsLoading = true
      try {
        const res = await window.shopilot.download.listAll({
          ...(this.downloadFilterStoreId ? { storeId: this.downloadFilterStoreId } : {}),
          ...(this.downloadFilterGroup === 'all' ? {} : { group: this.downloadFilterGroup }),
          ...(this.downloadQuery.trim() ? { query: this.downloadQuery.trim() } : {}),
          limit: 500
        })
        if (!res.ok) { this.allDownloadsError = res.error?.message || '读取下载记录失败'; return }
        this.allDownloads = res.data?.items || []
        this.allDownloadsError = ''
      } catch (err: any) {
        this.allDownloadsError = err?.message || '读取下载记录失败'
      } finally {
        this.allDownloadsLoading = false
      }
    },

    /** 从列表里移除一条记录（不删文件）；成功后按当前筛选重读，界面不自己猜结果 */
    async removeDownloadRecord(downloadId: string): Promise<boolean> {
      try {
        const res = await window.shopilot.download.remove(downloadId)
        if (!res.ok) { this.toast('移除下载记录失败: ' + res.error.message, 'error'); return false }
        await this.refreshAllDownloads()
        return res.data?.deleted === true
      } catch (err: any) {
        this.toast('移除下载记录失败: ' + (err?.message || '未知错误'), 'error')
        return false
      }
    },

    /** 清空已结束的下载记录（进行中的由主进程挡住，这里也提示清楚） */
    async clearDownloadRecords(): Promise<number> {
      try {
        const res = await window.shopilot.download.clear({
          ...(this.downloadFilterStoreId ? { storeId: this.downloadFilterStoreId } : {}),
          ...(this.downloadFilterGroup === 'all' ? {} : (this.downloadFilterGroup === 'active' ? {} : { group: this.downloadFilterGroup }))
        })
        if (!res.ok) { this.toast('清空下载记录失败: ' + res.error.message, 'error'); return 0 }
        const cleared = res.data?.cleared || 0
        await Promise.all([this.refreshAllDownloads(), this.refreshDownloads()])
        return cleared
      } catch (err: any) {
        this.toast('清空下载记录失败: ' + (err?.message || '未知错误'), 'error')
        return 0
      }
    },

    /**
     * 读取书签全局视图（跨店铺）。筛选走请求参数：书签可能上千条，
     * 本地全量拉回来再筛既慢，也容易和"只看某家店"的分页语义打架。
     */
    async refreshAllBookmarks(): Promise<void> {
      this.allBookmarksLoading = true
      try {
        const res = await window.shopilot.bookmark.listAll({
          ...(this.bookmarkFilterStoreId ? { storeId: this.bookmarkFilterStoreId } : {}),
          ...(this.bookmarkQuery.trim() ? { query: this.bookmarkQuery.trim() } : {})
        })
        if (!res.ok) { this.allBookmarksError = res.error?.message || '读取书签失败'; return }
        this.allBookmarks = res.data?.items || []
        this.allBookmarkFolders = res.data?.folders || []
        this.allBookmarksError = ''
      } catch (err: any) {
        this.allBookmarksError = err?.message || '读取书签失败'
      } finally {
        this.allBookmarksLoading = false
      }
    },
    async refreshBookmarks() {
      const sid = this.displayedStoreId || null
      // 文件夹与书签一起读：分组渲染要用两者的同一份快照，分两次读会出现"书签在、文件夹还没到"
      const foldersRes = await window.shopilot.bookmark.folderList(sid || undefined)
      if (foldersRes.ok && (this.displayedStoreId || null) === sid) this.bookmarkFolders = foldersRes.data
      const res = await window.shopilot.bookmark.list(sid || undefined)
      // 请求期间可能已经切到别的店铺：迟到的应答不能覆盖当前店铺的收藏
      if (this.displayedStoreId !== sid) return
      // 失败时清空并标记当前店铺：保留上一家店的数组会让面板显示/操作错店的数据。
      if (!res.ok) { this.bookmarks = []; this.bookmarksStoreId = sid; return }
      this.bookmarks = res.data || []
      this.bookmarksStoreId = sid
    },

    async refreshDownloads() {
      const sid = this.displayedStoreId
      if (!sid) { this.downloads = []; this.downloadsStoreId = null; this.downloadProgress = {}; this.downloadsLoading = false; this.downloadsError = ''; return }
      // 切换店铺时先清空列表：请求返回前不能把 A 店的下载记录显示在 B 店名下。
      if (this.downloadsStoreId && this.downloadsStoreId !== sid) this.downloads = []
      this.downloadsLoading = true
      const res = await window.shopilot.download.list(sid, 50)
      if (this.displayedStoreId !== sid) { this.downloadsLoading = false; return }
      this.downloadsLoading = false
      if (!res.ok) {
        this.downloadsStoreId = sid
        this.downloadsError = res.error?.message || '读取下载列表失败'
        return
      }
      this.downloads = res.data || []
      this.downloadsStoreId = sid
      this.downloadsError = ''
    },

    async refreshTrash() {
      const res = await window.shopilot.store.trashList()
      if (res.ok) this.trashStores = (res.data || []).map(toRow)
    },

    async selectStore(storeId: string) {
      this.selectedStoreId = storeId
      if (this.openStoreIds.includes(storeId)) {
        await this.showStore(storeId)
      } else {
        // 选中但未打开 → 回欢迎页
        this.displayedStoreId = null
        await window.shopilot.browser.display(null)
      }
    },

    async showStore(storeId: string) {
      const previous = this.displayedStoreId
      this.displayedStoreId = storeId
      const res = await window.shopilot.browser.display(storeId)
      if (!res.ok) {
        // 显示失败必须回滚：否则界面标记"已切到新店"，原生视图却还是旧店/空白，
        // 再点同一张卡片也会因为 displayedStoreId 已相等而不重试（2026-11-29 审查）。
        this.displayedStoreId = previous
        this.toast('切换店铺失败: ' + res.error.message, 'error')
        return
      }
      await Promise.all([this.refreshBookmarks(), this.refreshDownloads(), this.refreshHistory()])
    },

    async openStore(storeId: string) {
      this.openingStoreId = storeId
      try {
        const res = await window.shopilot.browser.open(storeId)
        if (res.ok) {
          this.selectedStoreId = storeId
          this.displayedStoreId = storeId
          if (!this.openStoreIds.includes(storeId)) this.openStoreIds.push(storeId)
          // 主进程同时会写 last_active_at，这里先本地更新，侧栏/卡片的「最近使用」无需等刷新
          const store = this.stores.find(item => item.id === storeId)
          if (store) store.lastActiveAt = Date.now()
          await Promise.all([this.refreshBookmarks(), this.refreshDownloads(), this.refreshHistory()])
        } else {
          this.toast('打开店铺浏览器失败: ' + res.error.message, 'error')
        }
      } finally {
        if (this.openingStoreId === storeId) this.openingStoreId = null
      }
    },

    async closeStore(storeId: string) {
      const res = await window.shopilot.browser.close(storeId)
      if (res.ok) {
        this.openStoreIds = this.openStoreIds.filter(id => id !== storeId)
        delete this.tabsByStore[storeId]
        if (this.displayedStoreId === storeId) {
          const next = this.openStoreIds[0] || null
          if (next) {
            // showStore 只管显示，不管选中态：按下标选中的左栏高亮必须一起改，
            // 否则关闭后高亮留在已关闭的店铺上、显示的却是另一家
            this.selectedStoreId = next
            await this.showStore(next)
          } else {
            this.displayedStoreId = null
            this.selectedStoreId = null
            this.downloads = []
            this.downloadsStoreId = null
          }
        }
        await this.refreshStores()
      }
    },

    async newTab(url?: string, options: { background?: boolean } = {}) {
      if (!this.displayedStoreId) return
      const res = await window.shopilot.browser.tab.create(this.displayedStoreId, url || 'about:blank', { activate: !options.background })
      if (!res.ok) this.toast('新建标签页失败: ' + res.error.message, 'error')
    },

    async activateTab(tabId: string) {
      if (!this.displayedStoreId) return
      const res = await window.shopilot.browser.tab.activate(this.displayedStoreId, tabId)
      if (!res.ok) this.toast('切换标签页失败: ' + res.error.message, 'error')
    },

    async closeTab(tabId: string) {
      if (!this.displayedStoreId) return
      const res = await window.shopilot.browser.tab.close(this.displayedStoreId, tabId)
      if (!res.ok) this.toast('关闭标签页失败: ' + res.error.message, 'error')
    },

    /** 批量关闭标签页：结果由调用方决定怎么提示（数量/保留固定/无可关闭） */
    async closeTabs(input: { mode: 'ids' | 'others' | 'all', tabIds?: string[], keepTabId?: string, includePinned?: boolean }) {
      if (!this.displayedStoreId) return null
      // tabIds 展开成纯数组：调用方可能直接传 reactive 数组（Proxy 过不了 IPC 结构化克隆）
      const res = await window.shopilot.browser.tab.closeMany({
        storeId: this.displayedStoreId,
        mode: input.mode,
        tabIds: input.tabIds ? [...input.tabIds] : undefined,
        keepTabId: input.keepTabId,
        includePinned: input.includePinned
      })
      if (!res.ok) {
        this.toast('关闭标签页失败: ' + res.error.message, 'error')
        return null
      }
      return res.data as { closed: number, skippedPinned: number, remaining: number, nothingToClose: boolean }
    },

    /** 固定 / 取消固定标签页：一键关闭会跳过固定标签，标签栏上的固定标记也来自这里 */
    async setTabPinned(tabId: string, pinned: boolean) {
      if (!this.displayedStoreId) return
      const res = await window.shopilot.browser.tab.setPinned(this.displayedStoreId, tabId, pinned)
      if (!res.ok) this.toast('固定标签页失败: ' + res.error.message, 'error')
    },

    /** 编辑书签（标题/网址/所属文件夹）；成功后重新拉一次列表，保证顺序与分组一致 */
    async updateBookmark(bookmarkId: string, patch: { title?: string; url?: string; folderId?: string | null }) {
      const res = await window.shopilot.bookmark.update({ bookmarkId, ...patch })
      if (!res.ok) { this.toast('保存收藏失败: ' + res.error.message, 'error'); return }
      await this.refreshBookmarks()
    },

    async createBookmarkFolder(name: string) {
      const sid = this.displayedStoreId || undefined
      const res = await window.shopilot.bookmark.folderCreate({ ...(sid ? { storeId: sid } : {}), name })
      if (!res.ok) { this.toast('新建文件夹失败: ' + res.error.message, 'error'); return }
      await this.refreshBookmarks()
    },

    async renameBookmarkFolder(folderId: string, name: string) {
      const res = await window.shopilot.bookmark.folderRename(folderId, name)
      if (!res.ok || !res.data.renamed) { this.toast('重命名文件夹失败', 'error'); return }
      await this.refreshBookmarks()
    },

    /** 删除文件夹：里面的收藏会回到根级，不连带删除 */
    async deleteBookmarkFolder(folderId: string) {
      const res = await window.shopilot.bookmark.folderDelete(folderId)
      if (!res.ok) { this.toast('删除文件夹失败: ' + res.error.message, 'error'); return }
      await this.refreshBookmarks()
      this.toast('文件夹已删除，里面的收藏回到根级', 'info')
    },

    /** 标签页静音（Chrome 的标签音频静音）：只影响该标签页的页面音频，不持久化 */
    async setTabMuted(tabId: string, muted: boolean) {
      if (!this.displayedStoreId) return
      const res = await window.shopilot.browser.tab.setMuted(this.displayedStoreId, tabId, muted)
      if (!res.ok) this.toast('设置标签静音失败: ' + res.error.message, 'error')
    },

    /** 标签页重排：按传入顺序写 orderIndex（未传入的由主进程排在后面） */
    async reorderTabs(orderedTabIds: string[]) {
      if (!this.displayedStoreId) return
      // orderedTabIds 展开成纯数组：调用方拿到的是 reactive 数组（Proxy 过不了 IPC 结构化克隆），
      // 与 closeTabs 的 tabIds 同理
      const res = await window.shopilot.browser.tab.reorder(this.displayedStoreId, [...orderedTabIds])
      if (!res.ok) this.toast('标签页排序失败: ' + res.error.message, 'error')
    },

    async navigate(url: string) {
      if (!this.displayedStoreId) return
      const tab = this.activeTab
      if (!tab) { await this.newTab(url); return }
      const res = await window.shopilot.browser.navigate(this.displayedStoreId, tab.id, url)
      if (!res.ok) this.toast('导航被拒绝: ' + res.error.message, 'error')
    },

    async tabControl(action: 'back' | 'forward' | 'reload' | 'stop' | 'hard-reload') {
      if (!this.displayedStoreId || !this.activeTab) return
      const res = await window.shopilot.browser.tab.control(this.displayedStoreId, this.activeTab.id, action)
      if (!res.ok) this.toast('浏览器操作失败: ' + res.error.message, 'error')
    },

    /** 恢复最近关闭的标签页：没有记录/店铺已关时如实提示，不假装成功 */
    async reopenClosedTab() {
      if (!this.displayedStoreId) return
      const res = await window.shopilot.browser.tab.reopen(this.displayedStoreId)
      if (!res.ok) {
        this.toast('恢复标签页失败: ' + res.error.message, 'error')
        return
      }
      const data = (res.data || {}) as { reopened?: boolean; reason?: string }
      if (data.reopened) return
      this.toast(data.reason === 'store_closed' ? '店铺已关闭，重新打开店铺后可恢复标签页' : '没有可恢复的标签页', 'info')
    },

    async createStore(input: any) {
      const res = await window.shopilot.store.create(input)
      if (res.ok) {
        this.createDialogOpen = false
        await this.refreshStores()
        this.toast('店铺已创建', 'success')
      } else {
        this.toast('创建失败: ' + res.error.message, 'error')
      }
      return res
    },

    /**
     * 设置店铺的营业执照（店铺管理与新建店铺共用）。
     * 把主进程的**字段级**校验消息带回来（如信用代码位数不对），界面才能说清是哪儿填错了；
     * 失败时**不**改本地列表：主体归属错一个公司就是开错票，宁可让人重试。
     */
    async setStoreLicense(storeId: string, licenseName: string, licenseNo: string): Promise<{ ok: boolean; message?: string }> {
      const res = await window.shopilot.store.update({ storeId, patch: { licenseName, licenseNo } })
      if (!res.ok) {
        const detail = Array.isArray(res.error?.details) ? res.error.details[0]?.message : ''
        return { ok: false, message: detail || res.error?.message || '保存失败' }
      }
      await this.refreshStores()
      return { ok: true }
    },

    /**
     * 完整编辑店铺资料（2026-11-09）。之前只有改名与营业执照两个入口，
     * 平台/后台地址/标签/负责人/地区/备注只能建店时一次填对。
     * 失败把主进程的字段级原因带回浮层，不静默改本地列表。
     */
    async updateStore(storeId: string, patch: Record<string, unknown>): Promise<{ ok: boolean; message?: string }> {
      const res = await window.shopilot.store.update({ storeId, patch })
      if (!res.ok) {
        const detail = Array.isArray(res.error?.details) ? res.error.details[0]?.message : ''
        return { ok: false, message: detail || res.error?.message || '保存失败' }
      }
      await this.refreshStores()
      return { ok: true }
    },

    /**
     * 设置 / 清除店铺分组（null / 空串 = 取消分组）。
     * 主进程 `store:setGroup` 全链路已齐全，这里只补渲染层入口：先按纯模块的规则规范化再过 IPC，
     * 成功后**就地**改这一行（沿用 STORE_STATUS_CHANGED 的写法），不整表重载——
     * 分组是低频小改动，重载会把搜索词、滚动位置和别的店铺状态一起抖掉。
     */
    async setStoreGroup(storeId: string, groupName: string | null): Promise<boolean> {
      const normalized = normalizeGroupName(groupName)
      const res = await window.shopilot.store.setGroup(storeId, normalized)
      if (!res.ok) {
        this.toast('保存店铺分组失败: ' + res.error.message, 'error')
        return false
      }
      const index = this.stores.findIndex(store => store.id === storeId)
      if (index >= 0) this.stores[index] = { ...this.stores[index], groupName: normalized }
      return true
    },

    async archiveStore(storeId: string) {
      const res = await window.shopilot.store.archive(storeId)
      if (res.ok) {
        // 归档 = 退出日常使用：已打开的店铺浏览器要一起关掉，
        // 否则侧栏已经看不到它、原生视图却还盖在窗口上。
        if (this.openStoreIds.includes(storeId)) await this.closeStore(storeId)
        else await this.refreshStores()
        this.toast('已归档', 'success')
      } else this.toast('归档失败: ' + res.error.message, 'error')
    },

    async moveToTrash(storeId: string) {
      const res = await window.shopilot.store.deletePermanent(storeId)
      if (res.ok) {
        // 主进程侧已关闭该店铺的浏览器与会话，这边要把本地状态一起收干净：
        // 只清 displayedStoreId 会留下已打开的标签页缓存，且若它正是显示中的店铺，
        // 原生视图仍挂在窗口上盖住欢迎页（display(null) 才是摘除动作）。
        this.openStoreIds = this.openStoreIds.filter(id => id !== storeId)
        delete this.tabsByStore[storeId]
        delete this.activeTabIdByStore[storeId]
        if (this.displayedStoreId === storeId) {
          this.displayedStoreId = null
          this.selectedStoreId = null
          this.downloads = []
          this.downloadsStoreId = null
          this.bookmarks = []
          this.bookmarksStoreId = null
          void window.shopilot.browser.display(null)
        }
        // 必须同时刷新回收站列表：徽标计数来自 trashStores，只刷店铺列表会让刚移入的店铺不计数
        await Promise.all([this.refreshStores(), this.refreshTrash()])
        this.toast('已移入回收站', 'success')
      } else this.toast('移入回收站失败: ' + res.error.message, 'error')
    },

    async restoreStore(storeId: string) {
      const res = await window.shopilot.store.restore(storeId)
      if (res.ok) { await Promise.all([this.refreshStores(), this.refreshTrash()]); this.toast('已恢复', 'success') }
      else this.toast('恢复失败: ' + res.error.message, 'error')
    },

    /* ---------------- 批量操作（2026-11-10） ----------------
     * 逐店调主进程（没有批量 IPC），但只 toast 一次、只 refresh 一次；
     * 失败按家数如实回报，不把"部分成功"说成全部成功。
     */
    async setStoresGroup(storeIds: string[], groupName: string | null): Promise<{ ok: number; failed: number }> {
      const normalized = normalizeGroupName(groupName)
      let ok = 0
      let failed = 0
      for (const storeId of storeIds) {
        const res = await window.shopilot.store.setGroup(storeId, normalized)
        if (res.ok) ok++
        else failed++
      }
      await this.refreshStores()
      if (ok) this.toast(`已把 ${ok} 家店铺归入「${normalized || '未分组'}」${failed ? `（${failed} 家失败）` : ''}`, failed ? 'info' : 'success')
      else this.toast('批量分组失败，请重试（详情见提示）', 'error')
      return { ok, failed }
    },

    /** 批量绑定/解绑代理：逐店调现有 proxy.bind，只刷新一次；失败按家数回报。 */
    async bindStoresProxy(storeIds: string[], proxyId: string | null): Promise<{ ok: number; failed: number }> {
      // 严格隔离：同一代理出口只能绑定一家店铺。多选时只允许"直连/解绑"；
      // 批量给多店绑同一个代理会造成 IP 关联，必须在发 IPC 前整体拒绝。
      if (proxyId && storeIds.length > 1) {
        this.toast('严格隔离：同一代理出口只能绑定一家店铺；多店请分别使用不同代理，批量操作仅支持直连/解绑', 'error')
        return { ok: 0, failed: storeIds.length }
      }
      let ok = 0
      let failed = 0
      for (const storeId of storeIds) {
        const res = await window.shopilot.proxy.bind(storeId, proxyId)
        if (res.ok) ok++
        else failed++
      }
      await this.refreshStores()
      if (ok) this.toast(proxyId
        ? `已为 ${ok} 家店铺绑定代理${failed ? `（${failed} 家失败）` : ''}`
        : `已解除 ${ok} 家店铺的代理绑定${failed ? `（${failed} 家失败）` : ''}`,
      failed ? 'info' : 'success')
      else this.toast('批量绑定代理失败，请重试', 'error')
      return { ok, failed }
    },

    async archiveStores(storeIds: string[]): Promise<{ ok: number; failed: number }> {
      let ok = 0
      let failed = 0
      const open = new Set(this.openStoreIds)
      for (const storeId of storeIds) {
        const res = await window.shopilot.store.archive(storeId)
        if (!res.ok) { failed++; continue }
        ok++
        // 归档后关闭该店浏览器：侧栏已经看不到它，原生视图不能还盖着。
        if (open.has(storeId)) await this.closeStore(storeId)
      }
      await this.refreshStores()
      if (ok) this.toast(`已归档 ${ok} 家店铺${failed ? `（${failed} 家失败）` : ''}`, failed ? 'info' : 'success')
      else this.toast('批量归档失败，请重试', 'error')
      return { ok, failed }
    },

    async restoreStores(storeIds: string[]): Promise<{ ok: number; failed: number }> {
      let ok = 0
      let failed = 0
      for (const storeId of storeIds) {
        const res = await window.shopilot.store.restore(storeId)
        if (res.ok) ok++
        else failed++
      }
      await Promise.all([this.refreshStores(), this.refreshTrash()])
      if (ok) this.toast(`已恢复 ${ok} 家店铺${failed ? `（${failed} 家失败）` : ''}`, failed ? 'info' : 'success')
      else this.toast('批量恢复失败，请重试', 'error')
      return { ok, failed }
    },

    async moveStoresToTrash(storeIds: string[]): Promise<{ ok: number; failed: number }> {
      const removed = new Set<string>()
      let failed = 0
      for (const storeId of storeIds) {
        const res = await window.shopilot.store.deletePermanent(storeId)
        if (res.ok) removed.add(storeId)
        else failed++
      }
      if (removed.size) {
        this.openStoreIds = this.openStoreIds.filter(id => !removed.has(id))
        for (const storeId of removed) {
          delete this.tabsByStore[storeId]
          delete this.activeTabIdByStore[storeId]
        }
        if (this.displayedStoreId && removed.has(this.displayedStoreId)) {
          this.displayedStoreId = null
          this.selectedStoreId = null
          this.downloads = []
          this.downloadsStoreId = null
          this.bookmarks = []
          this.bookmarksStoreId = null
          void window.shopilot.browser.display(null)
        }
      }
      await Promise.all([this.refreshStores(), this.refreshTrash()])
      if (removed.size) this.toast(`已把 ${removed.size} 家店铺移入回收站${failed ? `（${failed} 家失败）` : ''}`, failed ? 'info' : 'success')
      else this.toast('批量移入回收站失败，请重试', 'error')
      return { ok: removed.size, failed }
    },

    async purgeStore(storeId: string) {
      const res = await window.shopilot.store.purge(storeId)
      if (res.ok) { await this.refreshTrash(); this.toast('已彻底删除', 'success') }
      else this.toast('彻底删除失败: ' + res.error.message, 'error')
    }
  }
})

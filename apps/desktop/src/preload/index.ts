/**
 * Preload Script
 * 在渲染进程加载前运行，暴露白名单 API
 * §10.1 Electron 安全：contextIsolation + sandbox
 */

import { contextBridge, ipcRenderer } from 'electron'
import { IPC_CHANNELS, EVENT_CHANNELS, createIpcInvoker } from '@shared/contracts/ipc'
import type { IPCResult, IpcRequest } from '@shared/contracts/ipc'
import { PLATFORM_CATALOG } from '@shared/constants/platforms'
import type { AgentUiState } from '@shared/schemas/agent'

/**
 * 暴露给渲染进程的安全 API
 */
const eventListenerWrappers = new Map<string, Map<(...args: any[]) => void, (...args: any[]) => void>>()

/**
 * 类型化 invoke：通道 → 入参/返回值的约束来自 `@shared/contracts/ipc` 的 IpcContract。
 *
 * 运行时与 `ipcRenderer.invoke` 完全一致（同一函数、同样参数、同样 Promise），
 * 只是把「通道 ↔ 请求/响应形状」的校验从人脑挪给 tsc：`window.shopilot` 的方法名、
 * 通道字符串与返回信封都不变，改的是**调用点写错通道或写错入参时编译不过**。
 * 尚未接入契约的通道（ai / proxy / …）继续走原来的 `ipcRenderer.invoke(...)`。
 */
const invoke = createIpcInvoker((channel, ...args) => ipcRenderer.invoke(channel, ...args))

const api = {
  // 店铺管理（契约域 store:*：返回值类型由 IpcContract 推导，不再逐方法手写泛型）
  store: {
    list: () => invoke(IPC_CHANNELS.STORE_LIST),
    get: (storeId: string) => invoke(IPC_CHANNELS.STORE_GET, { storeId }),
    create: (input: IpcRequest<'store:create'>) => invoke(IPC_CHANNELS.STORE_CREATE, input),
    update: (input: IpcRequest<'store:update'>) => invoke(IPC_CHANNELS.STORE_UPDATE, input),
    archive: (storeId: string) => invoke(IPC_CHANNELS.STORE_ARCHIVE, { storeId }),
    restore: (storeId: string) => invoke(IPC_CHANNELS.STORE_RESTORE, { storeId }),
    deletePermanent: (storeId: string) => invoke(IPC_CHANNELS.STORE_DELETE_PERMANENT, { storeId }),
    reorder: (orderedStoreIds: string[]) => invoke(IPC_CHANNELS.STORE_REORDER, { orderedStoreIds }),
    setGroup: (storeId: string, groupName: string | null) => invoke(IPC_CHANNELS.STORE_SET_GROUP, { storeId, groupName }),
    exportCsv: () => invoke(IPC_CHANNELS.STORE_EXPORT_CSV),
    importPreview: () => invoke(IPC_CHANNELS.STORE_IMPORT_PREVIEW),
    importApply: (rows: Array<Record<string, unknown>>) => invoke(IPC_CHANNELS.STORE_IMPORT_APPLY, { rows }),
    trashList: () => invoke(IPC_CHANNELS.STORE_TRASH_LIST),
    purge: (storeId: string) => invoke(IPC_CHANNELS.STORE_PURGE, { storeId })
  },
  
  // 浏览器（契约域 browser:* / browser:tab:*）
  browser: {
    open: (storeId: string, opts?: { display?: boolean }) => invoke(IPC_CHANNELS.BROWSER_OPEN, { storeId, ...(opts || {}) }),
    // 邀约专用：在店铺当前标签页视口坐标注入受信任鼠标点击（达人广场「在线沟通」需 isTrusted）
    inviteClickAt: (input: { storeId: string; x: number; y: number }) => invoke(IPC_CHANNELS.BROWSER_INVITE_CLICK_AT, input),
    close: (storeId: string) => invoke(IPC_CHANNELS.BROWSER_CLOSE, { storeId }),
    display: (storeId: string | null) => invoke(IPC_CHANNELS.BROWSER_DISPLAY, { storeId }),
    /** 注册标签页对应的 webview 内容，供主进程维护其挂载关系 */
    registerWebview: (storeId: string, tabId: string, webContentsId: number) =>
      invoke(IPC_CHANNELS.BROWSER_REGISTER_WEBVIEW, { storeId, tabId, webContentsId }),
    /** 上报浏览器内容区域边界，供已注册 webview 同步布局 */
    setViewport: (bounds: { x: number, y: number, width: number, height: number }) => invoke(IPC_CHANNELS.BROWSER_SET_VIEWPORT, bounds),
    partitionUsage: () => invoke(IPC_CHANNELS.BROWSER_PARTITION_USAGE),
    partitionClean: (storeId: string) => invoke(IPC_CHANNELS.BROWSER_PARTITION_CLEAN, { storeId }),
    /** 弹层打开/关闭：暂时隐藏/恢复已注册 webview */
    setViewsObscured: (obscured: boolean, reason: 'modal' | 'agent' = 'modal') => invoke(IPC_CHANNELS.BROWSER_SET_VIEWS_OBSCURED, { obscured, reason }),
    
    tab: {
      create: (storeId: string, url?: string) => invoke(IPC_CHANNELS.BROWSER_TAB_CREATE, { storeId, url }),
      activate: (storeId: string, tabId: string) => invoke(IPC_CHANNELS.BROWSER_TAB_ACTIVATE, { storeId, tabId }),
      close: (storeId: string, tabId: string) => invoke(IPC_CHANNELS.BROWSER_TAB_CLOSE, { storeId, tabId }),
      /** 批量关闭：mode=ids（多选）/ others（关闭其他）/ all（关闭全部） */
      closeMany: (input: { storeId: string, mode: 'ids' | 'others' | 'all', tabIds?: string[], keepTabId?: string, includePinned?: boolean }) =>
        invoke(IPC_CHANNELS.BROWSER_TAB_CLOSE_MANY, input),
      /** 恢复最近关闭的标签页；没有记录时返回 { reopened:false } */
      reopen: (storeId: string) => invoke(IPC_CHANNELS.BROWSER_TAB_REOPEN, { storeId }),
      reorder: (storeId: string, orderedTabIds: string[]) => invoke(IPC_CHANNELS.BROWSER_TAB_REORDER, { storeId, orderedTabIds }),
      setPinned: (storeId: string, tabId: string, pinned: boolean) => invoke(IPC_CHANNELS.BROWSER_TAB_SET_PINNED, { storeId, tabId, pinned }),
      list: (storeId: string) => invoke(IPC_CHANNELS.BROWSER_TAB_LIST, { storeId }),
      control: (storeId: string, tabId: string, action: 'back' | 'forward' | 'reload' | 'stop' | 'hard-reload') => invoke(IPC_CHANNELS.BROWSER_TAB_CONTROL, { storeId, tabId, action })
    },
    
    navigate: (storeId: string, tabId: string, url: string) => invoke(IPC_CHANNELS.BROWSER_NAVIGATE, { storeId, tabId, url }),
    prepareInviteSquare: (storeId: string, input: Omit<IpcRequest<'browser:prepareInviteSquare'>, 'storeId'>) => invoke(IPC_CHANNELS.BROWSER_PREPARE_INVITE_SQUARE, { storeId, ...input }),
    /** 邀约台账：近 N 天已邀过的达人昵称（"7 天内不重复邀约"的判据来源） */
    recentInviteHistory: (input: { storeId: string; days?: number; limit?: number }) => invoke(IPC_CHANNELS.INVITE_RECENT_HISTORY, input),
    clearData: (storeId: string, types: IpcRequest<'browser:clearData'>['types'], origin?: string) => invoke(IPC_CHANNELS.BROWSER_CLEAR_DATA, { storeId, types, origin }),
    capture: (storeId: string, tabId: string, format: 'png' | 'jpeg') => invoke(IPC_CHANNELS.BROWSER_CAPTURE, { storeId, tabId, format }),
    /** 编排器「拾取元素」：picker-mode 下在店铺页面上点一下，取回锚点填进参数框 */
    pickElement: (storeId: string, mode: 'selector' | 'text') =>
      invoke(IPC_CHANNELS.BROWSER_PICK_ELEMENT, { storeId, mode }),
    openWindow: (storeId: string, tabId: string) => invoke(IPC_CHANNELS.BROWSER_OPEN_WINDOW, { storeId, tabId }),
    /** 只读：当前显示的店铺与各已打开店铺的标签页（渲染层重载后补齐状态用） */
    state: () => invoke(IPC_CHANNELS.BROWSER_STATE),
    memoryDiagnostics: () => invoke(IPC_CHANNELS.BROWSER_MEMORY_DIAGNOSTICS),
    /** 从店铺页面读真实店铺名（只读页面；返回建议值，改名仍走 store.update 由用户确认） */
    readStoreName: (storeId: string, tabId?: string) => invoke(IPC_CHANNELS.BROWSER_READ_STORE_NAME, { storeId, tabId })
  },
  
  // 书签
  bookmark: {
    list: (storeId?: string): Promise<IPCResult> => ipcRenderer.invoke(IPC_CHANNELS.BOOKMARK_LIST, { storeId }),
    create: (input: any): Promise<IPCResult> => ipcRenderer.invoke(IPC_CHANNELS.BOOKMARK_CREATE, input),
    delete: (bookmarkId: string): Promise<IPCResult> => ipcRenderer.invoke(IPC_CHANNELS.BOOKMARK_DELETE, { bookmarkId }),
    entryRoutes: (storeId: string): Promise<IPCResult> => ipcRenderer.invoke(IPC_CHANNELS.BOOKMARK_ENTRY_ROUTES, { storeId })
  },

  // 平台目录（国内四家：拼多多/微信小店/快手小店/抖店）—— 只读静态数据，主/渲染同源
  platforms: PLATFORM_CATALOG.map(p => ({
    name: p.name,
    color: p.color,
    adminUrl: p.adminUrl,
    entryRoutes: p.entryRoutes.map(r => ({ title: r.title, url: r.url })),
    // 发票入口（「发票中心」用）：verified=true 表示已真机实测
    invoiceRoutes: p.invoiceRoutes.map(r => ({ title: r.title, url: r.url, verified: r.verified === true }))
  })),
  
  // 下载
  download: {
    list: (storeId: string, limit?: number): Promise<IPCResult> => ipcRenderer.invoke(IPC_CHANNELS.DOWNLOAD_LIST, { storeId, limit }),
    showInFolder: (downloadId: string): Promise<IPCResult> => ipcRenderer.invoke(IPC_CHANNELS.DOWNLOAD_SHOW_IN_FOLDER, { downloadId }),
    // 进行中下载的控制（2026-11-08）：只对主进程里仍在跑的实例生效，
    // 历史记录会返回 not-active，界面据此提示"该记录已结束，无法继续"。
    pause: (downloadId: string): Promise<IPCResult> => ipcRenderer.invoke(IPC_CHANNELS.DOWNLOAD_PAUSE, { downloadId }),
    resume: (downloadId: string): Promise<IPCResult> => ipcRenderer.invoke(IPC_CHANNELS.DOWNLOAD_RESUME, { downloadId }),
    cancel: (downloadId: string): Promise<IPCResult> => ipcRenderer.invoke(IPC_CHANNELS.DOWNLOAD_CANCEL, { downloadId })
  },

  // 环境配置 - §6.6
  profile: {
    get: (storeId: string): Promise<IPCResult> => ipcRenderer.invoke(IPC_CHANNELS.PROFILE_GET, { storeId }),
    update: (storeId: string, patch: any): Promise<IPCResult> => ipcRenderer.invoke(IPC_CHANNELS.PROFILE_UPDATE, { storeId, patch }),
    verify: (storeId: string): Promise<IPCResult> => ipcRenderer.invoke(IPC_CHANNELS.PROFILE_VERIFY, { storeId }),
    lock: (storeId: string, locked: boolean): Promise<IPCResult> => ipcRenderer.invoke(IPC_CHANNELS.PROFILE_LOCK, { storeId, locked }),
    copyConfig: (sourceStoreId: string, targetStoreIds: string[]): Promise<IPCResult> => ipcRenderer.invoke(IPC_CHANNELS.PROFILE_COPY_CONFIG, { sourceStoreId, targetStoreIds })
  },

  // 概览/设置/审计 - §6.6 §6.7
  overview: {
    stats: (): Promise<IPCResult> => ipcRenderer.invoke(IPC_CHANNELS.OVERVIEW_STATS),
    /** 数据中心：所有店铺的汇总数据（只读） */
    datacenter: (): Promise<IPCResult> => ipcRenderer.invoke(IPC_CHANNELS.OVERVIEW_DATACENTER),
    /** 数据分析：经营指标（自动采集优先、任务快照兜底；带周期与来源） */
    analytics: (input?: { periodType?: string }): Promise<IPCResult> => ipcRenderer.invoke(IPC_CHANNELS.OVERVIEW_ANALYTICS, input ?? {}),
    /** 数据分析：把当前周期/平台的经营指标导出为 CSV（弹保存框） */
    analyticsExport: (input?: { periodType?: string; platform?: string }): Promise<IPCResult> => ipcRenderer.invoke(IPC_CHANNELS.OVERVIEW_ANALYTICS_EXPORT, input ?? {}),
    /** 发票/涉税后台采集最近运行记录（只读） */
    collectionHistory: (domain: 'invoice' | 'tax', limit?: number): Promise<IPCResult> => ipcRenderer.invoke(IPC_CHANNELS.OVERVIEW_COLLECTION_HISTORY, { domain, limit }),
    /** 发票中心：各店铺的待开票信息（来自发票页 readTable 快照） */
    invoiceCenter: (): Promise<IPCResult> => ipcRenderer.invoke(IPC_CHANNELS.OVERVIEW_INVOICE_CENTER),
    /** 发票中心：把待开票清单导出为 CSV（弹保存框）。传 licenseKey = 只导出该开票主体的行（跟随屏上筛选） */
    invoiceExport: (input?: { licenseKey?: string }): Promise<IPCResult> => ipcRenderer.invoke(IPC_CHANNELS.OVERVIEW_INVOICE_EXPORT, input ?? {}),
    /**
     * 涉税信息报送：各店铺的平台侧报送数据（来自涉税报送页 readTable 快照）。
     * 返回体带 `disclaimer`（平台写明该数据不得作为税务申报依据）——界面与数据同屏显示。
     */
    taxReport: (): Promise<IPCResult> => ipcRenderer.invoke(IPC_CHANNELS.OVERVIEW_TAX_REPORT),
    /** 店铺主体：把已采到的 entity.* 快照写进店铺营业执照（空则填；不一致不覆盖，如实回报） */
    entityApply: (): Promise<IPCResult> => ipcRenderer.invoke(IPC_CHANNELS.OVERVIEW_ENTITY_APPLY),
    /** 手动录入经营指标（平台反抓取导致无法自动读取时，由用户看页面录入） */
    manualMetric: (storeId: string, metric: string, value: number): Promise<IPCResult> =>
      ipcRenderer.invoke(IPC_CHANNELS.OVERVIEW_MANUAL_METRIC, { storeId, metric, value })
  },
  // 设置（契约域 settings:*）
  settings: {
    get: (key: string) => invoke(IPC_CHANNELS.SETTINGS_GET, { key }),
    set: (key: string, value: any) => invoke(IPC_CHANNELS.SETTINGS_SET, { key, value })
  },
  audit: {
    query: (filter?: any): Promise<IPCResult> => ipcRenderer.invoke(IPC_CHANNELS.AUDIT_QUERY, { filter }),
    export: (filter?: any, outputPath?: string): Promise<IPCResult> => ipcRenderer.invoke(IPC_CHANNELS.AUDIT_EXPORT, { filter, outputPath })
  },
  diagnostics: {
    export: (outputPath?: string): Promise<IPCResult> => ipcRenderer.invoke(IPC_CHANNELS.DIAGNOSTICS_EXPORT, { outputPath })
  },

  // 缓存清理与软件自检（设置中心「数据与维护」）——2026-10-16 新增（契约域 maintenance:*）
  maintenance: {
    /** 清除软件缓存：只清应用界面自己的缓存（默认会话），不动店铺数据与登录态 */
    clearAppCache: () => invoke(IPC_CHANNELS.MAINTENANCE_CLEAR_APP_CACHE),
    /** 清除浏览器缓存：所有店铺分区的网页缓存，Cookie 与站点存储保留 */
    clearBrowserCache: () => invoke(IPC_CHANNELS.MAINTENANCE_CLEAR_BROWSER_CACHE),
    /** 诊断软件：只读自检，逐项返回事实与下一步 */
    softwareDiagnostics: () => invoke(IPC_CHANNELS.MAINTENANCE_SOFTWARE_DIAGNOSTICS),
    /** 存储位置：数据/数据库/日志/备份目录（只读路径） */
    paths: () => invoke(IPC_CHANNELS.MAINTENANCE_PATHS),
    /** 在系统文件管理器中打开白名单目录（data/logs/backups） */
    openDir: (target: 'data' | 'logs' | 'backups') => invoke(IPC_CHANNELS.MAINTENANCE_OPEN_DIR, { target })
  },

  // 浏览器扩展（本地解包，实验性）：导入路径只能由主进程目录选择框产生（契约域 extensions:*）
  extensions: {
    list: () => invoke(IPC_CHANNELS.EXTENSION_LIST),
    import: () => invoke(IPC_CHANNELS.EXTENSION_IMPORT),
    setEnabled: (id: string, enabled: boolean) => invoke(IPC_CHANNELS.EXTENSION_SET_ENABLED, { id, enabled }),
    setMaster: (enabled: boolean) => invoke(IPC_CHANNELS.EXTENSION_SET_MASTER, { enabled }),
    remove: (id: string) => invoke(IPC_CHANNELS.EXTENSION_REMOVE, { id }),
    reload: (id: string) => invoke(IPC_CHANNELS.EXTENSION_RELOAD, { id }),
    /** 打开扩展目录（不带 id 打开管理根目录），方便自己写插件后直接编辑并重载 */
    openDir: (id?: string) => invoke(IPC_CHANNELS.EXTENSION_OPEN_DIR, id ? { id } : {}),
    /** 插件中心：内置目录（随安装包发）；只传条目 key，不传路径 */
    catalog: () => invoke(IPC_CHANNELS.EXTENSION_CATALOG_LIST),
    installFromCatalog: (key: string) => invoke(IPC_CHANNELS.EXTENSION_CATALOG_INSTALL, { key })
  },

  // 代理 - §6.3（渲染层可传明文凭据，Main 立即加密保管，绝不回显）
  proxy: {
    test: (proxyDraft: any, proxyId?: string): Promise<IPCResult> => ipcRenderer.invoke(IPC_CHANNELS.PROXY_TEST, { proxyDraft, proxyId }),
    list: (): Promise<IPCResult> => ipcRenderer.invoke(IPC_CHANNELS.PROXY_LIST),
    create: (draft: any, username?: string, password?: string): Promise<IPCResult> => ipcRenderer.invoke(IPC_CHANNELS.PROXY_CREATE, { draft, username, password }),
    update: (proxyId: string, patch: any): Promise<IPCResult> => ipcRenderer.invoke(IPC_CHANNELS.PROXY_UPDATE, { proxyId, patch }),
    delete: (proxyId: string): Promise<IPCResult> => ipcRenderer.invoke(IPC_CHANNELS.PROXY_DELETE, { proxyId }),
    importBatch: (items: any[]): Promise<IPCResult> => ipcRenderer.invoke(IPC_CHANNELS.PROXY_IMPORT_BATCH, { items }),
    bind: (storeId: string, proxyId: string | null): Promise<IPCResult> => ipcRenderer.invoke(IPC_CHANNELS.PROXY_BIND, { storeId, proxyId }),
    history: (proxyId: string, limit?: number): Promise<IPCResult> => ipcRenderer.invoke(IPC_CHANNELS.PROXY_HISTORY, { proxyId, limit })
  },

  // 会话 - §6.3（导出/导入经主进程托管对话框；Cookie 查看器）—— 契约域 session:*
  session: {
    status: (storeId: string) => invoke(IPC_CHANNELS.SESSION_STATUS, { storeId }),
    checkLoginStatus: (storeId: string) =>
      invoke(IPC_CHANNELS.SESSION_CHECK_LOGIN_STATUS, { storeId }),
    /** 批量登录检测（串行，最多 20 家）：未检测/未识别与"未登录"分开返回 */
    batchCheckLogin: (storeIds: string[]) =>
      invoke(IPC_CHANNELS.SESSION_BATCH_LOGIN, { storeIds }),
    export: (storeId: string, outputPath?: string, validDays?: number) =>
      invoke(IPC_CHANNELS.SESSION_EXPORT, { storeId, outputPath, validDays }),
    import: (storeId: string, filePath?: string, pickFile?: boolean) =>
      invoke(IPC_CHANNELS.SESSION_IMPORT, { storeId, filePath, pickFile }),
    cookies: (storeId: string, search?: string) =>
      invoke(IPC_CHANNELS.SESSION_COOKIES, { storeId, search }),
    deleteCookie: (storeId: string, name: string, domain: string, path: string, secure?: boolean) =>
      invoke(IPC_CHANNELS.SESSION_DELETE_COOKIE, { storeId, name, domain, path, secure }),
    clearCookies: (storeId: string) => invoke(IPC_CHANNELS.SESSION_CLEAR_COOKIES, { storeId })
  },

  // 经营数据：只暴露安全的聚合结果和有限查询参数，不暴露 Session/请求凭据。
  // 计划管理只接受 storeId / 周期 / 分页 / 状态过滤——主进程用 Zod strict 再把一道关，
  // 多传一个字段直接判非法（不接受 SQL、URL、Session、WebContents 或任意脚本）。
  // 入参形状直接取契约（= 主进程用于校验的 shared Zod schema 的输入侧），周期/排序/状态这些
  // 枚举因此不会再被写成宽泛的 string。
  salesMetrics: {
    collect: (input: IpcRequest<'salesMetrics:collect'>) =>
      invoke(IPC_CHANNELS.SALES_METRICS_COLLECT, input),
    latest: (input: IpcRequest<'salesMetrics:latest'>) =>
      invoke(IPC_CHANNELS.SALES_METRICS_LATEST, input),
    list: (input: IpcRequest<'salesMetrics:list'>) =>
      invoke(IPC_CHANNELS.SALES_METRICS_LIST, input),
    plans: (input: IpcRequest<'salesMetrics:plan:list'> = {}) =>
      invoke(IPC_CHANNELS.SALES_METRICS_PLAN_LIST, input),
    planGet: (storeId: string) =>
      invoke(IPC_CHANNELS.SALES_METRICS_PLAN_GET, { storeId }),
    planUpdate: (input: IpcRequest<'salesMetrics:plan:update'>) =>
      invoke(IPC_CHANNELS.SALES_METRICS_PLAN_UPDATE, input),
    planPause: (storeId: string) =>
      invoke(IPC_CHANNELS.SALES_METRICS_PLAN_PAUSE, { storeId }),
    planResume: (storeId: string) =>
      invoke(IPC_CHANNELS.SALES_METRICS_PLAN_RESUME, { storeId }),
    /** 立即采集：只入队，结果通过 salesMetrics:runFinished 事件回报（依次能看到 RUNNING→终态）。 */
    planRunNow: (storeId: string, periodType?: IpcRequest<'salesMetrics:plan:runNow'>['periodType']) =>
      invoke(IPC_CHANNELS.SALES_METRICS_PLAN_RUN_NOW, { storeId, periodType }),
    runs: (input: IpcRequest<'salesMetrics:runs:list'> = {}) =>
      invoke(IPC_CHANNELS.SALES_METRICS_RUNS_LIST, input),
    health: () => invoke(IPC_CHANNELS.SALES_METRICS_HEALTH)
  },

  // 应用锁 - §6.5（契约域 security:*）
  security: {
    status: () => invoke(IPC_CHANNELS.SECURITY_STATUS),
    setPassword: (password?: string, oldPassword?: string) =>
      invoke(IPC_CHANNELS.SECURITY_SET_PASSWORD, { password, oldPassword }),
    removePassword: (credential?: string) => invoke(IPC_CHANNELS.SECURITY_REMOVE_PASSWORD, { credential }),
    lock: () => invoke(IPC_CHANNELS.SECURITY_LOCK),
    unlock: (credential: string) => invoke(IPC_CHANNELS.SECURITY_UNLOCK, { credential })
  },

  // 备份 - §6.5
  backup: {
    create: (label?: string): Promise<IPCResult> => ipcRenderer.invoke(IPC_CHANNELS.BACKUP_CREATE, { label }),
    list: (): Promise<IPCResult> => ipcRenderer.invoke(IPC_CHANNELS.BACKUP_LIST),
    restore: (backupId: string): Promise<IPCResult> => ipcRenderer.invoke(IPC_CHANNELS.BACKUP_RESTORE, { backupId }),
    prune: (): Promise<IPCResult> => ipcRenderer.invoke(IPC_CHANNELS.BACKUP_PRUNE)
  },

  // 任务引擎 - §6.4（只能触发白名单动作，任意代码路径不存在）
  /**
   * 达人邀约 v2：批次 / 逐人记录 / 汇总。
   * 启动仍由主进程创建 TaskRun；这里不暴露任何任意步骤执行入口。
   */
  invite: {
    startCampaign: (input: IpcRequest<'invite:campaign:start'>) => invoke(IPC_CHANNELS.INVITE_CAMPAIGN_START, JSON.parse(JSON.stringify(input))),
    campaigns: (input: { storeId?: string; limit?: number } = {}) => invoke(IPC_CHANNELS.INVITE_CAMPAIGN_LIST, input),
    campaignDetail: (campaignId: string) => invoke(IPC_CHANNELS.INVITE_CAMPAIGN_DETAIL, { campaignId }),
    cancelScheduled: (campaignId: string) => invoke(IPC_CHANNELS.INVITE_CAMPAIGN_CANCEL, { campaignId }),
    records: (input: { storeId?: string; campaignId?: string; status?: string; limit?: number; offset?: number } = {}) => invoke(IPC_CHANNELS.INVITE_RECORDS_LIST, input),
    updateRecordStatus: (input: { id: string; storeId: string; status: string; reason?: string }) => invoke(IPC_CHANNELS.INVITE_RECORDS_UPDATE_STATUS, input),
    summary: (input: { storeId?: string } = {}) => invoke(IPC_CHANNELS.INVITE_RECORDS_SUMMARY, input),
    quota: (input: { storeId: string }) => invoke(IPC_CHANNELS.INVITE_QUOTA_GET, input),
    creators: {
      list: (input: { storeId?: string; platform?: string; query?: string; blacklisted?: boolean; limit?: number } = {}) => invoke(IPC_CHANNELS.INVITE_CREATORS_LIST, input),
      update: (input: IpcRequest<'invite:creators:update'>) => invoke(IPC_CHANNELS.INVITE_CREATORS_UPDATE, JSON.parse(JSON.stringify(input))),
      blacklisted: (input: { storeId: string; platform: string }) => invoke(IPC_CHANNELS.INVITE_CREATORS_BLACKLIST, input)
    },
    scripts: {
      list: (input: { storeId: string; platform?: string }) => invoke(IPC_CHANNELS.INVITE_SCRIPTS_LIST, input),
      save: (input: IpcRequest<'invite:scripts:save'>) => invoke(IPC_CHANNELS.INVITE_SCRIPTS_SAVE, JSON.parse(JSON.stringify(input))),
      remove: (input: { id: string; storeId: string }) => invoke(IPC_CHANNELS.INVITE_SCRIPTS_DELETE, input)
    },
    productSets: {
      list: (input: { storeId: string; platform?: string }) => invoke(IPC_CHANNELS.INVITE_PRODUCT_SETS_LIST, input),
      save: (input: IpcRequest<'invite:productSets:save'>) => invoke(IPC_CHANNELS.INVITE_PRODUCT_SETS_SAVE, JSON.parse(JSON.stringify(input))),
      remove: (input: { id: string; storeId: string }) => invoke(IPC_CHANNELS.INVITE_PRODUCT_SETS_DELETE, input)
    }
  },

  // 任务引擎（契约域 task:*）
  task: {
    create: (input: IpcRequest<'task:create'>) => invoke(IPC_CHANNELS.TASK_CREATE, input),
    list: () => invoke(IPC_CHANNELS.TASK_LIST),
    run: (taskId: string, storeId?: string) => invoke(IPC_CHANNELS.TASK_RUN, { taskId, storeId }),
    pause: (runId: string) => invoke(IPC_CHANNELS.TASK_PAUSE, { runId }),
    resume: (runId: string, mode?: 'continue' | 'retry') => invoke(IPC_CHANNELS.TASK_RESUME, { runId, mode }),
    cancel: (runId: string) => invoke(IPC_CHANNELS.TASK_CANCEL, { runId }),
    confirm: (runId: string, approved: boolean) => invoke(IPC_CHANNELS.TASK_CONFIRM, { runId, approved }),
    results: (runId: string) => invoke(IPC_CHANNELS.TASK_RESULTS, { runId }),
    delete: (taskId: string) => invoke(IPC_CHANNELS.TASK_DELETE, { taskId }),
    update: (input: IpcRequest<'task:update'>) => invoke(IPC_CHANNELS.TASK_UPDATE, JSON.parse(JSON.stringify(input))),
    fireScheduled: (taskId: string) => invoke(IPC_CHANNELS.TASK_CREATE_FIRE, { taskId })
  },

  // Agent 只暴露普通文本对话与抽屉 UI 状态；软件/页面/任务操作不属于 Agent API。
  agent: {
    uiGet: (): Promise<IPCResult<AgentUiState>> => ipcRenderer.invoke(IPC_CHANNELS.AGENT_UI_GET),
    // Pinia 对象是 Proxy，Electron structured clone 无法直接序列化；只复制 Agent schema 中的 JSON 值。
    uiSet: (state: AgentUiState): Promise<IPCResult<AgentUiState>> => ipcRenderer.invoke(IPC_CHANNELS.AGENT_UI_SET, JSON.parse(JSON.stringify(state))),
    chat: (message: string, history?: Array<{ role: 'user' | 'assistant'; text: string }>): Promise<IPCResult<{ text: string; model: string; elapsedMs: number }>> =>
      ipcRenderer.invoke(IPC_CHANNELS.AGENT_CHAT, JSON.parse(JSON.stringify({ message, history: history || [] })))
  },

  // Agent 模型管理桥已随「Agent 模型」设置页一起下线：对话只走主 Agent 那条与「AI 配置」自动同步的
  // Profile（syncMainAgentProfileFromAiConfig），不再向渲染层暴露模型 Profile 管理接口。

  // 店铺指标快照 - §5.11（契约域 snapshot:list）
  snapshot: {
    list: (storeId: string, limit?: number) => invoke(IPC_CHANNELS.SNAPSHOT_LIST, { storeId, limit })
  },

  // 电商客服：独立的店铺消息监控摘要，不暴露平台页面、正文或会话凭据（契约域 customerService:*）
  customerService: {
    prepare: (storeId: string) =>
      invoke(IPC_CHANNELS.CUSTOMER_SERVICE_PREPARE, { storeId }),
    list: (input: { storeId?: string; limit?: number } = {}) =>
      invoke(IPC_CHANNELS.CUSTOMER_SERVICE_STATUS_LIST, input),
    checkNow: (storeId: string) =>
      invoke(IPC_CHANNELS.CUSTOMER_SERVICE_CHECK_NOW, { storeId })
  },
  
  // 窗口装饰 - §17（顶部融合标题栏：右上角原生窗口按钮 overlay 底色随 UI 状态切换）
  windowChrome: {
    setTitlebarOverlay: (opts: { color?: string, symbolColor?: string }): Promise<IPCResult> =>
      ipcRenderer.invoke(IPC_CHANNELS.WINDOW_SET_TITLEBAR_OVERLAY, opts)
  },

  // 软件更新
  update: {
    status: (): Promise<IPCResult> => ipcRenderer.invoke(IPC_CHANNELS.UPDATE_STATUS),
    check: (): Promise<IPCResult> => ipcRenderer.invoke(IPC_CHANNELS.UPDATE_CHECK),
    download: (): Promise<IPCResult> => ipcRenderer.invoke(IPC_CHANNELS.UPDATE_DOWNLOAD),
    install: (): Promise<IPCResult> => ipcRenderer.invoke(IPC_CHANNELS.UPDATE_INSTALL)
  },

  // 大模型（AI）配置 - §4.4：Key 只在主进程 safeStorage，IPC 仅回"是否已配置"
  ai: {
    configGet: (): Promise<IPCResult> => ipcRenderer.invoke(IPC_CHANNELS.AI_CONFIG_GET),
    configSet: (input: { endpoint?: string, model?: string, timeoutMs?: number }): Promise<IPCResult> =>
      ipcRenderer.invoke(IPC_CHANNELS.AI_CONFIG_SET, input),
    setKey: (key: string): Promise<IPCResult> => ipcRenderer.invoke(IPC_CHANNELS.AI_KEY_SET, { key }),
    clearKey: (): Promise<IPCResult> => ipcRenderer.invoke(IPC_CHANNELS.AI_KEY_CLEAR),
    test: (): Promise<IPCResult> => ipcRenderer.invoke(IPC_CHANNELS.AI_TEST),
    listModels: (): Promise<IPCResult> => ipcRenderer.invoke(IPC_CHANNELS.AI_MODELS_LIST),
    imageConfigGet: (): Promise<IPCResult> => ipcRenderer.invoke(IPC_CHANNELS.AI_IMAGE_CONFIG_GET),
    imageConfigSet: (input: { endpoint?: string, model?: string, timeoutMs?: number }): Promise<IPCResult> =>
      ipcRenderer.invoke(IPC_CHANNELS.AI_IMAGE_CONFIG_SET, input),
    setImageKey: (key: string): Promise<IPCResult> => ipcRenderer.invoke(IPC_CHANNELS.AI_IMAGE_KEY_SET, { key }),
    clearImageKey: (): Promise<IPCResult> => ipcRenderer.invoke(IPC_CHANNELS.AI_IMAGE_KEY_CLEAR),
    testImage: (): Promise<IPCResult> => ipcRenderer.invoke(IPC_CHANNELS.AI_IMAGE_TEST),
    listImageModels: (): Promise<IPCResult> => ipcRenderer.invoke(IPC_CHANNELS.AI_IMAGE_MODELS_LIST),
    generateImage: (input: { prompt: string; size?: string; n?: number; confirmed?: boolean; cancelKey?: string; sourceImages?: Array<{ name: string; mimeType: string; b64Json: string }> }): Promise<IPCResult> =>
      ipcRenderer.invoke(IPC_CHANNELS.AI_IMAGE_GENERATE, JSON.parse(JSON.stringify(input))),
    // 取消正在进行的生图（按 cancelKey；主进程中断 fetch，额度不会被"丢结果"白白消耗完还继续跑）
    cancelImage: (cancelKey: string): Promise<IPCResult> =>
      ipcRenderer.invoke(IPC_CHANNELS.AI_IMAGE_CANCEL, { cancelKey: String(cancelKey).slice(0, 64) }),
    // 把生成结果存到本地（不传 outputPath 时主进程弹"另存为"）
    saveImage: (input: { b64Json: string; mimeType?: string; suggestedName?: string; outputPath?: string }): Promise<IPCResult> =>
      ipcRenderer.invoke(IPC_CHANNELS.AI_IMAGE_SAVE, JSON.parse(JSON.stringify(input))),
    revealImage: (path: string): Promise<IPCResult> =>
      ipcRenderer.invoke(IPC_CHANNELS.AI_IMAGE_REVEAL, { path })
  },

  // 素材库：只传 data URL / id，不暴露本地绝对路径
  assets: {
    // 列表按页取（筛选与分页都在主进程做）；不传参数 = 第一页
    list: (input?: { query?: string; source?: 'upload' | 'chat-image' | 'product-main' | 'all'; tag?: string; offset?: number; limit?: number }): Promise<IPCResult> =>
      ipcRenderer.invoke(IPC_CHANNELS.ASSETS_LIST, input ? JSON.parse(JSON.stringify(input)) : {}),
    addDataUrl: (input: { dataUrl: string; name?: string; tags?: string[]; source?: 'upload' | 'chat-image' | 'product-main' }): Promise<IPCResult> =>
      ipcRenderer.invoke(IPC_CHANNELS.ASSETS_ADD_DATA_URL, JSON.parse(JSON.stringify(input))),
    update: (input: { id: string; name?: string; tags?: string[] }): Promise<IPCResult> =>
      ipcRenderer.invoke(IPC_CHANNELS.ASSETS_UPDATE, JSON.parse(JSON.stringify(input))),
    remove: (id: string): Promise<IPCResult> => ipcRenderer.invoke(IPC_CHANNELS.ASSETS_REMOVE, id),
    read: (id: string): Promise<IPCResult> => ipcRenderer.invoke(IPC_CHANNELS.ASSETS_READ, id),
    reveal: (id: string): Promise<IPCResult> => ipcRenderer.invoke(IPC_CHANNELS.ASSETS_REVEAL, id)
  },

  // 事件监听
  on: (channel: string, callback: (...args: any[]) => void): void => {
    // 只允许白名单事件
    const allowedChannels: string[] = Object.values(EVENT_CHANNELS)
    if (!allowedChannels.includes(channel) || typeof callback !== 'function') return
    const wrapped = (_event: unknown, ...args: any[]) => callback(...args)
    let byCallback = eventListenerWrappers.get(channel)
    if (!byCallback) { byCallback = new Map(); eventListenerWrappers.set(channel, byCallback) }
    const previous = byCallback.get(callback)
    if (previous) ipcRenderer.removeListener(channel, previous as any)
    byCallback.set(callback, wrapped)
    ipcRenderer.on(channel, wrapped as any)
  },
  
  // 移除事件监听
  off: (channel: string, callback: (...args: any[]) => void): void => {
    const allowedChannels: string[] = Object.values(EVENT_CHANNELS)
    if (!allowedChannels.includes(channel) || typeof callback !== 'function') return
    const byCallback = eventListenerWrappers.get(channel)
    const wrapped = byCallback?.get(callback)
    if (!wrapped) return
    ipcRenderer.removeListener(channel, wrapped as any)
    byCallback?.delete(callback)
    if (byCallback?.size === 0) eventListenerWrappers.delete(channel)
  }
}

// Keep the wrapper created by `on` so `off` can actually detach it.  The
// previous anonymous wrapper was impossible to remove with the caller's
// original callback and accumulated duplicate progress events after view
// remounts.
// 暴露 API 到渲染进程 - §10.1 只通过 preload 暴露白名单 API
contextBridge.exposeInMainWorld('shopilot', api)

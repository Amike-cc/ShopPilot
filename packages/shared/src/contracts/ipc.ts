/**
 * IPC 统一返回值类型 - §6
 *
 * 2026-09-26 审计 P2：`details` 已从 `any` 收紧为 `unknown`（错误明细的消费者必须自己收窄）。
 * 默认泛型参数仍是 `any` —— 这是**故意**的：IPC 信封对渲染层是动态边界，具体形状由各调用点
 * 自行声明（`IPCResult<Store[]>`）；改成 `unknown` 会让 25 处调用点失去可读性收益却只换来报错。
 * 本文件因此是 `packages/shared` 里唯一允许显式 `any` 的位置（见下方 eslint-disable 与项目规则）。
 */
/**
 * 通道级契约（IpcContract，文件末尾）的取材来源 —— 全部是 **type-only** 导入：
 * 契约只借用这些 Schema/接口的「类型」，不把它们拉进运行时依赖（preload 打包体积不受影响）。
 */
import type { z } from 'zod'
import type {
  Store,
  storeCreateSchema,
  storeGroupSchema,
  storeIdInputSchema,
  storeReorderSchema,
  storeUpdateSchema
} from '../schemas/store'
import type { TaskCreateInput, TaskResults, TaskScheduledFiredEvent, TaskView } from '../schemas/task'
import type {
  browserCaptureSchema,
  browserPreviewPdfSchema,
  browserClearDataSchema,
  browserDisplaySchema,
  browserNavigateSchema,
  browserOpenSchema,
  browserOpenWindowSchema,
  browserPickElementSchema,
  browserReadStoreNameSchema,
  browserRegisterWebviewSchema,
  browserStoreIdSchema,
  browserTabControlSchema,
  browserTabCreateSchema,
  browserTabInputSchema,
  browserTabPinnedSchema,
  browserTabMutedSchema,
  browserPrintSchema,
  browserSavePdfSchema,
  permissionRespondSchema,
  sitePermissionListSchema,
  sitePermissionForgetSchema,
  historyListSchema,
  historyDeleteSchema,
  historyClearSchema,
  browserTabReorderSchema,
  browserTabsCloseManySchema,
  browserViewportSchema,
  browserViewsObscuredSchema
} from '../schemas/browser'
import type {
  browserExtensionCatalogInstallSchema,
  browserExtensionIdInputSchema,
  browserExtensionOpenDirSchema,
  browserExtensionSetEnabledSchema,
  browserExtensionSetMasterSchema
} from '../schemas/extension'
import type {
  BrowserExtensionCatalogInstallResult,
  BrowserExtensionCatalogResult,
  BrowserExtensionImportResult,
  BrowserExtensionListResult,
  BrowserExtensionOpenDirResult
} from '../contracts/extensions'
import type { CustomerMessageCheck, CustomerMessageStatusList } from '../contracts/customer-service'
import type { ShopSessionStatusSummary } from '../contracts/shop-session'
import type { PlatformLoginResult } from '../contracts/platform-adapter'
import type { CacheClearResult, SoftwareDiagnosticsReport } from '../software-diagnostics'

/* eslint-disable @typescript-eslint/no-explicit-any -- 见文件头说明：IPC 信封默认泛型故意宽松 */
export interface IPCSuccess<T = any> {
  ok: true
  data: T
  requestId: string
}

export interface IPCError {
  ok: false
  error: {
    code: string
    message: string
    details?: unknown
  }
  requestId: string
}

export type IPCResult<T = any> = IPCSuccess<T> | IPCError

/**
 * IPC 频道名称 - §6
 */
export const IPC_CHANNELS = {
  // 店铺管理 - §6.1
  STORE_LIST: 'store:list',
  /** 导出店铺清单 CSV（只含元数据，不含会话/凭据） */
  STORE_EXPORT_CSV: 'store:exportCsv',
  /** 导入店铺清单：解析 CSV 并返回 new/duplicate/invalid 预览（不落库） */
  STORE_IMPORT_PREVIEW: 'store:importPreview',
  /** 导入店铺清单：把预览中选中的行真正创建为店铺 */
  STORE_IMPORT_APPLY: 'store:importApply',
  STORE_GET: 'store:get',
  STORE_CREATE: 'store:create',
  STORE_UPDATE: 'store:update',
  STORE_ARCHIVE: 'store:archive',
  STORE_RESTORE: 'store:restore',
  STORE_DELETE_PERMANENT: 'store:deletePermanent',
  STORE_REORDER: 'store:reorder',
  STORE_SET_GROUP: 'store:setGroup',
  STORE_TRASH_LIST: 'store:trashList',
  STORE_PURGE: 'store:purge',

  // 浏览器和标签页 - §6.2
  BROWSER_OPEN: 'browser:open',
  BROWSER_CLOSE: 'browser:close',
  BROWSER_DISPLAY: 'browser:display',
  BROWSER_REGISTER_WEBVIEW: 'browser:registerWebview',
  /** 渲染层上报浏览器内容区域边界，供已注册 webview 同步布局 */
  BROWSER_SET_VIEWPORT: 'browser:setViewport',
  BROWSER_PARTITION_USAGE: 'browser:partitionUsage',
  BROWSER_PARTITION_CLEAN: 'browser:partitionClean',
  BROWSER_TAB_CREATE: 'browser:tab:create',
  BROWSER_TAB_ACTIVATE: 'browser:tab:activate',
  BROWSER_TAB_CLOSE: 'browser:tab:close',
  /** 批量关闭（多选 / 关闭其他 / 关闭全部）：在 Main 侧按真实标签状态计算，避免渲染层列表过期 */
  BROWSER_TAB_CLOSE_MANY: 'browser:tab:closeMany',
  /** 恢复最近关闭的标签页（Ctrl+Shift+T / 标签右键菜单） */
  BROWSER_TAB_REOPEN: 'browser:tab:reopen',
  BROWSER_TAB_REORDER: 'browser:tab:reorder',
  BROWSER_TAB_SET_PINNED: 'browser:tab:setPinned',
  /** 标签页静音（Chrome 的标签音频静音）：只作用于该 guest */
  BROWSER_TAB_SET_MUTED: 'browser:tab:setMuted',
  /** 渲染层答复站点权限询问（允许/阻止 + 是否记住） */
  PERMISSION_RESPOND: 'permission:respond',
  /** 站点安全面板：列出本店铺已记住的站点权限（只读） */
  PERMISSION_LIST: 'permission:list',
  /** 站点安全面板：移除已记住的站点权限（按 origin / 单条） */
  PERMISSION_FORGET: 'permission:forget',
  BROWSER_TAB_LIST: 'browser:tab:list',
  BROWSER_NAVIGATE: 'browser:navigate',
  BROWSER_TAB_CONTROL: 'browser:tab:control',   // 前进/后退/重载（地址栏）
  BROWSER_CLEAR_DATA: 'browser:clearData',
  /** 本地 PDF 预览（应用自己下载/导出的 PDF 在标签页里用内置查看器打开） */
  BROWSER_PREVIEW_PDF: 'browser:previewPdf',
  BROWSER_CAPTURE: 'browser:capture',
  /** 打印当前标签页（系统打印对话框） */
  BROWSER_PRINT: 'browser:print',
  /** 把当前标签页另存为 PDF（保存对话框 + printToPDF） */
  BROWSER_SAVE_PDF: 'browser:savePdf',
  BROWSER_OPEN_WINDOW: 'browser:openWindow',
  /** 编排器「拾取元素」：在店铺页面上点一下取锚点（自定义任务用） */
  BROWSER_PICK_ELEMENT: 'browser:pickElement',
  /** 渲染层弹层遮挡时暂时隐藏已注册 webview，恢复后重新显示 */
  BROWSER_SET_VIEWS_OBSCURED: 'browser:setViewsObscured',
  /** 只读浏览器状态：当前显示的店铺 + 各已打开店铺的标签页（渲染层重载后按它补齐，不靠猜） */
  BROWSER_STATE: 'browser:state',
  /** 只读内存/WebContents诊断，供性能采样使用，不改变页面行为 */
  BROWSER_MEMORY_DIAGNOSTICS: 'browser:memoryDiagnostics',
  /** 浏览历史（按店铺隔离，同一 URL 合并） */
  HISTORY_LIST: 'history:list',
  HISTORY_DELETE: 'history:delete',
  HISTORY_CLEAR: 'history:clear',
  /** 从店铺页面读出真实店铺名（只读页面；返回的是**建议值**，改名仍走 store:update 由人确认） */
  BROWSER_READ_STORE_NAME: 'browser:readStoreName',

  // 书签 - §6.2
  BOOKMARK_LIST: 'bookmark:list',
  BOOKMARK_CREATE: 'bookmark:create',
  BOOKMARK_DELETE: 'bookmark:delete',
  /** 编辑书签（标题 / 网址 / 所属文件夹） */
  BOOKMARK_UPDATE: 'bookmark:update',
  /** 单层文件夹：列表 / 新建 / 重命名 / 删除（删除时书签回到根级） */
  BOOKMARK_FOLDER_LIST: 'bookmark:folder:list',
  BOOKMARK_FOLDER_CREATE: 'bookmark:folder:create',
  BOOKMARK_FOLDER_RENAME: 'bookmark:folder:rename',
  BOOKMARK_FOLDER_DELETE: 'bookmark:folder:delete',
  /** 书签全局视图：跨店铺取全部书签 + 全部文件夹（带店铺名） */
  BOOKMARK_LIST_ALL: 'bookmark:listAll',
  BOOKMARK_ENTRY_ROUTES: 'bookmark:entryRoutes',

  // 下载 - §6.2
  DOWNLOAD_LIST: 'download:list',
  DOWNLOAD_SHOW_IN_FOLDER: 'download:showInFolder',
  DOWNLOAD_OPEN: 'download:open',
  // 进行中下载的暂停/继续/取消（2026-11-08）：大文件与视频下到一半失败只能整份重来，
  // 三条通道接的是 Electron DownloadItem 的 pause/resume/cancel，不重新发请求。
  DOWNLOAD_PAUSE: 'download:pause',
  DOWNLOAD_RESUME: 'download:resume',
  DOWNLOAD_CANCEL: 'download:cancel',
  /** 下载全局视图：跨店铺、按状态/关键词筛选（右侧栏「下载」页签） */
  DOWNLOAD_LIST_ALL: 'download:listAll',
  /** 从列表里移除一条下载记录（不删文件，Chrome 的「从列表中移除」同义） */
  DOWNLOAD_DELETE: 'download:delete',
  /** 清空已结束的下载记录（进行中的绝不清，否则用户再也停不掉它） */
  DOWNLOAD_CLEAR: 'download:clear',

  // 代理和网络 - §6.3
  PROXY_TEST: 'proxy:test',
  PROXY_LIST: 'proxy:list',
  PROXY_CREATE: 'proxy:create',
  PROXY_UPDATE: 'proxy:update',
  PROXY_DELETE: 'proxy:delete',
  PROXY_IMPORT_BATCH: 'proxy:importBatch',
  PROXY_BIND: 'proxy:bind',
  PROXY_HISTORY: 'proxy:history',

  // 会话 - §6.3（cookies/deleteCookie/clearCookies 为 Cookie 查看器扩展，向后兼容新增）
  SESSION_STATUS: 'session:status',
  /** 主进程按当前店铺页面执行一次受限平台登录检测；只返回安全摘要。 */
  SESSION_CHECK_LOGIN_STATUS: 'session:checkLoginStatus',
  /** 批量登录检测（2026-11-08）：逐店后台拉起 → 检测 → 关掉自己开的；串行，最多 20 家 */
  SESSION_BATCH_LOGIN: 'session:batchCheckLogin',
  SESSION_EXPORT: 'session:export',
  SESSION_IMPORT: 'session:import',
  SESSION_COOKIES: 'session:cookies',
  SESSION_DELETE_COOKIE: 'session:deleteCookie',
  SESSION_CLEAR_COOKIES: 'session:clearCookies',



  // 电商客服消息监控：只返回安全摘要；工作区独立，店铺登录 Session 共享。
  CUSTOMER_SERVICE_PREPARE: 'customerService:prepare',
  CUSTOMER_SERVICE_STATUS_LIST: 'customerService:status:list',
  CUSTOMER_SERVICE_CHECK_NOW: 'customerService:checkNow',
  CUSTOMER_SERVICE_MONITOR_ACTIVE: 'customerService:monitorActive',
  /** 读取当前后台监控是否在跑（渲染层启动时对齐红点，事件不会补发） */
  CUSTOMER_SERVICE_MONITOR_STATE: 'customerService:monitorState:get',

  // 环境配置 - §6.6
  PROFILE_GET: 'profile:get',
  PROFILE_UPDATE: 'profile:update',
  PROFILE_VERIFY: 'profile:verify',
  PROFILE_LOCK: 'profile:lock',
  PROFILE_COPY_CONFIG: 'profile:copyConfig',

  // 任务 - §6.4, §6.6
  TASK_CREATE: 'task:create',
  /** 测试/诊断用：立即触发某任务（与调度器到点触发同一路径） */
  TASK_CREATE_FIRE: 'task:create:fire',
  TASK_LIST: 'task:list',
  TASK_RUN: 'task:run',
  TASK_PAUSE: 'task:pause',
  TASK_RESUME: 'task:resume',
  TASK_CANCEL: 'task:cancel',
  TASK_CONFIRM: 'task:confirm',
  TASK_RESULTS: 'task:results',
  TASK_DELETE: 'task:delete',
  /** 修改任务定义（名称/店铺范围/步骤/计划）。没有运行中记录时才允许改步骤。 */
  TASK_UPDATE: 'task:update',
  SNAPSHOT_LIST: 'snapshot:list',

  // 内置 Agent：普通文本对话与抽屉 UI 状态；不提供页面/软件操作能力。
  AGENT_UI_GET: 'agent:ui:get',
  AGENT_UI_SET: 'agent:ui:set',
  AGENT_CHAT: 'agent:chat',
  /** 只读全店体检：读本机数据库生成报告并留档，不打开页面、不写平台数据 */
  AGENT_HEALTH_RUN: 'agent:health:run',
  AGENT_HEALTH_LATEST: 'agent:health:latest',
  /** 把报告摘要交给已配置模型做解读（仅用户点击时调用，不含页面/凭据） */
  AGENT_HEALTH_INTERPRET: 'agent:health:interpret',
  /** 纯本地把报告转成 Markdown（供复制，不写文件） */
  AGENT_HEALTH_MARKDOWN: 'agent:health:markdown',
  /** 快手小店只读经营数据采集（P2.2：读页面 → 写本机快照 + 元数据 + 审计；不写平台） */
  COLLECTOR_KUAISHOU_COLLECT: 'collector:kuaishou:collect',
  /** 旧版 Agent 操作通道保留用于返回明确的禁用错误，不再执行任何操作。 */
  AGENT_PAGE_OBSERVE: 'agent:page:observe',
  AGENT_PLAN_GENERATE: 'agent:plan:generate',
  AGENT_PLAN_VALIDATE: 'agent:plan:validate',
  /** 软件级 Agent：只访问本应用已有的店铺、标签页和任务摘要/操作。 */
  AGENT_SOFTWARE_CONTEXT: 'agent:software:context',
  AGENT_SOFTWARE_VALIDATE: 'agent:software:validate',
  AGENT_SOFTWARE_EXECUTE: 'agent:software:execute',
  /** 技能/插件库与 JSON 分享包（导入导出只含声明式定义）。 */
  AGENT_SKILL_LIST: 'agent:skill:list',
  AGENT_SKILL_DELETE: 'agent:skill:delete',
  AGENT_SKILL_UPDATE: 'agent:skill:update',
  /** 用户在面板里直接创建技能（与模型 createSkill 同一套校验），以及表单可选的工具目录。 */
  AGENT_SKILL_CREATE: 'agent:skill:create',
  AGENT_SKILL_TOOLS: 'agent:skill:tools',
  /** 面板改/删插件（插件是技能分组，改成员技能名即改分组）。 */
  AGENT_PLUGIN_UPDATE: 'agent:plugin:update',
  AGENT_PLUGIN_DELETE: 'agent:plugin:delete',
  AGENT_PACK_EXPORT: 'agent:pack:export',
  AGENT_PACK_IMPORT: 'agent:pack:import',
  /** Job 结束后自动续办（把结果交给智能体回合判断下一步）。 */
  AGENT_JOB_FOLLOW_UP: 'agent:job:followUp',

  // Agent 域（当前运行时仅 root-ceo；旧组织/HR 通道保留兼容）
  AGENT_ORG_LIST: 'agent:org:list',
  AGENT_ORG_GET: 'agent:org:get',
  AGENT_ORG_CREATE: 'agent:org:create',
  AGENT_ORG_UPDATE: 'agent:org:update',
  AGENT_ORG_ACTIVATE: 'agent:org:activate',
  AGENT_ORG_PAUSE: 'agent:org:pause',
  AGENT_ORG_RESUME: 'agent:org:resume',
  AGENT_ORG_RETIRE: 'agent:org:retire',
  AGENT_HR_PREVIEW: 'agent:hr:preview',
  AGENT_MODEL_LIST: 'agent:model:list',
  AGENT_MODEL_SET: 'agent:model:set',
  AGENT_MODEL_DELETE: 'agent:model:delete',
  AGENT_MODEL_TEST: 'agent:model:test',
  AGENT_MODEL_BIND: 'agent:model:bind',
  AGENT_JOB_CREATE: 'agent:job:create',
  AGENT_JOB_DELEGATE: 'agent:job:delegate',
  AGENT_JOB_LIST: 'agent:job:list',
  AGENT_JOB_GET: 'agent:job:get',
  AGENT_JOB_RUN: 'agent:job:run',
  AGENT_JOB_CANCEL: 'agent:job:cancel',
  AGENT_JOB_APPROVE: 'agent:job:approve',
  AGENT_JOB_RESULT_REVIEW: 'agent:job:result:review',
  AGENT_JOB_FEEDBACK: 'agent:job:feedback',
  AGENT_JOB_RESUME: 'agent:job:resume',
  AGENT_MEMORY_LIST: 'agent:memory:list',
  AGENT_MEMORY_SEARCH: 'agent:memory:search',
  AGENT_MEMORY_WRITE: 'agent:memory:write',
  AGENT_MEMORY_REVIEW: 'agent:memory:review',
  AGENT_MEMORY_REBUILD: 'agent:memory:rebuild',
  AGENT_MEMORY_SNAPSHOT: 'agent:memory:snapshot',
  AGENT_MEMORY_SNAPSHOT_INSPECT: 'agent:memory:snapshot:inspect',
  AGENT_MEMORY_SNAPSHOT_RESTORE: 'agent:memory:snapshot:restore',
  AGENT_MEMORY_LEARNING_SETTINGS: 'agent:memory:learning-settings',
  AGENT_MEMORY_MAINTENANCE: 'agent:memory:maintenance',
  AGENT_QUALITY_METRICS: 'agent:quality:metrics',
  AGENT_QUALITY_REVIEW: 'agent:quality:review',
  AGENT_COMMERCE_LEDGER_LIST: 'agent:commerce:ledger:list',

  // 备份和锁定 - §6.5（setPassword/removePassword/status 为应用锁扩展）
  BACKUP_CREATE: 'backup:create',
  BACKUP_LIST: 'backup:list',
  BACKUP_RESTORE: 'backup:restore',
  /** 按当前保留份数立即清理旧备份（返回清理条数） */
  BACKUP_PRUNE: 'backup:prune',
  SECURITY_LOCK: 'security:lock',
  SECURITY_UNLOCK: 'security:unlock',
  SECURITY_SET_PASSWORD: 'security:setPassword',
  SECURITY_REMOVE_PASSWORD: 'security:removePassword',
  SECURITY_STATUS: 'security:status',

  // 设置、审计与诊断 - §6.7
  SETTINGS_GET: 'settings:get',
  SETTINGS_SET: 'settings:set',
  AUDIT_QUERY: 'audit:query',
  AUDIT_EXPORT: 'audit:export',
  DIAGNOSTICS_EXPORT: 'diagnostics:export',

  // 缓存清理与软件自检（设置中心「数据与维护」）——2026-10-16 新增
  MAINTENANCE_CLEAR_APP_CACHE: 'maintenance:clearAppCache',
  MAINTENANCE_CLEAR_BROWSER_CACHE: 'maintenance:clearBrowserCache',
  MAINTENANCE_SOFTWARE_DIAGNOSTICS: 'maintenance:softwareDiagnostics',
  /** 本机存储路径（数据/数据库/日志/备份），只读，不返回文件内容 */
  MAINTENANCE_PATHS: 'maintenance:paths',
  /** 在系统文件管理器中打开数据/日志/备份目录 */
  MAINTENANCE_OPEN_DIR: 'maintenance:openDir',

  // 浏览器扩展（本地解包，实验性；2026-10-17）
  EXTENSION_LIST: 'extensions:list',
  EXTENSION_IMPORT: 'extensions:import',
  EXTENSION_SET_ENABLED: 'extensions:setEnabled',
  EXTENSION_SET_MASTER: 'extensions:setMaster',
  EXTENSION_REMOVE: 'extensions:remove',
  EXTENSION_RELOAD: 'extensions:reload',
  EXTENSION_OPEN_DIR: 'extensions:openDir',
  // 插件中心（随包发的中介目录，2026-11-08）：列出可选插件、按条目安装
  EXTENSION_CATALOG_LIST: 'extensions:catalog:list',
  EXTENSION_CATALOG_INSTALL: 'extensions:catalog:install',

  // 窗口装饰 - §17（titleBarStyle:'hidden' 融合顶栏：右上角原生窗口按钮
  // overlay 颜色需随 UI 状态切换 —— 欢迎页/工作台/应用锁三种底色）
  WINDOW_SET_TITLEBAR_OVERLAY: 'window:setTitlebarOverlay',
  /** 窗口全屏切换（F11）：焦点在应用界面时由渲染层发起，与页面内 F11 同一能力 */
  WINDOW_TOGGLE_FULLSCREEN: 'window:toggleFullScreen',
  // 软件更新
  UPDATE_STATUS: 'update:status',
  UPDATE_CHECK: 'update:check',
  UPDATE_DOWNLOAD: 'update:download',
  UPDATE_INSTALL: 'update:install',

  // 大模型（AI）配置 - §4.4
  // Key 经 safeStorage 加密只存主进程，IPC 一律只回"是否已配置"，绝不回传 Key 本身
  AI_CONFIG_GET: 'ai:config:get',
  AI_CONFIG_SET: 'ai:config:set',
  AI_KEY_SET: 'ai:key:set',
  AI_KEY_CLEAR: 'ai:key:clear',
  AI_TEST: 'ai:test',
  // 拉取可用模型（只读 GET /models，地址由 /chat/completions 推导）
  AI_MODELS_LIST: 'ai:models:list',
} as const

/**
 * 事件频道名称 - §7
 */
export const EVENT_CHANNELS = {
  STORE_STATUS_CHANGED: 'store:statusChanged',
  BROWSER_TAB_UPDATED: 'browser:tabUpdated',
  /**
   * 当前显示的是哪家店（或 null = 收起）。
   *
   * 为什么必须有：主进程会**单方面**显示店铺——`openStoreBrowser` 内部就 displayStore，
   * 而采集任务（批量开店铺）与 Agent（逐店动作）都会走它。此前没有任何
   * 事件把"现在显示的是谁"告诉渲染层，于是原生店铺视图会盖在当前 UI（店铺管理/设置…）之上，
   * 而左栏高亮、标签栏、地址栏都还停在旧状态，用户无法用界面纠正（2026-09-28 审查确认）。
   */
  BROWSER_DISPLAY_CHANGED: 'browser:displayChanged',
  BROWSER_LOADING_CHANGED: 'browser:loadingChanged',
  BROWSER_DOWNLOAD_CREATED: 'browser:downloadCreated',
  BROWSER_DOWNLOAD_PROGRESS: 'browser:downloadProgress',
  /** 焦点进入店铺页面：渲染层据此关闭地址栏/扩展等浮层（webview 内事件不冒泡到宿主）。 */
  BROWSER_GUEST_FOCUSED: 'browser:guestFocused',
  /** 店铺页面内按 Esc：只通知渲染层收起浮层，不 preventDefault，页面自己的 Esc 逻辑保持可用。 */
  BROWSER_DISMISS_OVERLAYS: 'browser:dismissOverlays',
  /**
   * 页面内工具快捷键（2026-11-08）：焦点在店铺页面里时，keydown 会被页面脚本吞掉，
   * 只有 `before-input-event` 能拦到。主进程不自己开查找条——那是渲染层的事，
   * 这里只把「用户按了什么」如实转发过去（同 BROWSER_TAB_CLOSE_REQUESTED 的思路）。
   */
  BROWSER_FIND_REQUESTED: 'browser:findRequested',
  /**
   * 页面内浏览器级快捷键（2026-11-14）：Ctrl+T / Ctrl+L / Ctrl+D / Ctrl+Tab / Ctrl+1..9、
   * Alt+←/→、F5。焦点在 guest 页面里时只有 before-input-event 能拦到；主进程只转发动作，
   * 新建标签、聚焦地址栏、收藏等状态都在渲染层。
   */
  BROWSER_SHORTCUT: 'browser:shortcut',
  BROWSER_CRASHED: 'browser:crashed',
  /** 站点权限询问（摄像头/麦克风、通知）：渲染层弹确认后经 permission:respond 答复 */
  PERMISSION_REQUEST: 'permission:request',
  /** 询问已关闭（超时/发送失败/退出）：渲染层据此移除卡片，避免用户点一个已经不存在的请求 */
  PERMISSION_REQUEST_CLOSED: 'permission:requestClosed',
  /**
   * 店铺页面内的批量关闭快捷键（Ctrl+Shift+W 全部 / Ctrl+Alt+W 其他）。
   *
   * 为什么走事件而不是主进程直接关：批量关闭必须先弹二次确认，确认 UI 在渲染层；
   * 而 `before-input-event` 是主进程在页面拿到按键之前唯一可靠的拦截点
   *（页面脚本可以吞掉 keydown，但吞不掉它）。
   */
  BROWSER_TAB_CLOSE_REQUESTED: 'browser:tab:closeRequested',
  PROXY_HEALTH_CHANGED: 'proxy:healthChanged',
  SESSION_EXPIRED: 'session:expired',
  TASK_PROGRESS: 'task:progress',
  TASK_SCHEDULED_FIRED: 'task:scheduledFired',
  TASK_CONFIRMATION_REQUIRED: 'task:confirmationRequired',
  CUSTOMER_SERVICE_STATUS_CHANGED: 'customerService:statusChanged',
  /** 客服有新消息（未读从少变多）：界面据此挂红点并响提示音；桌面通知由主进程直接弹 */
  CUSTOMER_SERVICE_NEW_MESSAGE: 'customerService:newMessage',
  /** 客服监控启停：界面据此把未读红点标成"暂停/最后读数"，而不是把读数清零 */
  CUSTOMER_SERVICE_MONITOR_STATE_CHANGED: 'customerService:monitorState',
  AGENT_STATUS_CHANGED: 'agent:statusChanged',
  AGENT_PANEL_OPEN: 'agent:panelOpen',
  AGENT_JOB_PROGRESS: 'agent:jobProgress',
  AGENT_JOB_CONFIRMATION_REQUIRED: 'agent:jobConfirmationRequired',
  AGENT_MEMORY_REVIEW_REQUIRED: 'agent:memoryReviewRequired',
  AGENT_USAGE_UPDATED: 'agent:usageUpdated',
  SECURITY_LOCKED: 'security:locked',
  BACKUP_COMPLETED: 'backup:completed',
  UPDATE_STATUS_CHANGED: 'update:statusChanged',
  UPDATE_PROGRESS: 'update:progress'
} as const

/* ==========================================================================================
 * 通道级 IPC 契约（IpcContract）—— 2026-10-19
 *
 * 为什么要有这一层：信封 `IPCResult` 只表达「成功/失败」，成功体的形状此前只能由每个调用点
 * 手写泛型（`IPCResult<Store[]>`）——写错了没有任何东西会拦。这里把「通道 → { req, res }」
 * 收敛成**一处声明**，preload 的类型化 invoke 直接由它推导，主进程/渲染层也能各自引用。
 *
 * 收录规则（刻意只覆盖核心域，不做 280+ 通道的一次性硬编码，其余留扩展位）：
 *   · req —— 优先取**主进程真正用于校验的 shared Zod schema**：`z.input<typeof …>` 是
 *             「渲染层实际传过来的那一侧」，带 `.default()` 的字段因此是可选的；
 *             没有 schema 的通道按 handler 声明的入参形状写，handler 里可省的字段这里也可省。
 *   · res —— 只在能确证时写：handler 返回的字面量、shared 里已有的契约接口，或主进程里
 *             强类型函数的返回类型。**确证不了的一律写 `IpcUnresolved`（unknown）**，
 *             不许编造；调用点必须自己收窄。
 *   · 本层不 import electron（shared 是主/渲共用纯规则层）：`createIpcInvoker` 只做类型收窄，
 *     真正的 `ipcRenderer.invoke` 由 preload 注入。
 *
 * 已覆盖 11 个域：store · browser(+tab) · task · snapshot · security ·
 * session · settings · customerService · extensions · maintenance。
 * 仍是扩展位（preload 继续走原来的 `ipcRenderer.invoke(...)`，行为不变，可按同一规则逐域接入）：
 * ai / proxy / bookmark / download / profile / overview / audit / diagnostics /
 * backup / windowChrome / update / agent，以及 IPC_CHANNELS 里本就没有 preload 方法的通道。
 * ========================================================================================== */

/**
 * 「扩展位」标记：主进程 handler 侧没有强类型（返回 `IPCResult` 默认 any），
 * 响应形状尚未收敛 —— 如实标注为 unknown，而不是编一个看起来很像的形状。
 */
export type IpcUnresolved = unknown

/** `browser:tab:list` 的标签摘要（形状与 window-manager.getStoreTabs 的映射一致）。 */
export interface IpcBrowserTabSummary {
  id: string
  url: string
  title: string
  isPinned: boolean
  orderIndex: number
  guestAttached: boolean
  /** 前进/后退按钮可用性（渲染层据此置灰；缺省按不可用处理） */
  canGoBack?: boolean
  canGoForward?: boolean
  loading?: boolean
}

/** `browser:state` 的标签摘要：比 tab:list 多一个「采集专用页」标记（不进标签栏）。 */
export interface IpcBrowserTabState extends IpcBrowserTabSummary {
  internal: boolean
}

/** `browser:state` 里每家已打开店铺的摘要。 */
export interface IpcBrowserStoreState {
  storeId: string
  activeTabId: string | null
  tabs: IpcBrowserTabState[]
}

/** 应用锁状态：与 main/services/security-manager.ts 的 `LockStatus` 同形（该类型不在 shared）。 */
export interface IpcLockStatus {
  /** 是否设置了主密码 */
  enabled: boolean
  locked: boolean
  idleMinutes: number
}

/** Cookie 查看器的一行：只回「存在性掩码」，不回 Cookie 原文。 */
export interface IpcCookieSummary {
  name: string
  domain: string
  path: string
  /** 有值即 `••••••`，没有值就是空串；不携带前缀或长度信息 */
  valuePreview: string
  secure: boolean
  httpOnly: boolean
  session: boolean
  /** 已是本地化文案（`会话结束` 或 zh-CN 时间串） */
  expires: string
}

/** `snapshot:list` 的巡检快照行（task-store.listSnapshots 的返回形状）。 */
export interface IpcSnapshotRow {
  id: string
  metric: string
  value: unknown
  sourceRunId: string | null
  capturedAt: number
}

/**
 * 通道 → { req, res } 映射。
 *
 * 约束：键必须是 `IPC_CHANNELS` 里真实存在的通道取值（见文件末尾的编译期守卫），
 * 但**不要求**覆盖全部通道 —— 没列出的通道继续走旧的 `IPCResult<any>` 宽松路径。
 */
export interface IpcContract {
  // ------------------------------ 店铺管理 §6.1 ------------------------------
  'store:list': { req: void; res: Store[] }
  'store:exportCsv': { req: void; res: { canceled?: boolean; path?: string; rows?: number } }
  'store:importPreview': { req: void; res: { canceled?: boolean; rows?: Array<Record<string, unknown>>; counts?: { new: number; duplicate: number; invalid: number } } }
  'store:importApply': { req: { rows: Array<Record<string, unknown>> }; res: { created: number; failed: Array<{ line: number; name: string; message: string }> } }
  'store:get': { req: z.input<typeof storeIdInputSchema>; res: Store }
  'store:create': { req: z.input<typeof storeCreateSchema>; res: Store }
  'store:update': { req: z.input<typeof storeUpdateSchema>; res: Store }
  'store:archive': { req: z.input<typeof storeIdInputSchema>; res: { success: true } }
  'store:restore': { req: z.input<typeof storeIdInputSchema>; res: { success: true } }
  'store:deletePermanent': { req: z.input<typeof storeIdInputSchema>; res: { success: true } }
  'store:reorder': { req: z.input<typeof storeReorderSchema>; res: { success: true } }
  'store:setGroup': { req: z.input<typeof storeGroupSchema>; res: { success: true } }
  'store:trashList': { req: void; res: Store[] }
  'store:purge': { req: z.input<typeof storeIdInputSchema>; res: { success: true } }

  // ------------------------------ 浏览器与标签页 §6.2 ------------------------------
  'browser:open': { req: z.input<typeof browserOpenSchema>; res: { success: true } }
  'browser:close': { req: z.input<typeof browserStoreIdSchema>; res: { success: true } }
  'browser:display': {
    req: z.input<typeof browserDisplaySchema>
    res: { success: true; displayedStoreId: string | null }
  }
  'browser:registerWebview': { req: z.input<typeof browserRegisterWebviewSchema>; res: IpcUnresolved }
  'browser:setViewport': { req: z.input<typeof browserViewportSchema>; res: { success: true } }
  'browser:partitionUsage': { req: void; res: IpcUnresolved }
  /** 只清该店铺分区：返回被清掉的目录名清单 */
  'browser:partitionClean': { req: { storeId: string }; res: { cleared: string[] } }
  'browser:setViewsObscured': {
    req: z.input<typeof browserViewsObscuredSchema>
    /** reason 已被主进程归一化：不传即 'modal' */
    res: { obscured: boolean; reason: 'modal' | 'agent' }
  }
  'browser:tab:create': { req: z.input<typeof browserTabCreateSchema>; res: { tabId: string } }
  'browser:tab:activate': { req: z.input<typeof browserTabInputSchema>; res: { success: true } }
  'browser:tab:close': { req: z.input<typeof browserTabInputSchema>; res: { success: true } }
  'browser:tab:closeMany': { req: z.input<typeof browserTabsCloseManySchema>; res: IpcUnresolved }
  'browser:tab:reopen': { req: z.input<typeof browserStoreIdSchema>; res: { reopened: boolean; tabId?: string; url?: string; reason?: 'none' | 'store_closed' } }
  'browser:tab:reorder': { req: z.input<typeof browserTabReorderSchema>; res: { success: true } }
  'browser:tab:setPinned': { req: z.input<typeof browserTabPinnedSchema>; res: { success: true } }
  'browser:tab:setMuted': { req: z.input<typeof browserTabMutedSchema>; res: { storeId: string; tabId: string; muted: boolean } }
  'browser:tab:list': { req: z.input<typeof browserStoreIdSchema>; res: { tabs: IpcBrowserTabSummary[] } }
  'browser:tab:control': { req: z.input<typeof browserTabControlSchema>; res: { success: true } }
  'browser:navigate': { req: z.input<typeof browserNavigateSchema>; res: { success: true } }
  'browser:clearData': { req: z.input<typeof browserClearDataSchema>; res: { success: true } }
  'browser:previewPdf': { req: z.input<typeof browserPreviewPdfSchema>; res: { fileName: string; filePath: string; size: number; data: string } }
  'browser:capture': {
    req: z.input<typeof browserCaptureSchema>
    /** data 是 dataURL；savedPath 是「已保存」的唯一凭据 */
    res: { format: 'png' | 'jpeg'; data: string; savedPath: string; bytes: number }
  }
  'browser:print': { req: z.input<typeof browserPrintSchema>; res: { requested: boolean; reason: string | null } }
  'permission:respond': { req: z.input<typeof permissionRespondSchema>; res: { accepted: boolean } }
  'permission:list': {
    req: z.input<typeof sitePermissionListSchema>
    res: { items: Array<{ origin: string; permission: string; decision: 'allow' | 'block'; updatedAt: number }> }
  }
  'permission:forget': { req: z.input<typeof sitePermissionForgetSchema>; res: { removed: number } }
  'history:list': {
    req: z.input<typeof historyListSchema>
    res: { items: Array<{ id: string; storeId: string; url: string; title: string; visitedAt: number; visitCount: number }> }
  }
  'history:delete': { req: z.input<typeof historyDeleteSchema>; res: { deleted: boolean } }
  'history:clear': { req: z.input<typeof historyClearSchema>; res: { cleared: number } }
  'browser:savePdf': {
    req: z.input<typeof browserSavePdfSchema>
    /** canceled=true 时没有 path/bytes（用户取消保存框） */
    res: { canceled: boolean; path?: string; bytes?: number }
  }
  'browser:pickElement': { req: z.input<typeof browserPickElementSchema>; res: IpcUnresolved }
  'browser:openWindow': { req: z.input<typeof browserOpenWindowSchema>; res: { success: true } }
  'browser:state': {
    req: void
    res: { displayedStoreId: string | null; stores: IpcBrowserStoreState[] }
  }
  'browser:memoryDiagnostics': { req: void; res: IpcUnresolved }
  'browser:readStoreName': { req: z.input<typeof browserReadStoreNameSchema>; res: IpcUnresolved }

  // ------------------------------ 任务引擎 §6.4 §6.6 ------------------------------
  'task:create': { req: TaskCreateInput; res: TaskView }
  'task:list': { req: void; res: TaskView[] }
  /** 手动触发：返回入队结果 + 「店铺浏览器没开，先等店铺」提示位 */
  'task:run': {
    req: { taskId: string; storeId?: string }
    res: { runId: string; storeId: string; waitingForStore: boolean }
  }
  'task:pause': { req: { runId: string }; res: { success: true } }
  'task:resume': { req: { runId: string; mode?: 'continue' | 'retry' }; res: { success: true } }
  'task:cancel': { req: { runId: string }; res: { success: true } }
  'task:confirm': { req: { runId: string; approved: boolean }; res: { success: true } }
  'task:results': { req: { runId: string }; res: TaskResults }
  'task:delete': { req: { taskId: string }; res: { success: true } }
  /** 与 task-store.TaskUpdateInput 同形：未传的字段保留原值 */
  'task:update': {
    req: { taskId: string; name?: string; storeScope?: string | null; steps?: TaskCreateInput['steps']; schedule?: unknown }
    res: TaskView
  }
  /** 诊断/验收用：立即触发定时任务，返回与到点触发同一个事件体 */
  'task:create:fire': { req: { taskId: string }; res: TaskScheduledFiredEvent }
  'snapshot:list': { req: { storeId: string; limit?: number }; res: IpcSnapshotRow[] }

  // ------------------------------ 会话 §6.3 ------------------------------
  /** 只回 Session 安全摘要 + 代理绑定摘要（proxyId/mode），不回 partition/Cookie/凭据 */
  'session:status': {
    req: { storeId: string }
    res: ShopSessionStatusSummary & { binding: { mode: string; proxyId: string | null } | null }
  }
  /** 主动检测平台登录态：安全摘要 + platformLogin（第一阶段只含安全结果字段） */
  'session:checkLoginStatus': {
    req: { storeId: string }
    res: ShopSessionStatusSummary & { platformLogin: PlatformLoginResult }
  }
  /** 批量登录检测：串行最多 20 家；SKIPPED/UNKNOWN 与"未登录"分开返回 */
  'session:batchCheckLogin': {
    req: { storeIds: string[] }
    res: {
      items: Array<{
        storeId: string
        storeName: string
        platform: string
        status: string
        reasonCode: string | null
        safeMessage: string | null
        skippedReason: string | null
      }>
    }
  }
  'session:export': {
    req: { storeId: string; outputPath?: string; validDays?: number }
    res: IpcUnresolved
  }
  'session:import': {
    req: { storeId: string; filePath?: string; pickFile?: boolean }
    res: IpcUnresolved
  }
  'session:cookies': {
    req: { storeId: string; search?: string }
    /** total 是过滤前的总数，items 最多 300 条（界面据此提示"只显示前 300 条"） */
    res: { total: number; items: IpcCookieSummary[] }
  }
  'session:deleteCookie': {
    req: { storeId: string; name: string; domain: string; path: string; secure?: boolean }
    res: { removed: true }
  }
  'session:clearCookies': { req: { storeId: string }; res: { cleared: true } }

  // ------------------------------ 设置 / 审计 §6.7 ------------------------------
  'settings:get': { req: { key: string }; res: { key: string; value: unknown } }
  'settings:set': { req: { key: string; value: unknown }; res: { success: true } }

  // ------------------------------ 电商客服 ------------------------------
  'customerService:prepare': {
    req: { storeId: string }
    res: { storeId: string; platform: string; url: string }
  }
  'customerService:status:list': {
    req: { storeId?: string; limit?: number }
    res: CustomerMessageStatusList
  }
  'customerService:checkNow': { req: { storeId: string }; res: CustomerMessageCheck }
  'customerService:monitorActive': { req: { active: boolean }; res: { active: boolean } }
  'customerService:monitorState:get': { req: void; res: { active: boolean } }

  // ------------------------------ 浏览器扩展（本地解包，实验性） ------------------------------
  'extensions:list': { req: void; res: BrowserExtensionListResult }
  'extensions:import': { req: void; res: BrowserExtensionImportResult }
  'extensions:setEnabled': {
    req: z.input<typeof browserExtensionSetEnabledSchema>
    res: BrowserExtensionListResult
  }
  'extensions:setMaster': {
    req: z.input<typeof browserExtensionSetMasterSchema>
    res: BrowserExtensionListResult
  }
  'extensions:remove': {
    req: z.input<typeof browserExtensionIdInputSchema>
    res: BrowserExtensionListResult
  }
  'extensions:reload': {
    req: z.input<typeof browserExtensionIdInputSchema>
    res: BrowserExtensionListResult
  }
  'extensions:openDir': {
    req: z.input<typeof browserExtensionOpenDirSchema>
    res: BrowserExtensionOpenDirResult
  }
  // 插件中心（2026-11-08）：内置目录随包发，安装只传条目 key（不传路径）
  'extensions:catalog:list': { req: void; res: BrowserExtensionCatalogResult }
  'extensions:catalog:install': {
    req: z.input<typeof browserExtensionCatalogInstallSchema>
    res: BrowserExtensionCatalogInstallResult
  }

  // ------------------------------ 缓存清理与软件自检 ------------------------------
  'maintenance:clearAppCache': { req: void; res: CacheClearResult }
  'maintenance:clearBrowserCache': { req: void; res: CacheClearResult }
  'maintenance:softwareDiagnostics': { req: void; res: SoftwareDiagnosticsReport }
  'maintenance:paths': { req: void; res: { dataDir: string; databasePath: string; logsDir: string; backupsDir: string } }
  'maintenance:openDir': { req: { target: 'data' | 'logs' | 'backups' }; res: { path: string } }

  // ------------------------------ 应用锁 §6.5 ------------------------------
  'security:status': { req: void; res: IpcLockStatus }
  'security:setPassword': {
    req: { password?: string; oldPassword?: string }
    res: { ok: boolean }
  }
  'security:removePassword': { req: { credential?: string }; res: { ok: boolean } }
  'security:lock': { req: void; res: { locked: true } }
  'security:unlock': { req: { credential: string }; res: { locked: false } }
}

/** IPC_CHANNELS 里所有通道取值的联合（含尚未接入契约的扩展位）。 */
export type IpcChannelValue = (typeof IPC_CHANNELS)[keyof typeof IPC_CHANNELS]

/** 已接入契约的通道取值（可作 `IpcRequest` / `IpcResponse` 的类型参数）。 */
export type IpcChannel = keyof IpcContract

/** 某个通道的请求体类型（无请求体的通道是 `void`）。 */
export type IpcRequest<K extends IpcChannel> = IpcContract[K]['req']

/**
 * 某个通道的成功响应体类型（不含信封）。
 * 完整返回值是 `IPCResult<IpcResponse<K>>` —— 失败分支仍是统一的 `IPCError`。
 */
export type IpcResponse<K extends IpcChannel> = IpcContract[K]['res']

/** 类型化 invoke 的实参表：`req` 为 `void` 的通道允许（并要求）不传第二个参数。 */
export type IpcArgs<K extends IpcChannel> = [IpcRequest<K>] extends [void] ? [] : [req: IpcRequest<K>]

/**
 * 类型化 invoke 的签名。
 *
 * 与 `ipcRenderer.invoke` 的唯一区别是：通道必须是契约里的键，入参按通道校验，
 * 返回值自动带上 `IPCResult<IpcResponse<K>>` —— 调用点不用再手写泛型。
 */
export interface IpcInvoker {
  <K extends IpcChannel>(channel: K, ...args: IpcArgs<K>): Promise<IPCResult<IpcResponse<K>>>
}

/**
 * 把宿主提供的 invoke（preload 里就是 `ipcRenderer.invoke`）收窄成 `IpcInvoker`。
 *
 * 放在 shared 是因为它**不依赖 electron**：只是把裸函数转成带通道约束的同形函数，
 * 主进程侧的脚本/测试也能用同一份签名做假实现。
 */
export function createIpcInvoker(invoke: (channel: string, ...args: any[]) => Promise<any>): IpcInvoker {
  return ((channel: IpcChannel, ...args: unknown[]) => invoke(channel, ...args)) as IpcInvoker
}

/**
 * 编译期守卫：契约里的键必须都是 `IPC_CHANNELS` 里真实存在的通道取值
 * （键名写错 → 默认类型参数不满足约束 → tsc 报错；不参与运行时，也不会被调用）。
 */
export type IpcContractKeysAreRealChannels<T extends IpcChannelValue = IpcChannel> = T

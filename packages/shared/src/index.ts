/**
 * Shared package index
 * 统一导出所有共享类型和契约
 */

// Contracts
export * from './contracts/ipc'
export * from './contracts/platform-adapter'
export * from './contracts/shop-session'
export * from './contracts/agent-software'
export * from './contracts/customer-service'

// Enums
export * from './enums/store-status'

// Constants
export * from './constants/platforms'
export * from './constants/business'
export * from './constants/ai'

// Schemas
export * from './schemas/store'
export * from './schemas/task'
export * from './schemas/shop-session'
export * from './schemas/customer-service'
export * from './schemas/browser'

// Errors
export * from './errors/error-codes'

// 导航 URL 协议白名单（主渲共用，单测可直接锁定）
export * from './navigation'

// 地址栏搜索引擎目录（默认必应，可在设置里切换）
export * from './search-engines'

// 浏览器视图状态（诊断浮层与「视图体检」共用的口径 + did-fail-load / 地址展示判据）
export * from './view-state'

// 软件自检与缓存清理口径（设置中心「清除软件缓存 / 清除浏览器缓存 / 诊断软件」）
export * from './software-diagnostics'

// 店铺名读取判据（主进程读页面 → 界面预填重命名对话框；登录页/界面词不许当店名）
export * from './store-name'

// 店铺身份判据（名称 + 平台 + 后台地址）：建店查重与 CSV 导入判重共用
export * from './store-identity'

// 客服消息提醒判据（实时检测：未读从少变多才提醒、节流去重、前台/后台节奏）
export * from './customer-message-alert'

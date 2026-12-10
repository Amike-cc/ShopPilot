import { z } from 'zod'

const storeId = z.string().trim().min(1).max(128)
const tabId = z.string().trim().min(1).max(160)
const url = z.string().trim().min(1).max(4096)

export const browserOpenSchema = z.object({ storeId, display: z.boolean().optional() }).strict()
export const browserStoreIdSchema = z.object({ storeId }).strict()
export const browserRegisterWebviewSchema = z.object({
  storeId,
  tabId,
  webContentsId: z.number().int().positive()
}).strict()
export const browserTabCreateSchema = z.object({ storeId, url: url.optional(), activate: z.boolean().optional() }).strict()
export const browserTabInputSchema = z.object({ storeId, tabId }).strict()
export const browserTabPinnedSchema = z.object({ storeId, tabId, pinned: z.boolean() }).strict()
/** 标签页静音：只作用于该标签页的 guest，不影响同店其它标签 */
export const browserTabMutedSchema = z.object({ storeId, tabId, muted: z.boolean() }).strict()
/** 打印当前标签页（系统打印对话框） */
export const browserPrintSchema = z.object({ storeId, tabId }).strict()
/** 另存为 PDF；filePath 缺省时主进程弹保存框 */
export const browserSavePdfSchema = z.object({ storeId, tabId, filePath: z.string().trim().min(1).max(4096).optional() }).strict()
/** 站点权限答复：remember=true 时主进程按这次请求的 store+origin+permission 记住 */
/** 浏览历史：列表可按店铺/关键词过滤；删除单条；清空（按店铺或全部） */
export const historyListSchema = z.object({ storeId: z.string().trim().min(1).max(128).optional(), query: z.string().trim().max(200).optional(), limit: z.number().int().min(1).max(1000).optional() }).strict()
export const historyDeleteSchema = z.object({ id: z.string().trim().min(1).max(80) }).strict()
export const historyClearSchema = z.object({ storeId: z.string().trim().min(1).max(128).optional() }).strict()
export const permissionRespondSchema = z.object({ requestId: z.string().trim().min(1).max(64), allow: z.boolean(), remember: z.boolean().optional() }).strict()

/**
 * 批量关闭标签页。
 *
 * 三个模式都要在 **Main 侧按真实状态** 计算：
 *   ids    —— 只关显式选中的（多选），固定标签也关（用户是明确点选的）
 *   others —— 关掉除 keepTabId 之外的全部（默认保留固定标签）
 *   all    —— 关掉全部（默认保留固定标签，"关到 0 个"必须显式 includePinned）
 */
export const browserTabsCloseManySchema = z.object({
  storeId,
  mode: z.enum(['ids', 'others', 'all']),
  tabIds: z.array(tabId).min(1).max(200).optional(),
  keepTabId: tabId.optional(),
  /** 默认 false：一键操作跳过固定标签，避免把常驻页一起关掉 */
  includePinned: z.boolean().optional()
}).strict().superRefine((value, ctx) => {
  if (value.mode === 'ids' && !value.tabIds?.length) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: '关闭选中时必须提供 tabIds' })
  }
  if (value.mode === 'others' && !value.keepTabId) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: '关闭其他时必须提供保留的标签页' })
  }
  if (value.tabIds && new Set(value.tabIds).size !== value.tabIds.length) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: '标签页列表不能包含重复 ID' })
  }
})
export const browserTabReorderSchema = z.object({
  storeId,
  orderedTabIds: z.array(tabId).max(1000).superRefine((ids, ctx) => {
    if (new Set(ids).size !== ids.length) ctx.addIssue({ code: z.ZodIssueCode.custom, message: '标签页排序列表不能包含重复 ID' })
  })
}).strict()
export const browserNavigateSchema = z.object({ storeId, tabId, url }).strict()
/** 读店铺名：tabId 可省，默认取该店铺当前活动标签页 */
export const browserReadStoreNameSchema = z.object({ storeId, tabId: tabId.optional() }).strict()
export const browserClearDataSchema = z.object({
  storeId,
  types: z.array(z.enum(['cookies', 'cache', 'localStorage', 'downloads'])).min(1).max(4)
    .superRefine((types, ctx) => { if (new Set(types).size !== types.length) ctx.addIssue({ code: z.ZodIssueCode.custom, message: '清理类型不能重复' }) }),
  origin: url.optional()
}).strict()
/** 站点安全面板：列出本店铺已记住的站点权限（只读，按更新时间倒序） */
export const sitePermissionListSchema = z.object({ storeId }).strict()
/**
 * 站点安全面板：移除已记住的站点权限。
 *
 * 两个可省字段的口径必须写清，否则很容易"以为只清了一条、其实清了一家店"：
 * - origin 省略 = 该店铺所有站点；给了 = 只动这个 origin
 * - permission 省略 = 该 origin 全部权限；给了 = 只动这一条（必须同时给 origin）
 */
export const sitePermissionForgetSchema = z.object({
  storeId,
  origin: url.optional(),
  permission: z.string().trim().min(1).max(64).optional()
}).strict().superRefine((value, ctx) => {
  if (value.permission && !value.origin) ctx.addIssue({ code: z.ZodIssueCode.custom, message: '移除单条权限时必须提供 origin' })
  if (!value.origin) return
  // origin 必须是 http/https：权限记录只按站点身份作用，别的协议没有"站点"可谈，
  // 放过它只会删 0 条却回报成功，用户会以为清掉了
  let ok = false
  try { const parsed = new URL(value.origin); ok = parsed.protocol === 'http:' || parsed.protocol === 'https:' } catch { ok = false }
  if (!ok) ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'origin 必须是 http/https 站点' })
})
/** 本地 PDF 预览：downloadId 优先（下载记录是权威路径），filePath 用于刚另存为 PDF 的文件 */
export const browserPreviewPdfSchema = z.object({
  storeId,
  downloadId: z.string().trim().min(1).max(128).optional(),
  filePath: z.string().trim().min(1).max(1024).optional()
}).strict().superRefine((value, ctx) => {
  if (!value.downloadId && !value.filePath) ctx.addIssue({ code: z.ZodIssueCode.custom, message: '预览 PDF 必须提供 downloadId 或 filePath' })
})
export const browserCaptureSchema = z.object({ storeId, tabId, format: z.enum(['png', 'jpeg']) }).strict()
export const browserPickElementSchema = z.object({ storeId, mode: z.enum(['selector', 'text']) }).strict()
export const browserOpenWindowSchema = z.object({ storeId, tabId: tabId.optional() }).strict()
export const browserDisplaySchema = z.object({ storeId: storeId.nullable() }).strict()
export const browserViewportSchema = z.object({
  x: z.number().finite(), y: z.number().finite(),
  width: z.number().finite().min(0).max(16384), height: z.number().finite().min(0).max(16384)
}).strict()
export const browserViewsObscuredSchema = z.object({ obscured: z.boolean(), reason: z.enum(['modal', 'agent']).optional() }).strict()
export const browserTabControlSchema = z.object({ storeId, tabId, action: z.enum(['back', 'forward', 'reload', 'stop', 'hard-reload']) }).strict()

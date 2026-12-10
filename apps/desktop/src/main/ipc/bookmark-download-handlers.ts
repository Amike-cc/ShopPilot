/**
 * 书签和下载相关的 IPC 处理器
 */

import { familyHandle } from './family-handle'
import { IpcMainInvokeEvent } from 'electron'
import { IPC_CHANNELS } from '@shared/contracts/ipc'
import type { IPCResult } from '@shared/contracts/ipc'
import { ERROR_CODES } from '@shared/errors/error-codes'
import * as BookmarkManager from '../browser/bookmark-manager'
import * as DownloadManager from '../browser/download-manager'
import * as StoreManager from '../stores/store-manager'
import { randomUUID } from 'crypto'
import { ipcOk as success, ipcFail as error } from './envelope'
import { assertNavigableUrl } from '@shared/navigation'
import { writeAudit } from '../services/audit-logger'
import { z } from 'zod'

function generateRequestId(): string {
  return randomUUID()
}
/** 编辑书签：三个字段都可选（undefined=不改，folderId 显式 null=移到根级） */
const bookmarkUpdateInputSchema = z.object({
  bookmarkId: z.string().trim().min(1).max(80),
  title: z.string().trim().min(1).max(300).optional(),
  url: z.string().trim().min(1).max(4096).optional(),
  folderId: z.string().trim().min(1).max(80).nullable().optional()
}).strict()
const bookmarkFolderListSchema = z.object({ storeId: z.string().trim().min(1).max(128).optional() }).strict()
const bookmarkFolderCreateSchema = z.object({
  storeId: z.string().trim().min(1).max(128).optional(),
  name: z.string().trim().min(1).max(80)
}).strict()
const bookmarkFolderRenameSchema = z.object({ folderId: z.string().trim().min(1).max(80), name: z.string().trim().min(1).max(80) }).strict()
const bookmarkFolderDeleteSchema = z.object({ folderId: z.string().trim().min(1).max(80) }).strict()
const bookmarkCreateInputSchema = z.object({
  storeId: z.string().trim().min(1).max(128).optional(),
  title: z.string().trim().min(1).max(200),
  url: z.string().trim().min(1).max(2048)
}).strict()
const downloadListInputSchema = z.object({ storeId: z.string().trim().min(1).max(200), limit: z.number().int().min(1).max(200).optional() }).strict()
const bookmarkListAllSchema = z.object({
  storeId: z.string().trim().min(1).max(200).optional(),
  query: z.string().trim().max(200).optional()
}).strict()
const downloadControlInputSchema = z.object({ downloadId: z.string().trim().min(1).max(200) }).strict()
const downloadGlobalListInputSchema = z.object({
  storeId: z.string().trim().min(1).max(200).optional(),
  group: z.enum(['active', 'done', 'failed']).optional(),
  query: z.string().trim().max(200).optional(),
  limit: z.number().int().min(1).max(500).optional()
}).strict()
/** 清空只接受已结束的分组：进行中的记录一删，用户就再也停不掉那个下载 */
const downloadClearInputSchema = z.object({
  storeId: z.string().trim().min(1).max(200).optional(),
  group: z.enum(['done', 'failed']).optional()
}).strict()

/**
 * 下载控制通道的统一外壳（暂停 / 继续 / 取消）。
 * `ok` 的含义是"用户想要的结果已达成"，不是"调用没抛错"：
 * 继续一个服务端不支持 Range 的下载会返回 cannot-resume，界面据此说清原因，
 * 而不是弹一个绿色的"已继续"却什么都没发生。
 */
function registerDownloadControl(
  channel: string,
  invoke: (downloadId: string) => DownloadManager.DownloadControlResult,
  isOk: (result: DownloadManager.DownloadControlResult) => boolean
): void {
  handle(channel, async (_event: IpcMainInvokeEvent, input: unknown): Promise<IPCResult> => {
    const requestId = generateRequestId()
    const parsed = downloadControlInputSchema.safeParse(input)
    if (!parsed.success) return error(ERROR_CODES.INVALID_ARGUMENT.code, '下载控制参数不合法', requestId)
    try {
      const result = invoke(parsed.data.downloadId)
      return success({ result, ok: isOk(result) }, requestId)
    } catch (err: any) {
      return error(ERROR_CODES.INTERNAL_ERROR.code, err?.message || '下载控制失败', requestId)
    }
  })
}

/**
 * 注册书签和下载相关的 IPC 处理器
 */
const handle = familyHandle('书签与下载')

export function registerBookmarkAndDownloadHandlers(): void {
  // bookmark:list
  handle(IPC_CHANNELS.BOOKMARK_LIST, async (_event: IpcMainInvokeEvent, input: { storeId?: string }): Promise<IPCResult> => {
    const requestId = generateRequestId()
    
    try {
      const bookmarks = BookmarkManager.listBookmarks(input.storeId)
      return success(bookmarks, requestId)
    } catch (err: any) {
      return error(ERROR_CODES.INTERNAL_ERROR.code, err.message, requestId)
    }
  })
  

  // bookmark:listAll —— 书签全局视图：跨店铺全部书签 + 全部文件夹（只读）
  handle(IPC_CHANNELS.BOOKMARK_LIST_ALL, async (_event: IpcMainInvokeEvent, input: unknown): Promise<IPCResult> => {
    const requestId = generateRequestId()
    const parsed = bookmarkListAllSchema.safeParse(input ?? {})
    if (!parsed.success) return error(ERROR_CODES.INVALID_ARGUMENT.code, '书签查询参数不合法', requestId)
    try {
      return success({
        items: BookmarkManager.listAllBookmarks(parsed.data),
        folders: BookmarkManager.listAllBookmarkFolders()
      }, requestId)
    } catch (err: any) {
      return error(ERROR_CODES.INTERNAL_ERROR.code, err.message, requestId)
    }
  })
  // bookmark:entryRoutes —— 平台入口（§16，只读展示，不写库）
  handle(IPC_CHANNELS.BOOKMARK_ENTRY_ROUTES, async (_event: IpcMainInvokeEvent, input: { storeId: string }): Promise<IPCResult> => {
    const requestId = generateRequestId()

    try {
      const store = input?.storeId ? StoreManager.getStore(input.storeId) : null
      if (!store) return error(ERROR_CODES.STORE_NOT_FOUND.code, '店铺不存在', requestId)
      return success({ platform: store.platform, routes: BookmarkManager.getEntryRoutes(store.platform) }, requestId)
    } catch (err: any) {
      return error(ERROR_CODES.INTERNAL_ERROR.code, err.message, requestId)
    }
  })

  // bookmark:create
  handle(IPC_CHANNELS.BOOKMARK_CREATE, async (_event: IpcMainInvokeEvent, input: unknown): Promise<IPCResult> => {
    const requestId = generateRequestId()

    try {
      const parsed = bookmarkCreateInputSchema.safeParse(input)
      if (!parsed.success) return error(ERROR_CODES.INVALID_ARGUMENT.code, '收藏参数不合法（标题/网址必填，且不能含未知字段）', requestId)
      // 只接受可导航的 http(s)/about: 地址：javascript: / data: 等会被原样存库并在后续导航中误用。
      let safeUrl: string
      try { safeUrl = assertNavigableUrl(parsed.data.url) } catch {
        return error(ERROR_CODES.NAVIGATION_BLOCKED.code, '收藏网址不能使用该协议', requestId)
      }
      if (parsed.data.storeId && !StoreManager.getStore(parsed.data.storeId)) {
        return error(ERROR_CODES.STORE_NOT_FOUND.code, '店铺不存在', requestId)
      }
      const bookmark = BookmarkManager.createBookmark({ ...parsed.data, url: safeUrl })
      return success(bookmark, requestId)
    } catch (err: any) {
      return error(ERROR_CODES.INTERNAL_ERROR.code, err.message, requestId)
    }
  })
  
  // bookmark:update —— 编辑标题/网址/所属文件夹
  handle(IPC_CHANNELS.BOOKMARK_UPDATE, async (_event: IpcMainInvokeEvent, input: unknown): Promise<IPCResult> => {
    const requestId = generateRequestId()
    try {
      const parsed = bookmarkUpdateInputSchema.safeParse(input)
      if (!parsed.success) return error(ERROR_CODES.INVALID_ARGUMENT.code, '收藏编辑参数不合法', requestId)
      // 网址改动必须仍可导航：javascript:/data: 存进库会在后续点击时被当成页面打开
      if (parsed.data.url) {
        try { assertNavigableUrl(parsed.data.url) } catch {
          return error(ERROR_CODES.INVALID_ARGUMENT.code, '收藏网址必须是 http(s) 等可导航地址', requestId)
        }
      }
      const bookmark = BookmarkManager.updateBookmark(parsed.data.bookmarkId, {
        ...(parsed.data.title !== undefined ? { title: parsed.data.title } : {}),
        ...(parsed.data.url !== undefined ? { url: parsed.data.url } : {}),
        ...(parsed.data.folderId !== undefined ? { folderId: parsed.data.folderId } : {})
      })
      if (!bookmark) return error(ERROR_CODES.INVALID_ARGUMENT.code, '收藏不存在或没有可修改的字段', requestId)
      return success({ bookmark }, requestId)
    } catch (err: any) {
      return error(ERROR_CODES.INTERNAL_ERROR.code, err.message, requestId)
    }
  })

  // bookmark:folder:list
  handle(IPC_CHANNELS.BOOKMARK_FOLDER_LIST, async (_event: IpcMainInvokeEvent, input: unknown): Promise<IPCResult> => {
    const requestId = generateRequestId()
    const parsed = bookmarkFolderListSchema.safeParse(input ?? {})
    if (!parsed.success) return error(ERROR_CODES.INVALID_ARGUMENT.code, '文件夹查询参数不合法', requestId)
    try { return success(BookmarkManager.listBookmarkFolders(parsed.data.storeId), requestId) } catch (err: any) {
      return error(ERROR_CODES.INTERNAL_ERROR.code, err.message, requestId)
    }
  })

  // bookmark:folder:create
  handle(IPC_CHANNELS.BOOKMARK_FOLDER_CREATE, async (_event: IpcMainInvokeEvent, input: unknown): Promise<IPCResult> => {
    const requestId = generateRequestId()
    const parsed = bookmarkFolderCreateSchema.safeParse(input)
    if (!parsed.success) return error(ERROR_CODES.INVALID_ARGUMENT.code, '文件夹名称不合法（1–80 字）', requestId)
    try { return success(BookmarkManager.createBookmarkFolder(parsed.data), requestId) } catch (err: any) {
      return error(ERROR_CODES.INTERNAL_ERROR.code, err.message, requestId)
    }
  })

  // bookmark:folder:rename
  handle(IPC_CHANNELS.BOOKMARK_FOLDER_RENAME, async (_event: IpcMainInvokeEvent, input: unknown): Promise<IPCResult> => {
    const requestId = generateRequestId()
    const parsed = bookmarkFolderRenameSchema.safeParse(input)
    if (!parsed.success) return error(ERROR_CODES.INVALID_ARGUMENT.code, '文件夹重命名参数不合法', requestId)
    try { return success({ renamed: BookmarkManager.renameBookmarkFolder(parsed.data.folderId, parsed.data.name) }, requestId) } catch (err: any) {
      return error(ERROR_CODES.INTERNAL_ERROR.code, err.message, requestId)
    }
  })

  // bookmark:folder:delete —— 删除文件夹，里面的书签回到根级
  handle(IPC_CHANNELS.BOOKMARK_FOLDER_DELETE, async (_event: IpcMainInvokeEvent, input: unknown): Promise<IPCResult> => {
    const requestId = generateRequestId()
    const parsed = bookmarkFolderDeleteSchema.safeParse(input)
    if (!parsed.success) return error(ERROR_CODES.INVALID_ARGUMENT.code, '文件夹删除参数不合法', requestId)
    try { return success({ deleted: BookmarkManager.deleteBookmarkFolder(parsed.data.folderId) }, requestId) } catch (err: any) {
      return error(ERROR_CODES.INTERNAL_ERROR.code, err.message, requestId)
    }
  })

  // bookmark:delete
  handle(IPC_CHANNELS.BOOKMARK_DELETE, async (_event: IpcMainInvokeEvent, input: { bookmarkId: string }): Promise<IPCResult> => {
    const requestId = generateRequestId()
    
    try {
      const deleted = BookmarkManager.deleteBookmark(input.bookmarkId)
      return success({ success: deleted }, requestId)
    } catch (err: any) {
      return error(ERROR_CODES.INTERNAL_ERROR.code, err.message, requestId)
    }
  })
  
  // download:list
  handle(IPC_CHANNELS.DOWNLOAD_LIST, async (_event: IpcMainInvokeEvent, input: unknown): Promise<IPCResult> => {
    const requestId = generateRequestId()
    const parsed = downloadListInputSchema.safeParse(input)
    if (!parsed.success) return error(ERROR_CODES.INVALID_ARGUMENT.code, '下载查询参数不合法', requestId)
    try {
      const downloads = DownloadManager.listDownloads(parsed.data.storeId, parsed.data.limit)
      return success(downloads, requestId)
    } catch (err: any) {
      return error(ERROR_CODES.INTERNAL_ERROR.code, err.message, requestId)
    }
  })
  
  // download:showInFolder
  handle(IPC_CHANNELS.DOWNLOAD_SHOW_IN_FOLDER, async (_event: IpcMainInvokeEvent, input: unknown): Promise<IPCResult> => {
    const requestId = generateRequestId()
    const parsed = downloadControlInputSchema.safeParse(input)
    if (!parsed.success) return error(ERROR_CODES.INVALID_ARGUMENT.code, '下载参数不合法', requestId)

    try {
      // 三种结果如实回报：missing = 文件已被移动/删除（以前一律返回 success:true，
      // 用户点「打开所在文件夹」没反应也没有解释）
      const result = DownloadManager.showDownloadInFolder(parsed.data.downloadId)
      return success({ success: result === 'shown', result }, requestId)
    } catch (err: any) {
      return error(ERROR_CODES.INTERNAL_ERROR.code, err.message, requestId)
    }
  })

  // download:open —— Chrome 下载浮层点击已完成项直接打开文件
  handle(IPC_CHANNELS.DOWNLOAD_OPEN, async (_event: IpcMainInvokeEvent, input: unknown): Promise<IPCResult> => {
    const requestId = generateRequestId()
    const parsed = downloadControlInputSchema.safeParse(input)
    if (!parsed.success) return error(ERROR_CODES.INVALID_ARGUMENT.code, '下载参数不合法', requestId)
    try {
      const result = await DownloadManager.openDownloadFile(parsed.data.downloadId)
      return success({ success: result === 'opened', result }, requestId)
    } catch (err: any) {
      return error(ERROR_CODES.INTERNAL_ERROR.code, err.message, requestId)
    }
  })


  // download:listAll —— 下载全局视图（跨店铺 + 状态/关键词）
  handle(IPC_CHANNELS.DOWNLOAD_LIST_ALL, async (_event: IpcMainInvokeEvent, input: unknown): Promise<IPCResult> => {
    const requestId = generateRequestId()
    const parsed = downloadGlobalListInputSchema.safeParse(input ?? {})
    if (!parsed.success) return error(ERROR_CODES.INVALID_ARGUMENT.code, '下载查询参数不合法', requestId)
    try {
      return success({ items: DownloadManager.listAllDownloads(parsed.data) }, requestId)
    } catch (err: any) {
      return error(ERROR_CODES.INTERNAL_ERROR.code, err.message, requestId)
    }
  })

  // download:delete —— 从列表移除一条记录（不删文件）
  handle(IPC_CHANNELS.DOWNLOAD_DELETE, async (_event: IpcMainInvokeEvent, input: unknown): Promise<IPCResult> => {
    const requestId = generateRequestId()
    const parsed = downloadControlInputSchema.safeParse(input)
    if (!parsed.success) return error(ERROR_CODES.INVALID_ARGUMENT.code, '下载参数不合法', requestId)
    try {
      return success({ deleted: DownloadManager.deleteDownloadRecord(parsed.data.downloadId) }, requestId)
    } catch (err: any) {
      return error(ERROR_CODES.INTERNAL_ERROR.code, err.message, requestId)
    }
  })

  // download:clear —— 清空已结束的下载记录（写审计；进行中的不动）
  handle(IPC_CHANNELS.DOWNLOAD_CLEAR, async (_event: IpcMainInvokeEvent, input: unknown): Promise<IPCResult> => {
    const requestId = generateRequestId()
    const parsed = downloadClearInputSchema.safeParse(input ?? {})
    if (!parsed.success) return error(ERROR_CODES.INVALID_ARGUMENT.code, '清空下载记录参数不合法', requestId)
    try {
      const cleared = DownloadManager.clearDownloadRecords(parsed.data)
      writeAudit('browser.downloadClear', 'success', { storeId: parsed.data.storeId, requestId: JSON.stringify({ cleared, group: parsed.data.group }) })
      return success({ cleared }, requestId)
    } catch (err: any) {
      return error(ERROR_CODES.INTERNAL_ERROR.code, err.message, requestId)
    }
  })
  // download:pause / resume / cancel（2026-11-08）
  // 只操控仍在跑的实例；重启后的历史记录没有句柄，一律如实回 not-active。
  registerDownloadControl(
    IPC_CHANNELS.DOWNLOAD_PAUSE,
    DownloadManager.pauseDownload,
    result => result === 'paused' || result === 'already-paused'
  )
  registerDownloadControl(
    IPC_CHANNELS.DOWNLOAD_RESUME,
    DownloadManager.resumeDownload,
    result => result === 'resumed' || result === 'not-paused'
  )
  registerDownloadControl(
    IPC_CHANNELS.DOWNLOAD_CANCEL,
    DownloadManager.cancelDownload,
    result => result === 'cancelled'
  )
}

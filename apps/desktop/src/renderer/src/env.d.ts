/// <reference types="vite/client" />

import type { IPCResult } from '@shared/contracts/ipc'
import type { AgentUiState } from '@shared/schemas/agent'
import type { StoreHealthReport, StoreHealthRunResult } from '@shared/schemas/store-health'
import type { KuaishouCollectResult } from '@shared/kuaishou-collect'
import type { BrowserExtensionCatalogInstallResult, BrowserExtensionCatalogResult, BrowserExtensionImportResult, BrowserExtensionListResult, BrowserExtensionOpenDirResult } from '@shared/contracts/extensions'

/** 书签（含所属文件夹；folderId=null 表示根级） */
export interface BookmarkRow {
  id: string
  storeId: string | null
  title: string
  url: string
  folderId: string | null
  orderIndex: number
  source: string
  createdAt: number
}

export interface BookmarkFolderRow {
  id: string
  storeId: string | null
  name: string
  orderIndex: number
  createdAt: number
}

export interface TabInfo {
  id: string
  url: string
  title: string
  isPinned: boolean
  /** 标签页静音（Chrome 的标签音频静音） */
  muted?: boolean
  orderIndex: number
  loading?: boolean
  canGoBack?: boolean
  canGoForward?: boolean
  /** 主进程判定：这个非活动标签是否要保持挂载（同店 LRU 保活） */
  keepAlive?: boolean
  guestAttached?: boolean
  /** 采集专用页：不进标签栏、不占活动位，只由浏览器面板挂一个隐藏 webview 给它 */
  internal?: boolean
}

declare global {
  interface Window {
    shopilot: {
      store: {
        list: () => Promise<IPCResult>
        get: (storeId: string) => Promise<IPCResult>
        create: (input: any) => Promise<IPCResult>
        update: (input: any) => Promise<IPCResult>
        archive: (storeId: string) => Promise<IPCResult>
        restore: (storeId: string) => Promise<IPCResult>
        deletePermanent: (storeId: string) => Promise<IPCResult>
        reorder: (orderedStoreIds: string[]) => Promise<IPCResult>
        setGroup: (storeId: string, groupName: string | null) => Promise<IPCResult>
        exportCsv: () => Promise<IPCResult>
        importPreview: () => Promise<IPCResult>
        importApply: (rows: Array<Record<string, unknown>>) => Promise<IPCResult>
        trashList: () => Promise<IPCResult>
        purge: (storeId: string) => Promise<IPCResult>
      }
      browser: {
        open: (storeId: string, opts?: { display?: boolean }) => Promise<IPCResult>
        close: (storeId: string) => Promise<IPCResult>
        display: (storeId: string | null) => Promise<IPCResult>
        registerWebview: (storeId: string, tabId: string, webContentsId: number) => Promise<IPCResult>
        /** 上报浏览器内容区域边界，供已注册 webview 同步布局 */
        setViewport: (bounds: { x: number; y: number; width: number; height: number }) => Promise<IPCResult>
        partitionUsage: () => Promise<IPCResult>
        partitionClean: (storeId: string) => Promise<IPCResult>
        tab: {
          create: (storeId: string, url?: string, options?: { activate?: boolean }) => Promise<IPCResult>
          activate: (storeId: string, tabId: string) => Promise<IPCResult>
          close: (storeId: string, tabId: string) => Promise<IPCResult>
          closeMany: (input: { storeId: string, mode: 'ids' | 'others' | 'all', tabIds?: string[], keepTabId?: string, includePinned?: boolean }) => Promise<IPCResult>
          reopen: (storeId: string) => Promise<IPCResult>
          reorder: (storeId: string, orderedTabIds: string[]) => Promise<IPCResult>
          setPinned: (storeId: string, tabId: string, pinned: boolean) => Promise<IPCResult>
          setMuted: (storeId: string, tabId: string, muted: boolean) => Promise<IPCResult<{ storeId: string; tabId: string; muted: boolean }>>
          list: (storeId: string) => Promise<IPCResult>
          control: (storeId: string, tabId: string, action: 'back' | 'forward' | 'reload' | 'stop' | 'hard-reload') => Promise<IPCResult>
        }
        navigate: (storeId: string, tabId: string, url: string) => Promise<IPCResult>
        clearData: (storeId: string, types: string[], origin?: string) => Promise<IPCResult>
        /** 本地 PDF 预览：主进程校验后返回 PDF 字节（base64），由渲染层用 pdfjs 自渲染 */
        previewPdf: (input: { storeId: string; downloadId?: string; filePath?: string }) => Promise<IPCResult<{ fileName: string; filePath: string; size: number; data: string }>>
        capture: (storeId: string, tabId: string, format: string) => Promise<IPCResult>
        /** 打印当前标签页（系统打印对话框） */
        print: (storeId: string, tabId: string) => Promise<IPCResult<{ requested: boolean; reason: string | null }>>
        /** 另存为 PDF；不传 filePath 时弹保存对话框 */
        savePdf: (storeId: string, tabId: string, filePath?: string) => Promise<IPCResult<{ canceled: boolean; path?: string; bytes?: number }>>
        /** 编排器「拾取元素」：picker-mode 下在店铺页面上点一下，取回锚点（对话框贴右保留） */
        pickElement: (storeId: string, mode: 'selector' | 'text') => Promise<IPCResult>
        openWindow: (storeId: string, tabId?: string) => Promise<IPCResult>
        /** 弹层打开/关闭：暂时隐藏/恢复已注册 webview */
        setViewsObscured: (obscured: boolean, reason?: 'modal' | 'agent') => Promise<IPCResult>
        /** 只读：当前显示的店铺与各已打开店铺的标签页（渲染层重载后补齐状态用） */
        state: () => Promise<IPCResult<{ displayedStoreId: string | null; stores: Array<{ storeId: string; activeTabId: string | null; tabs: TabInfo[] }> }>>
        memoryDiagnostics: () => Promise<IPCResult>
        /** 从店铺页面读真实店铺名（只读页面；返回建议值，改名仍走 store.update 由用户确认） */
        readStoreName: (storeId: string, tabId?: string) => Promise<IPCResult<{ ok: boolean; name: string | null; source: string | null; sourceLabel: string | null; pageKind: 'backend' | 'login'; url: string; reason: string | null }>>
      }
      bookmark: {
        list: (storeId?: string) => Promise<IPCResult>
        create: (input: any) => Promise<IPCResult>
        delete: (bookmarkId: string) => Promise<IPCResult>
        /** 书签全局视图：跨店铺全部书签 + 全部文件夹（带店铺名） */
        listAll: (input?: { storeId?: string; query?: string }) => Promise<IPCResult<{ items: Array<{ id: string; storeId: string | null; title: string; url: string; folderId: string | null; orderIndex: number; source: string; createdAt: number; storeName: string | null; storePlatform: string | null; folderName: string | null }>; folders: Array<{ id: string; storeId: string | null; name: string; orderIndex: number; createdAt: number; storeName: string | null }> }>>
        update: (input: { bookmarkId: string; title?: string; url?: string; folderId?: string | null }) => Promise<IPCResult<{ bookmark: BookmarkRow }>>
        folderList: (storeId?: string) => Promise<IPCResult<BookmarkFolderRow[]>>
        folderCreate: (input: { storeId?: string; name: string }) => Promise<IPCResult<BookmarkFolderRow>>
        folderRename: (folderId: string, name: string) => Promise<IPCResult<{ renamed: boolean }>>
        folderDelete: (folderId: string) => Promise<IPCResult<{ deleted: boolean }>>
        entryRoutes: (storeId: string) => Promise<IPCResult>
      }
      /** 平台目录（国内四家），只读静态数据 */
      platforms: Array<{
        name: string
        color: string
        adminUrl: string
        entryRoutes: Array<{ title: string; url: string }>
      }>
      download: {
        list: (storeId: string, limit?: number) => Promise<IPCResult>
        /** 下载全局视图：跨店铺 + 状态/关键词筛选 */
        listAll: (input?: { storeId?: string; group?: 'active' | 'done' | 'failed'; query?: string; limit?: number }) => Promise<IPCResult<{ items: Array<{ id: string; storeId: string; pageUrl: string | null; fileName: string; filePath: string; sizeBytes: number | null; state: string; createdAt: number; completedAt: number | null; storeName: string | null; storePlatform: string | null }> }>>
        /** 从列表里移除一条记录（不删文件） */
        remove: (downloadId: string) => Promise<IPCResult<{ deleted: boolean }>>
        /** 清空已结束的下载记录 */
        clear: (input?: { storeId?: string; group?: 'done' | 'failed' }) => Promise<IPCResult<{ cleared: number }>>
        showInFolder: (downloadId: string) => Promise<IPCResult>
        open: (downloadId: string) => Promise<IPCResult>
        /** 进行中下载的暂停/继续/取消；历史记录会返回 result='not-active' */
        pause: (downloadId: string) => Promise<IPCResult>
        resume: (downloadId: string) => Promise<IPCResult>
        cancel: (downloadId: string) => Promise<IPCResult>
      }
      profile: {
        get: (storeId: string) => Promise<IPCResult>
        update: (storeId: string, patch: any) => Promise<IPCResult>
        verify: (storeId: string) => Promise<IPCResult>
        lock: (storeId: string, locked: boolean) => Promise<IPCResult>
        copyConfig: (sourceStoreId: string, targetStoreIds: string[]) => Promise<IPCResult>
      }
      settings: {
        get: (key: string) => Promise<IPCResult>
        set: (key: string, value: any) => Promise<IPCResult>
      }
      audit: {
        query: (filter?: any) => Promise<IPCResult>
        export: (filter?: any, outputPath?: string) => Promise<IPCResult>
      }
      diagnostics: { export: (outputPath?: string) => Promise<IPCResult> }
      /** 缓存清理与软件自检（设置中心「数据与维护」） */
      maintenance: {
        clearAppCache: () => Promise<IPCResult>
        clearBrowserCache: () => Promise<IPCResult>
        softwareDiagnostics: () => Promise<IPCResult>
        paths: () => Promise<IPCResult>
        openDir: (target: 'data' | 'logs' | 'backups') => Promise<IPCResult>
      }
      extensions: {
        list: () => Promise<IPCResult<BrowserExtensionListResult>>
        import: () => Promise<IPCResult<BrowserExtensionImportResult>>
        setEnabled: (id: string, enabled: boolean) => Promise<IPCResult<BrowserExtensionListResult>>
        setMaster: (enabled: boolean) => Promise<IPCResult<BrowserExtensionListResult>>
        remove: (id: string) => Promise<IPCResult<BrowserExtensionListResult>>
        reload: (id: string) => Promise<IPCResult<BrowserExtensionListResult>>
        openDir: (id?: string) => Promise<IPCResult<BrowserExtensionOpenDirResult>>
        /** 插件中心：内置目录（随安装包发） */
        catalog: () => Promise<IPCResult<BrowserExtensionCatalogResult>>
        installFromCatalog: (key: string) => Promise<IPCResult<BrowserExtensionCatalogInstallResult>>
      }
      proxy: {
        test: (proxyDraft: any, proxyId?: string) => Promise<IPCResult>
        list: () => Promise<IPCResult>
        create: (draft: any, username?: string, password?: string) => Promise<IPCResult>
        update: (proxyId: string, patch: any) => Promise<IPCResult>
        delete: (proxyId: string) => Promise<IPCResult>
        importBatch: (items: any[]) => Promise<IPCResult>
        bind: (storeId: string, proxyId: string | null) => Promise<IPCResult>
        history: (proxyId: string, limit?: number) => Promise<IPCResult>
      }
      session: {
        status: (storeId: string) => Promise<IPCResult>
        checkLoginStatus: (storeId: string) => Promise<IPCResult>
        /** 批量登录检测：串行最多 20 家，返回 items（含 SKIPPED/UNKNOWN 原因） */
        batchCheckLogin: (storeIds: string[]) => Promise<IPCResult>
        export: (storeId: string, outputPath?: string, validDays?: number) => Promise<IPCResult>
        import: (storeId: string, filePath?: string, pickFile?: boolean) => Promise<IPCResult>
        cookies: (storeId: string, search?: string) => Promise<IPCResult>
        deleteCookie: (storeId: string, name: string, domain: string, path: string, secure?: boolean) => Promise<IPCResult>
        clearCookies: (storeId: string) => Promise<IPCResult>
      }
      security: {
        status: () => Promise<IPCResult>
        setPassword: (password?: string, oldPassword?: string) => Promise<IPCResult>
        removePassword: (credential?: string) => Promise<IPCResult>
        lock: () => Promise<IPCResult>
        unlock: (credential: string) => Promise<IPCResult>
      }
      backup: {
        create: (label?: string) => Promise<IPCResult>
        list: () => Promise<IPCResult>
        restore: (backupId: string) => Promise<IPCResult>
        prune: () => Promise<IPCResult>
      }
      task: {
        create: (input: any) => Promise<IPCResult>
        list: () => Promise<IPCResult>
        run: (taskId: string, storeId?: string) => Promise<IPCResult>
        pause: (runId: string) => Promise<IPCResult>
        resume: (runId: string, mode?: 'continue' | 'retry') => Promise<IPCResult>
        cancel: (runId: string) => Promise<IPCResult>
        confirm: (runId: string, approved: boolean) => Promise<IPCResult>
        results: (runId: string) => Promise<IPCResult>
        delete: (taskId: string) => Promise<IPCResult>
        update: (input: Record<string, unknown>) => Promise<IPCResult>
        fireScheduled: (taskId: string) => Promise<IPCResult>
      }
      snapshot: { list: (storeId: string, limit?: number) => Promise<IPCResult> }
      customerService: {
        prepare: (storeId: string) => Promise<IPCResult>
        list: (input?: { storeId?: string; limit?: number }) => Promise<IPCResult>
        checkNow: (storeId: string) => Promise<IPCResult>
        setMonitorActive: (active: boolean) => Promise<IPCResult>
        getMonitorState: () => Promise<IPCResult<{ active: boolean }>>
      }
      /** 窗口装饰 - §17：标题栏 overlay（右上角原生窗口按钮）底色随 UI 状态切换 */
      history: {
        list: (input?: { storeId?: string; query?: string; limit?: number }) => Promise<IPCResult<{ items: Array<{ id: string; storeId: string; url: string; title: string; visitedAt: number; visitCount: number }> }>>
        remove: (id: string) => Promise<IPCResult<{ deleted: boolean }>>
        clear: (storeId?: string) => Promise<IPCResult<{ cleared: number }>>
      }
      permissions: {
        respond: (input: { requestId: string; allow: boolean; remember?: boolean }) => Promise<IPCResult<{ accepted: boolean }>>
        /** 站点安全面板：本店铺已记住的站点权限（按更新时间倒序） */
        list: (storeId: string) => Promise<IPCResult<{ items: Array<{ origin: string; permission: string; decision: 'allow' | 'block'; updatedAt: number }> }>>
        /** 站点安全面板：移除权限记录；origin 省略=整店，permission 省略=该 origin 全部 */
        forget: (input: { storeId: string; origin?: string; permission?: string }) => Promise<IPCResult<{ removed: number }>>
      }
      windowChrome: {
        setTitlebarOverlay: (opts: { color?: string; symbolColor?: string }) => Promise<IPCResult>
        toggleFullScreen: () => Promise<IPCResult<{ fullScreen: boolean }>>
      }
      update: {
        status: () => Promise<IPCResult>
        check: () => Promise<IPCResult>
        download: () => Promise<IPCResult>
        install: () => Promise<IPCResult>
      }
      /** 大模型（AI）配置 - §4.4：Key 只在主进程，configGet 仅返回 hasKey */
      ai: {
        configGet: () => Promise<IPCResult>
        configSet: (input: { endpoint?: string; model?: string; timeoutMs?: number }) => Promise<IPCResult>
        setKey: (key: string) => Promise<IPCResult>
        clearKey: () => Promise<IPCResult>
        test: () => Promise<IPCResult>
        listModels: () => Promise<IPCResult>
      }
      agent: {
        uiGet: () => Promise<IPCResult<AgentUiState>>
        uiSet: (state: AgentUiState) => Promise<IPCResult<AgentUiState>>
        chat: (message: string, history?: Array<{ role: 'user' | 'assistant'; text: string }>, options?: { mode?: 'general' | 'diagnosis' | 'listing' | 'service' | 'campaign' | 'data'; store?: { name: string; platform?: string } }) => Promise<IPCResult<{ text: string; model: string; elapsedMs: number; report?: StoreHealthReport }>>
        healthRun: () => Promise<IPCResult<StoreHealthRunResult>>
        healthLatest: () => Promise<IPCResult<StoreHealthReport | null>>
        healthInterpret: (report: StoreHealthReport) => Promise<IPCResult<{ text: string; model: string; elapsedMs: number }>>
        healthMarkdown: (report: StoreHealthReport) => Promise<IPCResult<{ markdown: string }>>
      }
      collector: {
        kuaishouCollect: (storeId: string) => Promise<IPCResult<KuaishouCollectResult>>
      }
      on: (channel: string, callback: (...args: any[]) => void) => void
      off: (channel: string, callback: (...args: any[]) => void) => void
    }
  }
}

export {}

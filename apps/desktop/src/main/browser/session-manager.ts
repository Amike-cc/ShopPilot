/**
 * 浏览器会话管理器 - §4.3 BrowserSessionManager
 * 管理每个店铺的独立 Chromium session partition
 */

import { app, dialog, session, Session, WebContents, BrowserWindow } from 'electron'
import { isAllowedCustomerServiceUrl } from '@shared/contracts/customer-service'
import { storeSessionPartition } from '@shared/contracts/shop-session'
import { IMAGE_SAVE_FOLDER_MARKER, isPluginImageDownload } from '@shared/browser-tools'
import { getDatabase } from '../db/database'
import { join, parse } from 'path'
import { mkdirSync, existsSync } from 'fs'
import { recordDownload, registerDownloadItem, isItemPaused, updateDownloadState, emitDownloadCreated, emitDownloadProgress } from './download-manager'
import { getProxyCredentials } from '../services/credential-store'
import { writeAudit } from '../services/audit-logger'
import { logMain } from '../services/logger'
import { acceptanceHooksEnabled } from '../services/acceptance-gate'
import {
  trackStoreSession, untrackStoreSession, snapshotStoreSession,
  trackCustomerServiceSession, untrackCustomerServiceSession, snapshotCustomerServiceSession,
  restoreStoreSession, restoreCustomerServiceSession, clearStoreSessionSnapshot, cancelCustomerServiceSessionRestore,
  cancelStoreSessionRestore, clearLegacyCustomerServiceCookies
} from '../services/session-persistence'
import { highEntropyValuesForPlatform, parseUaClientHints, refreshFingerprintTargets } from './fingerprint-injector'
import { requestPermissionDecision } from './permission-broker'
import { getSitePermission, isAskablePermission, normalizeOrigin, permissionLabel } from '../services/site-permissions'
import { formatProxyHost } from './proxy-host'
import { isProxyAuthChallenge } from './proxy-challenge'
import { acceptLanguageHeader } from '@shared/browser-language'
import { getStore, listStores } from '../stores/store-manager'
import { partitionDirName, sumDirectorySize } from './partition-usage'
import { buildFallbackUserAgent } from './ua-fallback'
import { applyToSession as applyExtensionsToSession, forgetSession as forgetExtensionSession } from '../services/extension-manager'

/**
 * 改写 UA-CH 客户端提示请求头，使之与自定义 User-Agent 成对一致（§4.3）。
 * 仅作用于该 session，不安装到默认 session。
 */
/** UA-CH 配置按 Session 保存；更新 Profile 时只更新配置，不重复叠加 webRequest 监听器。 */
const uaChSessionConfigs = new WeakMap<Session, ReturnType<typeof parseUaClientHints> | null>()
const uaChHookedSessions = new WeakSet<Session>()
/** 每个 Session 收到的 Accept-CH（按 origin）：真 Chrome 只在该源明确索取后才发高熵提示。 */
const acceptChBySession = new WeakMap<Session, Map<string, Set<string>>>()
const acceptChHookedSessions = new WeakSet<Session>()

const HIGH_ENTROPY_HINTS = [
  'sec-ch-ua-arch',
  'sec-ch-ua-bitness',
  'sec-ch-ua-full-version',
  'sec-ch-ua-full-version-list',
  'sec-ch-ua-model',
  'sec-ch-ua-platform-version',
  'sec-ch-ua-wow64'
] as const

function hintsForSession(sess: Session): Map<string, Set<string>> {
  let map = acceptChBySession.get(sess)
  if (!map) { map = new Map(); acceptChBySession.set(sess, map) }
  return map
}

/**
 * 记录源站通过 `Accept-CH` 明确索取的高熵提示。
 * 真实 Chrome 默认只发低熵三项；高熵（架构/位数/完整版本/平台版本/wow64）只在
 * 源站索取且连接安全时发送。旧实现把全部高熵头无条件加到每个请求上，
 * 服务器一眼就能看出"这个客户端不是真 Chrome"（2026-12-07 审查 P1）。
 */
function hookAcceptCh(sess: Session): void {
  if (acceptChHookedSessions.has(sess)) return
  try {
    // 只过滤协议（高熵提示只在 HTTPS 发送，HTTP 响应的 origin 也不会命中 HTTPS 请求），
    // **不能按资源类型只盯 document**：Accept-CH 可以出现在 XHR/fetch/脚本等任意响应上，
    // 真 Chrome 一样会记住；只收 mainFrame/subFrame 会让这类源站“明明索取过却收不到”高熵头。
    sess.webRequest.onHeadersReceived({ urls: ['https://*/*'] }, (details, callback) => {
      try {
        const map = hintsForSession(sess)
        let origin = ''
        try { origin = new URL(details.url).origin } catch { /* 非 http(s) 请求 */ }
        if (origin) {
          for (const [name, values] of Object.entries(details.responseHeaders || {})) {
            if (name.toLowerCase() !== 'accept-ch') continue
            const requested = (Array.isArray(values) ? values : [String(values)])
              .join(',')
              .split(',')
              .map(item => item.trim().toLowerCase())
              .filter(Boolean)
            // 空 Accept-CH（`Accept-CH:`）按规范表示“不再索取任何提示”：必须清掉旧记录，
            // 否则源站已改口、客户端还在发旧的高熵头，正好是可探测的差异。
            if (!requested.length) { map.delete(origin); continue }
            // 源站可能改口：以最近一次明确声明的 Accept-CH 为准，避免永远多发旧的高熵头。
            map.set(origin, new Set(requested))
            if (map.size > 500) {
              // 防止长期使用无限增长：只保留最近 500 个源站
              const first = map.keys().next().value
              if (first) map.delete(first)
            }
          }
        }
      } catch { /* 响应头解析失败不影响请求本身 */ }
      const response: { responseHeaders: Record<string, string[]>; statusLine?: string } = {
        responseHeaders: details.responseHeaders || {}
      }
      const statusLine = (details as { statusLine?: unknown }).statusLine
      if (typeof statusLine === 'string') response.statusLine = statusLine
      callback(response)
    })
    // 注册成功后才记“已装”：注册抛错（filter 非法/会话销毁）时留一次重试机会，
    // 否则以后每次刷新档案都以为已装好，Accept-CH 永远不会被记录。
    acceptChHookedSessions.add(sess)
  } catch (error) {
    logMain('warn', `[fingerprint] Accept-CH 监听安装失败：${String((error as Error)?.message || error).slice(0, 120)}`)
  }
}

function applyUserAgentClientHints(sess: Session, userAgent: string): void {
  const ch = parseUaClientHints(userAgent)
  if (!ch) {
    // UA 不是 `Chrome/<数字>` 形态时，UA-CH 头与 userAgentData 都改不了 —— 那正是
    // DEVELOPMENT_SPEC「只改 UA 造成自相矛盾」明令禁止的状态。**必须留痕**（此前静默 return，
    // 界面还会显示"全部一致"—— 2026-10-16 审查 P1）。
    logMain('warn', `[fingerprint] UA 无法解析出 Client Hints，UA-CH 与 userAgentData 未生效：${String(userAgent).slice(0, 80)}`)
  }
  // 每个 Session 只注册一次；回调每次读取 WeakMap，Profile 修改后立即生效。
  uaChSessionConfigs.set(sess, ch)
  hookAcceptCh(sess)
  if (uaChHookedSessions.has(sess)) return
  const installUaChHeaders = (details: Electron.OnBeforeSendHeadersListenerDetails, callback: (response: Electron.BeforeSendResponse) => void): void => {
    const current = uaChSessionConfigs.get(sess)
    const h = { ...details.requestHeaders }
    if (!current) { callback({ requestHeaders: h }); return }
    const brandsHeader = current.brands.map(b => `"${b.brand}";v="${b.version}"`).join(', ')
    const fullVersionList = current.fullVersionList.map(b => `"${b.brand}";v="${b.version}"`).join(', ')
    const high = highEntropyValuesForPlatform(current.platform)
    const set = (name: string, value: string) => {
      // 大小写不敏感地覆盖
      for (const k of Object.keys(h)) if (k.toLowerCase() === name) delete h[k]
      h[name] = value
    }
    // 低熵：真实 Chrome 对每个请求都会发（含 HTTP）。
    set('sec-ch-ua', brandsHeader)
    set('sec-ch-ua-mobile', current.mobile ? '?1' : '?0')
    set('sec-ch-ua-platform', `"${current.platform}"`)

    // 高熵：先清掉 Chromium 可能自带的残留，再只按"该源站 Accept-CH 索取 + HTTPS"补上。
    for (const hint of HIGH_ENTROPY_HINTS) {
      for (const k of Object.keys(h)) if (k.toLowerCase() === hint) delete h[k]
    }
    let origin = ''
    let secure = false
    try {
      const parsed = new URL(details.url)
      origin = parsed.origin
      secure = parsed.protocol === 'https:'
    } catch { /* data:/blob: 等不发 UA-CH */ }
    const requested = origin ? hintsForSession(sess).get(origin) : undefined
    if (secure && requested) {
      const wants = (hint: string): boolean => requested.has(hint)
      if (wants('sec-ch-ua-arch')) set('sec-ch-ua-arch', `"${high.architecture}"`)
      if (wants('sec-ch-ua-bitness')) set('sec-ch-ua-bitness', `"${high.bitness}"`)
      if (wants('sec-ch-ua-full-version')) set('sec-ch-ua-full-version', `"${current.fullVersionList.find(item => item.brand === 'Google Chrome')?.version || current.fullVersionList[0]?.version || ''}"`)
      if (wants('sec-ch-ua-full-version-list')) set('sec-ch-ua-full-version-list', fullVersionList)
      if (wants('sec-ch-ua-model')) set('sec-ch-ua-model', '""')
      if (wants('sec-ch-ua-platform-version')) set('sec-ch-ua-platform-version', `"${high.platformVersion}"`)
      if (wants('sec-ch-ua-wow64')) set('sec-ch-ua-wow64', high.wow64 ? '?1' : '?0')
    }
    callback({ requestHeaders: h })
  }
  try {
    sess.webRequest.onBeforeSendHeaders(installUaChHeaders)
    // 注册成功后才记“已装”：注册抛错时保留一次重试机会，下一次开店/刷新档案会再装。
    uaChHookedSessions.add(sess)
  } catch (error) {
    logMain('warn', `[fingerprint] UA-CH 请求头监听安装失败：${String((error as Error)?.message || error).slice(0, 120)}`)
  }
}

/** 视频扩展名（2026-11-02）：命中的下载弹「另存为」对话框由用户选位置，其余自动落盘 */
const VIDEO_DOWNLOAD_EXT_RE = /\.(mp4|webm|mov|m4v|avi|mkv|flv|wmv|mpg|mpeg|3gp|ts)$/i

/**
 * 视频「一批只问一次」的会话窗口（2026-11-02）。
 *
 * 状态**按店铺 session 各自持有**（定义在 will-download 的注册作用域里），
 * 不能放模块级单例：店铺 A 选定文件夹后 60 秒内，店铺 B 的视频会免问直接落进 A 的目录。
 *   · videoFolder / expiresAt —— 用户选定的文件夹会话，最后一个视频后 60s 过期；
 *   · videoFolderAsking —— 文件夹选择框打开期间到达的后续视频挂起等待；
 *   · videoPendingNames —— 挂起中的 url→原始文件名（确认后随批重发）；
 *   · videoReissueNames —— 重发时恢复原始文件名（downloadURL 会丢 download 属性）。
 */
const VIDEO_FOLDER_SESSION_MS = 60 * 1000

/**
 * 商品图片下载器（插件）的保存文件夹会话。
 * 一次「下载选中」会连续触发 N 张图片（插件按 350ms/张、每 8 张停 2 秒节流），
 * 30 秒足够覆盖一整批；下一次点击会先触发新的 marker，重新询问，不受这个窗口影响。
 */
const IMAGE_FOLDER_SESSION_MS = 30 * 1000
/** 用户在保存位置弹窗点取消后，这一批后续图片直接丢弃，不再逐张弹框。 */
const IMAGE_CANCEL_WINDOW_MS = 30 * 1000

/**
 * 浏览器插件「带货视频下载」的保存位置 marker。
 * 插件每批先触发这个 0 字节 mp4；主进程同步弹文件夹框并取消 marker 本身，
 * 实际视频随后落进所选目录。blob 视频不能像直链视频那样 preventDefault 后重发
 * （blob URL 离开页面上下文就失效），所以必须走同步 setSavePath。
 */
const VIDEO_SAVE_FOLDER_MARKER = '__shopilot_pick_video_folder__.mp4'
const BLOB_VIDEO_FOLDER_SESSION_MS = 5 * 60 * 1000
/**
 * 取消后丢弃后续 blob 视频的窗口（2026-11-15 审查：原来 5 分钟，比图片的 30 秒长一个量级）。
 * 正常批次每批先发 marker，marker 会把窗口清零；这个窗口只兜「旧版插件/直接触发 blob」的
 * 路径，60 秒足够覆盖同一批的连续触发，又不至于让用户点完取消后一分钟内的正常下载静默消失。
 */
const BLOB_VIDEO_CANCEL_WINDOW_MS = 60 * 1000

/**
 * 把保存位置弹窗的结果告诉页面里的插件：detail 只用字符串，跨 isolated world 安全。
 * 取消时插件要停止继续抓图/触发下载，并把状态改成“已取消下载”，不能只让主进程丢文件。
 */
function notifyImageSaveResult(webContents: WebContents, result: 'ok' | 'cancel'): void {
  try {
    const script =
      `document.dispatchEvent(new CustomEvent('__shopilot_image_save_result', { detail: ${JSON.stringify(result)} }))`
    void webContents.executeJavaScript(script).catch(() => { /* 页面已关闭 */ })
  } catch {
    /* webContents 已销毁 */
  }
}

/** 带货视频插件：保存目录选择结果回传页面（detail 只用字符串，跨 isolated world 安全）。 */
function notifyVideoSaveResult(webContents: WebContents, result: 'ok' | 'cancel'): void {
  try {
    const script =
      `document.dispatchEvent(new CustomEvent('__lp_video_save_result', { detail: ${JSON.stringify(result)} }))`
    void webContents.executeJavaScript(script).catch(() => { /* 页面已关闭 */ })
  } catch {
    /* webContents 已销毁 */
  }
}

/** 唯一放行的权限：剪贴板**写入**（页面的"复制"按钮要用）。读取一律拒绝——
 *  剪贴板里可能是用户刚复制的密码/验证码/订单信息，页面没有理由能读到它。
 *  注意 Electron 30 的枚举里写入叫 clipboard-sanitized-write（没有 clipboard-write），
 *  两个名字都列上，避免再踩"写死的名字永远匹配不上"。 */
const ALLOWED_PERMISSIONS = ['clipboard-sanitized-write', 'clipboard-write']

/** 可询问权限（摄像头/麦克风、通知）：询问结果按店铺+origin 记忆，见 services/site-permissions */

/**
 * 权限收口（§27 默认拒绝）。**request 与 check 两条路径都要实现**。
 *
 * 为什么必须成对：Electron 文档明确写着"must also implement setPermissionCheckHandler to get
 * complete permission handling. Most web APIs do a permission check and then make a permission
 * request if the check is denied"——只实现 request 时，走 check 路径的 API（权限查询、
 * 部分媒体/全屏/存储访问判定）不受"默认拒绝"约束。2026-09-28 审查确认：全仓只有
 * request handler，主窗口与密码窗所在的默认 session 更是一个都没有。
 *
 * 设备权限（HID/串口/USB）与屏幕共享本项目没有使用场景，直接拒绝。
 * 屏幕共享**故意不设 handler**：Electron 未设置 handler 时不授予（安全默认），
 * 而设一个写错的 handler 反而可能放开——宁可留空。
 *
 * 整体 try/catch：这些 API 若在某个 Electron 版本上缺失/改名，绝不能让店铺 session 建立失败。
 */
function applyPermissionHandlers(sess: Session, label: string, storeId?: string): void {
  // 留一条安装日志：排查"页面要权限但没有任何 [permission] 记录"时，先确认处理器到底装上了没有
  logMain('info', `[permission] handlers installing ${label} ask=${storeId ? 'media' : 'none'}`)
  try {
    sess.setPermissionRequestHandler((webContents, permission, callback, details) => {
      const key = String(permission)
      // 剪贴板写入是本产品正常业务（复制订单号/文案），不需要询问
      if (ALLOWED_PERMISSIONS.includes(key)) { callback(true); return }
      let url = ''
      try { url = webContents.getURL() } catch { /* about:blank / 已销毁 */ }
      const origin = normalizeOrigin(url)
      /**
       * 可询问权限：按店铺 + origin 先查记忆；没有记忆才弹询问。
       * 询问超时/窗口不可用一律拒绝（permission-broker 负责），**不放行未确认的权限**。
       */
      if (storeId && origin && isAskablePermission(key)) {
        const stored = getSitePermission(storeId, origin, key)
        if (stored === 'allow') { logMain('info', `[permission] allow(cached) permission=${key} origin=${origin} ${label}`); callback(true); return }
        if (stored === 'block') { logMain('info', `[permission] deny(cached) permission=${key} origin=${origin} ${label}`); callback(false); return }
        const mediaTypes = Array.isArray((details as { mediaTypes?: string[] } | undefined)?.mediaTypes)
          ? ((details as { mediaTypes?: string[] }).mediaTypes as string[])
          : []
        void requestPermissionDecision({ storeId, origin, permission: key, label: permissionLabel(key, mediaTypes), mediaTypes }).then(allow => {
          logMain('info', `[permission] ${allow ? 'allow' : 'deny'}(asked) permission=${key} origin=${origin} ${label}`)
          callback(allow)
        })
        return
      }
      logMain('info', `[permission] deny permission=${key} origin=${origin || 'unknown'} ${label}`)
      callback(false)
    })
  } catch (e: any) {
    logMain('warn', `[permission] 安装 request handler 失败 ${label}: ${String(e?.message || e)}`)
  }
  try {
    // check 路径只认**已经记住**的允许，绝不在这里弹询问（check 是同步查询，等不了用户点按钮）
    sess.setPermissionCheckHandler((_wc, permission, requestingOrigin) => {
      const key = String(permission)
      if (ALLOWED_PERMISSIONS.includes(key)) return true
      if (!storeId || !isAskablePermission(key)) return false
      const origin = normalizeOrigin(String(requestingOrigin || ''))
      return !!origin && getSitePermission(storeId, origin, key) === 'allow'
    })
  } catch (e: any) {
    logMain('warn', `[permission] 安装 check handler 失败 ${label}: ${String(e?.message || e)}`)
  }
  try {
    sess.setDevicePermissionHandler(() => false)
  } catch (e: any) {
    logMain('warn', `[permission] 安装 device handler 失败 ${label}: ${String(e?.message || e)}`)
  }
}

/**
 * 给**默认 session**（主窗口 + 密码/确认对话框）补上同一套权限收口。
 * 在 app ready、创建任何窗口之前调用（index.ts 的 initialize）。
 */
export function applyDefaultSessionPermissions(): void {
  try {
    applyPermissionHandlers(session.defaultSession, 'default-session')
  } catch (e: any) {
    logMain('warn', `[permission] 默认 session 权限收口失败：${String(e?.message || e)}`)
  }
}

/**
 * 下载文件名净化：平台给的名字（Content-Disposition）不可信。
 *   · 只取 basename（挡 `..\..\x` 这类目录穿越）；
 *   · 去掉路径分隔符与 Windows 非法字符 `\ / : * ? " < > |`、控制字符；
 *   · 挡 Windows 保留设备名（CON/NUL/COM1…，含带扩展名的形式）；
 *   · 去掉结尾的点与空格（Windows 上会被静默截断，导致库里记的路径与真实文件不一致）。
 */
export function safeDownloadName(raw: unknown): string {
  const base = String(raw || '').split(/[\\/]/).pop() || ''
  // 按码点过滤：控制字符（<0x20、0x7f）与 Windows 非法字符 `<>:"|?*`。
  // 用码点判断而不是控制字符正则，避免 `no-control-regex`
  const stripped = Array.from(base)
    .filter(ch => {
      const code = ch.charCodeAt(0)
      if (code < 0x20 || code === 0x7f) return false
      return !'<>:"|?*'.includes(ch)
    })
    .join('')
  let name = stripped.replace(/\s+/g, ' ').trim().replace(/[. ]+$/g, '')
  const stem = name.replace(/\.[^.]*$/, '').toUpperCase()
  if (/^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/.test(stem)) name = `_${name}`
  if (!name) name = 'download'
  return name.slice(0, 120)
}

/**
 * 活动的 session 实例缓存
 * Key: storeId, Value: Session
 */
const activeSessions = new Map<string, Session>()
/** Compatibility references to the same per-store Session used by the workbench. */
const customerServiceSessions = new Map<string, Session>()
const customerServiceWebContents = new Map<number, { storeId: string; partition: string }>()

/**
 * Keep the customer-service URL allowlist scoped to its WebContents. The Electron
 * Session is shared with workbench pages, so a session-wide URL block would break
 * normal shop navigation.
 */
export function registerCustomerServiceWebContents(webContents: WebContents, storeId: string): () => void {
  const sharedSession = getCustomerServiceSession(storeId)
  const partition = getStorePartition(storeId)
  if (webContents.session !== sharedSession) {
    throw new Error('CUSTOMER_SERVICE_SESSION_MISMATCH')
  }
  if (!(sharedSession as any).__customerServiceNavigationGuard) {
    (sharedSession as any).__customerServiceNavigationGuard = true
    try {
      sharedSession.webRequest.onBeforeRequest({ urls: ['*://*/*'] }, (details, callback) => {
        if (details.resourceType !== 'mainFrame' || details.webContentsId == null) {
          callback({})
          return
        }
        const registration = customerServiceWebContents.get(details.webContentsId)
        if (!registration || registration.partition !== partition) {
          callback({})
          return
        }
        try {
          const store = getDatabase().prepare('SELECT platform FROM stores WHERE id = ? AND deleted_at IS NULL').get(registration.storeId) as { platform?: string } | undefined
          const allowed = !!store && isAllowedCustomerServiceUrl(String(store.platform || ''), details.url)
          if (allowed) {
            callback({})
            return
          }
          logMain('warn', 'customer-service guest: blocked main-frame request outside platform allowlist')
          callback({ cancel: true })
        } catch {
          logMain('warn', 'customer-service guest: blocked main-frame request after policy lookup failed')
          callback({ cancel: true })
        }
      })
    } catch (error) {
      (sharedSession as any).__customerServiceNavigationGuard = false
      logMain('warn', `customer-service request guard unavailable: ${String((error as Error)?.message || error).slice(0, 160)}`)
    }
  }

  const id = webContents.id
  const registration = { storeId, partition }
  customerServiceWebContents.set(id, registration)
  let released = false
  const release = (): void => {
    if (released) return
    released = true
    if (customerServiceWebContents.get(id) === registration) customerServiceWebContents.delete(id)
    try { webContents.removeListener('destroyed', release) } catch { /* already destroyed */ }
  }
  webContents.once('destroyed', release)
  return release
}

/** 客服 Session 关闭时通知依赖它的后台运行时（例如隐藏监控窗口）同步回收。 */
const customerServiceSessionClosedListeners = new Set<(storeId: string) => void>()

export function onCustomerServiceSessionClosed(listener: (storeId: string) => void): () => void {
  customerServiceSessionClosedListeners.add(listener)
  return () => customerServiceSessionClosedListeners.delete(listener)
}

/** 每个店铺 session 的初始配置完成状态；首次导航必须等代理配置完成。 */
const sessionReady = new Map<string, Promise<void>>()
const customerServiceSessionReady = new Map<string, Promise<void>>()

/** 每店铺最近一次代理凭据注入事实（407 login → safeStorage 取出 → callback） */
const lastProxyAuth = new Map<string, { at: number; username: string; proxyId: string }>()
export function getProxyAuthInjection(storeId: string): { at: number; username: string; proxyId: string } | null {
  return lastProxyAuth.get(storeId) || null
}
/** §189 应用锁：销毁敏感内存引用（407 注入痕迹） */
export function clearProxyAuthTracking(): void {
  lastProxyAuth.clear()
}

/**
 * 生成店铺的 partition 名称 - §4.3
 * 格式：persist:store_<storeId>
 */
export function getStorePartition(storeId: string): string {
  return storeSessionPartition(storeId)
}

/**
 * 获取或创建店铺的 session - §4.3
 */
export function getStoreSession(storeId: string): Session {
  // 检查缓存
  if (activeSessions.has(storeId)) {
    return activeSessions.get(storeId)!
  }
  
  // 创建新 session
  const partition = getStorePartition(storeId)
  const storeSession = session.fromPartition(partition, { cache: true })
  
  // 配置 session。代理配置是异步的，保存 Promise 供首次导航/重配置等待。
  const ready = configureSession(storeSession, storeId)
  sessionReady.set(storeId, ready)
  // 没有需要等待的调用方时也要标记 rejection 已被消费，避免 Node 未处理拒绝。
  void ready.catch(() => {})
  
  // 缓存
  activeSessions.set(storeId, storeSession)
  // 纳入定期会话快照（会话级 Cookie 不落盘，靠这份快照跨重启保住登录态）
  trackStoreSession(storeId)
  // Cookie 一变就快照（防抖 3s）：进程被强杀时也能留住最近的登录态，
  // 否则只能靠 60s 定时，最多丢一分钟内的登录动作。
  //
  // **每个 session 只装一次**：`session.fromPartition` 是 Electron 的单例，但
  // `closeStoreSession` 只删 Map 条目、销毁不了这个 Session 对象——于是"删店→恢复→再开店"
  // 每绕一圈都会在**同一个** Session 上再 `on('changed')` 一次。N 份监听 = 一次 Cookie
  // 变更触发 N 次同步加密+写盘（2026-09-28 审查确认的写放大/监听器泄漏）。
  try {
    if (!(storeSession as any).__cookieSnapHooked) {
      (storeSession as any).__cookieSnapHooked = true
      let snapTimer: NodeJS.Timeout | null = null
      storeSession.cookies.on('changed', () => {
        if (snapTimer) clearTimeout(snapTimer)
        snapTimer = setTimeout(() => {
          // 防抖期间店铺可能已被彻底删除/会话已关闭：绝不能再快照，否则 getStoreSession
          // 会为已删店铺重建分区（重新登记进 activeSessions/trackedStores），已清掉的
          // 登录凭据文件可能被写回磁盘。比较 session 实例身份同时挡住"已关闭"与"已重建"。
          if (activeSessions.get(storeId) !== storeSession && customerServiceSessions.get(storeId) !== storeSession) return
          void snapshotStoreSession(storeId).catch(() => {})
        }, 3000)
      })
    }
  } catch { /* 监听装不上不影响主流程（还有定时与退出前快照兜底） */ }
  
  return storeSession
}

/** Customer service and the workbench for one shop intentionally share cookies and web storage. */
export function getCustomerServiceSession(storeId: string): Session {
  if (customerServiceSessions.has(storeId)) return customerServiceSessions.get(storeId)!
  const customerSession = getStoreSession(storeId)
  customerServiceSessionReady.set(storeId, sessionReady.get(storeId) || Promise.resolve())
  customerServiceSessions.set(storeId, customerSession)
  trackCustomerServiceSession(storeId)
  return customerSession
}

/** 仅返回已登记的运行时 Session；不会创建新的 partition 或启动持久化追踪。 */
export function getActiveStoreSession(storeId: string): Session | undefined {
  return activeSessions.get(storeId)
}

export function getActiveCustomerServiceSession(storeId: string): Session | undefined {
  return customerServiceSessions.get(storeId)
}

/**
 * Profile IPC 更新后的运行时同步。
 * `setUserAgent` 只影响后续请求，主世界 getter/CDP 脚本也会捕获旧值，
 * 因此这里同时更新 Session 的 UA/UA-CH 配置并刷新该店所有已登记 WebContents。
 */
export async function refreshProfileRuntime(storeId: string, options: { reload?: boolean } = {}): Promise<void> {
  const profile = getDatabase().prepare(`
    SELECT user_agent, language FROM browser_profiles WHERE store_id = ?
  `).get(storeId) as { user_agent?: string; language?: string } | undefined
  if (!profile) return
  const userAgent = profile.user_agent || buildFallbackUserAgent(process.versions.chrome || '')
  const langs = acceptLanguageHeader(profile.language)
  const sessions = new Set<Session>()
  const active = activeSessions.get(storeId)
  const customer = customerServiceSessions.get(storeId)
  if (active) sessions.add(active)
  if (customer) sessions.add(customer)
  for (const sess of sessions) {
    try {
      sess.setUserAgent(userAgent, langs)
      applyUserAgentClientHints(sess, userAgent)
      if (profile.language) {
        try { sess.setSpellCheckerLanguages([profile.language]) } catch { /* 不支持该语言词典时继续 */ }
      }
    } catch (error) {
      logMain('warn', `[fingerprint] 更新 Session UA 失败 store=${storeId}：${String((error as Error)?.message || error).slice(0, 160)}`)
    }
  }
  await refreshFingerprintTargets(storeId, { reload: options.reload !== false })
}

/** Wait until customer-service proxy/session policy is ready before its first navigation. */
export async function waitForCustomerServiceSessionReady(storeId: string): Promise<void> {
  // 店铺删除与客服页面首次准备可能并发；在创建 shared Session 之前再查一次，
  // 避免已删除店铺的迟到监控/渲染请求重新登记 Session 和持久化追踪。
  const exists = getDatabase().prepare('SELECT id FROM stores WHERE id = ? AND deleted_at IS NULL').get(storeId)
  if (!exists) throw new Error('STORE_NOT_FOUND')
  if (!customerServiceSessions.has(storeId) || !customerServiceSessionReady.has(storeId)) getCustomerServiceSession(storeId)
  await waitForStoreSessionReady(storeId)
  const stillExists = getDatabase().prepare('SELECT id FROM stores WHERE id = ? AND deleted_at IS NULL').get(storeId)
  if (!stillExists) {
    // 删除可能发生在 Session 配置完成之后；回收客服运行时引用。
    closeCustomerServiceSession(storeId, { persist: false })
    throw new Error('STORE_NOT_FOUND')
  }
  // waitForStoreSessionReady 已恢复当前快照；这里仅兼容导入旧版单独保存的客服 Cookie。
  await restoreCustomerServiceSession(storeId)
}

/** 等待店铺 Session 的代理配置与会话 Cookie 恢复完成。 */
export async function waitForStoreSessionReady(storeId: string): Promise<void> {
  // ShopSessionManager 可能已经先取得了同一店铺的 Session；复用现有配置 Promise，
  // 避免 DOM <webview> 挂载/首次导航时重复注册 webRequest / download 监听器。
  if (!activeSessions.has(storeId) || !sessionReady.has(storeId)) getStoreSession(storeId)
  const ready = sessionReady.get(storeId) as Promise<void>
  try {
    await ready
  } catch (error) {
    /**
     * 首次配置失败（典型：代理暂时不可用）绝不能把 rejection 永久缓存：
     * 旧实现下一次打开会重新 await 同一个已 reject 的 Promise，店铺永远停在
     * “启动中”，只有换绑代理才能恢复（2026-12-07 审查 P2）。
     * 这里给一次重试机会（只重配代理；UA/权限/下载监听已经装好）。
     */
    const sess = activeSessions.get(storeId)
    if (!sess) throw error
    logMain('warn', `[session] 首次配置失败，重试代理 store=${storeId}: ${String((error as Error)?.message || error).slice(0, 160)}`)
    const retry = configureProxy(sess, storeId)
    sessionReady.set(storeId, retry)
    await retry
    try { await applyExtensionsToSession(storeId, sess) } catch { /* 已在上面的配置路径尝试过 */ }
  }
  await restoreStoreSession(storeId)
}

/**
 * 配置 session 的基本设置
 */
async function configureSession(sess: Session, storeId: string): Promise<void> {
  // 设置 User-Agent - 从 browser_profiles 读取
  const db = getDatabase()
  const profile = db.prepare(`
    SELECT user_agent, language, ua_client_hints_json
    FROM browser_profiles
    WHERE store_id = ?
  `).get(storeId) as { user_agent?: string; language?: string; ua_client_hints_json?: string } | undefined
  
  // UA 兜底（2026-10-16 浏览器审查 N-1）：没有档案（存量店/档案被删）也绝不暴露
  // `ShopPilot/x Electron/44` 痕迹——用与本机 Chromium 同版本的干净 Windows UA。
  const userAgent = profile?.user_agent || buildFallbackUserAgent(process.versions.chrome || '')
  const langs = acceptLanguageHeader(profile?.language)
  sess.setUserAgent(userAgent, langs)
  applyUserAgentClientHints(sess, userAgent)
  
  // 设置语言（拼写检查语言需词典支持，非关键，失败忽略）
  if (profile?.language) {
    try {
      sess.setSpellCheckerLanguages([profile.language])
    } catch {
      // 例如 'zh-CN' 不在内置拼写词典中 → 忽略，不影响会话
    }
  }
  
  // 设置代理（如果有绑定）- §4.3 代理必须在首次导航前设置
  const proxyReady = configureProxy(sess, storeId)
  // 扩展加载发生在 `await proxyReady` 之前，期间会让出多个事件循环：先挂一个空 catch，
  // 避免代理失败在这段窗口里被 Node 记成 unhandledRejection（错误仍由后面的 await 抛出）。
  void proxyReady.catch(() => {})

  // 代理 407 认证注入 - §4.3：proxyRules 不内嵌凭据，login 事件运行时注入。
  // login 事件的 `details` 只有 { url, isMainFrame, firstAuthAttempt, responseHeaders }；
  // 是否代理挑战以第 4 个参数 `authInfo.isProxy` 为准（三态，见 proxy-challenge.ts），
  // 统一在 app 级单通道处理（session 级双注册会与 app 竞争，打断 Chromium 认证重放）
  ensureGlobalLoginHandler()
  
  // 配置权限处理 - §27 默认拒绝（request + check 两条路径都要覆盖，见函数内注释）
  applyPermissionHandlers(sess, `store=${storeId}`, storeId)
  // 配置下载处理 - §5.9 下载按店铺归档
  // 同 Cookie 监听：Session 是单例，重复进入这里会在同一个对象上叠加监听 →
  // 一次下载写 N 条 downloads 记录 + N 次 mkdirSync（2026-09-28 审查确认）。
  if (!(sess as any).__downloadHooked) {
    (sess as any).__downloadHooked = true
    // 这批状态只属于当前店铺 session：不同店铺绝不会串文件夹/串挂起队列。
    const videoFolder: { dir: string; expiresAt: number } = { dir: '', expiresAt: 0 }
    let videoFolderAsking = false
    const videoPendingNames = new Map<string, string>()
    const videoReissueNames = new Map<string, string>()
    /** 插件图片的保存目录会话（每批 marker 选定后，这一批图片都落这里）。 */
    const imageFolder: { dir: string; expiresAt: number } = { dir: '', expiresAt: 0 }
    let imageBatchCancelledUntil = 0
    /** 插件 blob 视频的保存目录会话（marker 选定后，这一批视频都落这里）。 */
    const blobVideoFolder: { dir: string; expiresAt: number } = { dir: '', expiresAt: 0 }
    let blobVideoCancelledUntil = 0
    sess.on('will-download', (event, item, webContents) => {
    try {
      const pageUrl = (() => { try { return webContents.getURL() } catch { return undefined } })()
      const suggested = safeDownloadName(item.getFilename())
      const mime = (() => { try { return String(item.getMimeType() || '') } catch { return '' } })()
      /** 视频（2026-11-02 用户要求）：弹系统「另存为」让用户选保存位置，不再自动落盘。 */
      const isVideo = /^video\//i.test(mime) || VIDEO_DOWNLOAD_EXT_RE.test(suggested)

      /** 下载进度/终态的统一接线（非视频图片与普通下载共用）。 */
      const wireDownload = (targetItem: typeof item, downloadId: string, fileName: string) => {
        targetItem.on('updated', (_e2, state) => {
          // 暂停时以 isPaused 为准：否则一暂停就被写成"中断"，「继续」按钮直接消失（2026-11-08）
          if (isItemPaused(targetItem)) {
            updateDownloadState(downloadId, 'paused')
            emitDownloadProgress({
              id: downloadId, storeId, state: 'paused',
              receivedBytes: targetItem.getReceivedBytes(), totalBytes: targetItem.getTotalBytes()
            })
            return
          }
          if (state !== 'progressing') updateDownloadState(downloadId, 'interrupted')
          emitDownloadProgress({
            id: downloadId, storeId,
            state: state === 'progressing' ? 'progressing' : 'interrupted',
            receivedBytes: targetItem.getReceivedBytes(), totalBytes: targetItem.getTotalBytes()
          })
        })

        targetItem.on('done', (_e2, state) => {
          const finalState = state === 'completed' ? 'completed' : state === 'cancelled' ? 'cancelled' : 'interrupted'
          if (finalState === 'completed') {
            updateDownloadState(downloadId, 'completed', targetItem.getReceivedBytes())
          } else {
            updateDownloadState(downloadId, finalState)
          }
          emitDownloadProgress({
            id: downloadId, storeId, state: finalState,
            receivedBytes: targetItem.getReceivedBytes(), totalBytes: targetItem.getTotalBytes()
          })
          if (finalState !== 'completed') {
            logMain('warn', `[download] ${finalState} store=${storeId} file=${fileName}`)
          }
        })
      }

      /**
       * 同步弹文件夹选择框（setSavePath 只能在 will-download 里同步调用）。
       * 测试环境用 SHOPILOT_TEST_IMAGE_SAVE_DIR 跳过原生弹窗，验收才能无人值守跑完。
       */
      const pickImageFolder = (): string => {
        // 测试钩子必须过统一验收门禁（开发态或验收构建）；生产包即使被设置同名环境变量
        // 也不能绕过原生目录对话框自动写盘（2026-11-29 审查）。
        const hooks = acceptanceHooksEnabled()
        // 测试钩子：模拟用户点取消（验收检查“取消后不再下载/不落盘”）
        if (hooks && String(process.env.SHOPILOT_TEST_IMAGE_SAVE_CANCEL || '').trim() === '1') return ''
        const testDir = hooks ? String(process.env.SHOPILOT_TEST_IMAGE_SAVE_DIR || '').trim() : ''
        if (testDir) {
          mkdirSync(testDir, { recursive: true })
          return testDir
        }
        try {
          const parent = BrowserWindow.getFocusedWindow()
          const fallback = join(app.getPath('userData'), 'stores', storeId, 'downloads')
          // 后台页/任务批量触发时不弹模态框：没有可见焦点窗口时直接落默认下载目录，
          // 否则 showOpenDialogSync 会把整个主进程卡住直到有人来关窗口（2026-12-07 审查 P2）。
          if (!parent || parent.isDestroyed() || !parent.isVisible()) {
            mkdirSync(fallback, { recursive: true })
            return fallback
          }
          const options = {
            title: '选择图片保存文件夹（本批图片都会存到这里）',
            defaultPath: imageFolder.dir || fallback,
            properties: ['openDirectory', 'createDirectory'] as Array<'openDirectory' | 'createDirectory'>
          }
          const picked = dialog.showOpenDialogSync(parent, options)
          return picked && picked[0] ? picked[0] : ''
        } catch (error) {
          logMain('warn', `[download] 图片保存文件夹选择失败 store=${storeId}: ${String((error as Error)?.message || error).slice(0, 160)}`)
          return ''
        }
      }

      /** 插件图片落盘到用户选的目录（重名追加序号，与默认下载目录同一规则）。 */
      const savePluginImage = (targetItem: typeof item, originalName: string) => {
        const dir = imageFolder.dir
        mkdirSync(dir, { recursive: true })
        let fileName = originalName
        let target = join(dir, fileName)
        let seq = 1
        while (existsSync(target)) {
          const parsed = parse(originalName)
          fileName = `${parsed.name}(${seq})${parsed.ext}`
          target = join(dir, fileName)
          seq++
        }
        targetItem.setSavePath(target)
        const downloadId = recordDownload(storeId, fileName, target, pageUrl)
        registerDownloadItem(downloadId, targetItem)
        emitDownloadCreated({ id: downloadId, storeId, fileName, filePath: target })
        wireDownload(targetItem, downloadId, fileName)
      }

      /**
       * 插件 blob 视频的文件夹选择（同步）：blob 不能 preventDefault 后 downloadURL 重发，
       * 必须在 will-download 里同步 setSavePath。测试环境用 VIDEO_SAVE_* 跳过原生弹窗。
       */
      const pickBlobVideoFolder = (): string => {
        const hooks = acceptanceHooksEnabled()
        if (hooks && String(process.env.SHOPILOT_TEST_VIDEO_SAVE_CANCEL || '').trim() === '1') return ''
        const testDir = hooks ? String(process.env.SHOPILOT_TEST_VIDEO_SAVE_DIR || '').trim() : ''
        if (testDir) {
          mkdirSync(testDir, { recursive: true })
          return testDir
        }
        try {
          const parent = BrowserWindow.getFocusedWindow()
          const fallback = join(app.getPath('userData'), 'stores', storeId, 'downloads')
          if (!parent || parent.isDestroyed() || !parent.isVisible()) {
            mkdirSync(fallback, { recursive: true })
            return fallback
          }
          const options = {
            title: '选择视频保存文件夹（本批视频都会存到这里）',
            defaultPath: blobVideoFolder.dir || fallback,
            properties: ['openDirectory', 'createDirectory'] as Array<'openDirectory' | 'createDirectory'>
          }
          const picked = dialog.showOpenDialogSync(parent, options)
          return picked && picked[0] ? picked[0] : ''
        } catch (error) {
          logMain('warn', `[download] 视频保存文件夹选择失败 store=${storeId}: ${String((error as Error)?.message || error).slice(0, 160)}`)
          return ''
        }
      }

      const saveBlobVideo = (targetItem: typeof item, originalName: string) => {
        const dir = blobVideoFolder.dir
        mkdirSync(dir, { recursive: true })
        let fileName = originalName
        let target = join(dir, fileName)
        let seq = 1
        while (existsSync(target)) {
          const parsed = parse(originalName)
          fileName = `${parsed.name}(${seq})${parsed.ext}`
          target = join(dir, fileName)
          seq++
        }
        targetItem.setSavePath(target)
        const downloadId = recordDownload(storeId, fileName, target, pageUrl)
        registerDownloadItem(downloadId, targetItem)
        emitDownloadCreated({ id: downloadId, storeId, fileName, filePath: target })
        wireDownload(targetItem, downloadId, fileName)
      }

      /*
       * 商品图片下载器：每批先触发一个 0 字节 marker（文件名固定），主进程在这里同步
       * 弹文件夹选择框；marker 本身 preventDefault 不落盘、不写记录。选定后本批图片都
       * 落进该目录；用户取消则本批后续图片在 IMAGE_CANCEL_WINDOW_MS 内直接丢弃，
       * 不会逐张弹框、也不会偷偷落到默认下载目录。
       */
      if (suggested === IMAGE_SAVE_FOLDER_MARKER) {
        event.preventDefault()
        imageBatchCancelledUntil = 0
        const picked = pickImageFolder()
        if (picked) {
          imageFolder.dir = picked
          imageFolder.expiresAt = Date.now() + IMAGE_FOLDER_SESSION_MS
          notifyImageSaveResult(webContents, 'ok')
          logMain('info', `[download] 图片保存位置已选择 store=${storeId} dir=${picked}`)
        } else {
          imageFolder.dir = ''
          imageBatchCancelledUntil = Date.now() + IMAGE_CANCEL_WINDOW_MS
          notifyImageSaveResult(webContents, 'cancel')
          logMain('info', `[download] 图片保存位置未选择（用户取消），本批图片不下载 store=${storeId}`)
        }
        return
      }

      if (isVideo) {
        /**
         * 插件 blob 视频（罗盘扩展把 mp4 分块拼成 Blob 再触发）不能走下面直链视频的
         * preventDefault + downloadURL 重发：blob URL 离开页面上下文就失效，重发会丢文件。
         * 这里改用同步文件夹框 + setSavePath，保留 blob 不变。
         */
        const itemUrl = (() => { try { return String(item.getURL() || '') } catch { return '' } })()
        if (itemUrl.startsWith('blob:')) {
          if (suggested === VIDEO_SAVE_FOLDER_MARKER) {
            event.preventDefault()
            blobVideoCancelledUntil = 0
            const picked = pickBlobVideoFolder()
            if (picked) {
              blobVideoFolder.dir = picked
              blobVideoFolder.expiresAt = Date.now() + BLOB_VIDEO_FOLDER_SESSION_MS
              notifyVideoSaveResult(webContents, 'ok')
              logMain('info', `[download] 视频保存位置已选择 store=${storeId} dir=${picked}`)
            } else {
              blobVideoFolder.dir = ''
              blobVideoCancelledUntil = Date.now() + BLOB_VIDEO_CANCEL_WINDOW_MS
              notifyVideoSaveResult(webContents, 'cancel')
              logMain('info', `[download] 视频保存位置未选择（用户取消），本批视频不下载 store=${storeId}`)
            }
            return
          }
          const now = Date.now()
          if (now < blobVideoCancelledUntil) {
            event.preventDefault()
            // 2026-11-15 审查：以前这里静默丢弃，页面看不到"为什么没落盘"；每次丢弃都回传 cancel。
            notifyVideoSaveResult(webContents, 'cancel')
            return
          }
          if (!blobVideoFolder.dir || now > blobVideoFolder.expiresAt) {
            // 兼容旧版插件/直接触发 blob：没收到 marker 也必须先问
            const picked = pickBlobVideoFolder()
            if (!picked) {
              blobVideoCancelledUntil = now + BLOB_VIDEO_CANCEL_WINDOW_MS
              notifyVideoSaveResult(webContents, 'cancel')
              event.preventDefault()
              return
            }
            blobVideoFolder.dir = picked
            notifyVideoSaveResult(webContents, 'ok')
          }
          blobVideoFolder.expiresAt = Date.now() + BLOB_VIDEO_FOLDER_SESSION_MS
          saveBlobVideo(item, suggested)
          return
        }

        /**
         * 「一批只问一次」（2026-11-02 用户要求）：
         *   · 一批的第一个视频 → 弹一次**文件夹**选择框；确认后该批全部自动落进所选文件夹；
         *   · 对话框打开期间到达的后续视频 → preventDefault 挂起，确认后经 downloadURL 重发；
         *   · 文件夹会话持续到「最后一个视频后 60 秒」，期内新视频免问直接落盘（窗口随活动顺延）——
         *     批量下载中间隔几十秒也在同一批；超过窗口视为新一批，再问一次。
         *   · 用户取消文件夹框 → 本批全部不下载、不留记录。
         *
         * 为什么重发而不是暂停：setSavePath 只允许在 will-download 回调同步调用（Electron 文档），
         * 异步选完文件夹再设不生效；preventDefault 后用 downloadURL 重发是唯一可靠路径。
         * 重发会丢 `download` 属性的预填文件名，所以用 videoPendingNames 把原始文件名带过去。
         */
        const url = item.getURL()
        const now = Date.now()
        const sessionActive = !!videoFolder.dir && now < videoFolder.expiresAt

        // 会话期内（或重发的批次成员）：直接落进已选文件夹
        const rememberedName = videoReissueNames.get(url)
        if (rememberedName || sessionActive) {
          videoReissueNames.delete(url)
          videoFolder.expiresAt = now + VIDEO_FOLDER_SESSION_MS
          const dir = videoFolder.dir
          mkdirSync(dir, { recursive: true })
          const original = safeDownloadName(rememberedName || suggested)
          let fileName = original
          let target = join(dir, fileName)
          let seq = 1
          while (existsSync(target)) {
            const parsed = parse(original)
            fileName = `${parsed.name}(${seq})${parsed.ext}`
            target = join(dir, fileName)
            seq++
          }
          item.setSavePath(target)
          const downloadId = recordDownload(storeId, fileName, target, pageUrl)
          // 留住句柄，面板上的暂停/继续/取消才有可操控的对象（2026-11-08）
          registerDownloadItem(downloadId, item)
          emitDownloadCreated({ id: downloadId, storeId, fileName, filePath: target })
          item.on('updated', (_e2, state) => {
            // 暂停时以 isPaused 为准：某些版本仍报 progressing，个别场景会报 interrupted。
            // 一律按 state 写就会把"暂停"记成"中断"，界面上的「继续」当场消失（2026-11-08）。
            if (isItemPaused(item)) {
              updateDownloadState(downloadId, 'paused')
              emitDownloadProgress({
                id: downloadId, storeId, state: 'paused',
                receivedBytes: item.getReceivedBytes(), totalBytes: item.getTotalBytes()
              })
              return
            }
            if (state !== 'progressing') updateDownloadState(downloadId, 'interrupted')
            emitDownloadProgress({
              id: downloadId, storeId,
              state: state === 'progressing' ? 'progressing' : 'interrupted',
              receivedBytes: item.getReceivedBytes(), totalBytes: item.getTotalBytes()
            })
          })
          item.on('done', (_e2, state) => {
            const finalState = state === 'completed' ? 'completed' : state === 'cancelled' ? 'cancelled' : 'interrupted'
            if (finalState === 'completed') updateDownloadState(downloadId, 'completed', item.getReceivedBytes())
            else updateDownloadState(downloadId, finalState)
            emitDownloadProgress({
              id: downloadId, storeId, state: finalState,
              receivedBytes: item.getReceivedBytes(), totalBytes: item.getTotalBytes()
            })
            if (finalState !== 'completed') logMain('warn', `[download] ${finalState} store=${storeId} file=${fileName}`)
          })
          return
        }

        // 对话框已开着：本条挂起，等文件夹选定后随批重发
        if (videoFolderAsking) {
          event.preventDefault()
          videoPendingNames.set(url, suggested)
          return
        }

        // 新一批的第一个视频：问一次文件夹
        event.preventDefault()
        videoPendingNames.set(url, suggested)
        videoFolderAsking = true
        void (async () => {
          try {
            const parent = BrowserWindow.getFocusedWindow()
            const fallback = join(app.getPath('userData'), 'stores', storeId, 'downloads')
            if (!parent || parent.isDestroyed() || !parent.isVisible()) {
              // 后台批量视频下载：不弹模态框，直接落默认下载目录（与图片同一策略）。
              mkdirSync(fallback, { recursive: true })
              videoFolder.dir = fallback
              videoFolder.expiresAt = Date.now() + VIDEO_FOLDER_SESSION_MS
              const entries = [...videoPendingNames.entries()]
              videoPendingNames.clear()
              videoFolderAsking = false
              for (const [u, name] of entries) videoReissueNames.set(u, name)
              for (const [u] of entries) sess.downloadURL(u)
              return
            }
            const result = await dialog.showOpenDialog(parent, {
              title: '选择视频保存文件夹（本批视频都会存到这里）',
              defaultPath: videoFolder.dir || fallback,
              properties: ['openDirectory', 'createDirectory']
            })
            if (result.canceled || !result.filePaths?.length) {
              const count = videoPendingNames.size
              videoPendingNames.clear()
              videoFolderAsking = false
              logMain('info', `[download] 视频保存文件夹未选择（用户取消），${count} 个视频未下载`)
              return
            }
            videoFolder.dir = result.filePaths[0]
            videoFolder.expiresAt = Date.now() + VIDEO_FOLDER_SESSION_MS
            // 重发：本条 + 对话框期间到达的后续条目，全部免问落进所选文件夹
            const entries = [...videoPendingNames.entries()]
            videoPendingNames.clear()
            for (const [u, name] of entries) videoReissueNames.set(u, name)
            videoFolderAsking = false
            for (const [u] of entries) sess.downloadURL(u)
          } catch (err) {
            videoPendingNames.clear()
            videoFolderAsking = false
            logMain('error', `[download] 视频文件夹选择失败 store=${storeId}: ${String((err as Error)?.message || err).slice(0, 160)}`)
          }
        })()
        return
      }

      // 商品图片下载器：用户选了目录后，这一批图片都落该目录；窗口过期/旧版插件没发
      // marker 时也补问一次，绝不退回到"偷偷存默认目录"。
      if (isPluginImageDownload(suggested)) {
        const now = Date.now()
        if (now < imageBatchCancelledUntil) {
          event.preventDefault()
          return
        }
        if (!imageFolder.dir || now > imageFolder.expiresAt) {
          const picked = pickImageFolder()
          if (!picked) {
            imageBatchCancelledUntil = now + IMAGE_CANCEL_WINDOW_MS
            notifyImageSaveResult(webContents, 'cancel')
            event.preventDefault()
            return
          }
          imageFolder.dir = picked
          notifyImageSaveResult(webContents, 'ok')
        }
        imageFolder.expiresAt = Date.now() + IMAGE_FOLDER_SESSION_MS
        savePluginImage(item, suggested)
        return
      }

      // 非视频：沿用自动落盘。重名追加序号（文件名**不带店铺前缀**，2026-11-02 用户要求：
      // 下载目录本身就按店铺分目录，前缀在文件名里是冗余信息）。
      //
      // 先做 basename + 字符清洗：`getFilename()` 是平台（Content-Disposition）给的名字，
      // 上游没有"已清洗"的承诺，带 `..\` 或非法字符就会写出下载目录之外或落盘失败。
      // 同时挡掉 Windows 保留名（CON/NUL/COM1…）与尾随点/空格。
      const downloadDir = join(app.getPath('userData'), 'stores', storeId, 'downloads')
      mkdirSync(downloadDir, { recursive: true })
      const original = suggested
      let fileName = original
      let target = join(downloadDir, fileName)
      let seq = 1
      while (existsSync(target)) {
        const parsed = parse(original)
        fileName = `${parsed.name}(${seq})${parsed.ext}`
        target = join(downloadDir, fileName)
        seq++
      }

      item.setSavePath(target)

      const downloadId = recordDownload(storeId, fileName, target, pageUrl)
      // 留住句柄，面板上的暂停/继续/取消才有可操控的对象（2026-11-08）
      registerDownloadItem(downloadId, item)
      // 新下载要让界面立刻看到（此前 BROWSER_DOWNLOAD_CREATED 两侧皆空＝死事件）
      emitDownloadCreated({ id: downloadId, storeId, fileName, filePath: target })
      wireDownload(item, downloadId, fileName)
    } catch (err) {
      // 目录创建/落盘准备失败：**不要**让下载悄悄落到 Chromium 默认目录而应用无记录。
      // 取消它并留日志，用户至少能在下载面板看到一条 cancelled。
      logMain('error', `[download] will-download 处理失败 store=${storeId}: ${String(err)}`)
      try { item.cancel() } catch { /* 已结束 */ }
    }
    })
  }

  // 浏览器扩展（本地解包，实验性）：必须在首次导航前加载；失败只标记扩展，不阻断店铺打开。
  // 不能放在 `await proxyReady` 之后：首次代理配置失败时 configureSession 会 reject，
  // 扩展就永远没机会加载，之后修好代理复用同一 Session 也不会补（2026-12-07 审查 P2）。
  try {
    await applyExtensionsToSession(storeId, sess)
  } catch (error) {
    logMain('warn', `[extensions] 应用扩展失败 store=${storeId}: ${String((error as Error)?.message || error).slice(0, 160)}`)
  }
  await proxyReady
}

/**
 * 配置代理 - §8.1, §4.3
 */
interface LoginDetails {
  url?: string
  isMainFrame?: boolean
  firstAuthAttempt?: boolean
  isProxy?: boolean
  responseHeaders?: Record<string, string[]>
}

/**
 * 最近已处理的挑战 → 时间戳。键包含店铺、Session 和 WebContents：同店工作台与客服
 * 共用 Session，但每个页面的请求挑战必须分别注入凭据，不同店铺也不能互相取消挑战。
 */
const recentChallenges = new Map<string, number>()
function isDuplicateChallenge(storeId: string, sessionKey: string, webContentsId: string, url: string | undefined): boolean {
  if (!url) return false
  const key = `${storeId}\u0000${sessionKey}\u0000${webContentsId}\u0000${url}`
  const now = Date.now()
  const last = recentChallenges.get(key)
  if (last && now - last < 1000) return true
  recentChallenges.set(key, now)
  if (recentChallenges.size > 200) {
    for (const [k, v] of recentChallenges) if (now - v > 5000) recentChallenges.delete(k)
  }
  return false
}

function looksLikeProxyChallenge(details: LoginDetails): boolean {
  return isProxyAuthChallenge(details)
}

/** 为一个店铺处理认证挑战：代理挑战 → 注入绑定代理凭据；否则取消 */
function handleLoginChallenge(storeId: string, details: LoginDetails, callback: (u?: string, p?: string) => void): void {
  // 走统一日志（logMain）：URL 查询参数值与 user= 的值在写入前被值级脱敏，不再直接写标准输出
  logMain('info', `[login] proxy challenge store=${storeId} isProxy=${looksLikeProxyChallenge(details)} first=${details.firstAuthAttempt} url=${details.url}`)
  if (!looksLikeProxyChallenge(details)) {
    callback() // 页面 HTTP Basic：取消，不弹窗不注入
    return
  }
  if (details.firstAuthAttempt === false) {
    callback() // 已注入过一次仍被拒 → 取消，避免凭据循环
    return
  }
  try {
    const db = getDatabase()
    const binding = db.prepare(
      "SELECT proxy_id FROM store_proxies WHERE store_id = ? AND mode != 'direct'"
    ).get(storeId) as any
    const cred = binding?.proxy_id ? getProxyCredentials(binding.proxy_id) : null
    logMain('info', `[login] proxy credential resolved store=${storeId} proxy=${String(binding?.proxy_id || '')} found=${!!cred} user=${cred?.username || ''}`)
    if (cred && cred.username) {
      lastProxyAuth.set(storeId, { at: Date.now(), username: cred.username, proxyId: binding.proxy_id })
      callback(cred.username, cred.password)
    } else {
      callback() // 无凭据 → 取消认证（请求将 407 失败，不弹系统框）
    }
  } catch (err) {
    logMain('error', `[login] 代理凭据注入失败 store=${storeId}: ${String(err)}`)
    callback()
  }
}

/**
 * app 级 login 兜底：session 级未挂到监听（或 webContents 反查失败）时按 partition / 实例匹配店铺。
 */
let loginHooked = false
function resolveStoreIdFromWebContents(wc: any): string | null {
  if (!wc) return null
  // 会话对象身份比对（Electron 同一 partition 返回同一 Session 单例，比 partition 字符串读取更可靠）
  const wcSession = wc.session
  if (wcSession) {
    for (const [id, s] of activeSessions) {
      if (s === wcSession) return id
    }
    // 客服与工作台可能引用同一个 Session；保留店铺身份回退。
    for (const [id, s] of customerServiceSessions) {
      if (s === wcSession) return id
    }
  }
  // 回退：读共享的 per-store partition 字符串。
  const partition = wcSession?.partition || ''
  if (partition.startsWith('persist:store_')) return partition.slice('persist:store_'.length)
  return null
}

function ensureGlobalLoginHandler(): void {
  if (loginHooked) return
  loginHooked = true
  ;(app as any).on('login', (
    event: { preventDefault: () => void },
    webContents: any,
    details: LoginDetails,
    authInfo: { isProxy?: boolean } | undefined,
    callback: (username?: string, password?: string) => void
  ) => {
    event.preventDefault()
    const storeId = resolveStoreIdFromWebContents(webContents)
    const loginDetails: LoginDetails = {
      ...details,
      // 保留三态：undefined（旧 Electron/拿不到）才允许回退响应头启发式；
      // 明确 false 时绝不能再被 `=== true || ...` 抹掉（2026-12-07 审查 P1）。
      isProxy: typeof authInfo?.isProxy === 'boolean'
        ? authInfo.isProxy
        : (typeof details?.isProxy === 'boolean' ? details.isProxy : undefined)
    }
    logMain('info', `[login] app-level challenge resolved store=${String(storeId || '')} proxy=${looksLikeProxyChallenge(loginDetails)} url=${details.url}`)
    if (!storeId) { callback(); return }
    const sessionKey = String(webContents?.session?.partition || '<unknown-session>')
    const webContentsId = String(webContents?.id ?? '<unknown-webcontents>')
    if (isDuplicateChallenge(storeId, sessionKey, webContentsId, details.url)) {
      logMain('info', `[login] 1s 内重复挑战，直接取消 store=${storeId}`)
      callback()
      return
    }
    handleLoginChallenge(storeId, loginDetails, callback)
  })
}

async function configureProxy(sess: Session, storeId: string): Promise<void> {
  const db = getDatabase()
  
  // 查询店铺绑定的代理
  const binding = db.prepare(`
    SELECT sp.mode, p.type, p.host, p.port, p.username_ref, p.password_ref
    FROM store_proxies sp
    LEFT JOIN proxies p ON sp.proxy_id = p.id
    WHERE sp.store_id = ?
  `).get(storeId) as { mode: string; type?: string; host?: string; port?: number; username_ref?: string; password_ref?: string } | undefined
  
  try {
    if (!binding || binding.mode === 'direct' || !binding.host || !binding.port) {
      // 直连模式；代理被删除后也必须显式回落直连。
      await sess.setProxy({ mode: 'direct' })
      return
    }

    // 构建代理规则 - §4.3 不内嵌凭据（407 由 login 事件注入）
    const proxyRules = `${binding.type}://${formatProxyHost(binding.host)}:${binding.port}`
    await sess.setProxy({ mode: 'fixed_servers', proxyRules })
  } catch (err) {
    logMain('error', `[proxy] setProxy 失败 store=${storeId}: ${String(err)}`)
    throw err
  }
}

/**
 * 重新应用代理配置（proxy:bind / proxy:update 后调用；session 已创建时）
 */
export async function reconfigureProxy(storeId: string): Promise<void> {
  const updates: Array<Promise<void>> = []
  const reconfigure = (sess: Session | undefined, readyMap: Map<string, Promise<void>>): void => {
    if (!sess) return
    // 串行化首次配置与后续绑定/修改，避免旧代理配置覆盖新配置。
    const previous = readyMap.get(storeId) || Promise.resolve()
    const next = previous.catch(() => {}).then(() => configureProxy(sess, storeId))
    readyMap.set(storeId, next)
    updates.push(next)
  }
  const storeSession = activeSessions.get(storeId)
  const customerServiceSession = customerServiceSessions.get(storeId)
  reconfigure(storeSession || customerServiceSession, storeSession ? sessionReady : customerServiceSessionReady)
  await Promise.all(updates)
}

/**
 * 清理店铺 session - §8.4
 */
export async function clearStoreData(
  storeId: string,
  types: string[],
  origin?: string
): Promise<void> {
  const sess = getStoreSession(storeId)
  
  const options: any = {}
  
  if (origin) {
    options.origins = [origin]
  }
  
  // 映射清理类型
  const storages: string[] = []
  if (types.includes('cookies')) {
    storages.push('cookies')
  }
  if (types.includes('cache')) {
    storages.push('cachestorage')
  }
  if (types.includes('localStorage')) {
    storages.push('localstorage', 'indexeddb')
  }
  
  if (storages.length > 0) {
    options.storages = storages
    if (types.includes('cookies')) {
      if (origin) {
        // Preserve unrelated legacy customer-service cookies before clearing one origin.
        await restoreStoreSession(storeId)
        await restoreCustomerServiceSession(storeId)
      }
      await cancelStoreSessionRestore(storeId)
      await cancelCustomerServiceSessionRestore(storeId)
    }
    await sess.clearStorageData(options)
    if (types.includes('cookies')) await clearLegacyCustomerServiceCookies(storeId)
  }
  // 清了 Cookie 就必须同时丢掉会话快照，否则下次启动会把刚清掉的登录态又灌回来
  // （用户会以为"清数据没生效"）。
  //
  // 按域清理也要重拍整份共享快照，避免已经清掉的域从旧快照或旧版客服快照回灌。
  if (types.includes('cookies')) {
    clearStoreSessionSnapshot(storeId)
    void snapshotStoreSession(storeId).catch(() => { /* 快照失败不阻塞清理 */ })
  }
  
  // 下载记录清理 - §5.9
  if (types.includes('downloads')) {
    const db = getDatabase()
    db.prepare('DELETE FROM downloads WHERE store_id = ?').run(storeId)
  }

  // §10.2 / §27：数据清理必须写审计
  writeAudit('browser.clearData', 'success', { storeId })
}

/**
 * 关闭店铺 session
 *
 * 关闭前**先快照会话级 Cookie**（异步、不阻塞）：微信小店的登录 Cookie 全是会话级，
 * Chromium 默认不落盘——不在这里存一份，关掉店铺窗口/退出应用后就得重新扫码。
 */
export interface CloseStoreSessionOptions {
  /** 删除店铺时关闭流程不应再异步写回旧 Cookie 快照。 */
  persist?: boolean
}

export function closeStoreSession(storeId: string, options: CloseStoreSessionOptions = {}): void {
  const storeSession = activeSessions.get(storeId)
  if (storeSession) {
    if (options.persist !== false) {
      void snapshotStoreSession(storeId, storeSession).catch(() => { /* 快照失败不阻塞关闭 */ })
    }
    activeSessions.delete(storeId)
    sessionReady.delete(storeId)
  }
  if (!customerServiceSessions.has(storeId)) forgetExtensionSession(storeId)
  untrackStoreSession(storeId)
}

/**
 * 关闭客服 Session 的内存登记。
 * 普通切换/关闭经营工作台不会调用它，保证客服页面和登录态持续存活；
 * 只有彻底删除店铺时才由 ShopSessionManager 以 persist:false 调用。
 */
export function closeCustomerServiceSession(storeId: string, options: CloseStoreSessionOptions = {}): void {
  const customerSession = customerServiceSessions.get(storeId)
  // 关闭/删除店铺时立即使惰性恢复失效；函数保持同步是为了兼容现有删除流程，
  // 但取消动作的 generation 在这里同步递增，后续 Cookie 不会继续从旧快照回灌。
  const restoreCancelled = cancelCustomerServiceSessionRestore(storeId).catch(() => {})
  if (customerSession) {
    if (options.persist !== false) {
      // 快照必须等已经开始的旧快照恢复完全停下再读取；否则软删除/关闭时
      // 可能把“恢复了一半”的 Cookie 写入新快照，恢复店铺后出现随机登录态。
      void restoreCancelled
        .then(() => snapshotCustomerServiceSession(storeId, customerSession))
        .catch(() => { /* 快照失败不阻塞关闭 */ })
    }
    customerServiceSessions.delete(storeId)
    customerServiceSessionReady.delete(storeId)
  }
  if (!activeSessions.has(storeId)) forgetExtensionSession(storeId)
  untrackCustomerServiceSession(storeId)
  for (const listener of customerServiceSessionClosedListeners) {
    try { listener(storeId) } catch { /* 依赖运行时的清理失败不能阻塞店铺删除 */ }
  }
}

/**
 * 获取所有活动的 session
 */
export function getActiveSessions(): Map<string, Session> {
  return activeSessions
}

// ---------------------------------------------------------------- 分区占用与清理（2026-10-16 浏览器审查 S-1）

export interface StorePartitionUsage {
  storeId: string
  storeName: string
  /** 分区目录字节数（0 = 目录不存在/尚未创建） */
  bytes: number
  /** 统计时跳过的不可读条目数（如实计数） */
  skipped: number
}

/** 各店分区磁盘占用（只读统计；目录遍历在 partition-usage.ts，可单测）。 */
export function listStorePartitionUsage(): StorePartitionUsage[] {
  const userData = app.getPath('userData')
  return listStores().map(store => {
    const dirName = partitionDirName(getStorePartition(store.id))
    if (!dirName) return { storeId: store.id, storeName: store.name, bytes: 0, skipped: 0 }
    const { bytes, skipped } = sumDirectorySize(join(userData, 'Partitions', dirName))
    return { storeId: store.id, storeName: store.name, bytes, skipped }
  })
}

/**
 * 清理店铺分区腾空间，**保留 Cookie（登录态不动）**：
 * `clearCache`（HTTP 缓存）+ `clearStorageData`（localstorage/indexdb/websql/
 * serviceworkers/cachestorage/shadercache/filesystem，显式排除 cookies）。
 * 返回实际执行了的清理项（界面如实回显）。
 */
export async function cleanStorePartition(storeId: string): Promise<{ cleared: string[] }> {
  const store = getStore(storeId)
  if (!store) throw new Error('STORE_NOT_FOUND')
  const sess = getStoreSession(storeId)
  const cleared: string[] = []
  await sess.clearCache()
  cleared.push('HTTP 缓存')
  await sess.clearStorageData({
    storages: ['localstorage', 'indexdb', 'serviceworkers', 'cachestorage', 'shadercache', 'filesystem']
  })
  cleared.push('站点存储（localStorage/IndexedDB 等，Cookie 与登录态保留）')
  logMain('info', `[partition] 分区清理完成 store=${storeId.slice(0, 8)} 项=${cleared.length}（登录态保留）`)
  return { cleared }
}

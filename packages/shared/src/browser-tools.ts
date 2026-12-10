/**
 * 内嵌浏览器的「工具类」口径：下载状态判定、查找命中计数。
 *
 * 三端同源：主进程（download-manager）、渲染层（查找条 / 下载行）
 * 与单测都从这里取，避免各写一套的漂移。
 *
 * 约束：不依赖 electron / vue / DOM，纯函数，可在 node 环境直接跑。
 */

/* ------------------------------- 下载 ------------------------------- */

/** 仍在进行（含暂停）的下载状态：这些状态不能触发店铺冷休眠回收。 */
export const ACTIVE_DOWNLOAD_STATES = ['progressing', 'in_progress', 'paused'] as const

/** 终态：到了这里才允许释放 DownloadItem 引用与"店铺有下载"的占用计数。 */
export const TERMINAL_DOWNLOAD_STATES = ['completed', 'cancelled', 'interrupted'] as const

export function isDownloadActiveState(state: unknown): boolean {
  return (ACTIVE_DOWNLOAD_STATES as readonly string[]).includes(String(state))
}

export function isTerminalDownloadState(state: unknown): boolean {
  return (TERMINAL_DOWNLOAD_STATES as readonly string[]).includes(String(state))
}

/** 下载行文案（主进程状态值 → 中文）；未知状态原样显示，不编造"已完成"。 */
export function downloadStateLabel(state: unknown): string {
  const labels: Record<string, string> = {
    completed: '已完成',
    in_progress: '下载中',
    progressing: '下载中',
    paused: '已暂停',
    cancelled: '已取消',
    interrupted: '中断'
  }
  const key = String(state ?? '')
  return labels[key] || key || '未知状态'
}

/** 是否该在这条下载上显示「暂停/继续/取消」：只有还在跑（含暂停）的才有意义。 */
export function canControlDownload(state: unknown): boolean {
  return isDownloadActiveState(state)
}

/* ------------------------------- 浏览历史 ------------------------------- */

/**
 * 浏览历史的时间文案（列表用）。
 *
 * 口径与 Chrome 接近：今天只给时间、昨天写"昨天"、更早给日期；不显示"3 秒前"这类噪声。
 * 纯函数，便于单测钉住边界（同一分钟/昨天零点/跨年）。
 */
export function formatHistoryTime(visitedAt: number, now: number = Date.now()): string {
  const at = new Date(Number(visitedAt) || 0)
  const current = new Date(now)
  const pad = (value: number): string => String(value).padStart(2, '0')
  const clock = pad(at.getHours()) + ':' + pad(at.getMinutes())
  const sameDay = at.getFullYear() === current.getFullYear() && at.getMonth() === current.getMonth() && at.getDate() === current.getDate()
  if (sameDay) return clock
  const yesterday = new Date(current.getFullYear(), current.getMonth(), current.getDate() - 1)
  const isYesterday = at.getFullYear() === yesterday.getFullYear() && at.getMonth() === yesterday.getMonth() && at.getDate() === yesterday.getDate()
  if (isYesterday) return '昨天 ' + clock
  const date = at.getFullYear() === current.getFullYear()
    ? pad(at.getMonth() + 1) + '-' + pad(at.getDate())
    : at.getFullYear() + '-' + pad(at.getMonth() + 1) + '-' + pad(at.getDate())
  return date + ' ' + clock
}

/* ------------------------------- 打印 ------------------------------- */

/** Windows 文件名里不允许的可见字符（控制字符单独按码点过滤，见 sanitizeFileStem） */
const ILLEGAL_FILE_CHARS = '\\/:*?"<>|'

/**
 * 把页面标题净化成可用的文件名主干。
 *
 * 不用正则处理控制字符：`no-control-regex` 会拦下字面量写法，而这里**确实**要过滤 U+0000–U+001F
 * （第三方页面的 `<title>` 可以带任意字节）。按码点逐字符判断反而更直白，也不会误伤中文/emoji。
 */
function sanitizeFileStem(value: unknown): string {
  const out: string[] = []
  for (const ch of String(value ?? '')) {
    const code = ch.codePointAt(0) || 0
    out.push(code < 0x20 ? ' ' : (ILLEGAL_FILE_CHARS.includes(ch) ? ' ' : ch))
  }
  return out.join('')
}

/**
 * 另存为 PDF 的默认文件名（不含目录）。
 *
 * 为什么要收敛成纯函数：标签页标题来自**第三方页面**（`<title>` 可以是任意文本），
 * 直接拼进保存路径会带出 Windows 非法字符、控制字符与结尾点/空格，保存对话框会静默截断
 * 或用奇怪的默认名。规则与 download-manager 的文件名净化同源：替换非法字符、去掉尾部的
 * 点与空格、空标题退化为「页面」、主干限长 80（加日期与后缀仍远小于 120）。
 */
export function pdfFileName(title: unknown, now: number = Date.now()): string {
  const raw = sanitizeFileStem(title).replace(/\s+/g, ' ').trim()
  const stem = (raw.replace(/[. ]+$/g, '').slice(0, 80) || '页面')
  const date = new Date(now)
  const stamp = [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-')
  return stem + '-' + stamp + '.pdf'
}

/* --------------------------- 商品图片下载器 --------------------------- */

/**
 * 商品图片下载器（浏览器插件）的文件名：`<商品标题>_主图_01.jpg` / `_详情图_01.jpg`。
 * 主进程靠这个识别“插件图片下载”，在 will-download 里先问保存文件夹。
 */
export const PLUGIN_IMAGE_DOWNLOAD_PATTERN =
  /_(主图|详情图)_\d{2}(\(\d+\))?\.(?:jpe?g|png|webp|gif|heic|avif)$/i

/**
 * 插件每批下载前先触发一个 0 字节标记下载；主进程拦截它、同步弹文件夹选择框，
 * 不落盘、不写下载记录。这样“每次点击下载”都会问一次，而不是靠时间窗口猜批次。
 */
export const IMAGE_SAVE_FOLDER_MARKER = '__shopilot_pick_folder__.txt'

export function isPluginImageDownload(fileName: unknown): boolean {
  return PLUGIN_IMAGE_DOWNLOAD_PATTERN.test(String(fileName || ''))
}

/* ------------------------------ 多店保活 ------------------------------ */

/**
 * 后台温缓存店铺数上限。
 * 内存审计口径：每个常驻店铺 guest 约 150MB（仓库自测值），所以默认只留 1 家；
 * 想同时盯两家活动/对账时调大，代价是常驻内存线性上涨。
 */
export const WARM_STORE_LIMITS = {
  min: 1,
  max: 4,
  defaultValue: 1,
  estimatedMbPerStore: 150
} as const

export function clampWarmStoreLimit(value: unknown): number {
  if (value === null || value === undefined || String(value).trim() === '') return WARM_STORE_LIMITS.defaultValue
  const n = Math.floor(Number(value))
  if (!Number.isFinite(n)) return WARM_STORE_LIMITS.defaultValue
  return Math.min(WARM_STORE_LIMITS.max, Math.max(WARM_STORE_LIMITS.min, n))
}

/** 设置页文案：`2 家 · 约 300MB` */
export function warmStoreLimitLabel(value: unknown): string {
  const n = clampWarmStoreLimit(value)
  return `${n} 家 · 约 ${n * WARM_STORE_LIMITS.estimatedMbPerStore}MB`
}

/* ---------------------------- 同店标签页保活 ---------------------------- */

/**
 * 同一店铺内最多保活几个标签页（**含当前活动页**）。
 *
 * 为什么按店铺而不是全局：只有"当前显示的店铺"会额外挂后台标签，切走店铺时多余标签
 * 会卸载；按店上限既能让同店切标签不重载，又不会让 N 家店 × M 个标签线性吃内存。
 * 每店默认 3 个（活动 + 2 个最近用过的后台页），每多一个约多占 110MB。
 */
export const TAB_KEEP_ALIVE_LIMITS = {
  min: 1,
  max: 6,
  defaultValue: 3,
  estimatedMbPerTab: 110
} as const

export function clampTabKeepAliveLimit(value: unknown): number {
  if (value === null || value === undefined || String(value).trim() === '') return TAB_KEEP_ALIVE_LIMITS.defaultValue
  const n = Math.floor(Number(value))
  if (!Number.isFinite(n)) return TAB_KEEP_ALIVE_LIMITS.defaultValue
  return Math.min(TAB_KEEP_ALIVE_LIMITS.max, Math.max(TAB_KEEP_ALIVE_LIMITS.min, n))
}

/** 设置页文案：`3 个/店 · 约 330MB` */
export function tabKeepAliveLimitLabel(value: unknown): string {
  const n = clampTabKeepAliveLimit(value)
  return `${n} 个/店 · 约 ${n * TAB_KEEP_ALIVE_LIMITS.estimatedMbPerTab}MB`
}

/* ------------------------------- 查找 ------------------------------- */

/**
 * 查找命中计数：`3/12`。
 * 没命中（含还没开始查）统一 `0/0`——界面上「0/0」比空白更明确地表示"这条路径走过了"。
 */
export function formatFindProgress(matches: unknown, active: unknown): string {
  const total = Number(matches)
  if (!Number.isFinite(total) || total <= 0) return '0/0'
  const current = Number(active)
  if (!Number.isFinite(current) || current <= 0) return `0/${Math.floor(total)}`
  return `${Math.floor(current)}/${Math.floor(total)}`
}

/* ---------------------------- 站点连接与权限 ---------------------------- */

/**
 * 连接安全等级。
 *
 * 只有 https 算"加密"；http 是明文（会被中间设备读到/改写）；file/about/应用内部页不走网络，
 * 既不该显示成"安全"也不该吓唬成"危险"——它们属于"不适用"。
 */
export type BrowserConnectionKind = 'secure' | 'insecure' | 'local' | 'internal' | 'unknown'

export interface BrowserConnectionInfo {
  kind: BrowserConnectionKind
  /** 徽标主文案（弹层里加粗那一行） */
  label: string
  /** 第二行解释：只讲协议事实，不编造机构名/证书主体 */
  detail: string
  /** 是否加密传输（仅 https 为 true） */
  secure: boolean
  /** http/https 的 origin；其它协议为 null（权限记录与数据清理都按 origin 作用，不能瞎猜） */
  origin: string | null
}

/**
 * 把当前地址翻译成"这段连接安不安全"。
 *
 * 为什么单独抽出来：站点安全面板、地址栏徽标与单测要同一份口径；
 * 面板里如果各写一套协议判断，很容易出现"地址栏说加密、面板说明文"的自相矛盾。
 */
export function describeBrowserConnection(rawUrl: unknown): BrowserConnectionInfo {
  const text = String(rawUrl ?? '').trim()
  if (!text || text === 'about:blank') {
    return { kind: 'unknown', label: '空白页', detail: '还没有打开任何站点', secure: false, origin: null }
  }

  let parsed: URL
  try {
    parsed = new URL(text)
  } catch {
    return { kind: 'unknown', label: '无法识别的地址', detail: '地址不是一个完整的 URL', secure: false, origin: null }
  }

  if (parsed.protocol === 'https:') {
    return { kind: 'secure', label: '加密连接', detail: '此站点的连接已加密（HTTPS）', secure: true, origin: parsed.origin }
  }
  if (parsed.protocol === 'http:') {
    return { kind: 'insecure', label: '明文连接', detail: '此站点未加密，内容可能被窃听或篡改', secure: false, origin: parsed.origin }
  }
  if (parsed.protocol === 'file:') {
    return { kind: 'local', label: '本地文件', detail: '读取的是本机文件，不经过网络', secure: false, origin: null }
  }
  // about: / shopilot: / chrome: 等都是本应用自己的页面，没有第三方站点可谈
  if (parsed.protocol === 'about:' || parsed.protocol === 'chrome:' || parsed.protocol === 'shopilot:') {
    return { kind: 'internal', label: '应用内部页', detail: '不是远程站点，不涉及网络传输', secure: false, origin: null }
  }
  return { kind: 'unknown', label: '其它协议', detail: parsed.protocol + ' 不参与站点权限与数据清理', secure: false, origin: null }
}

/**
 * 已记住权限的中文名（站点安全面板的列表行）。
 *
 * 与主进程 permissionLabel 的差别：这里拿不到 mediaTypes —— 存下来的是一条 media 决策，
 * 同时覆盖摄像头与麦克风，所以写成"摄像头/麦克风"，而不是按上次请求的具体设备说成"摄像头"。
 */
export function sitePermissionLabel(permission: unknown): string {
  const key = String(permission ?? '')
  if (key === 'media') return '摄像头/麦克风'
  if (key === 'notifications') return '桌面通知'
  if (key === 'geolocation') return '位置信息'
  if (key === 'clipboard-sanitized-write') return '剪贴板写入'
  if (key === 'fullscreen') return '全屏'
  // 未知权限原样返回：编一个中文名会让人以为应用认识它、并且管得住它
  return key || '未知权限'
}

/** 权限决策的中文名：allow/block 之外的脏值一律按"阻止"（安全默认） */
export function sitePermissionDecisionLabel(decision: unknown): string {
  return String(decision) === 'allow' ? '允许' : '阻止'
}

/* ------------------------------- PDF ------------------------------- */

/** 文件名是否 PDF（大小写不敏感；只看扩展名，不做内容嗅探） */
export function isPdfFileName(name: unknown): boolean {
  return /\.pdf$/i.test(String(name ?? '').trim())
}

/**
 * 是否"本地 PDF 文件"的 file:// 地址。
 *
 * 为什么单独给一个判据：应用的导航白名单只放行 http/https/about，本地 PDF 预览是唯一
 * 需要 file: 的入口，因此那条例外必须窄到"就是 .pdf 文件"，而不是"任何 file: 都行"。
 */
/**
 * base64 → 字节。PDF 预览走 IPC 传 base64（结构化克隆对二进制不友好），
 * 这里收掉 data: 前缀并容忍脏值：坏数据返回空数组，让渲染层报"文件读不出来"而不是抛栈。
 */

/* ---------------------------- 下载全局视图 ---------------------------- */

/**
 * 下载状态分组：面板筛选、进行中计数与"能否查杀"共用这一处口径。
 *
 * failed 同时包含 cancelled / interrupted / 未知脏值：它们对用户的含义一致——"没有拿到文件"。
 */
export type DownloadStateGroup = 'active' | 'done' | 'failed'

export function downloadStateGroup(state: unknown): DownloadStateGroup {
  const key = String(state ?? '')
  if (isDownloadActiveState(key)) return 'active'
  if (key === 'completed') return 'done'
  return 'failed'
}

/** 各分组对应的数据库状态值（SQL IN 用；与 downloadStateGroup 必须一致） */
export const DOWNLOAD_STATE_GROUPS: Record<DownloadStateGroup, readonly string[]> = {
  active: ACTIVE_DOWNLOAD_STATES,
  done: ['completed'],
  failed: ['cancelled', 'interrupted']
}

export function downloadStateGroupLabel(group: unknown): string {
  if (group === 'active') return '进行中'
  if (group === 'done') return '已完成'
  if (group === 'failed') return '未完成'
  return '全部'
}

/** 文件大小文案：未知（null/负数/非数）统一「—」，不要显示 0 B 骗人 */
export function formatFileSize(bytes: unknown): string {
  // null/undefined/'' 是"没有大小"，不是 0 字节：Number(null) 会得到 0，不先挡掉就会显示 0 B
  if (bytes === null || bytes === undefined || bytes === '') return '—'
  const value = Number(bytes)
  if (!Number.isFinite(value) || value < 0) return '—'
  if (value < 1024) return `${Math.round(value)} B`
  if (value < 1048576) return `${(value / 1024).toFixed(1)} KB`
  if (value < 1073741824) return `${(value / 1048576).toFixed(1)} MB`
  return `${(value / 1073741824).toFixed(2)} GB`
}
export function decodeBase64ToBytes(data: unknown): Uint8Array {
  const raw = String(data ?? '').trim()
  if (!raw) return new Uint8Array(0)
  const payload = raw.startsWith('data:') ? raw.slice(raw.indexOf(',') + 1) : raw
  try {
    const binary = atob(payload)
    const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
    return bytes
  } catch { return new Uint8Array(0) }
}
export function isLocalPdfUrl(url: unknown): boolean {
  const raw = String(url ?? '').trim()
  if (!raw) return false
  try {
    const parsed = new URL(raw)
    if (parsed.protocol !== 'file:') return false
    let path = parsed.pathname
    try { path = decodeURIComponent(path) } catch { /* 保留原样，交给扩展名判断 */ }
    return isPdfFileName(path)
  } catch { return false }
}

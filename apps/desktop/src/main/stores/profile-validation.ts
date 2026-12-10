/**
 * 环境配置的纯校验（不依赖 electron，便于单测）。
 *
 * 渲染层表单已经拦了一道，但 `profile:update` 是 IPC 入口，任何渲染层/自动化调用
 * 都可以绕过表单。旧实现主进程只校验 UA 与 timezone，语言、分辨率、核数、色深、
 * WebGL 字符串可以写入任意值（负数/NaN/逗号分隔的语言都会进 Chromium Session 与
 * 页面注入），2026-12-07 审查要求在这里收口。
 */

export function containsControlCharacter(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i)
    if (code < 0x20 || code === 0x7f) return true
  }
  return false
}

/**
 * 非 Google Chrome 的 Chromium 派生浏览器（UA 里同样带 `Chrome/<版本>`）。
 * 引擎是 Chromium/Electron，无法真实模拟它们的 UA-CH brands 与专有特性。
 *
 * 这份名单被 **校验**（profile-validation）与 **注入**（fingerprint-injector）
 * 共用：两处各写一份正则，迟早会出现“校验放行、注入拒绝”的自相矛盾。
 */
export function isNonChromeBrowserUa(ua: string): boolean {
  // 名单必须覆盖"UA 里同样带 Chrome/<版本> 与 Safari/<版本>、但 UA-CH brands 不是
  // Google Chrome"的 Chromium 派生浏览器：只挡 Edge/Opera/iOS 会漏掉 Vivaldi、
  // Yandex、三星、UC、Whale、Electron 等，校验放行后注入层却伪造 Google Chrome
  // 的 brands / 高熵值——一次 UA-CH 比对就能看出自相矛盾（2026-12-08 审查补充）。
  return /(?:Edg|EdgA|EdgiOS|OPR|OPT|CriOS|FxiOS|Brave|Vivaldi|YaBrowser|SamsungBrowser|UCBrowser|Whale|Electron|DuckDuckGo|Qwant|Maxthon)\//i.test(ua)
}

/**
 * 只接受桌面 Chrome/Chromium UA。
 *
 * 引擎就是 Chromium/Electron；报 Edge/Opera/iOS Chrome 的同时，UA-CH brands、
 * 特性检测与 TLS 行为都对不上（例如 Edge UA 却报 `Google Chrome` 品牌），
 * 一句比对就能看出被改写（2026-12-07 审查 P2）。
 */
export function isValidProfileUserAgent(value: unknown): value is string {
  if (typeof value !== 'string' || containsControlCharacter(value)) return false
  const ua = value.trim()
  if (ua.length < 16 || ua.length > 512 || !/^Mozilla\/5\.0 \([^)]{1,240}\)/.test(ua)) return false
  if (isNonChromeBrowserUa(ua)) return false
  return /Chrome\/\d+\.\d+\.\d+\.\d+/.test(ua) && /Safari\/\d+(?:\.\d+)+/.test(ua)
}

export function isValidIanaTimezone(value: unknown): value is string {
  if (typeof value !== 'string' || containsControlCharacter(value)) return false
  const timezone = value.trim()
  if (!timezone || timezone.length > 100) return false
  // Intl 负责真实 IANA 解析；UTC/GMT 是 Chromium/Intl 的合法别名但不在
  // supportedValuesOf 列表中，单独放行这两个标准值。
  try { new Intl.DateTimeFormat('en-US', { timeZone: timezone }).format() } catch { return false }
  if (timezone === 'UTC' || timezone === 'GMT') return true
  try {
    const supported = (Intl as typeof Intl & { supportedValuesOf?: (key: string) => string[] }).supportedValuesOf
    return typeof supported === 'function' && supported('timeZone').includes(timezone)
  } catch { return false }
}

/** BCP-47 的保守子集：拒绝逗号/分号/空格/下划线等会污染 Accept-Language 的字符。 */
export function isValidLanguageTag(value: unknown): value is string {
  if (typeof value !== 'string' || containsControlCharacter(value)) return false
  const tag = value.trim()
  return tag.length > 0 && tag.length <= 32 && /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/.test(tag)
}

function boundedInt(value: unknown, min: number, max: number): boolean {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max
}

function plainText(value: unknown, max: number): boolean {
  return typeof value === 'string' && !containsControlCharacter(value) && value.trim().length > 0 && value.length <= max
}

/** 返回中文错误原因；null 表示通过。字段缺省（undefined）不校验。 */
export function profilePatchProblem(patch: Record<string, unknown>): string | null {
  if (patch.userAgent !== undefined && !isValidProfileUserAgent(patch.userAgent)) return 'userAgent 格式不合法（仅支持桌面 Chrome/Chromium）'
  if (patch.language !== undefined && !isValidLanguageTag(patch.language)) return '语言格式应类似 zh-CN 或 en-US'
  if (patch.timezone !== undefined && !isValidIanaTimezone(patch.timezone)) return 'timezone 必须是有效的 IANA 时区'
  if (patch.screenWidth !== undefined && !boundedInt(patch.screenWidth, 1, 16384)) return '屏幕宽度需为 1–16384 的整数'
  if (patch.screenHeight !== undefined && !boundedInt(patch.screenHeight, 1, 16384)) return '屏幕高度需为 1–16384 的整数'
  if (patch.colorDepth !== undefined && !boundedInt(patch.colorDepth, 1, 64)) return '颜色深度需为 1–64 的整数'
  if (patch.hardwareConcurrency !== undefined && !boundedInt(patch.hardwareConcurrency, 1, 256)) return 'CPU 核数需为 1–256 的整数'
  if (patch.webglVendor !== undefined && !plainText(patch.webglVendor, 256)) return 'WebGL Vendor 不能为空且不超过 256 个字符'
  if (patch.webglRenderer !== undefined && !plainText(patch.webglRenderer, 512)) return 'WebGL Renderer 不能为空且不超过 512 个字符'
  return null
}

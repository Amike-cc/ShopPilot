/**
 * 店铺浏览器环境的表单模型与校验（添加店铺 / 编辑店铺共用）。
 *
 * 环境字段最终仍由主进程 profile:update / proxy:bind 校验与落库；这里只做：
 *   · 空值 = 自动生成（创建）或保持不变（编辑），不把空串发给主进程；
 *   · 数字字段先在界面拦住明显越界，避免提交后才报"参数不合法"；
 *   · 时区用 Intl 先验一次，拼错的 IANA 名称不用等 IPC 往返。
 */
export interface StoreEnvironmentDraft {
  userAgent: string
  language: string
  timezone: string
  screenWidth: string
  screenHeight: string
  colorDepth: string
  hardwareConcurrency: string
  webglVendor: string
  webglRenderer: string
  proxyId: string
}

export interface ProxyOption {
  id: string
  label: string | null
  host: string
  port: number
  type?: string
}

export interface StoreProfileLike {
  userAgent?: unknown
  language?: unknown
  timezone?: unknown
  screenWidth?: unknown
  screenHeight?: unknown
  colorDepth?: unknown
  hardwareConcurrency?: unknown
  webglVendor?: unknown
  webglRenderer?: unknown
}

export function emptyStoreEnvironment(): StoreEnvironmentDraft {
  return {
    userAgent: '',
    language: '',
    timezone: '',
    screenWidth: '',
    screenHeight: '',
    colorDepth: '',
    hardwareConcurrency: '',
    webglVendor: '',
    webglRenderer: '',
    proxyId: ''
  }
}

/** 编辑时把已保存的 profile 与当前代理绑定填回表单；没有的值保持空（保存时跳过）。 */
export function fillStoreEnvironment(profile: StoreProfileLike | null | undefined, proxyId: string): StoreEnvironmentDraft {
  const text = (value: unknown) => value === null || value === undefined ? '' : String(value)
  const number = (value: unknown) => {
    const parsed = Number(value)
    return Number.isFinite(parsed) && parsed > 0 ? String(parsed) : ''
  }
  return {
    userAgent: text(profile?.userAgent),
    language: text(profile?.language),
    timezone: text(profile?.timezone),
    screenWidth: number(profile?.screenWidth),
    screenHeight: number(profile?.screenHeight),
    colorDepth: number(profile?.colorDepth),
    hardwareConcurrency: number(profile?.hardwareConcurrency),
    webglVendor: text(profile?.webglVendor),
    webglRenderer: text(profile?.webglRenderer),
    proxyId: proxyId || ''
  }
}

function optionalInt(value: string, min: number, max: number, label: string): { value?: number; error?: string } {
  const text = value.trim()
  if (!text) return {}
  const parsed = Number(text)
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    return { error: `${label}需为 ${min}–${max} 的整数` }
  }
  return { value: parsed }
}

export function buildStoreEnvironmentPatch(draft: StoreEnvironmentDraft): { patch: Record<string, string | number>; error?: string } {
  const patch: Record<string, string | number> = {}
  const userAgent = draft.userAgent.trim()
  if (userAgent) {
    if (userAgent.length > 512) return { patch, error: 'User-Agent 不能超过 512 个字符' }
    patch.userAgent = userAgent
  }
  const language = draft.language.trim()
  if (language) {
    if (!/^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/.test(language)) {
      return { patch, error: '语言格式应类似 zh-CN 或 en-US' }
    }
    patch.language = language
  }
  const timezone = draft.timezone.trim()
  if (timezone) {
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: timezone })
    } catch {
      return { patch, error: `时区不是有效的 IANA 名称：${timezone}` }
    }
    patch.timezone = timezone
  }
  const width = optionalInt(draft.screenWidth, 1, 16384, '屏幕宽度')
  if (width.error) return { patch, error: width.error }
  if (width.value !== undefined) patch.screenWidth = width.value
  const height = optionalInt(draft.screenHeight, 1, 16384, '屏幕高度')
  if (height.error) return { patch, error: height.error }
  if (height.value !== undefined) patch.screenHeight = height.value
  const depth = optionalInt(draft.colorDepth, 1, 64, '颜色深度')
  if (depth.error) return { patch, error: depth.error }
  if (depth.value !== undefined) patch.colorDepth = depth.value
  const cores = optionalInt(draft.hardwareConcurrency, 1, 256, 'CPU 核数')
  if (cores.error) return { patch, error: cores.error }
  if (cores.value !== undefined) patch.hardwareConcurrency = cores.value

  const webglVendor = draft.webglVendor.trim()
  if (webglVendor) {
    if (webglVendor.length > 256) return { patch, error: 'WebGL Vendor 不能超过 256 个字符' }
    patch.webglVendor = webglVendor
  }
  const webglRenderer = draft.webglRenderer.trim()
  if (webglRenderer) {
    if (webglRenderer.length > 512) return { patch, error: 'WebGL Renderer 不能超过 512 个字符' }
    patch.webglRenderer = webglRenderer
  }
  return { patch }
}

/**
 * 保存环境：先 profile:update（有字段时），再按需改代理绑定。
 * 返回 null 表示成功；返回字符串是可直接展示给用户的中文原因。
 * `skipProfile` 用于"环境已锁定且字段未改"的编辑场景：只允许改代理。
 */
export async function applyStoreEnvironment(
  storeId: string,
  draft: StoreEnvironmentDraft,
  initialProxyId: string,
  options: { skipProfile?: boolean; baseline?: StoreEnvironmentDraft } = {}
): Promise<string | null> {
  const { patch, error } = buildStoreEnvironmentPatch(draft)
  if (error) return error
  // 编辑时只提交真正改动的字段：避免"只改店铺名"也把整套指纹重写一遍，
  // 更避免历史遗留的重复指纹导致改店铺资料被环境校验挡住。
  if (options.baseline) {
    const baseline = buildStoreEnvironmentPatch(options.baseline).patch
    for (const key of Object.keys(patch)) {
      if (baseline[key] === patch[key]) delete patch[key]
    }
  }
  if (!options.skipProfile && Object.keys(patch).length > 0) {
    const result = await window.shopilot.profile.update(storeId, patch)
    if (!result.ok) return result.error?.message || '环境配置保存失败'
  }
  if ((draft.proxyId || '') !== (initialProxyId || '')) {
    const result = await window.shopilot.proxy.bind(storeId, draft.proxyId || null)
    if (!result.ok) return result.error?.message || '代理绑定失败'
  }
  return null
}

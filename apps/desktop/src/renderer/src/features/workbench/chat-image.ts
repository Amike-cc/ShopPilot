/**
 * 「对话生图」的纯规则（2026-11-14）。
 *
 * 不接文本模型：用户的每条消息本身就是生图提示词；选择「基于这张改」时，把上一张图
 * 作为 sourceImages 交给生图接口，对话上下文由消息列表与参考图承担。这样不会多一套
 * 文本 API 失败面，也不会把对话历史悄悄发给另一个供应商。
 */
export const CHAT_IMAGE_RATIO_OPTIONS = [
  { key: '1:1', label: '1 : 1 方图' },
  { key: '3:4', label: '3 : 4 竖图' },
  { key: '4:3', label: '4 : 3 横图' }
] as const

export type ChatImageRatio = typeof CHAT_IMAGE_RATIO_OPTIONS[number]['key']

export const CHAT_IMAGE_COUNT_OPTIONS = [1, 2, 4] as const

/** 与商品图工作台同口径：上传参考图单张最大 5MB */
export const CHAT_IMAGE_MAX_REFERENCE_BYTES = 5 * 1024 * 1024
/** 一次最多引用几张：商品/风格/细节各一张通常够用，再多只会把请求体撑大。 */
export const CHAT_IMAGE_MAX_REFERENCES = 3
export const CHAT_IMAGE_ALLOWED_TYPES = ['image/png', 'image/jpeg', 'image/webp'] as const

/** 生图接口只接受这三种尺寸 */
export function chatImageRequestSize(ratio: string): '1024x1024' | '1536x1024' | '1024x1536' {
  if (ratio === '4:3') return '1536x1024'
  if (ratio === '1:1') return '1024x1024'
  return '1024x1536'
}

export function clampChatImageCount(value: unknown): number {
  const numeric = Math.round(Number(value) || 1)
  return Math.min(4, Math.max(1, numeric))
}

/**
 * 比例 key → 界面上的中文标签（2026-11-15）。
 *
 * 对话里要回显"这张图是用什么比例生成的"，直接显示 `1:1` 太省事、显示别名又会和下拉框
 * 对不上；统一从这里取，下拉框与消息回显用的是同一份标签。未知 key 原样返回、空值给「—」，
 * 不猜也不编。
 */
export function chatImageRatioLabel(ratio: unknown): string {
  const key = String(ratio || '')
  if (!key) return '—'
  return CHAT_IMAGE_RATIO_OPTIONS.find(item => item.key === key)?.label || key
}

/** 有参考图时明确「只改指定部分」，避免模型把整张图重画导致主体丢失 */
export function buildChatImagePrompt(text: string, hasReference: boolean, ratio = ''): string {
  const instruction = String(text || '').trim()
  if (!instruction) return ''
  const common = '输出一张主体清晰、光线自然、可直接用于电商场景的图片；不要添加水印、logo、品牌标识或用户没有要求的文字。'
  const composition = ratio === '3:4'
    ? '画面按 3:4 竖图构图，主体完整、上下留白自然。'
    : ratio === '4:3'
      ? '画面按 4:3 横图构图，主体清晰、左右留白均衡。'
      : ratio === '1:1'
        ? '画面按 1:1 方图构图，主体居中、四周留白均衡。'
        : ''
  if (!hasReference) return `${instruction}。${composition}${common}`
  return `基于参考图修改：${instruction}。参考图可能有多张，保持参考图中未被要求修改的主体、颜色、材质、结构与标识一致，只修改用户指定的部分。${composition}${common}`
}

/** 上传/粘贴前校验：类型与大小两件事在这里收口；空串表示可用。 */
export function chatImageFileError(file: { type?: string; size?: number }): string {
  const type = String(file?.type || '').toLowerCase()
  if (!(CHAT_IMAGE_ALLOWED_TYPES as readonly string[]).includes(type)) return '仅支持 PNG / JPEG / WebP 图片'
  const size = Number(file?.size) || 0
  if (size > CHAT_IMAGE_MAX_REFERENCE_BYTES) {
    return `图片 ${(size / 1024 / 1024).toFixed(1)}MB，超过参考图 5MB 上限`
  }
  return ''
}

/**
 * 把失败翻译成下一步能做什么（2026-11-19）。
 *
 * 主进程给出的 message 负责"发生了什么"，这里只补"用户能怎么办"，避免把
 * `fetch failed` / `HTTP 401` 原样丢给用户。没有匹配就返回空串，不硬编建议。
 */
export function chatImageErrorHint(code: unknown, message: unknown): string {
  const text = String(message || '')
  const parsed = /^([A-Z][A-Z0-9_]+):/.exec(text)?.[1] || ''
  const c = String(code || parsed || '').toUpperCase()
  if (c === 'AI_IMAGE_NOT_CONFIGURED') return '先点右上角「模型设置」，补齐生图接口、模型与 Key。'
  if (c === 'AI_BAD_ENDPOINT') return '检查生图地址：填写基础地址或完整的 /images/generations 地址。'
  if (c === 'AI_TIMEOUT') return '上游超时：减少一次生成的张数、稍后重试，或检查网络与代理。'
  if (c === 'AI_EMPTY_OUTPUT') return '接口没有返回图片：换更具体的描述，或确认该模型支持图片输出。'
  if (c === 'AI_IMAGE_FETCH_FAILED') return '结果图片地址读取失败：检查该地址是否可访问，或让服务商直接返回 b64_json。'
  if (c === 'AI_CANCELLED') return ''
  if (/401|403|unauthorized|forbidden/i.test(text)) return '凭据被拒绝：检查 Key 是否有效、是否有该图片模型的权限。'
  if (/429|rate limit|quota|额度/i.test(text)) return '请求被限流或额度不足：稍后再试，或检查服务商余额。'
  if (/safety|policy|moderation|content|敏感/i.test(text)) return '可能触发内容安全策略：调整描述，避免违规或敏感内容。'
  if (c === 'AI_REQUEST_FAILED') return '请求失败：检查网络、代理和接口状态后重试。'
  return ''
}

export interface ChatImageSource {
  name: string
  mimeType: string
  b64Json: string
}

/** data URL → 生图接口的 sourceImages 结构；不是图片 data URL 时返回 null（不伪造） */
export function chatImageSourceFromDataUrl(dataUrl: string, name = 'reference.png'): ChatImageSource | null {
  const match = /^data:(image\/[a-z0-9.+-]+);base64,([\s\S]+)$/i.exec(String(dataUrl || ''))
  if (!match) return null
  return { name, mimeType: match[1].toLowerCase(), b64Json: match[2] }
}

export function chatImageSaveName(index: number, now = Date.now()): string {
  return `chat-image-${now}-${Math.max(1, Math.round(index))}.png`
}

/**
 * 自动入库时的素材名（2026-11-17）。
 *
 * 生成即入库，一次可能同时写 4 张，名字必须能一眼看出"哪一轮、第几张"：
 * `对话生图-1117-0054-03`。不用毫秒时间戳是因为素材库列表按名称搜时，日期+序号更好读；
 * 真正的唯一性由条目 id 保证，重名不会顶掉别人。
 */
export function chatImageAssetName(index: number, now = Date.now()): string {
  const at = new Date(now)
  const pad = (n: number) => String(n).padStart(2, '0')
  const stamp = `${pad(at.getMonth() + 1)}${pad(at.getDate())}-${pad(at.getHours())}${pad(at.getMinutes())}`
  return `对话生图-${stamp}-${pad(Math.max(1, Math.round(index)))}`
}

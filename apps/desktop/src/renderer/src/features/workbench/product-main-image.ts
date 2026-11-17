/**
 * 「生成商品主图」的纯规则（2026-11-17）。
 *
 * 与「对话生图」的分工：对话生图是自由文生图/改图；这里是一个**有输入门槛**的电商工具——
 * 必须上传商品实拍图，只调背景、光线、构图与氛围，商品本体必须保持原样。
 * 提示词、比例、风格与命名都放在这里，组件与 composable 只负责接线，便于单测钉住口径。
 */

export const PRODUCT_MAIN_STYLES = [
  {
    key: 'white',
    label: '白底主图',
    description: '纯白背景 + 柔和投影，平台首图首选',
    prompt: '背景为纯净的纯白色（接近 #FFFFFF），商品居中、占画面约 70%–80%，底部带自然柔和的接触阴影，棚拍布光，商品边缘清晰。'
  },
  {
    key: 'scene',
    label: '场景主图',
    description: '真实使用场景，氛围光突出质感',
    prompt: '把商品放进真实、可信的使用场景中，自然光源、浅景深、氛围真实；场景元素只作陪衬，不遮挡商品主体，商品仍是画面唯一的视觉中心。'
  },
  {
    key: 'flat',
    label: '平铺图',
    description: '俯拍平铺，整齐展示套装与配件',
    prompt: '俯拍平铺构图（knolling），商品与主要配件在干净背景上整齐排列，间距均匀，光线均匀柔和，适合展示套装内容与整体造型。'
  },
  {
    key: 'detail',
    label: '细节特写',
    description: '材质纹理特写，强调工艺与卖点',
    prompt: '近距离特写商品的材质、纹理与工艺细节，浅景深、侧逆光强调质感；画面只保留与卖点相关的局部，不改变商品本身的颜色与结构。'
  }
] as const

export type ProductMainStyleKey = typeof PRODUCT_MAIN_STYLES[number]['key']

export const PRODUCT_MAIN_RATIO_OPTIONS = [
  { key: '1:1', label: '1 : 1 方图', hint: '主图标准' },
  { key: '3:4', label: '3 : 4 竖图', hint: '手机端' },
  { key: '4:3', label: '4 : 3 横图', hint: '详情页' }
] as const

export type ProductMainRatio = typeof PRODUCT_MAIN_RATIO_OPTIONS[number]['key']

export const PRODUCT_MAIN_COUNT_OPTIONS = [1, 2, 4] as const

/** 多角度实拍够模型参考即可；再多只会把请求体撑大，生成质量并不会线性变好。 */
export const PRODUCT_MAIN_MAX_SOURCES = 3
/** 与对话生图参考图同口径：单张 5MB。 */
export const PRODUCT_MAIN_MAX_SOURCE_BYTES = 5 * 1024 * 1024
export const PRODUCT_MAIN_NAME_MAX = 60
export const PRODUCT_MAIN_POINTS_MAX = 300
/** 会话恢复最多保留这么多张结果（本轮结果通常 1–4 张，留一个余量） */
export const PRODUCT_MAIN_SESSION_MAX_RESULTS = 8

export function productMainStyleOf(key: string): typeof PRODUCT_MAIN_STYLES[number] {
  return PRODUCT_MAIN_STYLES.find(item => item.key === key) || PRODUCT_MAIN_STYLES[0]
}

/** 未知 key 原样返回、空值给「—」：界面上的标签与生成时记录的标签同源。 */
export function productMainStyleLabel(key: unknown): string {
  const raw = String(key || '')
  if (!raw) return '—'
  return PRODUCT_MAIN_STYLES.find(item => item.key === raw)?.label || raw
}

export function productMainRatioLabel(key: unknown): string {
  const raw = String(key || '')
  if (!raw) return '—'
  return PRODUCT_MAIN_RATIO_OPTIONS.find(item => item.key === raw)?.label || raw
}

/** 生图接口只接受这三种尺寸（与对话生图同一口径）。 */
export function productMainRequestSize(ratio: string): '1024x1024' | '1536x1024' | '1024x1536' {
  if (ratio === '4:3') return '1536x1024'
  if (ratio === '3:4') return '1024x1536'
  return '1024x1024'
}

export function clampProductMainCount(value: unknown): number {
  const numeric = Math.round(Number(value) || 1)
  return Math.min(4, Math.max(1, numeric))
}

export interface ProductMainPromptInput {
  style: ProductMainStyleKey | string
  productName?: string
  sellingPoints?: string
}

/**
 * 商品主图提示词。
 *
 * 三条硬约束写死在函数里，渲染层只能通过受限入参影响它：
 *   · 商品本体不得改变（这是"主图"，不是"重新设计商品"）；
 *   · 商品必须完整、不变形、不被裁切；
 *   · 不添加文字/水印/logo/边框——中文文字生成不可控，卖家要自己加文案时再叠加。
 */
export function buildProductMainImagePrompt(input: ProductMainPromptInput): string {
  const style = productMainStyleOf(String(input.style || ''))
  const name = String(input.productName || '').replace(/\s+/g, ' ').trim().slice(0, PRODUCT_MAIN_NAME_MAX)
  const points = String(input.sellingPoints || '').replace(/\s+/g, ' ').trim().slice(0, PRODUCT_MAIN_POINTS_MAX)
  return [
    '基于用户上传的商品实拍图生成一张可直接用于电商上架的商品主图。',
    '严格保持参考图中商品的外观、颜色、材质、结构、比例、标识与细节不变，不要改造商品本体，只调整背景、光线、构图与整体氛围。',
    style.prompt,
    '商品主体必须完整清晰、不变形、不被裁切，光影自然、透视正确，画面整洁。',
    '不要添加任何文字、水印、logo、边框或平台标识。',
    name ? `商品名称：${name}。` : '',
    points ? `需要突出的商品特点（只作为构图与氛围参考，不要在图里写成文字）：${points}。` : ''
  ].filter(Boolean).join('')
}

/** data URL → 生图接口的 sourceImages 结构；不是受支持的图片类型时返回 null（不伪造）。 */
export function productMainSourceFromDataUrl(dataUrl: string, name = 'product.png'): {
  name: string
  mimeType: string
  b64Json: string
} | null {
  const match = /^data:(image\/(?:png|jpeg|webp));base64,([\s\S]+)$/i.exec(String(dataUrl || ''))
  if (!match) return null
  return { name, mimeType: match[1].toLowerCase(), b64Json: match[2] }
}

/**
 * 上传前校验：类型与大小两件事在这里收口。
 * 返回空串表示可用，否则是要直接上屏的中文原因——上传与拖拽共用这一份。
 */
export function productMainFileError(file: { type?: string; size?: number }): string {
  const type = String(file?.type || '').toLowerCase()
  if (!/^image\/(png|jpeg|webp)$/.test(type)) return '仅支持 PNG / JPEG / WebP 图片'
  const size = Number(file?.size) || 0
  if (size > PRODUCT_MAIN_MAX_SOURCE_BYTES) {
    return `图片 ${(size / 1024 / 1024).toFixed(1)}MB，超过单张 5MB 上限`
  }
  return ''
}

/** 自动入库时的素材名：`商品主图-1117-1030-白底-01`，在素材库里能按轮次与风格找回来。 */
export function productMainAssetName(index: number, style: unknown, now = Date.now()): string {
  const at = new Date(now)
  const pad = (n: number) => String(n).padStart(2, '0')
  const stamp = `${pad(at.getMonth() + 1)}${pad(at.getDate())}-${pad(at.getHours())}${pad(at.getMinutes())}`
  const styleLabel = productMainStyleLabel(style)
  const stylePart = styleLabel && styleLabel !== '—' ? `-${styleLabel}` : ''
  return `商品主图-${stamp}${stylePart}-${pad(Math.max(1, Math.round(index)))}`
}

export function productMainSaveName(index: number, now = Date.now()): string {
  return `product-main-${now}-${Math.max(1, Math.round(index))}.png`
}

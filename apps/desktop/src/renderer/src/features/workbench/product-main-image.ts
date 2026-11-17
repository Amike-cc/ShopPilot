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
    description: '纯净背景 + 柔和投影，最稳的平台首图',
    composition: '商品居中，主体占画面约 80%，四周留出安全边距，任何部位都不被裁切或遮挡；单件商品，不做拼贴。',
    prompt: '背景为纯净的纯白色或极浅中性灰，底部带自然柔和的接触阴影，棚拍级布光，商品边缘清晰；如果商品本身是白色或浅色，用极浅的灰色渐变把轮廓分出来，不要描边、不要抠图白边。'
  },
  {
    key: 'scene',
    label: '场景主图',
    description: '真实使用场景，氛围光提升吸引力',
    composition: '商品居中偏前，主体占画面约 75%–85%，四周留边、不被裁切；场景元素只能作为陪衬。',
    prompt: '把商品放进真实、可信、略带向往感的使用场景中，自然光源、浅景深、氛围真实；场景要暗示使用方式或利益点，但不得遮挡商品，也不得添加参考图中不存在的配件。'
  },
  {
    key: 'flat',
    label: '平铺图',
    description: '俯拍平铺，整齐展示套装内容',
    composition: '商品与参考图中已有的主要配件平铺占据画面主要面积，间距均匀、互不遮挡，四周留边、不裁切；不添加参考图中不存在的物品。',
    prompt: '俯拍平铺构图（knolling），商品与配件在干净背景上按使用逻辑整齐排列，光线均匀柔和，适合展示套装内容与整体造型。'
  },
  {
    key: 'detail',
    label: '细节特写',
    description: '材质纹理特写，强调工艺与卖点',
    composition: '允许对商品做局部特写取景（这是细节图的用途），可见部分不能拉伸、变形或改变结构。',
    prompt: '近距离特写商品的材质、纹理与工艺细节，浅景深、侧逆光强调质感；纹理必须与参考图一致，不虚构材质、不过度锐化；画面只保留与卖点相关的局部。'
  }
] as const

export type ProductMainStyleKey = typeof PRODUCT_MAIN_STYLES[number]['key']

/**
 * 优化目标（2026-11-17 第二轮）：
 *
 * 点击率和转化率不是同一个方向——前者要"在信息流里被看见"，后者要"收到货不失望"。
 * 把两者做成显式选择，而不是偷偷替用户赌一个：卖家可以同一组图分别生成、在结果区对比。
 */
export const PRODUCT_MAIN_GOALS = [
  {
    key: 'balanced',
    label: '平衡推荐',
    short: '平衡',
    description: '真实清晰、有质感，适合大多数类目',
    prompt: '优化目标：在真实准确的前提下提升吸引力——背景干净、主体突出、光线通透，看起来有质感但不失真。'
  },
  {
    key: 'ctr',
    label: '点击率优先',
    short: '点击率',
    description: '强化对比与场景吸引力，适合搜索/推荐流',
    prompt: '优化目标（点击率优先）：在不夸大商品的前提下强化搜索/推荐流中的点击吸引力——主体与背景形成清晰的明暗或色彩对比，轮廓鲜明，画面有记忆点；可以适度加入可信的使用氛围或材质高光，但商品必须仍是唯一视觉中心。'
  },
  {
    key: 'conversion',
    label: '转化率优先',
    short: '转化率',
    description: '强调真实细节，降低买家预期落差',
    prompt: '优化目标（转化率优先）：以降低买家预期落差为第一目标——颜色、材质、纹理、比例和配件必须与参考图一致；光线真实，不磨皮、不美化缺陷、不添加商品不具备的功能或配件，让买家收到货后觉得与图片一致。'
  }
] as const

export type ProductMainGoalKey = typeof PRODUCT_MAIN_GOALS[number]['key']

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
/** 会话恢复与工作区最多保留这么多张结果：多轮生成要能放在一起对比，但不能无限堆。 */
export const PRODUCT_MAIN_MAX_RESULTS = 8
/** 兼容旧命名：会话恢复的上限与工作区一致。 */
export const PRODUCT_MAIN_SESSION_MAX_RESULTS = PRODUCT_MAIN_MAX_RESULTS

export function productMainStyleOf(key: string): typeof PRODUCT_MAIN_STYLES[number] {
  return PRODUCT_MAIN_STYLES.find(item => item.key === key) || PRODUCT_MAIN_STYLES[0]
}

export function productMainGoalOf(key: string): typeof PRODUCT_MAIN_GOALS[number] {
  return PRODUCT_MAIN_GOALS.find(item => item.key === key) || PRODUCT_MAIN_GOALS[0]
}

/** 未知 key 原样返回、空值给「—」：界面上的标签与生成时记录的标签同源。 */
export function productMainStyleLabel(key: unknown): string {
  const raw = String(key || '')
  if (!raw) return '—'
  return PRODUCT_MAIN_STYLES.find(item => item.key === raw)?.label || raw
}

export function productMainGoalLabel(key: unknown): string {
  const raw = String(key || '')
  if (!raw) return '—'
  return PRODUCT_MAIN_GOALS.find(item => item.key === raw)?.label || raw
}

/** 素材名里用的短标签（点击率 / 转化率 / 平衡），避免名字过长。 */
export function productMainGoalShortLabel(key: unknown): string {
  const raw = String(key || '')
  if (!raw) return ''
  return PRODUCT_MAIN_GOALS.find(item => item.key === raw)?.short || raw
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
  goal?: ProductMainGoalKey | string
  productName?: string
  sellingPoints?: string
}

/**
 * 商品主图提示词（2026-11-17 第二轮：按点击率/转化率优化）。
 *
 * 硬约束仍写死在这里，渲染层只能通过受限入参影响它：
 *   · 商品本体不得改变（这是"主图"，不是"重新设计商品"）；
 *   · 构图按风格区分——白底/场景/平铺必须完整不裁切，细节图允许局部特写；
 *   · 不添加文字/水印/logo/边框——中文文字生成不可控，卖家要自己加文案时再叠加；
 *   · 一次多张要求明显不同的方案，方便卖家做 A/B，而不是四张几乎一样的图。
 */
export function buildProductMainImagePrompt(input: ProductMainPromptInput): string {
  const style = productMainStyleOf(String(input.style || ''))
  const goal = productMainGoalOf(String(input.goal || ''))
  const name = String(input.productName || '').replace(/\s+/g, ' ').trim().slice(0, PRODUCT_MAIN_NAME_MAX)
  const points = String(input.sellingPoints || '').replace(/\s+/g, ' ').trim().slice(0, PRODUCT_MAIN_POINTS_MAX)
  return [
    '基于用户上传的商品实拍图生成一张可直接用于电商上架的商品主图。',
    '严格保持参考图中商品的外观、颜色、材质、结构、比例、标识与细节不变，不要改造、替换或重新设计商品本体，只调整背景、光线、构图与整体氛围。',
    style.composition,
    '画面要有清晰的明度或色彩层次，主体和背景不能糊在一起；棚拍级柔光与自然接触阴影，高光不过曝、暗部保留细节，材质反射符合真实物理。',
    '缩略图检验：把图片缩小到 200×200 像素时，商品轮廓、主色与品类仍要一眼可辨。',
    style.prompt,
    goal.prompt,
    '真实性优先：颜色、材质、纹理、比例、配件必须与参考图一致；不美化缺陷、不夸大功能、不添加商品不具备的配件或效果。',
    '不要添加任何文字、水印、logo、边框、平台标识、促销贴纸或与商品无关的道具。',
    '如果一次生成多张，请给出明显不同的背景、光线或构图方案，便于卖家做 A/B 测试；每张都必须满足以上商品一致性要求。',
    name ? `商品名称：${name}。` : '',
    points ? `用户提供的商品卖点：${points}。只把它们当作构图与氛围参考；在卖点明确且参考图能支持时，可转成不依赖文字的视觉线索（如防水→细微水珠、保暖→暖光与绒感、轻便→单手提起、容量大→装入多件物品），但不得虚构或在图里写成文字。` : ''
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

/** 自动入库时的素材名：`商品主图-1117-103015-白底主图-点击率-01`，按轮次/风格/目标都能找回来。 */
export function productMainAssetName(index: number, style: unknown, goal: unknown, now = Date.now()): string {
  const at = new Date(now)
  const pad = (n: number) => String(n).padStart(2, '0')
  // 带秒：同一分钟里连续生成两组时，素材名也能区分是哪一轮
  const stamp = `${pad(at.getMonth() + 1)}${pad(at.getDate())}-${pad(at.getHours())}${pad(at.getMinutes())}${pad(at.getSeconds())}`
  const styleLabel = productMainStyleLabel(style)
  const goalLabel = productMainGoalShortLabel(goal)
  const stylePart = styleLabel && styleLabel !== '—' ? `-${styleLabel}` : ''
  const goalPart = goalLabel ? `-${goalLabel}` : ''
  return `商品主图-${stamp}${stylePart}${goalPart}-${pad(Math.max(1, Math.round(index)))}`
}

export function productMainSaveName(index: number, now = Date.now()): string {
  return `product-main-${now}-${Math.max(1, Math.round(index))}.png`
}

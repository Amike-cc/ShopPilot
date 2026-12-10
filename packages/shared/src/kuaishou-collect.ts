import { z } from 'zod'

/**
 * 快手小店「只读经营数据」采集的共享契约与纯规则（P2.1）。
 *
 * 这里不碰 Electron / 页面：日期解析、周期判据、金额归一化、空值语义都可以单测。
 * 实测口径（2026-12-09 P2.0）：
 *  - 近7日 / 近30日都截至「昨天」，period_start/end 必须取页面日期范围；
 *  - 成交退款订单数无退款时显示「-」，是 null 不是 0；
 *  - 周期页签选中为蓝色，但悬停也会变蓝，选中态判据必须排除 hover；
 *  - 5 个指标卡在隐藏轮播页，读数引擎可读，不需要点轮播。
 */

export const KUAISHOU_COLLECT_PLATFORM = '快手小店'
export const KUAISHOU_COLLECT_PAGE = 'https://syt.kwaixiaodian.com/zones/goodsManagement/goods_overview'
export const KUAISHOU_COLLECT_URL_MARKER = 'goods_overview'

export const KUAISHOU_PERIODS = [
  { type: 'LAST_7_DAYS', label: '近7日', days: 7 },
  { type: 'LAST_30_DAYS', label: '近30日', days: 30 }
] as const

export type KuaishouPeriod = (typeof KUAISHOU_PERIODS)[number]
export type KuaishouPeriodType = KuaishouPeriod['type']

export const KUAISHOU_FIELDS = [
  { key: 'gmv', label: '成交金额', unit: 'MINOR_CNY', nullable: false },
  { key: 'paidOrders', label: '成交订单数', unit: 'COUNT', nullable: false },
  { key: 'units', label: '成交件数', unit: 'COUNT', nullable: false },
  { key: 'refundAmount', label: '退款金额(退款日)', unit: 'MINOR_CNY', nullable: false },
  { key: 'refundOrders', label: '成交退款订单数', unit: 'COUNT', nullable: true }
] as const

export type KuaishouField = (typeof KUAISHOU_FIELDS)[number]
export type KuaishouFieldKey = KuaishouField['key']
export type KuaishouUnit = KuaishouField['unit']

/**
 * 落库范围上限（scope §4：金额 0～100,000,000 元、计数 0～10,000,000）。
 * 金额按**整数分**比较，所以 1 亿元 = 10,000,000,000 分。
 */
export const KUAISHOU_LIMITS = {
  MINOR_CNY: 100000000 * 100,
  COUNT: 10000000
} as const

/* ------------------------------------------------------------------------ *
 * P2.2 落库口径：指标键、元数据键与适配器版本
 * ------------------------------------------------------------------------ */

/** 本采集器写入 store_snapshots 的指标命名空间；保留策略按它判定「哪些行是我们写的」。 */
export const KUAISHOU_METRIC_PREFIX = 'sales.kuaishou.'
/** 每次采集的元数据快照（一行一个运行，含每个**已写入**周期的日期与判据）。 */
export const KUAISHOU_META_METRIC = 'sales.kuaishou.meta'
/** 采集适配器版本。锚点/读数规则一改就加一：报告能区分「这条数字是哪版规则读的」。 */
export const KUAISHOU_ADAPTER_VERSION = 'p2.2.1'

/** 字段 → 指标键后缀：金额一律 `_minor`（整数分），计数无后缀。 */
const FIELD_METRIC_SUFFIX: Record<KuaishouFieldKey, string> = {
  gmv: 'gmv_minor',
  paidOrders: 'paid_orders',
  units: 'units',
  refundAmount: 'refund_minor',
  refundOrders: 'refund_orders'
}

/** `LAST_7_DAYS` + `gmv` → `sales.kuaishou.7d.gmv_minor`。 */
export function kuaishouMetricKey(periodType: KuaishouPeriodType, field: KuaishouFieldKey): string {
  return KUAISHOU_METRIC_PREFIX + (periodType === 'LAST_7_DAYS' ? '7d' : '30d') + '.' + FIELD_METRIC_SUFFIX[field]
}

/** 指标名是不是本采集器写的（保留策略用；不用于判定其它来源）。 */
export function isKuaishouSnapshotMetric(metric: unknown): boolean {
  return typeof metric === 'string' && metric.indexOf(KUAISHOU_METRIC_PREFIX) === 0
}

/**
 * 固定页面地址的指纹（FNV-1a 32 位）。
 *
 * 为什么不用完整 URL：元数据快照要能回答「这行数是哪个页面读的」，但 scope §4 明确
 * 不落完整 URL（避免以后把带查询参数/会话标记的地址写进库）；固定常量的指纹足够区分。
 * 也不用 node:crypto：这个模块会被渲染层 import，不能依赖主进程 API。
 */
export function kuaishouSourceUrlHash(): string {
  let hash = 0x811c9dc5
  for (let index = 0; index < KUAISHOU_COLLECT_PAGE.length; index += 1) {
    hash ^= KUAISHOU_COLLECT_PAGE.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return 'fnv1a-' + hash.toString(16).padStart(8, '0')
}

/** 单个读数是否可直接落库：整数、非负、在范围内；null 只对 nullable 字段成立。 */
export function isKuaishouValueInRange(field: KuaishouField, value: number | null): boolean {
  if (value === null) return field.nullable
  if (!Number.isInteger(value) || value < 0) return false
  return value <= KUAISHOU_LIMITS[field.unit]
}

export const KUAISHOU_COLLECT_STATUSES = ['SUCCEEDED', 'PARTIAL', 'FAILED'] as const
export type KuaishouCollectStatus = (typeof KUAISHOU_COLLECT_STATUSES)[number]

export const KUAISHOU_PERIOD_CRITERIA = ['DATE_RANGE', 'CONTROL_SELECTED'] as const
export type KuaishouPeriodCriterion = (typeof KUAISHOU_PERIOD_CRITERIA)[number]

export const kuaishouCollectValueSchema = z.object({
  key: z.enum(['gmv', 'paidOrders', 'units', 'refundAmount', 'refundOrders']),
  label: z.string().min(1).max(20),
  status: z.enum(['VALUE', 'NULL']),
  value: z.number().int().nullable(),
  unit: z.enum(['MINOR_CNY', 'COUNT']),
  /** 原始读数（已截断），用于解释「这个 0 是从哪来的」；不含页面正文。 */
  raw: z.string().max(80)
}).strict()

export const kuaishouCollectPeriodSchema = z.object({
  periodType: z.enum(['LAST_7_DAYS', 'LAST_30_DAYS']),
  label: z.string().min(1).max(10),
  dateStart: z.string().max(10),
  dateEnd: z.string().max(10),
  criterion: z.enum(KUAISHOU_PERIOD_CRITERIA),
  values: z.array(kuaishouCollectValueSchema).max(5)
}).strict()

export const kuaishouCollectPreviewSchema = z.object({
  storeId: z.string().min(1).max(128),
  storeName: z.string().min(1).max(80),
  platform: z.literal(KUAISHOU_COLLECT_PLATFORM),
  startedAt: z.number().int().nonnegative(),
  finishedAt: z.number().int().nonnegative(),
  durationMs: z.number().int().nonnegative(),
  status: z.enum(KUAISHOU_COLLECT_STATUSES),
  reasonCode: z.string().min(1).max(40),
  message: z.string().min(1).max(300),
  periods: z.array(kuaishouCollectPeriodSchema).max(2)
}).strict()

export type KuaishouCollectValue = z.infer<typeof kuaishouCollectValueSchema>
export type KuaishouCollectPeriod = z.infer<typeof kuaishouCollectPeriodSchema>
export type KuaishouCollectPreview = z.infer<typeof kuaishouCollectPreviewSchema>

/**
 * 元数据快照（`sales.kuaishou.meta`）的值。
 *
 * 只列**已经提交**的周期：7 日写成功、30 日没切过去时，这里只有 7 日那一段——
 * 「元数据说写了两段」与「库里只有一段」这种自相矛盾的口径不允许出现。
 */
export const kuaishouMetaPeriodSchema = z.object({
  periodType: z.enum(['LAST_7_DAYS', 'LAST_30_DAYS']),
  /** 页面日期范围（copy 自页面，不按采集时刻推算） */
  periodStart: z.string().length(10),
  periodEnd: z.string().length(10),
  criterion: z.enum(KUAISHOU_PERIOD_CRITERIA),
  /** 该周期实际写入的指标行数（4 或 5） */
  fields: z.number().int().nonnegative().max(5),
  /** 页面显示「-」、按未采集写入 null 的字段 key */
  nullFields: z.array(z.string().min(1).max(20)).max(5)
}).strict()

export const kuaishouMetaSchema = z.object({
  platform: z.literal(KUAISHOU_COLLECT_PLATFORM),
  adapterVersion: z.string().min(1).max(20),
  /** 页面地址指纹（见 kuaishouSourceUrlHash），不落完整 URL */
  sourceUrlHash: z.string().min(1).max(40),
  /** 本次采集的运行 id（同时写进每条快照的 source_run_id 与审计 request_id） */
  collectRunId: z.string().min(1).max(64),
  collectedAt: z.number().int().nonnegative(),
  periods: z.array(kuaishouMetaPeriodSchema).max(2)
}).strict()

/** 一次采集的落库结果。written/metaRows 是**真实写入行数**，不是「打算写」。 */
export const kuaishouWriteSummarySchema = z.object({
  runId: z.string().min(1).max(64),
  written: z.number().int().nonnegative().max(20),
  metaRows: z.number().int().nonnegative().max(2),
  periods: z.array(z.enum(['LAST_7_DAYS', 'LAST_30_DAYS'])).max(2),
  skippedPeriods: z.array(z.enum(['LAST_7_DAYS', 'LAST_30_DAYS'])).max(2),
  /** 跳过/失败原因（结果码或一句话），不含页面正文与数值 */
  reason: z.string().min(1).max(120).optional()
}).strict()

export const kuaishouCollectResultSchema = z.object({
  collect: kuaishouCollectPreviewSchema,
  write: kuaishouWriteSummarySchema
}).strict()

export type KuaishouMetaPeriod = z.infer<typeof kuaishouMetaPeriodSchema>
export type KuaishouMeta = z.infer<typeof kuaishouMetaSchema>
export type KuaishouWriteSummary = z.infer<typeof kuaishouWriteSummarySchema>
export type KuaishouCollectResult = z.infer<typeof kuaishouCollectResultSchema>

export type KuaishouNormalizedValue =
  | { status: 'VALUE'; value: number; unit: KuaishouUnit }
  | { status: 'NULL' }
  | { status: 'INVALID'; reason: string }

const DATE_RE = /(20\d{2})-(\d{2})-(\d{2})/g
const NULL_RE = /^[-—–]\s*(?:较上周期|$)/

/** 从日期筛选整段文本里取前两个日期；只有一个日期时视为单日区间。 */
export function parseKuaishouDateRange(text: unknown): { start: string; end: string } | null {
  const source = String(text ?? '')
  const found = source.match(DATE_RE) || []
  const start = found[0]
  if (!start) return null
  return { start, end: found[1] || start }
}

/** 起止日期（含首尾）的天数；只接受合法且非负的区间。 */
export function kuaishouInclusiveDays(start: string, end: string): number | null {
  const a = Date.parse(start + 'T00:00:00Z')
  const b = Date.parse(end + 'T00:00:00Z')
  if (!Number.isFinite(a) || !Number.isFinite(b) || b < a) return null
  return Math.round((b - a) / 86400000) + 1
}

/** 选中态实测：快手选中蓝 rgb(50, 107, 251) / 背景 rgb(232, 243, 255)。 */
export function isKuaishouControlSelected(control: { color?: string; bg?: string }): boolean {
  return control.color === 'rgb(50, 107, 251)' || control.bg === 'rgb(232, 243, 255)'
}

export type KuaishouPeriodState = {
  dateText: string
  controls: Array<{ label: string; color?: string; bg?: string; hover?: boolean }>
}

/**
 * 周期判据：**日期范围优先**。
 *
 * 为什么不是看数值变化：实测该店近 7/30 日全为 0，值变化永远不成立。
 * 为什么日期优先于选中态：悬停也会让未选中的页签变蓝，只看颜色会误判。
 * 只有页面完全读不到日期时，才退回「目标页签已选中且未被悬停」。
 */
export function evaluateKuaishouPeriod(
  period: KuaishouPeriod,
  state: KuaishouPeriodState
): { ok: boolean; criterion: KuaishouPeriodCriterion | 'NONE'; dates: { start: string; end: string } | null; span: number | null; reason?: string } {
  const dates = parseKuaishouDateRange(state.dateText)
  if (dates) {
    const span = kuaishouInclusiveDays(dates.start, dates.end)
    if (span === period.days) return { ok: true, criterion: 'DATE_RANGE', dates, span }
    return { ok: false, criterion: 'NONE', dates, span, reason: 'DATE_RANGE_MISMATCH' }
  }
  const selected = state.controls.find(control => control.label === period.label && control.hover !== true && isKuaishouControlSelected(control))
  if (selected) return { ok: true, criterion: 'CONTROL_SELECTED', dates: null, span: null }
  return { ok: false, criterion: 'NONE', dates: null, span: null, reason: 'NO_PERIOD_EVIDENCE' }
}

/**
 * 读数归一化。
 *
 * - 「-」「—」：nullable 字段 → NULL；非 nullable → INVALID（页面明确没给数）；
 * - 金额：元 → 整数分，保留两位；允许 ¥ 前缀、千分位、万/亿；
 * - 计数：整数；
 * - 负数 / 非数字 / 超范围 → INVALID，不落库。
 */
export function normalizeKuaishouValue(field: KuaishouField, raw: unknown): KuaishouNormalizedValue {
  const text = String(raw ?? '').replace(/\s+/g, ' ').trim()
  if (!text) return { status: 'INVALID', reason: 'EMPTY' }
  if (NULL_RE.test(text)) {
    return field.nullable ? { status: 'NULL' } : { status: 'INVALID', reason: 'NULL_NOT_ALLOWED' }
  }
  const match = /^[¥￥$€]?\s*(-?[\d,]+(?:\.\d+)?)\s*(万|亿)?/.exec(text)
  if (!match) return { status: 'INVALID', reason: 'NOT_NUMERIC' }
  const base = Number(match[1].replace(/,/g, ''))
  if (!Number.isFinite(base)) return { status: 'INVALID', reason: 'NOT_NUMERIC' }
  const multiplier = match[2] === '亿' ? 1e8 : match[2] === '万' ? 1e4 : 1
  const value = base * multiplier
  if (value < 0) return { status: 'INVALID', reason: 'NEGATIVE' }
  if (field.unit === 'MINOR_CNY') {
    const minor = Math.round(value * 100)
    if (minor > KUAISHOU_LIMITS.MINOR_CNY) return { status: 'INVALID', reason: 'AMOUNT_TOO_LARGE' }
    return { status: 'VALUE', value: minor, unit: 'MINOR_CNY' }
  }
  const count = Math.round(value)
  if (count > KUAISHOU_LIMITS.COUNT) return { status: 'INVALID', reason: 'COUNT_TOO_LARGE' }
  return { status: 'VALUE', value: count, unit: 'COUNT' }
}

export function formatKuaishouValue(value: KuaishouCollectValue): string {
  if (value.status === 'NULL' || value.value == null) return '未采集'
  if (value.unit === 'MINOR_CNY') return '¥' + (value.value / 100).toFixed(2)
  return String(value.value)
}

/**
 * 供助手气泡展示的确定性摘要；不调用模型。
 *
 * 只报**真实写入**的周期与行数：采集成功但落库被跳过时，界面上不能出现"已完成"。
 */
export function formatKuaishouCollectResult(result: KuaishouCollectResult): string {
  const { collect, write } = result
  if (collect.status === 'FAILED') {
    return ('只读采集未完成：' + collect.message + '。未写入任何数据（运行 ' + write.runId + '）。').slice(0, 2000)
  }
  const lines = [write.written > 0
    ? '只读采集完成，已写入本机快照（运行 ' + write.runId + '）：'
    : '只读采集完成，但本次没有写入任何快照（运行 ' + write.runId + '）：']
  const byPeriod = new Map(collect.periods.map(period => [period.periodType, period] as const))
  for (const periodType of write.periods) {
    const period = byPeriod.get(periodType)
    if (!period) continue
    const values = period.values.map(value => value.label + ' ' + formatKuaishouValue(value)).join('、')
    lines.push(period.label + '（' + period.dateStart + '～' + period.dateEnd + '）：' + values)
  }
  lines.push('写入 ' + write.written + ' 条指标快照 + ' + write.metaRows + ' 条元数据快照；金额按整数分保存。')
  if (write.skippedPeriods.length) {
    const labels = write.skippedPeriods.map(type => (type === 'LAST_7_DAYS' ? '近7日' : '近30日')).join('、')
    lines.push('未写入：' + labels + (write.reason ? '（' + write.reason + '）' : '') + '。')
  }
  if (collect.status === 'PARTIAL') lines.push('部分口径未成功：' + collect.message)
  lines.push('数据来源：快手生意通商品总览；页面显示「-」的字段按未采集处理，不写 0。')
  return lines.join('\n').slice(0, 2000)
}

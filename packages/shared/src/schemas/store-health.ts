import { z } from 'zod'

/**
 * 只读全店体检（P1）的报告契约。
 *
 * 设计约束（都是产品/安全边界，不是实现细节）：
 *  1. **只读**：报告只由主进程读本机数据库生成，不打开店铺页面、不调用平台接口、不写平台数据；
 *     报告本身按次留档，是应用内部记录，不属于「店铺操作」。
 *  2. **不编造**：没有采集到的维度一律进 `gaps`（界面显示「未采集」），绝不补 0、不推算销量/转化。
 *  3. **可复核**：每条风险/机会/动作都挂 `evidenceIds`，指向 `evidence` 里的具体表、行与字段，
 *     用户能顺着编号回到原始数据。
 *  4. **不含隐私**：证据只记录表名、行 id、字段名与观测时间；不写页面正文、消息内容、URL、
 *     登录态、代理凭据或浏览器分区。
 */

export const STORE_HEALTH_CHECK_LEVELS = ['ok', 'warn', 'risk', 'unknown'] as const
export type StoreHealthCheckLevel = (typeof STORE_HEALTH_CHECK_LEVELS)[number]

/** P0 立刻处理；P1 本周处理；P2 可排期；OBS 仅观察，不算问题。 */
export const STORE_HEALTH_SEVERITIES = ['P0', 'P1', 'P2', 'OBS'] as const
export type StoreHealthSeverity = (typeof STORE_HEALTH_SEVERITIES)[number]

export const STORE_HEALTH_MAX_STORES = 50
export const STORE_HEALTH_MAX_CHECKS_PER_STORE = 14
export const STORE_HEALTH_MAX_RISKS = 60
export const STORE_HEALTH_MAX_OBSERVATIONS = 24
export const STORE_HEALTH_MAX_OPPORTUNITIES = 20
export const STORE_HEALTH_MAX_ACTIONS = 16
export const STORE_HEALTH_MAX_GAPS = 32
export const STORE_HEALTH_MAX_EVIDENCE = 140
export const STORE_HEALTH_TEXT_MAX = 2000

export const storeHealthEvidenceSchema = z.object({
  id: z.string().regex(/^ev_\d+$/),
  /** 数据来源（只读工具 id），例如 stores / task_runs。 */
  source: z.string().min(1).max(40),
  /** 行级引用，例如店铺 id、run id；不含 URL、分区或凭据。 */
  ref: z.string().min(1).max(120),
  /** 参与判断的字段名。 */
  field: z.string().min(1).max(60),
  observedAt: z.number().int().nonnegative().nullable(),
  note: z.string().max(160)
}).strict()

export const storeHealthCheckSchema = z.object({
  id: z.string().min(1).max(40),
  label: z.string().min(1).max(40),
  level: z.enum(STORE_HEALTH_CHECK_LEVELS),
  detail: z.string().min(1).max(300),
  weight: z.number().int().min(1).max(5),
  evidenceIds: z.array(z.string().regex(/^ev_\d+$/)).max(6)
}).strict()

export const storeHealthFindingSchema = z.object({
  id: z.string().min(1).max(48),
  severity: z.enum(STORE_HEALTH_SEVERITIES),
  title: z.string().min(1).max(80),
  detail: z.string().min(1).max(400),
  storeIds: z.array(z.string().min(1).max(64)).max(8),
  evidenceIds: z.array(z.string().regex(/^ev_\d+$/)).max(8),
  /** 建议动作；只有风险项（P0/P1/P2）必须给出。 */
  action: z.string().max(300)
}).strict()

export const storeHealthActionSchema = z.object({
  id: z.string().min(1).max(48),
  day: z.number().int().min(1).max(7),
  title: z.string().min(1).max(80),
  detail: z.string().min(1).max(300),
  storeIds: z.array(z.string().min(1).max(64)).max(8),
  evidenceIds: z.array(z.string().regex(/^ev_\d+$/)).max(8)
}).strict()

export const storeHealthGapSchema = z.object({
  id: z.string().min(1).max(48),
  /** 缺口维度：sales / orders / products / service / tasks / subject 等。 */
  dimension: z.string().min(1).max(40),
  label: z.string().min(1).max(60),
  reason: z.string().min(1).max(300),
  /** 缺口能通过哪些现有入口补上；不承诺软件自动补。 */
  suggestedAction: z.string().max(300),
  evidenceIds: z.array(z.string().regex(/^ev_\d+$/)).max(6)
}).strict()

/* ------------------------------------------------------------------------ *
 * 经营数据（P2.3）：来自 P2.2 落库的快照，按店铺挂一段，不是推算式指标
 * ------------------------------------------------------------------------ */

export const STORE_HEALTH_BUSINESS_PERIODS = ['LAST_7_DAYS', 'LAST_30_DAYS'] as const

export const storeHealthBusinessValueSchema = z.object({
  key: z.enum(['gmv', 'paidOrders', 'units', 'refundAmount', 'refundOrders']),
  label: z.string().min(1).max(20),
  status: z.enum(['VALUE', 'NULL']),
  /** 金额为整数分；计数为整数；status 为 NULL 时这里必须是 null */
  value: z.number().int().nullable(),
  unit: z.enum(['MINOR_CNY', 'COUNT'])
}).strict()

export const storeHealthBusinessPeriodSchema = z.object({
  periodType: z.enum(STORE_HEALTH_BUSINESS_PERIODS),
  /** 页面日期范围（copy 自页面，不按采集时刻推算） */
  periodStart: z.string().max(10),
  periodEnd: z.string().max(10),
  criterion: z.enum(['DATE_RANGE', 'CONTROL_SELECTED']),
  values: z.array(storeHealthBusinessValueSchema).max(5)
}).strict()

export const storeHealthBusinessSchema = z.object({
  platform: z.string().min(1).max(40),
  collectedAt: z.number().int().nonnegative(),
  /** 距离采集已过多少天（报告生成时计算，便于判断新鲜度） */
  ageDays: z.number().int().nonnegative(),
  /** 超过 7 天即视为过期，界面要明确提示「重新采集」 */
  stale: z.boolean(),
  adapterVersion: z.string().min(1).max(20),
  periods: z.array(storeHealthBusinessPeriodSchema).max(2),
  /** 口径说明；不含推算 */
  note: z.string().max(200)
}).strict()

export const storeHealthStoreSchema = z.object({
  storeId: z.string().min(1).max(64),
  name: z.string().min(1).max(80),
  platform: z.string().min(1).max(40),
  status: z.string().min(1).max(32),
  statusLabel: z.string().min(1).max(20),
  score: z.number().int().min(0).max(100).nullable(),
  scoreFormula: z.string().min(1).max(200),
  checks: z.array(storeHealthCheckSchema).max(STORE_HEALTH_MAX_CHECKS_PER_STORE),
  findingIds: z.array(z.string().min(1).max(48)).max(20),
  /**
   * 经营数据（P2.3 只读采集）。**可选**：P1 期间留档的报告没有这一段，
   * 读取旧报告时必须照常解析，界面按「未采集」显示。
   */
  business: storeHealthBusinessSchema.nullable().optional()
}).strict()

export const storeHealthScoreSchema = z.object({
  value: z.number().int().min(0).max(100).nullable(),
  formula: z.string().min(1).max(300),
  coveredWeight: z.number().int().nonnegative(),
  totalWeight: z.number().int().nonnegative(),
  excludedDimensions: z.array(z.string().min(1).max(40)).max(20)
}).strict()

export const storeHealthCountsSchema = z.object({
  p0: z.number().int().nonnegative(),
  p1: z.number().int().nonnegative(),
  p2: z.number().int().nonnegative(),
  observations: z.number().int().nonnegative(),
  gaps: z.number().int().nonnegative(),
  opportunities: z.number().int().nonnegative()
}).strict()

export const storeHealthReportSchema = z.object({
  id: z.string().min(1).max(64),
  generatedAt: z.number().int().nonnegative(),
  durationMs: z.number().int().nonnegative(),
  scope: z.literal('all'),
  storeCount: z.number().int().nonnegative(),
  activeStoreCount: z.number().int().nonnegative(),
  stores: z.array(storeHealthStoreSchema).max(STORE_HEALTH_MAX_STORES),
  score: storeHealthScoreSchema,
  verdict: z.string().min(1).max(200),
  counts: storeHealthCountsSchema,
  risks: z.array(storeHealthFindingSchema).max(STORE_HEALTH_MAX_RISKS),
  observations: z.array(storeHealthFindingSchema).max(STORE_HEALTH_MAX_OBSERVATIONS),
  opportunities: z.array(storeHealthFindingSchema).max(STORE_HEALTH_MAX_OPPORTUNITIES),
  actions: z.array(storeHealthActionSchema).max(STORE_HEALTH_MAX_ACTIONS),
  gaps: z.array(storeHealthGapSchema).max(STORE_HEALTH_MAX_GAPS),
  evidence: z.array(storeHealthEvidenceSchema).max(STORE_HEALTH_MAX_EVIDENCE),
  /** 实际执行过的只读工具 id，用于证明这次体检读了什么。 */
  toolIds: z.array(z.string().min(1).max(40)).max(20),
  dataBoundary: z.string().min(1).max(400)
}).strict()

export type StoreHealthEvidence = z.infer<typeof storeHealthEvidenceSchema>
export type StoreHealthCheck = z.infer<typeof storeHealthCheckSchema>
export type StoreHealthFinding = z.infer<typeof storeHealthFindingSchema>
export type StoreHealthAction = z.infer<typeof storeHealthActionSchema>
export type StoreHealthGap = z.infer<typeof storeHealthGapSchema>
export type StoreHealthStore = z.infer<typeof storeHealthStoreSchema>
export type StoreHealthBusiness = z.infer<typeof storeHealthBusinessSchema>
export type StoreHealthBusinessPeriod = z.infer<typeof storeHealthBusinessPeriodSchema>
export type StoreHealthBusinessValue = z.infer<typeof storeHealthBusinessValueSchema>
export type StoreHealthScore = z.infer<typeof storeHealthScoreSchema>
export type StoreHealthReport = z.infer<typeof storeHealthReportSchema>

export type StoreHealthRunResult = {
  report: StoreHealthReport
  /** 与报告同时生成的确定性摘要，供对话气泡与历史记录使用（≤2000 字）。 */
  text: string
  elapsedMs: number
}

export const STORE_HEALTH_DATA_BOUNDARY =
  '本次体检只读本机数据库（店铺、浏览器环境、任务运行、客服检查、Agent 记录），不打开店铺页面、不读取平台后台、不做任何写操作；销量、订单、商品、转化率等未采集维度不参与评分，报告不包含任何推算数字。'

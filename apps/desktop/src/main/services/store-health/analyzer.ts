import {
  STORE_HEALTH_MAX_ACTIONS,
  STORE_HEALTH_MAX_EVIDENCE,
  STORE_HEALTH_MAX_GAPS,
  STORE_HEALTH_MAX_OBSERVATIONS,
  STORE_HEALTH_MAX_OPPORTUNITIES,
  STORE_HEALTH_MAX_RISKS,
  type StoreHealthAction,
  type StoreHealthBusiness,
  type StoreHealthBusinessPeriod,
  type StoreHealthBusinessValue,
  type StoreHealthCheck,
  type StoreHealthEvidence,
  type StoreHealthFinding,
  type StoreHealthGap,
  type StoreHealthScore,
  type StoreHealthSeverity,
  type StoreHealthStore
} from '@shared/schemas/store-health'
import {
  KUAISHOU_FIELDS,
  KUAISHOU_META_METRIC,
  isKuaishouValueInRange,
  kuaishouMetaSchema,
  kuaishouMetricKey
} from '@shared/kuaishou-collect'
import { storeStatusLabel } from '@shared/enums/store-status'
import type {
  ReadToolFailureReason,
  StoreHealthAgentJobRow,
  StoreHealthBusinessRow,
  StoreHealthAuditRow,
  StoreHealthCatalogEntry,
  StoreHealthProfileRow,
  StoreHealthProxyRow,
  StoreHealthRecentFailureRow,
  StoreHealthServiceRow,
  StoreHealthSnapshotRow,
  StoreHealthStoreRow,
  StoreHealthTaskStatsRow
} from './read-tools'

/**
 * 确定性分析器：输入是只读工具读到的行（已按列白名单裁剪），输出是可直接展示的报告片段。
 *
 * 三条纪律：
 *  1. 没有数据就是「未采集」（unknown/gap），不补 0、不推算；
 *  2. 分数只在覆盖度足够时给出，公式随报告一起返回；
 *  3. 任何结论都要带 evidenceIds，证据里不出现正文、URL、凭据或分区。
 */

export type StoreHealthCollected = {
  stores: StoreHealthStoreRow[]
  profiles: StoreHealthProfileRow[]
  proxies: StoreHealthProxyRow[]
  snapshots: StoreHealthSnapshotRow[]
  business: StoreHealthBusinessRow[]
  checks: StoreHealthServiceRow[]
  taskStats: StoreHealthTaskStatsRow[]
  recentFailures: StoreHealthRecentFailureRow[]
  jobs: StoreHealthAgentJobRow[]
  audit: { total: number; actions: StoreHealthAuditRow[] }
  catalog: StoreHealthCatalogEntry[]
  toolFailures: Array<{ id: string; label: string; reason: ReadToolFailureReason; message: string }>
}

export type StoreHealthAnalysis = {
  stores: StoreHealthStore[]
  score: StoreHealthScore
  verdict: string
  counts: { p0: number; p1: number; p2: number; observations: number; gaps: number; opportunities: number }
  risks: StoreHealthFinding[]
  observations: StoreHealthFinding[]
  opportunities: StoreHealthFinding[]
  actions: StoreHealthAction[]
  gaps: StoreHealthGap[]
  evidence: StoreHealthEvidence[]
}

const DAY = 24 * 60 * 60 * 1000
const SCORE_FORMULA = '得分 = Σ(检查权重 × 状态系数) ÷ Σ(已覆盖权重) × 100；状态系数：正常 1、注意 0.5、风险 0；「未采集」维度不计入分母。'
const MIN_STORE_WEIGHT = 8
const STALE_BUSINESS_DAYS = 7
const STALE_SUBJECT_DAYS = 90
const STALE_SERVICE_HOURS = 48
const DORMANT_DAYS = 30
const SEVERITY_ORDER: Record<string, number> = { P0: 0, P1: 1, P2: 2 }

const AUDIT_ACTION_LABELS: Record<string, string> = {
  'task.run': '运行任务',
  'task.retry': '重试任务',
  'task.pause': '暂停任务',
  'task.cancel': '取消任务',
  'store.update': '修改店铺',
  'store.archive': '归档店铺',
  'store.restore': '恢复店铺',
  'browser.exportPdf': '导出 PDF',
  'session.export': '导出登录态',
  'session.import': '导入登录态',
  'agent.chat': '助手对话',
  'agent.operation.rejected': '旧 Agent 接口被拒',
  'proxy.bind': '绑定代理',
  'profile.update': '修改浏览器环境',
  'ai.test': '测试模型',
  'agent.job.create': '创建 Agent 任务',
  'agent.job.transition': 'Agent 任务状态变更'
}

const CATALOG_GAP: Record<string, { label: string; note: string }> = {
  orders: { label: '订单数据', note: '订单表' },
  sales_metrics: { label: '经营指标（销量/转化/客单价）', note: '经营指标表' },
  products: { label: '商品数据', note: '商品表' },
  commerce_growth_plans: { label: '投放/活动计划', note: '投放计划表' },
  commerce_customer_drafts: { label: '客服草稿', note: '客服草稿表' }
}

class EvidenceLog {
  private readonly items: StoreHealthEvidence[] = []
  private readonly index = new Map<string, string>()

  add(source: string, ref: string, field: string, observedAt: number | null, note: string): string | null {
    const key = [source, ref, field].join('\u0000')
    const hit = this.index.get(key)
    if (hit) return hit
    if (this.items.length >= STORE_HEALTH_MAX_EVIDENCE) return null
    const id = `ev_${this.items.length + 1}`
    this.items.push({
      id,
      source: source.slice(0, 40),
      ref: ref.slice(0, 120),
      field: field.slice(0, 60),
      observedAt,
      note: note.slice(0, 160)
    })
    this.index.set(key, id)
    return id
  }

  snapshot(): StoreHealthEvidence[] {
    return this.items
  }
}

function ids(values: Array<string | null | undefined>): string[] {
  return values.filter((value): value is string => !!value).slice(0, 8)
}

function daysSince(now: number, at: number | null): number | null {
  if (!at) return null
  return Math.max(0, Math.floor((now - at) / DAY))
}

function pct(part: number, total: number): string {
  if (!total) return '—'
  return `${Math.round((part / total) * 100)}%`
}

/**
 * 把一家店的经营快照拼成报告段（P2.3）。
 *
 * 硬要求：
 *  · 必须有**元数据快照**（页面日期、判据、采集时间、适配器版本）；只有数值没有元数据时不猜口径；
 *  · 数值逐项复核（整数、非负、在范围内），不合格的按「未采集」，绝不落 0；
 *  · 只取元数据里列出的周期——库里多出来的历史周期不混进来。
 */
function buildBusiness(rows: StoreHealthBusinessRow[], now: number): StoreHealthBusiness | null {
  const metaRow = rows.find(row => row.metric === KUAISHOU_META_METRIC)
  if (!metaRow) return null
  const parsed = kuaishouMetaSchema.safeParse(metaRow.value)
  if (!parsed.success) return null
  const meta = parsed.data
  const byMetric = new Map(rows.map(row => [row.metric, row] as const))
  const periods: StoreHealthBusinessPeriod[] = []
  for (const metaPeriod of meta.periods) {
    const values: StoreHealthBusinessValue[] = []
    for (const field of KUAISHOU_FIELDS) {
      const row = byMetric.get(kuaishouMetricKey(metaPeriod.periodType, field.key))
      const numeric = typeof row?.value === 'number' && Number.isFinite(row.value) ? row.value : null
      const usable = numeric != null && isKuaishouValueInRange(field, numeric)
      values.push({
        key: field.key,
        label: field.label,
        status: usable ? 'VALUE' : 'NULL',
        value: usable ? numeric : null,
        unit: field.unit
      })
    }
    periods.push({
      periodType: metaPeriod.periodType,
      periodStart: metaPeriod.periodStart,
      periodEnd: metaPeriod.periodEnd,
      criterion: metaPeriod.criterion,
      values
    })
  }
  if (!periods.length) return null
  const ageDays = Math.max(0, Math.floor((now - meta.collectedAt) / DAY))
  return {
    platform: meta.platform.slice(0, 40),
    collectedAt: meta.collectedAt,
    ageDays,
    stale: ageDays > STALE_BUSINESS_DAYS,
    adapterVersion: meta.adapterVersion,
    periods,
    note: '页面日期范围来自快手生意通商品总览；金额为整数分；页面显示「-」的字段按未采集处理。'
  }
}

type CheckDraft = StoreHealthCheck

export function analyzeStoreHealth(input: StoreHealthCollected, now: number): StoreHealthAnalysis {
  const evidence = new EvidenceLog()
  const risks: StoreHealthFinding[] = []
  const observations: StoreHealthFinding[] = []
  const opportunities: StoreHealthFinding[] = []
  const gaps: StoreHealthGap[] = []
  const actions: StoreHealthAction[] = []
  const findingKeys = new Set<string>()
  const storeDrafts: Array<{ row: StoreHealthStoreRow; checks: CheckDraft[]; score: number | null; formula: string }> = []

  const addRisk = (severity: Exclude<StoreHealthSeverity, 'OBS'>, key: string, title: string, detail: string, storeIds: string[], evidenceIds: string[], action: string) => {
    if (findingKeys.has(key) || risks.length >= STORE_HEALTH_MAX_RISKS) return
    findingKeys.add(key)
    risks.push({
      id: `risk_${risks.length + 1}`,
      severity,
      title: title.slice(0, 80),
      detail: detail.slice(0, 400),
      storeIds: storeIds.slice(0, 8),
      evidenceIds: evidenceIds.slice(0, 8),
      action: action.slice(0, 300)
    })
  }
  const addObservation = (key: string, title: string, detail: string, storeIds: string[], evidenceIds: string[]) => {
    if (findingKeys.has(key) || observations.length >= STORE_HEALTH_MAX_OBSERVATIONS) return
    findingKeys.add(key)
    observations.push({
      id: `obs_${observations.length + 1}`,
      severity: 'OBS',
      title: title.slice(0, 80),
      detail: detail.slice(0, 400),
      storeIds: storeIds.slice(0, 8),
      evidenceIds: evidenceIds.slice(0, 8),
      action: ''
    })
  }
  const addOpportunity = (key: string, title: string, detail: string, storeIds: string[], evidenceIds: string[], action: string) => {
    if (findingKeys.has(key) || opportunities.length >= STORE_HEALTH_MAX_OPPORTUNITIES) return
    findingKeys.add(key)
    opportunities.push({
      id: `opp_${opportunities.length + 1}`,
      severity: 'OBS',
      title: title.slice(0, 80),
      detail: detail.slice(0, 400),
      storeIds: storeIds.slice(0, 8),
      evidenceIds: evidenceIds.slice(0, 8),
      action: action.slice(0, 300)
    })
  }
  const addGap = (key: string, dimension: string, label: string, reason: string, suggestedAction: string, evidenceIds: string[]) => {
    if (gaps.length >= STORE_HEALTH_MAX_GAPS || gaps.some(gap => gap.id === `gap_${key}`)) return
    gaps.push({
      id: `gap_${key}`,
      dimension: dimension.slice(0, 40),
      label: label.slice(0, 60),
      reason: reason.slice(0, 300),
      suggestedAction: suggestedAction.slice(0, 300),
      evidenceIds: evidenceIds.slice(0, 6)
    })
  }
  const addAction = (key: string, day: number, title: string, detail: string, storeIds: string[], evidenceIds: string[]) => {
    if (actions.length >= STORE_HEALTH_MAX_ACTIONS || actions.some(item => item.id === `act_${key}`)) return
    actions.push({
      id: `act_${key}`,
      day: Math.min(7, Math.max(1, day)),
      title: title.slice(0, 80),
      detail: detail.slice(0, 300),
      storeIds: storeIds.slice(0, 8),
      evidenceIds: evidenceIds.slice(0, 8)
    })
  }

  // ---- 只读工具失败 → 明确的「未采集」，不是静默跳过 ----
  for (const failure of input.toolFailures) {
    addGap(`tool_${failure.id}`, failure.id, failure.label, `工具读取失败（${failure.reason === 'TABLE_MISSING' ? '数据表不存在' : '查询失败'}）：${failure.message}`, '该维度暂时无法纳入体检，其他检查不受影响。', [])
  }

  const activeStores = input.stores.filter(store => store.deletedAt === null && store.status !== 'archived')
  const archivedCount = input.stores.filter(store => store.deletedAt === null && store.status === 'archived').length
  const profileByStore = new Map(input.profiles.map(row => [row.storeId, row]))
  const proxyByStore = new Map(input.proxies.map(row => [row.storeId, row]))
  const serviceByStore = new Map(input.checks.map(row => [row.storeId, row]))
  const taskByStore = new Map(input.taskStats.map(row => [row.storeId, row]))
  const jobsByStore = new Map<string, StoreHealthAgentJobRow[]>()
  for (const job of input.jobs) {
    if (!job.storeId) continue
    const list = jobsByStore.get(job.storeId) || []
    list.push(job)
    jobsByStore.set(job.storeId, list)
  }
  const businessRowsByStore = new Map<string, StoreHealthBusinessRow[]>()
  for (const row of input.business) {
    const list = businessRowsByStore.get(row.storeId) || []
    list.push(row)
    businessRowsByStore.set(row.storeId, list)
  }
  const businessByStore = new Map<string, StoreHealthBusiness>()
  for (const [storeId, rows] of businessRowsByStore) {
    const business = buildBusiness(rows, now)
    if (business) businessByStore.set(storeId, business)
  }

  const subjectSnapshots = new Map<string, number>()
  for (const snapshot of input.snapshots) {
    const current = subjectSnapshots.get(snapshot.storeId)
    if (!current || snapshot.capturedAt > current) subjectSnapshots.set(snapshot.storeId, snapshot.capturedAt)
  }

  for (const store of activeStores) {
    const checks: CheckDraft[] = []
    const storeEv = evidence.add('stores', store.id, 'status,admin_url,license_*,owner,tags_json', store.updatedAt, '店铺基础信息（不含页面与登录态）')
    const statusLabel = storeStatusLabel(store.status)

    // 1. 登录态
    if (store.status === 'online') {
      checks.push({ id: 'login', label: '登录态', level: 'ok', detail: '在线', weight: 3, evidenceIds: ids([storeEv]) })
    } else if (store.status === 'needs_login') {
      checks.push({ id: 'login', label: '登录态', level: 'risk', detail: '登录失效', weight: 3, evidenceIds: ids([storeEv]) })
      addRisk('P0', `login:${store.id}`, `「${store.name}」需要重新登录`, '店铺状态为「登录失效」，任务、采集与客服检查都会在此店中断。', [store.id], ids([storeEv]), `在店铺工作台打开「${store.name}」，完成扫码或账号登录后，再跑一次体检。`)
    } else if (store.status === 'incomplete') {
      checks.push({ id: 'login', label: '登录态', level: 'risk', detail: '店铺未配置完整', weight: 3, evidenceIds: ids([storeEv]) })
      addRisk('P1', `incomplete:${store.id}`, `「${store.name}」配置未完成`, '店铺仍处于未配置状态，后台地址或平台信息缺失，无法进入日常使用。', [store.id], ids([storeEv]), '在店铺管理里补齐平台与后台地址，保存后再打开店铺确认可访问。')
    } else if (store.status === 'proxy_error') {
      checks.push({ id: 'login', label: '登录态', level: 'risk', detail: '代理异常', weight: 3, evidenceIds: ids([storeEv]) })
      addRisk('P1', `proxy_error:${store.id}`, `「${store.name}」代理异常`, '店铺标记为代理异常，打开后可能无法连接平台后台。', [store.id], ids([storeEv]), '在店铺设置里检查代理绑定或改为直连，再重新打开店铺。')
    } else if (store.status === 'offline') {
      checks.push({ id: 'login', label: '登录态', level: 'warn', detail: '离线', weight: 3, evidenceIds: ids([storeEv]) })
      addRisk('P2', `offline:${store.id}`, `「${store.name}」当前离线`, '店铺状态为离线；如果这是长期未使用，建议归档，避免混在日常店里。', [store.id], ids([storeEv]), '打开店铺确认能否正常访问；长期不用就归档。')
    } else if (store.status === 'launching') {
      checks.push({ id: 'login', label: '登录态', level: 'warn', detail: '启动中', weight: 3, evidenceIds: ids([storeEv]) })
    } else {
      checks.push({ id: 'login', label: '登录态', level: 'warn', detail: statusLabel, weight: 3, evidenceIds: ids([storeEv]) })
    }

    // 2. 后台地址
    if (store.adminUrl.trim()) {
      checks.push({ id: 'backend', label: '后台地址', level: 'ok', detail: '已填写', weight: 2, evidenceIds: ids([storeEv]) })
    } else {
      checks.push({ id: 'backend', label: '后台地址', level: 'risk', detail: '缺失', weight: 2, evidenceIds: ids([storeEv]) })
      addRisk('P1', `backend:${store.id}`, `「${store.name}」缺少后台地址`, '没有后台地址就无法打开店铺，也无法执行任何任务。', [store.id], ids([storeEv]), '在店铺管理里填写该平台后台首页地址。')
    }

    // 3. 主体资质
    const hasName = !!store.licenseName
    const hasNo = !!store.licenseNo
    if (hasName && hasNo) {
      checks.push({ id: 'subject', label: '主体资质', level: 'ok', detail: '名称与代码已登记', weight: 2, evidenceIds: ids([storeEv]) })
    } else if (hasName || hasNo) {
      checks.push({ id: 'subject', label: '主体资质', level: 'warn', detail: hasName ? '缺统一社会信用代码' : '缺主体名称', weight: 2, evidenceIds: ids([storeEv]) })
      addRisk('P2', `subject_partial:${store.id}`, `「${store.name}」主体信息不完整`, '只登记了主体名称或代码中的一项，导出与资质核对时会缺字段。', [store.id], ids([storeEv]), '在店铺管理里补齐营业执照名称与统一社会信用代码。')
    } else {
      checks.push({ id: 'subject', label: '主体资质', level: 'warn', detail: '未登记', weight: 2, evidenceIds: ids([storeEv]) })
      addRisk('P2', `subject_missing:${store.id}`, `「${store.name}」未登记主体信息`, '店铺没有营业执照名称与统一社会信用代码，跨店资质核对无法进行。', [store.id], ids([storeEv]), '在店铺管理里补充主体名称与统一社会信用代码（可手填，也可在店铺页采集后回填）。')
    }

    // 4. 负责人
    if (store.owner) {
      checks.push({ id: 'owner', label: '负责人', level: 'ok', detail: '已设置', weight: 1, evidenceIds: ids([storeEv]) })
    } else {
      checks.push({ id: 'owner', label: '负责人', level: 'warn', detail: '未设置', weight: 1, evidenceIds: ids([storeEv]) })
      addObservation(`owner:${store.id}`, `「${store.name}」未设置负责人`, '店铺较多时，出问题不容易找到对接人。', [store.id], ids([storeEv]))
    }

    // 5. 浏览器环境
    const profile = profileByStore.get(store.id)
    if (!profile) {
      checks.push({ id: 'profile', label: '浏览器环境', level: 'risk', detail: '缺少环境配置', weight: 2, evidenceIds: ids([storeEv]) })
      addRisk('P1', `profile:${store.id}`, `「${store.name}」缺少浏览器环境`, '没有环境配置时无法为该店启动独立浏览器，登录态也没有隔离空间。', [store.id], ids([storeEv]), '在店铺管理里重新初始化该店的浏览器环境。')
    } else {
      const profileEv = evidence.add('browser_profiles', store.id, 'locked,language,timezone,screen_*', profile.updatedAt, '浏览器环境配置摘要')
      const incomplete = !profile.language || !profile.timezone || !profile.screenWidth || !profile.screenHeight
      if (incomplete) {
        checks.push({ id: 'profile', label: '浏览器环境', level: 'warn', detail: '配置字段不完整', weight: 2, evidenceIds: ids([profileEv]) })
        addRisk('P2', `profile_partial:${store.id}`, `「${store.name}」浏览器环境字段不完整`, '语言、时区或分辨率缺失，页面表现可能与其他店不一致。', [store.id], ids([profileEv]), '在店铺设置里重新生成环境配置，或补齐缺失字段。')
      } else {
        checks.push({ id: 'profile', label: '浏览器环境', level: 'ok', detail: profile.locked ? '配置完整（已锁定）' : '配置完整', weight: 2, evidenceIds: ids([profileEv]) })
      }
    }

    // 6. 网络
    const proxy = proxyByStore.get(store.id)
    if (!proxy || !proxy.proxyId) {
      checks.push({ id: 'proxy', label: '网络', level: 'ok', detail: '直连（未绑定代理）', weight: 1, evidenceIds: ids([storeEv]) })
    } else if (proxy.proxyStatus && !['ready', 'ok', 'healthy'].includes(proxy.proxyStatus)) {
      const proxyEv = evidence.add('store_proxies', store.id, 'proxy_id,mode,proxy_status', proxy.updatedAt, '代理绑定摘要')
      checks.push({ id: 'proxy', label: '网络', level: 'warn', detail: `代理状态：${proxy.proxyStatus}`, weight: 1, evidenceIds: ids([proxyEv]) })
      addRisk('P2', `proxy_status:${store.id}`, `「${store.name}」代理状态异常`, `代理当前状态为 ${proxy.proxyStatus}，打开店铺可能失败。`, [store.id], ids([proxyEv]), '在代理管理里检查该代理，或临时改为直连后重试。')
    } else {
      const proxyEv = evidence.add('store_proxies', store.id, 'proxy_id,mode,proxy_status', proxy.updatedAt, '代理绑定摘要')
      checks.push({ id: 'proxy', label: '网络', level: 'ok', detail: '已绑定代理', weight: 1, evidenceIds: ids([proxyEv]) })
    }

    // 7. 主体信息采集
    const subjectAt = subjectSnapshots.get(store.id)
    if (!subjectAt) {
      checks.push({ id: 'subject_collection', label: '主体采集', level: 'unknown', detail: '未采集', weight: 1, evidenceIds: [] })
    } else {
      const snapshotEv = evidence.add('store_snapshots', store.id, 'entity.name,entity.no,captured_at', subjectAt, '主体信息快照时间')
      const age = daysSince(now, subjectAt)
      if (age != null && age > STALE_SUBJECT_DAYS) {
        checks.push({ id: 'subject_collection', label: '主体采集', level: 'warn', detail: `${age} 天前采集`, weight: 1, evidenceIds: ids([snapshotEv]) })
        addRisk('P2', `subject_stale:${store.id}`, `「${store.name}」主体信息超过 ${STALE_SUBJECT_DAYS} 天未更新`, `最后一次主体快照距今 ${age} 天。`, [store.id], ids([snapshotEv]), '打开店铺页重新采集主体信息，确认营业执照没有变更。')
      } else {
        checks.push({ id: 'subject_collection', label: '主体采集', level: 'ok', detail: age == null ? '已采集' : `${age} 天前采集`, weight: 1, evidenceIds: ids([snapshotEv]) })
      }
    }

    // 8. 客服消息监控
    const service = serviceByStore.get(store.id)
    if (!service) {
      checks.push({ id: 'service', label: '客服监控', level: 'unknown', detail: '未采集', weight: 2, evidenceIds: [] })
    } else {
      const serviceEv = evidence.add('customer_checks', store.id, 'status,unread_count,captured_at', service.capturedAt, '最后一次客服检查摘要')
      const ageHours = Math.floor((now - service.capturedAt) / (60 * 60 * 1000))
      if (ageHours > STALE_SERVICE_HOURS) {
        checks.push({ id: 'service', label: '客服监控', level: 'warn', detail: `${Math.floor(ageHours / 24)} 天前检查`, weight: 2, evidenceIds: ids([serviceEv]) })
        addRisk('P2', `service_stale:${store.id}`, `「${store.name}」客服检查已过期`, `最后一次检查距今约 ${Math.floor(ageHours / 24)} 天，期间的新咨询没有被记录。`, [store.id], ids([serviceEv]), '进入客服工作区确认监控正常，再检查一次。')
      } else if (service.unreadCount > 0) {
        checks.push({ id: 'service', label: '客服监控', level: 'warn', detail: `有 ${service.unreadCount} 条未读`, weight: 2, evidenceIds: ids([serviceEv]) })
      } else {
        checks.push({ id: 'service', label: '客服监控', level: 'ok', detail: '正常', weight: 2, evidenceIds: ids([serviceEv]) })
      }
    }

    // 9. 任务运行
    const task = taskByStore.get(store.id)
    if (!task || task.total === 0) {
      checks.push({ id: 'tasks', label: '任务运行', level: 'unknown', detail: '近 14 天未运行', weight: 2, evidenceIds: [] })
    } else {
      const taskEv = evidence.add('task_runs', store.id, 'status,started_at', task.lastStartedAt, '近 14 天任务运行统计')
      const failureRate = task.failed / task.total
      if (failureRate >= 0.3 && task.total >= 3) {
        checks.push({ id: 'tasks', label: '任务运行', level: 'risk', detail: `失败 ${task.failed}/${task.total}`, weight: 2, evidenceIds: ids([taskEv]) })
        addRisk('P1', `task_fail:${store.id}`, `「${store.name}」任务失败率偏高`, `近 14 天运行 ${task.total} 次、失败 ${task.failed} 次（失败率 ${pct(task.failed, task.total)}）。`, [store.id], ids([taskEv]), '在任务中心查看最近失败步骤，先修页面或登录态，再重试。')
      } else {
        checks.push({ id: 'tasks', label: '任务运行', level: 'ok', detail: `${task.total} 次运行，失败 ${task.failed} 次`, weight: 2, evidenceIds: ids([taskEv]) })
      }
    }

    // 10. Agent 派单
    const jobs = jobsByStore.get(store.id) || []
    const blocked = jobs.filter(job => job.status === 'blocked_permission')
    const recovery = jobs.filter(job => job.status === 'recovery_required')
    if (!jobs.length) {
      checks.push({ id: 'agent', label: 'Agent 记录', level: 'unknown', detail: '近 30 天无派单', weight: 1, evidenceIds: [] })
    } else if (blocked.length || recovery.length) {
      const jobEv = evidence.add('agent_jobs', (blocked[0] || recovery[0]).id, 'status,risk', (blocked[0] || recovery[0]).createdAt, 'Agent 派单结果摘要')
      checks.push({ id: 'agent', label: 'Agent 记录', level: 'risk', detail: `${blocked.length + recovery.length} 条待处理`, weight: 1, evidenceIds: ids([jobEv]) })
      addRisk('P1', `agent_blocked:${store.id}`, `「${store.name}」有 Agent 派单被阻塞`, `近 30 天有 ${blocked.length} 条权限受阻、${recovery.length} 条需要恢复。`, [store.id], ids([jobEv]), '在 Agent 任务列表查看阻塞原因，处理权限或恢复后再重新派发。')
    } else {
      const jobEv = evidence.add('agent_jobs', jobs[0].id, 'status,risk', jobs[0].createdAt, 'Agent 派单结果摘要')
      checks.push({ id: 'agent', label: 'Agent 记录', level: 'ok', detail: `近 30 天 ${jobs.length} 条派单`, weight: 1, evidenceIds: ids([jobEv]) })
    }

    // 11. 经营数据（P2.3：读本机快照；过期如实提示，不推算）
    const business = businessByStore.get(store.id) || null
    if (!business) {
      checks.push({ id: 'business', label: '经营数据', level: 'unknown', detail: '未采集', weight: 2, evidenceIds: [] })
      if (store.platform === '快手小店') {
        addGap(`business_missing:${store.id}`, 'business', `「${store.name}」经营数据未采集`, '这家快手店还没有本机经营快照，报告给不出成交与退款口径。', '在 AI 助手页选中该店，点「采集经营数据」（只读，写入本机快照）。', [])
      }
    } else {
      const businessEv = evidence.add('store_snapshots', `${store.id}:${business.adapterVersion}`, 'sales.kuaishou.*,captured_at', business.collectedAt, '经营指标快照（7日/30日，整数分）')
      const detail = business.ageDays === 0 ? '今天采集' : `${business.ageDays} 天前采集`
      if (business.stale) {
        checks.push({ id: 'business', label: '经营数据', level: 'warn', detail, weight: 2, evidenceIds: ids([businessEv]) })
        addGap(`business_stale:${store.id}`, 'business', `「${store.name}」经营数据已过期`, `最后一次采集在 ${business.ageDays} 天前（截至 ${business.periods[business.periods.length - 1]?.periodEnd || '—'}）。`, '重新采集一次经营数据，再跑体检。', ids([businessEv]))
      } else {
        checks.push({ id: 'business', label: '经营数据', level: 'ok', detail, weight: 2, evidenceIds: ids([businessEv]) })
      }
    }

    const covered = checks.filter(check => check.level !== 'unknown')
    const coveredWeight = covered.reduce((sum, check) => sum + check.weight, 0)
    const earned = covered.reduce((sum, check) => sum + check.weight * (check.level === 'ok' ? 1 : check.level === 'warn' ? 0.5 : 0), 0)
    const totalWeight = checks.reduce((sum, check) => sum + check.weight, 0)
    const score = coveredWeight >= MIN_STORE_WEIGHT ? Math.round((earned / coveredWeight) * 100) : null
    const formula = score == null
      ? `已覆盖权重 ${coveredWeight}/${totalWeight}，不足 ${MIN_STORE_WEIGHT}，不给出单店分`
      : `覆盖 ${coveredWeight}/${totalWeight} 权重，得分 ${score}`
    storeDrafts.push({ row: store, checks, score, formula })
  }

  // ---- 跨店观察 ----
  const licenseGroups = new Map<string, string[]>()
  for (const store of activeStores) {
    const key = (store.licenseNo || '').replace(/\s+/g, '').toUpperCase()
    if (!key) continue
    licenseGroups.set(key, [...(licenseGroups.get(key) || []), store.id])
  }
  for (const [, storeIds] of licenseGroups) {
    if (storeIds.length < 2) continue
    const names = storeIds.map(id => activeStores.find(store => store.id === id)?.name || id)
    const first = activeStores.find(store => store.id === storeIds[0])
    const ev = first ? evidence.add('stores', first.id, 'license_no', first.updatedAt, '主体代码比对（只在内存中归一，不落库）') : null
    addObservation('subject_shared', `${storeIds.length} 家店使用同一主体`, `${names.join('、')} 共用同一个统一社会信用代码；跨店核对资质时按同一主体处理。`, storeIds, ids([ev]))
  }

  const noTags = activeStores.filter(store => store.tagsJson.replace(/\s+/g, '') === '[]')
  if (noTags.length) addObservation('no_tags', `${noTags.length} 家店没有标签`, '店铺多起来后，标签是筛选与分组的主要依据。', noTags.map(store => store.id).slice(0, 8), [])
  const noGroup = activeStores.filter(store => !store.groupName)
  if (noGroup.length) addObservation('no_group', `${noGroup.length} 家店未分组`, '未分组店铺会全部堆在默认列表里。', noGroup.map(store => store.id).slice(0, 8), [])
  const dormant = activeStores.filter(store => {
    const age = daysSince(now, store.lastActiveAt)
    return age != null && age > DORMANT_DAYS
  })
  if (dormant.length) addObservation('dormant', `${dormant.length} 家店超过 ${DORMANT_DAYS} 天未活跃`, dormant.map(store => store.name).join('、'), dormant.map(store => store.id).slice(0, 8), [])
  if (archivedCount) addObservation('archived', `${archivedCount} 家店已归档`, '归档店铺不参与本次体检评分。', [], [])

  if (input.audit.total > 0) {
    const auditEv = evidence.add('audit_failures', 'audit:7d', 'action,count', null, '近 7 天失败审计记录聚合')
    const top = input.audit.actions.slice(0, 3).map(row => `${AUDIT_ACTION_LABELS[row.action] || row.action} ${row.count}`).join('、')
    addObservation('audit_failures', `近 7 天有 ${input.audit.total} 条失败审计记录`, `集中在：${top}。失败记录里包含被拒绝的旧接口调用与用户取消，不等于故障，需逐条判断。`, [], ids([auditEv]))
  }

  // ---- 机会 ----
  const unreadStores = input.checks.filter(check => check.unreadCount > 0 && activeStores.some(store => store.id === check.storeId))
  const unreadTotal = unreadStores.reduce((sum, check) => sum + check.unreadCount, 0)
  if (unreadTotal > 0) {
    const names = unreadStores.map(check => `${activeStores.find(store => store.id === check.storeId)?.name || check.storeId} ${check.unreadCount} 条`).join('、')
    const ev = evidence.add('customer_checks', unreadStores[0].storeId, 'unread_count,captured_at', unreadStores[0].capturedAt, '未读咨询计数')
    addOpportunity('unread', `有 ${unreadTotal} 条未读咨询可以立即响应`, `${names}。响应速度是店铺体验最直接的变量。`, unreadStores.map(check => check.storeId), ids([ev]), '按未读数从高到低进入对应店铺客服工作区处理。')
  }

  const totalRuns = input.taskStats.reduce((sum, row) => sum + row.total, 0)
  const totalSucceeded = input.taskStats.reduce((sum, row) => sum + row.succeeded, 0)
  if (totalRuns >= 5 && totalSucceeded / totalRuns >= 0.9) {
    const ev = evidence.add('task_runs', 'task_runs:14d', 'status', null, '近 14 天任务运行聚合')
    addOpportunity('task_base', `任务自动化基础稳定（成功率 ${pct(totalSucceeded, totalRuns)}）`, `近 14 天共 ${totalRuns} 次运行、成功 ${totalSucceeded} 次，可以把重复的巡检固化成定时任务。`, [], ids([ev]), '挑一个每天都要看的页面，做成定时任务并观察一周。')
  }

  const subjectComplete = activeStores.filter(store => store.licenseName && store.licenseNo)
  if (subjectComplete.length) {
    const ev = subjectComplete[0] ? evidence.add('stores', subjectComplete[0].id, 'license_name,license_no', subjectComplete[0].updatedAt, '主体信息登记状态') : null
    addOpportunity('subject_ready', `${subjectComplete.length} 家店已登记完整主体信息`, '开新店、做资质复用或统一品牌时可以直接取用。', subjectComplete.map(store => store.id).slice(0, 8), ids([ev]), '把主体信息整理成一份资质清单，新店直接用。')
  }

  const monitored = activeStores.filter(store => serviceByStore.has(store.id))
  if (monitored.length && monitored.length === activeStores.length) {
    addOpportunity('service_all', '客服检查覆盖全部在营店铺', '消息监控在每个店都有记录，未读变化可以被及时发现。', monitored.map(store => store.id), [], '保持客服工作区在工作时段开着，未读提醒才连续。')
  }

  // ---- 数据缺口（未采集） ----
  const noService = activeStores.filter(store => !serviceByStore.has(store.id))
  if (noService.length) {
    addGap('service', 'service', `${noService.length} 家店没有客服检查记录`, `${noService.map(store => store.name).join('、')} 从未产生客服检查记录，无法判断未读与响应情况。`, '进入客服工作区确认监控能正常启动；浏览器需保持打开。', [])
  }
  const noSubject = activeStores.filter(store => !subjectSnapshots.has(store.id))
  if (noSubject.length) {
    addGap('subject', 'subject', `${noSubject.length} 家店主体信息未采集`, `${noSubject.map(store => store.name).join('、')} 没有主体信息快照，报告只能记录手填字段。`, '在店铺页执行一次主体采集，或在店铺管理里手工补齐。', [])
  }
  const noTasks = activeStores.filter(store => !(taskByStore.get(store.id)?.total))
  if (noTasks.length) {
    addGap('tasks', 'tasks', `${noTasks.length} 家店近 14 天没有任务运行`, '没有运行记录就无法判断这些店铺的自动化是否可用。', '挑一家店跑一个只读任务（例如读取页面标题），确认执行链路通畅。', [])
  }

  for (const entry of input.catalog) {
    const meta = CATALOG_GAP[entry.table] || { label: entry.table, note: entry.table }
    const ev = evidence.add('catalog', entry.table, 'exists,rows', null, '数据表可用性检查')
    if (!entry.exists) {
      addGap(`catalog_${entry.table}`, entry.table, `${meta.label}未采集`, `本机没有${meta.note}，P1 体检不打开平台后台，因此无法给出该类数据。`, '需要先在对应后台完成采集或手工录入；当前版本的体检不会自动执行。', ids([ev]))
    } else if (entry.rows === 0) {
      addGap(`catalog_empty_${entry.table}`, entry.table, `${meta.label}为空`, `${meta.note}存在但没有任何记录，报告按「未采集」处理，不按 0 计算。`, '如需纳入体检，先在对应入口导入或采集一次数据。', ids([ev]))
    }
  }

  addGap('platform', 'platform', '平台后台实时数据', 'P1 只读本机数据库，不打开店铺页面，因此无法核对平台实时销量、流量、处罚与活动状态。', '需要平台实时数据时，用任务采集或手工查看后台；本报告不会推算这些数字。', [])

  const businessPlatforms = Array.from(new Set(activeStores.filter(store => store.platform !== '快手小店').map(store => store.platform)))
  if (businessPlatforms.length) {
    addGap('business_platforms', 'business', '经营数据只接入了快手小店', `${businessPlatforms.join('、')} 还没有只读采集适配器，这些店铺的经营数据按「未采集」处理。`, 'P3 再逐个平台接入；不要拿别的平台数字补。', [])
  }

  // 风险按严重度排序（同级别保持发现顺序）：列表第一屏必须是今天要处理的事。
  risks.sort((a, b) => (SEVERITY_ORDER[a.severity] ?? 9) - (SEVERITY_ORDER[b.severity] ?? 9))

  // ---- 7 日行动 ----
  const ordered = [...risks]
  ordered.forEach((risk, index) => {
    const day = risk.severity === 'P0' ? 1 : risk.severity === 'P1' ? 1 + (index % 3) : 3 + (index % 4)
    addAction(risk.id, day, risk.action ? risk.title.replace(/^「([^」]+)」/, '$1：') : risk.title, risk.action || risk.detail, risk.storeIds, risk.evidenceIds)
  })
  if (noService.length) addAction('service_gap', 2, '确认客服消息监控可用', '挑一家店进入客服工作区，确认能产生检查记录；这是后续未读提醒的基础。', noService.map(store => store.id), [])
  if (noSubject.length) addAction('subject_gap', 3, '补齐主体信息', '在店铺管理或店铺页补齐营业执照名称与统一社会信用代码。', noSubject.map(store => store.id), [])
  if (!activeStores.length) addAction('empty', 1, '先建一家店铺', '本机还没有在营店铺，建店并配置浏览器环境后再体检。', [], [])

  actions.sort((a, b) => a.day - b.day)

  // ---- 总分 ----
  const allChecks = storeDrafts.flatMap(draft => draft.checks)
  const coveredChecks = allChecks.filter(check => check.level !== 'unknown')
  const coveredWeight = coveredChecks.reduce((sum, check) => sum + check.weight, 0)
  const totalWeight = allChecks.reduce((sum, check) => sum + check.weight, 0)
  const earned = coveredChecks.reduce((sum, check) => sum + check.weight * (check.level === 'ok' ? 1 : check.level === 'warn' ? 0.5 : 0), 0)
  const coverageRatio = totalWeight ? coveredWeight / totalWeight : 0
  const scoreValue = storeDrafts.length && coverageRatio >= 0.6 ? Math.round((earned / coveredWeight) * 100) : null
  const excluded = Array.from(new Set(allChecks.filter(check => check.level === 'unknown').map(check => check.label)))
  for (const entry of input.catalog) {
    const meta = CATALOG_GAP[entry.table]
    if (meta && (entry.rows === 0 || !entry.exists)) excluded.push(meta.label)
  }
  if (!input.catalog.length) excluded.push('经营数据表')
  const score: StoreHealthScore = {
    value: scoreValue,
    formula: SCORE_FORMULA,
    coveredWeight,
    totalWeight,
    excludedDimensions: excluded.slice(0, 20)
  }

  const p0 = risks.filter(risk => risk.severity === 'P0').length
  const p1 = risks.filter(risk => risk.severity === 'P1').length
  const p2 = risks.filter(risk => risk.severity === 'P2').length
  const coverageText = totalWeight ? `覆盖 ${coveredWeight}/${totalWeight} 项权重（${Math.round(coverageRatio * 100)}%）` : '没有任何可评估的检查项'
  const verdict = !activeStores.length
    ? '本机还没有在营店铺，先在店铺管理里建店并配置环境。'
    : scoreValue == null
      ? `本次只完成 ${coverageText}，暂不给出总分；先补齐标为「未采集」的数据。`
      : `共 ${activeStores.length} 家在营店铺，健康分 ${scoreValue}/100（${coverageText}）。${p0 ? `P0 ${p0} 项需要今天处理：${risks.find(risk => risk.severity === 'P0')?.title}。` : p1 ? `最优先处理：${risks.find(risk => risk.severity === 'P1')?.title}。` : '没有阻断性问题，按下面 7 日行动推进即可。'}`

  const stores: StoreHealthStore[] = storeDrafts.slice(0, 50).map(draft => ({
    storeId: draft.row.id,
    name: draft.row.name.slice(0, 80),
    platform: draft.row.platform.slice(0, 40),
    status: draft.row.status,
    statusLabel: storeStatusLabel(draft.row.status),
    score: draft.score,
    scoreFormula: draft.formula,
    checks: draft.checks,
    business: businessByStore.get(draft.row.id) || null,
    findingIds: [...risks, ...observations, ...opportunities].filter(item => item.storeIds.includes(draft.row.id)).map(item => item.id).slice(0, 20)
  }))

  return {
    stores,
    score,
    verdict: verdict.slice(0, 200),
    counts: { p0, p1, p2, observations: observations.length, gaps: gaps.length, opportunities: opportunities.length },
    risks: risks.slice(0, STORE_HEALTH_MAX_RISKS),
    observations: observations.slice(0, STORE_HEALTH_MAX_OBSERVATIONS),
    opportunities: opportunities.slice(0, STORE_HEALTH_MAX_OPPORTUNITIES),
    actions: actions.slice(0, STORE_HEALTH_MAX_ACTIONS),
    gaps: gaps.slice(0, STORE_HEALTH_MAX_GAPS),
    evidence: evidence.snapshot()
  }
}

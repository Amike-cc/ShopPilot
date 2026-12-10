import { describe, expect, it } from 'vitest'
import { kuaishouPointScript, kuaishouStateScript } from '../../apps/desktop/src/main/services/store-collect/kuaishou-page-scripts'
import {
  KUAISHOU_FIELDS,
  KUAISHOU_LIMITS,
  KUAISHOU_META_METRIC,
  KUAISHOU_PERIODS,
  evaluateKuaishouPeriod,
  formatKuaishouCollectResult,
  isKuaishouSnapshotMetric,
  isKuaishouValueInRange,
  kuaishouInclusiveDays,
  kuaishouMetricKey,
  kuaishouSourceUrlHash,
  normalizeKuaishouValue,
  parseKuaishouDateRange,
  type KuaishouCollectResult
} from '@shared/kuaishou-collect'

const gmv = KUAISHOU_FIELDS[0]
const refundOrders = KUAISHOU_FIELDS[4]

describe('快手只读采集：日期与周期判据', () => {
  it('从日期筛选文本取起止日期；只有一个日期视为单日', () => {
    expect(parseKuaishouDateRange('2026-12-02\n2026-12-08\n实时\n近1日\n近7日')).toEqual({ start: '2026-12-02', end: '2026-12-08' })
    expect(parseKuaishouDateRange('2026-12-08 2026-12-08')).toEqual({ start: '2026-12-08', end: '2026-12-08' })
    expect(parseKuaishouDateRange('2026-12-08')).toEqual({ start: '2026-12-08', end: '2026-12-08' })
    expect(parseKuaishouDateRange('没有日期')).toBeNull()
  })

  it('起止日期按含首尾计算：近7日=7天、近30日=30天', () => {
    expect(kuaishouInclusiveDays('2026-12-02', '2026-12-08')).toBe(7)
    expect(kuaishouInclusiveDays('2026-11-09', '2026-12-08')).toBe(30)
    expect(kuaishouInclusiveDays('2026-12-08', '2026-12-02')).toBeNull()
  })

  it('日期范围匹配目标周期即通过，不依赖值变化（全 0 也能判定）', () => {
    const state = { dateText: '2026-12-02 2026-12-08 实时 近7日 近30日', controls: [] }
    const result = evaluateKuaishouPeriod(KUAISHOU_PERIODS[0], state)
    expect(result).toMatchObject({ ok: true, criterion: 'DATE_RANGE', span: 7 })
  })

  it('日期范围与目标周期不符时失败（不会把 30 日标成 7 日）', () => {
    const state = { dateText: '2026-11-09 2026-12-08 实时 近7日 近30日', controls: [] }
    const result = evaluateKuaishouPeriod(KUAISHOU_PERIODS[0], state)
    expect(result.ok).toBe(false)
    expect(result.reason).toBe('DATE_RANGE_MISMATCH')
  })

  it('页面没有日期时才退回选中态，并且悬停蓝不算选中', () => {
    const selected = { dateText: '', controls: [{ label: '近7日', color: 'rgb(50, 107, 251)', hover: false }] }
    expect(evaluateKuaishouPeriod(KUAISHOU_PERIODS[0], selected)).toMatchObject({ ok: true, criterion: 'CONTROL_SELECTED' })

    const hovered = { dateText: '', controls: [{ label: '近7日', color: 'rgb(50, 107, 251)', hover: true }] }
    expect(evaluateKuaishouPeriod(KUAISHOU_PERIODS[0], hovered).ok).toBe(false)
  })
})

describe('快手只读采集：数值归一化与空值', () => {
  it('金额：元转整数分，支持 ¥ 前缀、千分位、万/亿', () => {
    expect(normalizeKuaishouValue(gmv, '¥ 1,234.50 较上周期 -')).toEqual({ status: 'VALUE', value: 123450, unit: 'MINOR_CNY' })
    expect(normalizeKuaishouValue(gmv, '1.2万 较上周期 -')).toEqual({ status: 'VALUE', value: 1200000, unit: 'MINOR_CNY' })
    expect(normalizeKuaishouValue(gmv, '0.01')).toEqual({ status: 'VALUE', value: 1, unit: 'MINOR_CNY' })
  })

  it('计数：整数，支持万/亿', () => {
    expect(normalizeKuaishouValue(KUAISHOU_FIELDS[1], '0 较上周期 -')).toEqual({ status: 'VALUE', value: 0, unit: 'COUNT' })
    expect(normalizeKuaishouValue(KUAISHOU_FIELDS[1], '1.2万')).toEqual({ status: 'VALUE', value: 12000, unit: 'COUNT' })
  })

  it('「-」只对允许为空的成交退款订单数是 null；其他字段是 INVALID', () => {
    expect(normalizeKuaishouValue(refundOrders, '- 较上周期 -')).toEqual({ status: 'NULL' })
    expect(normalizeKuaishouValue(gmv, '- 较上周期 -')).toMatchObject({ status: 'INVALID', reason: 'NULL_NOT_ALLOWED' })
  })

  it('负数、非数字、空串与超范围都拒绝，不猜 0', () => {
    expect(normalizeKuaishouValue(gmv, '-1')).toMatchObject({ status: 'INVALID', reason: 'NEGATIVE' })
    expect(normalizeKuaishouValue(gmv, 'abc')).toMatchObject({ status: 'INVALID', reason: 'NOT_NUMERIC' })
    expect(normalizeKuaishouValue(gmv, '')).toMatchObject({ status: 'INVALID', reason: 'EMPTY' })
    expect(normalizeKuaishouValue(gmv, '1000000001')).toMatchObject({ status: 'INVALID', reason: 'AMOUNT_TOO_LARGE' })
  })
})

describe('页面读数脚本：采集器与样例页共用同一份', () => {
  it('读数脚本覆盖 5 个标签与 4 个周期控件，且只读 DOM', () => {
    const script = kuaishouStateScript()
    for (const field of KUAISHOU_FIELDS) expect(script).toContain(field.label)
    for (const label of ['实时', '近1日', '近7日', '近30日']) expect(script).toContain(label)
    expect(script).toContain('getBoundingClientRect')
    expect(script).not.toContain('.click(')
    expect(script).not.toContain('fetch(')
  })

  it('周期点击脚本按精确文本定位，点不到就如实拒绝', () => {
    const script = kuaishouPointScript('近7日')
    expect(script).toContain('"近7日"')
    expect(script).toContain('NOT_HIT')
    expect(script).toContain('elementFromPoint')
  })
})

describe('快手落库口径：指标键、范围与地址指纹', () => {
  it('指标键带平台与周期，金额以 _minor 结尾', () => {
    expect(kuaishouMetricKey('LAST_7_DAYS', 'gmv')).toBe('sales.kuaishou.7d.gmv_minor')
    expect(kuaishouMetricKey('LAST_7_DAYS', 'paidOrders')).toBe('sales.kuaishou.7d.paid_orders')
    expect(kuaishouMetricKey('LAST_30_DAYS', 'refundOrders')).toBe('sales.kuaishou.30d.refund_orders')
  })

  it('只认本采集器自己的指标前缀（保留策略按它删行）', () => {
    expect(isKuaishouSnapshotMetric('sales.kuaishou.7d.gmv_minor')).toBe(true)
    expect(isKuaishouSnapshotMetric(KUAISHOU_META_METRIC)).toBe(true)
    expect(isKuaishouSnapshotMetric('entity.name')).toBe(false)
    expect(isKuaishouSnapshotMetric('sales.kuaishou2.x')).toBe(false)
    expect(isKuaishouSnapshotMetric(null)).toBe(false)
  })

  it('页面地址只落稳定指纹，不含完整 URL', () => {
    const hash = kuaishouSourceUrlHash()
    expect(hash).toBe(kuaishouSourceUrlHash())
    expect(hash).toMatch(/^fnv1a-[0-9a-f]{8}$/)
    expect(hash).not.toContain('http')
  })

  it('金额上限是 1 亿元（整数分 1e10），计数上限 1000 万', () => {
    expect(normalizeKuaishouValue(gmv, '100000000')).toEqual({ status: 'VALUE', value: KUAISHOU_LIMITS.MINOR_CNY, unit: 'MINOR_CNY' })
    expect(normalizeKuaishouValue(gmv, '100000000.01')).toMatchObject({ status: 'INVALID', reason: 'AMOUNT_TOO_LARGE' })
    expect(normalizeKuaishouValue(KUAISHOU_FIELDS[1], '10000001')).toMatchObject({ status: 'INVALID', reason: 'COUNT_TOO_LARGE' })
  })

  it('落库范围校验：null 只对允许为空的字段成立', () => {
    expect(isKuaishouValueInRange(gmv, 0)).toBe(true)
    expect(isKuaishouValueInRange(gmv, null)).toBe(false)
    expect(isKuaishouValueInRange(refundOrders, null)).toBe(true)
    expect(isKuaishouValueInRange(gmv, KUAISHOU_LIMITS.MINOR_CNY + 1)).toBe(false)
    expect(isKuaishouValueInRange(gmv, 1.5)).toBe(false)
    expect(isKuaishouValueInRange(gmv, -1)).toBe(false)
  })
})

describe('快手只读采集：摘要文案', () => {
  function result(
    status: KuaishouCollectResult['collect']['status'],
    write: Partial<KuaishouCollectResult['write']> = {}
  ): KuaishouCollectResult {
    return {
      collect: {
        storeId: 'store_a', storeName: '柚子货架', platform: '快手小店',
        startedAt: 1, finishedAt: 2, durationMs: 1, status, reasonCode: 'OK',
        message: status === 'PARTIAL' ? '近30日周期未生效' : '',
        periods: [{
          periodType: 'LAST_7_DAYS', label: '近7日', dateStart: '2026-12-02', dateEnd: '2026-12-08', criterion: 'DATE_RANGE',
          values: [
            { key: 'gmv', label: '成交金额', status: 'VALUE', value: 0, unit: 'MINOR_CNY', raw: '¥ 0' },
            { key: 'refundOrders', label: '成交退款订单数', status: 'NULL', value: null, unit: 'COUNT', raw: '-' }
          ]
        }]
      },
      write: { runId: 'collect_test', written: 5, metaRows: 1, periods: ['LAST_7_DAYS'], skippedPeriods: [], ...write }
    }
  }

  it('成功摘要报真实写入行数、运行 id 与「未采集」', () => {
    const text = formatKuaishouCollectResult(result('SUCCEEDED'))
    expect(text).toContain('2026-12-02～2026-12-08')
    expect(text).toContain('成交金额 ¥0.00')
    expect(text).toContain('成交退款订单数 未采集')
    expect(text).toContain('写入 5 条指标快照 + 1 条元数据快照')
    expect(text).toContain('collect_test')
  })

  it('失败摘要说明未写入任何数据', () => {
    const text = formatKuaishouCollectResult({
      ...result('FAILED'),
      collect: { ...result('FAILED').collect, message: '页面已退出登录' },
      write: { runId: 'collect_test', written: 0, metaRows: 0, periods: [], skippedPeriods: [], reason: 'LOGIN_REQUIRED' }
    })
    expect(text).toContain('只读采集未完成')
    expect(text).toContain('未写入任何数据')
    expect(text).toContain('collect_test')
  })

  it('落库全被跳过时不出现「已写入」', () => {
    const text = formatKuaishouCollectResult(result('PARTIAL', {
      written: 0, metaRows: 0, periods: [], skippedPeriods: ['LAST_7_DAYS', 'LAST_30_DAYS'], reason: 'PERIOD_DATE_RANGE_MISMATCH'
    }))
    expect(text).toContain('没有写入任何快照')
    expect(text).not.toContain('已写入本机快照')
    expect(text).toContain('未写入：近7日、近30日')
    expect(text).toContain('PERIOD_DATE_RANGE_MISMATCH')
  })
})

import type { StoreHealthBusinessValue, StoreHealthReport } from '@shared/schemas/store-health'

/**
 * 把报告转成可粘贴到飞书/文档/工单的 Markdown。
 *
 * 纯函数、无 IO：由主进程生成后回传渲染层复制，避免为了「导出」引入文件路径参数
 * （渲染层能指定任意路径就是写文件后门）。内容只来自已校验的报告结构，
 * 并对 < > & 与表格竖线做转义，防止店铺名里的 Markdown/HTML 改变文档结构。
 */

function clean(value: unknown, max = 300): string {
  return String(value ?? '')
    .replace(/\r?\n/g, ' ')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .slice(0, max)
}

function cell(value: unknown, max = 120): string {
  return clean(value, max).replace(/\|/g, '\\|')
}

/** 经营指标：金额整数分 → ¥x.xx；计数原样；「未采集」不写成 0。 */
function businessValue(item: StoreHealthBusinessValue | undefined): string {
  if (!item || item.status !== 'VALUE' || item.value == null) return '未采集'
  if (item.unit === 'MINOR_CNY') return '¥' + (item.value / 100).toFixed(2)
  return String(item.value)
}

function formatTime(at: number | null): string {
  if (!at) return '—'
  try {
    return new Date(at).toLocaleString('zh-CN', { hour12: false })
  } catch {
    return String(at)
  }
}

export function buildHealthMarkdown(report: StoreHealthReport): string {
  const lines: string[] = []
  lines.push('# 全店体检报告')
  lines.push('')
  lines.push(`- 生成时间：${formatTime(report.generatedAt)}（耗时 ${report.durationMs} ms）`)
  lines.push(`- 在营店铺：${report.activeStoreCount} 家（含归档共 ${report.storeCount} 家）`)
  lines.push(`- 健康分：${report.score.value == null ? '暂不评分（覆盖度不足）' : `${report.score.value}/100`}`)
  lines.push(`- 覆盖权重：${report.score.coveredWeight}/${report.score.totalWeight}`)
  lines.push(`- 结论：${clean(report.verdict, 300)}`)
  lines.push('')

  if (report.stores.length) {
    lines.push('## 店铺概览')
    lines.push('')
    lines.push('| 店铺 | 平台 | 状态 | 分数 | 需要关注 |')
    lines.push('| --- | --- | --- | --- | --- |')
    for (const store of report.stores) {
      const attention = store.checks
        .filter(check => check.level !== 'ok')
        .slice(0, 3)
        .map(check => `${check.label}：${check.detail}`)
        .join('；')
      lines.push(`| ${cell(store.name, 60)} | ${cell(store.platform, 30)} | ${cell(store.statusLabel, 20)} | ${store.score == null ? '—' : store.score} | ${cell(attention || '无', 160)} |`)
    }
    lines.push('')
  }

  const businessStores = report.stores.filter(store => store.business && store.business.periods.length > 0)
  if (businessStores.length) {
    lines.push('## 经营数据（只读采集）')
    lines.push('')
    lines.push('| 店铺 | 口径 | 页面日期 | 成交金额 | 成交订单 | 成交件数 | 退款金额 | 退款订单 |')
    lines.push('| --- | --- | --- | --- | --- | --- | --- | --- |')
    for (const store of businessStores.slice(0, 12)) {
      const business = store.business as NonNullable<typeof store.business>
      for (const period of business.periods) {
        const pick = (key: string) => businessValue(period.values.find(item => item.key === key))
        lines.push(`| ${cell(store.name, 60)} | ${period.periodType === 'LAST_7_DAYS' ? '近7日' : '近30日'} | ${cell(`${period.periodStart}～${period.periodEnd}`, 30)} | ${pick('gmv')} | ${pick('paidOrders')} | ${pick('units')} | ${pick('refundAmount')} | ${pick('refundOrders')} |`)
      }
    }
    lines.push('')
    for (const store of businessStores.slice(0, 6)) {
      const business = store.business as NonNullable<typeof store.business>
      lines.push(`- ${clean(store.name, 60)}：${formatTime(business.collectedAt)} 采集（适配器 ${clean(business.adapterVersion, 20)}）`)
    }
    const missing = report.stores.length - businessStores.length
    if (missing > 0) lines.push(`- 未采集经营数据：${missing} 家店铺（当前只接入快手小店）`)
    lines.push('')
  }

  if (report.risks.length) {
    lines.push(`## 风险与处理（${report.risks.length}）`)
    lines.push('')
    for (const risk of report.risks) {
      lines.push(`### ${risk.severity} · ${clean(risk.title, 80)}`)
      lines.push(`- 详情：${clean(risk.detail, 400)}`)
      if (risk.action) lines.push(`- 建议动作：${clean(risk.action, 300)}`)
      if (risk.evidenceIds.length) lines.push(`- 证据：${risk.evidenceIds.map(id => cell(id, 12)).join('、')}`)
      lines.push('')
    }
  }

  if (report.actions.length) {
    lines.push(`## 7 日行动（${report.actions.length}）`)
    lines.push('')
    for (const action of report.actions) {
      lines.push(`- D${action.day} · ${clean(action.title, 80)}：${clean(action.detail, 300)}`)
    }
    lines.push('')
  }

  if (report.opportunities.length) {
    lines.push(`## 机会（${report.opportunities.length}）`)
    lines.push('')
    for (const item of report.opportunities) {
      lines.push(`- ${clean(item.title, 80)}：${clean(item.detail, 400)}`)
    }
    lines.push('')
  }

  if (report.observations.length) {
    lines.push(`## 观察项（${report.observations.length}）`)
    lines.push('')
    for (const item of report.observations) {
      lines.push(`- ${clean(item.title, 80)}：${clean(item.detail, 400)}`)
    }
    lines.push('')
  }

  if (report.gaps.length) {
    lines.push(`## 未采集（${report.gaps.length}）`)
    lines.push('')
    for (const gap of report.gaps) {
      lines.push(`- ${clean(gap.label, 60)}：${clean(gap.reason, 300)}${gap.suggestedAction ? `（建议：${clean(gap.suggestedAction, 300)}）` : ''}`)
    }
    lines.push('')
  }

  lines.push('## 评分口径')
  lines.push('')
  lines.push(clean(report.score.formula, 300))
  if (report.score.excludedDimensions.length) {
    lines.push('')
    lines.push(`未计入维度：${report.score.excludedDimensions.map(item => clean(item, 40)).join('、')}`)
  }
  lines.push('')

  if (report.evidence.length) {
    lines.push(`## 证据索引（${report.evidence.length}）`)
    lines.push('')
    lines.push('| 编号 | 来源 | 引用 | 字段 | 观测时间 | 说明 |')
    lines.push('| --- | --- | --- | --- | --- | --- |')
    for (const item of report.evidence) {
      lines.push(`| ${cell(item.id, 12)} | ${cell(item.source, 40)} | ${cell(item.ref, 80)} | ${cell(item.field, 60)} | ${formatTime(item.observedAt)} | ${cell(item.note, 120)} |`)
    }
    lines.push('')
  }

  lines.push('---')
  lines.push('')
  lines.push(clean(report.dataBoundary, 400))
  lines.push('')
  lines.push('由 ShopPilot「只读全店体检」生成。')
  return lines.join('\n')
}

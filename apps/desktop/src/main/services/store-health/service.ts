import { randomUUID } from 'crypto'
import type Database from 'better-sqlite3'
import {
  STORE_HEALTH_DATA_BOUNDARY,
  STORE_HEALTH_TEXT_MAX,
  storeHealthReportSchema,
  type StoreHealthBusinessPeriod,
  type StoreHealthBusinessValue,
  type StoreHealthReport,
  type StoreHealthRunResult
} from '@shared/schemas/store-health'
import { getDatabase } from '../../db/database'
import { logMain } from '../logger'
import { analyzeStoreHealth } from './analyzer'
import { collectStoreHealth } from './collector'
import { StoreHealthError } from './errors'

export { StoreHealthError } from './errors'

/**
 * 只读全店体检的执行入口。
 *
 * 这个文件是「唯一会写库」的地方——只写 store_health_reports（本次报告留档），
 * 不写 stores / browser_profiles / tasks，也不接触店铺页面。
 */

function hasTable(db: Database.Database, table: string): boolean {
  try {
    return !!db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").get(table)
  } catch {
    return false
  }
}

function moneyText(item: StoreHealthBusinessValue | undefined): string {
  if (!item || item.status !== 'VALUE' || item.value == null) return '未采集'
  if (item.unit === 'MINOR_CNY') return '¥' + (item.value / 100).toFixed(2)
  return String(item.value)
}

/** 一段经营口径的确定性命中：成交/订单/退款/退款单，缺项如实写「未采集」。 */
function businessPeriodText(period: StoreHealthBusinessPeriod): string {
  const pick = (key: string) => period.values.find(item => item.key === key)
  const orders = pick('paidOrders')
  const refundOrders = pick('refundOrders')
  return [
    '成交 ' + moneyText(pick('gmv')),
    orders && orders.status === 'VALUE' ? `${orders.value} 单` : '订单未采集',
    '退款 ' + moneyText(pick('refundAmount')),
    refundOrders && refundOrders.status === 'VALUE' ? `退款单 ${refundOrders.value}` : '退款单未采集'
  ].join(' / ')
}

/** 对话气泡与历史记录使用的确定性摘要；不调用模型，模型不可用时也能给出。 */
export function buildHealthText(report: StoreHealthReport): string {
  const lines: string[] = []
  const scoreText = report.score.value == null ? '暂不评总分（覆盖度不足）' : `健康分 ${report.score.value}/100`
  lines.push(`全店体检完成（只读本机数据）：${report.activeStoreCount} 家在营店铺，${scoreText}。`)
  if (report.counts.p0 || report.counts.p1 || report.counts.p2) {
    lines.push(`风险：P0 ${report.counts.p0} 项 · P1 ${report.counts.p1} 项 · P2 ${report.counts.p2} 项`)
  } else {
    lines.push('风险：没有发现需要处理的问题。')
  }
  const top = report.risks.slice(0, 5)
  if (top.length) {
    lines.push('最需要先处理的：')
    top.forEach((risk, index) => {
      lines.push(`${index + 1}. [${risk.severity}] ${risk.title}${risk.action ? ` —— ${risk.action}` : ''}`)
    })
  }
  const withBusiness = report.stores.filter(store => store.business && store.business.periods.length)
  if (withBusiness.length) {
    lines.push('经营数据（只读采集）：')
    for (const store of withBusiness.slice(0, 3)) {
      const business = store.business as NonNullable<typeof store.business>
      const periods = business.periods.map(period => `${period.periodType === 'LAST_7_DAYS' ? '近7日' : '近30日'} ${businessPeriodText(period)}`).join('；')
      lines.push(`- ${store.name}（${business.ageDays === 0 ? '今天' : `${business.ageDays} 天前`}采集）：${periods}`)
    }
  } else if (report.gaps.some(gap => gap.dimension === 'business')) {
    lines.push('经营数据：本机还没有可用的经营快照（未采集）。')
  }
  if (report.gaps.length) {
    lines.push(`未采集：${report.gaps.slice(0, 4).map(gap => gap.label).join('、')}${report.gaps.length > 4 ? ` 等 ${report.gaps.length} 项` : ''}`)
  }
  lines.push('数据边界：只读本机数据库（店铺/环境/任务/客服检查/Agent 记录），不打开店铺页面、不读取平台后台、不执行写操作；未采集维度不推算。')
  return lines.join('\n').slice(0, STORE_HEALTH_TEXT_MAX)
}

function persistReport(db: Database.Database, report: StoreHealthReport): void {
  if (!hasTable(db, 'store_health_reports')) return
  try {
    db.prepare(`
      INSERT INTO store_health_reports (id, scope, store_count, active_store_count, finding_count, score, report_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      report.id,
      report.scope,
      report.storeCount,
      report.activeStoreCount,
      report.risks.length + report.opportunities.length + report.gaps.length,
      report.score.value,
      JSON.stringify(report),
      report.generatedAt
    )
    // 只留最近 20 次：报告是复盘材料，不是运营数据，没必要无限增长。
    if (hasTable(db, 'store_health_reports')) {
      db.prepare(`
        DELETE FROM store_health_reports WHERE id NOT IN (
          SELECT id FROM store_health_reports ORDER BY created_at DESC LIMIT 20
        )
      `).run()
    }
  } catch (error) {
    // 留档失败不能吞掉这次体检结果。
    logMain('warn', `[store-health] 报告留档失败：${error instanceof Error ? error.message : '未知错误'}`)
  }
}

export function runStoreHealthCheck(): StoreHealthRunResult {
  const started = Date.now()
  let db: Database.Database
  try {
    db = getDatabase()
  } catch (error) {
    throw new StoreHealthError('AGENT_HEALTH_DB_UNAVAILABLE', `无法读取本机数据库：${error instanceof Error ? error.message : '未知错误'}`)
  }

  const { collected, toolIds } = collectStoreHealth(db, started)
  const analysis = analyzeStoreHealth(collected, started)
  const report = storeHealthReportSchema.parse({
    id: `health_${randomUUID()}`,
    generatedAt: started,
    durationMs: Math.max(0, Date.now() - started),
    scope: 'all',
    storeCount: collected.stores.filter(store => store.deletedAt === null).length,
    activeStoreCount: analysis.stores.length,
    ...analysis,
    toolIds,
    dataBoundary: STORE_HEALTH_DATA_BOUNDARY
  })
  persistReport(db, report)
  return { report, text: buildHealthText(report), elapsedMs: Math.max(0, Date.now() - started) }
}

export function getLatestHealthReport(): StoreHealthReport | null {
  try {
    const db = getDatabase()
    if (!hasTable(db, 'store_health_reports')) return null
    const row = db.prepare('SELECT report_json FROM store_health_reports ORDER BY created_at DESC LIMIT 1').get() as any
    if (!row?.report_json) return null
    const parsed = storeHealthReportSchema.safeParse(JSON.parse(String(row.report_json)))
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

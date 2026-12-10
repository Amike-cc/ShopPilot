import type Database from 'better-sqlite3'
import type { StoreHealthCollected } from './analyzer'
import { STORE_HEALTH_READ_TOOLS, type ReadToolFailureReason } from './read-tools'

/**
 * 只读采集：按注册表逐条执行工具，把结果装进分析器输入。
 *
 * 任何一条工具失败都转成 toolFailures（分析器据此写「未采集」），
 * 不让单表问题拖垮整次体检。这里**没有任何写操作**。
 */
export function collectStoreHealth(db: Database.Database, now: number): { collected: StoreHealthCollected; toolIds: string[] } {
  const collected: StoreHealthCollected = {
    stores: [],
    profiles: [],
    proxies: [],
    snapshots: [],
    business: [],
    checks: [],
    taskStats: [],
    recentFailures: [],
    jobs: [],
    audit: { total: 0, actions: [] },
    catalog: [],
    toolFailures: []
  }
  const toolIds: string[] = []

  for (const tool of STORE_HEALTH_READ_TOOLS) {
    let outcome
    try {
      outcome = tool.collect(db, now)
    } catch (error) {
      // 工具自己已经兜住查询错误；这里只兜「连兜底都抛了」的意外。
      outcome = {
        ok: false as const,
        reason: 'QUERY_FAILED' as ReadToolFailureReason,
        message: error instanceof Error ? error.message.slice(0, 160) : '工具执行失败'
      }
    }
    if (!outcome.ok) {
      collected.toolFailures.push({ id: tool.id, label: tool.label, reason: outcome.reason, message: outcome.message })
      continue
    }
    toolIds.push(tool.id)
    const data = outcome.data as any
    switch (tool.id) {
      case 'stores': collected.stores = data.stores || []; break
      case 'browser_profiles': collected.profiles = data.profiles || []; break
      case 'store_proxies': collected.proxies = data.bindings || []; break
      case 'store_snapshots': collected.snapshots = data.snapshots || []; break
      case 'customer_checks': collected.checks = data.checks || []; break
      case 'task_runs':
        collected.taskStats = data.stats || []
        collected.recentFailures = data.recentFailures || []
        break
      case 'agent_jobs': collected.jobs = data.jobs || []; break
      case 'audit_failures': collected.audit = { total: Number(data.total || 0), actions: data.actions || [] }; break
      case 'catalog': collected.catalog = data.entries || []; break
      case 'store_business': collected.business = data.business || []; break
      default: break
    }
  }

  return { collected, toolIds }
}

import { randomBytes } from 'crypto'
import {
  kuaishouCollectResultSchema,
  type KuaishouCollectPreview,
  type KuaishouCollectResult,
  type KuaishouWriteSummary
} from '@shared/kuaishou-collect'
import { getStore } from '../../stores/store-manager'
import { auditRequestId, writeAudit } from '../audit-logger'
import { logMain } from '../logger'
import { collectKuaishouPreview } from './kuaishou-collector'
import { persistKuaishouCollect } from './kuaishou-snapshot-store'

/**
 * 快手只读采集的一次完整运行：读页面 → 写本机快照 → 留审计。
 *
 * 三层分工（哪层坏了都能单独定位）：
 *  - kuaishou-collector：只负责页面读数，返回预览；不写库、不写审计；
 *  - kuaishou-snapshot-store：只负责落库与回滚，不碰页面；
 *  - 本文件：串行闸门 + 运行 id + 审计。
 *
 * 串行（scope §5.3「同店采集串行」）：主进程用内存集合挡住并发。渲染层的 busy 只是按钮态，
 * 挡不住快捷键/多窗口/重复 IPC；真正的闸门必须在这里。
 */

const inFlight = new Set<string>()

function newRunId(): string {
  return 'collect_' + randomBytes(8).toString('hex')
}

function failedPreview(storeId: string, storeName: string, code: string, message: string, startedAt: number): KuaishouCollectPreview {
  const finishedAt = Date.now()
  return {
    storeId,
    storeName: (storeName || '未知店铺').slice(0, 80),
    platform: '快手小店',
    startedAt,
    finishedAt,
    durationMs: Math.max(0, finishedAt - startedAt),
    status: 'FAILED',
    reasonCode: code.slice(0, 40),
    message: message.slice(0, 300),
    periods: []
  }
}

function emptyWrite(runId: string, reason: string): KuaishouWriteSummary {
  return { runId, written: 0, metaRows: 0, periods: [], skippedPeriods: [], reason }
}

/** 同店是否已有采集在跑（供界面/测试查询；不作为安全边界）。 */
export function isKuaishouCollectRunning(storeId: string): boolean {
  return inFlight.has(storeId)
}

export async function collectKuaishouAndSave(storeId: string): Promise<KuaishouCollectResult> {
  const startedAt = Date.now()
  const runId = newRunId()

  if (inFlight.has(storeId)) {
    const store = getStore(storeId)
    return kuaishouCollectResultSchema.parse({
      collect: failedPreview(storeId, store?.name || '', 'ALREADY_RUNNING', '该店铺已有采集在运行，请等它结束', startedAt),
      write: emptyWrite(runId, 'ALREADY_RUNNING')
    })
  }

  inFlight.add(storeId)
  try {
    const collect = await collectKuaishouPreview(storeId)

    let write: KuaishouWriteSummary
    try {
      write = persistKuaishouCollect(collect, runId)
    } catch (error) {
      // 库忙/关库：采集读数仍要回给用户，绝不能因为落库失败把整次运行变成"没有结果"。
      write = emptyWrite(runId, 'WRITE_FAILED')
      logMain('error', '[kuaishou-collect] 写快照失败 run=' + runId + '：' + String((error as any)?.message || error).slice(0, 200))
    }

    const success = collect.status !== 'FAILED' && write.written > 0
    // 审计只记"这次运行做过什么"：运行 id、结果码、周期数、行数、耗时。
    // 不记任何数值、不记完整 URL、不记页面正文（scope §5.4）。
    writeAudit('store.readonlyCollect', success ? 'success' : 'failure', {
      storeId,
      requestId: auditRequestId(runId, [
        collect.reasonCode,
        'periods=' + write.periods.length,
        'rows=' + write.written,
        'ms=' + collect.durationMs
      ].join(','))
    })

    return kuaishouCollectResultSchema.parse({ collect, write })
  } finally {
    inFlight.delete(storeId)
  }
}

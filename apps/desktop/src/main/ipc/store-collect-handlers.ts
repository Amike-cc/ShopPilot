import { ipcMain, type IpcMainInvokeEvent } from 'electron'
import { randomUUID } from 'crypto'
import { z } from 'zod'
import { IPC_CHANNELS, type IPCResult } from '@shared/contracts/ipc'
import { collectKuaishouAndSave } from '../services/store-collect/kuaishou-collect-service'
import { assertTrustedRenderer } from '../services/renderer-trust'
import { ipcOk, ipcFail } from './envelope'

/**
 * 只读采集（P2.2）：快手小店经营数据 → 本机快照。
 *
 * 不接页面/脚本/URL 参数，只接受店铺 id；执行器自己在采集专用页上导航并读白名单字段。
 * 落库（store_snapshots + sales.kuaishou.meta）与审计都在服务层完成；采集失败由采集器回一个
 * FAILED 结果（IPC 层仍 ok=true），界面按 reasonCode 展示，不把「没采到」伪装成传输错误。
 */
const previewInputSchema = z.object({ storeId: z.string().trim().min(1).max(128) }).strict()

function errorCode(error: unknown): string {
  if (error && typeof error === 'object' && 'code' in error && typeof (error as { code?: unknown }).code === 'string') {
    return String((error as { code: string }).code)
  }
  if ((error as { name?: string })?.name === 'ZodError') return 'COLLECT_INVALID_INPUT'
  return 'COLLECT_FAILED'
}

function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message) return error.message.replace(/^[A-Z0-9_]+:\s*/, '')
  return '采集失败'
}

export function registerStoreCollectHandlers(): void {
  ipcMain.handle(IPC_CHANNELS.COLLECTOR_KUAISHOU_COLLECT, async (event: IpcMainInvokeEvent, raw: unknown): Promise<IPCResult> => {
    const requestId = randomUUID()
    try {
      assertTrustedRenderer(event, { forbiddenCode: 'IPC_FORBIDDEN', feature: '只读采集' })
      const input = previewInputSchema.parse(raw)
      const result = await collectKuaishouAndSave(input.storeId)
      return ipcOk(result, requestId)
    } catch (error) {
      return ipcFail(errorCode(error), errorMessage(error).slice(0, 300), requestId)
    }
  })
}

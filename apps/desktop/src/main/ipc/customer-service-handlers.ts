import type { IpcMainInvokeEvent } from 'electron'
import { randomUUID } from 'node:crypto'
import { familyHandle } from './family-handle'
import { IPC_CHANNELS, type IPCResult } from '@shared/contracts/ipc'
import { customerServiceCheckNowSchema, customerServicePrepareSchema, customerServiceStatusListSchema } from '@shared/schemas/customer-service'
import { CUSTOMER_SERVICE_PLATFORMS } from '@shared/contracts/customer-service'
import { customerMessageMonitor } from '../services/customer-message-monitor'
import { getStore } from '../stores/store-manager'
import { waitForCustomerServiceSessionReady } from '../browser/session-manager'
import { waitForStoreFingerprintReady, CUSTOMER_WEBVIEW_FINGERPRINT_PREFIX } from '../browser/fingerprint-injector'
import { ipcOk as ok, ipcFail as fail } from './envelope'

const handle = familyHandle('电商客服')

export function registerCustomerServiceHandlers(): void {
  handle(IPC_CHANNELS.CUSTOMER_SERVICE_PREPARE, async (_event: IpcMainInvokeEvent, raw: unknown): Promise<IPCResult> => {
    const requestId = randomUUID()
    const parsed = customerServicePrepareSchema.safeParse(raw)
    if (!parsed.success) return fail('INVALID_ARGUMENT', '客服店铺参数不合法', requestId)
    const store = getStore(parsed.data.storeId)
    if (!store) return fail('STORE_NOT_FOUND', '店铺不存在或已删除', requestId)
    const entry = CUSTOMER_SERVICE_PLATFORMS[store.platform]
    if (!entry) return fail('PLATFORM_UNSUPPORTED', '该店铺平台暂未配置客服页面', requestId)
    try {
      // 先等同店共享 Session 的恢复、权限与代理配置完成，再由 Renderer 让 webview 导航。
      await waitForCustomerServiceSessionReady(store.id)
      // 客服 guest 是渲染层直接 loadURL 的：替它等时区覆盖与 document-start 钩子装完，
      // 否则平台客服页的首个文档会跑在注入前面（2026-12-05 审查）。
      // 只等本次客服 guest（customer-webview:*）：同店可能还开着经营标签页/旧监控页，
      // 等一个早已就绪的旧目标并不能保护这次导航。
      await waitForStoreFingerprintReady(store.id, 1500, CUSTOMER_WEBVIEW_FINGERPRINT_PREFIX)
      return ok({ storeId: store.id, platform: store.platform, url: entry.url }, requestId)
    } catch (error) {
      if (String((error as Error)?.message || error).includes('STORE_NOT_FOUND')) {
        return fail('STORE_NOT_FOUND', '店铺不存在或已删除', requestId)
      }
      return fail('SESSION_NOT_READY', '客服浏览器会话尚未准备完成，请稍后重试', requestId)
    }
  })

  handle(IPC_CHANNELS.CUSTOMER_SERVICE_STATUS_LIST, (_event: IpcMainInvokeEvent, raw: unknown): IPCResult => {
    const requestId = randomUUID()
    const parsed = customerServiceStatusListSchema.safeParse(raw ?? {})
    if (!parsed.success) return fail('INVALID_ARGUMENT', '客服监控查询参数不合法', requestId)
    try { return ok(customerMessageMonitor.list(parsed.data.storeId, parsed.data.limit), requestId) }
    catch { return fail('INTERNAL_ERROR', '读取客服监控状态失败', requestId) }
  })

  handle(IPC_CHANNELS.CUSTOMER_SERVICE_CHECK_NOW, async (_event: IpcMainInvokeEvent, raw: unknown): Promise<IPCResult> => {
    const requestId = randomUUID()
    const parsed = customerServiceCheckNowSchema.safeParse(raw)
    if (!parsed.success) return fail('INVALID_ARGUMENT', '客服检查店铺参数不合法', requestId)
    try { return ok(await customerMessageMonitor.check(parsed.data.storeId), requestId) }
    catch (error) {
      const code = String((error as Error)?.message || error)
      if (code === 'STORE_NOT_FOUND') return fail('STORE_NOT_FOUND', '店铺不存在或已删除', requestId)
      return fail('INTERNAL_ERROR', '客服消息检查失败', requestId)
    }
  })

  // 进入客服工作区才启动后台监控；离开即停并释放隐藏页（避免未打开客服也常驻轮询）。
  handle(IPC_CHANNELS.CUSTOMER_SERVICE_MONITOR_ACTIVE, (_event: IpcMainInvokeEvent, raw: unknown): IPCResult => {
    const requestId = randomUUID()
    const active = (raw as { active?: unknown } | null)?.active
    if (typeof active !== 'boolean') return fail('INVALID_ARGUMENT', '客服监控开关参数不合法', requestId)
    try {
      customerMessageMonitor.setActive(active)
      return ok({ active: customerMessageMonitor.getActive() }, requestId)
    } catch {
      return fail('INTERNAL_ERROR', '客服监控开关失败', requestId)
    }
  })

  // 渲染层启动/重载后主动对齐一次：监控状态事件只在变化时发，重载后收不到历史事件。
  handle(IPC_CHANNELS.CUSTOMER_SERVICE_MONITOR_STATE, (_event: IpcMainInvokeEvent): IPCResult => {
    const requestId = randomUUID()
    try { return ok({ active: customerMessageMonitor.getActive() }, requestId) }
    catch { return fail('INTERNAL_ERROR', '读取客服监控状态失败', requestId) }
  })
}

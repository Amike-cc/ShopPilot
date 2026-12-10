import type { Session, WebContents } from 'electron'
import type {
  PlatformAdapterCapabilities,
  PlatformEvidenceType,
  PlatformLoginResult,
  PlatformLoginStatus
} from '@shared/contracts/platform-adapter'

/** Main 进程内部上下文；严禁把它序列化或返回给 Renderer。 */
export interface PlatformAdapterContext {
  storeId: string
  platform: string
  session: Session
  webContents: WebContents | null
  currentUrl: string
  timeoutMs: number
}

export interface PlatformAdapter {
  readonly adapterName: string
  /** Adapter 版本：登录判据变更时递增，用来回答"这次判定是哪版逻辑做的"。 */
  readonly adapterVersion: string
  readonly platform: string
  supports(platform: string): boolean
  getCapabilities(): Readonly<PlatformAdapterCapabilities>
  detectLoginStatus(context: PlatformAdapterContext): Promise<PlatformLoginResult>
}

export const LOGIN_DETECTION_ONLY_CAPABILITIES: Readonly<PlatformAdapterCapabilities> = Object.freeze({
  loginDetection: true,
  // 保留旧诊断字段，当前产品不再提供订单/经营数据能力。
  orders: false,
  salesMetrics: false,
  productSalesMetrics: false,
  refunds: false,
  salesData: false
})

export function createLoginResult(
  context: Pick<PlatformAdapterContext, 'storeId' | 'platform'>,
  status: PlatformLoginStatus,
  reasonCode: string,
  evidenceType: PlatformEvidenceType
): PlatformLoginResult {
  const messages: Record<PlatformLoginStatus, string> = {
    UNKNOWN: '无法确认平台登录状态',
    LOGGED_IN: '平台登录状态已确认',
    LOGIN_REQUIRED: '需要在店铺浏览器中登录',
    VERIFY_REQUIRED: '需要在店铺浏览器中完成安全验证',
    ERROR: '平台登录状态检测失败'
  }
  return {
    platform: context.platform,
    storeId: context.storeId,
    status,
    checkedAt: Date.now(),
    reasonCode,
    safeMessage: messages[status],
    evidenceType
  }
}

/** 页面脚本只返回布尔判断，不把页面文字、账号信息或认证数据传回 Main。 */
export async function pageTextMatches(context: PlatformAdapterContext, expression: string): Promise<boolean> {
  if (!context.webContents || context.webContents.isDestroyed()) return false
  const script = `(() => {
    const text = String(document.body ? document.body.innerText : '')
    return (${expression}).test(text)
  })()`
  return Boolean(await context.webContents.executeJavaScript(script, true))
}

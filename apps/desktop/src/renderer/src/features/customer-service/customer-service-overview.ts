import {
  isCustomerMessageCheckFresh,
  type CustomerMessageCheck,
  type CustomerMessageStatus
} from '@shared/contracts/customer-service'

/**
 * 客服接待总览的纯逻辑（只读安全计数，不碰聊天正文）。
 *
 * 2026-12-03 真实用户走查：工作区此前只显示“当前店铺”的状态点与
 * 已访问/待打开，接待员无法一眼看出哪家店有未读、共多少条。这里把
 * “可用状态 + 未读/会话数 + 侧栏文案”收敛成可单测的纯函数。
 */

/** 只有新鲜且可用的检查结果才能展示数字；过期结果继续显示“状态过期”。 */
export function usableCustomerCheck(
  check: CustomerMessageCheck | null | undefined,
  now = Date.now()
): CustomerMessageCheck | null {
  if (!check) return null
  if (check.freshness === 'STALE') return null
  if (!isCustomerMessageCheckFresh(check.capturedAt, now)) return null
  return check
}

/**
 * 状态变化时校准界面上的"现在"。
 *
 * 界面的 now 每 15 秒才走一格，而新结果的 capturedAt 一定晚于上一格；
 * isCustomerMessageCheckFresh 要求 now >= capturedAt——不校准的话，刚点完「刷新状态」
 * 拿到的新结果会在最长 15 秒里被判成"状态过期"，未读数也不显示（2026-12-05 审查）。
 */
export function freshnessNowAfterStatusChange(
  checks: Readonly<Record<string, CustomerMessageCheck | null | undefined>>,
  previousNow: number,
  now = Date.now()
): number {
  let latest = Math.max(Number.isFinite(previousNow) ? previousNow : now, now)
  for (const check of Object.values(checks)) {
    const capturedAt = Number(check?.capturedAt)
    if (Number.isFinite(capturedAt) && capturedAt > latest) latest = capturedAt
  }
  return latest
}

export function customerUnreadOf(
  check: CustomerMessageCheck | null | undefined,
  now = Date.now()
): number | null {
  const usable = usableCustomerCheck(check, now)
  if (!usable || usable.status !== 'AVAILABLE') return null
  return Number.isInteger(usable.unreadCount) && Number(usable.unreadCount) >= 0
    ? Number(usable.unreadCount)
    : null
}

export function customerConversationsOf(
  check: CustomerMessageCheck | null | undefined,
  now = Date.now()
): number | null {
  const usable = usableCustomerCheck(check, now)
  if (!usable || usable.status !== 'AVAILABLE') return null
  return Number.isInteger(usable.conversationCount) && Number(usable.conversationCount) >= 0
    ? Number(usable.conversationCount)
    : null
}

const STATUS_SHORT_LABEL: Record<CustomerMessageStatus, string> = {
  CHECKING: '检查中',
  AVAILABLE: '无可读数字',
  LOGIN_REQUIRED: '待登录',
  PAGE_CHANGED: '页面改版',
  NOT_VERIFIED: '未验证',
  ERROR: '检查失败'
}

/** 侧栏店铺行右侧的短文案：有未读数时优先显示未读，没有则说明当前状态。 */
export function customerRailLabel(
  check: CustomerMessageCheck | null | undefined,
  options: { hasEntry: boolean; now?: number } = { hasEntry: false }
): string {
  const now = options.now ?? Date.now()
  if (!options.hasEntry) return '未配置'
  if (!check) return '未检查'
  const usable = usableCustomerCheck(check, now)
  if (!usable) return '状态过期'
  if (usable.status === 'CHECKING') return '检查中'
  const unread = customerUnreadOf(usable, now)
  if (unread !== null && unread > 0) return `未读 ${unread}`
  if (usable.status === 'AVAILABLE') return '无未读'
  return STATUS_SHORT_LABEL[usable.status]
}

export function summarizeCustomerUnread(
  checks: Readonly<Record<string, CustomerMessageCheck | null | undefined>>,
  storeIds: readonly string[],
  now = Date.now()
): { totalUnread: number; unreadStores: number } {
  let totalUnread = 0
  let unreadStores = 0
  for (const storeId of storeIds) {
    const unread = customerUnreadOf(checks[storeId], now)
    if (unread === null || unread <= 0) continue
    totalUnread += unread
    unreadStores += 1
  }
  return { totalUnread, unreadStores }
}

/** 未读优先排序：未读多的在前，未读相同保持原店铺顺序。 */
export function sortStoresByUnread<T extends { id: string }>(
  stores: readonly T[],
  checks: Readonly<Record<string, CustomerMessageCheck | null | undefined>>,
  now = Date.now()
): T[] {
  return stores
    .map((store, index) => ({ store, index, unread: customerUnreadOf(checks[store.id], now) || 0 }))
    .sort((a, b) => b.unread - a.unread || a.index - b.index)
    .map(item => item.store)
}

/** 下一家有未读的店：从当前店之后循环找，找不到返回 null。 */
export function nextUnreadStoreId(
  checks: Readonly<Record<string, CustomerMessageCheck | null | undefined>>,
  storeIds: readonly string[],
  currentStoreId: string,
  now = Date.now()
): string | null {
  if (!storeIds.length) return null
  const start = Math.max(0, storeIds.indexOf(currentStoreId))
  for (let step = 1; step <= storeIds.length; step += 1) {
    const storeId = storeIds[(start + step) % storeIds.length]
    const unread = customerUnreadOf(checks[storeId], now)
    if (unread !== null && unread > 0) return storeId
  }
  return null
}

/** 「最近检查」短时间：界面上只展示 HH:mm，避免把完整时间戳塞进狭窄的标题栏。 */
export function customerCheckedAtLabel(check: CustomerMessageCheck | null | undefined): string {
  if (!check || !Number.isFinite(check.capturedAt) || check.capturedAt <= 0) return '未检查'
  return new Date(check.capturedAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
}

/**
 * 工作台通知中心的数据装配（纯函数）。
 *
 * 顶栏通知按钮读取**已有的真实状态**（客服未读消息），不生成推测内容；
 * 没有数据时返回空数组（界面显示「暂无通知」）。
 */

export type WorkbenchNotificationTone = 'info' | 'warning' | 'error'
export type WorkbenchNotificationTarget = 'customer-service'

export interface WorkbenchNotificationItem {
  id: string
  kind: 'customer_unread'
  title: string
  detail: string
  tone: WorkbenchNotificationTone
  target: WorkbenchNotificationTarget
  /** 关联店铺（当前通知不绑定店铺，保留字段供后续扩展） */
  storeId?: string | null
  at: number | null
}

export interface NotificationTaskLike {
  id: string
  name?: string | null
  storeScope?: string | null
  latestRun?: {
    id?: string | null
    status?: string | null
    statusReason?: string | null
    startedAt?: number | null
    finishedAt?: number | null
  } | null
}

export interface NotificationStoreLike {
  id: string
  name: string
  platform: string
}

const MAX_ITEMS = 8
const SEVERITY: Record<WorkbenchNotificationTone, number> = { error: 0, warning: 1, info: 2 }

/**
 * @param tasks 工作台任务列表（保留参数以兼容既有调用方；当前不产生任务类通知）
 * @param customerUnread 客服未读总数（0/负数视为无未读）
 * @param customerUnreadByStore 按店铺的未读数；有数据时优先逐店展示
 * @param customerMonitorActive 客服监控是否在实时读数；false 时未读数是最后一次读数
 */
export function buildWorkbenchNotifications(input: {
  tasks: NotificationTaskLike[]
  customerUnread?: number
  customerUnreadByStore?: Readonly<Record<string, number>>
  customerMonitorActive?: boolean
  stores?: readonly NotificationStoreLike[]
  now?: number
  failedWindowMs?: number
}): WorkbenchNotificationItem[] {
  void input.tasks
  void input.now
  void input.failedWindowMs
  const items: WorkbenchNotificationItem[] = []
  const unread = Math.max(0, Math.floor(Number(input.customerUnread) || 0))
  const byStore = input.customerUnreadByStore || {}
  // 停止监控后读数不再更新，但它不是 0：如实标注"最后读数"，不把红点清零
  const staleSuffix = input.customerMonitorActive === false ? '（监控已暂停，显示最后读数）' : ''
  const storeRows = (input.stores || [])
    .map(store => ({ store, unread: Math.max(0, Math.floor(Number(byStore[store.id]) || 0)) }))
    .filter(row => row.unread > 0)
    .sort((a, b) => b.unread - a.unread)
  if (storeRows.length) {
    for (const { store, unread: count } of storeRows.slice(0, MAX_ITEMS)) {
      items.push({
        id: `customer:unread:${store.id}`,
        kind: 'customer_unread',
        title: `${store.name} · 未读 ${count > 99 ? '99+' : count} 条`,
        detail: `${store.platform} · 打开电商客服接待${staleSuffix}`,
        tone: 'warning',
        target: 'customer-service',
        storeId: store.id,
        at: null
      })
    }
  } else if (unread > 0) {
    // 没有逐店数据时保留聚合条（兼容旧调用方/测试）。
    items.push({
      id: 'customer:unread',
      kind: 'customer_unread',
      title: `客服有 ${unread > 99 ? '99+' : unread} 条未读消息`,
      detail: `打开电商客服工作区查看会话${staleSuffix}`,
      tone: 'warning',
      target: 'customer-service',
      at: null
    })
  }
  return items
    .sort((a, b) => SEVERITY[a.tone] - SEVERITY[b.tone] || (b.at || 0) - (a.at || 0))
    .slice(0, MAX_ITEMS)
}

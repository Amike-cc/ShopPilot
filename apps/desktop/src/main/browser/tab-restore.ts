/**
 * tabs 表行 → 内存标签的恢复规则（纯函数，单测直接覆盖）。
 *
 * 2026-11-30 用户要求：每个店铺离开后保留打开的标签页，切换回来重新打开加载。
 * 主进程关闭店铺浏览器时保留 tabs 行；这个函数负责把它们还原成标签顺序与活动页：
 *   · 非法/历史脏 URL 退化为 about:blank，不阻塞整店恢复；
 *   · 固定状态与顺序原样保留；
 *   · 活动页取 last_active_at 最新的一张（activateTab 会持续写这一列），
 *     完全没有记录时回落到顺序第一张。
 */
import { assertNavigableUrl } from '@shared/navigation'

export interface StoredTabRow {
  id: string
  url: string
  title?: string | null
  is_pinned?: number | boolean | null
  order_index?: number | null
  last_active_at?: number | null
}

export interface RestoredTab {
  id: string
  url: string
  title: string
  isPinned: boolean
  orderIndex: number
  lastActiveAt: number
}

export interface RestoredTabs {
  tabs: RestoredTab[]
  activeTabId: string | null
}

export function restoreTabsFromRows(rows: StoredTabRow[]): RestoredTabs {
  let activeId: string | null = null
  let activeAt = Number.NEGATIVE_INFINITY

  const tabs = rows.map((row, index) => {
    let url = 'about:blank'
    try { url = assertNavigableUrl(String(row.url || '')) } catch { /* 旧数据里的非法地址不恢复 */ }
    const lastActiveAt = Number(row.last_active_at) || 0
    const tab: RestoredTab = {
      id: String(row.id),
      url,
      title: row.title || '新标签页',
      isPinned: Number(row.is_pinned) === 1 || row.is_pinned === true,
      orderIndex: Number.isFinite(Number(row.order_index)) ? Number(row.order_index) : index,
      lastActiveAt
    }
    if (lastActiveAt > activeAt) {
      activeAt = lastActiveAt
      activeId = tab.id
    }
    return tab
  })

  return { tabs, activeTabId: activeId || tabs[0]?.id || null }
}

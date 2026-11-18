/**
 * 同店标签页保活的纯决策（2026-11-18）。
 *
 * 目标：切标签不重载（表单/滚动/SPA 状态保留），但不能让内存无界增长。
 * 规则：
 *   · 只有**当前显示的店铺**保活后台标签；其它店铺只保活自己的活动页（与旧行为一致）；
 *   · 活动页始终保活；固定标签次优先；其余按最近激活时间（lastActiveAt）LRU；
 *   · 总数上限含活动页；采集页/后台工作页不参与（它们有自己的隐藏挂载逻辑）。
 *
 * 纯函数、零依赖，便于单测钉住“上限 / 优先级 / 后台店铺不扩张”。
 */

export interface KeepAliveTabLike {
  id: string
  isPinned?: boolean
  lastActiveAt?: number
  orderIndex?: number
  internal?: boolean
  worker?: boolean
}

export function selectKeepAliveTabIds(
  tabs: readonly KeepAliveTabLike[],
  activeTabId: string | null | undefined,
  limit: number,
  displayed: boolean
): Set<string> {
  const out = new Set<string>()
  const active = tabs.find(tab => tab.id === activeTabId && tab.internal !== true && tab.worker !== true)
  if (active) out.add(active.id)
  // 后台店铺只保留活动页：切店时多余标签由渲染层卸载，回来再按 URL 恢复。
  if (!displayed) return out

  const budget = Math.max(1, Math.floor(Number(limit) || 1))
  const candidates = tabs
    .filter(tab => tab.internal !== true && tab.worker !== true && !out.has(tab.id))
    .sort((a, b) => {
      const pinned = Number(b.isPinned === true) - Number(a.isPinned === true)
      if (pinned !== 0) return pinned
      const recent = (Number(b.lastActiveAt) || 0) - (Number(a.lastActiveAt) || 0)
      if (recent !== 0) return recent
      return (Number(a.orderIndex) || 0) - (Number(b.orderIndex) || 0)
    })
  for (const tab of candidates) {
    if (out.size >= budget) break
    out.add(tab.id)
  }
  return out
}

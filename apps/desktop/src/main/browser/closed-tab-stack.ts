/**
 * 已关闭标签页的恢复栈（2026-11-17）。
 *
 * 浏览器核心能力里，「关错了要能找回来」和前进后退一样常用。栈放在**主进程**：
 * 单关/多选/关闭其他/关闭全部最终都走 closeTab，只有这里能保证每一条关闭路径都被记住，
 * 不会因为渲染层换了一版批量关闭逻辑就漏记。
 *
 * 纯函数（不依赖 electron/node），便于单测钉住上限与过滤规则。
 */

export interface ClosedTabEntry {
  url: string
  title: string
  closedAt: number
}

/** 每家店最多记这么多条：恢复是"刚关掉的"，不是无限归档 */
export const CLOSED_TAB_LIMIT = 20

/** 是否值得记住：只记用户看得见的 http(s) 页面，空白页/采集页/后台页不记 */
export function shouldRememberClosedTab(tab: {
  url?: string
  internal?: boolean
  worker?: boolean
}): boolean {
  if (!tab || tab.internal === true || tab.worker === true) return false
  return /^https?:\/\//i.test(String(tab.url || '').trim())
}

/** 入栈：保持"后关的在栈顶"，超过上限丢最旧的 */
export function pushClosedTab(
  stack: readonly ClosedTabEntry[],
  entry: ClosedTabEntry,
  limit = CLOSED_TAB_LIMIT
): ClosedTabEntry[] {
  return [...stack, entry].slice(-Math.max(1, limit))
}

/** 栈顶（下一个要恢复的）；空栈返回 null，不伪造 */
export function peekClosedTab(stack: readonly ClosedTabEntry[]): ClosedTabEntry | null {
  return stack.length ? stack[stack.length - 1] : null
}

/** 恢复成功后弹出栈顶；空栈原样返回空数组 */
export function popClosedTab(stack: readonly ClosedTabEntry[]): ClosedTabEntry[] {
  return stack.length ? stack.slice(0, -1) : []
}

/**
 * webview 挂载顺序的稳定合并（2026-11-18）。
 *
 * 为什么不能直接按标签顺序渲染：Electron `<webview>` 是自定义元素，**在 DOM 里移动**
 * 会触发断开/重新连接，等于把 guest 销毁重建——标签保活就白做了。
 * 标签保活集合变化时只允许"末尾追加新页 / 删除离开的页"，已有页面的相对顺序保持不变。
 */
export function mergeWebviewOrder(current: readonly string[], desired: readonly string[]): string[] {
  const desiredSet = new Set(desired)
  const next = current.filter(key => desiredSet.has(key))
  const seen = new Set(next)
  for (const key of desired) {
    if (seen.has(key)) continue
    next.push(key)
    seen.add(key)
  }
  return next
}

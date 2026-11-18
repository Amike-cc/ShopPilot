import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { selectKeepAliveTabIds } from '../../apps/desktop/src/main/browser/tab-keep-alive'
import { mergeWebviewOrder } from '../../apps/desktop/src/renderer/src/features/workbench/webview-order'
const read = (path: string) => readFileSync(path, 'utf8')
const core = read('apps/desktop/src/main/browser/window-browser-core.ts')
const surface = read('apps/desktop/src/renderer/src/features/workbench/DashboardBrowserSurface.vue')
const settings = read('apps/desktop/src/renderer/src/features/workbench/UnifiedSettingsPage.vue')
const mainIndex = read('apps/desktop/src/main/index.ts')
const handlers = read('apps/desktop/src/main/ipc/browser-handlers.ts')

/**
 * 标签页保活（2026-11-18）：同店 LRU 上限 + webview 稳定顺序。
 *
 * 关键口径：
 *   · 活动页必须保活；固定标签次优先；其余按 lastActiveAt；
 *   · 后台店铺只保活动页（切店释放多余标签，避免 N 店 × M 标签吃内存）；
 *   · 渲染层挂载顺序只追加/删除，移动 webview 元素会销毁 guest。
 */
const tab = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  isPinned: false,
  lastActiveAt: 0,
  orderIndex: 0,
  ...extra
})

describe('同店标签页保活：选哪些', () => {
  it('活动页永远在；上限 1 时只保活动页', () => {
    const ids = selectKeepAliveTabIds([tab('a'), tab('b'), tab('c')], 'b', 1, true)
    expect([...ids]).toEqual(['b'])
  })

  it('固定标签优先于普通后台页，其余按最近激活时间', () => {
    const tabs = [
      tab('active', { lastActiveAt: 100 }),
      tab('pinned', { isPinned: true, lastActiveAt: 10 }),
      tab('recent', { lastActiveAt: 300 }),
      tab('old', { lastActiveAt: 1 })
    ]
    const ids = selectKeepAliveTabIds(tabs, 'active', 3, true)
    expect([...ids]).toEqual(['active', 'pinned', 'recent'])
  })

  it('后台店铺只保活动页（切店即释放同店后台标签）', () => {
    const ids = selectKeepAliveTabIds([
      tab('active', { lastActiveAt: 100 }),
      tab('recent', { lastActiveAt: 300 }),
      tab('pinned', { isPinned: true })
    ], 'active', 6, false)
    expect([...ids]).toEqual(['active'])
  })

  it('采集页与后台工作页不占标签保活名额', () => {
    const tabs = [
      tab('active'),
      tab('internal', { internal: true, lastActiveAt: 999 }),
      tab('worker', { worker: true, lastActiveAt: 999 }),
      tab('normal', { lastActiveAt: 1 })
    ]
    const ids = selectKeepAliveTabIds(tabs, 'active', 6, true)
    expect([...ids]).toEqual(['active', 'normal'])
  })

  it('没有活动页时也只按上限选最近的，不返回空集合导致页面全丢', () => {
    const ids = selectKeepAliveTabIds([tab('a', { lastActiveAt: 2 }), tab('b', { lastActiveAt: 1 })], null, 1, true)
    expect([...ids]).toEqual(['a'])
  })
})

describe('webview 挂载顺序：只追加/删除', () => {
  it('新页面追加到末尾，已有页面的相对顺序不变', () => {
    expect(mergeWebviewOrder(['a', 'b'], ['b', 'a', 'c'])).toEqual(['a', 'b', 'c'])
  })

  it('离开的页面被移除，剩余顺序保持', () => {
    expect(mergeWebviewOrder(['a', 'b', 'c'], ['c', 'a'])).toEqual(['a', 'c'])
  })

  it('空集合与重复 key 不产生重复项', () => {
    expect(mergeWebviewOrder([], ['a', 'a', 'b'])).toEqual(['a', 'b'])
    expect(mergeWebviewOrder(['a'], [])).toEqual([])
  })
})

describe('标签保活：接线守卫', () => {
  it('主进程把 keepAlive 下发，并记录最近激活时间', () => {
    expect(core).toContain('selectKeepAliveTabIds')
    expect(core).toContain('keepAlive: keepAliveIds.has(tab.id)')
    expect(core).toContain('tab.lastActiveAt = Date.now()')
    expect(core).toContain('export function setTabKeepAliveLimit')
    expect(core).toContain('export function getTabKeepAliveIds')
    expect(handlers).toContain('keepAlive: keepAliveIds.has(t.id)')
  })

  it('渲染层按 keepAlive 挂载，并用稳定顺序防止 webview 移动重载', () => {
    expect(surface).toContain('tab.keepAlive === true')
    expect(surface).toContain('mergeWebviewOrder')
    expect(surface).toContain('webviewOrder')
    expect(surface).toContain('desiredWebviews')
  })

  it('设置项 1–6 默认 3，主进程启动时读取、保存时即时生效', () => {
    expect(settings).toContain("'browser.tabKeepAliveLimit'")
    expect(settings).toContain('applyTabKeepAlive')
    expect(settings).toContain('maintenance-tab-keepalive-hint')
    expect(mainIndex).toContain("browser.tabKeepAliveLimit")
    expect(mainIndex).toContain('setTabKeepAliveLimit')
  })
})

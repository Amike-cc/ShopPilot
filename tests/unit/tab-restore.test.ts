import { describe, expect, it } from 'vitest'
import { restoreTabsFromRows } from '../../apps/desktop/src/main/browser/tab-restore'

describe('店铺标签恢复', () => {
  it('按库中的顺序恢复 URL / 标题 / 固定状态', () => {
    const restored = restoreTabsFromRows([
      { id: 't1', url: 'https://fxg.jinritemai.com/ffa/g/list', title: '商品管理', is_pinned: 1, order_index: 0, last_active_at: 100 },
      { id: 't2', url: 'https://fxg.jinritemai.com/ffa/mshop/homepage/index', title: '店铺首页', is_pinned: 0, order_index: 1, last_active_at: 200 }
    ])
    expect(restored.tabs.map(tab => tab.id)).toEqual(['t1', 't2'])
    expect(restored.tabs[0]).toMatchObject({
      url: 'https://fxg.jinritemai.com/ffa/g/list',
      title: '商品管理',
      isPinned: true,
      orderIndex: 0
    })
    expect(restored.tabs[1].isPinned).toBe(false)
  })

  it('活动页取 last_active_at 最新的一张，而不是顺序第一张', () => {
    const restored = restoreTabsFromRows([
      { id: 'first', url: 'https://a.example/1', title: 'A', order_index: 0, last_active_at: 10 },
      { id: 'recent', url: 'https://a.example/2', title: 'B', order_index: 1, last_active_at: 999 },
      { id: 'older', url: 'https://a.example/3', title: 'C', order_index: 2, last_active_at: 50 }
    ])
    expect(restored.activeTabId).toBe('recent')
  })

  it('没有任何激活记录时回落到顺序第一张', () => {
    const restored = restoreTabsFromRows([
      { id: 't1', url: 'https://a.example/1', title: 'A', order_index: 0, last_active_at: null },
      { id: 't2', url: 'https://a.example/2', title: 'B', order_index: 1 }
    ])
    expect(restored.activeTabId).toBe('t1')
  })

  it('非法历史 URL 退化为 about:blank，不阻塞整店恢复', () => {
    const restored = restoreTabsFromRows([
      { id: 'bad', url: 'javascript:alert(1)', title: '坏地址', order_index: 0, last_active_at: 1 },
      { id: 'good', url: 'https://a.example/ok', title: '正常', order_index: 1, last_active_at: 2 }
    ])
    expect(restored.tabs[0].url).toBe('about:blank')
    expect(restored.tabs[1].url).toBe('https://a.example/ok')
    expect(restored.activeTabId).toBe('good')
  })

  it('空表返回空集合（由调用方创建首页）', () => {
    expect(restoreTabsFromRows([])).toEqual({ tabs: [], activeTabId: null })
  })
})

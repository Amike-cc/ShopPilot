import { describe, it, expect } from 'vitest'
import { buildWorkbenchNotifications } from '../../apps/desktop/src/renderer/src/features/workbench/notification-center'

const NOW = 1_800_000_000_000

function task(id: string, name: string, status: string, extra: Record<string, unknown> = {}) {
  return { id, name, latestRun: { id: `run_${id}`, status, ...extra } }
}

describe('工作台通知中心：只把真实状态映射成通知', () => {
  it('没有任务、没有未读 → 空数组（界面显示暂无通知）', () => {
    expect(buildWorkbenchNotifications({ tasks: [], customerUnread: 0, now: NOW })).toEqual([])
  })

  it('任务运行状态不再生成通知（通知中心只聚合客服未读）', () => {
    const items = buildWorkbenchNotifications({
      tasks: [
        task('run', '巡检', 'running'),
        task('wait', '巡检', 'waiting_confirmation'),
        task('bad', '巡检', 'failed', { finishedAt: NOW - 1000 }),
        task('ok', '巡检', 'succeeded', { finishedAt: NOW - 1000 })
      ],
      now: NOW
    })
    expect(items).toEqual([])
  })

  it('有逐店未读时按店铺展开，未读多的在前，并带 storeId', () => {
    const items = buildWorkbenchNotifications({
      tasks: [],
      customerUnread: 7,
      customerUnreadByStore: { a: 2, b: 5, c: 0 },
      stores: [
        { id: 'a', name: '店铺A', platform: '抖店' },
        { id: 'b', name: '店铺B', platform: '快手小店' },
        { id: 'c', name: '店铺C', platform: '微信小店' }
      ],
      now: NOW
    })
    expect(items.map(item => item.storeId)).toEqual(['b', 'a'])
    expect(items[0].title).toContain('店铺B')
    expect(items[0].title).toContain('5')
    expect(items[1].title).toContain('店铺A')
  })

  it('客服未读生成一条可跳转通知，99+ 截断', () => {
    const one = buildWorkbenchNotifications({ tasks: [], customerUnread: 3, now: NOW })
    expect(one).toHaveLength(1)
    expect(one[0]).toMatchObject({ kind: 'customer_unread', target: 'customer-service', tone: 'warning' })
    expect(one[0].title).toContain('3')

    const many = buildWorkbenchNotifications({ tasks: [], customerUnread: 120, now: NOW })
    expect(many[0].title).toContain('99+')
    expect(buildWorkbenchNotifications({ tasks: [], customerUnread: -2, now: NOW })).toEqual([])
  })

  it('监控暂停时保留未读并在详情里标注“最后读数”，不把它当成 0', () => {
    const live = buildWorkbenchNotifications({
      tasks: [], customerUnread: 3, customerUnreadByStore: { a: 3 },
      customerMonitorActive: true,
      stores: [{ id: 'a', name: '店铺A', platform: '抖店' }], now: NOW
    })
    expect(live[0].detail).not.toContain('监控已暂停')
    const stale = buildWorkbenchNotifications({
      tasks: [], customerUnread: 3, customerUnreadByStore: { a: 3 },
      customerMonitorActive: false,
      stores: [{ id: 'a', name: '店铺A', platform: '抖店' }], now: NOW
    })
    expect(stale).toHaveLength(1)
    expect(stale[0].title).toContain('3')
    expect(stale[0].detail).toContain('监控已暂停')
    expect(stale[0].detail).toContain('最后读数')
  })
})

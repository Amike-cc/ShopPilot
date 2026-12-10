import { describe, it, expect } from 'vitest'
import { pickLatestCollectTask } from '@shared/constants/collection'

/**
 * 采集任务"认领口径"的回归（2026-10-15 审查 C2/C3）。
 *
 * 认领任务（点「采集」复用哪个任务）必须取 updatedAt 最新的那一条：
 * 库里存在历史重复同名任务时，按列表序取第一个会命中另一个任务。
 * 发票/涉税已下线，这里用经营数据采集的前缀钉住纯函数行为。
 */
describe('pickLatestCollectTask：认领"这家店的采集任务"的唯一口径', () => {
  const task = (id: string, storeScope: string, name: string, updatedAt: number) => ({ id, storeScope, name, updatedAt })

  it('取 updatedAt 最新的，而不是列表里先出现的（列表序是 created_at DESC，两者可以不同）', () => {
    const picked = pickLatestCollectTask([
      task('newest-created', 's1', '经营指标采集 · 微信小店', 100),
      task('newest-updated', 's1', '经营指标采集 · 微信小店', 900)
    ], 's1', '经营指标采集 · ')
    expect(picked?.id).toBe('newest-updated')
  })

  it('只认同一家店、同一前缀：别的店 / 别的前缀 / 用户自建任务都不碰', () => {
    const list = [
      task('a', 's1', '经营指标采集 · 微信小店', 100),
      task('b', 's2', '经营指标采集 · 抖店', 500),
      task('c', 's1', '商品同步 · 微信小店', 600),
      task('d', 's1', '自定义任务 · 九月对账', 700)
    ]
    expect(pickLatestCollectTask(list, 's1', '经营指标采集 · ')?.id).toBe('a')
  })

  it('updatedAt 缺失按 0 处理（平手保留先遇到的）；名字为空不崩；空列表给 null', () => {
    const list = [
      { id: 'no-updated', storeScope: 's1', name: '经营指标采集 · 云店' } as any,
      task('zero', 's1', '经营指标采集 · 云店', 0)
    ]
    expect(pickLatestCollectTask(list, 's1', '经营指标采集 · ')?.id).toBe('no-updated')
    expect(pickLatestCollectTask([{ id: 'x', storeScope: 's1', updatedAt: 5 } as any], 's1', '经营指标采集 · ')).toBeNull()
    expect(pickLatestCollectTask([], 's1', '经营指标采集 · ')).toBeNull()
  })
})

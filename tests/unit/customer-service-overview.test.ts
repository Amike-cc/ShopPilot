import { describe, expect, it } from 'vitest'
import type { CustomerMessageCheck } from '@shared/contracts/customer-service'
import {
  customerCheckedAtLabel,
  customerConversationsOf,
  customerRailLabel,
  customerUnreadOf,
  freshnessNowAfterStatusChange,
  nextUnreadStoreId,
  sortStoresByUnread,
  summarizeCustomerUnread
} from '../../apps/desktop/src/renderer/src/features/customer-service/customer-service-overview'

const NOW = 1_800_000_000_000

function check(overrides: Partial<CustomerMessageCheck> = {}): CustomerMessageCheck {
  return {
    storeId: 'store_a',
    platform: '抖店',
    status: 'AVAILABLE',
    unreadCount: 3,
    conversationCount: 8,
    reasonCode: 'DOM_EVIDENCE_CAPTURED',
    message: '已从平台客服页面读取消息摘要',
    capturedAt: NOW - 10_000,
    freshness: 'FRESH',
    sourceUrlHash: null,
    evidence: null,
    ...overrides
  }
}

describe('客服接待总览（只读安全计数）', () => {
  it('未读/会话数只在新鲜且 AVAILABLE 时给出，其余一律 null', () => {
    expect(customerUnreadOf(check(), NOW)).toBe(3)
    expect(customerConversationsOf(check(), NOW)).toBe(8)
    expect(customerUnreadOf(check({ status: 'LOGIN_REQUIRED', unreadCount: null }), NOW)).toBeNull()
    expect(customerUnreadOf(check({ freshness: 'STALE' }), NOW)).toBeNull()
    expect(customerUnreadOf(check({ capturedAt: NOW - 120_000 }), NOW)).toBeNull()
    expect(customerUnreadOf(check({ unreadCount: 0 }), NOW)).toBe(0)
  })

  it('侧栏文案优先展示未读数，其次如实说明状态', () => {
    expect(customerRailLabel(check(), { hasEntry: true, now: NOW })).toBe('未读 3')
    expect(customerRailLabel(check({ unreadCount: 0 }), { hasEntry: true, now: NOW })).toBe('无未读')
    expect(customerRailLabel(check({ status: 'LOGIN_REQUIRED', unreadCount: null }), { hasEntry: true, now: NOW })).toBe('待登录')
    expect(customerRailLabel(null, { hasEntry: true, now: NOW })).toBe('未检查')
    expect(customerRailLabel(check(), { hasEntry: false, now: NOW })).toBe('未配置')
    expect(customerRailLabel(check({ capturedAt: NOW - 120_000 }), { hasEntry: true, now: NOW })).toBe('状态过期')
  })

  it('未读汇总只累加可用店铺，不把过期状态算进去', () => {
    const summary = summarizeCustomerUnread({
      a: check({ storeId: 'a', unreadCount: 3 }),
      b: check({ storeId: 'b', unreadCount: 5 }),
      c: check({ storeId: 'c', unreadCount: 0 }),
      d: check({ storeId: 'd', freshness: 'STALE' }),
      e: check({ storeId: 'e', status: 'LOGIN_REQUIRED', unreadCount: null })
    }, ['a', 'b', 'c', 'd', 'e'], NOW)
    expect(summary).toEqual({ totalUnread: 8, unreadStores: 2 })
  })

  it('未读优先排序：未读多的在前，未读相同保持原顺序', () => {
    const checks = {
      a: check({ storeId: 'a', unreadCount: 1 }),
      b: check({ storeId: 'b', unreadCount: 5 }),
      c: check({ storeId: 'c', unreadCount: 0 }),
      d: check({ storeId: 'd', unreadCount: 1 })
    }
    const sorted = sortStoresByUnread([{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }], checks, NOW)
    expect(sorted.map(item => item.id)).toEqual(['b', 'a', 'd', 'c'])
  })

  it('下一家未读从当前店之后循环查找，没有未读时返回 null', () => {
    const checks = {
      a: check({ storeId: 'a', unreadCount: 0 }),
      b: check({ storeId: 'b', unreadCount: 2 }),
      c: check({ storeId: 'c', unreadCount: 1 })
    }
    expect(nextUnreadStoreId(checks, ['a', 'b', 'c'], 'a', NOW)).toBe('b')
    expect(nextUnreadStoreId(checks, ['a', 'b', 'c'], 'b', NOW)).toBe('c')
    expect(nextUnreadStoreId(checks, ['a', 'b', 'c'], 'c', NOW)).toBe('b')
    expect(nextUnreadStoreId({ a: check({ unreadCount: 0 }) }, ['a'], 'a', NOW)).toBeNull()
  })

  it('最近检查只展示时分，未检查时如实说未检查', () => {
    expect(customerCheckedAtLabel(null)).toBe('未检查')
    expect(customerCheckedAtLabel(check({ capturedAt: 0 }))).toBe('未检查')
    expect(customerCheckedAtLabel(check({ capturedAt: new Date(2026, 11, 3, 9, 5).getTime() }))).toMatch(/09:05/)
  })
})

describe('状态变化时校准"现在"（2026-12-05 审查）', () => {
  it('新结果的 capturedAt 晚于界面上一格 now 时，now 跟着校准（否则刚检查完就被判"状态过期"）', () => {
    const previousNow = NOW
    const fresh = check({ capturedAt: NOW + 8_000 })
    // 界面的 now 每 15 秒才走一格：用旧格判断，新结果会被判过期、未读数不显示
    expect(customerUnreadOf(fresh, previousNow)).toBeNull()
    const next = freshnessNowAfterStatusChange({ a: fresh }, previousNow, NOW + 1_000)
    expect(next).toBe(NOW + 8_000)
    expect(customerUnreadOf(fresh, next)).toBe(3)
  })

  it('now 不倒退：结果更旧时保持原来的 now，没有结果时取当前时刻', () => {
    expect(freshnessNowAfterStatusChange({ a: check({ capturedAt: NOW - 60_000 }) }, NOW, NOW - 5_000)).toBe(NOW)
    expect(freshnessNowAfterStatusChange({}, NOW, NOW + 2_000)).toBe(NOW + 2_000)
    expect(freshnessNowAfterStatusChange({ a: null, b: undefined }, Number.NaN, NOW + 3_000)).toBe(NOW + 3_000)
  })
})

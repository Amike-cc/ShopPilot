import { describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  const inserted: unknown[][] = []
  type FakeStatement = { all: () => unknown[]; run: (...values: unknown[]) => { changes: number } }
  const db = {
    // 显式标注入参/返回：否则 vi.fn 会把 listStores 推成 () => never[]、prepare 推成无参，
    // 测试里再用 mockReturnValue/mockImplementation 覆盖就会报 TS 类型错（typecheck:tests 挂在 Release 门槛）。
    prepare: vi.fn((_sql: string): FakeStatement => ({
      all: () => [],
      run: (...values: unknown[]) => { inserted.push(values); return { changes: 1 } }
    }))
  }
  return { inserted, db, getStore: vi.fn(), listStores: vi.fn((): Array<{ id: string; platform: string }> => []), emit: vi.fn() }
})

vi.mock('electron', () => ({}))
vi.mock('../../apps/desktop/src/main/db/database', () => ({ getDatabase: () => mocks.db }))
vi.mock('../../apps/desktop/src/main/stores/store-manager', () => ({ getStore: mocks.getStore, listStores: mocks.listStores }))
vi.mock('../../apps/desktop/src/main/browser/window-manager', () => ({
  borrowCollectionPage: vi.fn(),
  emitToRenderer: mocks.emit
}))
vi.mock('../../apps/desktop/src/main/services/logger', () => ({ logMain: vi.fn() }))

import {
  buildCustomerMessageProbeScript,
  CUSTOMER_MONITOR_RETRY_CHANGED_MS,
  CUSTOMER_MONITOR_RETRY_ERROR_MS,
  CUSTOMER_MONITOR_RETRY_LOGIN_MS,
  CustomerMessageMonitor,
  customerMonitorRetryDelayMs,
  interpretCustomerMessageProbe
} from '../../apps/desktop/src/main/services/customer-message-monitor'
import { isCustomerMessageCheckFresh } from '../../packages/shared/src/contracts/customer-service'

describe('客服消息监控', () => {
  it('只把实时窗口内的检查当作可用摘要', () => {
    expect(isCustomerMessageCheckFresh(1_000, 91_000)).toBe(true)
    expect(isCustomerMessageCheckFresh(1_000, 91_001)).toBe(false)
    expect(isCustomerMessageCheckFresh(0, 1_000)).toBe(false)
  })
  it('探针只返回结构化计数和证据，不返回正文', () => {
    const script = buildCustomerMessageProbeScript(['客服', '会话'])
    expect(script).toContain('unreadCount')
    expect(script).toContain('conversationCount')
    expect(script).not.toContain('return document.body.innerText')
    expect(script).not.toContain('return document.body.textContent')
  })

  it('登录页证据不会被当作 0 条消息', () => {
    const result = interpretCustomerMessageProbe({ documentReady: true, messageContext: false, loginSignals: 2 })
    expect(result.status).toBe('LOGIN_REQUIRED')
    expect(result.unreadCount).toBeNull()
    expect(result.conversationCount).toBeNull()
  })

  it('页面改版或缺少计数证据时保持未验证', () => {
    expect(interpretCustomerMessageProbe({ documentReady: true, messageContext: false }).status).toBe('PAGE_CHANGED')
    const noCount = interpretCustomerMessageProbe({ documentReady: true, messageContext: true, conversationSignals: 1 })
    expect(noCount.status).toBe('NOT_VERIFIED')
    expect(noCount.unreadCount).toBeNull()
    expect(noCount.conversationCount).toBeNull()
  })

  it('真实摘要可通过独立页面运行时保存并广播', async () => {
    mocks.inserted.length = 0
    mocks.getStore.mockReturnValue({ id: 'store-1', platform: '抖店' })
    const wc = {
      isDestroyed: () => false,
      loadURL: vi.fn(async () => undefined),
      executeJavaScript: vi.fn(async () => ({
        documentReady: true, messageContext: true, unreadCount: 3, conversationCount: 2,
        unreadSignals: 1, conversationSignals: 2, loginSignals: 0
      }))
    } as any
    const release = vi.fn()
    const monitor = new CustomerMessageMonitor({
      now: () => 1_700_000_000_000,
      borrowPage: () => ({ waitForWebContents: async () => wc, release }),
      emit: mocks.emit
    })
    const result = await monitor.check('store-1')
    expect(result.status).toBe('AVAILABLE')
    expect(result.unreadCount).toBe(3)
    expect(result.conversationCount).toBe(2)
    expect(wc.loadURL).toHaveBeenCalledOnce()
    expect(release).toHaveBeenCalledOnce()
    expect(mocks.inserted).toHaveLength(2)
    // 第三次是「客服有新消息」提醒事件：未读从无到 3 属于首次增长，按判据提醒一次
    // （节流/去重/读掉解禁的细节在 tests/unit/customer-message-alert.test.ts 里钉死）
    expect(mocks.emit.mock.calls.map(call => call[0])).toEqual([
      'customerService:statusChanged',
      'customerService:statusChanged',
      'customerService:newMessage'
    ])
    expect(mocks.emit.mock.calls.slice(0, 2).map(call => (call[1] as any).status)).toEqual(['CHECKING', 'AVAILABLE'])
  })

  it('页面已在该店铺允许的客服域名时重复检查只探测，不反复重载页面', async () => {
    mocks.inserted.length = 0
    mocks.getStore.mockReturnValue({ id: 'store-1', platform: '抖店' })
    let currentUrl = ''
    const wc = {
      isDestroyed: () => false,
      getURL: () => currentUrl,
      loadURL: vi.fn(async (url: string) => { currentUrl = url }),
      executeJavaScript: vi.fn(async () => ({
        documentReady: true, messageContext: true, unreadCount: 2, conversationCount: 1,
        unreadSignals: 1, conversationSignals: 1, loginSignals: 0
      }))
    } as any
    const monitor = new CustomerMessageMonitor({
      now: () => 1_700_000_000_000,
      borrowPage: () => ({ waitForWebContents: async () => wc, release: vi.fn() }),
      emit: mocks.emit
    })

    await monitor.check('store-1')
    await monitor.check('store-1')

    expect(wc.loadURL).toHaveBeenCalledOnce()
    // 两次探测 + 观察器**只注入一次**（watchedWebContents 按 guest 去重）：
    // 重复检查不能把脚本越注越多
    expect(wc.executeJavaScript).toHaveBeenCalledTimes(3)
  })

  it('应用锁定时不创建客服页面、不读取店铺列表，也不写入监控台账', async () => {
    mocks.inserted.length = 0
    mocks.emit.mockClear()
    const borrowPage = vi.fn()
    const listStores = mocks.listStores
    listStores.mockClear()
    const monitor = new CustomerMessageMonitor({
      now: () => 1_700_000_000_000,
      borrowPage: borrowPage as any,
      emit: mocks.emit,
      isLocked: () => true
    })

    await expect(monitor.check('store-locked')).resolves.toMatchObject({ status: 'ERROR', reasonCode: 'APP_LOCKED' })
    await expect(monitor.checkAll()).resolves.toBeUndefined()
    expect(borrowPage).not.toHaveBeenCalled()
    expect(listStores).not.toHaveBeenCalled()
    expect(mocks.inserted).toHaveLength(0)
  })

  it('锁定只暂停原本运行的监控，解锁后恢复；手动停止不会被偷偷重启', () => {
    let locked = false
    const closeAll = vi.fn()
    const monitor = new CustomerMessageMonitor({
      now: () => 1_700_000_000_000,
      borrowPage: () => ({ waitForWebContents: async () => null, release: vi.fn() }),
      emit: mocks.emit,
      closeAll,
      isLocked: () => locked
    })

    monitor.start()
    locked = true
    monitor.pauseForAppLock()
    expect(closeAll).toHaveBeenCalledTimes(1)
    locked = false
    monitor.resumeAfterAppUnlock()
    monitor.stop()
    expect(closeAll).toHaveBeenCalledTimes(2)

    const neverStarted = new CustomerMessageMonitor({
      now: () => 1_700_000_000_000,
      borrowPage: () => ({ waitForWebContents: async () => null, release: vi.fn() }),
      emit: mocks.emit,
      closeAll,
      isLocked: () => false
    })
    neverStarted.pauseForAppLock()
    neverStarted.resumeAfterAppUnlock()
    neverStarted.stop()
    expect(closeAll).toHaveBeenCalledTimes(4)
  })

  it('调度在首轮之后按完成时间等待，慢检查期间不会叠加新一轮', async () => {
    vi.useFakeTimers()
    // 不初始化成 null：初始化会让 TS 把类型收窄成 null，后面 Promise 回调里的赋值不可见，
    // finishFirst?.() 会被判成对 never 的调用。留成未赋值的 `| undefined` 才符合"回调里才赋值"。
    let finishFirst: (() => void) | undefined
    const firstRun = new Promise<void>(resolve => { finishFirst = resolve })
    const monitor = new CustomerMessageMonitor({
      now: () => 1_700_000_000_000,
      borrowPage: vi.fn() as any,
      emit: mocks.emit,
      isLocked: () => false
    })
    const checkAll = vi.spyOn(monitor, 'checkAll')
      .mockImplementationOnce(() => firstRun)
      .mockResolvedValue(undefined)

    try {
      monitor.start()
      await vi.advanceTimersByTimeAsync(14_999)
      expect(checkAll).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(1)
      expect(checkAll).toHaveBeenCalledOnce()
      await vi.advanceTimersByTimeAsync(90_000)
      expect(checkAll).toHaveBeenCalledOnce()

      finishFirst?.()
      await Promise.resolve()
      await vi.advanceTimersByTimeAsync(44_999)
      expect(checkAll).toHaveBeenCalledOnce()
      await vi.advanceTimersByTimeAsync(1)
      expect(checkAll).toHaveBeenCalledTimes(2)
    } finally {
      monitor.stop()
      vi.useRealTimers()
    }
  })

  it('监控停止后迟到的页面结果不会写库或广播', async () => {
    mocks.inserted.length = 0
    mocks.emit.mockClear()
    let releaseLoad: (() => void) | undefined
    const loadFinished = new Promise<void>(resolve => { releaseLoad = resolve })
    const wc = {
      isDestroyed: () => false,
      loadURL: vi.fn(() => loadFinished),
      executeJavaScript: vi.fn(async () => ({
        documentReady: true, messageContext: true, unreadCount: 1, conversationCount: 1,
        unreadSignals: 1, conversationSignals: 1, loginSignals: 0
      }))
    } as any
    const monitor = new CustomerMessageMonitor({
      now: () => 1_700_000_000_000,
      borrowPage: () => ({ waitForWebContents: async () => wc, release: vi.fn() }),
      emit: mocks.emit,
      closeAll: vi.fn()
    })
    const checking = monitor.check('store-1')
    await Promise.resolve()
    monitor.stop()
    releaseLoad?.()
    await expect(checking).resolves.toMatchObject({ status: 'ERROR', reasonCode: 'MONITOR_STOPPED' })
    expect(mocks.inserted).toHaveLength(0)
    expect(mocks.emit.mock.calls.map(call => (call[1] as any).reasonCode)).toEqual(['CHECK_IN_PROGRESS'])
  })

  it('店铺删除竞态不会把第二次请求误报为检查中', async () => {
    let releasePage: (() => void) | undefined
    const pageReady = new Promise<void>(resolve => { releasePage = resolve })
    let alive = true
    mocks.getStore.mockImplementation((storeId: string) => alive ? { id: storeId, platform: '抖店' } : null)
    const monitor = new CustomerMessageMonitor({
      now: () => 1_700_000_000_000,
      borrowPage: () => ({
        waitForWebContents: async () => { await pageReady; return null },
        release: vi.fn()
      }),
      emit: mocks.emit
    })
    const first = monitor.check('store-race')
    await Promise.resolve()
    alive = false
    await expect(monitor.check('store-race')).rejects.toThrow('STORE_NOT_FOUND')
    releasePage?.()
    await first
    mocks.getStore.mockReturnValue({ id: 'store-1', platform: '抖店' })
  })

  it('失败结果按状态冷却：登录失效 15 分钟、改版/无证据 5 分钟、其它错误 2 分钟', () => {
    expect(customerMonitorRetryDelayMs({ status: 'AVAILABLE' })).toBe(0)
    expect(customerMonitorRetryDelayMs({ status: 'CHECKING' })).toBe(0)
    expect(customerMonitorRetryDelayMs({ status: 'LOGIN_REQUIRED' })).toBe(CUSTOMER_MONITOR_RETRY_LOGIN_MS)
    expect(customerMonitorRetryDelayMs({ status: 'PAGE_CHANGED' })).toBe(CUSTOMER_MONITOR_RETRY_CHANGED_MS)
    expect(customerMonitorRetryDelayMs({ status: 'NOT_VERIFIED' })).toBe(CUSTOMER_MONITOR_RETRY_CHANGED_MS)
    expect(customerMonitorRetryDelayMs({ status: 'ERROR' })).toBe(CUSTOMER_MONITOR_RETRY_ERROR_MS)
  })

  it('冷却期内不再为失败店铺重建隐藏页（省掉 150–300MB/店的常驻 Chromium 页面）', async () => {
    const now = 1_700_000_000_000
    const borrowPage = vi.fn()
    mocks.listStores.mockReturnValue([{ id: 'store-1', platform: '拼多多' }])
    mocks.db.prepare.mockImplementation((sql: string) => ({
      all: () => String(sql).includes('customer_message_checks')
        ? [{
            store_id: 'store-1', platform: '拼多多', status: 'LOGIN_REQUIRED', unread_count: null,
            conversation_count: null, reason_code: 'LOGIN_REQUIRED', message: '需要登录',
            captured_at: now - 60_000, source_url_hash: null, evidence_json: null
          }]
        : [],
      run: () => ({ changes: 1 })
    }))
    try {
      const monitor = new CustomerMessageMonitor({
        now: () => now,
        borrowPage: borrowPage as any,
        emit: mocks.emit,
        displayedStoreId: () => null
      })
      await monitor.checkAll()
      expect(borrowPage).not.toHaveBeenCalled()
    } finally {
      mocks.listStores.mockReturnValue([])
      mocks.db.prepare.mockImplementation(() => ({ all: () => [], run: () => ({ changes: 1 }) }))
    }
  })

  it('冷却到期后会重新检查失败店铺（不会永久放弃）', async () => {
    const now = 1_700_000_000_000
    const borrowPage = vi.fn(() => ({ waitForWebContents: async () => null, release: vi.fn() }))
    mocks.listStores.mockReturnValue([{ id: 'store-1', platform: '拼多多' }])
    mocks.getStore.mockReturnValue({ id: 'store-1', platform: '拼多多' })
    mocks.db.prepare.mockImplementation((sql: string) => ({
      all: () => String(sql).includes('customer_message_checks')
        ? [{
            store_id: 'store-1', platform: '拼多多', status: 'LOGIN_REQUIRED', unread_count: null,
            conversation_count: null, reason_code: 'LOGIN_REQUIRED', message: '需要登录',
            captured_at: now - CUSTOMER_MONITOR_RETRY_LOGIN_MS - 1, source_url_hash: null, evidence_json: null
          }]
        : [],
      run: () => ({ changes: 1 })
    }))
    try {
      const monitor = new CustomerMessageMonitor({
        now: () => now,
        borrowPage: borrowPage as any,
        emit: mocks.emit,
        displayedStoreId: () => null
      })
      await monitor.checkAll()
      expect(borrowPage).toHaveBeenCalledOnce()
    } finally {
      mocks.listStores.mockReturnValue([])
      mocks.db.prepare.mockImplementation(() => ({ all: () => [], run: () => ({ changes: 1 }) }))
    }
  })
})

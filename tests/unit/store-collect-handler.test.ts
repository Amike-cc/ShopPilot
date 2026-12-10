import { beforeEach, describe, expect, it, vi } from 'vitest'
import { IPC_CHANNELS } from '@shared/contracts/ipc'

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (...args: any[]) => any>(),
  collect: vi.fn()
}))

vi.mock('electron', () => ({
  ipcMain: {
    handle: vi.fn((channel: string, handler: (...args: any[]) => any) => mocks.handlers.set(channel, handler))
  }
}))
vi.mock('../../apps/desktop/src/main/services/store-collect/kuaishou-collect-service', () => ({
  collectKuaishouAndSave: mocks.collect
}))
vi.mock('../../apps/desktop/src/main/services/renderer-trust', () => ({ assertTrustedRenderer: vi.fn() }))

import { registerStoreCollectHandlers } from '../../apps/desktop/src/main/ipc/store-collect-handlers'

const collected = {
  collect: {
    storeId: 'store_a',
    storeName: '柚子货架',
    platform: '快手小店',
    startedAt: 1,
    finishedAt: 2,
    durationMs: 1,
    status: 'SUCCEEDED',
    reasonCode: 'OK',
    message: '两个周期均按页面日期范围确认',
    periods: []
  },
  write: { runId: 'collect_a', written: 10, metaRows: 1, periods: ['LAST_7_DAYS', 'LAST_30_DAYS'], skippedPeriods: [] }
}

describe('只读采集 IPC（P2.2）', () => {
  beforeEach(() => {
    mocks.handlers.clear()
    vi.clearAllMocks()
    mocks.collect.mockResolvedValue(collected)
    registerStoreCollectHandlers()
  })

  it('只接受店铺 id，并把真实写入摘要一起返回', async () => {
    const event = {} as Electron.IpcMainInvokeEvent
    const response = await mocks.handlers.get(IPC_CHANNELS.COLLECTOR_KUAISHOU_COLLECT)?.(event, { storeId: 'store_a' })
    expect(response).toMatchObject({ ok: true, data: { collect: { status: 'SUCCEEDED' }, write: { written: 10 } } })
    expect(mocks.collect).toHaveBeenCalledWith('store_a')
  })

  it('拒绝多余参数与空店铺 id，不会触达采集服务', async () => {
    const event = {} as Electron.IpcMainInvokeEvent
    for (const raw of [{}, { storeId: '' }, { storeId: 'store_a', page: 'https://x' }, { storeId: 'store_a', script: 'x' }, { storeId: 'store_a', metric: 'gmv' }]) {
      const response = await mocks.handlers.get(IPC_CHANNELS.COLLECTOR_KUAISHOU_COLLECT)?.(event, raw)
      expect(response).toMatchObject({ ok: false, error: { code: 'COLLECT_INVALID_INPUT' } })
    }
    expect(mocks.collect).not.toHaveBeenCalled()
  })

  it('把服务层的显式错误码透传给界面', async () => {
    mocks.collect.mockRejectedValue(Object.assign(new Error('采集页不可见'), { code: 'STORE_NOT_VISIBLE' }))
    const event = {} as Electron.IpcMainInvokeEvent
    const response = await mocks.handlers.get(IPC_CHANNELS.COLLECTOR_KUAISHOU_COLLECT)?.(event, { storeId: 'store_a' })
    expect(response).toMatchObject({ ok: false, error: { code: 'STORE_NOT_VISIBLE' } })
  })
})

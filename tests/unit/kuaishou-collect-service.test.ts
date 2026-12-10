import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { KuaishouCollectPreview } from '@shared/kuaishou-collect'

const mocks = vi.hoisted(() => ({
  collect: vi.fn(),
  persist: vi.fn(),
  audit: vi.fn(),
  auditRequestId: vi.fn((id: string, detail?: string | null) => (detail ? id + '#' + detail : id)),
  getStore: vi.fn()
}))

vi.mock('../../apps/desktop/src/main/services/store-collect/kuaishou-collector', () => ({ collectKuaishouPreview: mocks.collect }))
vi.mock('../../apps/desktop/src/main/services/store-collect/kuaishou-snapshot-store', () => ({ persistKuaishouCollect: mocks.persist }))
vi.mock('../../apps/desktop/src/main/services/audit-logger', () => ({ writeAudit: mocks.audit, auditRequestId: mocks.auditRequestId }))
vi.mock('../../apps/desktop/src/main/stores/store-manager', () => ({ getStore: mocks.getStore }))
vi.mock('../../apps/desktop/src/main/services/logger', () => ({ logMain: vi.fn() }))

import { collectKuaishouAndSave } from '../../apps/desktop/src/main/services/store-collect/kuaishou-collect-service'

function previewOf(status: KuaishouCollectPreview['status'] = 'SUCCEEDED'): KuaishouCollectPreview {
  return {
    storeId: 'store_a',
    storeName: '柚子货架',
    platform: '快手小店',
    startedAt: 1,
    finishedAt: 2,
    durationMs: 2400,
    status,
    reasonCode: status === 'FAILED' ? 'STORE_NOT_VISIBLE' : 'OK',
    message: status === 'FAILED' ? '采集页不可见' : '两个周期均按页面日期范围确认',
    periods: []
  }
}

const writeOk = { runId: 'collect_run', written: 10, metaRows: 1, periods: ['LAST_7_DAYS', 'LAST_30_DAYS'], skippedPeriods: [] }

describe('只读采集服务（P2.2）', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.getStore.mockReturnValue({ id: 'store_a', name: '柚子货架' })
    mocks.collect.mockResolvedValue(previewOf())
    mocks.persist.mockReturnValue(writeOk)
  })

  it('采集后落库并写一条不含数值的审计', async () => {
    const result = await collectKuaishouAndSave('store_a')
    expect(result.write).toMatchObject({ written: 10 })
    expect(mocks.persist).toHaveBeenCalledTimes(1)
    const [previewArg, runId] = mocks.persist.mock.calls[0]
    expect(previewArg.storeName).toBe('柚子货架')
    expect(String(runId)).toMatch(/^collect_[0-9a-f]{16}$/)
    expect(mocks.audit).toHaveBeenCalledWith('store.readonlyCollect', 'success', expect.objectContaining({ storeId: 'store_a' }))
    const requestId = String(mocks.audit.mock.calls[0][2].requestId)
    expect(requestId).toContain('OK')
    expect(requestId).not.toContain('123450')
  })

  it('采集失败也留痕（failure），且不透传任何读数', async () => {
    mocks.collect.mockResolvedValue(previewOf('FAILED'))
    mocks.persist.mockReturnValue({ runId: 'collect_run', written: 0, metaRows: 0, periods: [], skippedPeriods: [], reason: 'STORE_NOT_VISIBLE' })
    const result = await collectKuaishouAndSave('store_a')
    expect(result.collect.status).toBe('FAILED')
    expect(mocks.audit).toHaveBeenCalledWith('store.readonlyCollect', 'failure', expect.objectContaining({ storeId: 'store_a' }))
  })

  it('同店并发只跑一次：第二个请求直接 ALREADY_RUNNING', async () => {
    let release: (value: KuaishouCollectPreview) => void = () => undefined
    mocks.collect.mockReturnValue(new Promise<KuaishouCollectPreview>(resolve => { release = resolve }))

    const first = collectKuaishouAndSave('store_a')
    const second = await collectKuaishouAndSave('store_a')
    expect(second.collect.reasonCode).toBe('ALREADY_RUNNING')
    expect(second.write.written).toBe(0)
    expect(mocks.collect).toHaveBeenCalledTimes(1)

    release(previewOf())
    await first
  })

  it('落库抛错时仍把采集结果回给界面，并记 failure', async () => {
    mocks.persist.mockImplementation(() => { throw new Error('database is locked') })
    const result = await collectKuaishouAndSave('store_a')
    expect(result.collect.status).toBe('SUCCEEDED')
    expect(result.write).toMatchObject({ written: 0, reason: 'WRITE_FAILED' })
    expect(mocks.audit).toHaveBeenCalledWith('store.readonlyCollect', 'failure', expect.anything())
  })
})

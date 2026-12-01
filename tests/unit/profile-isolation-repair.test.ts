import { describe, expect, it } from 'vitest'
import { planProfileIsolationRepair, type ProfileIsolationRow } from '../../apps/desktop/src/main/stores/profile-isolation-repair'
import { profileConfigDigest } from '../../apps/desktop/src/main/stores/profile-manager'

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.6367.243 Safari/537.36'

function row(storeId: string, patch: Partial<ProfileIsolationRow> = {}): ProfileIsolationRow {
  return {
    storeId,
    locked: false,
    userAgent: UA,
    language: 'zh-CN',
    timezone: 'Asia/Shanghai',
    screenWidth: 1920,
    screenHeight: 1080,
    colorDepth: 24,
    hardwareConcurrency: null,
    webglVendor: null,
    webglRenderer: null,
    createdAt: 1,
    ...patch
  }
}

function digestOf(row: ProfileIsolationRow): string {
  return profileConfigDigest({
    userAgent: row.userAgent,
    language: row.language,
    timezone: row.timezone,
    screenWidth: row.screenWidth,
    screenHeight: row.screenHeight,
    colorDepth: row.colorDepth,
    hardwareConcurrency: row.hardwareConcurrency,
    webglVendor: row.webglVendor,
    webglRenderer: row.webglRenderer
  })
}

describe('历史店铺指纹独立性修复', () => {
  it('同一套历史默认档案会被补成互不相同的核数/显卡组合', () => {
    const rows = [
      row('store_a', { createdAt: 1 }),
      row('store_b', { createdAt: 2 }),
      row('store_c', { createdAt: 3 })
    ]
    const plan = planProfileIsolationRepair(rows, '136.0.0.0')
    expect(plan.patches).toHaveLength(3)
    expect(new Set(plan.patches.map(patch => patch.configDigest)).size).toBe(3)
    for (const patch of plan.patches) {
      expect(patch.hardwareConcurrency).toBeGreaterThan(0)
      expect(patch.webglVendor).toBeTruthy()
      expect(patch.webglRenderer).toBeTruthy()
      expect(patch.configDigest).not.toBe(digestOf(rows[0]))
    }
  })

  it('已经独立完整的档案不会被改动', () => {
    const a = row('store_a', {
      createdAt: 1,
      hardwareConcurrency: 8,
      webglVendor: 'Google Inc. (NVIDIA)',
      webglRenderer: 'ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 Direct3D11 vs_5_0 ps_5_0, D3D11)'
    })
    const b = row('store_b', {
      createdAt: 2,
      screenWidth: 1600,
      screenHeight: 900,
      hardwareConcurrency: 4,
      webglVendor: 'Google Inc. (Intel)',
      webglRenderer: 'ANGLE (Intel, Intel(R) UHD Graphics 630 Direct3D11 vs_5_0 ps_5_0, D3D11)'
    })
    const plan = planProfileIsolationRepair([a, b], '136.0.0.0')
    expect(plan.patches).toHaveLength(0)
    expect(plan.unchanged).toBe(2)
  })

  it('完整但重复的档案只重播种后出现的那家，保留先出现者', () => {
    const values = {
      hardwareConcurrency: 8,
      webglVendor: 'Google Inc. (NVIDIA)',
      webglRenderer: 'ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 Direct3D11 vs_5_0 ps_5_0, D3D11)'
    }
    const a = row('store_a', { createdAt: 1, ...values })
    const b = row('store_b', { createdAt: 2, ...values })
    const plan = planProfileIsolationRepair([a, b], '136.0.0.0')
    expect(plan.patches).toHaveLength(1)
    expect(plan.patches[0].storeId).toBe('store_b')
    expect(plan.patches[0].configDigest).not.toBe(digestOf(a))
  })

  it('锁定档案不自动改；确定性输入输出稳定', () => {
    const rows = [row('store_a', { createdAt: 1, locked: true }), row('store_b', { createdAt: 2 })]
    const first = planProfileIsolationRepair(rows, '136.0.0.0')
    const second = planProfileIsolationRepair(rows, '136.0.0.0')
    expect(first.skippedLocked).toBe(1)
    expect(first.patches).toHaveLength(1)
    expect(first.patches[0].storeId).toBe('store_b')
    expect(JSON.stringify(first.patches)).toBe(JSON.stringify(second.patches))
  })
})

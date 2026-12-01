import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import {
  buildStoreEnvironmentPatch,
  emptyStoreEnvironment,
  fillStoreEnvironment
} from '../../apps/desktop/src/renderer/src/features/stores/store-environment'
import { randomStoreEnvironment } from '../../apps/desktop/src/renderer/src/features/stores/store-environment-random'

const PAGE = readFileSync('apps/desktop/src/renderer/src/features/workbench/UnifiedStorePage.vue', 'utf8')

describe('店铺环境表单', () => {
  it('空表单不提交任何环境字段（创建时保持自动生成）', () => {
    expect(buildStoreEnvironmentPatch(emptyStoreEnvironment())).toEqual({ patch: {} })
  })

  it('已保存 profile 与代理绑定会回填到编辑表单', () => {
    const draft = fillStoreEnvironment({
      userAgent: 'Mozilla/5.0 Chrome/140',
      language: 'zh-CN',
      timezone: 'Asia/Shanghai',
      screenWidth: 1920,
      screenHeight: 1080,
      colorDepth: 24,
      hardwareConcurrency: 8,
      webglVendor: 'Google Inc.',
      webglRenderer: 'ANGLE'
    }, 'proxy-1')
    expect(draft).toMatchObject({
      userAgent: 'Mozilla/5.0 Chrome/140',
      language: 'zh-CN',
      timezone: 'Asia/Shanghai',
      screenWidth: '1920',
      screenHeight: '1080',
      colorDepth: '24',
      hardwareConcurrency: '8',
      proxyId: 'proxy-1'
    })
  })

  it('文本/时区/数字字段都会进入 profile patch', () => {
    const { patch, error } = buildStoreEnvironmentPatch({
      ...emptyStoreEnvironment(),
      userAgent: ' Mozilla/5.0 Test ',
      language: 'en-US',
      timezone: 'America/New_York',
      screenWidth: '1366',
      screenHeight: '768',
      colorDepth: '24',
      hardwareConcurrency: '4',
      webglVendor: 'Vendor',
      webglRenderer: 'Renderer'
    })
    expect(error).toBeUndefined()
    expect(patch).toEqual({
      userAgent: 'Mozilla/5.0 Test',
      language: 'en-US',
      timezone: 'America/New_York',
      screenWidth: 1366,
      screenHeight: 768,
      colorDepth: 24,
      hardwareConcurrency: 4,
      webglVendor: 'Vendor',
      webglRenderer: 'Renderer'
    })
  })

  it('非法时区/语言/数字在界面先被拦下', () => {
    expect(buildStoreEnvironmentPatch({ ...emptyStoreEnvironment(), timezone: 'Asia/Not_A_City' }).error).toContain('时区')
    expect(buildStoreEnvironmentPatch({ ...emptyStoreEnvironment(), language: '中文' }).error).toContain('语言')
    expect(buildStoreEnvironmentPatch({ ...emptyStoreEnvironment(), screenWidth: '0' }).error).toContain('屏幕宽度')
    expect(buildStoreEnvironmentPatch({ ...emptyStoreEnvironment(), hardwareConcurrency: '1.5' }).error).toContain('CPU 核数')
    expect(buildStoreEnvironmentPatch({ ...emptyStoreEnvironment(), userAgent: 'x'.repeat(513) }).error).toContain('User-Agent')
  })

  it('添加店铺与编辑店铺都渲染环境表单，并在提交时保存环境', () => {
    expect(PAGE).toContain('<StoreEnvironmentFields v-model="createEnv"')
    expect(PAGE).toContain('<StoreEnvironmentFields v-model="editEnv"')
    expect(PAGE).toContain("mode=\"create\"")
    expect(PAGE).toContain("mode=\"edit\"")
    expect(PAGE).toContain('buildStoreEnvironmentPatch(createEnv.value)')
    expect(PAGE).toContain('await applyStoreEnvironment(storeId, createEnv.value, \'\')')
    expect(PAGE).toContain('await applyStoreEnvironment(editStoreId.value, editEnv.value, editEnvOriginalProxy.value')
    expect(PAGE).toContain('baseline: editEnvOriginal.value')
    // 编辑时先读取已保存环境；锁定时只允许改代理，不把未变的指纹再发一次
    expect(PAGE).toContain('window.shopilot.profile.get(storeId)')
    expect(PAGE).toContain('window.shopilot.session.status(storeId)')
    expect(PAGE).toContain('skipProfile: editEnvLocked.value')
  })

  it('随机环境只换设备指纹，语言/时区/代理保持不变且能通过表单校验', () => {
    const base = {
      ...emptyStoreEnvironment(),
      language: 'en-US',
      timezone: 'America/New_York',
      proxyId: 'proxy-1'
    }
    const generated = randomStoreEnvironment(base)
    expect(generated.language).toBe('en-US')
    expect(generated.timezone).toBe('America/New_York')
    expect(generated.proxyId).toBe('proxy-1')
    expect(generated.userAgent).toMatch(/^Mozilla\/5\.0 .*Chrome\/\d+\.\d+\.\d+\.\d+/)
    expect(Number(generated.screenWidth)).toBeGreaterThan(0)
    expect(Number(generated.screenHeight)).toBeGreaterThan(0)
    expect(Number(generated.hardwareConcurrency)).toBeGreaterThan(0)
    expect(generated.webglVendor).toBeTruthy()
    expect(generated.webglRenderer).toBeTruthy()
    expect(buildStoreEnvironmentPatch(generated).error).toBeUndefined()
  })

  it('新店默认随机环境，编辑弹窗可再次随机', () => {
    expect(PAGE).toContain("createEnv.value = randomStoreEnvironment(emptyStoreEnvironment())")
    expect(PAGE).toContain('function randomizeCreateEnv()')
    expect(PAGE).toContain('function randomizeEditEnv()')
    expect(PAGE).toContain('@randomize="randomizeCreateEnv"')
    expect(PAGE).toContain('@randomize="randomizeEditEnv"')
    // 连续生成应能产生不同组合（840 种组合下 12 次全相同的概率可忽略）
    const combos = new Set(Array.from({ length: 12 }, () => {
      const env = randomStoreEnvironment(emptyStoreEnvironment())
      return `${env.userAgent}/${env.screenWidth}x${env.screenHeight}/${env.hardwareConcurrency}/${env.webglRenderer}`
    }))
    expect(combos.size).toBeGreaterThan(1)
  })
})

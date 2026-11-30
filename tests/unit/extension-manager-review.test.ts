/**
 * 浏览器扩展生命周期/安装边界的回归钉（2026-11-30 审查）。
 *
 * extension-manager 依赖 Electron Session，纯单测无法真正 loadExtension；
 * 这里钉住几条“删掉就会静默退化”的实现约束，行为证据由 extensions-cdp-verify 覆盖。
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'fs'

const MANAGER = readFileSync('apps/desktop/src/main/services/extension-manager.ts', 'utf8')

function functionBody(name: string): string {
  const match = MANAGER.match(new RegExp(`export (?:async )?function ${name}\\([\\s\\S]*?\\n\\}`))
  return match?.[0] || ''
}

describe('浏览器扩展：多店加载与安装边界（2026-11-30 审查）', () => {
  it('加载失败按店铺记录，不能再被另一家店的成功覆盖', () => {
    expect(MANAGER).toContain('const loadErrors = new Map<string, Map<string, string>>()')
    expect(MANAGER).toContain('recordLoadError(slug, storeId, message)')
    expect(MANAGER).toContain('clearLoadError(slug, storeId)')
    expect(MANAGER).toContain('loadFailure(scanned.slug)')
    expect(MANAGER).toContain('loadErrorStores')
  })

  it('关店会把已加载扩展从 persist Session 卸掉，再清该店失败记录', () => {
    const forget = functionBody('forgetSession')
    expect(forget).toContain('removeExtension(electronId)')
    expect(forget).toContain('sessions.delete(storeId)')
    expect(forget).toContain('clearStoreLoadErrors(storeId)')
  })

  it('清单不合法的扩展不能被启用或重载', () => {
    const enable = functionBody('setExtensionEnabled')
    expect(enable).toContain('enabled && !installed.manifest')
    expect(enable).toContain('EXTENSION_INVALID')
    const reload = functionBody('reloadExtension')
    expect(reload).toContain('!installed.manifest')
    expect(reload).toContain('EXTENSION_INVALID')
  })

  it('插件中心覆盖安装先完整 staging 再替换，并拒绝同名副本', () => {
    expect(MANAGER).toContain('copyToStaging')
    expect(MANAGER).toContain('replaceWithStaging')
    const install = functionBody('installExtensionFromDirectory')
    expect(install).toContain('findSameName(read.manifest, slug)')
    expect(install).toContain('copyToStaging(source, scanned, root, \'install\')')
    expect(install).toContain('removeFromSessions(slug)')
    // staging 必须在卸载旧 Session 之前完成：复制失败时旧版本仍可用
    expect(install.indexOf('copyToStaging')).toBeLessThan(install.indexOf('removeFromSessions'))
  })

  it('总开关关闭按 Session 实际加载项卸载，不依赖目录列表', () => {
    const master = functionBody('setExtensionsMaster')
    expect(master).toContain('removeAllFromSessions()')
    expect(MANAGER).toContain('function removeAllFromSessions()')
  })
})

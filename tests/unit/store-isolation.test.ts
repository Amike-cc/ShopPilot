import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'

const read = (path: string) => readFileSync(path, 'utf8').replace(/\r\n/g, '\n')
const PROXY = read('apps/desktop/src/main/browser/proxy-manager.ts')
const SESSION_EXPORTER = read('apps/desktop/src/main/services/session-exporter.ts')
const SURFACE = read('apps/desktop/src/renderer/src/features/workbench/DashboardBrowserSurface.vue')
const MAIN = read('apps/desktop/src/main/index.ts')
const ENV_FIELDS = read('apps/desktop/src/renderer/src/features/workbench/StoreEnvironmentFields.vue')
const PROFILE_MANAGER = read('apps/desktop/src/main/stores/profile-manager.ts')
const CORE = read('apps/desktop/src/main/browser/window-browser-core.ts')
const ISOLATION = read('apps/desktop/src/main/browser/isolation.ts')
const BACKGROUND = read('apps/desktop/src/main/browser/background-page.ts')
const MONITOR = read('apps/desktop/src/main/services/customer-message-monitor.ts')

describe('店铺严格隔离（2026-11-30）', () => {
  it('一个代理出口只能绑定一家店铺，冲突时明确告诉用户占用者', () => {
    expect(PROXY).toContain('PROXY_BOUND_TO_OTHER_STORE')
    expect(PROXY).toContain('findProxyEndpointConflict')
    expect(PROXY).toContain('严格隔离要求每家店铺使用独立代理出口')
    // 冲突检查必须在写库/改 Session 之前
    const bind = PROXY.match(/export async function bindProxy[\s\S]*?\n\}/)
    expect(bind).toBeTruthy()
    const conflictIndex = bind![0].indexOf('PROXY_BOUND_TO_OTHER_STORE')
    const writeIndex = bind![0].indexOf('INSERT INTO store_proxies')
    expect(conflictIndex).toBeGreaterThan(-1)
    expect(writeIndex).toBeGreaterThan(conflictIndex)
  })

  it('同 host/port 的重复代理记录也不能绕过隔离；改代理地址同样要校验', () => {
    expect(PROXY).toContain('lower(p.host) = lower(?)')
    expect(PROXY).toContain('p.port = ?')
    expect(PROXY).toContain('JOIN proxies p ON p.id = sp.proxy_id')
    const update = PROXY.match(/export async function updateProxy[\s\S]*?\n\}/)
    expect(update).toBeTruthy()
    expect(update![0]).toContain('findProxyEndpointConflict(merged.host, merged.port, { excludeProxyId: proxyId })')
    expect(update![0].indexOf('PROXY_BOUND_TO_OTHER_STORE')).toBeLessThan(update![0].indexOf('UPDATE proxies SET'))
  })

  it('会话包不允许跨店导入（Cookie/指纹克隆会直接产生关联）', () => {
    expect(SESSION_EXPORTER).toContain('payload.srcStoreId !== storeId')
    expect(SESSION_EXPORTER).toContain('严格隔离：该会话包来自另一家店铺')
    // 同店备份还原仍允许
    expect(SESSION_EXPORTER).not.toContain('srcStoreId !== storeId && false')
  })

  it('店铺页面只能挂自己的 persist:store_<id> 分区，主进程复核', () => {
    expect(SURFACE).toContain(':partition="`persist:store_${item.storeId}`"')
    expect(MAIN).toContain('STORE_PARTITION_PREFIX')
    expect(MAIN).toContain('params.partition === `${STORE_PARTITION_PREFIX}${storeId}`')
    expect(MAIN).toContain('event.preventDefault()')
  })

  it('建店与编辑都拒绝与另一家店完全相同的指纹组合', () => {
    expect(PROFILE_MANAGER).toContain('seedUniqueProfileValues(storeId')
    expect(PROFILE_MANAGER).toContain('usedDigests')
    expect(PROFILE_MANAGER).toContain('PROFILE_DUPLICATE')
    expect(PROFILE_MANAGER).toContain('严格隔离要求每家店铺使用不同指纹')
    // 不能只比库里的 config_digest：旧版本摘要结构不同，必须比真实 9 列
    expect(PROFILE_MANAGER).toContain('p.user_agent IS ?')
    expect(PROFILE_MANAGER).toContain('p.webgl_renderer IS ?')
    const update = PROFILE_MANAGER.match(/export function updateProfile[\s\S]*?\n\}/)
    expect(update).toBeTruthy()
    expect(update![0].indexOf('PROFILE_DUPLICATE')).toBeLessThan(update![0].indexOf('UPDATE browser_profiles'))
    // 无改动保存不能被历史重复数据挡住
    expect(update![0]).toContain('if (!changed) return current')
  })

  it('跨店铺复制环境配置被整体拒绝（不能主动克隆指纹）', () => {
    expect(PROFILE_MANAGER).toContain('ISOLATION_BLOCKED')
    expect(PROFILE_MANAGER).toContain('严格隔离禁止跨店铺复制指纹配置')
    const copy = PROFILE_MANAGER.match(/export function copyProfileConfig[\s\S]*?\n\}/)
    expect(copy).toBeTruthy()
    expect(copy![0].indexOf('ISOLATION_BLOCKED')).toBeLessThan(copy![0].indexOf('UPDATE browser_profiles'))
  })

  it('所有店铺页面（工作台/客服/独立窗/后台页）都禁止非代理 UDP', () => {
    expect(ISOLATION).toContain("setWebRTCIPHandlingPolicy('disable_non_proxied_udp')")
    expect(CORE).toContain('applyStoreIsolationPolicies(wc)')
    expect(CORE).toContain('applyStoreIsolationPolicies(win.webContents)')
    expect(MAIN).toContain('applyStoreIsolationPolicies(guestWebContents)')
    expect(BACKGROUND).toContain('applyStoreIsolationPolicies(win.webContents)')
    expect(MONITOR).toContain('applyStoreIsolationPolicies(monitorWindow.webContents)')
  })

  it('环境表单提示直连共用公网出口，建议每店独立代理', () => {
    expect(ENV_FIELDS).toContain('所有店铺共用本机公网出口')
    expect(ENV_FIELDS).toContain('严格隔离建议每家店绑定独立代理')
  })
})

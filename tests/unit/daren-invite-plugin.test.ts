/**
 * 内置插件：达人邀约助手（daren-invite）上架边界。
 *
 * 来源是用户提供的第三方源码 v1.7.2；商品化前必须固定住两条兼容改造：
 *   · 不申请 debugger（ShopPilot 硬阻断）；
 *   · 不使用 world:"MAIN" 内容脚本（会与指纹注入冲突）。
 * 以及主世界 bridge 的 CSP 兜底和可信输入的 DOM 兜底。
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'
import { parseCatalogIndex } from '../../packages/shared/src/extension-catalog'
import { validateExtensionManifest } from '../../apps/desktop/src/main/services/extension-manifest'

const ROOT = join(process.cwd(), 'assets', 'browser-extensions')
const DIR = join(ROOT, 'daren-invite')
const read = (name: string) => readFileSync(join(DIR, name), 'utf8')
const MANIFEST = JSON.parse(read('manifest.json'))

describe('内置插件：达人邀约助手（daren-invite）', () => {
  it('catalog.json 已登记，且 manifest 能通过 ShopPilot 校验', () => {
    const parsed = parseCatalogIndex(JSON.parse(readFileSync(join(ROOT, 'catalog.json'), 'utf8')))
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    const entry = parsed.index.entries.find(item => item.key === 'daren-invite')
    expect(entry).toBeTruthy()
    expect(entry?.dir).toBe('daren-invite')

    const validated = validateExtensionManifest(MANIFEST)
    expect(validated.ok).toBe(true)
    if (!validated.ok) return
    expect(validated.manifest.version).toBe('1.7.2.6')
    expect(validated.manifest.permissions).not.toContain('debugger')
    expect(validated.manifest.permissions).toContain('scripting')
    expect(validated.manifest.hostPermissions).toEqual(expect.arrayContaining([
      'https://buyin.jinritemai.com/*',
      'https://*.kwaixiaodian.com/*'
    ]))
  })

  it('所有 content script 都是隔离世界，且 bridge 只暴露给平台域名', () => {
    expect(Array.isArray(MANIFEST.content_scripts)).toBe(true)
    for (const entry of MANIFEST.content_scripts) {
      expect(entry.world === undefined || entry.world === 'ISOLATED').toBe(true)
    }
    expect(MANIFEST.web_accessible_resources).toEqual([
      {
        resources: ['content/bridge.js'],
        matches: ['https://buyin.jinritemai.com/*', 'https://*.kwaixiaodian.com/*']
      }
    ])
  })

  it('没有残留 chrome.debugger 调用；主世界 bridge 有 CSP 兜底', () => {
    for (const file of ['background.js', 'content/bridge-loader.js', 'content/invite.js', 'content/bridge.js']) {
      const source = read(file)
      expect(source).not.toMatch(/chrome\.debugger\.(attach|sendCommand|detach)/)
    }
    const loader = read('content/bridge-loader.js')
    expect(loader).toContain('DY_BRIDGE_FALLBACK')
    expect(loader).toContain("chrome.runtime.getURL('content/bridge.js')")
    const background = read('background.js')
    expect(background).toContain('chrome.scripting.executeScript')
    expect(background).toContain("world: 'MAIN'")
  })

  it('可信点击/输入/滚动都有 DOM 兜底', () => {
    const invite = read('content/invite.js')
    expect(invite).toContain('function elementAtPoint')
    expect(invite).toContain('function domClickAt')
    expect(invite).toContain('function domTypeAt')
    expect(invite).toContain("new InputEvent('beforeinput'")
    expect(invite).toContain("new WheelEvent('wheel'")
    expect(invite).toContain('setInterval(() =>')
  })

  it('面板与工具栏弹窗明确提示兼容模式限制', () => {
    expect(read('content/panel.js')).toContain('ShopPilot 兼容模式')
    expect(read('content/panel.js')).toContain('请手动确认一次')
    expect(read('popup.html')).toContain('ShopPilot 兼容版')
    expect(read('popup.html')).toContain('不使用 debugger')
  })

  it('面板删除重复状态行，原生筛选/记录/调试收进折叠区', () => {
    const panel = read('content/panel.js')
    expect(panel).not.toContain('id="dyPeerPool"')
    expect(panel).not.toContain('id="dyToday"')
    expect(panel).not.toContain('dy-compat')
    expect(panel).toContain('id="dyRecordCount"')
    expect(panel).toContain('页面原生筛选（高级）')
    expect(panel).toContain('拟人节奏参数（高级）')
    expect(panel).toContain('调试信息')
    expect(panel).toContain('id="dyRecordsSection"')
  })

  it('筛选落库后刷新候选数；原生类目走 quick-filter 且能清空/恢复', () => {
    const panel = read('content/panel.js')
    expect(panel).toContain('pendingSels.has(sel)')
    expect(panel).toContain("DY.events.emit('data', { count: DY.data.count() })")
    const invite = read('content/invite.js')
    expect(invite).toContain('async clickNativeCate')
    expect(invite).toContain('.square-filter-item, .aurora-form-item')
    expect(invite).toContain("replace(/\\s/g, '') === '\\u641c\\u7d22'")
    expect(invite).toContain('filterBackup')
    expect(invite).toContain('aurora-select-item-option')
  })

  it('页面加载绝不自动续跑，每日额度按剩余量截断', () => {
    const invite = read('content/invite.js')
    expect(invite).toContain('ShopPilot 版绝不自动续跑')
    const start = invite.indexOf('ShopPilot 版绝不自动续跑')
    const end = invite.indexOf('// ============ IM', start)
    const autoBlock = invite.slice(start, end)
    expect(autoBlock).toContain("engine.state = 'paused'")
    expect(autoBlock).toContain('未自动恢复')
    expect(autoBlock).not.toContain('engine.start')
    expect(autoBlock).not.toContain('setTimeout')
    expect(invite).toContain('Math.max(1, Math.min(s.rowsPerBatch, remainingToday))')
    // 引擎里仅剩面板按钮这一处显式启动入口
    expect(invite.match(/engine\.start\(/g) || []).toHaveLength(0)
    expect(read('content/panel.js')).toContain('DY.engine.start()')
  })

  it('识别平台额度提示弹窗，并给单批勾选加硬超时', () => {
    const invite = read('content/invite.js')
    expect(invite).toContain('function dismissBlockingNotice')
    expect(invite).toContain('已关闭平台额度提示弹窗')
    expect(invite).toContain('平台提示已达上限')
    expect(invite).toContain('达到上限|上限为')
    expect(invite).toContain('const deadline = Date.now() + 120000')
    expect(invite).toContain('单批勾选超时')
    expect(invite).toContain('页面出现平台额度提示')
    expect(invite).toContain('visibleBox(b, 10, 10)')
  })
})

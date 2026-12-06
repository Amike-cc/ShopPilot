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
    expect(validated.manifest.version).toBe('1.7.2.8')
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

  it('扩展版本号与适配说明一致（1.7.2.8：控制与安全补齐）', () => {
    expect(MANIFEST.version).toBe('1.7.2.8')
    expect(read('content/panel.js')).toContain('兼容模式 v1.7.2.8')
    expect(readFileSync(join(ROOT, 'daren-invite.PATCH.md'), 'utf8')).toContain('控制与安全补齐（1.7.2.8')
  })
})

/**
 * 2026-12-05 审查：这个扩展会发出真实邀约，"点了停止还继续发""暂停后点继续没反应"
 * 这类控制失灵比功能缺陷严重得多。这里把每一条修复钉在源码上（扩展是单个依赖 DOM/chrome 的
 * IIFE，行为只能真机验证；真机验证不允许触发真实发送，所以用结构断言守住关键位置）。
 */
describe('控制与安全补齐（1.7.2.8，2026-12-05/06 审查）', () => {
  const invite = read('content/invite.js')
  const panel = read('content/panel.js')
  const block = (pattern: RegExp): string => {
    const match = invite.match(pattern)
    expect(match, String(pattern)).toBeTruthy()
    return match ? match[0] : ''
  }
  const doSend = (): string => block(/ {4}async doSend\(ta\) \{[\s\S]*?\n {4}\},\n\n {4}async recordSuccess/)
  const startFn = (): string => block(/ {4}async start\(\) \{[\s\S]*?\n {4}\},\n {4}pause\(/)

  it('点「停止」后不再发出：每一次「点发送」之前都重新确认运行态', () => {
    const send = doSend()
    const clicks = [...send.matchAll(/sendBtn\.click\(\)/g)].map(match => match.index as number)
    expect(clicks).toHaveLength(2) // 快手、抖音各一次合成点击
    for (const at of clicks) {
      // 紧挨着点击之前必须有停止检查（拟人停顿期间用户可能点了停止）
      expect(send.slice(Math.max(0, at - 200), at)).toContain('if (engineStopped()) return SEND_ABORTED;')
    }
    // 可信点击兜底（合成点击没反应时的第二次点击）同样先看状态
    expect(send).toContain('if (engineStopped()) return SEND_ABORTED; // 已经点了停止,不再补第二次(可信)点击')
    expect(send).toContain("if (engineStopped()) return { ok: false, err: 'stopped' }")
    expect(send).toContain('if (!upgraded && !engineStopped() && Date.now() - t0 > 3500) {')
  })

  it('停止之后等待类调用不再空转（等按钮/等联系方式的轮询带停止条件，pSleep 真等一小会儿）', () => {
    expect(doSend()).toContain('while (Date.now() < cDeadline && !engineStopped())')
    expect(doSend()).toContain('while (Date.now() < btnDeadline && !engineStopped())')
    expect(block(/ {4}async pSleep\(ms\) \{[\s\S]*?\n {4}\},/)).toContain("if (engine.state === 'stopping') { await sleepRaw(60); return false; }")
  })

  it('「stopped」不算错误：批量循环退出；单发在 running 守卫前就处理结果', () => {
    const exits = invite.match(/res\.reason === 'stopped'\) \{\n {14}\/\/ [^\n]*\n {14}break;/g) || []
    expect(exits).toHaveLength(1)
    // 单发模式：ksSingleSend 返回 stopped/unknown 后，running 守卫会先 break，
    // 所以必须在守卫之前识别并处理（此前那段是死代码，单测按字符串计数属假阳性）
    expect(invite).toContain("if (r && r.res && (r.res.reason === 'unknown' || r.res.reason === 'stopped')) {")
    expect(invite).toContain("} else if (res.reason === 'stopped') {\n      // 用户点了「停止流程」")
  })

  it('快手取消勾选不再连插件自己的开关一起点掉（拟人节奏/仅邀有联系方式/IM 演练）', () => {
    const uncheck = block(/ {2}async function uncheckAllRows\(\) \{[\s\S]*?\n {2}\}/)
    expect(uncheck).toContain(`const OWN_UI = '#dy-invite-panel, [id^="dy-peer"], [id^="dy-im"], [id^="dy-badge"]'`)
    expect(uncheck.indexOf('if (cbox.closest(OWN_UI)) continue;')).toBeLessThan(uncheck.indexOf('cbox.click(); n++'))
    // 面板自己的勾选框确实都在这两个容器里
    expect(panel).toContain("root.id = 'dy-invite-panel'")
    expect(panel).toContain('<input type="checkbox" id="dyOnlyContact">')
    expect(panel).toContain('<input type="checkbox" id="dyHumanize">')
    expect(invite).toContain("w.id = 'dy-im-widget'")
    expect(invite).toContain('<input type="checkbox" id="dyImDry">')
  })

  it('「继续」可用：人工暂停时主循环还活着，直接恢复原循环（而不是被「正在退出」挡回去）', () => {
    const start = startFn()
    const resume = "if (engine.state === 'paused' && engine.loopAlive) { engine.resume(); return; }"
    expect(start).toContain(resume)
    expect(start.indexOf(resume)).toBeLessThan(start.indexOf("if (engine.loopAlive) { log('上一次任务正在退出,请稍候再开始', 'warn'); return; }"))
  })

  it('连点/并发启动拉不起两条主循环；从暂停继续时统计不归零；init 期间停止不会被覆盖', () => {
    const start = startFn()
    expect(start.indexOf('if (engine.starting) return;')).toBeLessThan(start.indexOf('await engine.init();'))
    expect(start).toContain('engine.starting = true;')
    expect(start).toContain('} finally { engine.starting = false; }')
    expect(block(/ {4}async loop\(\) \{[\s\S]*?\n {4}\},/)).toContain("if (engine.loopAlive) { log('主循环已在运行,忽略重复启动', 'warn'); return; }")
    expect(start).toContain("const resumed = engine.state === 'paused';")
    expect(start).toContain("log(resumed ? '继续执行' : '开始自动邀约');")
    // start 的 init 期间点停止（stop 的 300ms 复位可能把 state 改回 idle）必须靠代次拦住
    expect(start).toContain('const stopEpoch = engine.stopEpoch || 0;')
    expect(start).toContain('if ((engine.stopEpoch || 0) !== stopEpoch || engineStopped()) {')
    expect(invite).toContain('engine.stopEpoch = (engine.stopEpoch || 0) + 1;')
  })

  it('运行中改设置立即生效：主循环每一轮都读最新设置（调低每日上限不能再被开跑时的快照挡住）', () => {
    const body = block(/ {4}async loopBody\(\) \{[\s\S]*?\n {6}while \(engine\.state === 'running'\) \{[\s\S]*?\n {8}s = engine\.settings \|\| s;/)
    expect(body).toContain('let s = engine.settings;')
    expect(body).toContain('s = engine.settings || s;')
  })

  it('快手「部分邀约发送失败」：确认后才记入，未确认则本会话跳过（不再按抽屉关闭自动记账）', () => {
    expect(invite).toContain('const drawerOpen = !!findInviteTextarea();')
    expect(invite).toContain("return { outcome: 'partial-failed', failedIds, sentRest: !drawerOpen,")
    expect(invite).toContain('sentRest: post.sentRest === true,')
    expect(invite).toContain('if (res.sentRest === true && Array.isArray(res.failedIds) && res.failedIds.length) {')
    // 未点名达人是否已发送必须由用户确认；未确认不记今日、本会话跳过，避免误记/重复邀约
    expect(invite).toContain('const confirmed = await askPartialSentConfirmation(sentRows.length, res.failedIds.length);')
    expect(invite).toContain('if (confirmed === true) {')
    expect(invite).toContain('for (const it of sentRows) engine.uncertainSet.add(it.uid);')
    expect(invite).toContain('if (engine.uncertainSet.has(it.uid)) continue;')
    const confirmedAt = invite.indexOf('if (confirmed === true) {')
    expect(confirmedAt).toBeGreaterThan(-1)
    expect(invite.indexOf("await engine.recordSuccess(sentRows, res.msg || '');")).toBeGreaterThan(confirmedAt)
    // 这一批结算后清掉待发送快照，避免「补全后继续发送」把已发的人再记一次
    expect(invite).toMatch(/await engine\.recordSuccess\(sentRows, res\.msg \|\| ''\)[\s\S]{0,2000}engine\.pendingSelected = \[\];/)
    // 抽屉被取消的 partial-failed 路径也必须清快照（不只在 sentRest=true 分支里清）
    expect(invite).toContain('抽屉被取消的 partial-failed 也走这里')
    // 单发模式：抽屉里只有这一位，弹窗点名的 ID 与本行一起拉黑
    expect(invite).toContain('const ids = [...new Set([...(Array.isArray(res.failedIds) ? res.failedIds : []), r.hit.uid])];')
  })

  it('部分失败确认条有两个明确选项，页面卸载时返回 null 不记账', () => {
    expect(invite).toContain('function askPartialSentConfirmation(')
    expect(invite).toContain("no.textContent = '未确认，暂不记入'")
    expect(invite).toContain("yes.textContent = '已发送，记入今日'")
    expect(invite).toContain("window.addEventListener('pagehide', () => done(null), { once: true })")
  })

  it('快手单发翻页到顶仍找不到可发行时不再无限空转（连续 3 轮无进展即暂停）', () => {
    expect(invite).toContain("if (!engine.candidates().length || engine._ksStalledRounds >= 3) {")
    expect(invite).toContain('if (advanced || advanced2) engine._ksStalledRounds = 0;')
  })

  it('每日上限统一口径：0/空/非法一律视为已达上限，主循环与同行流程共用', () => {
    expect(invite).toContain('function parseDailyLimit(value)')
    expect(invite).toContain('const dailyLimit = parseDailyLimit(s.dailyLimit)')
    expect(invite).toContain('const limit = parseDailyLimit(engine.settings && engine.settings.dailyLimit)')
    expect(invite).not.toContain('s.dailyLimit - today')
    expect(invite).not.toContain('parseInt((engine.settings && engine.settings.dailyLimit)')
    // 面板徽标也要显示 0，而不是用 || 回落成默认 300
    expect(panel).toContain('const rawLimit = DY.engine.settings && DY.engine.settings.dailyLimit;')
    expect(panel).not.toContain('const limit = (DY.engine.settings && DY.engine.settings.dailyLimit) || CFG.defaults.dailyLimit;')
  })

  it('人工补全发送和快手「继续发送邀约」都受停止约束，发送点击后停止按结果未知处理', () => {
    const manual = block(/ {4}async completeManualSend\(\) \{[\s\S]*?\n {4}\},/)
    expect(manual.indexOf('if (engineStopped())')).toBeGreaterThan(-1)
    expect(manual.indexOf('if (engineStopped())')).toBeLessThan(manual.indexOf('sendBtn.click()'))
    // 点击后即使停止也只记账、不把停止态覆盖成 running、不重启主循环
    expect(manual).toContain("if (engine.state !== 'stopping') {")
    const post = block(/ {4}async handleKsPostSend\(\) \{[\s\S]*?\n {4}\},/)
    const resumeCheck = post.indexOf("if (engine.state === 'stopping') return { outcome: 'unknown'")
    expect(resumeCheck).toBeGreaterThan(post.indexOf('await human.think(300, 900)'))
    expect(resumeCheck).toBeLessThan(post.indexOf('contBtn.click()'))
    // 发送点击已发生后的停止：doSend 映射为 unknown，两条主循环都不记失败/不重复邀约
    expect(invite).toContain("if (post.outcome === 'unknown') return { ok: false, reason: 'unknown'")
    expect(invite).toContain("if (res.reason === 'unknown') {")
    expect(invite).toContain('engine.uncertainSet.add(r.hit.uid)')
    expect(invite).toContain('for (const it of selected) engine.uncertainSet.add(it.uid)')
  })

  it('同行逐个邀约对齐「绝不自动续跑」：只处理队列正等着的那一位，且必须是 peerHop 的一次性令牌导航', () => {
    expect(invite).toContain('const PEER_HOP_FRESH_MS = 10 * 60 * 1000;')
    expect(invite).toContain("const expected = (flow.queue && flow.queue[flow.index]) || '';")
    // 一次性令牌 + 导航类型：刷新/后退/重启后的页面（令牌已消费或 navType 不是 navigate）不自动发送
    expect(invite).toContain("flow.hopToken = Date.now() + ':' + Math.random().toString(36).slice(2);")
    expect(invite).toContain("const autoAllowed = tokenFresh && navType === 'navigate' && uid === expected;")
    expect(invite).toContain("navType === 'reload' || navType === 'back_forward'")
    expect(invite).toContain('页面刷新/后退后不会自动继续，需人工点「继续」')
    expect(invite).toContain('未自动发送;确认后点继续')
    // 每次跳转都记下目标与时刻：跳到达人主页只允许经由 peerHop
    expect(invite.match(/location\.href = PROFILE_URL\(/g) || []).toHaveLength(1)
    const hop = block(/ {2}async function peerHop\(flow, uid\) \{[\s\S]*?\n {2}\}/)
    expect(hop).toContain('flow.hopAt = Date.now();')
    expect(hop).toContain('location.href = PROFILE_URL(uid);')
    // 跳转前确认流程仍激活且仍是同一次流程：启动后的拟人停顿里点「停止」不能被 peerHop 写回去；
    // 停止后立刻重新开始也不能被旧流程劫持
    expect(hop).toContain('const current = await DY.store.getPeerFlow();')
    expect(hop).toContain('if (!current || !current.active || current.startedAt !== flow.startedAt || engineStopped()) {')
    expect(hop).toContain('window.__dyPeerStepRunning = false;')
    expect(hop.indexOf("if (!current || !current.active || current.startedAt !== flow.startedAt || engineStopped()) {")).toBeLessThan(hop.indexOf('location.href = PROFILE_URL(uid);'))
    // 结果写回/续跳前也要确认还是同一次流程（停止后立刻重启不能被旧步骤覆盖）
    expect(invite).toContain('cur.startedAt !== flow.startedAt')
    expect(invite).toContain('cur2.startedAt !== flow.startedAt')
    // 中断后/落在别的达人页上：人工点的「继续」回到正等着的那一位，而不是给当前这位发
    expect(invite).toContain('if (expected) await peerHop(flow, expected);')
  })

  it('同行流程遵守每日上限，并且有「停止流程」按钮（流程在主页之间自动跳转，用户回不到店铺页的控制条）', () => {
    expect(invite).toContain('if (Math.max(0, limit - todayCount) <= 0) {')
    expect(invite).toContain("await DY.store.addPeerLog({ type: 'info', name: '', note: `已达今日上限 ${todayCount}/${limit},流程已停止` }); } catch (e) { /* ignore */ }")
    expect(invite).toContain("stopBtn.textContent = '⏹ 停止流程';")
    expect(invite).toContain("engine.state = 'stopping'; // 本页正在进行的发送步骤会在下一个「点发送」之前中止")
    expect(invite).toContain("if (engineStopped()) { peerStage('stopped-before-open'); window.__dyPeerStepRunning = false; return; }")
    // 已经邀约过的不再发（页面中途刷新会重跑本步）
    expect(invite).toContain("if (invitedNow['peer:' + uid]) { await peerStepDone(flow, uid, 'skip', '此前已邀约过'); return; }")
  })

  it('bridge 消息只认本窗口来源；接口日志的状态码转义后再渲染', () => {
    expect(invite).toContain("if (e.source !== window || !m || m.source !== 'DY_DAREN_BRIDGE') return;")
    expect(panel).toContain("<b>${esc(a.status || '')}</b>")
  })
})

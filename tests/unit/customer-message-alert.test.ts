import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { EVENT_CHANNELS } from '@shared/contracts/ipc'
import { buildCustomerUnreadWatcherScript } from '../../apps/desktop/src/main/services/customer-message-monitor'
import {
  CUSTOMER_ALERT_THROTTLE_MS,
  CUSTOMER_CHECK_DELAY_BACKGROUND_MS,
  CUSTOMER_CHECK_DELAY_FOCUSED_MS,
  createCustomerAlertState,
  decideCustomerAlert,
  pickCustomerCheckDelayMs,
  shouldShowUnreadBadge,
  sumUnreadCounts
} from '@shared/customer-message-alert'
import {
  __setAudioContextForTest,
  playCustomerMessageBeep,
  setCustomerMessageSoundEnabled
} from '../../apps/desktop/src/renderer/src/features/customer-service/customer-message-sound'

/**
 * 「实时检测店铺消息」提醒判据的回归网（2026-10-16 用户要求）。
 *
 * 最容易出的两种错：
 *   ① 刷屏：未读一直 >0，每轮检查都弹通知/响一声 → 用节流窗口 + "比上次提醒时更多"才升级；
 *   ② 漏报：用户读掉后又来新消息，却被旧状态压着不再提醒 → 未读回落即解禁。
 */

const read = (p: string) => readFileSync(resolve(p), 'utf8')
const MONITOR = read('apps/desktop/src/main/services/customer-message-monitor.ts')
const WORKSPACE = read('apps/desktop/src/renderer/src/stores/workspace.ts')
const SOUND = read('apps/desktop/src/renderer/src/features/customer-service/customer-message-sound.ts')
const DASHBOARD = read('apps/desktop/src/renderer/src/features/workbench/DashboardView.vue')
const SURFACE = read('apps/desktop/src/renderer/src/features/workbench/DashboardBrowserSurface.vue')

describe('decideCustomerAlert：什么时候提醒、提醒几次', () => {
  const now = 1_000_000

  it('首次出现未读 → 提醒一次（声音必定响；窗口在前台时不弹系统通知）', () => {
    const state = createCustomerAlertState()
    const front = decideCustomerAlert({ unread: 3, now, state, windowFocused: true })
    expect(front.reason).toBe('first-increase')
    expect(front.sound).toBe(true)
    expect(front.notify).toBe(false) // 用户就在看着，不打扰
    const back = decideCustomerAlert({ unread: 3, now, state, windowFocused: false })
    expect(back.notify).toBe(true) // 窗口在后台 → 桌面通知
    expect(back.nextState.lastAlertedUnread).toBe(3)
  })

  it('没变化 / 变少 → 不提醒（变少＝用户读掉了，基线跟着降）', () => {
    const state = { lastUnread: 3, lastAlertedAt: now, lastAlertedUnread: 3 }
    expect(decideCustomerAlert({ unread: 3, now: now + 1000, state, windowFocused: false }).reason).toBe('no-increase')
    const read1 = decideCustomerAlert({ unread: 1, now: now + 1000, state, windowFocused: false })
    expect(read1.reason).toBe('read-reset')
    expect(read1.sound).toBe(false)
    expect(read1.nextState.lastUnread).toBe(1)
  })

  it('读掉后再来新消息 → 立刻再提醒（不许被旧状态压住）', () => {
    // 走真实链路：先提醒 → 用户读掉（未读回落）→ 又来新消息
    const first = decideCustomerAlert({ unread: 3, now, state: createCustomerAlertState(), windowFocused: true })
    expect(first.reason).toBe('first-increase')
    const read = decideCustomerAlert({ unread: 0, now: now + 2_000, state: first.nextState, windowFocused: true })
    expect(read.reason).toBe('read-reset')
    // 解禁必须把 lastAlertedAt 一起归零，否则这里会被上一条的 60s 节流压住
    expect(read.nextState.lastAlertedAt).toBe(0)
    const again = decideCustomerAlert({ unread: 2, now: now + 4_000, state: read.nextState, windowFocused: true })
    expect(again.reason).toBe('first-increase')
    expect(again.sound).toBe(true)
  })

  it('节流窗口内继续增长 → 只更新红点，不重复响（防刷屏）', () => {
    const state = { lastUnread: 3, lastAlertedAt: now, lastAlertedUnread: 3 }
    const bumped = decideCustomerAlert({ unread: 5, now: now + 10_000, state, windowFocused: false })
    expect(bumped.reason).toBe('throttled')
    expect(bumped.sound).toBe(false)
    expect(bumped.notify).toBe(false)
    expect(bumped.unread).toBe(5) // 红点照样更新
    expect(bumped.nextState.lastUnread).toBe(5)
  })

  it('过了节流窗口又多了 → 升级提醒一次', () => {
    const state = { lastUnread: 3, lastAlertedAt: now, lastAlertedUnread: 3 }
    const later = decideCustomerAlert({ unread: 6, now: now + CUSTOMER_ALERT_THROTTLE_MS + 1, state, windowFocused: false })
    expect(later.reason).toBe('escalated')
    expect(later.sound).toBe(true)
    expect(later.notify).toBe(true)
    expect(later.nextState.lastAlertedUnread).toBe(6)
  })

  it('读不到未读（页面未就绪）→ 不提醒也不解禁，保留旧状态', () => {
    const state = { lastUnread: 4, lastAlertedAt: now, lastAlertedUnread: 4 }
    const none = decideCustomerAlert({ unread: null, now: now + 999_999, state, windowFocused: false })
    expect(none.reason).toBe('no-data')
    expect(none.notify).toBe(false)
    expect(none.sound).toBe(false)
    expect(none.nextState).toEqual(state)
  })
})

describe('检测节奏与红点口径', () => {
  it('窗口前台快、后台慢，但都继续（用户要求常驻含后台）', () => {
    expect(pickCustomerCheckDelayMs(true)).toBe(CUSTOMER_CHECK_DELAY_FOCUSED_MS)
    expect(pickCustomerCheckDelayMs(false)).toBe(CUSTOMER_CHECK_DELAY_BACKGROUND_MS)
    expect(CUSTOMER_CHECK_DELAY_FOCUSED_MS).toBeLessThan(CUSTOMER_CHECK_DELAY_BACKGROUND_MS)
    // 后台也不能停：有一档确定的节奏（不是 0/无限）
    expect(CUSTOMER_CHECK_DELAY_BACKGROUND_MS).toBeGreaterThan(0)
    expect(CUSTOMER_CHECK_DELAY_BACKGROUND_MS).toBeLessThanOrEqual(120_000)
  })

  it('总未读只累加真的读到的正数（读不到不虚报）', () => {
    expect(sumUnreadCounts([{ unreadCount: 2 }, { unreadCount: null }, { unreadCount: 0 }, { unreadCount: 3 }])).toBe(5)
    expect(sumUnreadCounts([])).toBe(0)
    expect(sumUnreadCounts([{ unreadCount: Number.NaN }, { unreadCount: -5 }])).toBe(0)
  })

  it('红点只在读到了未读且 >0 时出现（读不到不挂假红点）', () => {
    expect(shouldShowUnreadBadge(1)).toBe(true)
    expect(shouldShowUnreadBadge(0)).toBe(false)
    expect(shouldShowUnreadBadge(null)).toBe(false)
  })
})

describe('接线：主进程按前台/后台选节奏', () => {
  it('调度延迟来自共享判据（不再写死 45_000）', () => {
    expect(MONITOR).toContain('pickCustomerCheckDelayMs')
    expect(MONITOR).toContain('isWindowFocused')
    expect(MONITOR).not.toContain('scheduleNextCheck(45_000)')
  })

  it('只有真读到未读数才谈提醒（CHECKING/错误不提醒）', () => {
    const fn = MONITOR.match(/private emit\(item: CustomerMessageCheck\)[\s\S]*?\n {2}\}/)
    expect(fn).toBeTruthy()
    // 读到数字才走提醒判定；读不到的终态只清红点（见下方 2026-12-05 一组），CHECKING 什么都不做
    expect(fn![0]).toContain("if (typeof item.unreadCount === 'number') { this.applyUnreadAlert(item); return }")
    expect(fn![0]).not.toMatch(/CHECKING'?\)?\s*\)?\s*this\.applyUnreadAlert/)
  })

  it('提醒走共享判据；桌面通知只在窗口不在前台时弹，点击才切店', () => {
    const fn = MONITOR.match(/private applyUnreadAlert[\s\S]*?\n {2}\}/)
    expect(fn).toBeTruthy()
    expect(fn![0]).toContain('decideCustomerAlert({')
    expect(fn![0]).toContain('windowFocused: this.runtime.isWindowFocused?.() === true')
    expect(fn![0]).toContain('if (decision.notify)')
    expect(fn![0]).toContain('new Notification({')
    expect(fn![0]).toContain("notification.on('click'")
    expect(fn![0]).toContain('this.runtime.displayStore?.(item.storeId)')
    // 未读状态按店铺各存一份
    expect(MONITOR).toContain('private readonly alertStates = new Map<string, CustomerAlertState>()')
  })

  it('提醒事件走新通道，且带上"是否已弹桌面通知"供界面决定声音', () => {
    expect(EVENT_CHANNELS.CUSTOMER_SERVICE_NEW_MESSAGE).toBe('customerService:newMessage')
    expect(MONITOR).toContain('EVENT_CHANNELS.CUSTOMER_SERVICE_NEW_MESSAGE')
    expect(MONITOR).toMatch(/desktopNotified: decision\?\.notify \?\? false/)
    expect(MONITOR).toMatch(/sound: decision\?\.sound \?\? false/)
  })
})

describe('2026-12-05 审查：红点数据每次读数都同步，监控停了就清零', () => {
  const fnOf = (source: string, pattern: RegExp): string => {
    const match = source.match(pattern)
    expect(match, String(pattern)).toBeTruthy()
    return match ? match[0] : ''
  }

  it('主进程：提醒与否不影响红点同步（同步发生在"要不要提醒"的判断之前）', () => {
    const apply = fnOf(MONITOR, /private applyUnreadAlert[\s\S]*?\n {2}\}/)
    const syncAt = apply.indexOf('this.syncUnreadBadge(item.storeId, item.platform, item.unreadCount, decision)')
    expect(syncAt).toBeGreaterThan(-1)
    expect(syncAt).toBeLessThan(apply.indexOf('if (!decision.notify && !decision.sound) return'))
    // 同步事件永远不带声音/桌面通知：响铃只由提醒路径决定
    const sync = fnOf(MONITOR, /private syncUnreadBadge[\s\S]*?\n {2}\}/)
    expect(sync).toContain('sound: decision?.sound ?? false')
    expect(sync).toContain('desktopNotified: decision?.notify ?? false')
  })

  it('主进程：读不到有效结果清红点；停止监控保留最后读数并广播暂停状态', () => {
    const emitFn = fnOf(MONITOR, / {2}private emit\(item: CustomerMessageCheck\): void \{[\s\S]*?\n {2}\}/)
    expect(emitFn).toContain("if (item.status !== 'CHECKING') this.syncUnreadBadge(item.storeId, item.platform, null)")
    const stop = fnOf(MONITOR, / {2}stop\(\): void \{[\s\S]*?\n {2}\}/)
    expect(stop).toContain('this.emitMonitorState(false)')
    expect(stop).not.toContain('clearUnreadBadges')
    const lock = fnOf(MONITOR, / {2}pauseForAppLock\(\): void \{[\s\S]*?\n {2}\}/)
    expect(lock).toContain('this.emitMonitorState(false)')
    expect(fnOf(MONITOR, / {2}start\(\): void \{[\s\S]*?\n {2}\}/)).toContain('this.emitMonitorState(true)')
    expect(MONITOR).toContain('CUSTOMER_SERVICE_MONITOR_STATE_CHANGED')
    expect(MONITOR).toContain('customerMessageMonitor.forgetStore(storeId)')
  })

  it('界面：null 读数清零、监控停止保留最后读数并标注已暂停', () => {
    const handler = fnOf(WORKSPACE, /on\(EVENT_CHANNELS\.CUSTOMER_SERVICE_NEW_MESSAGE[\s\S]*?\n {6}\}\)/)
    expect(handler).toContain('const unread = raw === null ? 0 : Number(raw)')
    // 监控启停是独立事件：false 只改"是否实时"标记，不把已有读数清掉
    expect(WORKSPACE).toContain('CUSTOMER_SERVICE_MONITOR_STATE_CHANGED')
    expect(WORKSPACE).toContain('customerMonitorActive = payload?.active === true')
    expect(DASHBOARD).toContain('ws.customerMonitorActive')
    expect(DASHBOARD).toContain('客服监控已暂停，显示最后一次读数')
    expect(SURFACE).toContain('监控已暂停，显示最后读数')
    const total = fnOf(DASHBOARD, /const customerUnreadTotal = computed\([\s\S]*?\n\)/)
    expect(total).toContain('ws.stores.reduce((sum, store) => {')
    expect(total).not.toContain('Object.values(ws.customerUnread')
  })

  it('店铺菜单红点只在未读 >0 时出现（清零后自然消失）', () => {
    expect(SURFACE).toMatch(/v-if="\(ws\.customerUnread\[row\.id\] \|\| 0\) > 0"/)
  })
})

describe('界面侧：红点数据 + 提示音', () => {
  it('订阅新消息事件 → 更新未读红点，且只在 sound=true 时响', () => {
    const fn = WORKSPACE.match(/on\(EVENT_CHANNELS\.CUSTOMER_SERVICE_NEW_MESSAGE[\s\S]*?\n {6}\}\)/)
    expect(fn).toBeTruthy()
    expect(fn![0]).toContain("if (payload.sound === true) playCustomerMessageBeep()")
    expect(WORKSPACE).toContain('customerUnread: {} as Record<string, number>')
    expect(WORKSPACE).toMatch(/this\.customerUnread = \{ \.\.\.this\.customerUnread, \[payload\.storeId\]: unread \}/)
  })

  it('提示音可关：关掉后一次都不发声', () => {
    const started: number[] = []
    const fakeAudioContext = function (this: unknown) {
      return {
        currentTime: 0,
        destination: {},
        createOscillator: () => ({ type: '', frequency: { value: 0 }, connect() {}, start(at: number) { started.push(at) }, stop() {} }),
        createGain: () => ({ gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect() {} })
      }
    }
    __setAudioContextForTest(fakeAudioContext)
    setCustomerMessageSoundEnabled(false)
    playCustomerMessageBeep()
    expect(started).toHaveLength(0)
    setCustomerMessageSoundEnabled(true)
    playCustomerMessageBeep()
    expect(started).toHaveLength(2) // 两声短提示
    __setAudioContextForTest(undefined)
    setCustomerMessageSoundEnabled(true)
  })

  it('没有音频能力时静默不抛（提醒主体是红点与通知）', () => {
    __setAudioContextForTest(undefined)
    expect(() => playCustomerMessageBeep()).not.toThrow()
    // 声音模块自身也要可关 + 失败静默（源码级：默认开、开关函数、catch 兜底）
    expect(SOUND).toContain('let soundEnabled = true')
    expect(SOUND).toContain('export function setCustomerMessageSoundEnabled')
    expect(SOUND).toContain('} catch {')
  })
})

describe('店铺菜单红点：客服入口 + 对应店铺行', () => {
  it('店铺行显示该店未读数，客服入口显示总数（都只在 >0 时出现）', () => {
    expect(SURFACE).toContain('data-test="store-unread"')
    // 店铺 chip 菜单里按店铺显示未读；没有打开中状态的占位，未读 >0 才渲染
    expect(SURFACE).toMatch(/v-if="\(ws\.customerUnread\[row\.id\] \|\| 0\) > 0"/)
    expect(DASHBOARD).toContain('data-test="customer-service-unread"')
    expect(DASHBOARD).toMatch(/v-if="customerUnreadTotal > 0"/)
    // 超过 99 折叠显示，别把行撑坏
    expect(DASHBOARD).toContain("> 99 ? '99+' :")
  })

  it('总数只累加真读到的正数（读不到的店按 0，不虚报）', () => {
    const fn = DASHBOARD.match(/const customerUnreadTotal = computed\([\s\S]*?\n\)/)
    expect(fn).toBeTruthy()
    expect(fn![0]).toContain('Number.isFinite(value) && value > 0')
    expect(fn![0]).toContain('ws.customerUnread')
  })

  it('红点样式存在且不改变行高（菜单行不会被撑开）', () => {
    expect(DASHBOARD).toMatch(/\.unread-badge \{[^}]*height: 16px/)
    expect(SURFACE).toContain('.store-unread-badge')
  })
})

describe('提示音开关：可关、可持久、重启仍生效', () => {
  const WORKSPACE_CS = read('apps/desktop/src/renderer/src/features/customer-service/CustomerServiceWorkspace.vue')
  const SETTINGS_HANDLER = read('apps/desktop/src/main/ipc/profile-misc-handlers.ts')

  it('主进程设置白名单允许 notify.customerSound（否则开关只改内存，重启又响）', () => {
    expect(SETTINGS_HANDLER).toContain("'notify.customerSound'")
  })

  it('客服工作区里有开关，切换即持久到 notify.customerSound', () => {
    expect(WORKSPACE_CS).toContain('data-test="customer-sound-toggle"')
    expect(WORKSPACE_CS).toContain('data-test="customer-sound-checkbox"')
    const fn = WORKSPACE_CS.match(/async function onToggleSound[\s\S]*?\n\}/)
    expect(fn).toBeTruthy()
    expect(fn![0]).toContain('setCustomerMessageSoundEnabled(next)')
    expect(fn![0]).toContain("window.shopilot.settings.set('notify.customerSound', next)")
  })

  it('启动时按设置应用一次（关掉后重启不能又响）', () => {
    expect(SOUND).toContain('export async function initCustomerMessageSound')
    expect(SOUND).toContain("window.shopilot.settings.get('notify.customerSound')")
    expect(WORKSPACE).toContain('void initCustomerMessageSound()')
  })

  it('读设置失败保持默认开（提示音不是关键路径）', () => {
    const fn = SOUND.match(/export async function initCustomerMessageSound[\s\S]*?\n\}/)
    expect(fn).toBeTruthy()
    expect(fn![0]).toContain('} catch {')
  })
})

describe('实时化：页面变化即推送（MutationObserver + console 通道）', () => {
  it('观察器脚本只看真变化、取不到就不上报', () => {
    const script = buildCustomerUnreadWatcherScript()
    // 标题与徽标两条取数口径都在
    expect(script).toContain('条?未读')
    expect(script).toContain("[class*=unread i]")
    expect(script).toContain('MutationObserver')
    // 数字没变不上报（否则平台页面重绘就刷爆通道）
    expect(script).toContain('if (value === window.__shopilotLastUnread) return')
    // 取不到就不上报，交给轮询兜底
    expect(script).toContain('if (value === null || !isFinite(value) || value < 0) return')
    // 幂等：页面里只装一次
    expect(script).toContain('if (window.__shopilotUnreadWatcher) return')
  })

  it('主进程：每个 guest 只挂一次，收到上报即走同一条提醒管线', () => {
    const fn = MONITOR.match(/private attachUnreadWatcher[\s\S]*?\n {2}\}/)
    expect(fn).toBeTruthy()
    expect(fn![0]).toContain('if (this.watchedWebContents.has(wc.id)) return')
    expect(fn![0]).toContain("wc.on('console-message'")
    expect(fn![0]).toContain('__CUSTOMER_UNREAD__:(\\d+)')
    expect(fn![0]).toContain('this.applyUnreadAlert({ storeId, platform, unreadCount: unread })')
    expect(fn![0]).toContain('buildCustomerUnreadWatcherScript()')
    // 页面一到手就挂（不是等下一轮）
    expect(MONITOR).toMatch(/currentUrl = wc\.getURL\(\)[\s\S]{0,240}this\.attachUnreadWatcher\(storeId, store\.platform, wc\)/)
  })

  it('轮询仍在（观察器挂了也保留兜底节奏）', () => {
    expect(MONITOR).toContain('pickCustomerCheckDelayMs')
    expect(MONITOR).toContain('checkAll()')
  })
})

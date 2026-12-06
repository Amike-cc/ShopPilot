import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { customerServiceSessionPartition } from '../../packages/shared/src/contracts/customer-service'

const read = (path: string) => readFileSync(resolve(path), 'utf8').replace(/\r\n/g, '\n')
const APP = read('apps/desktop/src/renderer/src/app/App.vue')
const MAIN = read('apps/desktop/src/main/index.ts')
const MONITOR = read('apps/desktop/src/main/services/customer-message-monitor.ts')
const DASHBOARD = read('apps/desktop/src/renderer/src/features/workbench/DashboardView.vue')
const SERVICE = read('apps/desktop/src/renderer/src/features/customer-service/CustomerServiceWorkspace.vue')
const SURFACE = read('apps/desktop/src/renderer/src/features/workbench/DashboardBrowserSurface.vue')
const SESSION_MANAGER = read('apps/desktop/src/main/browser/session-manager.ts')
const SHOP_SESSION_MANAGER = read('apps/desktop/src/main/browser/shop-session-manager.ts')
const PRELOAD = read('apps/desktop/src/preload/index.ts')

describe('2026-12-05 审查：通知直达、快捷键不穿透、提示可见、状态如实', () => {
  const block = (source: string, pattern: RegExp): string => {
    const match = source.match(pattern)
    expect(match, String(pattern)).toBeTruthy()
    return match ? match[0] : ''
  }

  it('通知中心点选的店铺在工作区未激活时先记下，激活后优先切过去（此前打开的还是上一次的店）', () => {
    const focus = block(SERVICE, /function onCustomerServiceFocus\(event: Event\): void \{[\s\S]*?\n\}/)
    expect(focus).toContain('if (props.active) selectStore(storeId)')
    expect(focus).toContain('else pendingFocusStoreId = storeId')
    const sync = block(SERVICE, /function syncSelectedStore\(\): void \{[\s\S]*?\n\}/)
    expect(sync).toContain('selectStore(consumePendingFocusStoreId(ids) || selectedStoreId.value)')
    expect(sync).toContain('selectStore(consumePendingFocusStoreId(ids) || (ids.includes(remembered) ? remembered : ids[0]))')
    // 工作区没激活时不消费待办：留给激活后的那一次同步
    expect(sync).toMatch(/if \(!props\.active\) \{\n {4}selectedStoreId\.value = ''\n {4}return\n {2}\}\n {2}const remembered/)
  })

  it('新结果到达即校准"现在"，不再把刚检查完的结果判成"状态过期"', () => {
    expect(SERVICE).toContain('watch(statuses, next => { freshnessNow.value = freshnessNowAfterStatusChange(next, freshnessNow.value) })')
  })

  it('子框架加载失败（被拦的 iframe、离线资源）不盖住正常的平台页', () => {
    expect(SERVICE).toContain("if (Number(event?.errorCode) === -3 || event?.isMainFrame === false) return")
  })

  it('设置没存上要恢复开关并如实提示（不能让开关看着已保存）', () => {
    expect(SERVICE).toContain('ws.toast(`提示音设置未能保存：')
    expect(SERVICE).toContain('ws.toast(`后台监控设置未能保存：')
    // 两个开关失败时都把 DOM checked 恢复到 previous，再提示（result.ok=false / 抛错各一次）
    expect(SERVICE.match(/if \(input\) input\.checked = previous/g) || []).toHaveLength(4)
    const bg = block(SERVICE, /async function onToggleBackgroundMonitor[\s\S]*?\n\}/)
    expect(bg.indexOf('backgroundMonitorEnabled.value = next')).toBeGreaterThan(bg.indexOf('settings.set'))
  })

  it('锁定时不再发注定被拒的"停止监控"请求（主进程已暂停并释放隐藏页）', () => {
    expect(SERVICE).toContain('ws.stores.length, ws.appLocked] as const')
    const locked = block(SERVICE, /if \(locked\) \{[\s\S]*?\n {2}\}/)
    expect(locked).toContain('stopStatusTimers()')
    expect(locked).not.toContain('applyMonitorActive')
  })

  it('监控启停以 IPC 实际结果同步界面（渲染层重载或“已启动不再广播”时不会误标暂停）', () => {
    expect(SERVICE).toContain('const actual = (result.data as { active?: unknown } | null)?.active')
    expect(SERVICE).toContain("typeof actual === 'boolean' ? actual : active")
  })

  it('客服工作区打开时经营浏览器的键盘快捷键不穿透（Ctrl+W/R/L、Ctrl+1-9、Esc 都会作用到背后的标签）', () => {
    const keydown = block(SURFACE, /function onBrowserKeydown\(event: KeyboardEvent\) \{[\s\S]*?\n\}/)
    const guard = keydown.indexOf('if (!props.active) return')
    expect(guard).toBeGreaterThan(-1)
    expect(guard).toBeLessThan(keydown.indexOf("ws.tabControl('reload')"))
    expect(guard).toBeLessThan(keydown.indexOf('focusAddress()'))
    expect(guard).toBeLessThan(keydown.indexOf('ws.closeTab(ws.activeTab.id)'))
  })

  it('吐司宿主在应用壳：客服工作区打开时提示也能看见（此前整块被经营工作台的 opacity:0 压掉）', () => {
    expect(APP).toContain('class="ui-toast-host"')
    expect(DASHBOARD).not.toContain('class="ui-toast-host"')
    // 宿主排在两个工作区之后、锁定层之前
    expect(APP.indexOf('class="ui-toast-host"')).toBeGreaterThan(APP.indexOf('<CustomerServiceWorkspace'))
    expect(APP.indexOf('class="ui-toast-host"')).toBeLessThan(APP.indexOf('class="lock-overlay"'))
  })
})

describe('经营工作台与电商客服工作区边界', () => {
  it('应用壳只切换可见工作区，两个工作区都保持挂载', () => {
    expect(APP).toContain('<DashboardView :active="!customerServiceOpen"')
    expect(APP).toContain('<CustomerServiceWorkspace')
    expect(APP).toContain(':active="customerServiceOpen"')
    expect(APP).toContain('@back-commerce="customerServiceOpen = false"')
  })

  it('客服工作区不复用经营浏览器组件或经营标签动作', () => {
    expect(SERVICE).not.toContain('DashboardBrowserSurface')
    expect(SERVICE).not.toContain('openCustomerServiceTab')
    expect(SERVICE).not.toContain('browser.display')
    expect(SERVICE).not.toContain('browser.close')
    expect(SERVICE).not.toContain('browser.tab.activate')
    expect(SERVICE).toContain('客服工作区只保存自己的店铺选择')
    expect(SERVICE).toContain('shopilot.customer-service-monitor-store')
  })

  it('经营浏览器只渲染经营标签，不接收客服模式分支', () => {
    expect(SURFACE).not.toContain('customer-service-mode')
    expect(SURFACE).not.toContain('isCustomerServiceTab')
    // 标签循环只吃 ws.displayedTabs（index 用于 browser-tab-{n} 验收锚点）
    expect(SURFACE).toContain('v-for="(tab, tabIndex) in ws.displayedTabs"')
    expect(DASHBOARD).toContain('data-test="chrome-profile-customer-service"')
    expect(DASHBOARD).toContain("emit('open-customer-service')")
  })

  it('客服工作区打开时，经营工作台不响应全局快捷键且不订阅旧 Agent 面板操作事件', () => {
    expect(DASHBOARD).not.toContain('EVENT_CHANNELS.AGENT_PANEL_OPEN')
    expect(DASHBOARD).toContain('if (!props.active) return\n  if (event.key === \'Escape\')')
    expect(DASHBOARD).toContain('if (!props.active) return\n  if (storeId && source === \'main\'')
    expect(SURFACE).toContain('if (!props.active || !payload || payload.storeId !== ws.displayedStoreId) return')
  })

  it('没有可靠消息源时界面保持空值和未验证状态', () => {
    expect(SERVICE).toContain('未接入可靠来源')
    expect(SERVICE).toContain('未读取平台会话')
    expect(SERVICE).toContain('不会展示推测数字')
    expect(SERVICE).toContain('能力未接入')
  })

  it('客服标题栏为 Windows 原生窗口按钮预留空间，返回按钮不会被覆盖', () => {
    expect(SERVICE).toContain('padding: 0 148px 0 28px')
    expect(SERVICE).toContain('-webkit-app-region: drag')
    expect(SERVICE).toContain('.customer-service-toolbar-actions { display: flex;')
    expect(SERVICE).toContain('-webkit-app-region: no-drag')
    expect(SERVICE).toContain('data-test="customer-service-back-commerce"')
    expect(SERVICE).toContain('@click.stop.prevent="backToCommerce"')
  })

  it('客服工作区打开时，长期挂载的店铺 WebView 会移出命中区域但不销毁', () => {
    // Chrome 外壳：宿主始终挂载；应用页签/客服工作区只通过 CSS 隐藏，绝不 v-if 卸载
    expect(DASHBOARD).toContain('class="dashboard-browser-host active"')
    expect(DASHBOARD).toContain(':active="props.active"')
    expect(DASHBOARD).not.toContain('v-if="browserHostMounted"')
    expect(DASHBOARD).toMatch(/\.dashboard-shell\.workspace-hidden[\s\S]*?opacity:\s*0[\s\S]*?pointer-events:\s*none/)
    expect(DASHBOARD).not.toMatch(/\.dashboard-shell\.workspace-hidden[^{]*\{[^}]*display:\s*none/)
    expect(DASHBOARD).not.toMatch(/\.dashboard-shell\.workspace-hidden[^{]*\{[^}]*visibility:\s*hidden/)
    // 应用页签激活时 webview 宿主只 v-show 隐藏，guest 与页面状态保留
    expect(SURFACE).toContain('v-show="!appActive"')
  })

  it('客服 guest 的导航与弹窗由主进程收口，避免远程页面绕过应用窗口边界', () => {
    expect(MAIN).toContain("'did-attach-webview'")
    expect(MAIN).toMatch(/did-attach-webview'[\s\S]*?_event[^,]*, guestWebContents/)
    expect(MAIN).toContain('pendingWebviewAttachments.shift()')
    expect(MAIN).toContain('pendingWebviewAttachments.push({ partition: String(params.partition), customerServiceStoreId })')
    expect(MAIN).toContain('params.src === CUSTOMER_SERVICE_WEBVIEW_PLACEHOLDER_SOURCE')
    expect(MAIN).toContain('customer-service guest: blocked popup outside platform allowlist')
    expect(MAIN).toContain('isAllowedCustomerServiceUrl(store.platform, url)')
    const SESSION_GUARD = read('apps/desktop/src/main/browser/session-manager.ts')
    expect(SESSION_GUARD).not.toContain("sess.webRequest.onBeforeRequest({ urls: ['*://*/*'] }")
    expect(SESSION_GUARD).toContain('registerCustomerServiceWebContents(webContents: WebContents, storeId: string)')
    expect(SESSION_GUARD).toContain('details.webContentsId')
    expect(SESSION_GUARD).toContain('if (!registration || registration.partition !== partition)')
    expect(SESSION_GUARD).toContain('callback({ cancel: true })')
    expect(MAIN).toContain('registerCustomerServiceWebContents(guestWebContents, customerServiceStoreId)')
    expect(MAIN).toContain("guestWebContents.on('will-navigate'")
    expect(MAIN).toContain("guestWebContents.on('will-redirect'")
    expect(MAIN).toContain("return { action: 'deny' }")
  })

  it('隐藏客服监控窗口也收口弹窗和远程协议，不能绕过可见客服页边界', () => {
    expect(MONITOR).toContain('setWindowOpenHandler')
    expect(MONITOR).toContain('registerCustomerServiceWebContents(wc, storeId)')
    expect(MONITOR).toContain("customer-service monitor: blocked unsafe navigation")
    expect(MONITOR).toContain('isAllowedCustomerServiceUrl(store.platform, url)')
  })

  it('锁定期间暂停客服监控，解锁只恢复锁定前正在运行的实例', () => {
    expect(MAIN).toContain('customerMessageMonitor.pauseForAppLock()')
    const SECURITY = read('apps/desktop/src/main/ipc/session-security-handlers.ts')
    expect(SECURITY).toContain('customerMessageMonitor.resumeAfterAppUnlock()')
    expect(SERVICE).toContain('ws.stores.length, ws.appLocked')
  })

  it('后台客服监控随工作区按需启停，未打开客服不会常驻隐藏页', () => {
    // 启动阶段不再无条件 start；默认只有进入客服工作区才由 IPC 启动。
    // 只有用户显式开启「后台监控」才允许在启动路径调用 start()。
    expect(MAIN).toContain('if (isCustomerBackgroundMonitorEnabled())')
    expect(MAIN).not.toMatch(/startBackgroundServices\(\)\s*\n\s*customerMessageMonitor\.start\(\)/)
    expect(PRELOAD).toContain('setMonitorActive')
    expect(MONITOR).toContain('setActive(active: boolean)')
    expect(SERVICE).toContain('applyMonitorActive(true)')
    expect(SERVICE).toContain('applyMonitorActive(false)')
    expect(SERVICE).toContain('customerService.setMonitorActive(active)')
    expect(MAIN).toContain('isCustomerBackgroundMonitorEnabled()')
    expect(SERVICE).toContain('customer-background-monitor')
    expect(read('apps/desktop/src/main/ipc/profile-misc-handlers.ts')).toContain("'customerService.backgroundMonitor'")
  })

  it('接待总览展示每店未读/会话与下一家未读入口', () => {
    expect(SERVICE).toContain('customer-total-unread')
    expect(SERVICE).toContain('customer-filter-unread')
    expect(SERVICE).toContain('customer-next-unread')
    expect(SERVICE).toContain('customer-active-summary')
    expect(SERVICE).toContain('summarizeCustomerUnread')
    expect(SERVICE).toContain('nextUnreadStoreId')
    expect(SERVICE).toContain('async function checkAllStores(')
    // 地址栏不能显示 webview 的 data: 占位页
    expect(SERVICE).toContain('activeDisplayUrl')
    expect(SERVICE).toContain('/^data:/i.test(url)')
    // 登录失效/页面改版有明确动作；加载超时能重新加载
    expect(SERVICE).toContain('customer-status-action')
    expect(SERVICE).toContain('customer-service-load-retry')
    // 未读优先、快捷键、平台能力提示
    expect(SERVICE).toContain('customer-sort-unread')
    expect(SERVICE).toContain('onCustomerServiceShortcut')
    expect(SERVICE).toContain('customer-capability-note')
    // 监控启停失败要可见；通知点击可切到指定店铺
    expect(SERVICE).toContain('async function applyMonitorActive(')
    expect(SERVICE).toContain("window.addEventListener('shopilot:customer-service-focus'")
    expect(DASHBOARD).toContain('customerUnreadByStore')
    expect(DASHBOARD).toContain("new CustomEvent('shopilot:customer-service-focus'")
  })

  it('客服视口只挂载当前店铺的 WebView，不把已访问店铺的页面并排或叠放', () => {
    expect([...SERVICE.matchAll(/<webview\b/g)]).toHaveLength(1)
    expect(SERVICE).toContain('<webview v-if="serviceEntry(activeStore)" :key="activeStore.id"')
    expect(SERVICE).toContain(':partition="customerServiceSessionPartition(activeStore.id)"')
    expect(SERVICE).toContain(':data-store-id="activeStore.id"')
    expect(SERVICE).not.toContain('v-for="entry in visitedEntries"')
    expect(SERVICE).not.toContain('customer-browser-tabs')
    expect(SERVICE).not.toContain('.customer-service-webview.active')
  })

  it('客服与工作台共用同一店铺分区，不同店铺、页面、监控和删除范围仍隔离', () => {
    const storeA = customerServiceSessionPartition('store-a')
    const storeB = customerServiceSessionPartition('store-b')
    expect(storeA).toBe('persist:store_store-a')
    expect(storeB).toBe('persist:store_store-b')
    expect(storeA).not.toBe(storeB)
    expect(SESSION_MANAGER).toContain('const customerSession = getStoreSession(storeId)')
    expect(SESSION_MANAGER).not.toContain('session.fromPartition(customerServiceSessionPartition(storeId), { cache: true })')
    expect(SHOP_SESSION_MANAGER).toContain('electronSession.fromPartition(getStorePartition(id), { cache: true })')
    expect(SHOP_SESSION_MANAGER).toContain('LEGACY_CUSTOMER_SERVICE_SESSION_PARTITION_PREFIX')
    expect(MONITOR).toContain('partition: customerServiceSessionPartition(storeId)')
    expect(MAIN).toContain('params.partition === `${STORE_PARTITION_PREFIX}${storeId}`')
    expect(MAIN).toContain('partition !== `${STORE_PARTITION_PREFIX}${customerServiceStoreId}`')
  })

  it('客服工作区未打开时不会自动选店或导航到远程客服页面', () => {
    expect(SERVICE).toContain('if (!props.active) {')
    expect(SERVICE).toContain("selectedStoreId.value = ''")
    expect(SERVICE).toContain('watch(() => props.active, active => { mobileStoreRailOpen.value = false; if (active) syncSelectedStore() })')
    expect(SERVICE).toContain('function onCustomerServiceKeydown(event: KeyboardEvent)')
    expect(SERVICE).toContain("event.key !== 'Escape' || !mobileStoreRailOpen.value")
    expect(SERVICE).toContain("window.addEventListener('keydown', onCustomerServiceKeydown)")
    expect(SERVICE).toContain("window.removeEventListener('keydown', onCustomerServiceKeydown)")
    expect(SERVICE).toContain("const bridge = (window as Window & { shopilot?: Window['shopilot'] }).shopilot")
    expect(SERVICE).toContain('if (bridge) bridge.on(EVENT_CHANNELS.CUSTOMER_SERVICE_STATUS_CHANGED, onStatusChanged)')
    expect(SERVICE).toContain('bridge.off(EVENT_CHANNELS.CUSTOMER_SERVICE_STATUS_CHANGED, onStatusChanged)')
    expect(SERVICE).toContain('mobileStoreRailOpen.value = false\n  const state = ensureBrowserState(store)')
  })

  it('移动端店铺抽屉支持 Escape、遮罩和菜单按钮关闭，且监听生命周期完整', () => {
    expect(SERVICE).toContain('data-test="customer-mobile-sidebar-backdrop"')
    expect(SERVICE).toContain('@click="mobileStoreRailOpen = false"')
    expect(SERVICE).toContain('@click="mobileStoreRailOpen = !mobileStoreRailOpen"')
    expect(SERVICE).toMatch(/function onCustomerServiceKeydown\(event: KeyboardEvent\)[\s\S]*?if \(!props\.active \|\| event\.key !== 'Escape' \|\| !mobileStoreRailOpen\.value\) return[\s\S]*?event\.preventDefault\(\)[\s\S]*?mobileStoreRailOpen\.value = false/)
    expect(SERVICE).toContain('window.addEventListener(\'keydown\', onCustomerServiceKeydown)')
    expect(SERVICE).toContain('window.removeEventListener(\'keydown\', onCustomerServiceKeydown)')
    expect(SERVICE).toMatch(/watch\(\(\) => props\.active, active => \{ mobileStoreRailOpen\.value = false;/)
    expect(SERVICE).toMatch(/function selectStore\(storeId: string\): void \{[\s\S]*?mobileStoreRailOpen\.value = false/)
  })

  it('消息检查中的忙碌和错误状态绑定到对应店铺工作台', () => {
    expect(SERVICE).toContain('createStoreScopedCheckController')
    expect(SERVICE).toContain('checkingStoreIds.has(selectedStoreId)')
    expect(SERVICE).toContain('storeCheckErrors.get(selectedStoreId.value)')
  })

  it('共享 Session 的 407 去重按 WebContents 隔离，不会取消另一页面的挑战', () => {
    const SESSION = read('apps/desktop/src/main/browser/session-manager.ts')
    expect(SESSION).toContain('isDuplicateChallenge(storeId, sessionKey, webContentsId, details.url)')
    expect(SESSION).toContain('`${storeId}\\u0000${sessionKey}\\u0000${webContentsId}\\u0000${url}`')
  })

  it('Cookie 清理只操作共享店铺 Session，单 Cookie 删除后会重拍共享快照', () => {
    const SESSION = read('apps/desktop/src/main/browser/session-manager.ts')
    const SECURITY = read('apps/desktop/src/main/ipc/session-security-handlers.ts')
    const clearData = SESSION.slice(SESSION.indexOf('export async function clearStoreData'), SESSION.indexOf('export interface CloseStoreSessionOptions'))
    expect(clearData).not.toContain('getCustomerServiceSession(storeId)')
    expect(clearData).not.toContain('session.fromPartition(customerServiceSessionPartition')
    expect(clearData).toContain('clearStoreSessionSnapshot(storeId)')
    expect(SECURITY).toContain('SessionPersistence.cancelStoreSessionRestore(storeId)')
    expect(SECURITY).toContain('await SessionPersistence.snapshotStoreSession(storeId)')
  })
})

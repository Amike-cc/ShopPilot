/**
 * Chrome 外壳验收（2026-11-30）
 *
 * 替代旧 m1/m3/sec 中依赖「左侧栏 / 侧栏收起」的 UI 断言：那套界面已在 Chrome 改版中移除。
 * 本套件只锁当前真实存在的外壳能力：
 *   · 40px 标签栏 / 48px 工具栏 / 30px 书签栏，无左侧栏
 *   · 店铺页签 + 应用页签（shopilot://）共存；切应用页不销毁 webview guest
 *   · 店铺 chip 菜单切换店铺，标签栏跟随
 *   · 新标签页 + 地址栏导航（应用页输入网址回到浏览器页）
 *   · omnibox 联想（店铺 / 搜索 / 网址）
 *   · 书签栏：星标收藏、» 溢出、右键删除、Ctrl+Shift+B 显隐并持久化
 *   · AI 侧面板：380px、复用 AgentDrawer、不新增应用页签
 *
 * 前置：打包产物，或 SHOPILOT_ACCEPTANCE_SOURCE=1 + SHOPILOT_ACCEPTANCE_RUNTIME 走源码。
 */
const { spawn } = require('child_process')
const path = require('path')
const fs = require('fs')
const os = require('os')
const http = require('http')
const { resolveApp, appArgs, childEnv } = require('./app-launch')

const ROOT = path.resolve(__dirname, '../..')
const PORT = Number(process.env.SHOPILOT_CHROME_CDP_PORT || 9520)
const SITE = Number(process.env.SHOPILOT_CHROME_SITE_PORT || 9521)
const sleep = ms => new Promise(r => setTimeout(r, ms))
const json = value => JSON.stringify(value)

const mockHtml = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>抖店 · 商品管理</title>
<style>body{margin:0;font:14px/1.6 "Segoe UI","Microsoft YaHei",sans-serif;color:#202124}
header{height:48px;display:flex;align-items:center;gap:10px;padding:0 18px;border-bottom:1px solid #eee}
.logo{width:26px;height:26px;border-radius:7px;background:#fe2c55;color:#fff;display:grid;place-items:center;font-weight:800}
main{padding:24px}h1{font-size:20px;margin:0 0 6px}p{color:#5f6368;margin:0}</style>
<header><span class="logo">抖</span><b>抖店</b><span style="margin-left:auto;color:#86909c">本地 mock 店铺页</span></header>
<main><h1>商品管理</h1><p data-test="mock-ready">Chrome 外壳验收 mock 页面</p></main></html>`

class CDP {
  constructor(url) {
    this.ws = new WebSocket(url)
    this.id = 0
    this.pending = new Map()
    this.ready = new Promise((resolve, reject) => { this.ws.onopen = resolve; this.ws.onerror = reject })
    this.ws.onmessage = event => {
      const message = JSON.parse(event.data)
      if (!message.id || !this.pending.has(message.id)) return
      const pending = this.pending.get(message.id)
      this.pending.delete(message.id)
      message.error ? pending.reject(new Error(message.error.message)) : pending.resolve(message.result)
    }
  }
  send(method, params = {}) {
    const id = ++this.id
    this.ws.send(JSON.stringify({ id, method, params }))
    return new Promise((resolve, reject) => this.pending.set(id, { resolve, reject }))
  }
  async eval(body, timeoutMs = 20000) {
    const result = await Promise.race([
      this.send('Runtime.evaluate', { expression: `(async () => { ${body} })()`, awaitPromise: true, returnByValue: true }),
      sleep(timeoutMs).then(() => ({ timeout: true }))
    ])
    if (result.timeout) throw new Error('页面求值超时')
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text)
    return result.result.value
  }
  close() { try { this.ws.close() } catch { /* ignore */ } }
}

const checks = []
function check(name, pass, detail = '') {
  checks.push({ name, pass: !!pass, detail })
  console.log(`${pass ? 'PASS' : 'FAIL'} - ${name}${detail ? ' :: ' + detail : ''}`)
}

async function findPage() {
  for (let i = 0; i < 120; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json()
      const page = list.find(item => item.type === 'page' && String(item.url).includes('/renderer/index.html'))
      if (page) {
        const cdp = new CDP(page.webSocketDebuggerUrl)
        await cdp.ready
        return cdp
      }
    } catch { /* retry */ }
    await sleep(300)
  }
  throw new Error('主窗口 CDP 未就绪')
}

async function waitFor(ui, expression, timeoutMs = 20000) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    const value = await ui.eval(`return ${expression}`).catch(() => false)
    if (value) return value
    await sleep(250)
  }
  return false
}

const site = http.createServer((_req, res) => {
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
  res.end(mockHtml)
})

async function main() {
  await new Promise(resolve => site.listen(SITE, '127.0.0.1', resolve))
  const app = resolveApp(ROOT)
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'shopilot-chrome-'))
  const child = spawn(app.executable, appArgs(ROOT, app, { port: PORT, userData }), {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: childEnv({ NODE_ENV: 'production', SHOPILOT_ACCEPTANCE: '1', SHOPILOT_DISABLE_CDP_FP: '1' })
  })
  let appLog = ''
  child.stdout.on('data', chunk => { appLog += chunk.toString() })
  child.stderr.on('data', chunk => { appLog += chunk.toString() })

  let ui
  try {
    ui = await findPage()
    await waitFor(ui, `document.querySelector('[data-test="dashboard-browser-surface"]')`, 30000)
    await sleep(1000)

    // ---------- 1. 外壳布局 ----------
    const layout = await ui.eval(`return {
      tabstrip: document.querySelector('.chrome-tabstrip')?.getBoundingClientRect().height || 0,
      toolbar: document.querySelector('.chrome-toolbar')?.getBoundingClientRect().height || 0,
      bookmarks: document.querySelector('[data-test="chrome-bookmarks"]')?.getBoundingClientRect().height || 0,
      noSidebar: !document.querySelector('[data-test="sidebar"]') && !document.querySelector('.sidebar'),
      storeChip: !!document.querySelector('[data-test="chrome-store-chip"]'),
      wcoPadding: getComputedStyle(document.querySelector('.chrome-tabstrip')).paddingRight,
      appsButton: !!document.querySelector('[data-test="chrome-apps-btn"]')
    }`)
    check('Chrome 外壳：40px 标签栏 / 48px 工具栏 / 30px 书签栏，无左侧栏',
      layout.tabstrip === 40 && layout.toolbar === 48 && layout.bookmarks === 30 && layout.noSidebar,
      json(layout))
    check('店铺 chip / 应用菜单 / 原生窗口按钮预留位齐备',
      layout.storeChip && layout.appsButton && parseFloat(layout.wcoPadding) >= 138, json(layout))

    // ---------- 2. 准备两家店铺 + mock 店铺页 ----------
    const created = await ui.eval(`
      const a = await window.shopilot.store.create({ name: '柚子货架', platform: '抖店', adminUrl: 'http://127.0.0.1:${SITE}/mock' })
      const b = await window.shopilot.store.create({ name: '柚子货货', platform: '快手小店', adminUrl: 'http://127.0.0.1:${SITE}/mock' })
      if (!a.ok || !b.ok) return { ok: false, a, b }
      await window.shopilot.browser.open(a.data.id, { display: false })
      const tabs = await window.shopilot.browser.tab.list(a.data.id)
      const tabId = tabs.ok && tabs.data.tabs[0] ? tabs.data.tabs[0].id : ''
      if (!tabId) return { ok: false, why: 'no-tab' }
      await window.shopilot.browser.navigate(a.data.id, tabId, 'http://127.0.0.1:${SITE}/mock')
      await window.shopilot.browser.display(a.data.id)
      return { ok: true, a: a.data.id, b: b.data.id, tabId }
    `)
    check('创建店铺并打开本地店铺页', created.ok === true, json(created))
    // 店铺是直接走 IPC 建的：渲染层启动时读到的列表还是空的。按真实用户路径刷新一次
    // （店铺页/侧栏会在下次挂载时拉取），否则 chip/联想看不到新店。
    await ui.eval(`location.reload(); return true`).catch(() => undefined)
    await sleep(2800)
    ui = await findPage()
    await waitFor(ui, `document.querySelector('[data-test="dashboard-browser-surface"]')`, 30000)
    await waitFor(ui, `document.querySelector('.chrome-tab[data-tab-id]')`, 20000)
    await ui.eval(`document.querySelector('.chrome-tab[data-tab-id]')?.click(); await new Promise(r => setTimeout(r, 900)); return true`)

    // ---------- 3. webview 真嵌入 ----------
    const embed = await ui.eval(`
      const deadline = Date.now() + 20000
      while (Date.now() < deadline) {
        const el = document.querySelector('[data-test="dashboard-browser-viewport"] webview')
        if (el) {
          let id = 0
          try { id = el.getWebContentsId() } catch {}
          if (id > 0) {
            const rect = el.getBoundingClientRect()
            return { found: true, tag: el.tagName, partition: el.partition, guestId: id, w: rect.width, h: rect.height }
          }
        }
        await new Promise(r => setTimeout(r, 200))
      }
      return { found: false }
    `)
    const guestState = await ui.eval(`
      const state = await window.shopilot.browser.state()
      const store = state.ok ? state.data.stores.find(item => item.storeId === ${json(created.a)}) : null
      const active = store?.tabs?.find(tab => tab.id === store.activeTabId)
      return { activeGuest: active?.guestAttached === true, url: active?.url || '' }
    `)
    check('店铺页真正嵌进主窗口（webview + 店铺分区 + guestAttached）',
      embed.found === true && embed.tag === 'WEBVIEW' && embed.partition === 'persist:store_' + created.a &&
        embed.guestId > 0 && guestState.activeGuest === true && embed.w > 0 && embed.h > 0,
      json({ embed, guestState }))

    // ---------- 4. 应用页签不销毁 webview ----------
    const keepAlive = await ui.eval(`
      const before = document.querySelector('[data-test="dashboard-browser-viewport"] webview')?.getWebContentsId?.() || 0
      const tabs = [...document.querySelectorAll('.chrome-app-tab')]
      const overview = tabs.find(tab => (tab.textContent || '').includes('经营总览'))
      overview?.click()
      await new Promise(r => setTimeout(r, 500))
      const hidden = getComputedStyle(document.querySelector('[data-test="dashboard-browser-viewport"]')).display === 'none'
      const appHost = !!document.querySelector('[data-test="chrome-app-host"]')
      document.querySelector('.chrome-tab[data-tab-id]')?.click()
      await new Promise(r => setTimeout(r, 500))
      const after = document.querySelector('[data-test="dashboard-browser-viewport"] webview')?.getWebContentsId?.() || 0
      return { before, after, hidden, appHost, backVisible: getComputedStyle(document.querySelector('[data-test="dashboard-browser-viewport"]')).display !== 'none' }
    `)
    check('应用页签只隐藏不卸载 webview，切回浏览器同一 guest 仍在',
      keepAlive.before > 0 && keepAlive.after === keepAlive.before && keepAlive.hidden && keepAlive.appHost && keepAlive.backVisible,
      json(keepAlive))

    // ---------- 5. 新标签页 + 应用页地址栏导航 ----------
    const newTab = await ui.eval(`
      const before = document.querySelectorAll('.chrome-app-tab').length
      document.querySelector('[data-test="browser-new-tab"]')?.click()
      await new Promise(r => setTimeout(r, 600))
      return {
        before,
        after: document.querySelectorAll('.chrome-app-tab').length,
        page: !!document.querySelector('[data-test="chrome-newtab"]'),
        focused: document.activeElement?.getAttribute('data-test') === 'browser-url-input'
      }
    `)
    check('新标签页是应用页签，打开后焦点在地址栏',
      newTab.after === newTab.before + 1 && newTab.page && newTab.focused, json(newTab))

    const newTabSearch = await ui.eval(`
      const input = document.querySelector('[data-test="browser-url-input"]')
      input.blur()
      document.querySelector('[data-test="chrome-newtab-search"]')?.click()
      await new Promise(r => setTimeout(r, 350))
      return {
        focused: document.activeElement?.getAttribute('data-test') === 'browser-url-input',
        palette: !!document.querySelector('.command-palette')
      }
    `)
    check('新标签页搜索框聚焦地址栏，不再打开全局搜索面板',
      newTabSearch.focused && newTabSearch.palette === false, json(newTabSearch))

    const addressNav = await ui.eval(`
      const input = document.querySelector('[data-test="browser-url-input"]')
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
      setter.call(input, 'http://127.0.0.1:${SITE}/mock?from=omnibox')
      input.dispatchEvent(new Event('input', { bubbles: true }))
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
      await new Promise(r => setTimeout(r, 2200))
      const state = await window.shopilot.browser.state()
      const tabs = state.ok ? state.data.stores.flatMap(store => store.tabs) : []
      return {
        input: input.value,
        appHost: !!document.querySelector('[data-test="chrome-app-host"]'),
        navigated: tabs.some(tab => String(tab.url || '').includes('from=omnibox'))
      }
    `)
    check('应用页地址栏输入网址 → 回到浏览器页并导航',
      addressNav.navigated === true && addressNav.appHost === false && addressNav.input.includes('from=omnibox'),
      json(addressNav))

    // ---------- 6. omnibox 联想 ----------
    const suggestions = await ui.eval(`
      const input = document.querySelector('[data-test="browser-url-input"]')
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
      input.focus()
      setter.call(input, '柚')
      input.dispatchEvent(new Event('input', { bubbles: true }))
      await new Promise(r => setTimeout(r, 300))
      const panel = document.querySelector('[data-test="omnibox-suggestions"]')
      const kinds = panel ? [...panel.querySelectorAll('[data-test^="omnibox-suggestion-"]')].map(row => row.dataset.test) : []
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      setter.call(input, '')
      input.dispatchEvent(new Event('input', { bubbles: true }))
      return { open: !!panel, kinds, storeHits: kinds.filter(kind => kind === 'omnibox-suggestion-store').length }
    `)
    check('omnibox 联想命中店铺并显示「搜索」入口',
      suggestions.open && suggestions.storeHits >= 2 && suggestions.kinds.includes('omnibox-suggestion-search'),
      json(suggestions))

    // 清掉草稿，避免后续截图/导航读到空值
    await ui.eval(`
      const input = document.querySelector('[data-test="browser-url-input"]')
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
      setter.call(input, 'http://127.0.0.1:${SITE}/mock?from=omnibox')
      input.dispatchEvent(new Event('input', { bubbles: true }))
      return true
    `)

    // ---------- 7. 书签栏 ----------
    const bookmarkStar = await ui.eval(`
      document.querySelector('[data-test="browser-bookmark"]')?.click()
      await new Promise(r => setTimeout(r, 800))
      const bar = document.querySelector('[data-test="chrome-bookmarks"]')
      return { items: bar?.querySelectorAll('.chrome-bookmark').length || 0, starOn: !!document.querySelector('[data-test="browser-bookmark"].on') }
    `)
    check('星标收藏当前页后书签栏立即出现条目', bookmarkStar.items >= 1 && bookmarkStar.starOn, json(bookmarkStar))

    const bookmarkOverflow = await ui.eval(`
      const sid = ${json(created.a)}
      for (let i = 0; i < 9; i++) {
        await window.shopilot.bookmark.create({ storeId: sid, title: '验收收藏 ' + (i + 1), url: 'http://127.0.0.1:${SITE}/mock?b=' + i })
      }
      // 打开 B 再切回 A：BROWSER_DISPLAY_CHANGED 会刷新收藏列表
      await window.shopilot.browser.open(${json(created.b)}, { display: true })
      await new Promise(r => setTimeout(r, 600))
      await window.shopilot.browser.display(sid)
      await new Promise(r => setTimeout(r, 800))
      const items = document.querySelectorAll('[data-test="chrome-bookmarks"] .chrome-bookmark').length
      document.querySelector('[data-test="bookmarks-more"]')?.click()
      await new Promise(r => setTimeout(r, 250))
      const menu = document.querySelector('[data-test="bookmarks-overflow-menu"]')
      return {
        items,
        more: !!document.querySelector('[data-test="bookmarks-more"]'),
        menuVisible: !!menu && menu.getBoundingClientRect().height > 0,
        overflowItems: menu ? menu.querySelectorAll('.chrome-menu-item').length : 0
      }
    `)
    check('书签栏最多显示 8 条，其余进 » 溢出菜单且菜单可见',
      bookmarkOverflow.items === 8 && bookmarkOverflow.more && bookmarkOverflow.menuVisible && bookmarkOverflow.overflowItems === 2,
      json(bookmarkOverflow))

    const bookmarkDelete = await ui.eval(`
      const first = document.querySelector('[data-test="chrome-bookmarks"] .chrome-bookmark')
      const rect = first.getBoundingClientRect()
      first.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: rect.left + 20, clientY: rect.top + 10 }))
      await new Promise(r => setTimeout(r, 250))
      const menu = !!document.querySelector('[data-test="bookmark-context-menu"]')
      document.querySelector('[data-test="bookmark-delete"]')?.click()
      await new Promise(r => setTimeout(r, 900))
      const visible = document.querySelectorAll('[data-test="chrome-bookmarks"] .chrome-bookmark').length
      const overflow = document.querySelectorAll('[data-test="bookmarks-overflow-menu"] .chrome-menu-item').length
      return { menu, total: visible + overflow }
    `)
    check('右键收藏可删除，列表同步（10 → 9）', bookmarkDelete.menu === true && bookmarkDelete.total === 9, json(bookmarkDelete))

    const bookmarkToggle = await ui.eval(`
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'b', ctrlKey: true, shiftKey: true, bubbles: true }))
      await new Promise(r => setTimeout(r, 250))
      const hidden = !document.querySelector('[data-test="chrome-bookmarks"]')
      const saved = await window.shopilot.settings.get('ui.bookmarksBarVisible')
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'b', ctrlKey: true, shiftKey: true, bubbles: true }))
      await new Promise(r => setTimeout(r, 250))
      return { hidden, saved: saved.ok ? saved.data?.value : null, shown: !!document.querySelector('[data-test="chrome-bookmarks"]') }
    `)
    check('Ctrl+Shift+B 显隐书签栏并持久化设置', bookmarkToggle.hidden && bookmarkToggle.saved === false && bookmarkToggle.shown, json(bookmarkToggle))

    const bookmarkBackground = await ui.eval(`
      const read = async () => {
        const state = await window.shopilot.browser.state()
        const store = state.ok ? state.data.stores.find(item => item.storeId === ${json(created.a)}) : null
        return { tabs: (store?.tabs || []).filter(tab => tab.internal !== true), active: store?.activeTabId || null }
      }
      const before = await read()
      document.querySelector('.chrome-bookmark')?.dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true }))
      await new Promise(r => setTimeout(r, 900))
      const after = await read()
      const createdTab = after.tabs.find(tab => !before.tabs.some(old => old.id === tab.id))
      if (createdTab) await window.shopilot.browser.tab.close(${json(created.a)}, createdTab.id)
      await new Promise(r => setTimeout(r, 300))
      return {
        added: after.tabs.length === before.tabs.length + 1,
        activeSame: after.active === before.active,
        newUrl: createdTab?.url || ''
      }
    `)
    check('Ctrl+点击书签在后台新标签打开，当前页不被切走',
      bookmarkBackground.added && bookmarkBackground.activeSame && bookmarkBackground.newUrl.startsWith('http'),
      json(bookmarkBackground))

    // ---------- 8. 站点信息 + Chrome 下载浮层 ----------
    const siteInfo = await ui.eval(`
      document.querySelector('[data-test="chrome-site-info"]')?.click()
      await new Promise(r => setTimeout(r, 600))
      const popover = document.querySelector('[data-test="chrome-site-popover"]')
      const text = popover?.textContent || ''
      const result = { open: !!popover && popover.getBoundingClientRect().height > 0, partition: text.includes('会话分区'), proxy: text.includes('代理') }
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      await new Promise(r => setTimeout(r, 200))
      result.closed = !document.querySelector('[data-test="chrome-site-popover"]')
      return result
    `)
    check('站点信息弹层展示会话分区/代理，Esc 可关闭',
      siteInfo.open && siteInfo.partition && siteInfo.proxy && siteInfo.closed, json(siteInfo))

    const downloadsBubble = await ui.eval(`
      document.querySelector('[data-test="chrome-downloads"]')?.click()
      await new Promise(r => setTimeout(r, 600))
      const bubble = document.querySelector('[data-test="chrome-download-bubble"]')
      const opened = !!bubble && (bubble.textContent || '').includes('下载内容')
      const usesSidePanel = !!document.querySelector('[data-test="right-panel"]:not(.panel-rail)')?.textContent?.includes('下载')
      document.querySelector('[data-test="chrome-downloads"]')?.click()
      await new Promise(r => setTimeout(r, 300))
      return { opened, usesSidePanel, closed: !document.querySelector('[data-test="chrome-download-bubble"]') }
    `)
    check('工具栏下载入口打开 Chrome 浮层（不占右侧栏），再点收起',
      downloadsBubble.opened && downloadsBubble.usesSidePanel === false && downloadsBubble.closed, json(downloadsBubble))

    // ---------- 9. AI 侧面板 ----------
    const ai = await ui.eval(`
      const before = document.querySelectorAll('.chrome-app-tab').length
      document.querySelector('[data-test="chrome-ai-panel"]')?.click()
      await new Promise(r => setTimeout(r, 900))
      const aside = document.querySelector('[data-test="chrome-ai-side-panel"]')
      const rect = aside?.getBoundingClientRect()
      const result = {
        open: !!aside,
        drawer: !!aside?.querySelector('.agent-drawer'),
        title: aside?.querySelector('.agent-title strong')?.textContent || '',
        width: rect ? Math.round(rect.width) : 0,
        appTabsBefore: before,
        appTabsAfter: document.querySelectorAll('.chrome-app-tab').length
      }
      aside?.querySelector('.agent-close')?.click()
      await new Promise(r => setTimeout(r, 300))
      result.closed = !document.querySelector('[data-test="chrome-ai-side-panel"]')
      return result
    `)
    check('AI 侧面板 380px 复用 AgentDrawer，开关不新增应用页签',
      ai.open && ai.drawer && ai.title === 'AI 电商助手' && ai.width === 380 &&
        ai.appTabsAfter === ai.appTabsBefore && ai.closed,
      json(ai))

    // ---------- 10. 店铺 chip 切店 ----------
    // 先给 A 店多开一张标签：切走再切回时，标签必须全部保留，活动页按原 URL 重新加载。
    await ui.eval(`
      await window.shopilot.browser.tab.create(${json(created.a)}, 'http://127.0.0.1:${SITE}/mock?preserve=1')
      await new Promise(r => setTimeout(r, 1000))
      return true
    `)
    const switchStore = await ui.eval(`
      document.querySelector('[data-test="chrome-store-chip"]')?.click()
      await new Promise(r => setTimeout(r, 250))
      const options = [...document.querySelectorAll('[data-test="store-menu-item"]')]
      const target = options.find(item => !item.classList.contains('on'))
      const targetId = target?.getAttribute('data-store-id') || ''
      target?.click()
      await new Promise(r => setTimeout(r, 1600))
      const chip = document.querySelector('[data-test="browser-current-store"]')?.textContent || ''
      const state = await window.shopilot.browser.state()
      return { options: options.length, targetId, chip, displayed: state.ok ? state.data.displayedStoreId : '' }
    `)
    check('店铺 chip 菜单可切换到另一家店，标签栏跟随',
      switchStore.options === 2 && switchStore.targetId !== '' && switchStore.chip === '柚子货货' && switchStore.displayed === created.b,
      json(switchStore))

    const restoredTabs = await ui.eval(`
      document.querySelector('[data-test="chrome-store-chip"]')?.click()
      await new Promise(r => setTimeout(r, 250))
      document.querySelector('[data-test="store-menu-item"][data-store-id="${created.a}"]')?.click()
      await new Promise(r => setTimeout(r, 1500))
      const state = await window.shopilot.browser.state()
      const store = state.ok ? state.data.stores.find(item => item.storeId === ${json(created.a)}) : null
      const tabs = (store?.tabs || []).filter(tab => tab.internal !== true).sort((a, b) => a.orderIndex - b.orderIndex)
      const active = tabs.find(tab => tab.id === store?.activeTabId)
      let domUrl = ''
      for (let i = 0; i < 30; i++) {
        const el = document.querySelector('.dashboard-browser-webview.active')
        try { domUrl = el?.getURL?.() || '' } catch { domUrl = '' }
        if (domUrl.includes('preserve=1')) break
        await new Promise(r => setTimeout(r, 200))
      }
      return {
        displayed: state.ok ? state.data.displayedStoreId : '',
        count: tabs.length,
        urls: tabs.map(tab => tab.url),
        activeUrl: active?.url || '',
        activeGuest: active?.guestAttached === true,
        domUrl,
        tabBar: [...document.querySelectorAll('.chrome-tab[data-tab-id]')].map(tab => tab.getAttribute('data-tab-id'))
      }
    `, 20000)
    check('切回店铺恢复全部标签，并按原 URL 重新加载活动页',
      restoredTabs.displayed === created.a && restoredTabs.count === 2 &&
        restoredTabs.urls.some(url => String(url).includes('preserve=1')) &&
        String(restoredTabs.activeUrl).includes('preserve=1') &&
        String(restoredTabs.domUrl).includes('preserve=1') &&
        restoredTabs.tabBar.length === 2,
      json(restoredTabs))

    // ---------- 11. 设置页签打开/关闭 ----------
    const settings = await ui.eval(`
      document.querySelector('[data-test="settings-open-btn"]')?.click()
      await new Promise(r => setTimeout(r, 1200))
      const opened = {
        page: !!document.querySelector('[data-test="unified-settings-page"]'),
        tab: !!document.querySelector('[data-test="chrome-app-tab-settings"]')
      }
      document.querySelector('[data-test="chrome-app-tab-settings"] .browser-tab-close')?.click()
      await new Promise(r => setTimeout(r, 700))
      return { ...opened, pageClosed: !document.querySelector('[data-test="unified-settings-page"]'), tabClosed: !document.querySelector('[data-test="chrome-app-tab-settings"]') }
    `)
    check('设置作为内部页签打开，关闭后回到浏览器',
      settings.page && settings.tab && settings.pageClosed && settings.tabClosed, json(settings))

    // ---------- 12. 窄窗 1280 / 1200：不出现横向溢出，工具栏/书签栏/AI 面板不被挤掉 ----------
    // 上一步切到了 B 店（没有收藏），切回 A 让书签栏处于有内容的真实状态再量布局。
    await ui.eval(`
      document.querySelector('[data-test="chrome-store-chip"]')?.click()
      await new Promise(r => setTimeout(r, 200))
      document.querySelector('[data-test="store-menu-item"][data-store-id="${created.a}"]')?.click()
      await new Promise(r => setTimeout(r, 1200))
      return true
    `)
    for (const width of [1280, 1200]) {
      await ui.send('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 0, mobile: false })
      await sleep(500)
      const metrics = await ui.eval(`return (() => {
        const q = s => document.querySelector(s)
        const bar = q('[data-test="chrome-bookmarks"]')
        const actions = [...document.querySelectorAll('.chrome-toolbar-actions > *')]
        const offscreen = actions.filter(el => { const r = el.getBoundingClientRect(); return r.width === 0 || r.right > innerWidth + 1 })
        return {
          innerWidth,
          docScroll: document.documentElement.scrollWidth,
          bookmarksClient: bar?.clientWidth || 0,
          bookmarksScroll: bar?.scrollWidth || 0,
          omnibox: Math.round(q('.chrome-omnibox')?.getBoundingClientRect().width || 0),
          offscreen: offscreen.length,
          manageVisible: !!q('[data-test="bookmarks-manage"]') && q('[data-test="bookmarks-manage"]').getBoundingClientRect().right <= innerWidth,
          tabstrip: Math.round(q('.chrome-tabstrip')?.getBoundingClientRect().height || 0),
          toolbar: Math.round(q('.chrome-toolbar')?.getBoundingClientRect().height || 0)
        }
      })()`)
      check(`窄窗 ${width}px：无横向溢出，工具栏/书签栏/管理入口完整`,
        metrics.innerWidth === width && metrics.docScroll <= width &&
          metrics.bookmarksScroll <= metrics.bookmarksClient && metrics.offscreen === 0 &&
          metrics.manageVisible && metrics.omnibox >= 160 && metrics.tabstrip === 40 && metrics.toolbar === 48,
        json(metrics))
    }
    // 1200 下 AI 面板按媒体查询收窄到 340，且仍能正常开关
    const narrowAi = await ui.eval(`
      document.querySelector('[data-test="chrome-ai-panel"]')?.click()
      await new Promise(r => setTimeout(r, 800))
      const aside = document.querySelector('[data-test="chrome-ai-side-panel"]')
      const width = aside ? Math.round(aside.getBoundingClientRect().width) : 0
      aside?.querySelector('.agent-close')?.click()
      await new Promise(r => setTimeout(r, 250))
      return { width, closed: !document.querySelector('[data-test="chrome-ai-side-panel"]') }
    `)
    check('窄窗 1200px：AI 面板收窄到 340px 且可关闭', narrowAi.width === 340 && narrowAi.closed, json(narrowAi))
    await ui.send('Emulation.clearDeviceMetricsOverride').catch(() => undefined)

  } catch (error) {
    console.error('CHROME_VERIFY_CRASH', error?.stack || error)
    console.error(appLog.slice(-3000))
    process.exitCode = 1
  } finally {
    try { ui?.close() } catch { /* ignore */ }
    try { child.kill() } catch { /* ignore */ }
    site.close()
  }
  const failed = checks.filter(item => !item.pass)
  console.log(`\nChrome 外壳验收：${checks.length - failed.length}/${checks.length} 通过`)
  if (failed.length) {
    console.log('失败项：')
    for (const item of failed) console.log(`  - ${item.name} :: ${item.detail}`)
    process.exitCode = 1
  } else if (checks.length < 15) {
    console.log('ASSERTION_COUNT_TOO_LOW：用例数异常，按失败处理')
    process.exitCode = 1
  }
}

main().catch(error => { console.error('CHROME_VERIFY_CRASH', error); try { process.exit(1) } catch {} })

/**
 * Chrome 外壳真机截图（开发验证用）
 *
 * 启动独立 userData 的真实应用，创建临时店铺 + 本地 mock 店铺页，
 * 截取「经营总览 / 店铺页 / 新标签页 / 店铺菜单」四个状态。
 * 运行：node tools/design/capture-live-chrome.mjs
 */
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdirSync, mkdtempSync, existsSync, cpSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const OUT = join(ROOT, 'design', 'chrome-ui')
const RUNTIME = process.env.SHOPILOT_RUNTIME_EXE || 'D:\\ShopPilot-runtime\\electron.exe'
const CDP_PORT = 9510
const MOCK_PORT = 9511
const sleep = ms => new Promise(r => setTimeout(r, ms))

const mockHtml = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>抖店 · 商品管理</title>
<style>
body{margin:0;font-family:"Segoe UI","Microsoft YaHei",sans-serif;background:#fff;color:#1f2329}
.h{height:48px;display:flex;align-items:center;gap:14px;padding:0 18px;border-bottom:1px solid #eef0f3}
.logo{width:26px;height:26px;border-radius:7px;background:#fe2c55;color:#fff;display:grid;place-items:center;font-weight:800;font-size:13px}
h1{font-size:18px;margin:0}
.nav{display:flex;gap:6px}.nav span{padding:6px 10px;border-radius:6px;color:#4e5969;font-size:12px}.nav .on{background:#fff0f3;color:#fe2c55;font-weight:600}
.wrap{display:flex;min-height:calc(100vh - 49px)}
.menu{width:168px;padding:12px 10px;background:#fbfbfc;border-right:1px solid #eef0f3;font-size:12px;color:#4e5969}
.menu div{height:32px;display:flex;align-items:center;gap:8px;padding:0 10px;border-radius:6px}.menu .on{background:#fff0f3;color:#fe2c55;font-weight:600}
.main{flex:1;padding:16px 20px}.crumb{color:#86909c;font-size:11px}
.title{display:flex;align-items:center;gap:10px;margin:8px 0 14px}.title h2{margin:0;font-size:20px}
.btn{margin-left:auto;height:30px;padding:0 12px;border:1px solid #e5e6eb;border-radius:6px;background:#fff;font:inherit;font-size:12px}.btn.p{background:#fe2c55;border-color:#fe2c55;color:#fff;font-weight:600}
.kpis{display:grid;grid-template-columns:repeat(4,1fr);gap:10px;margin-bottom:14px}.kpi{border:1px solid #eef0f3;border-radius:8px;padding:11px 13px;background:#fcfcfd}.kpi span{display:block;color:#86909c;font-size:10px;margin-bottom:5px}.kpi strong{font-size:20px}
table{width:100%;border-collapse:collapse;font-size:11.5px}th{text-align:left;color:#86909c;font-weight:500;background:#fafbfc;padding:9px 10px;border-bottom:1px solid #eef0f3}td{padding:10px;border-bottom:1px solid #f2f3f5}
.prod{display:flex;gap:10px;align-items:center}.th{width:42px;height:42px;border-radius:6px;background:linear-gradient(135deg,#e8f1ff,#c9dcff)}.nm{font-size:12px;font-weight:500}.meta{color:#86909c;font-size:10px;margin-top:2px}
.pill{display:inline-flex;height:20px;align-items:center;padding:0 7px;border-radius:10px;background:#e8f8f1;color:#008f5d;font-size:10px}
</style>
<div class="h"><span class="logo">抖</span><b>抖店</b><div class="nav"><span>首页</span><span class="on">商品</span><span>订单</span><span>售后</span><span>营销</span><span>数据</span></div><h1 style="margin-left:auto;font-size:12px;color:#86909c;font-weight:400">本地 mock 店铺页</h1></div>
<div class="wrap"><div class="menu"><div class="on">商品管理</div><div>发布商品</div><div>素材中心</div><div>订单管理</div><div>售后工作台</div><div>电商罗盘</div></div>
<div class="main"><div class="crumb">商品 / 商品管理</div><div class="title"><h2>商品管理</h2><span style="color:#86909c;font-size:11px">共 148 个商品</span><button class="btn">批量操作</button><button class="btn p">发布商品</button></div>
<div class="kpis"><div class="kpi"><span>在售商品</span><strong>128</strong></div><div class="kpi"><span>待审核</span><strong>3</strong></div><div class="kpi"><span>库存预警</span><strong>5</strong></div><div class="kpi"><span>30 天销量</span><strong>8,642</strong></div></div>
<table><thead><tr><th>商品信息</th><th>价格</th><th>库存</th><th>30 天销量</th><th>状态</th></tr></thead><tbody>
<tr><td><div class="prod"><span class="th"></span><div><div class="nm">冰丝防晒衫女 UPF50+ 轻薄透气</div><div class="meta">ID 3612 8840 221 · 女装/防晒衣</div></div></div></td><td>¥79.00</td><td>1,286</td><td>3,421</td><td><span class="pill">在售</span></td></tr>
<tr><td><div class="prod"><span class="th" style="background:linear-gradient(135deg,#fff1e6,#ffd6b8)"></span><div><div class="nm">陶瓷马克杯 350ml 简约办公水杯</div><div class="meta">ID 3612 7719 045 · 家居/水具</div></div></div></td><td>¥39.90</td><td>642</td><td>1,208</td><td><span class="pill">在售</span></td></tr>
<tr><td><div class="prod"><span class="th" style="background:linear-gradient(135deg,#e9fbf1,#c4f0d8)"></span><div><div class="nm">厨房收纳盒 可叠加 食品级 PP</div><div class="meta">ID 3612 6503 887 · 家居/收纳</div></div></div></td><td>¥25.80</td><td>2,051</td><td>986</td><td><span class="pill">库存预警</span></td></tr>
</tbody></table></div></div></html>`

class CDP {
  constructor(url) {
    this.ws = new WebSocket(url)
    this.id = 0
    this.pending = new Map()
    this.ready = new Promise((res, rej) => { this.ws.onopen = res; this.ws.onerror = rej })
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
    if (result.timeout) throw new Error('eval timeout')
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text)
    return result.result.value
  }
}

async function findPage() {
  for (let i = 0; i < 100; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json`)).json()
      const page = list.find(item => item.type === 'page' && String(item.url).includes('/renderer/index.html'))
      if (page) {
        const cdp = new CDP(page.webSocketDebuggerUrl)
        await cdp.ready
        return cdp
      }
    } catch { /* retry */ }
    await sleep(300)
  }
  throw new Error('CDP 页面未就绪')
}

async function waitFor(ui, expression, timeoutMs = 20000) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    const value = await ui.eval(`return ${expression}`).catch(() => false)
    if (value) return value
    await sleep(300)
  }
  return false
}

async function shot(ui, name) {
  const result = await ui.send('Page.captureScreenshot', { format: 'png' })
  const { writeFileSync } = await import('node:fs')
  writeFileSync(join(OUT, name), Buffer.from(result.data, 'base64'))
  console.log('saved', name)
}

const server = createServer((req, res) => {
  if (String(req.url || '').startsWith('/download-file')) {
    res.writeHead(200, {
      'content-type': 'application/octet-stream',
      'content-disposition': 'attachment; filename="download-demo.txt"'
    })
    res.end('ShopPilot Chrome download bubble demo\n'.repeat(2000))
    return
  }
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
  res.end(mockHtml)
})

await new Promise(resolveServer => server.listen(MOCK_PORT, '127.0.0.1', resolveServer))
if (!existsSync(RUNTIME)) throw new Error(`找不到 Electron runtime: ${RUNTIME}`)
const userData = mkdtempSync(join(tmpdir(), 'shopilot-chrome-live-'))
try {
  mkdirSync(join(userData, 'extensions'), { recursive: true })
  cpSync(join(ROOT, 'tests/fixtures/extensions/dom-marker'), join(userData, 'extensions', 'ext_demo0001'), { recursive: true })
} catch { /* 截图环境没有 fixture 时仍继续 */ }
mkdirSync(OUT, { recursive: true })
const childEnv = { ...process.env, NODE_ENV: 'production', SHOPILOT_ACCEPTANCE: '1', SHOPILOT_DISABLE_CDP_FP: '1' }
delete childEnv.ELECTRON_RUN_AS_NODE
const child = spawn(RUNTIME, [ROOT, '--no-sandbox', `--remote-debugging-port=${CDP_PORT}`, `--user-data-dir=${userData}`], {
  stdio: ['ignore', 'pipe', 'pipe'],
  env: childEnv
})
let appLog = ''
child.stdout.on('data', chunk => { appLog += chunk.toString() })
child.stderr.on('data', chunk => { appLog += chunk.toString() })

let ui
try {
  ui = await findPage()
  await waitFor(ui, `document.querySelector('[data-test="dashboard-browser-surface"]')`, 30000)
  await ui.eval(`document.querySelectorAll('.dashboard-nav-item').length >= 0`, 2000).catch(() => undefined)
  await sleep(1200)
  await shot(ui, 'live-overview.png')

  // 创建两家临时店铺 + 打开本地 mock 店铺页
  const created = await ui.eval(`
    const a = await window.shopilot.store.create({ name: '柚子货架', platform: '抖店', adminUrl: 'http://127.0.0.1:${MOCK_PORT}/mock' })
    const b = await window.shopilot.store.create({ name: '柚子货货', platform: '快手小店', adminUrl: 'http://127.0.0.1:${MOCK_PORT}/mock' })
    return { a: a.ok, b: b.ok, id: a.ok ? a.data.id : '' }
  `)
  if (!created.id) throw new Error('店铺创建失败')
  await ui.eval(`
    await window.shopilot.browser.open(${JSON.stringify(created.id)}, { display: false })
    await new Promise(r => setTimeout(r, 400))
    const tabs = await window.shopilot.browser.tab.list(${JSON.stringify(created.id)})
    const tabId = tabs.ok && tabs.data.tabs[0] ? tabs.data.tabs[0].id : ''
    if (tabId) await window.shopilot.browser.navigate(${JSON.stringify(created.id)}, tabId, 'http://127.0.0.1:${MOCK_PORT}/mock')
    await window.shopilot.browser.display(${JSON.stringify(created.id)})
    return true
  `, 20000)
  await ui.eval(`location.reload(); return true`).catch(() => undefined)
  await sleep(3500)
  ui = await findPage()
  await waitFor(ui, `document.querySelector('[data-test="dashboard-browser-surface"]')`, 30000)
  await sleep(1500)
  await shot(ui, 'live-store.png')

  // 店铺 chip 菜单
  await ui.eval(`document.querySelector('[data-test="chrome-store-chip"]')?.click(); await new Promise(r => setTimeout(r, 250)); return true`)
  await shot(ui, 'live-store-menu.png')
  await ui.eval(`document.body.click(); return true`)

  // 新标签页：Ctrl+T 会打开 app tab
  await ui.eval(`document.querySelector('[data-test="browser-new-tab"]')?.click(); await new Promise(r => setTimeout(r, 500)); return true`)
  await shot(ui, 'live-newtab.png')

  // 应用菜单
  await ui.eval(`document.querySelector('[data-test="chrome-apps-btn"]')?.click(); await new Promise(r => setTimeout(r, 250)); return true`)
  await shot(ui, 'live-apps-menu.png')

  // 关掉浮层后点击店铺页签：必须离开应用页并显示 webview
  await ui.eval(`
    document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
    document.querySelector('.chrome-tab[data-tab-id]')?.click()
    await new Promise(r => setTimeout(r, 900))
    return true
  `)
  const backToStore = await ui.eval(`return {
    appHost: !!document.querySelector('[data-test="chrome-app-host"]'),
    viewport: !!document.querySelector('[data-test="dashboard-browser-viewport"]'),
    storeTabActive: !!document.querySelector('.chrome-tab[data-tab-id].active')
  }`)
  console.log('CHECK back-to-store', JSON.stringify(backToStore))

  // 店铺 chip 切换第二家店
  const switched = await ui.eval(`
    document.querySelector('[data-test="chrome-store-chip"]')?.click()
    await new Promise(r => setTimeout(r, 200))
    const options = [...document.querySelectorAll('[data-test="store-card"]')]
    const target = options.find(item => !item.classList.contains('on'))
    target?.click()
    await new Promise(r => setTimeout(r, 1600))
    return {
      chip: document.querySelector('.chrome-store-name')?.textContent || '',
      options: options.length
    }
  `, 15000)
  console.log('CHECK store-switch', JSON.stringify(switched))

  // 应用页里在地址栏输入网址：应回到浏览器页并导航
  const addressNav = await ui.eval(`
    document.querySelector('[data-test="browser-new-tab"]')?.click()
    await new Promise(r => setTimeout(r, 600))
    const input = document.querySelector('[data-test="browser-url-input"]')
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
    setter.call(input, 'http://127.0.0.1:${MOCK_PORT}/mock?from=omnibox')
    input.dispatchEvent(new Event('input', { bubbles: true }))
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    await new Promise(r => setTimeout(r, 2200))
    const state = await window.shopilot.browser.state()
    const stores = state.ok ? state.data.stores : []
    const tabs = stores.flatMap(store => store.tabs)
    return {
      appHost: !!document.querySelector('[data-test="chrome-app-host"]'),
      url: input.value,
      hasOmniboxTab: tabs.some(tab => String(tab.url || '').includes('from=omnibox'))
    }
  `, 20000)
  console.log('CHECK address-nav', JSON.stringify(addressNav))

  // ---- P2：书签栏完整交互（空态 → 建收藏 → 溢出 → 右键删除 → Ctrl+Shift+B）----
  const bookmarksEmpty = await ui.eval(`return {
    bar: !!document.querySelector('[data-test="chrome-bookmarks"]'),
    empty: document.querySelector('[data-test="chrome-bookmarks"]')?.textContent?.includes('暂无收藏')
  }`)
  console.log('CHECK bookmarks-empty', JSON.stringify(bookmarksEmpty))
  const bookmarkP2 = await ui.eval(`
    const state = await window.shopilot.browser.state()
    const sid = state.ok ? state.data.displayedStoreId : ''
    for (let i = 0; i < 9; i++) {
      await window.shopilot.bookmark.create({ storeId: sid, title: '测试收藏 ' + (i + 1), url: 'http://127.0.0.1:${MOCK_PORT}/mock?bookmark=' + i })
    }
    document.querySelector('[data-test="browser-bookmark"]')?.click()
    await new Promise(r => setTimeout(r, 900))
    const items = [...document.querySelectorAll('[data-test="chrome-bookmarks"] .chrome-bookmark')]
    document.querySelector('[data-test="bookmarks-more"]')?.click()
    await new Promise(r => setTimeout(r, 250))
    const menuEl = document.querySelector('[data-test="bookmarks-overflow-menu"]')
    return {
      items: items.length,
      overflowButton: !!document.querySelector('[data-test="bookmarks-more"]'),
      overflowMenu: !!menuEl,
      overflowVisible: !!menuEl && menuEl.getBoundingClientRect().height > 0,
      overflowItems: document.querySelectorAll('[data-test="bookmarks-overflow-menu"] .chrome-menu-item').length
    }
  `, 20000)
  console.log('CHECK bookmarks', JSON.stringify(bookmarkP2))
  await shot(ui, 'live-bookmarks.png')

  const bookmarkDelete = await ui.eval(`
    const first = document.querySelector('[data-test="chrome-bookmarks"] .chrome-bookmark')
    const rect = first.getBoundingClientRect()
    first.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: rect.left + 20, clientY: rect.top + 10 }))
    await new Promise(r => setTimeout(r, 250))
    const menu = !!document.querySelector('[data-test="bookmark-context-menu"]')
    document.querySelector('[data-test="bookmark-delete"]')?.click()
    await new Promise(r => setTimeout(r, 800))
    const visible = document.querySelectorAll('[data-test="chrome-bookmarks"] .chrome-bookmark').length
    const overflow = document.querySelectorAll('[data-test="bookmarks-overflow-menu"] .chrome-menu-item').length
    return { menu, remaining: visible, overflowAfter: overflow, totalAfter: visible + overflow }
  `, 15000)
  console.log('CHECK bookmark-delete', JSON.stringify(bookmarkDelete))

  const bookmarkToggle = await ui.eval(`
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'b', ctrlKey: true, shiftKey: true, bubbles: true }))
    await new Promise(r => setTimeout(r, 250))
    const hidden = !document.querySelector('[data-test="chrome-bookmarks"]')
    const saved = await window.shopilot.settings.get('ui.bookmarksBarVisible')
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'b', ctrlKey: true, shiftKey: true, bubbles: true }))
    await new Promise(r => setTimeout(r, 250))
    return { hidden, saved: saved.ok ? saved.data?.value : null, visible: !!document.querySelector('[data-test="chrome-bookmarks"]') }
  `, 15000)
  console.log('CHECK bookmarks-toggle', JSON.stringify(bookmarkToggle))

  // ---- P2：omnibox 联想（店铺/收藏命中）----
  const suggestions = await ui.eval(`
    const input = document.querySelector('[data-test="browser-url-input"]')
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
    input.focus()
    setter.call(input, '柚')
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await new Promise(r => setTimeout(r, 300))
    const panel = document.querySelector('[data-test="omnibox-suggestions"]')
    const rows = panel ? [...panel.querySelectorAll('[data-test^="omnibox-suggestion-"]')] : []
    const kinds = rows.map(row => row.dataset.test)
    const value = input.value
    const state = await window.shopilot.browser.state()
    const sid = state.ok ? state.data.displayedStoreId : ''
    const entry = state.ok ? state.data.stores.find(store => store.storeId === sid) : null
    const current = entry ? (entry.tabs.find(tab => tab.id === entry.activeTabId)?.url || '') : ''
    setter.call(input, current)
    input.dispatchEvent(new Event('input', { bubbles: true }))
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await new Promise(r => setTimeout(r, 150))
    return { open: !!panel, count: rows.length, kinds, value, restored: input.value === current }
  `, 15000)
  console.log('CHECK omnibox-suggestions', JSON.stringify(suggestions))
  await ui.eval(`
    const input = document.querySelector('[data-test="browser-url-input"]')
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
    input.focus()
    setter.call(input, '柚')
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await new Promise(r => setTimeout(r, 300))
    return true
  `)
  await shot(ui, 'live-omnibox-suggestions.png')
  await ui.eval(`
    const input = document.querySelector('[data-test="browser-url-input"]')
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
    const state = await window.shopilot.browser.state()
    const sid = state.ok ? state.data.displayedStoreId : ''
    const entry = state.ok ? state.data.stores.find(store => store.storeId === sid) : null
    const current = entry ? (entry.tabs.find(tab => tab.id === entry.activeTabId)?.url || '') : ''
    setter.call(input, current)
    input.dispatchEvent(new Event('input', { bubbles: true }))
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    document.body.click()
    return true
  `)

  // ---- P3：站点信息弹层 + 下载入口 ----
  const siteInfo = await ui.eval(`
    document.querySelector('[data-test="chrome-site-info"]')?.click()
    await new Promise(r => setTimeout(r, 600))
    const popover = document.querySelector('[data-test="chrome-site-popover"]')
    const text = popover?.textContent || ''
    const result = {
      open: !!popover && popover.getBoundingClientRect().height > 0,
      hasPartition: text.includes('会话分区'),
      hasProxy: text.includes('代理')
    }
    popover?.querySelector('.csp-action')?.click()
    await new Promise(r => setTimeout(r, 250))
    result.closed = !document.querySelector('[data-test="chrome-site-popover"]')
    return result
  `, 15000)
  console.log('CHECK site-info', JSON.stringify(siteInfo))
  await ui.eval(`document.querySelector('[data-test="chrome-site-info"]')?.click(); await new Promise(r => setTimeout(r, 500)); return true`)
  await shot(ui, 'live-site-info.png')
  await ui.eval(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); return true`)

  const downloads = await ui.eval(`
    document.querySelector('[data-test="chrome-downloads"]')?.click()
    await new Promise(r => setTimeout(r, 600))
    const panel = document.querySelector('[data-test="right-panel"]:not(.panel-rail)')
    const opened = !!panel && (panel.textContent || '').includes('下载')
    document.querySelector('[data-test="chrome-downloads"]')?.click()
    await new Promise(r => setTimeout(r, 300))
    return { opened, closed: !document.querySelector('[data-test="right-panel"]:not(.panel-rail)') }
  `, 15000)
  console.log('CHECK downloads-panel', JSON.stringify(downloads))

  // ---- P2：AI 侧面板（复用 AgentDrawer，不新开应用页签）----
  const aiPanel = await ui.eval(`
    const appTabsBefore = document.querySelectorAll('.chrome-app-tab').length
    document.querySelector('[data-test="chrome-ai-panel"]')?.click()
    await new Promise(r => setTimeout(r, 900))
    const aside = document.querySelector('[data-test="chrome-ai-side-panel"]')
    const panelRect = aside?.getBoundingClientRect()
    const result = {
      open: !!aside,
      drawer: !!aside?.querySelector('.agent-drawer'),
      title: aside?.querySelector('.agent-title strong')?.textContent || '',
      width: panelRect ? Math.round(panelRect.width) : 0,
      appTabsBefore,
      appTabsAfter: document.querySelectorAll('.chrome-app-tab').length
    }
    aside?.querySelector('.agent-close')?.click()
    await new Promise(r => setTimeout(r, 300))
    result.closed = !document.querySelector('[data-test="chrome-ai-side-panel"]')
    return result
  `, 20000)
  console.log('CHECK ai-panel', JSON.stringify(aiPanel))
  await ui.eval(`
    document.querySelector('[data-test="chrome-ai-panel"]')?.click()
    await new Promise(r => setTimeout(r, 700))
    return true
  `)
  await shot(ui, 'live-ai-panel.png')
  await ui.eval(`document.querySelector('[data-test="chrome-ai-side-panel"] .agent-close')?.click(); return true`)

  // 隐藏的应用菜单仍保留 settings-open-btn：点击后应打开设置页
  const settings = await ui.eval(`
    document.querySelector('[data-test="settings-open-btn"]')?.click()
    await new Promise(r => setTimeout(r, 1200))
    return {
      page: !!document.querySelector('[data-test="unified-settings-page"]'),
      tab: !!document.querySelector('[data-test="chrome-app-tab-settings"]')
    }
  `, 15000)
  console.log('CHECK settings-tab', JSON.stringify(settings))
  await shot(ui, 'live-settings.png')
  const closed = await ui.eval(`
    document.querySelector('[data-test="chrome-app-tab-settings"] .browser-tab-close')?.click()
    await new Promise(r => setTimeout(r, 700))
    return { tab: !!document.querySelector('[data-test="chrome-app-tab-settings"]'), page: !!document.querySelector('[data-test="unified-settings-page"]') }
  `)
  console.log('CHECK settings-close', JSON.stringify(closed))

  // ---- Chrome 下载浮层截图 ----
  await ui.eval(`
    document.querySelector('.chrome-tab[data-tab-id]')?.click()
    await new Promise(r => setTimeout(r, 700))
    const el = document.querySelector('.dashboard-browser-webview.active')
    if (el) {
      await el.executeJavaScript(\`(() => {
        const a = document.createElement('a')
        a.href = 'http://127.0.0.1:${MOCK_PORT}/download-file'
        a.download = 'download-demo.txt'
        document.body.appendChild(a)
        a.click()
        a.remove()
      })()\`)
    }
    await new Promise(r => setTimeout(r, 1200))
    document.querySelector('[data-test="chrome-downloads"]')?.click()
    await new Promise(r => setTimeout(r, 700))
    return true
  `, 20000)
  const downloadBubble = await ui.eval(`return {
    open: !!document.querySelector('[data-test="chrome-download-bubble"]'),
    items: document.querySelectorAll('[data-test="download-bubble-item"]').length
  }`)
  console.log('CHECK download-bubble', JSON.stringify(downloadBubble))
  await shot(ui, 'live-download-bubble.png')
  await ui.eval(`document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); return true`)

  // ---- 所有标签页列表（标签搜索/切换） ----
  await ui.eval(`
    document.querySelector('[data-test="tabs-list-open"]')?.click()
    await new Promise(r => setTimeout(r, 450))
    return true
  `)
  const tabList = await ui.eval(`return {
    open: !!document.querySelector('[data-test="tab-list-popover"]'),
    rows: document.querySelectorAll('[data-test^="tab-list-item-"]').length,
    focused: document.activeElement?.getAttribute('data-test') === 'tab-list-search'
  }`)
  console.log('CHECK tab-list', JSON.stringify(tabList))
  await shot(ui, 'live-tab-list.png')
  await ui.eval(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); await new Promise(r => setTimeout(r, 200)); return true`)

  // ---- Chrome 扩展开关 / 管理页 ----
  await ui.eval(`
    document.querySelector('[data-test="chrome-extensions-btn"]')?.click()
    await new Promise(r => setTimeout(r, 600))
    return true
  `)
  const extensionsMenu = await ui.eval(`return {
    open: !!document.querySelector('[data-test="chrome-extensions-menu"]'),
    rows: document.querySelectorAll('[data-test^="chrome-extension-row-"]').length
  }`)
  console.log('CHECK extensions-menu', JSON.stringify(extensionsMenu))
  await shot(ui, 'live-extensions-menu.png')
  await ui.eval(`
    document.querySelector('[data-test="chrome-extensions-manage"]')?.click()
    await new Promise(r => setTimeout(r, 1000))
    return true
  `)
  await shot(ui, 'live-extensions-page.png')
  await ui.eval(`document.querySelector('[data-test="chrome-app-tab-extensions"] .browser-tab-close')?.click(); await new Promise(r => setTimeout(r, 400)); return true`)

  // ---- 窄窗：1280 / 1200（CSS 视口模拟；主窗最小内宽由 main/index.ts 约束为 1200）----
  async function resizeWindow(width) {
    await ui.send('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 0, mobile: false })
    await sleep(600)
  }
  for (const width of [1280, 1200]) {
    await resizeWindow(width)
    const narrow = await ui.eval(`return (() => {
      const q = s => document.querySelector(s)
      const rect = s => q(s)?.getBoundingClientRect()
      const bar = q('[data-test="chrome-bookmarks"]')
      const toolbar = q('.chrome-toolbar')
      const input = q('[data-test="browser-url-input"]')
      const actions = [...document.querySelectorAll('.chrome-toolbar-actions > *')]
      const offscreen = actions.filter(el => { const r = el.getBoundingClientRect(); return r.width === 0 || r.right > innerWidth + 1 })
      const tabs = [...document.querySelectorAll('.chrome-tab')]
      const lastTab = tabs[tabs.length - 1]?.getBoundingClientRect()
      return {
        innerWidth,
        docScroll: document.documentElement.scrollWidth,
        bookmarksClient: bar?.clientWidth || 0,
        bookmarksScroll: bar?.scrollWidth || 0,
        toolbarRight: Math.round(toolbar?.getBoundingClientRect().right || 0),
        omnibox: Math.round(q('.chrome-omnibox')?.getBoundingClientRect().width || 0),
        offscreen: offscreen.length,
        tabstripReserve: Math.round(innerWidth - (lastTab?.right || 0)),
        manageVisible: !!q('[data-test="bookmarks-manage"]') && q('[data-test="bookmarks-manage"]').getBoundingClientRect().right <= innerWidth
      }
    })()`)
    console.log('CHECK narrow-' + width, JSON.stringify(narrow))
    await shot(ui, `live-${width}.png`)
  }
  await resizeWindow(1400)
  await ui.send('Emulation.clearDeviceMetricsOverride').catch(() => undefined)

  // ---- 店铺环境：添加店铺 / 编辑店铺两处表单 ----
  await ui.eval(`document.querySelector('[data-test="nav-stores"]')?.click(); await new Promise(r => setTimeout(r, 900)); return true`)
  await ui.eval(`
    document.querySelector('[data-test="store-create-open"]')?.click()
    await new Promise(r => setTimeout(r, 500))
    document.querySelector('[data-test="store-env-section"]')?.scrollIntoView({ block: 'center' })
    await new Promise(r => setTimeout(r, 250))
    return true
  `)
  await shot(ui, 'live-store-env-create.png')
  await ui.eval(`document.querySelector('[data-test="unified-create-store"] .unified-icon-button')?.click(); return true`)
  await ui.eval(`
    const card = document.querySelector('.unified-store-card')
    const edit = card ? [...card.querySelectorAll('button')].find(btn => btn.textContent.trim().includes('编辑')) : null
    edit?.click()
    await new Promise(r => setTimeout(r, 1200))
    document.querySelector('[data-test="store-env-section"]')?.scrollIntoView({ block: 'center' })
    await new Promise(r => setTimeout(r, 250))
    return true
  `)
  await shot(ui, 'live-store-env-edit.png')
  await ui.eval(`document.querySelector('[data-test="store-edit-dialog"] .unified-icon-button')?.click(); return true`)

  // 主壳账户菜单的「添加店铺」也应带环境表单（0.9.61）
  await ui.eval(`
    document.querySelector('[data-test="chrome-profile"]')?.click()
    await new Promise(r => setTimeout(r, 350))
    document.querySelector('[data-test="rail-new"]')?.click()
    await new Promise(r => setTimeout(r, 500))
    document.querySelector('[data-test="store-create-dialog"] [data-test="store-env-section"]')?.scrollIntoView({ block: 'center' })
    await new Promise(r => setTimeout(r, 250))
    return true
  `)
  await shot(ui, 'live-add-store-env.png')
  await ui.eval(`document.querySelector('[data-test="store-create-dialog"] .ui-dialog__head .ui-icon-btn')?.click(); return true`)

  // 布局断言
  const layout = await ui.eval(`return {
    hasSidebar: !!document.querySelector('[data-test="sidebar"]'),
    tabstrip: document.querySelector('.chrome-tabstrip')?.getBoundingClientRect().height,
    toolbar: document.querySelector('.chrome-toolbar')?.getBoundingClientRect().height,
    tabs: document.querySelectorAll('.chrome-tab').length,
    appTabs: document.querySelectorAll('.chrome-app-tab').length,
    width: document.querySelector('[data-test="dashboard-browser-surface"]')?.getBoundingClientRect().width
  }`)
  console.log('LAYOUT', JSON.stringify(layout))
} catch (error) {
  console.error('CAPTURE_FAILED', error?.stack || error)
  console.error(appLog.slice(-2000))
  process.exitCode = 1
} finally {
  try { ui?.ws?.close() } catch { /* ignore */ }
  try { child.kill() } catch { /* ignore */ }
  server.close()
}

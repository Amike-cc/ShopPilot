/**
 * 底座工具验收：页面内查找 / 缩放 / 下载控制（2026-11-08）
 *
 * 为什么单独一条：这三项都是**交互行为**，单测只能证明纯函数算得对，
 * 证明不了「按下 Ctrl+F 真的出查找条」「暂停后再点继续真的还能跑」。
 *
 * 覆盖：
 *   1) 渲染层路径：Ctrl+F 打开查找条、输入即查、命中计数 1/3、下一个 → 2/3、Esc 关闭
 *   2) **真实用户路径**：CDP 向 guest <webview> 注入 Ctrl+F，经主进程 before-input-event
 *      转发后仍能打开查找条（props.active 守卫若挪错位置，本节会红）
 *   3) 缩放：按钮 + 快捷键各调一档、换 origin 导航后仍然套用（证明 dom-ready 重套生效，
 *      而不是靠 Chromium 自己的按 origin 记忆）、百分比点击复位、localStorage 按店持久化
 *   4) 下载：真实 HTTP 慢速下载 → 暂停（DB=已暂停）→ 继续 → 取消（DB=cancelled），
 *      以及未知 id 如实回 not-active、终态行不再显示控制按钮
 *
 * 前置：`node tools/acceptance/build-acceptance.mjs --dir` 产出的 release/win-unpacked
 *（或 SHOPILOT_ACCEPTANCE_SOURCE=1 走源码 Electron + 已 build 的 out/）。
 */
const { spawn, execFileSync } = require('child_process')
const path = require('path')
const fs = require('fs')
const os = require('os')
const http = require('http')
const { resolveApp, appArgs, childEnv } = require('./app-launch')
const { CdpClient, waitForMainWindow, createChecker, sleep } = require('./cdp-client')

const ROOT = path.resolve(__dirname, '../..')
const PORT = Number(process.env.SHOPILOT_BROWSER_TOOLS_CDP_PORT || 9394)
const SITE = Number(process.env.SHOPILOT_BROWSER_TOOLS_SITE_PORT || 9395)
const STORE_NAME = '底座工具验收'
const DOWNLOAD_BYTES = 8 * 1024 * 1024
const CHUNK_BYTES = 64 * 1024
const CHUNK_INTERVAL_MS = 120

const json = value => JSON.stringify(value)
const PAGE_HTML = `<!doctype html><html><head><meta charset="utf-8"><title>fixture</title></head>
<body><h1>alpha beta alpha gamma</h1><p>alpha 用于页面内查找的命中计数。</p><input id="keepalive-input" placeholder="keepalive" /></body></html>`

/** 慢速下载夹具：8MB / 64KB 每 120ms ≈ 15s，足够暂停-继续-取消。 */
function createFixture() {
  return http.createServer((req, res) => {
    const pathname = String(req.url || '/').split('?')[0]
    if (pathname === '/slow') {
      res.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Length': DOWNLOAD_BYTES,
        'Content-Disposition': 'attachment; filename="slow-fixture.bin"'
      })
      let sent = 0
      const timer = setInterval(() => {
        if (res.writableEnded || res.destroyed) { clearInterval(timer); return }
        if (sent >= DOWNLOAD_BYTES) { clearInterval(timer); res.end(); return }
        res.write(Buffer.alloc(CHUNK_BYTES, 0x61))
        sent += CHUNK_BYTES
      }, CHUNK_INTERVAL_MS)
      res.on('close', () => clearInterval(timer))
      return
    }
    // 导航夹具：second 用于验证前进/后退；reopen-me 用于关闭后恢复；
    // hang 只发响应头不结束，给"停止加载"留出稳定的可点窗口。
    if (pathname === '/second' || pathname === '/reopen-me') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      res.end(`<!doctype html><html><head><meta charset="utf-8"><title>${pathname.slice(1)}</title></head><body><h1>${pathname.slice(1)}</h1></body></html>`)
      return
    }
    if (pathname === '/hang') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      res.write('<!doctype html><html><head><meta charset="utf-8"><title>hang</title></head><body><h1>loading</h1>')
      return
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
    res.end(PAGE_HTML)
  })
}
async function main() {
  const userData = process.env.SHOPILOT_BROWSER_TOOLS_USER_DATA || path.join(os.tmpdir(), 'shopilot-browser-tools-' + Date.now())
  fs.mkdirSync(userData, { recursive: true })
  const acceptanceLog = path.join(userData, 'acceptance-app.log')

  const site = createFixture()
  // 不指定 host：127.0.0.1 与 localhost 都能访问，用来验证「换 origin 后缩放被重新套用」
  await new Promise(resolve => site.listen(SITE, resolve))

  const appInfo = resolveApp(ROOT)
  const child = spawn(appInfo.executable, appArgs(ROOT, appInfo, { port: PORT, userData }), {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: childEnv({
      NODE_ENV: 'production',
      ELECTRON_ENABLE_LOGGING: '1',
      SHOPILOT_DISABLE_CDP_FP: '1',
      SHOPILOT_ACCEPTANCE: '1'
    })
  })
  let appLog = ''
  child.stdout.on('data', chunk => { appLog += chunk.toString() })
  child.stderr.on('data', chunk => { appLog += chunk.toString() })

  const { check, summary } = createChecker()
  let ui = null
  let guest = null

  try {
    ui = await waitForMainWindow(PORT, { timeoutMs: 90000 })
    if (!ui) throw new Error('主窗口 CDP 未就绪')
    await sleep(900)

    const waitFor = async (body, { timeoutMs = 15000, intervalMs = 250, label = '' } = {}) => {
      const deadline = Date.now() + timeoutMs
      let last = null
      while (Date.now() < deadline) {
        try { last = await ui.eval(body) } catch { last = null }
        if (last) return last
        await sleep(intervalMs)
      }
      if (label) console.log(`[timeout] ${label} :: ${json(last)}`)
      return null
    }

    // ---------- 准备：店铺 + 走用户路径打开工作区 ----------
    const created = await ui.eval(`return await window.shopilot.store.create({ name: ${json(STORE_NAME)}, platform: '抖店', adminUrl: 'http://127.0.0.1:${SITE}/' })`)
    if (!created?.ok) throw new Error('创建店铺失败：' + json(created))
    const storeId = created.data.id

    const activated = await ui.eval(`
      const nav = [...document.querySelectorAll('.dashboard-nav-item')].find(el => (el.textContent || '').includes('店铺管理'))
      if (!nav) return { ok: false, why: 'no-nav' }
      nav.click()
      await new Promise(r => setTimeout(r, 700))
      const card = [...document.querySelectorAll('article.unified-store-card')].find(el => (el.textContent || '').includes(${json(STORE_NAME)}))
      if (!card) return { ok: false, why: 'no-card' }
      const open = [...card.querySelectorAll('button')].find(btn => (btn.textContent || '').includes('打开工作区'))
      if (!open) return { ok: false, why: 'no-open-button' }
      open.click()
      const deadline = Date.now() + 12000
      while (Date.now() < deadline) {
        // 应用页签会覆盖浏览器宿主；「打开工作区」必须真正退出应用页，
        // 同时视口有实际尺寸——只查宿主上的静态 active 类会把"没切过去"也判绿。
        const appHost = document.querySelector('[data-test="chrome-app-host"]')
        const viewport = document.querySelector('[data-test="dashboard-browser-viewport"]')
        const rect = viewport ? viewport.getBoundingClientRect() : null
        const activeTab = [...document.querySelectorAll('[data-test^="browser-tab-"]')].find(el => el.classList.contains('active'))
        if (!appHost && viewport && rect && rect.width > 0 && rect.height > 0 && activeTab) {
          return { ok: true, width: Math.round(rect.width), height: Math.round(rect.height) }
        }
        await new Promise(r => setTimeout(r, 220))
      }
      return { ok: false, why: 'browser-surface-not-visible' }
    `)
    check('走用户路径打开工作区（浏览器表面真的激活，页面内快捷键的前置条件）', activated?.ok === true, json(activated))

    const pageReady = await waitFor(`
      const el = document.querySelector('webview[data-store-id="${storeId}"]')
      if (!el) return null
      let factor = null
      try { factor = el.getZoomFactor() } catch { factor = null }
      const url = String(el.getURL() || '')
      // 刚 attach 时 getURL() 还是空串；URL 未落地前继续等，别把空 URL 当成“已挂载”
      return url ? { url, factor } : null
    `, { label: 'webview attach' })
    check('店铺页面已挂载为真实 webview', !!pageReady && pageReady.url.includes(`:${SITE}`), json(pageReady))
    // 查找/缩放都依赖页面已经加载完：URL 落地不等于 DOM 就绪，先等 isLoading 变 false
    await waitFor(`const el = document.querySelector('webview[data-store-id="${storeId}"]'); try { return el && el.isLoading && el.isLoading() ? null : { ok: true } } catch { return { ok: true } }`, { label: 'page loaded' })
    // guest 注册（did-attach → registerWebview → webviewEls 登记）比 DOM 就绪晚一个 IPC 往返；
    // 不等这一下，第一次 findInPage 会打在尚未登记的 webview 上，计数停在 0/0。
    await sleep(900)
    // 应用启动时客服监控窗可能把焦点抢走；先让主窗口回到前台，否则第一次 findInPage
    // 会因为没有焦点直接返回 0/0（真实用户会先点一下应用窗口）。
    await ui.send('Page.bringToFront').catch(() => undefined)
    try {
      // Page.bringToFront 只切 CDP target，不一定抢得过 Windows 前台锁：用 user32 真正激活主窗
      execFileSync('powershell', ['-NoProfile', '-Command', `
        Add-Type @"
        using System;
        using System.Runtime.InteropServices;
        public class ShopPilotWin { [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h); [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int n); }
"@
        $p = Get-Process electron -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowTitle -eq 'ShopPilot' } | Select-Object -First 1
        if ($p) { [ShopPilotWin]::ShowWindow($p.MainWindowHandle, 9) | Out-Null; [ShopPilotWin]::SetForegroundWindow($p.MainWindowHandle) | Out-Null }
      `], { timeout: 8000, windowsHide: true })
      await sleep(500)
    } catch { /* 前台激活失败不阻断：后续断言会如实暴露 */ }

    // ---------- 1) 查找：渲染层路径 ----------
    // 真实用户是先点一下店铺页面再 Ctrl+F；合成分发键不会给 guest 焦点，
    // 先点页面中心把焦点交给 guest（这也是 findInPage 生效的前提）。
    await ui.send('Page.bringToFront').catch(() => undefined)
    const viewCenter = await ui.eval(`
      const el = document.querySelector('webview[data-store-id="${storeId}"]')
      try { el?.focus() } catch {}
      const r = el?.getBoundingClientRect()
      return r ? { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) } : null
    `)
    if (viewCenter) {
      await ui.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: viewCenter.x, y: viewCenter.y, button: 'left', clickCount: 1 })
      await ui.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: viewCenter.x, y: viewCenter.y, button: 'left', clickCount: 1 })
      await sleep(400)
    }
    const openedByRenderer = await ui.eval(`
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', ctrlKey: true, bubbles: true }))
      await new Promise(r => setTimeout(r, 320))
      const input = document.querySelector('[data-test="browser-find-input"]')
      return { bar: !!document.querySelector('[data-test="browser-find-bar"]'), focused: document.activeElement === input }
    `)
    check('Ctrl+F 打开查找条并聚焦输入框', openedByRenderer.bar === true && openedByRenderer.focused === true, json(openedByRenderer))

    const typed = await ui.eval(`
      const input = document.querySelector('[data-test="browser-find-input"]')
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
      // 模拟真实输入：逐字输入。一次性的合成 input 可能落在 guest 尚未可查的窗口里，
      // 真实用户不会只敲一帧就停手。
      setter.call(input, 'alph')
      input.dispatchEvent(new Event('input', { bubbles: true }))
      await new Promise(r => setTimeout(r, 120))
      setter.call(input, 'alpha')
      input.dispatchEvent(new Event('input', { bubbles: true }))
      const deadline = Date.now() + 5000
      while (Date.now() < deadline) {
        const text = document.querySelector('[data-test="browser-find-count"]')?.textContent?.trim() || ''
        if (/^\\d+\\/\\d+$/.test(text) && !text.startsWith('0/')) return { count: text }
        await new Promise(r => setTimeout(r, 150))
      }
      return { count: document.querySelector('[data-test="browser-find-count"]')?.textContent?.trim() || null }
    `)
    // 起始命中序号由 Electron/选择位置决定（可能是 1/3 也可能是 3/3），
    // 断言只钉住"找到了 3 处、且下一步能切换"，不把起始序号写死。
    check('输入 alpha 后找到 3 处命中', /^[1-3]\/3$/.test(String(typed?.count || '')), json(typed))

    const nextHit = await ui.eval(`
      document.querySelectorAll('[data-test="browser-find-bar"] button')[1].click()
      await new Promise(r => setTimeout(r, 400))
      return { count: document.querySelector('[data-test="browser-find-count"]')?.textContent?.trim() || null }
    `)
    check('点「下一个」切换到另一处命中', /^[1-3]\/3$/.test(String(nextHit?.count || '')) && nextHit?.count !== typed?.count, json({ typed: typed?.count, next: nextHit?.count }))

    const closed = await ui.eval(`
      const input = document.querySelector('[data-test="browser-find-input"]')
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      await new Promise(r => setTimeout(r, 250))
      return { bar: !!document.querySelector('[data-test="browser-find-bar"]') }
    `)
    check('Esc 关闭查找条', closed?.bar === false, json(closed))

    // ---------- 2) 查找：真实用户路径（焦点在 guest 里）----------
    const targets = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json()
    const guestTarget = targets.find(item => item.type === 'webview' && String(item.url || '').includes(`:${SITE}`))
    if (!guestTarget) throw new Error('未找到 guest CDP target：' + json(targets.map(item => ({ type: item.type, url: String(item.url || '').slice(0, 60) }))))
    guest = new CdpClient(guestTarget.webSocketDebuggerUrl)
    await guest.ready
    await guest.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', modifiers: 2, key: 'f', code: 'KeyF', windowsVirtualKeyCode: 70, nativeVirtualKeyCode: 70 })
    await guest.send('Input.dispatchKeyEvent', { type: 'keyUp', modifiers: 2, key: 'f', code: 'KeyF', windowsVirtualKeyCode: 70, nativeVirtualKeyCode: 70 })
    await sleep(500)
    const openedByGuest = await ui.eval(`return { bar: !!document.querySelector('[data-test="browser-find-bar"]') }`)
    check('焦点在店铺页面里按 Ctrl+F 也能打开（主进程转发链路）', openedByGuest?.bar === true, json(openedByGuest))

    await ui.eval(`
      const input = document.querySelector('[data-test="browser-find-input"]')
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      await new Promise(r => setTimeout(r, 200))
      return true
    `)

    // ---------- 2.5) 核心导航：前进/后退状态、停止加载、恢复关闭的标签 ----------
    const navProbe = `
      const el = document.querySelector('webview[data-store-id="${storeId}"]')
      return {
        url: String(el?.getURL?.() || ''),
        backDisabled: Boolean(document.querySelector('[data-test="browser-back"]')?.disabled),
        forwardDisabled: Boolean(document.querySelector('[data-test="browser-forward"]')?.disabled),
        reload: Boolean(document.querySelector('[data-test="browser-reload"]')),
        stop: Boolean(document.querySelector('[data-test="browser-stop"]'))
      }
    `
    await guest.eval(`location.href = 'http://127.0.0.1:${SITE}/second'; return true`)
    const secondReady = await waitFor(`if (!String(document.querySelector('webview[data-store-id="${storeId}"]')?.getURL?.() || '').includes('/second')) return null; ${navProbe}`, { label: 'navigate second' })
    check('店铺页内导航到第二页', Boolean(secondReady?.url.includes('/second')), json(secondReady))
    check('有历史后「后退」可用、在最新页「前进」置灰、刷新按钮可见',
      secondReady && !secondReady.backDisabled && secondReady.forwardDisabled && secondReady.reload && !secondReady.stop,
      json(secondReady))

    await ui.eval(`document.querySelector('[data-test="browser-back"]').click(); return true`)
    const afterBack = await waitFor(`if (String(document.querySelector('webview[data-store-id="${storeId}"]')?.getURL?.() || '').includes('/second')) return null; ${navProbe}`, { label: 'go back' })
    check('后退回到上一页，「前进」随即可用', afterBack && !afterBack.forwardDisabled, json(afterBack))

    await ui.eval(`document.querySelector('[data-test="browser-forward"]').click(); return true`)
    const afterForward = await waitFor(`const el = document.querySelector('webview[data-store-id="${storeId}"]'); return String(el?.getURL?.() || '').includes('/second') ? { ok: true } : null`, { label: 'go forward' })
    check('前进回到第二页', Boolean(afterForward?.ok), json(afterForward))

    // 新标签 → 地址栏导航 → 关闭 → Ctrl+Shift+T 恢复
    const beforeTabs = await ui.eval(`return document.querySelectorAll('[data-test^="browser-tab-"]').length`)
    await ui.eval(`document.querySelector('[data-test="browser-new-store-tab"]').click(); await new Promise(r => setTimeout(r, 700)); return true`)
    const newTabReady = await waitFor(`return document.querySelectorAll('[data-test^="browser-tab-"]').length === ${beforeTabs + 1} ? { ok: true } : null`, { label: 'new tab' })
    check('新标签页按钮打开第二个标签', Boolean(newTabReady?.ok))

    const navigatedByAddress = await ui.eval(`
      const input = document.querySelector('[data-test="browser-url-input"]')
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
      setter.call(input, 'http://127.0.0.1:${SITE}/reopen-me')
      input.dispatchEvent(new Event('input', { bubbles: true }))
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
      await new Promise(r => setTimeout(r, 1400))
      const active = [...document.querySelectorAll('webview')].find(el => el.classList.contains('active'))
      return { url: String(active?.getURL?.() || '') }
    `)
    check('地址栏输入网址可直接导航新标签', navigatedByAddress.url.includes('/reopen-me'), json(navigatedByAddress))

    await ui.eval(`
      const tab = [...document.querySelectorAll('[data-test^="browser-tab-"]')].find(el => el.classList.contains('active'))
      tab?.querySelector('.browser-tab-close')?.click()
      await new Promise(r => setTimeout(r, 700))
      return true
    `)
    const closedAgain = await waitFor(`return document.querySelectorAll('[data-test^="browser-tab-"]').length === ${beforeTabs} ? { ok: true } : null`, { label: 'close new tab' })
    check('关闭刚打开的标签页', Boolean(closedAgain?.ok))

    await ui.eval(`
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 't', ctrlKey: true, shiftKey: true, bubbles: true }))
      await new Promise(r => setTimeout(r, 1200))
      return true
    `)
    const reopened = await waitFor(`
      const tabs = document.querySelectorAll('[data-test^="browser-tab-"]')
      const active = [...document.querySelectorAll('webview')].find(el => el.classList.contains('active'))
      const url = String(active?.getURL?.() || '')
      return tabs.length === ${beforeTabs + 1} && url.includes('/reopen-me') ? { count: tabs.length, url } : null
    `, { label: 'reopen tab' })
    check('Ctrl+Shift+T 恢复最近关闭的标签页并回到原网址', Boolean(reopened), json(reopened))

    // 「所有标签页」入口：标签多时仍能搜索/切换，不依赖横向滚轮找隐藏页签
    const tabList = await ui.eval(`
      document.querySelector('[data-test="tabs-list-open"]')?.click()
      await new Promise(r => setTimeout(r, 250))
      const open = !!document.querySelector('[data-test="tab-list-popover"]')
      const rowsBefore = document.querySelectorAll('[data-test^="tab-list-item-"]').length
      const input = document.querySelector('[data-test="tab-list-search"]')
      const focused = document.activeElement === input
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
      setter.call(input, 'reopen-me')
      input.dispatchEvent(new Event('input', { bubbles: true }))
      await new Promise(r => setTimeout(r, 250))
      const rows = [...document.querySelectorAll('[data-test^="tab-list-item-"]')]
      const filtered = rows.length
      rows[0]?.click()
      await new Promise(r => setTimeout(r, 900))
      const active = [...document.querySelectorAll('webview')].find(el => el.classList.contains('active'))
      return { open, focused, rowsBefore, filtered, closed: !document.querySelector('[data-test="tab-list-popover"]'), url: String(active?.getURL?.() || '') }
    `)
    check('「所有标签页」列表可搜索并切换到目标页签',
      tabList.open && tabList.focused && tabList.rowsBefore >= 2 && tabList.filtered === 1 && tabList.closed && tabList.url.includes('/reopen-me'),
      json(tabList))

    // 停止加载：/hang 不结束响应，停止按钮应稳定出现且可点
    const stopShown = await ui.eval(`
      const input = document.querySelector('[data-test="browser-url-input"]')
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
      setter.call(input, 'http://127.0.0.1:${SITE}/hang')
      input.dispatchEvent(new Event('input', { bubbles: true }))
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
      const deadline = Date.now() + 8000
      while (Date.now() < deadline) {
        if (document.querySelector('[data-test="browser-stop"]')) return { ok: true }
        await new Promise(r => setTimeout(r, 150))
      }
      return { ok: false }
    `)
    check('页面加载中刷新按钮变成「停止加载」', Boolean(stopShown?.ok), json(stopShown))
    const stopped = await ui.eval(`
      document.querySelector('[data-test="browser-stop"]')?.click()
      const deadline = Date.now() + 8000
      while (Date.now() < deadline) {
        if (document.querySelector('[data-test="browser-reload"]')) return { ok: true }
        await new Promise(r => setTimeout(r, 150))
      }
      return { ok: false }
    `)
    check('点停止后立刻结束加载，按钮恢复为刷新', Boolean(stopped?.ok), json(stopped))

    // 回到普通页面，避免影响后面的下载夹具
    await ui.eval(`
      const input = document.querySelector('[data-test="browser-url-input"]')
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
      setter.call(input, 'http://127.0.0.1:${SITE}/')
      input.dispatchEvent(new Event('input', { bubbles: true }))
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
      await new Promise(r => setTimeout(r, 800))
      return true
    `)
    // 收尾：关掉本轮新增的标签并让原标签回到根页，后面的缩放/下载断言只面对一个 webview
    await ui.eval(`
      const tab = [...document.querySelectorAll('[data-test^="browser-tab-"]')].find(el => el.classList.contains('active'))
      tab?.querySelector('.browser-tab-close')?.click()
      await new Promise(r => setTimeout(r, 700))
      const input = document.querySelector('[data-test="browser-url-input"]')
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
      setter.call(input, 'http://127.0.0.1:${SITE}/')
      input.dispatchEvent(new Event('input', { bubbles: true }))
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
      await new Promise(r => setTimeout(r, 900))
      return true
    `)
    const backToSingle = await waitFor(`
      const tabs = document.querySelectorAll('[data-test^="browser-tab-"]')
      const el = document.querySelector('webview[data-store-id="${storeId}"]')
      return tabs.length === ${beforeTabs} && el && !String(el.getURL?.() || '').includes('/second') ? { count: tabs.length, url: String(el.getURL?.() || '') } : null
    `, { label: 'restore single tab' })
    check('恢复测试收尾：回到单标签原页', Boolean(backToSingle), json(backToSingle))

    // 标签溢出：+ / 全部标签入口不能被挤出视口；激活靠后的标签要自动滚入视野
    const overflowTabs = await ui.eval(`
      const storeId = ${JSON.stringify(storeId)}
      const created = []
      for (let i = 0; i < 26; i++) {
        const r = await window.shopilot.browser.tab.create(storeId, 'http://127.0.0.1:${SITE}/?overflow=' + i, { activate: false })
        if (r.ok) created.push(r.data.tabId)
      }
      await new Promise(r => setTimeout(r, 900))
      const scroller = document.querySelector('.chrome-tab-scroll')
      const add = document.querySelector('[data-test="browser-new-tab"]')
      const addRect = add?.getBoundingClientRect()
      const scrollerRect = scroller?.getBoundingClientRect()
      const overflowed = !!scroller && scroller.scrollWidth > scroller.clientWidth + 1
      const lastId = created[created.length - 1]
      await window.shopilot.browser.tab.activate(storeId, lastId)
      await new Promise(r => setTimeout(r, 500))
      const activeEl = document.querySelector('.dashboard-browser-tab.active')
      const activeRect = activeEl?.getBoundingClientRect()
      const activeVisible = !!activeRect && !!scrollerRect &&
        activeRect.left >= scrollerRect.left - 1 && activeRect.right <= scrollerRect.right + 1
      document.querySelector('[data-test="tabs-list-open"]')?.click()
      await new Promise(r => setTimeout(r, 250))
      const listRows = document.querySelectorAll('[data-test^="tab-list-item-"]').length
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      await new Promise(r => setTimeout(r, 150))
      const ids = [...document.querySelectorAll('[data-test^="browser-tab-"]')].map(el => el.dataset.tabId)
      const keep = ids[0]
      const closeResult = await window.shopilot.browser.tab.closeMany({ storeId, mode: 'ids', tabIds: ids.slice(1), includePinned: true })
      const closeDeadline = Date.now() + 8000
      while (Date.now() < closeDeadline && document.querySelectorAll('[data-test^="browser-tab-"]').length > 1) {
        await new Promise(r => setTimeout(r, 150))
      }
      await window.shopilot.browser.tab.activate(storeId, keep)
      await new Promise(r => setTimeout(r, 700))
      return {
        created: created.length,
        overflowed,
        addVisible: !!addRect && addRect.width > 0 && addRect.right <= innerWidth,
        activeVisible,
        listRows,
        closeOk: closeResult.ok === true,
        closeError: closeResult.error?.message || '',
        remaining: document.querySelectorAll('[data-test^="browser-tab-"]').length
      }
    `)
    check('标签溢出时 + 仍在视口内、活动标签自动滚入、全部标签列表可用',
      overflowTabs.created === 26 && overflowTabs.overflowed && overflowTabs.addVisible &&
        overflowTabs.activeVisible && overflowTabs.listRows >= 26 && overflowTabs.closeOk && overflowTabs.remaining === 1,
      json(overflowTabs))

    // ---------- 标签页保活：切走再切回，页面状态不能丢 ----------
    const rootTarget = (await (await fetch(`http://127.0.0.1:${PORT}/json`)).json())
      .find(item => item.type === 'webview' && String(item.url || '').includes(`:${SITE}/`) && !/second|reopen-me|hang/.test(String(item.url || '')))
    if (!rootTarget) throw new Error('保活用例找不到根页 guest target')
    const rootGuest = new CdpClient(rootTarget.webSocketDebuggerUrl)
    await rootGuest.ready
    const seeded = await rootGuest.eval(`
      const input = document.getElementById('keepalive-input')
      input.value = 'keep-me'
      window.__keepAliveMarker = 'alive-' + Math.random().toString(36).slice(2)
      return { value: input.value, marker: window.__keepAliveMarker }
    `)
    check('在原标签写入输入内容与运行时标记', seeded.value === 'keep-me' && String(seeded.marker).startsWith('alive-'), json(seeded))

    // 新标签走地址栏到第二页，再切回原标签
    await ui.eval(`document.querySelector('[data-test="browser-new-store-tab"]').click(); await new Promise(r => setTimeout(r, 600)); return true`)
    await ui.eval(`
      const input = document.querySelector('[data-test="browser-url-input"]')
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
      setter.call(input, 'http://127.0.0.1:${SITE}/second')
      input.dispatchEvent(new Event('input', { bubbles: true }))
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
      await new Promise(r => setTimeout(r, 1000))
      return true
    `)
    await ui.eval(`document.querySelector('[data-test="browser-tab-0"]')?.click(); await new Promise(r => setTimeout(r, 900)); return true`)
    let kept = null
    try {
      kept = await rootGuest.eval(`
        return {
          value: document.getElementById('keepalive-input')?.value || '',
          marker: window.__keepAliveMarker || '',
          url: location.href
        }
      `, 8000)
    } catch (error) {
      kept = { error: String(error?.message || error) }
    }
    const activeUrl = await ui.eval(`
      const active = [...document.querySelectorAll('webview')].find(el => el.classList.contains('active'))
      return String(active?.getURL?.() || '')
    `)
    check('切走标签再切回：输入内容与运行时标记仍在（标签保活生效，没有重新加载）',
      kept && kept.value === 'keep-me' && String(kept.marker).startsWith('alive-') && kept.url.includes(`:${SITE}/`),
      json(kept))
    check('切回后活动 webview 就是原标签页', Boolean(kept?.url) && kept.url === activeUrl, json({ kept, activeUrl }))

    // 收尾：关掉新标签，恢复单标签，rootGuest 断开（缩放用例会按当前 target 重连）
    await ui.eval(`
      const tabs = [...document.querySelectorAll('[data-test^="browser-tab-"]')]
      tabs[1]?.querySelector('.browser-tab-close')?.click()
      await new Promise(r => setTimeout(r, 700))
      return true
    `)
    const singleAgain = await waitFor(`return document.querySelectorAll('[data-test^="browser-tab-"]').length === ${beforeTabs} ? { ok: true } : null`, { label: 'keepalive cleanup' })
    check('保活用例收尾：回到单标签', Boolean(singleAgain?.ok))
    rootGuest.close()

    // ---------- 3) 缩放已移除 ----------
    // 真实按键必须送进 guest：渲染层 window.dispatchEvent 不会经过主进程
    // before-input-event，旧写法无论快捷键是否被吞都能"通过"（假阳性）。
    const guestTargetsNow = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json()
    const guestTargetNow = guestTargetsNow.find(item => item.type === 'webview' && String(item.url || '').includes(`:${SITE}`))
    if (!guestTargetNow) throw new Error('缩放用例找不到 guest target')
    guest = new CdpClient(guestTargetNow.webSocketDebuggerUrl)
    await guest.ready
    await guest.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', modifiers: 2, key: '=', code: 'Equal', windowsVirtualKeyCode: 187, nativeVirtualKeyCode: 187 })
    await guest.send('Input.dispatchKeyEvent', { type: 'keyUp', modifiers: 2, key: '=', code: 'Equal', windowsVirtualKeyCode: 187, nativeVirtualKeyCode: 187 })
    await guest.send('Input.dispatchMouseEvent', { type: 'mouseWheel', modifiers: 2, x: 200, y: 160, deltaX: 0, deltaY: -160 })
    await sleep(600)
    const noZoom = await ui.eval(`
      const el = document.querySelector('webview[data-store-id="${storeId}"]')
      return {
        controls: document.querySelectorAll('[data-test="browser-zoom"], [data-test="browser-zoom-value"], [aria-label="放大页面"], [aria-label="缩小页面"]').length,
        factor: (() => { try { return el.getZoomFactor() } catch { return null } })()
      }
    `)
    guest.close()
    check('网页缩放功能已移除（无控件，由 guest 内真实 Ctrl+= / Ctrl+滚轮 注入后仍为 100%）',
      noZoom.controls === 0 && Math.abs(Number(noZoom.factor) - 1) < 0.001,
      json(noZoom))

    // ---------- 4) 下载控制 ----------
    const triggered = await ui.eval(`
      const el = document.querySelector('webview[data-store-id="${storeId}"]')
      await el.executeJavaScript(\`(() => {
        const a = document.createElement('a')
        a.href = '/slow'
        a.download = 'slow-fixture.bin'
        document.body.appendChild(a)
        a.click()
        a.remove()
        return true
      })()\`)
      return { ok: true }
    `)
    check('在页面里触发一次慢速下载', triggered?.ok === true, json(triggered))

    const progressing = await waitFor(`
      const res = await window.shopilot.download.list(${json(storeId)}, 10)
      if (!res.ok) return null
      const row = res.data.find(item => item.state === 'progressing' || item.state === 'in_progress')
      return row ? { id: row.id, state: row.state } : null
    `, { timeoutMs: 15000, label: 'download start' })
    check('下载进入进行中状态', !!progressing, json(progressing))

    const panel = await ui.eval(`
      // Chrome 风格：点击工具栏下载图标打开浮动下载面板
      document.querySelector('[data-test="chrome-downloads"]')?.click()
      const deadline = Date.now() + 6000
      while (Date.now() < deadline) {
        if (document.querySelector('[data-test="chrome-download-bubble"] [data-test="download-pause-resume"]')) return { open: true }
        await new Promise(r => setTimeout(r, 200))
      }
      return { open: false }
    `)
    check('下载浮层出现「暂停/取消」控制按钮', panel?.open === true, json(panel))

    const paused = await ui.eval(`
      document.querySelector('[data-test="download-pause-resume"]').click()
      const deadline = Date.now() + 6000
      let last = { state: null, text: false }
      while (Date.now() < deadline) {
        const res = await window.shopilot.download.list(${json(storeId)}, 10)
        const row = res.ok ? res.data[0] : null
        const label = [...document.querySelectorAll('.cdb-item')].map(el => el.textContent || '').join(' ')
        last = { state: row ? row.state : null, text: /已暂停/.test(label) }
        // DB 与界面都到位才算 PASS：只等 DB 会在 refreshDownloads 重渲染前读到旧文案
        if (last.state === 'paused' && last.text) return last
        await new Promise(r => setTimeout(r, 200))
      }
      return last
    `)
    check('暂停后 DB 状态为 paused，行文案为「已暂停」', paused?.state === 'paused' && paused?.text === true, json(paused))

    const resumed = await ui.eval(`
      document.querySelector('[data-test="download-pause-resume"]').click()
      const deadline = Date.now() + 6000
      while (Date.now() < deadline) {
        const res = await window.shopilot.download.list(${json(storeId)}, 10)
        const row = res.ok ? res.data[0] : null
        if (row && row.state !== 'paused') return { state: row.state }
        await new Promise(r => setTimeout(r, 150))
      }
      return { state: null }
    `)
    check('继续后离开 paused（回到进行中）', resumed?.state === 'progressing' || resumed?.state === 'in_progress' || resumed?.state === 'completed', json(resumed))

    const cancelled = await ui.eval(`
      document.querySelector('[data-test="download-cancel"]')?.click()
      const deadline = Date.now() + 6000
      let last = { state: null, controls: -1 }
      while (Date.now() < deadline) {
        const res = await window.shopilot.download.list(${json(storeId)}, 10)
        const row = res.ok ? res.data[0] : null
        last = { state: row ? row.state : null, controls: document.querySelectorAll('[data-test="download-pause-resume"]').length }
        if (last.state === 'cancelled' && last.controls === 0) return last
        await new Promise(r => setTimeout(r, 200))
      }
      return last
    `)
    check('取消后 DB 状态为 cancelled，终态行不再显示控制按钮',
      cancelled?.state === 'cancelled' && cancelled?.controls === 0, json(cancelled))

    const unknown = await ui.eval(`
      const res = await window.shopilot.download.pause('download_not_exists')
      return { ok: res.ok, inner: res.data || null }
    `)
    check('对不存在的下载如实回 not-active（不伪造成功）',
      unknown?.ok === true && unknown?.inner?.result === 'not-active' && unknown?.inner?.ok === false,
      json(unknown))
  } finally {
    try { guest?.close() } catch { /* ignore */ }
    try { ui?.close() } catch { /* ignore */ }
    try { child.kill('SIGTERM') } catch { /* ignore */ }
    await sleep(900)
    if (child.exitCode === null && child.signalCode === null) {
      try { execFileSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }) } catch { /* 已退出 */ }
      await sleep(400)
    }
    try { fs.writeFileSync(acceptanceLog, appLog, 'utf8') } catch { /* ignore */ }
    try { site.close() } catch { /* ignore */ }
  }

  const ok = summary('底座工具验收')
  if (!ok) {
    console.log('--- 应用日志（error/download/find/zoom）---')
    console.log(appLog.split('\n').filter(line => /error|download|find|zoom|crash/i.test(line)).slice(-25).join('\n'))
    process.exit(1)
  }
}

main().catch(error => { console.error('BROWSER_TOOLS_VERIFY_CRASH', error); process.exit(2) })

/**
 * 浏览器扩展（本地解包）端到端验收 —— 2026-10-17
 *
 * 前置：临时 userData 里预置两个扩展目录（扩展管理器的管理目录）：
 *   ext_fix00001  合法 fixture（content script 给页面打 data-shopilot-fixture）
 *   ext_bad00001  非法清单（申请 nativeMessaging）→ 必须显示 invalid，且不加载
 *
 * 覆盖：
 *   1) 总开关关闭时扩展不加载；列表能识别合法/非法清单
 *   2) 开启 + 启用后，店铺页面出现 fixture 标记
 *   3) 加载扩展后指纹档案仍 verified（UA/语言/时区/屏幕）
 *   4) 停用 → 已开页面重载 → 标记消失；重新启用 → 恢复
 *   5) 总开关关闭 → 所有已加载扩展卸载、标记消失
 *   6) 非法扩展删除 → 管理目录被清理、列表回到 1 条
 */
const { spawn, execFileSync } = require('child_process')
const path = require('path')
const fs = require('fs')
const os = require('os')
const http = require('http')
const { resolveApp, appArgs, childEnv } = require('./app-launch')

const ROOT = path.resolve(__dirname, '../..')
const PORT = Number(process.env.SHOPILOT_EXTENSION_CDP_PORT || 9370)
const SITE = Number(process.env.SHOPILOT_EXTENSION_SITE_PORT || 9371)
const sleep = ms => new Promise(r => setTimeout(r, ms))

class CDP {
  constructor(url) {
    this.ws = new WebSocket(url)
    this.id = 0
    this.pending = new Map()
    this.ready = new Promise((resolve, reject) => { this.ws.onopen = () => resolve(); this.ws.onerror = reject })
    this.ws.onmessage = event => {
      const msg = JSON.parse(event.data)
      if (!msg.id || !this.pending.has(msg.id)) return
      const pending = this.pending.get(msg.id)
      this.pending.delete(msg.id)
      msg.error ? pending.reject(new Error(msg.error.message)) : pending.resolve(msg.result)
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
    if (result.timeout) throw new Error(`页面求值超时：${String(body).replace(/\s+/g, ' ').slice(0, 100)}`)
    if (result.exceptionDetails) throw new Error('页面异常：' + (result.exceptionDetails.exception?.description || result.exceptionDetails.text))
    return result.result.value
  }
  close() { try { this.ws.close() } catch { /* ignore */ } }
}

const checks = []
function check(name, pass, detail = '') {
  checks.push({ name, pass: !!pass, detail })
  console.log(`${pass ? 'PASS' : 'FAIL'} - ${name}${detail ? ' :: ' + detail : ''}`)
}

async function targets() {
  return (await fetch(`http://127.0.0.1:${PORT}/json`)).json()
}

async function findStorePage(urlPart = '', timeoutMs = 20000) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    const list = await targets().catch(() => [])
    const target = list.find(item => item.webSocketDebuggerUrl &&
      item.url.includes(`127.0.0.1:${SITE}`) && (!urlPart || item.url.includes(urlPart)))
    if (target) {
      const page = new CDP(target.webSocketDebuggerUrl)
      await page.ready
      return page
    }
    await sleep(500)
  }
  return null
}

function copyFileTree(source, target) {
  fs.mkdirSync(target, { recursive: true })
  for (const name of fs.readdirSync(source)) {
    const src = path.join(source, name)
    if (fs.statSync(src).isDirectory()) copyFileTree(src, path.join(target, name))
    else fs.copyFileSync(src, path.join(target, name))
  }
}

async function main() {
  const userData = path.join(os.tmpdir(), 'shopilot-extensions-' + Date.now())
  const extRoot = path.join(userData, 'extensions')
  fs.mkdirSync(extRoot, { recursive: true })
  copyFileTree(path.join(ROOT, 'tests/fixtures/extensions/dom-marker'), path.join(extRoot, 'ext_fix00001'))
  fs.mkdirSync(path.join(extRoot, 'ext_bad00001'), { recursive: true })
  fs.writeFileSync(path.join(extRoot, 'ext_bad00001', 'manifest.json'), JSON.stringify({
    manifest_version: 3,
    name: 'Bad Fixture',
    version: '1.0.0',
    permissions: ['nativeMessaging']
  }))
  // 清单能过本应用校验，但 Chromium 加载时找不到 service worker，用来验证 load_failed 的逐店标记。
  fs.mkdirSync(path.join(extRoot, 'ext_fail0001'), { recursive: true })
  fs.writeFileSync(path.join(extRoot, 'ext_fail0001', 'manifest.json'), JSON.stringify({
    manifest_version: 3,
    name: 'Broken Worker Fixture',
    version: '1.0.0',
    permissions: [],
    background: { service_worker: 'missing-worker.js' }
  }))

  const site = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
    res.end('<!doctype html><html><body><h1>extension fixture</h1></body></html>')
  })
  await new Promise(resolve => site.listen(SITE, '127.0.0.1', resolve))

  const appInfo = resolveApp(ROOT)
  const child = spawn(appInfo.executable, appArgs(ROOT, appInfo, { port: PORT, userData }), {
    stdio: ['ignore', 'pipe', 'pipe'],
    // childEnv 会剥掉宿主继承来的 ELECTRON_RUN_AS_NODE：否则被测 exe 退化成纯 Node，
    // 把 --remote-debugging-port 当非法选项退出，表现成「CDP 未就绪」（本轮实测踩过）
    env: childEnv({
      NODE_ENV: 'production', ELECTRON_ENABLE_LOGGING: '1',
      SHOPILOT_DISABLE_CDP_FP: '1', SHOPILOT_ACCEPTANCE: '1',
      // 打包版无法驱动原生目录选择框：只在验收态用它指定源目录
      SHOPILOT_TEST_EXTENSION_IMPORT_DIR: path.join(ROOT, 'docs/extension-template')
    })
  })
  let appLog = ''
  child.stdout.on('data', d => { appLog += d.toString() })
  child.stderr.on('data', d => { appLog += d.toString() })

  let ui = null
  let page = null
  try {
    for (let i = 0; i < 120; i++) {
      try {
        const list = await targets()
        const target = list.find(item => item.type === 'page' && item.url.includes('index.html'))
        if (target) { ui = new CDP(target.webSocketDebuggerUrl); await ui.ready; break }
      } catch { /* retry */ }
      await sleep(500)
    }
    if (!ui) throw new Error('主窗口 CDP 未就绪')
    await sleep(800)

    const list0 = await ui.eval(`return await window.shopilot.extensions.list()`)
    const items0 = list0.ok ? list0.data.items : []
    const good0 = items0.find(item => item.id === 'ext_fix00001')
    const bad0 = items0.find(item => item.id === 'ext_bad00001')
    check('列表识别合法/非法扩展（默认总开关关闭）',
      list0.ok === true && list0.data.master === false && !!good0 && good0.status === 'disabled' &&
        !!bad0 && bad0.status === 'invalid' && /nativeMessaging/.test(bad0.loadError || ''),
      JSON.stringify({ master: list0.data?.master, good: good0?.status, bad: bad0?.status, badError: bad0?.loadError }))

    const master = await ui.eval(`return await window.shopilot.extensions.setMaster(true)`)
    check('开启总开关', master.ok === true && master.data.master === true)
    const enabled = await ui.eval(`return await window.shopilot.extensions.setEnabled('ext_fix00001', true)`)
    const goodEnabled = enabled.ok ? enabled.data.items.find(item => item.id === 'ext_fix00001') : null
    check('启用合法扩展（状态 enabled，非法扩展仍 invalid）',
      enabled.ok === true && goodEnabled?.enabled === true && goodEnabled?.status === 'enabled' &&
        enabled.data.items.find(item => item.id === 'ext_bad00001')?.status === 'invalid',
      JSON.stringify({ good: goodEnabled?.status, bad: enabled.data?.items?.find(i => i.id === 'ext_bad00001')?.status }))

    const extensionMenu = await ui.eval(`
      document.querySelector('[data-test="chrome-extensions-btn"]')?.click()
      await new Promise(r => setTimeout(r, 500))
      return {
        open: !!document.querySelector('[data-test="chrome-extensions-menu"]'),
        rows: document.querySelectorAll('[data-test^="chrome-extension-row-"]').length,
        manage: !!document.querySelector('[data-test="chrome-extensions-manage"]'),
        importLocal: !!document.querySelector('[data-test="chrome-extensions-import"]')
      }
    `)
    check('Chrome 工具栏扩展菜单列出已装扩展并可管理/加载本地扩展',
      extensionMenu.open && extensionMenu.rows >= 2 && extensionMenu.manage && extensionMenu.importLocal,
      JSON.stringify(extensionMenu))

    // 总开关关闭时菜单只提供显式「开启」按钮，扩展行必须禁用；点行不能偷偷把总开关打开。
    const menuMasterOff = await ui.eval(`
      await window.shopilot.extensions.setMaster(false)
      const button = document.querySelector('[data-test="chrome-extensions-btn"]')
      button?.click()
      await new Promise(r => setTimeout(r, 150))
      button?.click()
      await new Promise(r => setTimeout(r, 500))
      const rows = [...document.querySelectorAll('[data-test^="chrome-extension-row-"]')]
      return {
        open: !!document.querySelector('[data-test="chrome-extensions-menu"]'),
        masterButton: !!document.querySelector('[data-test="chrome-extensions-enable-master"]'),
        rows: rows.length,
        allDisabled: rows.length > 0 && rows.every(row => row.disabled === true),
        note: document.querySelector('[data-test="chrome-extensions-menu"]')?.innerText || ''
      }
    `)
    check('总开关关闭时菜单扩展行禁用并给出显式开启入口',
      menuMasterOff.open && menuMasterOff.masterButton && menuMasterOff.rows >= 2 &&
        menuMasterOff.allDisabled && /总开关已关闭/.test(menuMasterOff.note),
      JSON.stringify(menuMasterOff))

    const menuMasterOn = await ui.eval(`
      document.querySelector('[data-test="chrome-extensions-enable-master"]')?.click()
      await new Promise(r => setTimeout(r, 800))
      const list = await window.shopilot.extensions.list()
      return {
        master: list.ok ? list.data.master : null,
        buttonGone: !document.querySelector('[data-test="chrome-extensions-enable-master"]'),
        goodEnabled: document.querySelector('[data-test="chrome-extension-row-ext_fix00001"]')?.disabled === false,
        badStillDisabled: document.querySelector('[data-test="chrome-extension-row-ext_bad00001"]')?.disabled === true
      }
    `)
    check('显式开启总开关后合法扩展恢复可操作（非法扩展仍禁用）',
      menuMasterOn.master === true && menuMasterOn.buttonGone && menuMasterOn.goodEnabled && menuMasterOn.badStillDisabled,
      JSON.stringify(menuMasterOn))
    await ui.eval(`document.querySelector('[data-test="chrome-extensions-btn"]')?.click(); await new Promise(r => setTimeout(r, 200)); return true`)

    const extensionPage = await ui.eval(`
      document.querySelector('[data-test="chrome-extensions-manage"]')?.click()
      await new Promise(r => setTimeout(r, 900))
      return {
        page: !!document.querySelector('[data-test="unified-extensions-page"]'),
        tab: !!document.querySelector('[data-test="chrome-app-tab-extensions"]'),
        importLocal: !!document.querySelector('[data-test="extensions-local-import"]'),
        rows: document.querySelectorAll('[data-test^="apps-plugin-row-"]').length
      }
    `)
    check('「管理扩展程序」打开内部页签（含本地加载入口与已装列表）',
      extensionPage.page && extensionPage.tab && extensionPage.importLocal && extensionPage.rows >= 1,
      JSON.stringify(extensionPage))

    const permissionUi = await ui.eval(`
      const row = document.querySelector('[data-test="apps-plugin-row-ext_fix00001"]')
      return { text: row?.innerText || '' }
    `)
    check('扩展页展示内容脚本可访问的站点范围（不只能力权限）',
      /站点：/.test(permissionUi.text) && /127\.0\.0\.1/.test(permissionUi.text),
      JSON.stringify(permissionUi))
    check('扩展页区分必选/可选权限，并提示可改请求头',
      /可选：tabs/.test(permissionUi.text) &&
        /可选站点：https:\/\/\*\.optional\.example\/\*/.test(permissionUi.text) &&
        /可改请求头/.test(permissionUi.text),
      JSON.stringify(permissionUi))

    const catalogUi = await ui.eval(`
      const card = document.querySelector('[data-test="apps-plugin-catalog"] .ace-card')
      return { text: card?.innerText || '' }
    `)
    check('插件中心安装前展示站点范围',
      /站点：/.test(catalogUi.text), JSON.stringify(catalogUi))
    const catalogCards = await ui.eval(`
      return [...document.querySelectorAll('[data-test="apps-plugin-catalog"] .ace-card')].map(card => card.innerText || '')
    `)
    check('插件中心已上架达人邀约助手（兼容版）',
      catalogCards.some(text => /达人邀约助手/.test(text) && /达人邀约/.test(text)),
      JSON.stringify(catalogCards.map(text => text.split('\n').slice(0, 2).join(' / '))))

    const invalidEnable = await ui.eval(`return await window.shopilot.extensions.setEnabled('ext_bad00001', true)`)
    check('清单不合法的扩展不能通过 IPC 启用（后端同样拒绝）',
      invalidEnable.ok === false &&
        (String(invalidEnable.error?.code || '').includes('EXTENSION') || String(invalidEnable.error?.message || '').includes('不合法')),
      JSON.stringify(invalidEnable))

    // 管理页与工具栏菜单互相同步：任一侧启停都要通过 extensions-changed 事件刷新另一侧。
    const pageToggle = await ui.eval(`
      const row = document.querySelector('[data-test="apps-plugin-row-ext_fix00001"]')
      const toggle = [...(row?.querySelectorAll('button') || [])].find(item => item.textContent.trim() === '停用')
      toggle?.click()
      await new Promise(r => setTimeout(r, 700))
      const list = await window.shopilot.extensions.list()
      return {
        clicked: !!toggle,
        pageText: row?.innerText || '',
        enabled: list.ok ? list.data.items.find(item => item.id === 'ext_fix00001')?.enabled : null
      }
    `)
    check('扩展管理页停用后状态落库', pageToggle.clicked && pageToggle.enabled === false, JSON.stringify(pageToggle))

    const menuAfterPageToggle = await ui.eval(`
      document.querySelector('[data-test="chrome-extensions-btn"]')?.click()
      await new Promise(r => setTimeout(r, 500))
      const row = document.querySelector('[data-test="chrome-extension-row-ext_fix00001"]')
      return {
        open: !!document.querySelector('[data-test="chrome-extensions-menu"]'),
        rowOn: row?.classList.contains('on') === true,
        rowTitle: row?.getAttribute('title') || '',
        rowDisabled: row?.disabled === true
      }
    `)
    check('管理页停用 → 工具栏菜单同步为停用',
      menuAfterPageToggle.open && !menuAfterPageToggle.rowOn && menuAfterPageToggle.rowTitle.includes('点击启用') && !menuAfterPageToggle.rowDisabled,
      JSON.stringify(menuAfterPageToggle))

    const menuToggle = await ui.eval(`
      document.querySelector('[data-test="chrome-extension-row-ext_fix00001"]')?.click()
      await new Promise(r => setTimeout(r, 700))
      const row = document.querySelector('[data-test="chrome-extension-row-ext_fix00001"]')
      return { rowOn: row?.classList.contains('on') === true, rowTitle: row?.getAttribute('title') || '' }
    `)
    const pageAfterMenuToggle = await ui.eval(`
      document.querySelector('[data-test="chrome-extensions-btn"]')?.click()
      await new Promise(r => setTimeout(r, 500))
      return { pageText: document.querySelector('[data-test="apps-plugin-row-ext_fix00001"]')?.innerText || '' }
    `)
    check('工具栏菜单启用 → 管理页同步为启用',
      menuToggle.rowOn && /已启用/.test(pageAfterMenuToggle.pageText) && /停用/.test(pageAfterMenuToggle.pageText),
      JSON.stringify({ menuToggle, pageText: pageAfterMenuToggle.pageText }))

    await ui.eval(`
      document.querySelector('[data-test="chrome-app-tab-extensions"] .browser-tab-close')?.click()
      await new Promise(r => setTimeout(r, 400))
      return true
    `)

    const store = await ui.eval(`return await window.shopilot.store.create({ name: '扩展验收店', platform: '抖店', adminUrl: 'http://127.0.0.1:${SITE}/?store=a' })`)
    if (!store.ok) throw new Error('创建店铺失败：' + JSON.stringify(store.error))
    const storeId = store.data.id
    const opened = await ui.eval(`return await window.shopilot.browser.open(${JSON.stringify(storeId)})`)
    check('打开店铺浏览器', opened.ok === true)

    page = await findStorePage()
    if (!page) throw new Error('店铺页面 target 未就绪')
    await sleep(1200)
    const markerOn = await page.eval(`return { marker: document.documentElement.getAttribute('data-shopilot-fixture'), url: location.href }`)
    check('扩展 content script 已注入（页面出现标记）', markerOn.marker === '1', JSON.stringify(markerOn))

    const verify = await ui.eval(`return await window.shopilot.profile.verify(${JSON.stringify(storeId)})`)
    const verifiedFields = verify.ok
      ? (verify.data.items || []).filter(item => ['userAgent', 'language', 'timezone', 'screen'].includes(item.field))
      : []
    check('加载扩展后指纹档案仍为 verified（UA/语言/时区/屏幕）',
      verifiedFields.length === 4 && verifiedFields.every(item => item.state === 'verified'),
      JSON.stringify(verifiedFields.map(item => item.field + ':' + item.state)))

    // load_failed：清单能过本应用校验，但 Chromium 实际加载失败。必须逐店标记，
    // 且 UI 仍允许“停用/重载”，否则用户只能卸载才能摆脱失败状态。
    const failEnabled = await ui.eval(`return await window.shopilot.extensions.setEnabled('ext_fail0001', true)`)
    await sleep(1500)
    const failList = await ui.eval(`return await window.shopilot.extensions.list()`)
    const failItem = failList.ok ? failList.data.items.find(item => item.id === 'ext_fail0001') : null
    check('加载失败按店铺标记 load_failed，并给出脱敏原因',
      failEnabled.ok === true && failItem?.status === 'load_failed' &&
        failItem?.enabled === true && Number(failItem?.loadErrorStores) >= 1 &&
        !!failItem?.loadError && !/[A-Za-z]:\\/.test(String(failItem?.loadError)),
      JSON.stringify(failItem || failEnabled.error))
    const failMenu = await ui.eval(`
      document.querySelector('[data-test="chrome-extensions-btn"]')?.click()
      await new Promise(r => setTimeout(r, 500))
      const row = document.querySelector('[data-test="chrome-extension-row-ext_fail0001"]')
      const result = { open: !!document.querySelector('[data-test="chrome-extensions-menu"]'), disabled: row?.disabled === true, title: row?.getAttribute('title') || '' }
      document.querySelector('[data-test="chrome-extensions-btn"]')?.click()
      await new Promise(r => setTimeout(r, 200))
      return result
    `)
    check('加载失败的扩展在菜单里仍可操作（可点击停用）',
      failMenu.open && failMenu.disabled === false && /加载|失败|worker|service/i.test(failMenu.title),
      JSON.stringify(failMenu))
    await ui.eval(`return await window.shopilot.extensions.setEnabled('ext_fail0001', false)`)
    await ui.eval(`return await window.shopilot.extensions.remove('ext_fail0001')`)

    await ui.eval(`return await window.shopilot.extensions.setEnabled('ext_fix00001', false)`)
    await sleep(2500)
    page.close()
    page = await findStorePage()
    const markerOff = page ? await page.eval(`return document.documentElement.getAttribute('data-shopilot-fixture')`) : 'no-target'
    check('停用扩展 → 已开页面重载 → 标记消失', markerOff === null, String(markerOff))

    await ui.eval(`return await window.shopilot.extensions.setEnabled('ext_fix00001', true)`)
    await sleep(2500)
    page.close()
    page = await findStorePage()
    const markerBack = page ? await page.eval(`return document.documentElement.getAttribute('data-shopilot-fixture')`) : 'no-target'
    check('重新启用 → 标记恢复', markerBack === '1', String(markerBack))

    // 关闭店铺再重开：persist Session 不会立刻销毁，忘记卸载会让重开时 loadExtension
    // 报“已加载”或重复注入。这里验证关店会卸载、重开能正常恢复。
    const closed = await ui.eval(`return await window.shopilot.browser.close(${JSON.stringify(storeId)})`)
    await sleep(1200)
    page.close()
    const reopened = await ui.eval(`return await window.shopilot.browser.open(${JSON.stringify(storeId)})`)
    await sleep(1800)
    page = await findStorePage()
    const markerReopen = page ? await page.eval(`return document.documentElement.getAttribute('data-shopilot-fixture')`) : 'no-target'
    const listReopen = await ui.eval(`return await window.shopilot.extensions.list()`)
    const fixtureReopen = listReopen.ok ? listReopen.data.items.find(item => item.id === 'ext_fix00001') : null
    check('关闭并重开店铺后扩展重新加载（不残留已加载状态）',
      closed.ok === true && reopened.ok === true && markerReopen === '1' &&
        fixtureReopen?.status !== 'load_failed' && !fixtureReopen?.loadError,
      JSON.stringify({ closed: closed.ok, reopened: reopened.ok, marker: markerReopen, status: fixtureReopen?.status, error: fixtureReopen?.loadError }))

    const masterOff = await ui.eval(`return await window.shopilot.extensions.setMaster(false)`)
    await sleep(2500)
    page.close()
    page = await findStorePage()
    const markerAfterMaster = page ? await page.eval(`return document.documentElement.getAttribute('data-shopilot-fixture')`) : 'no-target'
    check('关闭总开关 → 已加载扩展卸载、标记消失', masterOff.ok === true && markerAfterMaster === null, String(markerAfterMaster))

    const removed = await ui.eval(`return await window.shopilot.extensions.remove('ext_bad00001')`)
    const badDirGone = !fs.existsSync(path.join(extRoot, 'ext_bad00001'))
    check('删除非法扩展 → 目录清理、列表只剩合法项',
      removed.ok === true && removed.data.items.length === 1 && badDirGone,
      JSON.stringify({ count: removed.data?.items?.length, badDirGone }))

    // 自己写插件的工作流：必须能打开应用内副本目录（改完点「重载」才生效）。
    // 这里不断言真的弹出资源管理器（会干扰后续步骤），只验证路径边界与入口存在。
    const openBad = await ui.eval(`return await window.shopilot.extensions.openDir('ext_zzzzzzzz')`)
    check('打开不存在的扩展目录 → 如实报 EXTENSION_NOT_FOUND（不暴露路径）',
      openBad.ok === false && openBad.error?.code === 'EXTENSION_NOT_FOUND' && !/[A-Za-z]:\\/.test(JSON.stringify(openBad)),
      JSON.stringify(openBad.error))

    const settingsUi = await ui.eval(`
      document.querySelector('[data-test="settings-open-btn"]')?.click()
      await new Promise(r => setTimeout(r, 500))
      document.querySelector('[data-test="settings-tab-extensions"]')?.click()
      await new Promise(r => setTimeout(r, 500))
      return {
        pane: !!document.querySelector('[data-test="settings-extensions"]'),
        openRoot: !!document.querySelector('[data-test="extensions-open-root"]'),
        openRow: !!document.querySelector('[data-test="extensions-open-dir"]'),
        toggleDisabled: document.querySelector('[data-test="extensions-toggle"]')?.disabled === true,
        reloadDisabled: document.querySelector('[data-test="extensions-reload"]')?.disabled === true,
        master: document.querySelector('[data-test="extensions-master"]')?.getAttribute('aria-pressed')
      }
    `)
    check('扩展页签提供「打开扩展目录」入口（根目录 + 单个扩展）',
      settingsUi.pane === true && settingsUi.openRoot === true && settingsUi.openRow === true,
      JSON.stringify(settingsUi))
    check('设置页在总开关关闭时禁用扩展启停/重载',
      settingsUi.master === 'false' && settingsUi.toggleDisabled === true && settingsUi.reloadDisabled === true,
      JSON.stringify(settingsUi))

    // 「自己制作插件」全链路：模板 → 导入校验 → 复制入管理目录 → 启用 → 页面注入 → 删除。
    const imported = await ui.eval(`return await window.shopilot.extensions.import()`)
    const importedItem = imported.ok && imported.data ? imported.data.item : null
    check('导入自研插件模板（校验 → 复制 → 入列表，默认未启用）',
      imported.ok === true && !!importedItem && importedItem.name === '我的首个店铺插件' &&
        importedItem.status === 'disabled' && importedItem.enabled === false,
      JSON.stringify(importedItem
        ? { id: importedItem.id, name: importedItem.name, status: importedItem.status }
        : imported.error))

    const duplicateImport = await ui.eval(`return await window.shopilot.extensions.import()`)
    check('同名扩展重复导入被拒绝（不产生第二份 content script）',
      duplicateImport.ok === false && /已安装/.test(String(duplicateImport.error?.message || '')),
      JSON.stringify(duplicateImport.error))

    if (importedItem) {
      await ui.eval(`return await window.shopilot.extensions.setMaster(true)`)
      await ui.eval(`return await window.shopilot.extensions.setEnabled(${JSON.stringify(importedItem.id)}, true)`)
      await sleep(2500)
      page.close()
      page = await findStorePage()
      const badge = page
        ? await page.eval(`const el = document.querySelector('#__shopilot_my_extension__ .shopilot-ext-badge'); const r = el ? el.getBoundingClientRect() : null; return { present: !!el, text: el ? el.textContent : null, width: r ? Math.round(r.width) : 0, right: r ? Math.round(r.right) : 0, viewport: innerWidth }`)
        : { present: false }
      check('自研插件模板注入生效（右下角徽章可见、样式生效）',
        badge.present === true && /插件已注入/.test(String(badge.text)) && badge.width > 0 && badge.right <= badge.viewport + 1,
        JSON.stringify(badge))

      const removedTemplate = await ui.eval(`return await window.shopilot.extensions.remove(${JSON.stringify(importedItem.id)})`)
      check('删除自研插件模板 → 目录与列表清理',
        removedTemplate.ok === true && !fs.existsSync(path.join(extRoot, importedItem.id)) &&
          removedTemplate.data.items.every(item => item.id !== importedItem.id),
        JSON.stringify({ count: removedTemplate.data?.items?.length }))
    }

    // 每店独立 Session 的关键承诺：chrome.storage.local 不能跨店共享。
    // 先在 A 店（前台，setTimeout 不会被后台节流）写入探针，再开 B 店读取；B 必须读到 empty。
    // 删除自研插件会触发页面重载，先等 A 店文档与扩展脚本重新就绪。
    let markerA = null
    for (let i = 0; i < 20 && markerA !== '1'; i += 1) {
      markerA = await page.eval(`return document.documentElement?.getAttribute('data-shopilot-fixture') || null`)
      if (markerA !== '1') await sleep(250)
    }
    const setProbeA = await page.eval(`
      return await new Promise(resolve => {
        document.dispatchEvent(new Event('shopilot-fixture-storage-set'))
        const start = Date.now()
        const tick = () => {
          const value = document.documentElement?.getAttribute('data-shopilot-storage')
          if (value && value !== 'empty') return resolve(value)
          if (Date.now() - start > 5000) return resolve(null)
          setTimeout(tick, 100)
        }
        tick()
      })
    `)
    const storeB = await ui.eval(`
      return await window.shopilot.store.create({ name: '扩展隔离店B', platform: '抖店', adminUrl: 'http://127.0.0.1:${SITE}/?store=b' })
    `)
    if (!storeB.ok) throw new Error('创建隔离店 B 失败：' + JSON.stringify(storeB.error))
    const openB = await ui.eval(`return await window.shopilot.browser.open(${JSON.stringify(storeB.data.id)})`)
    const pageB = await findStorePage('?store=b')
    await sleep(1200)
    let markerB = null
    for (let i = 0; i < 20 && markerB !== '1'; i += 1) {
      markerB = pageB ? await pageB.eval(`return document.documentElement.getAttribute('data-shopilot-fixture')`) : null
      if (markerB !== '1') await sleep(250)
    }
    await sleep(200)
    const getProbeB = pageB ? await pageB.eval(`
      return await new Promise(resolve => {
        document.dispatchEvent(new Event('shopilot-fixture-storage-get'))
        const start = Date.now()
        const tick = () => {
          const value = document.documentElement?.getAttribute('data-shopilot-storage')
          if (value) return resolve(value)
          if (Date.now() - start > 5000) return resolve(null)
          setTimeout(tick, 100)
        }
        tick()
      })
    `) : null
    check('A 店扩展 storage 写入成功，B 店读到空（按店铺 Session 隔离）',
      openB.ok === true && markerB === '1' && !!setProbeA && getProbeB === 'empty',
      JSON.stringify({ openB: openB.ok, markerB, setProbeA, getProbeB }))

    // 插件中心按条目 key 固定 slug：重复安装是覆盖，不产生第二份。
    const catalogFirst = await ui.eval(`return await window.shopilot.extensions.installFromCatalog('product-image-downloader')`)
    const catalogSecond = await ui.eval(`return await window.shopilot.extensions.installFromCatalog('product-image-downloader')`)
    const catalogItems = catalogSecond.ok
      ? catalogSecond.data.list.items.filter(item => item.name === '商品图片下载器')
      : []
    check('插件中心同一插件重复安装复用固定目录（不产生第二份）',
      catalogFirst.ok === true && catalogSecond.ok === true &&
        catalogFirst.data.id === catalogSecond.data.id && catalogItems.length === 1,
      JSON.stringify({ first: catalogFirst.data?.id, second: catalogSecond.data?.id, count: catalogItems.length }))
    if (catalogSecond.ok) await ui.eval(`return await window.shopilot.extensions.remove(${JSON.stringify(catalogSecond.data.id)})`)
    const darenInstall = await ui.eval(`return await window.shopilot.extensions.installFromCatalog('daren-invite')`)
    const darenItem = darenInstall.ok
      ? darenInstall.data.list.items.find(item => item.id === darenInstall.data.id)
      : null
    check('内置达人邀约助手可从应用商城安装且无加载错误',
      darenInstall.ok === true && !!darenItem && !darenItem.loadError &&
        darenItem.name === '抖店&快手达人邀约助手',
      JSON.stringify(darenInstall.ok
        ? { id: darenInstall.data.id, status: darenItem?.status, error: darenItem?.loadError }
        : darenInstall.error))
    if (darenInstall.ok) await ui.eval(`return await window.shopilot.extensions.remove(${JSON.stringify(darenInstall.data.id)})`)
    try { await ui.eval(`return await window.shopilot.browser.close(${JSON.stringify(storeB.data.id)})`) } catch { /* 收尾失败不影响断言 */ }
    try { pageB?.close() } catch { /* ignore */ }
  } finally {
    try { page?.close() } catch { /* ignore */ }
    try { ui?.close() } catch { /* ignore */ }
    try { child.kill('SIGTERM') } catch { /* ignore */ }
    await sleep(1000)
    // 只结束自己 spawn 的那棵进程树：全局 `taskkill /IM ShopPilot.exe /T /F` 会把**并发跑着的
    // 其它验收套件**连根杀掉（2026-10-18 实测过一次：某个套件运行中被别的运行掐死）。
    // 上一轮残留的清理统一收敛到 run-acceptance.ps1 开头的 Kill-ShopPilot，这里不做全局清理。
    if (child.pid) {
      try { execFileSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }) } catch { /* 进程已退出 */ }
    }
    site.close()
  }

  const passed = checks.filter(item => item.pass).length
  console.log(`\n浏览器扩展验收：${passed}/${checks.length} 通过`)
  if (passed !== checks.length) {
    console.log('失败项：')
    for (const item of checks.filter(entry => !entry.pass)) console.log(`  - ${item.name} :: ${item.detail}`)
    console.log('--- 应用日志（扩展相关）---')
    console.log(appLog.split('\n').filter(line => /extension|扩展/i.test(line)).slice(-20).join('\n'))
    process.exit(1)
  }
}

main().catch(error => { console.error('EXTENSION_VERIFY_CRASH', error); process.exit(2) })

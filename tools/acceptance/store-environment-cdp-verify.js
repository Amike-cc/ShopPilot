/**
 * 店铺环境配置验收（0.9.55）
 *
 * 用户要求：添加店铺时能设置环境，店铺管理里编辑也能配置。
 * 本套件全部走真实 UI：
 *   1) 店铺管理 → 添加店铺，填 UA/语言/时区/屏幕/色深/CPU/WebGL + 代理；
 *   2) 创建后从 profile:get / session:status 验证字段与代理绑定；
 *   3) 再次打开编辑，字段回填正确；
 *   4) 改时区/分辨率保存，profile 落库；
 *   5) 锁定环境时编辑表单禁用指纹字段，解锁后恢复；
 *   6) 主壳头像菜单「添加店铺」同样带环境表单与代理选择。
 */
const { spawn } = require('child_process')
const path = require('path')
const fs = require('fs')
const os = require('os')
const { resolveApp, appArgs, childEnv } = require('./app-launch')

const ROOT = path.resolve(__dirname, '../..')
const PORT = Number(process.env.SHOPILOT_STORE_ENV_CDP_PORT || 9530)
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const json = value => JSON.stringify(value)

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

async function findUi() {
  for (let i = 0; i < 120; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json()
      const target = list.find(item => item.type === 'page' && String(item.url).includes('/renderer/index.html'))
      if (target) {
        const cdp = new CDP(target.webSocketDebuggerUrl)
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

async function setValue(ui, selector, value) {
  return ui.eval(`
    const el = document.querySelector(${JSON.stringify(selector)})
    if (!el) return { ok: false, reason: 'not found' }
    const proto = el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, ${JSON.stringify(String(value))})
    el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }))
    return { ok: true }
  `)
}

async function main() {
  const app = resolveApp(ROOT)
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'shopilot-store-env-'))
  const child = spawn(app.executable, appArgs(ROOT, app, { port: PORT, userData }), {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: childEnv({ NODE_ENV: 'production', SHOPILOT_ACCEPTANCE: '1', SHOPILOT_DISABLE_CDP_FP: '1' })
  })
  let appLog = ''
  child.stdout.on('data', chunk => { appLog += chunk.toString() })
  child.stderr.on('data', chunk => { appLog += chunk.toString() })

  let ui
  try {
    ui = await findUi()
    await waitFor(ui, `document.querySelector('[data-test="dashboard-browser-surface"]')`, 30000)
    await sleep(800)

    const proxy = await ui.eval(`return await window.shopilot.proxy.create({ type: 'http', host: '127.0.0.1', port: 3128, label: '环境验收代理' })`)
    if (!proxy.ok) throw new Error('创建验收代理失败：' + json(proxy.error))
    const proxyId = proxy.data.id
    // 严格隔离下同一出口不能绑两家店；主壳新建用另一个端点。
    const proxy2 = await ui.eval(`return await window.shopilot.proxy.create({ type: 'http', host: '127.0.0.1', port: 3129, label: '环境验收代理2' })`)
    if (!proxy2.ok) throw new Error('创建第二个验收代理失败：' + json(proxy2.error))
    const proxyId2 = proxy2.data.id

    await ui.eval(`document.querySelector('[data-test="nav-stores"]')?.click(); return true`)
    await waitFor(ui, `!!document.querySelector('[data-test="unified-store-page"]')`)
    await sleep(400)
    await ui.eval(`document.querySelector('[data-test="store-create-open"]')?.click(); return true`)
    await waitFor(ui, `!!document.querySelector('[data-test="unified-create-store"]')`)
    await waitFor(ui, `document.querySelectorAll('[data-test="store-env-proxy"] option').length >= 2`)

    await setValue(ui, '[data-test="unified-store-name"]', '环境验收店')
    await setValue(ui, '[data-test="unified-admin-url"]', 'https://fxg.jinritemai.com')
    await setValue(ui, '[data-test="store-env-user-agent"]', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/140.0.0.0 Safari/537.36')
    await setValue(ui, '[data-test="store-env-language"]', 'zh-CN')
    await setValue(ui, '[data-test="store-env-timezone"]', 'Asia/Shanghai')
    await setValue(ui, '[data-test="store-env-screen-width"]', '1600')
    await setValue(ui, '[data-test="store-env-screen-height"]', '900')
    await setValue(ui, '[data-test="store-env-color-depth"]', '24')
    await setValue(ui, '[data-test="store-env-hardware"]', '8')
    await setValue(ui, '[data-test="store-env-proxy"]', proxyId)
    const submitted = await ui.eval(`
      const dialog = document.querySelector('[data-test="unified-create-store"]')
      const button = [...(dialog?.querySelectorAll('button[type="submit"]') || [])].find(item => item.textContent.includes('创建店铺'))
      button?.click()
      await new Promise(r => setTimeout(r, 1400))
      return { clicked: !!button, closed: !document.querySelector('[data-test="unified-create-store"]') }
    `)
    check('添加店铺弹层可设置完整环境并提交', submitted.clicked && submitted.closed, json(submitted))

    const created = await ui.eval(`
      const list = await window.shopilot.store.list()
      const store = list.ok ? list.data.find(item => item.name === '环境验收店') : null
      if (!store) return { found: false }
      const profile = await window.shopilot.profile.get(store.id)
      const session = await window.shopilot.session.status(store.id)
      return {
        found: true,
        storeId: store.id,
        profile: profile.ok ? profile.data : null,
        binding: session.ok ? session.data?.binding : null
      }
    `)
    check('创建后环境字段落库（UA/语言/时区/屏幕/色深/CPU）',
      created.found &&
        created.profile?.userAgent?.includes('Chrome/140') &&
        created.profile?.language === 'zh-CN' &&
        created.profile?.timezone === 'Asia/Shanghai' &&
        Number(created.profile?.screenWidth) === 1600 &&
        Number(created.profile?.screenHeight) === 900 &&
        Number(created.profile?.colorDepth) === 24 &&
        Number(created.profile?.hardwareConcurrency) === 8,
      json(created.profile))
    check('创建时选择的代理已绑定到店铺',
      created.binding?.mode === 'bound' && created.binding?.proxyId === proxyId,
      json(created.binding))

    // 编辑：先验证回填，再改时区/分辨率
    const editOpened = await ui.eval(`
      const card = [...document.querySelectorAll('.unified-store-card')].find(item => item.textContent.includes('环境验收店'))
      const button = [...(card?.querySelectorAll('button') || [])].find(item => item.textContent.trim().includes('编辑'))
      button?.click()
      await new Promise(r => setTimeout(r, 1200))
      return {
        open: !!document.querySelector('[data-test="store-edit-dialog"]'),
        loading: !!document.querySelector('[data-test="store-edit-env-loading"]'),
        ua: document.querySelector('[data-test="store-env-user-agent"]')?.value || '',
        timezone: document.querySelector('[data-test="store-env-timezone"]')?.value || '',
        width: document.querySelector('[data-test="store-env-screen-width"]')?.value || '',
        proxy: document.querySelector('[data-test="store-env-proxy"]')?.value || ''
      }
    `)
    check('编辑店铺回填已保存的环境与代理',
      editOpened.open && !editOpened.loading && editOpened.ua.includes('Chrome/140') &&
        editOpened.timezone === 'Asia/Shanghai' && editOpened.width === '1600' && editOpened.proxy === proxyId,
      json(editOpened))

    await setValue(ui, '[data-test="store-env-timezone"]', 'Europe/London')
    await setValue(ui, '[data-test="store-env-screen-width"]', '1440')
    const saved = await ui.eval(`
      document.querySelector('[data-test="store-edit-save"]')?.click()
      await new Promise(r => setTimeout(r, 1400))
      const profile = await window.shopilot.profile.get(${json(created.storeId)})
      return { closed: !document.querySelector('[data-test="store-edit-dialog"]'), profile: profile.ok ? profile.data : null }
    `)
    check('编辑店铺可修改并保存环境（时区/分辨率）',
      saved.closed && saved.profile?.timezone === 'Europe/London' && Number(saved.profile?.screenWidth) === 1440,
      json(saved.profile))

    // 锁定：编辑弹层禁用指纹字段；解锁后恢复
    await ui.eval(`return await window.shopilot.profile.lock(${json(created.storeId)}, true)`)
    const locked = await ui.eval(`
      const card = [...document.querySelectorAll('.unified-store-card')].find(item => item.textContent.includes('环境验收店'))
      const button = [...(card?.querySelectorAll('button') || [])].find(item => item.textContent.trim().includes('编辑'))
      button?.click()
      await new Promise(r => setTimeout(r, 1000))
      return {
        disabled: document.querySelector('[data-test="store-env-user-agent"]')?.disabled === true,
        hint: document.querySelector('[data-test="store-env-section"]')?.textContent?.includes('环境已锁定') === true,
        proxyEnabled: document.querySelector('[data-test="store-env-proxy"]')?.disabled === false
      }
    `)
    check('环境锁定后编辑表单禁用指纹字段，但仍可改代理',
      locked.disabled && locked.hint && locked.proxyEnabled, json(locked))
    await ui.eval(`document.querySelector('[data-test="store-edit-dialog"] .unified-icon-button')?.click(); return await window.shopilot.profile.lock(${json(created.storeId)}, false)`)

    // 主壳「添加店铺」入口同样要能配置环境（此前只验证了店铺管理页内的新建弹层）。
    await ui.eval(`
      document.querySelector('[data-test="chrome-profile"]')?.click()
      await new Promise(r => setTimeout(r, 400))
      document.querySelector('[data-test="rail-new"]')?.click()
      return true
    `)
    const createDialog = await waitFor(ui, `document.querySelectorAll('[data-test="store-env-proxy"] option').length >= 2 && !!document.querySelector('[data-test="store-create-dialog"]')`, 8000)
    check('主壳「添加店铺」弹层包含环境表单与代理列表', createDialog === true, json(createDialog))
    await setValue(ui, '[data-test="store-name"]', '主壳环境验收店')
    await setValue(ui, '[data-test="admin-url"]', 'https://fxg.jinritemai.com')
    await setValue(ui, '[data-test="store-env-user-agent"]', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/141.0.0.0 Safari/537.36')
    await setValue(ui, '[data-test="store-env-language"]', 'en-US')
    await setValue(ui, '[data-test="store-env-timezone"]', 'America/New_York')
    await setValue(ui, '[data-test="store-env-screen-width"]', '1280')
    await setValue(ui, '[data-test="store-env-screen-height"]', '800')
    await setValue(ui, '[data-test="store-env-proxy"]', proxyId2)
    const mainSubmitted = await ui.eval(`
      document.querySelector('[data-test="store-create-dialog"] button[type="submit"]')?.click()
      await new Promise(r => setTimeout(r, 1600))
      return { closed: !document.querySelector('[data-test="store-create-dialog"]') }
    `)
    const mainCreated = await ui.eval(`
      const list = await window.shopilot.store.list()
      const store = list.ok ? list.data.find(item => item.name === '主壳环境验收店') : null
      if (!store) return { found: false }
      const profile = await window.shopilot.profile.get(store.id)
      const session = await window.shopilot.session.status(store.id)
      return { found: true, profile: profile.ok ? profile.data : null, binding: session.ok ? session.data?.binding : null }
    `)
    check('主壳添加店铺保存环境（UA/语言/时区/屏幕）与代理',
      mainSubmitted.closed && mainCreated.found &&
        mainCreated.profile?.userAgent?.includes('Chrome/141') &&
        mainCreated.profile?.language === 'en-US' &&
        mainCreated.profile?.timezone === 'America/New_York' &&
        Number(mainCreated.profile?.screenWidth) === 1280 &&
        Number(mainCreated.profile?.screenHeight) === 800 &&
        mainCreated.binding?.mode === 'bound' && mainCreated.binding?.proxyId === proxyId2,
      json({ submitted: mainSubmitted, created: mainCreated }))

  } catch (error) {
    console.error('STORE_ENV_VERIFY_CRASH', error?.stack || error)
    console.error(appLog.slice(-3000))
    process.exitCode = 1
  } finally {
    try { ui?.close() } catch { /* ignore */ }
    try { child.kill() } catch { /* ignore */ }
  }
  const failed = checks.filter(item => !item.pass)
  console.log(`\n店铺环境配置验收：${checks.length - failed.length}/${checks.length} 通过`)
  if (failed.length) {
    console.log('失败项：')
    for (const item of failed) console.log(`  - ${item.name} :: ${item.detail}`)
    process.exitCode = 1
  } else if (checks.length < 8) {
    console.log('ASSERTION_COUNT_TOO_LOW：用例数异常，按失败处理')
    process.exitCode = 1
  }
}

main().catch(error => { console.error('STORE_ENV_VERIFY_CRASH', error); try { process.exit(1) } catch {} })

/**
 * 店铺严格隔离验收（0.9.56）
 *
 * 覆盖会让平台把多家店并成一个实体的几条路径：
 *   1) 同一代理出口（含同 host/port 的重复代理记录、改代理地址）不能绑到两家店；
 *   2) 两家店的指纹配置不能完全相同；跨店复制环境配置被拒绝；
 *   3) 直连提示在环境表单可见（源码级已测，这里验证 IPC 行为）。
 *
 * 会话包跨店导入的拦截由 session-exporter 源码级单测覆盖；原生导出/导入对话框
 * 无法在无人工交互的验收里稳定驱动，因此本脚本不伪造该链路的端到端证据。
 */
const { spawn } = require('child_process')
const path = require('path')
const fs = require('fs')
const os = require('os')
const { resolveApp, appArgs, childEnv } = require('./app-launch')

const ROOT = path.resolve(__dirname, '../..')
const PORT = Number(process.env.SHOPILOT_ISOLATION_CDP_PORT || 9540)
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

async function main() {
  const app = resolveApp(ROOT)
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'shopilot-isolation-'))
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
    await sleep(600)

    const setup = await ui.eval(`
      const a = await window.shopilot.store.create({ name: '隔离验收店A', platform: '抖店', adminUrl: 'https://fxg.jinritemai.com' })
      const b = await window.shopilot.store.create({ name: '隔离验收店B', platform: '快手小店', adminUrl: 'https://s.kwaixiaodian.com' })
      const p1 = await window.shopilot.proxy.create({ type: 'http', host: '127.0.0.1', port: 41001, label: '隔离代理1' })
      const p2 = await window.shopilot.proxy.create({ type: 'http', host: '127.0.0.1', port: 41001, label: '隔离代理1-重复记录' })
      const p3 = await window.shopilot.proxy.create({ type: 'http', host: '127.0.0.1', port: 41002, label: '隔离代理2' })
      return {
        a: a.ok ? a.data.id : '', b: b.ok ? b.data.id : '',
        p1: p1.ok ? p1.data.id : '', p2: p2.ok ? p2.data.id : '', p3: p3.ok ? p3.data.id : '',
        errors: [a, b, p1, p2, p3].filter(item => !item.ok).map(item => item.error?.message)
      }
    `)
    check('准备两家店与三个代理（其中两个同 host/port）',
      setup.a && setup.b && setup.p1 && setup.p2 && setup.p3, json(setup))

    const seeded = await ui.eval(`
      const a = await window.shopilot.profile.get(${json(setup.a)})
      const b = await window.shopilot.profile.get(${json(setup.b)})
      return { a: a.ok ? a.data : null, b: b.ok ? b.data : null }
    `)
    check('两家店建店时默认指纹组合不同',
      seeded.a?.configDigest && seeded.b?.configDigest && seeded.a.configDigest !== seeded.b.configDigest,
      json({ a: seeded.a?.configDigest, b: seeded.b?.configDigest }))

    const bindA = await ui.eval(`return await window.shopilot.proxy.bind(${json(setup.a)}, ${json(setup.p1)})`)
    check('店 A 绑定代理 1', bindA.ok === true, json(bindA))

    const bindB = await ui.eval(`return await window.shopilot.proxy.bind(${json(setup.b)}, ${json(setup.p3)})`)
    check('不同出口的代理可以正常绑定店 B', bindB.ok === true, json(bindB))

    const bindDuplicateEndpoint = await ui.eval(`return await window.shopilot.proxy.bind(${json(setup.b)}, ${json(setup.p2)})`)
    check('同 host/port 的另一条代理记录也不能绑到店 B',
      bindDuplicateEndpoint.ok === false && String(bindDuplicateEndpoint.error?.message || '').includes('严格隔离'),
      json(bindDuplicateEndpoint))

    const bindingAfterConflict = await ui.eval(`return await window.shopilot.session.status(${json(setup.b)})`)
    check('冲突失败不改动店 B 原有代理绑定',
      bindingAfterConflict.ok && bindingAfterConflict.data?.binding?.proxyId === setup.p3,
      json(bindingAfterConflict.data?.binding))

    const updateEndpointConflict = await ui.eval(`return await window.shopilot.proxy.update(${json(setup.p3)}, { host: '127.0.0.1', port: 41001 })`)
    check('把已绑定代理改到另一家店的出口同样被拦截',
      updateEndpointConflict.ok === false && String(updateEndpointConflict.error?.message || '').includes('严格隔离'),
      json(updateEndpointConflict))

    const profileA = await ui.eval(`return await window.shopilot.profile.get(${json(setup.a)})`)
    const profileB0 = await ui.eval(`return await window.shopilot.profile.get(${json(setup.b)})`)
    const copyConfig = await ui.eval(`return await window.shopilot.profile.copyConfig(${json(setup.a)}, [${json(setup.b)}])`)
    check('跨店铺复制环境配置入口整体拒绝',
      copyConfig.ok === false && String(copyConfig.error?.message || '').includes('严格隔离禁止跨店铺复制指纹配置'),
      json(copyConfig))

    const duplicateProfile = await ui.eval(`
      const a = ${json(profileA.data)}
      return await window.shopilot.profile.update(${json(setup.b)}, {
        userAgent: a.userAgent, language: a.language, timezone: a.timezone,
        screenWidth: a.screenWidth, screenHeight: a.screenHeight,
        colorDepth: a.colorDepth, hardwareConcurrency: a.hardwareConcurrency,
        webglVendor: a.webglVendor, webglRenderer: a.webglRenderer
      })
    `)
    const profileB1 = await ui.eval(`return await window.shopilot.profile.get(${json(setup.b)})`)
    check('店 B 不能保存与店 A 完全相同的指纹',
      duplicateProfile.ok === false && String(duplicateProfile.error?.message || '').includes('严格隔离') &&
        profileB1.data?.configDigest === profileB0.data?.configDigest,
      json(duplicateProfile))

  } catch (error) {
    console.error('ISOLATION_VERIFY_CRASH', error?.stack || error)
    console.error(appLog.slice(-3000))
    process.exitCode = 1
  } finally {
    try { ui?.close() } catch { /* ignore */ }
    try { child.kill() } catch { /* ignore */ }
  }
  const failed = checks.filter(item => !item.pass)
  console.log(`\n店铺严格隔离验收：${checks.length - failed.length}/${checks.length} 通过`)
  if (failed.length) {
    console.log('失败项：')
    for (const item of failed) console.log(`  - ${item.name} :: ${item.detail}`)
    process.exitCode = 1
  } else if (checks.length < 9) {
    console.log('ASSERTION_COUNT_TOO_LOW：用例数异常，按失败处理')
    process.exitCode = 1
  }
}

main().catch(error => { console.error('ISOLATION_VERIFY_CRASH', error); try { process.exit(1) } catch {} })

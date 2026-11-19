/**
 * 达人邀约功能移除验收（2026-11-19 / 0.9.48）。
 *
 * 目标：真实启动应用（独立 userData + CDP），确认：
 *   1) preload 不再暴露 invite 相关 API；
 *   2) 店铺浏览器右栏只有 收藏 / 下载 / 环境，没有「达人邀约」与任何 invite 面板节点；
 *   3) 设置中心「平台入口」不再有达人广场地址，文案与 DOM 都不出现；
 *   4) 数据库迁移到 v40：invite 表已删除、tasks 的功能列已移除，且普通任务不受影响。
 *
 * 运行：node tools/acceptance/invite-removal-cdp-verify.js
 */
const { spawn } = require('child_process')
const path = require('path')
const fs = require('fs')
const os = require('os')
const { childEnv } = require('./app-launch')

const ROOT = path.resolve(__dirname, '../..')
const PORT = Number(process.env.SHOPILOT_INVITE_REMOVAL_CDP_PORT || 9390)
const RUNTIME = process.env.SHOPILOT_RUNTIME_EXE || 'D:\\ShopPilot-runtime\\electron.exe'
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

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

async function findUi(timeoutMs = 40000) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json()
      const target = list.find(item => item.type === 'page' && item.url.includes('index.html'))
      if (target) {
        const cdp = new CDP(target.webSocketDebuggerUrl)
        await cdp.ready
        return cdp
      }
    } catch { /* retry */ }
    await sleep(400)
  }
  throw new Error('主窗口 CDP 未就绪')
}

async function main() {
  const userData = path.join(os.tmpdir(), 'shopilot-invite-removal-' + Date.now())
  fs.mkdirSync(userData, { recursive: true })
  if (!fs.existsSync(RUNTIME)) throw new Error(`找不到验收运行时：${RUNTIME}`)
  const child = spawn(RUNTIME, [ROOT, '--no-sandbox', `--remote-debugging-port=${PORT}`, `--user-data-dir=${userData}`], {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: childEnv({ NODE_ENV: 'production', SHOPILOT_ACCEPTANCE: '1', SHOPILOT_DISABLE_CDP_FP: '1' })
  })
  let appLog = ''
  child.stdout.on('data', chunk => { appLog += chunk.toString() })
  child.stderr.on('data', chunk => { appLog += chunk.toString() })

  let ui = null
  try {
    ui = await findUi()
    await sleep(1200)

    const api = await ui.eval(`return {
      invite: typeof window.shopilot.invite,
      prepareInviteSquare: typeof window.shopilot.browser?.prepareInviteSquare,
      inviteClickAt: typeof window.shopilot.browser?.inviteClickAt,
      recentInviteHistory: typeof window.shopilot.browser?.recentInviteHistory
    }`)
    check('preload 不再暴露 invite 命名空间与浏览器邀约方法',
      api.invite === 'undefined' && api.prepareInviteSquare === 'undefined' &&
      api.inviteClickAt === 'undefined' && api.recentInviteHistory === 'undefined', JSON.stringify(api))

    const created = await ui.eval(`return await window.shopilot.store.create({ name: '移除验收店', platform: '抖店', adminUrl: 'https://fxg.jinritemai.com' })`)
    if (!created.ok) throw new Error('创建店铺失败：' + JSON.stringify(created.error))
    const storeId = created.data.id
    await ui.eval(`return await window.shopilot.browser.open(${JSON.stringify(storeId)}, { display: true })`)
    await sleep(1800)

    // 右栏可能处于收起态：先经窄轨图标展开到「收藏」
    await ui.eval(`
      const rail = document.querySelector('[data-test="rail-bookmarks"]')
      if (rail) rail.click()
      await new Promise(r => setTimeout(r, 700))
      return true
    `)
    const panel = await ui.eval(`return {
      labels: [...document.querySelectorAll('.ptab')].map(b => b.textContent.trim()),
      inviteNodes: document.querySelectorAll('[data-test^="invite"]').length,
      inviteText: String(document.body.innerText || '').includes('达人邀约')
    }`)
    check('右栏只剩 收藏 / 下载 / 环境（无达人邀约页签）',
      panel.labels.includes('收藏') && panel.labels.includes('下载') && panel.labels.includes('环境') &&
      !panel.labels.includes('达人邀约'), JSON.stringify(panel.labels))
    check('页面不存在任何 invite 面板节点或「达人邀约」文案',
      panel.inviteNodes === 0 && panel.inviteText === false, JSON.stringify({ nodes: panel.inviteNodes, text: panel.inviteText }))

    await ui.eval(`document.querySelector('[data-test="settings-open-btn"]')?.click(); await new Promise(r => setTimeout(r, 800)); return true`)
    await ui.eval(`
      document.querySelector('[data-test="settings-tab-entry"]')?.click()
      await new Promise(r => setTimeout(r, 500))
      return true
    `)
    const settings = await ui.eval(`return {
      tabs: [...document.querySelectorAll('.sub-tabs .stab')].map(b => b.textContent.trim()),
      homeRows: document.querySelectorAll('[data-test="platform-home-row"]').length,
      squareRows: document.querySelectorAll('[data-test="square-url-row"]').length,
      squareGroup: !!document.querySelector('[data-test="settings-entry-square"]'),
      text: document.querySelector('[data-test="settings-entry"]')?.innerText || ''
    }`)
    check('设置中心：平台入口只有平台首页（无达人广场地址）',
      settings.homeRows === 4 && settings.squareRows === 0 && settings.squareGroup === false &&
      !/达人广场/.test(settings.text), JSON.stringify({ homeRows: settings.homeRows, squareRows: settings.squareRows }))
    check('设置中心页签结构不变（六页签）',
      settings.tabs.join(',') === '平台入口,AI 配置,安全,浏览器扩展,数据与维护,关于软件', JSON.stringify(settings.tabs))

    await ui.eval(`return await window.shopilot.task.create({ name: '普通任务保留验收', storeScope: ${JSON.stringify(storeId)}, steps: [{ type: 'navigate', input: { url: 'https://example.com' } }] })`)
      .then(result => check('普通任务仍可创建（迁移没有误删任务能力）', result.ok === true, JSON.stringify(result.error || null)))
  } catch (error) {
    check('验收执行', false, String(error?.message || error))
    if (appLog) console.log(appLog.slice(-1200))
  } finally {
    try { ui?.close() } catch { /* ignore */ }
    try { child.kill() } catch { /* ignore */ }
    await sleep(1200)
  }

  // 数据库迁移结果：直接读验收实例的库
  try {
    const Database = require('better-sqlite3')
    const db = new Database(path.join(userData, 'shopilot.db'), { readonly: true })
    const version = db.prepare('SELECT MAX(version) v FROM schema_migrations').get()?.v
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND (name LIKE 'invite_%' OR name='creator_profiles')").all().map(row => row.name)
    const columns = db.prepare('PRAGMA table_info(tasks)').all().map(row => row.name)
    const row = db.prepare("SELECT COUNT(*) c FROM tasks WHERE name='普通任务保留验收'").get()
    check('数据库迁移到 v40', version === 40, String(version))
    check('invite 专属表已删除', tables.length === 0, JSON.stringify(tables))
    check('tasks 不再有 kind/source/campaign_id 列',
      !columns.includes('kind') && !columns.includes('source') && !columns.includes('campaign_id'), JSON.stringify(columns))
    check('普通任务在迁移后仍保留', Number(row?.c) === 1, JSON.stringify(row))
    db.close()
  } catch (error) {
    check('数据库验收', false, String(error?.message || error))
  }

  const passed = checks.filter(item => item.pass).length
  console.log(`\n通过 ${passed}/${checks.length}`)
  if (passed < checks.length) {
    console.log('失败项: ' + checks.filter(item => !item.pass).map(item => item.name).join('; '))
    process.exitCode = 1
  } else {
    console.log('INVITE_REMOVAL_ACCEPTANCE_PASSED')
  }
}

main().catch(error => { console.error('VERIFY_CRASH', error); process.exit(2) })

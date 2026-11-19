/**
 * AI 电商助手验收（2026-11-20 / 0.9.50）
 *
 * 真机启动应用（独立 userData + CDP），用本地假 AI 端点跑完整对话：
 *   1) 页面结构：六个场景、开场提示、店铺背景选择；
 *   2) 场景切换会改变入场提示；
 *   3) 发送后面板渲染富文本（标题/列表/粗体/行内代码）与复制入口；
 *   4) 请求体只带用户选中的场景与店铺名称/平台，不带页面/任务/数据；
 *   5) 失败 → 错误提示 + 重试；新对话清空。
 *
 * 运行：node tools/acceptance/assistant-cdp-verify.js
 */
const { spawn } = require('child_process')
const http = require('http')
const path = require('path')
const fs = require('fs')
const os = require('os')
const { childEnv } = require('./app-launch')

const ROOT = path.resolve(__dirname, '../..')
const PORT = Number(process.env.SHOPILOT_ASSISTANT_CDP_PORT || 9396)
const AI_PORT = Number(process.env.SHOPILOT_ASSISTANT_AI_PORT || 9397)
const RUNTIME = process.env.SHOPILOT_RUNTIME_EXE || 'D:\\ShopPilot-runtime\\electron.exe'
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

let lastAiBody = null
let requestCount = 0
let failMode = false
const aiServer = http.createServer(async (req, res) => {
  let body = ''
  for await (const chunk of req) body += chunk
  if (req.url.startsWith('/fail')) { failMode = true; res.writeHead(200); res.end('ok'); return }
  if (req.url.startsWith('/ok')) { failMode = false; res.writeHead(200); res.end('ok'); return }
  if (req.url.startsWith('/stats')) { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ requestCount, failMode })); return }
  if (req.url !== '/v1/chat/completions') { res.writeHead(404); res.end('not found'); return }
  requestCount += 1
  try { lastAiBody = JSON.parse(body) } catch { lastAiBody = null }
  if (failMode) {
    res.writeHead(500, { 'content-type': 'text/plain' })
    res.end('fixture failure')
    return
  }
  const content = [
    '### 排查顺序',
    '- 先看 **曝光量** 是否异常',
    '- 再看 `点击率` 与主图',
    '- 最后检查价格带和评价',
    '',
    '结论：先改主图与标题，再观察 3 天。'
  ].join('\n')
  res.writeHead(200, { 'content-type': 'application/json' })
  res.end(JSON.stringify({
    id: 'chatcmpl-fixture',
    object: 'chat.completion',
    model: 'fixture-chat',
    choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 20, completion_tokens: 40, total_tokens: 60 }
  }))
})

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

async function waitFor(ui, expression, timeoutMs = 20000) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    const value = await ui.eval(`return ${expression}`).catch(() => false)
    if (value) return value
    await sleep(300)
  }
  return false
}

async function main() {
  await new Promise(resolve => aiServer.listen(AI_PORT, '127.0.0.1', resolve))
  const userData = path.join(os.tmpdir(), 'shopilot-assistant-' + Date.now())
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

    const configured = await ui.eval(`return await window.shopilot.ai.configSet({ endpoint: 'http://127.0.0.1:${AI_PORT}/v1/chat/completions', model: 'fixture-chat', timeoutMs: 20000 })`)
    const keyed = await ui.eval(`return await window.shopilot.ai.setKey('fixture-key')`)
    check('AI 配置与 Key 可写入（本地假端点）', configured.ok === true && keyed.ok === true, JSON.stringify(keyed.error || null))

    const created = await ui.eval(`return await window.shopilot.store.create({ name: '助手验收店', platform: '抖店', adminUrl: 'https://fxg.jinritemai.com' })`)
    if (!created.ok) throw new Error('创建店铺失败：' + JSON.stringify(created.error))
    const storeId = created.data.id
    await sleep(500)
    const opened = await ui.eval(`return await window.shopilot.browser.open(${JSON.stringify(storeId)}, { display: false })`)
    check('验收店铺已创建', opened.ok === true, JSON.stringify(opened.error || null))
    // 通过原始 IPC 建店不会更新渲染层 Pinia；重载一次让工作台按真实启动路径加载店铺列表。
    await ui.eval(`location.reload(); return true`).catch(() => undefined)
    await sleep(3200)

    await waitFor(ui, `!!document.querySelector('[data-test="nav-assistant"]')`, 15000)
    await ui.eval(`document.querySelector('[data-test="nav-assistant"]')?.click(); await new Promise(r => setTimeout(r, 900)); return true`)
    const pageReady = await waitFor(ui, `!!document.querySelector('[data-test="unified-assistant-page"]')`, 12000)
    check('从左侧导航进入 AI 电商助手页面', pageReady === true)
    check('页面文案说明场景与能力边界', await ui.eval(`return /经营诊断/.test(document.querySelector('.assistant-page-head')?.innerText || '') && /不读取平台数据/.test(document.querySelector('.assistant-page-head')?.innerText || '')`))

    const shape = await ui.eval(`return {
      modes: [...document.querySelectorAll('.mode-chip')].map(b => b.textContent.trim()),
      starters: [...document.querySelectorAll('[data-test="agent-starter"]')].map(b => b.innerText.replace(/\\s+/g, ' ').trim()),
      storeOptions: [...document.querySelectorAll('.composer-context select option')].map(o => o.textContent.trim()),
      hasComposer: !!document.querySelector('.agent-composer textarea'),
      hasSend: !!document.querySelector('.agent-send')
    }`)
    check('六个场景入口与两条开场提示齐备',
      shape.modes.join(',') === '通用咨询,经营诊断,商品文案,客服话术,活动策划,数据分析' && shape.starters.length === 2,
      JSON.stringify(shape))
    check('店铺背景选择包含验收店铺且默认不附带',
      shape.storeOptions[0] === '不附带' && shape.storeOptions.some(text => text.includes('助手验收店')),
      JSON.stringify(shape.storeOptions))
    check('输入区与发送按钮存在', shape.hasComposer && shape.hasSend)

    await ui.eval(`document.querySelector('[data-test="agent-mode-diagnosis"]')?.click(); await new Promise(r => setTimeout(r, 300)); return true`)
    const modeState = await ui.eval(`return {
      active: document.querySelector('[data-test="agent-mode-diagnosis"]')?.classList.contains('active') === true,
      starters: [...document.querySelectorAll('[data-test="agent-starter"]')].map(b => b.querySelector('strong')?.textContent.trim())
    }`)
    check('切到「经营诊断」后场景高亮、开场提示跟着切换',
      modeState.active && modeState.starters.includes('转化下滑排查'), JSON.stringify(modeState))

    const storeSelected = await ui.eval(`
      const select = document.querySelector('.composer-context select')
      const option = [...select.options].find(o => o.textContent.includes('助手验收店'))
      select.value = option.value
      select.dispatchEvent(new Event('change', { bubbles: true }))
      await new Promise(r => setTimeout(r, 250))
      return { value: select.value, note: document.querySelector('[data-test="agent-chat-only"]')?.innerText || '' }
    `)
    check('选择店铺后上下文提示显示店铺名称（仅名称/平台）',
      storeSelected.value === storeId && /助手验收店/.test(storeSelected.note), JSON.stringify(storeSelected))

    await ui.eval(`document.querySelector('[data-test="agent-starter"]')?.click(); return true`)
    const replied = await waitFor(ui, `[...document.querySelectorAll('.message-rich')].some(el => el.innerText.includes('排查顺序'))`, 25000)
    const replyShape = await ui.eval(`return {
      html: document.querySelector('.message-rich')?.innerHTML || '',
      text: document.querySelector('.message-rich')?.innerText || '',
      copy: !!document.querySelector('[data-test="agent-copy-message"]'),
      meta: [...document.querySelectorAll('.message-meta')].map(el => el.textContent.trim()).pop() || ''
    }`)
    check('假 AI 返回后助手消息渲染成功', replied === true, replyShape.text.slice(0, 80))
    check('回复按受限富文本渲染（标题/列表/粗体/行内代码）',
      replyShape.html.includes('md-heading') && replyShape.html.includes('<strong>曝光量</strong>') &&
      replyShape.html.includes('<code>点击率</code>') && replyShape.html.includes('<ul>'),
      replyShape.html.slice(0, 160))
    check('回复带模型/耗时信息与复制入口', /fixture-chat/.test(replyShape.meta) && replyShape.copy === true, replyShape.meta)
    try {
      const shot = await ui.send('Page.captureScreenshot', { format: 'png' })
      fs.mkdirSync(path.join(ROOT, 'artifacts'), { recursive: true })
      fs.writeFileSync(path.join(ROOT, 'artifacts', 'assistant-acceptance-full.png'), Buffer.from(shot.data, 'base64'))
    } catch { /* 截图失败不影响功能断言 */ }

    const sent = lastAiBody ? JSON.parse(lastAiBody.messages?.find(m => m.role === 'user')?.content || '{}') : null
    check('请求只带对话、场景与店铺名称/平台，不带页面/任务/数据',
      sent && sent.mode === 'diagnosis' && sent.storeContext?.name === '助手验收店' &&
      sent.storeContext?.platform === '抖店' && !('actions' in sent) && !('page' in sent) && !('stores' in sent),
      JSON.stringify(sent && { mode: sent.mode, store: sent.storeContext }))

    await waitFor(ui, `document.querySelector('.agent-send')?.textContent.includes('发送') && !document.querySelector('.agent-send')?.disabled`, 15000)
    failMode = true
    const statsBefore = { requestCount, failMode }
    await ui.eval(`
      const area = document.querySelector('.agent-composer textarea')
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set
      setter.call(area, '再帮我看看主图问题')
      area.dispatchEvent(new Event('input', { bubbles: true }))
      await new Promise(r => setTimeout(r, 120))
      document.querySelector('.agent-send')?.click()
      return true
    `)
    const failed = await waitFor(ui, `!!document.querySelector('.agent-error')`, 15000)
    const errorText = await ui.eval(`return document.querySelector('.agent-error')?.innerText || ''`)
    const statsAfter = { requestCount, failMode }
    check('模型失败时显示错误码与可操作建议', failed && /AI_[A-Z_]+/.test(errorText) && /重试上一条/.test(errorText), JSON.stringify({ errorText: errorText.slice(0, 160), statsBefore, statsAfter }))
    failMode = false
    await ui.eval(`document.querySelector('[data-test="agent-retry"]')?.click(); return true`)
    const retried = await waitFor(ui, `document.querySelectorAll('.message-rich').length >= 2 && !document.querySelector('.agent-error')`, 25000)
    const retryState = await ui.eval(`return {
      rich: document.querySelectorAll('.message-rich').length,
      users: document.querySelectorAll('.timeline-item.user').length,
      error: document.querySelector('.agent-error')?.innerText || '',
      busy: document.querySelector('.agent-send')?.textContent || ''
    }`)
    check('重试上一条不会重复插入用户消息并最终成功', retried === true && retryState.users === 2, JSON.stringify({ ...retryState, requestCount, failMode }))

    await ui.eval(`
      window.confirm = () => true
      document.querySelector('[data-test="agent-clear"]')?.click()
      await new Promise(r => setTimeout(r, 400))
      return true
    `)
    const cleared = await ui.eval(`return {
      messages: document.querySelectorAll('.timeline-item').length,
      empty: /开始一段电商对话/.test(document.querySelector('.agent-empty')?.innerText || ''),
      clearButton: !!document.querySelector('[data-test="agent-clear"]')
    }`)
    check('「新对话」清空当前上下文并回到开场提示', cleared.messages === 0 && cleared.empty === true && cleared.clearButton === false, JSON.stringify(cleared))
    try {
      const shot = await ui.send('Page.captureScreenshot', { format: 'png' })
      fs.writeFileSync(path.join(ROOT, 'artifacts', 'assistant-acceptance-empty.png'), Buffer.from(shot.data, 'base64'))
    } catch { /* 截图失败不影响功能断言 */ }
  } catch (error) {
    check('验收执行', false, String(error?.message || error))
    if (appLog) console.log(appLog.slice(-1200))
  } finally {
    try { ui?.close() } catch { /* ignore */ }
    try { child.kill() } catch { /* ignore */ }
    await sleep(1000)
    aiServer.close()
  }

  const passed = checks.filter(item => item.pass).length
  console.log(`\n通过 ${passed}/${checks.length}`)
  if (passed < checks.length) {
    console.log('失败项: ' + checks.filter(item => !item.pass).map(item => item.name).join('; '))
    process.exitCode = 1
  } else {
    console.log('ASSISTANT_ACCEPTANCE_PASSED')
  }
}

main().catch(error => { console.error('VERIFY_CRASH', error); try { aiServer.close() } catch { /* ignore */ } process.exit(2) })

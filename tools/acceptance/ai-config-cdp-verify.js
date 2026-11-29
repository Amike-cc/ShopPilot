/**
 * AI 配置页验收（2026-11-20 / 0.9.51）
 *
 * 真机启动应用（独立 userData + CDP）+ 本地假 AI 端点，验证：
 *   1) 文本/生图两张卡片、服务商预设、秒级超时、Key 显示/隐藏；
 *   2) 未保存修改提示、放弃更改、空地址被拒；
 *   3) 保存文本/生图配置（含 Key、超时换算）；
 *   4) 获取模型列表、筛选模型、测试连通性；
 *   5) 生图沿用文本地址；
 *   6) 切页签时未保存修改会确认，确认离开后草稿回滚。
 *
 * 运行：node tools/acceptance/ai-config-cdp-verify.js
 */
const { spawn } = require('child_process')
const http = require('http')
const path = require('path')
const fs = require('fs')
const os = require('os')
const { resolveApp, appArgs, childEnv } = require('./app-launch')

const ROOT = path.resolve(__dirname, '../..')
const PORT = Number(process.env.SHOPILOT_AI_CONFIG_CDP_PORT || 9400)
const AI_PORT = Number(process.env.SHOPILOT_AI_CONFIG_AI_PORT || 9401)
/** 实际发出的请求（不止看界面文案）：用于证明"测试连接/获取模型"真的打到了接口。 */
const aiRequests = []
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

const aiServer = http.createServer(async (req, res) => {
  // 只读 GET，不需要请求体；仍把流读完，避免连接被半开请求占住。
  for await (const _chunk of req) { /* drain */ }
  aiRequests.push({ method: String(req.method || ''), url: String(req.url || '') })
  if (req.url.startsWith('/v1/models')) {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ object: 'list', data: [{ id: 'fixture-chat' }, { id: 'fixture-chat-pro' }, { id: 'fixture-image' }] }))
    return
  }
  if (req.url.startsWith('/v1/chat/completions')) {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({
      id: 'chatcmpl-fixture',
      object: 'chat.completion',
      model: 'fixture-chat',
      choices: [{ index: 0, message: { role: 'assistant', content: '可用' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 8, completion_tokens: 2, total_tokens: 10 }
    }))
    return
  }
  res.writeHead(404)
  res.end('not found')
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
      // 只认本地 UI 页：店铺页面也可能是 .../index.html（如 chat-merchant/index.html#/），
      // 按 index.html 模糊匹配会偶发连到 guest 上，测的就不是设置页了。
      const target = list.find(item => item.type === 'page' && /^file:\/\/.*\/renderer\/index\.html/.test(String(item.url || '')))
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

function setInputExpr(selector, value) {
  return `
    const el = document.querySelector(${JSON.stringify(selector)})
    if (!el) throw new Error('找不到 ${selector}')
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
    setter.call(el, ${JSON.stringify(value)})
    el.dispatchEvent(new Event('input', { bubbles: true }))
    el.dispatchEvent(new Event('change', { bubbles: true }))
    await new Promise(r => setTimeout(r, 120))
    return el.value
  `
}

async function main() {
  await new Promise(resolve => aiServer.listen(AI_PORT, '127.0.0.1', resolve))
  const userData = path.join(os.tmpdir(), 'shopilot-ai-config-' + Date.now())
  fs.mkdirSync(userData, { recursive: true })
  const appInfo = resolveApp(ROOT)
  const child = spawn(appInfo.executable, appArgs(ROOT, appInfo, { port: PORT, userData }), {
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
    await ui.eval(`document.querySelector('[data-test="settings-open-btn"]')?.click(); await new Promise(r => setTimeout(r, 800)); return true`)
    await ui.eval(`document.querySelector('[data-test="settings-tab-ai"]')?.click(); await new Promise(r => setTimeout(r, 700)); return true`)
    const ready = await waitFor(ui, `!!document.querySelector('[data-test="text-ai-config"]') && !document.querySelector('[data-test="ai-endpoint"]')?.disabled`, 15000)
    check('AI 配置页加载出文本/生图两张卡片', ready && await ui.eval(`return !!document.querySelector('[data-test="image-ai-config"]')`))

    const shape = await ui.eval(`return {
      providers: [...document.querySelectorAll('[data-test="ai-provider"] option')].map(o => o.textContent.trim()),
      imageProviders: [...document.querySelectorAll('[data-test="image-ai-provider"] option')].map(o => o.textContent.trim()),
      textTimeout: document.querySelector('[data-test="ai-timeout"]')?.value,
      imageTimeout: document.querySelector('[data-test="image-ai-timeout"]')?.value,
      keyType: document.querySelector('[data-test="ai-key"]')?.type,
      hasReveal: !!document.querySelector('[data-test="ai-key-reveal"]'),
      hasImageReveal: !!document.querySelector('[data-test="image-ai-key-reveal"]'),
      saveDisabled: document.querySelector('[data-test="settings-save"]')?.disabled
    }`)
    check('文本服务商预设齐备，默认超时以秒展示', shape.providers.length >= 8 && shape.textTimeout === '30', JSON.stringify({ providers: shape.providers.length, textTimeout: shape.textTimeout }))
    check('生图有独立服务商预设与秒级超时', shape.imageProviders.length >= 2 && Number(shape.imageTimeout) >= 3, JSON.stringify({ imageProviders: shape.imageProviders, imageTimeout: shape.imageTimeout }))
    check('两个 Key 默认隐藏且可切换显示', shape.keyType === 'password' && shape.hasReveal && shape.hasImageReveal)
    check('无改动时保存按钮禁用', shape.saveDisabled === true, String(shape.saveDisabled))

    await ui.eval(setInputExpr('[data-test="ai-endpoint"]', 'http://127.0.0.1:' + AI_PORT + '/v1'))
    const dirty = await ui.eval(`return {
      badge: !!document.querySelector('[data-test="ai-unsaved"]'),
      discard: !!document.querySelector('.ai-card-discard'),
      saveDisabled: document.querySelector('[data-test="settings-save"]')?.disabled
    }`)
    check('修改后出现未保存提示、保存按钮可用', dirty.badge && dirty.discard && dirty.saveDisabled === false, JSON.stringify(dirty))

    await ui.eval(`document.querySelector('.ai-card-discard')?.click(); await new Promise(r => setTimeout(r, 200)); return true`)
    const discarded = await ui.eval(`return {
      endpoint: document.querySelector('[data-test="ai-endpoint"]')?.value,
      badge: !!document.querySelector('[data-test="ai-unsaved"]'),
      saveDisabled: document.querySelector('[data-test="settings-save"]')?.disabled
    }`)
    check('放弃更改恢复已保存值并重新禁用保存', discarded.badge === false && discarded.saveDisabled === true && discarded.endpoint !== 'http://127.0.0.1:' + AI_PORT + '/v1', JSON.stringify(discarded))

    await ui.eval(setInputExpr('[data-test="ai-endpoint"]', ''))
    await ui.eval(`document.querySelector('[data-test="settings-save"]')?.click(); await new Promise(r => setTimeout(r, 300)); return true`)
    const emptyError = await ui.eval(`return document.querySelector('[data-test="ai-msg"]')?.innerText || ''`)
    check('文本地址为空时拒绝保存并给出明确提示', /请填写.*地址/.test(emptyError), emptyError.slice(0, 100))
    await ui.eval(`document.querySelector('.ai-card-discard')?.click(); await new Promise(r => setTimeout(r, 200)); return true`)

    await ui.eval(setInputExpr('[data-test="ai-endpoint"]', 'http://127.0.0.1:' + AI_PORT + '/v1'))
    await ui.eval(setInputExpr('[data-test="ai-model"]', 'fixture-chat-pro'))
    await ui.eval(setInputExpr('[data-test="ai-timeout"]', '60'))
    await ui.eval(setInputExpr('[data-test="ai-key"]', 'fixture-key-12345'))
    await ui.eval(`document.querySelector('[data-test="ai-key-reveal"]')?.click(); await new Promise(r => setTimeout(r, 120)); return true`)
    const revealed = await ui.eval(`return document.querySelector('[data-test="ai-key"]')?.type`)
    check('Key 显示按钮把输入框切为明文', revealed === 'text', String(revealed))
    await ui.eval(`document.querySelector('[data-test="settings-save"]')?.click(); return true`)
    const savedText = await waitFor(ui, `document.querySelector('[data-test="ai-msg"]')?.innerText.includes('已保存')`, 10000)
    const textCfg = await ui.eval(`return await window.shopilot.ai.configGet()`)
    check('文本配置保存成功（含 Key、秒转毫秒）',
      savedText && textCfg.ok && textCfg.data.endpoint.includes(':' + AI_PORT) &&
      textCfg.data.model === 'fixture-chat-pro' && textCfg.data.timeoutMs === 60000 && textCfg.data.hasKey === true,
      JSON.stringify(textCfg.data && { endpoint: textCfg.data.endpoint, model: textCfg.data.model, timeoutMs: textCfg.data.timeoutMs, hasKey: textCfg.data.hasKey }))

    await ui.eval(`document.querySelector('[data-test="ai-models-btn"]')?.click(); return true`)
    const modelsReady = await waitFor(ui, `!!document.querySelector('[data-test="ai-model-filter"]')`, 15000)
    const modelCount = await ui.eval(`return [...document.querySelectorAll('[data-test="ai-model-pick"] option')].length`)
    await ui.eval(setInputExpr('[data-test="ai-model-filter"]', 'pro'))
    const filtered = await ui.eval(`return [...document.querySelectorAll('[data-test="ai-model-pick"] option')].map(o => o.textContent.trim())`)
    check('获取文本模型并可按关键词筛选', modelsReady && modelCount === 4 && filtered.includes('fixture-chat-pro') && !filtered.includes('fixture-image'), JSON.stringify({ modelCount, filtered }))
    await ui.eval(`const s=document.querySelector('[data-test="ai-model-pick"]'); s.value='fixture-chat-pro'; s.dispatchEvent(new Event('change',{bubbles:true})); await new Promise(r => setTimeout(r, 150)); return true`)
    check('选择模型后回填到模型名输入框', await ui.eval(`return document.querySelector('[data-test="ai-model"]')?.value === 'fixture-chat-pro'`))

    await ui.eval(`document.querySelector('[data-test="ai-test"]')?.click(); return true`)
    const testOk = await waitFor(ui, `document.querySelector('[data-test="ai-msg"]')?.innerText.includes('连接成功')`, 15000)
    check('文本接口测试成功并显示模型与耗时', testOk === true, await ui.eval(`return document.querySelector('[data-test="ai-msg"]')?.innerText || ''`))
    // 不只看界面文案：假端点必须真的收到 /chat/completions 请求，否则"硬编码成功文案"也能过。
    check('文本测试真的打到了 /chat/completions', aiRequests.some(item => item.method === 'POST' && item.url.startsWith('/v1/chat/completions')), JSON.stringify(aiRequests.slice(-4)))

    await ui.eval(`const s=document.querySelector('[data-test="image-ai-provider"]'); s.value='openai'; s.dispatchEvent(new Event('change',{bubbles:true})); await new Promise(r => setTimeout(r, 200)); return true`)
    const presetImageEndpoint = await ui.eval(`return document.querySelector('[data-test="image-ai-endpoint"]')?.value || ''`)
    check('选择生图服务商预设会填入地址与参考模型', presetImageEndpoint === 'https://api.openai.com/v1', presetImageEndpoint)
    await ui.eval(`document.querySelector('[data-test="image-use-text-endpoint"]')?.click(); await new Promise(r => setTimeout(r, 200)); return true`)
    const copiedEndpoint = await ui.eval(`return document.querySelector('[data-test="image-ai-endpoint"]')?.value || ''`)
    check('「沿用文本地址」把文本 API 地址填入生图配置', copiedEndpoint.includes(':' + AI_PORT), copiedEndpoint)

    await ui.eval(setInputExpr('[data-test="image-ai-model"]', 'fixture-image'))
    await ui.eval(setInputExpr('[data-test="image-ai-timeout"]', '180'))
    await ui.eval(setInputExpr('[data-test="image-ai-key"]', 'image-key-12345'))
    await ui.eval(`document.querySelector('[data-test="image-ai-save"]')?.click(); return true`)
    const savedImage = await waitFor(ui, `document.querySelector('[data-test="image-ai-config"] .settings-note.ok')?.innerText.includes('已保存')`, 10000)
    const imageCfg = await ui.eval(`return await window.shopilot.ai.configGet()`)
    check('生图配置独立保存（地址/模型/超时/Key）',
      savedImage && imageCfg.ok && imageCfg.data.imageEndpoint.includes(':' + AI_PORT) &&
      imageCfg.data.imageModel === 'fixture-image' && imageCfg.data.imageTimeoutMs === 180000 && imageCfg.data.hasImageKey === true,
      JSON.stringify(imageCfg.data && { endpoint: imageCfg.data.imageEndpoint, model: imageCfg.data.imageModel, timeout: imageCfg.data.imageTimeoutMs, key: imageCfg.data.hasImageKey }))

    await ui.eval(`document.querySelector('[data-test="image-ai-models-btn"]')?.click(); return true`)
    const imageModelsReady = await waitFor(ui, `!!document.querySelector('[data-test="image-ai-model-filter"]')`, 15000)
    check('获取生图模型列表可用', imageModelsReady === true)
    const modelRequestsBeforeImageTest = aiRequests.filter(item => item.method === 'GET' && item.url.startsWith('/v1/models')).length
    await ui.eval(`document.querySelector('[data-test="image-ai-test"]')?.click(); return true`)
    const imageTestOk = await waitFor(ui, `document.querySelector('[data-test="image-ai-config"]')?.innerText.includes('生图接口可用')`, 15000)
    check('生图接口测试成功（只读 /models）', imageTestOk === true)
    check('生图测试真的发出了 GET /models（未调用付费生图端点）',
      aiRequests.filter(item => item.method === 'GET' && item.url.startsWith('/v1/models')).length > modelRequestsBeforeImageTest &&
      !aiRequests.some(item => item.method === 'POST' && item.url.includes('/images/')),
      JSON.stringify(aiRequests.slice(-4)))

    // 未保存修改离开确认：先拒绝、再同意，并确认草稿回滚到已保存值
    await ui.eval(setInputExpr('[data-test="ai-endpoint"]', 'http://127.0.0.1:' + AI_PORT + '/v1/changed'))
    await ui.eval(`window.confirm = () => false; document.querySelector('[data-test="settings-tab-security"]')?.click(); await new Promise(r => setTimeout(r, 300)); return true`)
    const stayed = await ui.eval(`return !!document.querySelector('[data-test="settings-ai"]') && !document.querySelector('[data-test="settings-security"]')`)
    check('未保存修改时拒绝确认会留在 AI 配置页', stayed === true)
    await ui.eval(`window.confirm = () => true; document.querySelector('[data-test="settings-tab-security"]')?.click(); await new Promise(r => setTimeout(r, 400)); return true`)
    const moved = await ui.eval(`return !!document.querySelector('[data-test="settings-security"]')`)
    await ui.eval(`document.querySelector('[data-test="settings-tab-ai"]')?.click(); await new Promise(r => setTimeout(r, 500)); return true`)
    const rolledBack = await ui.eval(`return document.querySelector('[data-test="ai-endpoint"]')?.value || ''`)
    check('确认离开后 AI 草稿回滚到已保存值', moved && rolledBack === 'http://127.0.0.1:' + AI_PORT + '/v1', rolledBack)

    /*
     * 侧栏导航离开：设置页作为整页挂在 DashboardView 里，点侧栏会直接卸载组件，
     * 不经过页内「关闭」。0.9.51 的草稿保护在这里是漏的，本版补了外层守卫。
     */
    await ui.eval(setInputExpr('[data-test="ai-endpoint"]', 'http://127.0.0.1:' + AI_PORT + '/v1/sidebar'))
    await ui.eval(`window.confirm = () => false; document.querySelector('[data-test="nav-overview"]')?.click(); await new Promise(r => setTimeout(r, 400)); return true`)
    const stayedAfterSidebar = await ui.eval(`return {
      stillSettings: !!document.querySelector('[data-test="settings-ai"]'),
      endpoint: document.querySelector('[data-test="ai-endpoint"]')?.value || ''
    }`)
    check('侧栏导航离开时拒绝确认会留在设置页且草稿保留',
      stayedAfterSidebar.stillSettings === true && stayedAfterSidebar.endpoint.endsWith('/v1/sidebar'), JSON.stringify(stayedAfterSidebar))

    await ui.eval(`window.confirm = () => true; document.querySelector('[data-test="nav-overview"]')?.click(); await new Promise(r => setTimeout(r, 600)); return true`)
    check('确认后侧栏导航可以离开设置页', await ui.eval(`return !document.querySelector('[data-test="settings-ai"]')`) === true)
    await ui.eval(`document.querySelector('[data-test="settings-open-btn"]')?.click(); await new Promise(r => setTimeout(r, 300)); document.querySelector('[data-test="settings-tab-ai"]')?.click(); await new Promise(r => setTimeout(r, 700)); return true`)
    const reopenedEndpoint = await ui.eval(`return document.querySelector('[data-test="ai-endpoint"]')?.value || ''`)
    check('重新进入设置页显示已保存值（侧栏离开的草稿已回滚）', reopenedEndpoint === 'http://127.0.0.1:' + AI_PORT + '/v1', reopenedEndpoint)

    try {
      const shot = await ui.send('Page.captureScreenshot', { format: 'png' })
      fs.mkdirSync(path.join(ROOT, 'artifacts'), { recursive: true })
      fs.writeFileSync(path.join(ROOT, 'artifacts', 'ai-config-acceptance.png'), Buffer.from(shot.data, 'base64'))
    } catch { /* 截图失败不影响断言 */ }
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
    console.log('AI_CONFIG_ACCEPTANCE_PASSED')
  }
}

main().catch(error => { console.error('VERIFY_CRASH', error); try { aiServer.close() } catch { /* ignore */ } process.exit(2) })

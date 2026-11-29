/**
 * 对话生图真机验收（2026-11-14 / 0.9.34）
 *
 * 不消耗用户真实生图额度：启动独立 userData 的 ShopPilot，把生图接口指向本机 mock
 * （仅 127.0.0.1 允许 http），走真实的「渲染层 → preload → 主进程 fetch → 结果上屏」链路。
 *
 * 覆盖：
 *   1) 侧栏独立入口 / 页面模型状态；
 *   2) 第一轮纯文字生图，结果图真实渲染；
 *   3) 「基于这张改」把结果作为参考图，第二轮请求走 /images/edits 且带 multipart image；
 *   4) 生成中禁止离开的 busy 接线（只做 UI 状态观察，不强行切页）。
 *
 * 运行：node tools/acceptance/chat-image-cdp-verify.js
 */
const { spawn } = require('child_process')
const path = require('path')
const fs = require('fs')
const os = require('os')
const http = require('http')
const { childEnv } = require('./app-launch')

const ROOT = path.resolve(__dirname, '../..')
const PORT = Number(process.env.SHOPILOT_CHAT_IMAGE_CDP_PORT || 9391)
const MOCK_PORT = Number(process.env.SHOPILOT_CHAT_IMAGE_MOCK_PORT || 9392)
const RUNTIME = process.env.SHOPILOT_RUNTIME_EXE || 'D:\\ShopPilot-runtime\\electron.exe'
const OUT = path.join(ROOT, 'artifacts', 'chat-image')
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

class CDP {
  constructor(url) {
    this.ws = new WebSocket(url)
    this.id = 0
    this.pending = new Map()
    this.listeners = new Map()
    this.ready = new Promise((resolve, reject) => { this.ws.onopen = resolve; this.ws.onerror = reject })
    this.ws.onmessage = event => {
      const message = JSON.parse(event.data)
      if (!message.id) {
        const handlers = this.listeners.get(message.method)
        if (handlers) for (const handler of handlers) handler(message.params || {})
        return
      }
      if (!this.pending.has(message.id)) return
      const pending = this.pending.get(message.id)
      this.pending.delete(message.id)
      message.error ? pending.reject(new Error(message.error.message)) : pending.resolve(message.result)
    }
  }
  /** 订阅 CDP 事件（诊断页面告警用） */
  on(method, handler) {
    if (!this.listeners.has(method)) this.listeners.set(method, new Set())
    this.listeners.get(method).add(handler)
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

async function findUi(timeoutMs = 30000) {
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

async function click(ui, selector) {
  return ui.eval(`const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return false; el.click(); return true`)
}
async function setText(ui, selector, value) {
  return ui.eval(`
    const el = document.querySelector(${JSON.stringify(selector)})
    if (!el) return false
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
    const setter = Object.getOwnPropertyDescriptor(proto, 'value').set
    setter.call(el, ${JSON.stringify(value)})
    el.dispatchEvent(new Event('input', { bubbles: true }))
    return true
  `)
}
async function waitFor(ui, expression, timeoutMs = 20000) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    if (await ui.eval(expression)) return true
    await sleep(300)
  }
  return false
}

function startMockServer() {
  const sample = fs.readFileSync(path.join(ROOT, 'tools/acceptance/fixtures/product-sample.jpg'))
  const b64 = sample.toString('base64')
  const requests = []
  /** 重试用例：同一个带 RETRY_ONCE 标记的提示词，第一次故意 500，之后正常 */
  let retryFailures = 0
  const server = http.createServer((req, res) => {
    let body = ''
    req.on('data', chunk => { body += chunk.toString('binary') })
    req.on('end', () => {
      const contentType = String(req.headers['content-type'] || '')
      const imageFields = (body.match(/name="image"/g) || []).length
      requests.push({ method: req.method, url: req.url, contentType, hasImageField: imageFields > 0, imageFields })
      if (req.method !== 'POST' || !/images\/(generations|edits)/.test(String(req.url))) {
        res.writeHead(404, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: { message: 'not found' } }))
        return
      }
      // multipart 里中文是 utf8 字节，用 latin1 读到的 body 也能匹配 ASCII 标记
      if (body.includes('SLOW_IMAGE')) {
        // 取消用例：上游"很慢"，给用户留出点取消的时间窗
        setTimeout(() => {
          try {
            res.writeHead(200, { 'content-type': 'application/json' })
            res.end(JSON.stringify({ model: 'mock-image', data: [{ b64_json: b64, mime_type: 'image/jpeg' }] }))
          } catch { /* 客户端已中止：socket 关了，写不进去是预期的 */ }
        }, 5000)
        return
      }
      if (body.includes('RETRY_ONCE') && retryFailures === 0) {
        retryFailures += 1
        res.writeHead(500, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: { message: 'mock 500（首次故意失败）' } }))
        return
      }
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ model: 'mock-image', data: [{ b64_json: b64, mime_type: 'image/jpeg' }] }))
    })
  })
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(MOCK_PORT, '127.0.0.1', () => resolve({ server, requests }))
  })
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true })
  if (!fs.existsSync(RUNTIME)) throw new Error(`找不到验收运行时：${RUNTIME}`)
  /** 粘贴用例的载荷：复用验收夹具（真 JPEG，走 File → FileReader → data URL 全链路） */
  const PASTE_B64 = fs.readFileSync(path.join(ROOT, 'tools/acceptance/fixtures/product-sample.jpg')).toString('base64')
  const mock = await startMockServer()
  const userData = path.join(os.tmpdir(), 'shopilot-chat-image-' + Date.now())
  fs.mkdirSync(userData, { recursive: true })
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
    const consoleErrors = []
    ui.on('Runtime.consoleAPICalled', params => {
      if (params && params.type === 'error') consoleErrors.push((params.args || []).map(a => String(a.value ?? a.description ?? '')).join(' ').slice(0, 300))
      if (params && params.type === 'warning') consoleErrors.push('[warn] ' + (params.args || []).map(a => String(a.value ?? a.description ?? '')).join(' ').slice(0, 300))
    })
    ui.on('Runtime.exceptionThrown', params => consoleErrors.push('[exception] ' + String(params?.exceptionDetails?.exception?.description || '').slice(0, 300)))
    await ui.send('Runtime.enable', {})
    await ui.send('Page.enable', {})
    await sleep(1200)
    const endpoint = `http://127.0.0.1:${MOCK_PORT}/v1`
    const configured = await ui.eval(`return await window.shopilot.ai.imageConfigSet({ endpoint: ${JSON.stringify(endpoint)}, model: 'mock-image', timeoutMs: 20000 })`)
    const keyed = await ui.eval(`return await window.shopilot.ai.setImageKey('acceptance-key')`)
    check('本机 mock 生图配置写入成功', configured.ok === true && keyed.ok === true, JSON.stringify({ configured, keyed }))

    const entered = await click(ui, '[data-test="nav-chat-image"]')
    const ready = await waitFor(ui, `return Boolean(document.querySelector('[data-test="chat-image-page"]'))`, 12000)
    check('侧栏可进入独立的「对话生图」页面', entered && ready)
    const modelText = await ui.eval(`return document.querySelector('[data-test="chat-image-model"]')?.textContent || ''`)
    check('页面显示真实生图模型', modelText.includes('mock-image'), modelText)

    // 2026-11-16 重构：比例/张数搬进输入框上方，成为可直接改的控制条
    // 2026-11-17 按设计稿：整块输入卡底排 = 模式 / 模型 / 比例 / 张数 / 发送
    const control = await ui.eval(`
      const bar = document.querySelector('[data-test="chat-image-composer-meta"]')
      const ratio = bar && bar.querySelector('[data-test="chat-image-ratio"]')
      const count = bar && bar.querySelector('[data-test="chat-image-count"]')
      const model = bar && bar.querySelector('[data-test="chat-image-model"]')
      const composer = document.querySelector('.ci-composer')
      return {
        inBar: Boolean(ratio && count),
        modelInBar: Boolean(model),
        insideComposer: Boolean(composer && composer.contains(bar)),
        ratio: ratio ? ratio.value : '',
        count: count ? count.value : '',
        model: model ? (model.textContent || '').trim() : ''
      }
    `)
    check('比例/张数/模型同处输入卡底排',
      control.inBar && control.modelInBar && control.insideComposer && control.ratio === '1:1' && control.count === '1' && control.model.includes('mock-image'),
      JSON.stringify(control))

    await setText(ui, '[data-test="chat-image-input"]', '白色背景的帆布托特包商品主图，柔和阴影')
    const sent = await click(ui, '[data-test="chat-image-send"]')
    const first = await waitFor(ui, `return document.querySelectorAll('[data-test="chat-image-assistant-message"]').length >= 1`, 25000)
    check('第一轮发送并返回消息', sent && first)
    const firstImage = await ui.eval(`
      const img = document.querySelector('[data-test="chat-image-assistant-message"] img')
      return { src: String(img?.src || '').slice(0, 32), naturalWidth: Number(img?.naturalWidth || 0), error: document.querySelector('[data-test="chat-image-assistant-message"] [role="alert"]')?.textContent || '' }
    `)
    check('第一轮结果图真实渲染（data URL + 已解码）', firstImage.src.startsWith('data:image/') && firstImage.naturalWidth > 0, JSON.stringify(firstImage))
    check('纯文字请求走 /images/generations', mock.requests.some(item => /images\/generations/.test(item.url) && !item.hasImageField), JSON.stringify(mock.requests))

    // 2026-11-15：每轮参数（模型 · 比例 · 张数）要显示在对话里
    const paramText = await ui.eval(`
      const squeeze = el => el ? (el.textContent || '').replace(/\\s+/g, ' ').trim() : ''
      return {
        message: squeeze(document.querySelector('[data-test="chat-image-message-params"]')),
        count: document.querySelectorAll('[data-test="chat-image-message-params"]').length
      }
    `)
    check('助手消息里显示「模型 · 比例 · 张数」',
      paramText.message.includes('mock-image') && paramText.message.includes('1 : 1 方图') && paramText.message.includes('1 张'),
      JSON.stringify(paramText))
    check('每条生成消息各带一份参数（不是只显示最新一条）', paramText.count === 1, JSON.stringify({ count: paramText.count }))

    // 2026-11-17 用户要求「生成的所有图片都要放在素材库中」：生成后自动入库，不需要点任何按钮
    const autoSaved = await waitFor(ui, `
      const result = await window.shopilot.assets.list()
      return result.ok && result.data.items.some(item => item.source === 'chat-image')
    `, 20000)
    const libraryState = await ui.eval(`
      const result = await window.shopilot.assets.list()
      const item = result.ok ? result.data.items.find(entry => entry.source === 'chat-image') : null
      const badge = document.querySelector('[data-test^="chat-image-asset-saved-"]')
      return {
        item: item ? { name: item.name, tags: item.tags, source: item.source } : null,
        badge: badge ? (badge.textContent || '').trim() : '',
        legacyButton: Boolean(document.querySelector('[data-test^="chat-image-to-library-"]')),
        notice: (document.querySelector('.ci-notice')?.textContent || '').trim()
      }
    `)
    check('生成后自动进素材库（无需点击任何按钮）', autoSaved && Boolean(libraryState.item), JSON.stringify(libraryState))
    check('结果卡片显示「已入库」，手动入库按钮已移除', libraryState.badge.includes('已入库') && libraryState.legacyButton === false, JSON.stringify(libraryState))
    check('入库有明确提示（此前 say 未定义，提示永远是空的）', /已存入素材库|库里已有/.test(libraryState.notice), JSON.stringify(libraryState.notice))

    await ui.send('Page.captureScreenshot', { format: 'png' }).then(result => fs.writeFileSync(path.join(OUT, 'chat-image-result.png'), Buffer.from(result.data, 'base64')))

    const useRef = await click(ui, '[data-test^="chat-image-use-reference-"]')
    const refReady = await waitFor(ui, `return Boolean(document.querySelector('[data-test="chat-image-reference"]'))`, 5000)
    check('「基于这张改」把结果设为下一轮参考图', useRef && refReady)

    await setText(ui, '[data-test="chat-image-input"]', '把背景换成海边日落，商品保持不变')
    await click(ui, '[data-test="chat-image-send"]')
    const second = await waitFor(ui, `return document.querySelectorAll('[data-test="chat-image-assistant-message"]').length >= 2`, 25000)
    check('第二轮参考图消息返回', second)
    const editRequest = mock.requests.find(item => /images\/edits/.test(item.url))
    check('参考图请求走 /images/edits 且是 multipart image', Boolean(editRequest?.hasImageField && /multipart\/form-data/i.test(editRequest.contentType)), JSON.stringify(editRequest || null))
    await ui.send('Page.captureScreenshot', { format: 'png' }).then(result => fs.writeFileSync(path.join(OUT, 'chat-image-reference-result.png'), Buffer.from(result.data, 'base64')))

    // ---- 2026-11-16 重构后的对话框能力 ----

    // 1) 点结果图放大，Esc 关闭
    await ui.eval(`document.querySelector('[data-test^="chat-image-result-"]')?.click(); return true`)
    await sleep(500)
    const previewOpen = await ui.eval(`return Boolean(document.querySelector('[data-test="chat-image-preview"]'))`)
    await ui.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 })
    await ui.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 })
    await sleep(500)
    const previewClosed = await ui.eval(`return !document.querySelector('[data-test="chat-image-preview"]')`)
    check('点结果图可放大查看，Esc 关闭', previewOpen && previewClosed, JSON.stringify({ previewOpen, previewClosed }))

    // 2) 失败一键重试：mock 对 RETRY_ONCE 首次返回 500，点重试后替换失败消息并出图
    const beforeRetry = await ui.eval(`return document.querySelectorAll('[data-test="chat-image-assistant-message"]').length`)
    await setText(ui, '[data-test="chat-image-input"]', '请生成 RETRY_ONCE 标记的白色马克杯图')
    await click(ui, '[data-test="chat-image-send"]')
    const failedShown = await waitFor(ui, `return Boolean(document.querySelector('[data-test^="chat-image-retry-"]'))`, 25000)
    check('生成失败时出现「按原参数重试」', failedShown)
    await click(ui, '[data-test^="chat-image-retry-"]')
    // 注意竞态：retry 先删失败消息、再推新消息，中间有一瞬"没有重试按钮"。
    // 只判"按钮消失"会在这里假通过，必须同时等到消息条数回到 beforeRetry + 1。
    const retried = await waitFor(ui, `
      const rows = [...document.querySelectorAll('[data-test="chat-image-assistant-message"]')]
      const last = rows[rows.length - 1]
      return rows.length === ${beforeRetry} + 1 && !document.querySelector('[data-test^="chat-image-retry-"]') && Boolean(last && last.querySelector('img'))
    `, 25000)
    const retryState = await ui.eval(`
      const rows = [...document.querySelectorAll('[data-test="chat-image-assistant-message"]')]
      const last = rows[rows.length - 1]
      return {
        assistants: rows.length,
        users: document.querySelectorAll('[data-test="chat-image-user-message"]').length,
        lastError: last ? (last.querySelector('[role="alert"]')?.textContent || '') : '',
        lastParams: last ? (last.querySelector('[data-test="chat-image-message-params"]')?.textContent || '') : ''
      }
    `)
    check('重试替换失败消息并出图，不重复追加用户消息',
      retried && retryState.assistants === beforeRetry + 1 && retryState.users === retryState.assistants && !retryState.lastError,
      JSON.stringify({ beforeRetry, ...retryState }))
    check('重试沿用原参数（比例/张数没被选择器带跑）', retryState.lastParams.includes('1 : 1 方图') && retryState.lastParams.includes('1 张'), JSON.stringify(retryState.lastParams))

    // 3) 粘贴截图直接作为下一轮参考图（与上传共用同一套校验）；一次粘贴两张
    const beforePaste = await ui.eval(`return document.querySelectorAll('[data-test="chat-image-assistant-message"]').length`)
    const pasted = await ui.eval(`
      const ta = document.querySelector('[data-test="chat-image-input"]')
      const binary = atob(${JSON.stringify(PASTE_B64)})
      const bytes = new Uint8Array(binary.length)
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
      const dt = new DataTransfer()
      dt.items.add(new File([bytes], 'pasted-shot.jpg', { type: 'image/jpeg' }))
      const extra = new Uint8Array(bytes.length + 1)
      extra.set(bytes)
      dt.items.add(new File([extra], 'pasted-style.webp', { type: 'image/webp' }))
      const event = new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })
      ta.dispatchEvent(event)
      await new Promise(r => setTimeout(r, 2000))
      const chip = document.querySelector('[data-test="chat-image-reference"]')
      const err = [...document.querySelectorAll('.ci-config-error')].map(el => (el.textContent || '').trim())
      return {
        chip: Boolean(chip),
        chips: document.querySelectorAll('.ci-ref').length,
        text: (chip?.textContent || '').replace(/\\s+/g, ' ').trim(),
        prevented: event.defaultPrevented,
        errors: err,
        notice: (document.querySelector('.ci-notice')?.textContent || '').trim()
      }
    `)
    check('粘贴两张图片即作为两张参考图', pasted.chip && pasted.chips === 2 && pasted.text.includes('pasted-shot') && pasted.text.includes('pasted-style'), JSON.stringify(pasted))
    await ui.send('Page.captureScreenshot', { format: 'png' }).then(result => fs.writeFileSync(path.join(OUT, 'chat-image-refactor.png'), Buffer.from(result.data, 'base64')))

    // 两张参考图必须都进入 /images/edits 的 multipart
    await setText(ui, '[data-test="chat-image-input"]', '保持两张参考图的主体，融合第二张的光线')
    await click(ui, '[data-test="chat-image-send"]')
    const multiDone = await waitFor(ui, `return document.querySelectorAll('[data-test="chat-image-assistant-message"]').length > ${beforePaste}`, 25000)
    const multiRequests = mock.requests.filter(item => /images\/edits/.test(String(item.url)))
    const multiRequest = multiRequests[multiRequests.length - 1]
    check('两张参考图都进入 /images/edits（multipart image ×2）', Boolean(multiDone) && multiRequest?.imageFields === 2, JSON.stringify({ multiDone, imageFields: multiRequest?.imageFields }))

    // 4) 生成中取消（2026-11-17）：mock 对 SLOW_IMAGE 拖 5 秒，点取消应立刻收尾且不留失败态
    //    先清掉上一步留下的参考图，避免这轮走 /images/edits 干扰判断
    await ui.eval(`
      for (let i = 0; i < 5; i++) {
        const button = document.querySelector('.ci-ref button')
        if (!button) break
        button.click()
        await new Promise(r => setTimeout(r, 80))
      }
      return true
    `)
    await setText(ui, '[data-test="chat-image-input"]', 'SLOW_IMAGE 慢速用例：白色背景的保温杯')
    await click(ui, '[data-test="chat-image-send"]')
    const cancelVisible = await waitFor(ui, `return Boolean(document.querySelector('[data-test="chat-image-cancel"]'))`, 8000)
    const cancelClicked = cancelVisible
      ? await ui.eval(`
          const btn = document.querySelector('[data-test="chat-image-cancel"]')
          if (!btn) return false
          btn.click()
          return true
        `)
      : false
    const cancelled = await waitFor(ui, `return Boolean(document.querySelector('[data-test="chat-image-canceled"]'))`, 12000)
    const cancelState = await ui.eval(`
      const rows = [...document.querySelectorAll('[data-test="chat-image-assistant-message"]')]
      const last = rows[rows.length - 1]
      return {
        canceled: Boolean(document.querySelector('[data-test="chat-image-canceled"]')),
        lastHasImage: Boolean(last && last.querySelector('img')),
        lastHasError: Boolean(last && last.querySelector('[role="alert"]')),
        notice: (document.querySelector('.ci-notice')?.textContent || '').trim(),
        retryable: Boolean(last && last.querySelector('[data-test^="chat-image-retry-"]'))
      }
    `)
    check('生成中可点取消（按钮出现且可点）', cancelVisible && cancelClicked, JSON.stringify({ cancelVisible, cancelClicked }))
    check('取消后立刻收尾：已取消气泡 + 无图 + 不算失败',
      cancelled && cancelState.canceled && !cancelState.lastHasImage && !cancelState.lastHasError && cancelState.notice.includes('已取消'),
      JSON.stringify(cancelState))
    check('取消的消息可「按原参数重试」', cancelState.retryable, JSON.stringify(cancelState))

    // 重载前确认"会话索引真的落库了"（只读，不再写探针——写探针会把真实会话盖掉）
    const storedBefore = await ui.eval(`
      const r = await window.shopilot.settings.get('ui.chatImage.session.v1')
      const value = r.ok ? r.data.value : null
      return { ok: r.ok, hasSession: Boolean(value && value.v === 1 && Array.isArray(value.messages) && value.messages.length > 0), count: value && value.messages ? value.messages.length : 0 }
    `, 8000)
    check('会话索引已落到设置里（提示词/参数/素材 id，不含 base64）', storedBefore.ok && storedBefore.hasSession && storedBefore.count >= 2, JSON.stringify(storedBefore))

    // 2026-11-19：未发送草稿也要能跨重载恢复（文本 + 参数，不存参考图 base64）
    await setText(ui, '[data-test="chat-image-input"]', '未发送草稿-验收')
    await sleep(800)

    // 2026-11-17 优化：会话历史。重载渲染进程后应恢复对话，并按 assetId 把原图从素材库读回来
    await ui.send('Page.reload', {})
    await sleep(2500)
    const shellBack = await waitFor(ui, `return document.querySelectorAll('.dashboard-nav-item').length > 0`, 20000)
    await ui.eval(`
      const item = [...document.querySelectorAll('.dashboard-nav-item')].find(el => (el.textContent || '').includes('对话生图'))
      if (item) item.click()
      await new Promise(r => setTimeout(r, 1200))
      return true
    `, 10000)
    const restored = await waitFor(ui, `
      return document.querySelectorAll('[data-test="chat-image-assistant-message"] img').length >= 1
    `, 20000)
    const restoredState = await ui.eval(`
      const assistant = document.querySelector('[data-test="chat-image-assistant-message"]')
      const user = document.querySelector('[data-test="chat-image-user-message"]')
      const img = assistant ? assistant.querySelector('img') : null
      return {
        shellBack: ${shellBack ? 'true' : 'false'},
        assistants: document.querySelectorAll('[data-test="chat-image-assistant-message"]').length,
        users: document.querySelectorAll('[data-test="chat-image-user-message"]').length,
        userText: user ? (user.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 24) : '',
        hasImage: Boolean(img && String(img.src).startsWith('data:image/')),
        params: assistant ? (assistant.querySelector('[data-test="chat-image-message-params"]')?.textContent || '').trim() : '',
        draft: document.querySelector('[data-test="chat-image-input"]')?.value || '',
        loading: Boolean(document.querySelector('[data-test="chat-image-asset-loading"]')),
        missing: Boolean(document.querySelector('[data-test="chat-image-asset-missing"]'))
      }
    `, 15000)
    check('重载渲染进程后会话自动恢复，原图从素材库读回（不再是空的）',
      shellBack && restored && restoredState.assistants >= 1 && restoredState.users >= 1 && restoredState.hasImage && !restoredState.loading && !restoredState.missing && restoredState.params.includes('1 : 1 方图'),
      JSON.stringify(restoredState))
    check('恢复的会话里提示词与参数都在（不是只有图）',
      restoredState.userText.includes('白色背景') && restoredState.params.includes('mock-image'),
      JSON.stringify(restoredState))
    check('未发送草稿跨重载恢复（文本与参数）',
      restoredState.draft === '未发送草稿-验收',
      JSON.stringify({ draft: restoredState.draft }))
    // 只把未捕获异常算失败；[warn] 可能是 Electron/依赖的已知告警，作为证据保留但不判失败。
    const uncaught = consoleErrors.filter(item => item.startsWith('[exception]'))
    check('页面运行期间没有未捕获异常', uncaught.length === 0, JSON.stringify(uncaught.slice(-3)))
    await ui.send('Page.captureScreenshot', { format: 'png' }).then(result => fs.writeFileSync(path.join(OUT, 'chat-image-restored.png'), Buffer.from(result.data, 'base64')))
    if (consoleErrors.length) console.log('页面告警:', JSON.stringify(consoleErrors.slice(-8), null, 1))
  } catch (error) {
    check('验收执行未抛异常', false, String(error?.stack || error))
    console.error(appLog.split('\n').slice(-30).join('\n'))
  } finally {
    ui?.close()
    child.kill()
    mock.server.close()
  }

  const failed = checks.filter(item => !item.pass)
  console.log(`\n${checks.length - failed.length}/${checks.length} passed`)
  if (failed.length) process.exitCode = 1
}

main()

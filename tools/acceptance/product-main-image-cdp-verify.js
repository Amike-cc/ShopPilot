/**
 * 商品主图真机验收（2026-11-17）
 *
 * 不消耗用户真实生图额度：启动独立 userData 的 ShopPilot，把生图接口指向本机 mock
 * （仅 127.0.0.1 允许 http），走真实的「渲染层 → preload → 主进程 fetch → /images/edits」链路。
 *
 * 覆盖：
 *   1) 侧栏独立入口、页面模型状态；
 *   2) 未上传时生成按钮禁用；非法文件被拒；上传后缩略图出现；
 *   3) 风格/比例/张数进入真实请求（multipart image + size + n + 提示词）；
 *   4) 结果真实渲染、自动进素材库（source=product-main）、结果可放大；
 *   5) 失败 → 按原参数重试；生成中可取消；
 *   6) 重载渲染进程后参数与结果从素材库恢复。
 *
 * 运行：node tools/acceptance/product-main-image-cdp-verify.js
 */
const { spawn } = require('child_process')
const path = require('path')
const fs = require('fs')
const os = require('os')
const http = require('http')
const { childEnv } = require('./app-launch')

const ROOT = path.resolve(__dirname, '../..')
const PORT = Number(process.env.SHOPILOT_PRODUCT_MAIN_CDP_PORT || 9393)
const MOCK_PORT = Number(process.env.SHOPILOT_PRODUCT_MAIN_MOCK_PORT || 9394)
const RUNTIME = process.env.SHOPILOT_RUNTIME_EXE || 'D:\\ShopPilot-runtime\\electron.exe'
const OUT = path.join(ROOT, 'artifacts', 'product-main')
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
async function setSelect(ui, selector, value) {
  return ui.eval(`
    const el = document.querySelector(${JSON.stringify(selector)})
    if (!el) return false
    const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set
    setter.call(el, ${JSON.stringify(value)})
    el.dispatchEvent(new Event('change', { bubbles: true }))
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
  let retryFailures = 0
  const server = http.createServer((req, res) => {
    const chunks = []
    req.on('data', chunk => chunks.push(chunk))
    req.on('end', () => {
      const buffer = Buffer.concat(chunks)
      const binary = buffer.toString('binary')
      const text = buffer.toString('utf8')
      const contentType = String(req.headers['content-type'] || '')
      const isImagePost = req.method === 'POST' && /images\/(generations|edits)/.test(String(req.url))
      if (isImagePost) {
        const nMatch = text.match(/name="n"\r\n\r\n(\d+)/) || text.match(/"n"\s*:\s*(\d+)/)
        const sizeMatch = text.match(/name="size"\r\n\r\n([\dx]+)/) || text.match(/"size"\s*:\s*"([\dx]+)"/)
        requests.push({
          method: req.method,
          url: req.url,
          contentType,
          hasImageField: binary.includes('name="image"'),
          n: Number(nMatch?.[1] || 0),
          size: sizeMatch?.[1] || '',
          prompt: text.slice(0, 4000)
        })
      }
      if (req.method === 'GET' && /\/models$/.test(String(req.url))) {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ data: [{ id: 'mock-image' }] }))
        return
      }
      if (!isImagePost) {
        res.writeHead(404, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: { message: 'not found' } }))
        return
      }
      if (text.includes('SLOW_IMAGE')) {
        setTimeout(() => {
          try {
            res.writeHead(200, { 'content-type': 'application/json' })
            res.end(JSON.stringify({ model: 'mock-image', data: [{ b64_json: b64, mime_type: 'image/jpeg' }] }))
          } catch { /* 客户端已中止：socket 关了，写不进去是预期的 */ }
        }, 5000)
        return
      }
      if (text.includes('RETRY_ONCE') && retryFailures === 0) {
        retryFailures += 1
        res.writeHead(500, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: { message: 'mock 500（首次故意失败）' } }))
        return
      }
      const n = Math.min(4, Math.max(1, Number(text.match(/name="n"\r\n\r\n(\d+)/)?.[1] || 1)))
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({
        model: 'mock-image',
        data: Array.from({ length: n }, () => ({ b64_json: b64, mime_type: 'image/jpeg' }))
      }))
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
  const PHOTO_B64 = fs.readFileSync(path.join(ROOT, 'tools/acceptance/fixtures/product-sample.jpg')).toString('base64')
  const mock = await startMockServer()
  const userData = path.join(os.tmpdir(), 'shopilot-product-main-' + Date.now())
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

    const entered = await click(ui, '[data-test="nav-product-main"]')
    const ready = await waitFor(ui, `return Boolean(document.querySelector('[data-test="product-main-page"]'))`, 12000)
    check('侧栏可进入独立的「商品主图」页面', entered && ready)
    const pageState = await ui.eval(`
      return {
        model: (document.querySelector('[data-test="product-main-model"]')?.textContent || '').trim(),
        disabled: Boolean(document.querySelector('[data-test="product-main-generate"]')?.disabled),
        empty: Boolean(document.querySelector('[data-test="product-main-empty"]')),
        summary: (document.querySelector('[data-test="product-main-summary"]')?.textContent || '').replace(/\\s+/g, ' ').trim()
      }
    `)
    check('页面显示真实生图模型', pageState.model.includes('mock-image'), JSON.stringify(pageState))
    check('未上传商品图时生成按钮禁用（不空跑额度）', pageState.disabled && pageState.empty, JSON.stringify(pageState))
    check('默认参数摘要为白底主图 / 1:1 / 1 张', pageState.summary.includes('白底主图') && pageState.summary.includes('1 : 1') && pageState.summary.includes('1 张'), pageState.summary)

    // 非法文件被拒（不影响后续正常上传）
    await ui.eval(`
      const input = document.querySelector('[data-test="product-main-file-input"]')
      const dt = new DataTransfer()
      dt.items.add(new File([new Uint8Array([1,2,3])], 'not-image.gif', { type: 'image/gif' }))
      input.files = dt.files
      input.dispatchEvent(new Event('change', { bubbles: true }))
      await new Promise(r => setTimeout(r, 500))
      return true
    `)
    const invalidError = await ui.eval(`return (document.querySelector('[data-test="product-main-input-error"]')?.textContent || '').trim()`)
    check('非 PNG/JPEG/WebP 文件被明确拒绝', invalidError.includes('仅支持 PNG / JPEG / WebP'), invalidError)

    // 上传真实商品图（走 File → FileReader → data URL 全链路）
    await ui.eval(`
      const input = document.querySelector('[data-test="product-main-file-input"]')
      const binary = atob(${JSON.stringify(PHOTO_B64)})
      const bytes = new Uint8Array(binary.length)
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
      const dt = new DataTransfer()
      dt.items.add(new File([bytes], 'product-photo.jpg', { type: 'image/jpeg' }))
      input.files = dt.files
      input.dispatchEvent(new Event('change', { bubbles: true }))
      await new Promise(r => setTimeout(r, 1200))
      return true
    `)
    const uploaded = await ui.eval(`
      const thumb = document.querySelector('.pm-thumb img')
      return {
        thumbs: document.querySelectorAll('.pm-thumb').length,
        decoded: Boolean(thumb && thumb.naturalWidth > 0),
        disabled: Boolean(document.querySelector('[data-test="product-main-generate"]')?.disabled),
        error: (document.querySelector('[data-test="product-main-input-error"]')?.textContent || '').trim()
      }
    `)
    check('上传后缩略图出现且已解码、生成按钮解锁', uploaded.thumbs === 1 && uploaded.decoded && !uploaded.disabled && !uploaded.error, JSON.stringify(uploaded))

    await setText(ui, '[data-test="product-main-name"]', '陶瓷马克杯')
    await setText(ui, '[data-test="product-main-selling-points"]', '哑光釉面、适合秋冬热饮、礼盒装')
    await click(ui, '[data-test="product-main-style-scene"]')
    await click(ui, '[data-test="product-main-goal-ctr"]')
    await setSelect(ui, '[data-test="product-main-ratio"]', '3:4')
    await setSelect(ui, '[data-test="product-main-count"]', '2')
    const params = await ui.eval(`
      return {
        summary: (document.querySelector('[data-test="product-main-summary"]')?.textContent || '').replace(/\\s+/g, ' ').trim(),
        styleActive: document.querySelector('[data-test="product-main-style-scene"]')?.getAttribute('aria-pressed'),
        goalActive: document.querySelector('[data-test="product-main-goal-ctr"]')?.getAttribute('aria-pressed'),
        compliance: (document.querySelector('[data-test="product-main-compliance"]')?.textContent || '').trim()
      }
    `)
    check('风格/比例/张数改动即时反映在结果区摘要', params.summary.includes('场景主图') && params.summary.includes('3 : 4') && params.summary.includes('2 张') && params.styleActive === 'true', JSON.stringify(params))
    check('「点击率优先」进入摘要，非白底/1:1 时给出首图合规提示', params.summary.includes('点击率优先') && params.goalActive === 'true' && params.compliance.includes('平台首图更偏好 1 : 1 白底'), JSON.stringify(params))

    const generated = await click(ui, '[data-test="product-main-generate"]')
    const gotResults = await waitFor(ui, `return document.querySelectorAll('[data-test^="product-main-result-"]').length >= 2`, 25000)
    check('点击生成后返回 2 张结果', generated && gotResults)
    const resultState = await ui.eval(`
      const images = [...document.querySelectorAll('[data-test^="product-main-result-"]')]
      return {
        count: images.length,
        decoded: images.every(img => img.naturalWidth > 0 && String(img.src).startsWith('data:image/')),
        badges: [...document.querySelectorAll('[data-test^="product-main-asset-saved-"]')].map(el => (el.textContent || '').trim()),
        notice: (document.querySelector('[data-test="product-main-notice"]')?.textContent || '').trim()
      }
    `)
    check('结果图真实渲染（data URL + 已解码）', resultState.count === 2 && resultState.decoded, JSON.stringify(resultState))
    check('结果卡片显示「已入库」并给出入库提示', resultState.badges.length === 2 && resultState.badges.every(text => text.includes('已入库')) && /已存入素材库|库里已有/.test(resultState.notice), JSON.stringify(resultState))

    const request = mock.requests[0]
    check('请求走 /images/edits 且是 multipart image（商品实拍图作为参考图）', Boolean(request && /images\/edits/.test(request.url) && request.hasImageField && /multipart\/form-data/i.test(request.contentType)), JSON.stringify(request ? { url: request.url, contentType: request.contentType, hasImageField: request.hasImageField } : null))
    check('比例/张数真实进入请求（3:4 → 1024x1536，2 张）', request?.size === '1024x1536' && request?.n === 2, JSON.stringify({ size: request?.size, n: request?.n }))
    check('商品名称、卖点与场景风格写进提示词', request?.prompt.includes('陶瓷马克杯') && request?.prompt.includes('哑光釉面') && request?.prompt.includes('真实、可信、略带向往感的使用场景'), String(request?.prompt || '').slice(0, 160))
    check('点击率口径写进提示词（缩略图可辨 + A/B 变体）', request?.prompt.includes('点击率优先') && request?.prompt.includes('200×200') && request?.prompt.includes('A/B'), String(request?.prompt || '').slice(0, 200))

    const library = await ui.eval(`
      const r = await window.shopilot.assets.list({ source: 'product-main' })
      return r.ok ? { total: r.data.total, items: r.data.items.map(item => ({ name: item.name, tags: item.tags, source: item.source })) } : { error: r.error }
    `, 10000)
    check('结果自动进素材库且来源为 product-main', library.total >= 1 && library.items.every(item => item.source === 'product-main' && item.tags.includes('商品主图') && item.tags.includes('场景主图') && item.tags.includes('点击率优先')), JSON.stringify(library))
    check('素材名带风格、目标与序号，便于检索', /^商品主图-\d{4}-\d{6}-场景主图-点击率-\d{2}$/.test(String(library.items[0]?.name || '')), String(library.items[0]?.name || ''))

    await ui.send('Page.captureScreenshot', { format: 'png' }).then(result => fs.writeFileSync(path.join(OUT, 'product-main-result.png'), Buffer.from(result.data, 'base64')))

    // 结果图放大 + Esc 关闭
    await ui.eval(`document.querySelector('[data-test="product-main-result-0"]')?.click(); return true`)
    await sleep(400)
    const previewOpen = await ui.eval(`return Boolean(document.querySelector('[data-test="product-main-preview"]'))`)
    await ui.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 })
    await ui.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 })
    await sleep(400)
    const previewClosed = await ui.eval(`return !document.querySelector('[data-test="product-main-preview"]')`)
    check('点结果图可放大查看，Esc 关闭', previewOpen && previewClosed, JSON.stringify({ previewOpen, previewClosed }))

    // 「继续调整」把结果设为商品参考图
    const useSource = await click(ui, '[data-test="product-main-use-source-0"]')
    const sourceReady = await waitFor(ui, `return document.querySelectorAll('.pm-thumb').length === 1`, 4000)
    const useNotice = await ui.eval(`return (document.querySelector('[data-test="product-main-notice"]')?.textContent || '').trim()`)
    check('「继续调整」把结果设为商品参考图', useSource && sourceReady && useNotice.includes('已把这张结果设为商品参考图'), useNotice)

    // 失败 → 按原参数重试（mock 对 RETRY_ONCE 首次 500）
    await setText(ui, '[data-test="product-main-selling-points"]', 'RETRY_ONCE 白色马克杯')
    const beforeRetry = await ui.eval(`return document.querySelectorAll('[data-test^="product-main-result-"]').length`)
    await click(ui, '[data-test="product-main-generate"]')
    const failedShown = await waitFor(ui, `return Boolean(document.querySelector('[data-test="product-main-retry"]'))`, 25000)
    const failText = await ui.eval(`return (document.querySelector('[data-test="product-main-error"]')?.textContent || '').replace(/\\s+/g, ' ').trim()`)
    check('生成失败时结果区给出错误与「按原参数重试」', failedShown && failText.includes('生成失败') && failText.includes('500'), failText)
    await click(ui, '[data-test="product-main-retry"]')
    const retried = await waitFor(ui, `
      return !document.querySelector('[data-test="product-main-error"]') && document.querySelectorAll('[data-test^="product-main-result-"]').length > ${beforeRetry}
    `, 25000)
    check('重试按原参数重新生成并出图（错误态清除）', retried)
    const afterRetry = await ui.eval(`return document.querySelectorAll('[data-test^="product-main-result-"]').length`)
    const retryRequest = mock.requests[mock.requests.length - 1]
    check('重试仍带参考图且沿用原比例/张数', retryRequest?.hasImageField && retryRequest?.size === '1024x1536' && retryRequest?.n === 2, JSON.stringify({ size: retryRequest?.size, n: retryRequest?.n, hasImage: retryRequest?.hasImageField }))

    // 换「转化率优先」再生成一组：两组结果同屏保留，方便做 A/B
    await setText(ui, '[data-test="product-main-selling-points"]', '哑光釉面、适合秋冬热饮、礼盒装')
    await click(ui, '[data-test="product-main-goal-conversion"]')
    await click(ui, '[data-test="product-main-generate"]')
    const variantAdded = await waitFor(ui, `return document.querySelectorAll('[data-test^="product-main-result-"]').length > ${afterRetry}`, 25000)
    const variantState = await ui.eval(`
      return {
        count: document.querySelectorAll('[data-test^="product-main-result-"]').length,
        metas: [...document.querySelectorAll('.pm-result-meta')].map(el => (el.textContent || '').replace(/\\s+/g, ' ').trim()),
        summary: (document.querySelector('[data-test="product-main-summary"]')?.textContent || '').replace(/\\s+/g, ' ').trim()
      }
    `)
    check('换目标再生成：结果累积，点击率/转化率两组同屏对比',
      variantAdded && variantState.count > afterRetry && variantState.metas.some(text => text.includes('点击率优先')) && variantState.metas.some(text => text.includes('转化率优先')) && variantState.summary.includes('转化率优先'),
      JSON.stringify(variantState))
    const beforeCancel = variantState.count

    // 生成中取消（mock 对 SLOW_IMAGE 拖 5 秒）
    await setText(ui, '[data-test="product-main-selling-points"]', 'SLOW_IMAGE 慢速用例')
    await click(ui, '[data-test="product-main-generate"]')
    const cancelVisible = await waitFor(ui, `return Boolean(document.querySelector('[data-test="product-main-cancel"]'))`, 8000)
    const cancelClicked = cancelVisible ? await click(ui, '[data-test="product-main-cancel"]') : false
    const cancelFinished = await waitFor(ui, `return !document.querySelector('[data-test="product-main-generating"]')`, 12000)
    const cancelState = await ui.eval(`
      return {
        canceledNotice: (document.querySelector('[data-test="product-main-notice"]')?.textContent || '').trim(),
        error: Boolean(document.querySelector('[data-test="product-main-error"]')),
        results: document.querySelectorAll('[data-test^="product-main-result-"]').length
      }
    `)
    check('生成中可点取消', cancelVisible && cancelClicked && cancelFinished, JSON.stringify({ cancelVisible, cancelClicked, cancelFinished }))
    check('取消后收尾：提示已取消、不算失败、已有结果保留',
      cancelState.canceledNotice.includes('已取消') && !cancelState.error && cancelState.results === beforeCancel,
      JSON.stringify(cancelState))

    // 会话索引落库（参数 + 素材 id，不含 base64）
    // 先等索引追上当前工作区：写入有 500ms 防抖，刚生成完立刻读会读到上一轮
    await waitFor(ui, `
      const r = await window.shopilot.settings.get('ui.productMain.session.v1')
      const value = r.ok ? r.data.value : null
      return Boolean(value && Array.isArray(value.results) && value.results.length === ${beforeCancel} && value.results.every(item => item.assetId))
    `, 10000)
    const storedBefore = await ui.eval(`
      const r = await window.shopilot.settings.get('ui.productMain.session.v1')
      const value = r.ok ? r.data.value : null
      return {
        ok: r.ok,
        hasSession: Boolean(value && value.v === 1 && Array.isArray(value.results) && value.results.length > 0),
        ratio: value && value.ratio,
        style: value && value.style,
        goal: value && value.goal,
        count: value && value.results ? value.results.length : 0,
        hasBase64: JSON.stringify(value || {}).includes('data:image')
      }
    `, 8000)
    check('会话索引已落到设置里（参数/素材 id，不含 base64）', storedBefore.ok && storedBefore.hasSession && storedBefore.ratio === '3:4' && storedBefore.style === 'scene' && storedBefore.goal === 'conversion' && storedBefore.count === beforeCancel && !storedBefore.hasBase64, JSON.stringify(storedBefore))

    // 重载渲染进程：参数与结果从素材库恢复
    await ui.send('Page.reload', {})
    await sleep(2500)
    const shellBack = await waitFor(ui, `return document.querySelectorAll('.dashboard-nav-item').length > 0`, 20000)
    await ui.eval(`
      const item = [...document.querySelectorAll('.dashboard-nav-item')].find(el => (el.textContent || '').includes('商品主图'))
      if (item) item.click()
      await new Promise(r => setTimeout(r, 1200))
      return true
    `, 10000)
    const restored = await waitFor(ui, `return document.querySelectorAll('[data-test^="product-main-result-"]').length >= 1`, 20000)
    const restoredState = await ui.eval(`
      const imgs = [...document.querySelectorAll('[data-test^="product-main-result-"]')]
      return {
        shellBack: ${shellBack ? 'true' : 'false'},
        count: imgs.length,
        decoded: imgs.every(img => img.naturalWidth > 0 && String(img.src).startsWith('data:image/')),
        summary: (document.querySelector('[data-test="product-main-summary"]')?.textContent || '').replace(/\\s+/g, ' ').trim(),
        name: document.querySelector('[data-test="product-main-name"]')?.value || '',
        notice: (document.querySelector('[data-test="product-main-notice"]')?.textContent || '').trim(),
        loading: Boolean(document.querySelector('[data-test="product-main-asset-loading"]')),
        missing: Boolean(document.querySelector('[data-test="product-main-asset-missing"]'))
      }
    `, 15000)
    check('重载后参数与结果自动恢复，原图从素材库读回',
      shellBack && restored && restoredState.count >= 1 && restoredState.decoded && !restoredState.loading && !restoredState.missing,
      JSON.stringify(restoredState))
    check('恢复的参数（场景 / 3:4 / 转化率）与商品名都在',
      restoredState.summary.includes('场景主图') && restoredState.summary.includes('3 : 4') && restoredState.summary.includes('转化率优先') && restoredState.name === '陶瓷马克杯',
      JSON.stringify({ summary: restoredState.summary, name: restoredState.name }))
    await ui.send('Page.captureScreenshot', { format: 'png' }).then(result => fs.writeFileSync(path.join(OUT, 'product-main-restored.png'), Buffer.from(result.data, 'base64')))

    // 清空结果：工作区清空 + 会话索引同步清空（保留参数与商品名）
    await click(ui, '[data-test="product-main-clear-results"]')
    const cleared = await waitFor(ui, `
      return Boolean(document.querySelector('[data-test="product-main-empty"]')) && document.querySelectorAll('[data-test^="product-main-result-"]').length === 0
    `, 5000)
    const clearedStore = await ui.eval(`
      const r = await window.shopilot.settings.get('ui.productMain.session.v1')
      const value = r.ok ? r.data.value : null
      return {
        results: value && Array.isArray(value.results) ? value.results.length : -1,
        name: document.querySelector('[data-test="product-main-name"]')?.value || ''
      }
    `, 8000)
    check('清空结果：工作区清空、会话缓存同步清空，参数保留',
      cleared && clearedStore.results === 0 && clearedStore.name === '陶瓷马克杯',
      JSON.stringify({ cleared, ...clearedStore }))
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

/**
 * 对话生图「模型设置」验收（2026-11-17，用户实报"不能用"后补）。
 *
 * 覆盖从打开到落库的完整链路：
 *   1) 对话生图页有「模型设置」入口，点开弹出设置浮层；
 *   2) 浮层里**只有生图配置卡**（文本模型卡必须被过滤掉，否则等于在对话生图里给了改错 Key 的入口）；
 *   3) 生图配置卡的地址/模型/Key 可填、可保存，落库后 `ai.imageConfigGet` 能读到；
 *   4) 关闭浮层后，输入卡里的模型名跟着更新（不需要重进页面）；
 *   5) 保存后的配置能真的生图（走本机 mock）。
 *
 * 运行：node tools/acceptance/ai-tool-settings-cdp-verify.js
 * 需要先 `pnpm build && npx electron-builder --win --x64 --dir`。
 */
const { spawn } = require('child_process')
const path = require('path')
const fs = require('fs')
const os = require('os')
const http = require('http')
const { resolveApp, appArgs, childEnv } = require('./app-launch')
const { waitForMainWindow, createChecker, sleep } = require('./cdp-client')

/** 轮询直到页面表达式为真（冷启动时序不该靠固定 sleep 赌） */
async function waitFor(ui, expression, timeoutMs = 15000) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    try {
      if (await ui.eval(expression, 5000)) return true
    } catch { /* 页面还在导航/求值失败：下一轮再试 */ }
    await sleep(300)
  }
  return false
}

const ROOT = path.resolve(__dirname, '../..')
const PORT = Number(process.env.SHOPILOT_AISET_CDP_PORT || 9437)
const MOCK_PORT = Number(process.env.SHOPILOT_AISET_MOCK_PORT || 9438)
const OUT = path.join(ROOT, 'artifacts/ai-tool-settings')

function startMockServer() {
  const sample = fs.readFileSync(path.join(ROOT, 'tools/acceptance/fixtures/product-sample.jpg'))
  const b64 = sample.toString('base64')
  const requests = []
  const server = http.createServer((req, res) => {
    // 这个 mock 不读请求体（列表/生图都按 URL 分流），但仍要把流读空，否则 socket 不结束
    req.on('data', () => {})
    req.on('end', () => {
      const url = String(req.url || '')
      requests.push({ method: req.method, url })
      if (req.method === 'GET' && /\/models$/.test(url)) {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ data: [{ id: 'mock-image' }, { id: 'mock-image-hd' }] }))
        return
      }
      if (req.method === 'POST' && /images\/(generations|edits)/.test(url)) {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ model: 'mock-image', data: [{ b64_json: b64, mime_type: 'image/jpeg' }] }))
        return
      }
      res.writeHead(404, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: { message: 'not found' } }))
    })
  })
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(MOCK_PORT, '127.0.0.1', () => resolve({ server, requests }))
  })
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true })
  const mock = await startMockServer()
  const userData = path.join(os.tmpdir(), 'shopilot-aiset-' + Date.now())
  fs.mkdirSync(userData, { recursive: true })
  const appInfo = resolveApp(ROOT)
  const child = spawn(appInfo.executable, appArgs(ROOT, appInfo, { port: PORT, userData }), {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: childEnv({ NODE_ENV: 'production', ELECTRON_ENABLE_LOGGING: '1', SHOPILOT_DISABLE_CDP_FP: '1', SHOPILOT_ACCEPTANCE: '1' })
  })
  let appLog = ''
  child.stdout.on('data', d => { appLog += d.toString() })
  child.stderr.on('data', d => { appLog += d.toString() })

  const { check, summary } = createChecker()
  try {
    const ui = await waitForMainWindow(PORT)
    if (!ui) throw new Error('主窗口 CDP 未就绪')
    // 冷启动要建库+跑迁移，固定 sleep 会偶发"侧栏还没挂载"→ 等侧栏真的出现再动手
    const shellReady = await waitFor(ui, `return document.querySelectorAll('.dashboard-nav-item').length > 0`, 20000)
    check('主界面已挂载（侧栏导航就绪）', shellReady)

    const entered = await ui.eval(`
      const item = [...document.querySelectorAll('.dashboard-nav-item')].find(el => (el.textContent || '').includes('对话生图'))
      if (!item) return false
      item.click()
      await new Promise(r => setTimeout(r, 900))
      return Boolean(document.querySelector('[data-test="chat-image-page"]'))
    `)
    check('能进入对话生图页', entered)

    const entry = await ui.eval(`
      const btn = document.querySelector('[data-test="ai-tool-settings"]')
      return { exists: Boolean(btn), text: btn ? (btn.textContent || '').trim() : '' }
    `)
    check('页面上有「模型设置」入口', entry.exists && entry.text.includes('模型设置'), JSON.stringify(entry))

    const opened = await ui.eval(`
      const btn = document.querySelector('[data-test="ai-tool-settings"]')
      if (!btn) return { clicked: false }
      btn.click()
      await new Promise(r => setTimeout(r, 1500))
      return {
        clicked: true,
        card: Boolean(document.querySelector('.sm-card')),
        imageCard: Boolean(document.querySelector('[data-test="image-ai-config"]')),
        textCard: Boolean(document.querySelector('[data-test="text-ai-config"]')),
        endpoint: Boolean(document.querySelector('[data-test="image-ai-endpoint"]')),
        disabled: (() => {
          const el = document.querySelector('[data-test="image-ai-endpoint"]')
          return el ? el.disabled : null
        })()
      }
    `)
    check('点开后有设置浮层且生图配置卡在', opened.clicked && opened.card && opened.imageCard, JSON.stringify(opened))
    check('浮层里不含文本模型卡（只给这个工具真正用的接口）', opened.textCard === false, JSON.stringify(opened))
    check('生图字段已就绪（不是一直 loading 的禁用态）', opened.endpoint === true && opened.disabled === false, JSON.stringify(opened))

    await ui.send('Page.captureScreenshot', { format: 'png' }).then(r => fs.writeFileSync(path.join(OUT, 'settings-open.png'), Buffer.from(r.data, 'base64')))

    // 填写并保存（本机 mock 地址，不碰真实额度）
    const saved = await ui.eval(`
      const setValue = (selector, value) => {
        const el = document.querySelector(selector)
        if (!el) return false
        const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
        const setter = Object.getOwnPropertyDescriptor(proto, 'value').set
        setter.call(el, value)
        el.dispatchEvent(new Event('input', { bubbles: true }))
        return true
      }
      const endpoint = setValue('[data-test="image-ai-endpoint"]', 'http://127.0.0.1:${MOCK_PORT}/v1')
      const modelOk = setValue('[data-test="image-ai-model"]', 'mock-image')
      const keyEl = document.querySelector('input[type="password"]')
      if (keyEl) {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
        setter.call(keyEl, 'acceptance-key')
        keyEl.dispatchEvent(new Event('input', { bubbles: true }))
      }
      await new Promise(r => setTimeout(r, 200))
      const saveBtn = [...document.querySelectorAll('.sm-card button')].find(el => (el.textContent || '').includes('保存生图配置'))
      if (!saveBtn) return { endpoint, modelOk, save: false }
      saveBtn.click()
      await new Promise(r => setTimeout(r, 1800))
      const result = await window.shopilot.ai.imageConfigGet()
      return {
        endpoint, modelOk, save: true,
        ok: result.ok,
        endpointSaved: result.ok ? result.data.imageEndpoint : '',
        modelSaved: result.ok ? result.data.imageModel : '',
        hasImageKey: result.ok ? result.data.hasImageKey : null,
        note: (document.querySelector('.sm-card .settings-note.ok')?.textContent || '').trim().slice(0, 60)
      }
    `)
    check('保存生图配置成功落库',
      saved.save && saved.ok && saved.endpointSaved === `http://127.0.0.1:${MOCK_PORT}/v1` && saved.modelSaved === 'mock-image' && saved.hasImageKey === true,
      JSON.stringify(saved))

    // 用户实报的"不能用"：这两个按钮此前报 No handler registered for 'ai:image:test'
    const tested = await ui.eval(`
      const btn = [...document.querySelectorAll('.sm-card button')].find(el => (el.textContent || '').includes('测试生图接口'))
      if (!btn) return { found: false, note: '' }
      btn.click()
      for (let i = 0; i < 50; i++) {
        const notes = [...document.querySelectorAll('.sm-card .settings-note')].map(el => (el.textContent || '').trim())
        const hit = notes.find(t => t.includes('生图接口可用') || t.includes('生图接口失败'))
        if (hit) return { found: true, note: hit }
        await new Promise(r => setTimeout(r, 300))
      }
      return { found: true, note: 'timeout' }
    `, 25000)
    check('「测试生图接口」可点且真的拿到结果（此前报 No handler registered）',
      tested.found && tested.note.includes('生图接口可用'), JSON.stringify(tested))

    const models = await ui.eval(`
      const btn = [...document.querySelectorAll('.sm-card button')].find(el => (el.textContent || '').includes('获取生图模型'))
      if (!btn) return { found: false, note: '', options: 0 }
      btn.click()
      for (let i = 0; i < 50; i++) {
        const notes = [...document.querySelectorAll('.sm-card .settings-note')].map(el => (el.textContent || '').trim())
        const hit = notes.find(t => t.includes('已获取') || t.includes('获取生图模型失败'))
        if (hit) {
          const select = document.querySelector('.sm-card .image-model-picker select')
          return { found: true, note: hit, options: select ? select.options.length : 0 }
        }
        await new Promise(r => setTimeout(r, 300))
      }
      return { found: true, note: 'timeout', options: 0 }
    `, 25000)
    check('「获取生图模型」能拉到列表并出现可选模型（mock 返回 2 个）',
      models.found && models.note.includes('已获取 2 个生图模型') && models.options >= 3, JSON.stringify(models))

    /*
     * 浮层关闭守卫：点右上角 × / 点遮罩会直接 emit('close')，
     * 0.9.51 在这里绕过了未保存确认；本版补上外层守卫。
     */
    const modalGuard = await ui.eval(`
      const el = document.querySelector('[data-test="image-ai-endpoint"]')
      if (!el) return { setup: false }
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
      setter.call(el, 'http://127.0.0.1:${MOCK_PORT}/v1/dirty')
      el.dispatchEvent(new Event('input', { bubbles: true }))
      await new Promise(r => setTimeout(r, 150))
      window.confirm = () => false
      document.querySelector('.sm-card .sm-close').click()
      await new Promise(r => setTimeout(r, 300))
      const stayed = {
        modal: Boolean(document.querySelector('.sm-card')),
        endpoint: document.querySelector('[data-test="image-ai-endpoint"]')?.value || ''
      }
      window.confirm = () => true
      document.querySelector('.sm-overlay').click()
      await new Promise(r => setTimeout(r, 900))
      return { setup: true, stayed, closedByOverlay: !document.querySelector('.sm-card') }
    `)
    check('浮层关闭时未保存修改会确认，取消则留在浮层且草稿保留',
      modalGuard.setup && modalGuard.stayed.modal === true && modalGuard.stayed.endpoint.endsWith('/v1/dirty'), JSON.stringify(modalGuard))
    check('确认后点击遮罩可以关闭浮层', modalGuard.setup && modalGuard.closedByOverlay === true, JSON.stringify(modalGuard))

    const closed = await ui.eval(`
      const closeBtn = document.querySelector('.sm-card .sm-close')
      if (closeBtn) closeBtn.click()
      await new Promise(r => setTimeout(r, 900))
      const chip = document.querySelector('[data-test="chat-image-model"]')
      return { modalGone: !document.querySelector('.sm-card'), chip: chip ? (chip.textContent || '').trim() : '' }
    `)
    check('关闭后输入卡的模型名立即更新', closed.modalGone && closed.chip.includes('mock-image'), JSON.stringify(closed))

    const generated = await ui.eval(`
      const setValue = (selector, value) => {
        const el = document.querySelector(selector)
        if (!el) return false
        const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set
        setter.call(el, value)
        el.dispatchEvent(new Event('input', { bubbles: true }))
        return true
      }
      setValue('[data-test="chat-image-input"]', '白色背景的帆布托特包主图')
      await new Promise(r => setTimeout(r, 150))
      const send = document.querySelector('[data-test="chat-image-send"]')
      if (!send) return { send: false }
      send.click()
      for (let i = 0; i < 60; i++) {
        if (document.querySelector('[data-test="chat-image-assistant-message"] img')) return { send: true, image: true }
        if (document.querySelector('[data-test="chat-image-assistant-message"] [role="alert"]')) {
          return { send: true, image: false, error: document.querySelector('[data-test="chat-image-assistant-message"] [role="alert"]').textContent.trim() }
        }
        await new Promise(r => setTimeout(r, 300))
      }
      return { send: true, image: false, error: 'timeout' }
    `)
    check('保存的配置能真的出图（走本机 mock）', generated.send && generated.image, JSON.stringify(generated))

    await ui.send('Page.captureScreenshot', { format: 'png' }).then(r => fs.writeFileSync(path.join(OUT, 'after-save.png'), Buffer.from(r.data, 'base64')))
  } catch (error) {
    console.error('验收中断:', error && error.message)
    console.error(appLog.slice(-1500))
    process.exitCode = 1
  } finally {
    const allPassed = summary('对话生图 · 模型设置')
    try { child.kill() } catch {}
    mock.server.close()
    await sleep(400)
    if (!allPassed) process.exitCode = 1
  }
}

main()

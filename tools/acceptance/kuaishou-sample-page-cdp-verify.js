#!/usr/bin/env node
'use strict'
/**
 * 快手样例页回归（浏览器端）：可点击「近7日 / 近30日」页签的样例页 → 真实点击/读数 → 整数分 → 展示。
 *
 * 为什么要有它：真实店铺当前近 7/30 日全是 0，页面不可能出现「万 / 亿 / 千分位」；
 * 这条链路（读数脚本 → 归一化 → 展示）一旦漂移，只能靠样例页复现。
 *
 * 复用什么：页面脚本与归一化都来自生产代码（apps/.../kuaishou-page-scripts.ts 与
 * packages/shared/src/kuaishou-collect.ts），这里只负责起样例页、驱动 CDP、断言结果。
 *
 * 用法：
 *   pnpm run test:kuaishou-sample
 *   node tools/acceptance/kuaishou-sample-page-cdp-verify.js --port 9352 [--store store_xxx] [--db 路径] [--keep-cache]
 *
 * 前置：应用带 --remote-debugging-port=<port> 运行；没有 CDP 或本机没有在营快手店时退出码 2（视为跳过）。
 * 退出码：0 全通过；1 有断言失败；2 前置不满足。
 */

const fs = require('node:fs')
const http = require('node:http')
const os = require('node:os')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const { CdpClient, waitForMainWindow, createChecker, sleep } = require('./cdp-client')
const FIXTURE = require('./kuaishou-sample-page.json')

const REPO = path.resolve(__dirname, '..', '..')
const DEFAULT_PORT = 9352

function parseArgs(argv) {
  const opts = { port: DEFAULT_PORT, store: '', db: '', keepCache: false }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--port') opts.port = Number(argv[++i])
    else if (arg === '--store') opts.store = String(argv[++i] || '')
    else if (arg === '--db') opts.db = String(argv[++i] || '')
    else if (arg === '--keep-cache') opts.keepCache = true
  }
  if (!Number.isFinite(opts.port) || opts.port <= 0) opts.port = DEFAULT_PORT
  return opts
}

function defaultDbPath() {
  if (process.env.SHOPILOT_DB) return process.env.SHOPILOT_DB
  if (process.env.APPDATA) return path.join(process.env.APPDATA, 'shopilot', 'shopilot.db')
  return path.join(os.homedir(), '.config', 'shopilot', 'shopilot.db')
}

function findKuaishouStore(dbPath) {
  try {
    const { DatabaseSync } = require('node:sqlite')
    const db = new DatabaseSync(dbPath, { readOnly: true })
    const row = db.prepare("SELECT id, name FROM stores WHERE platform = '快手小店' AND deleted_at IS NULL ORDER BY sort_order ASC, created_at DESC LIMIT 1").get()
    db.close()
    return row ? { id: String(row.id), name: String(row.name) } : null
  } catch {
    return null
  }
}

/** 把生产代码编译到 node_modules 缓存（那里能解析 zod），再加载：与线上完全同一份实现。 */
function loadProductionModules() {
  const outDir = path.join(REPO, 'node_modules', '.cache', 'shopilot-kuaishou-sample', String(process.pid))
  fs.rmSync(outDir, { recursive: true, force: true })
  // 用 node 直接跑 typescript 的 CLI：不经过 .cmd/shell，避免 shell 参数拼接与 DEP0190 告警。
  const tscCli = path.join(REPO, 'node_modules', 'typescript', 'bin', 'tsc')
  const result = spawnSync(process.execPath, [tscCli, 
    path.join(REPO, 'packages/shared/src/kuaishou-collect.ts'),
    path.join(REPO, 'apps/desktop/src/main/services/store-collect/kuaishou-page-scripts.ts'),
    '--outDir', outDir,
    '--module', 'commonjs',
    '--target', 'es2020',
    '--moduleResolution', 'node',
    '--esModuleInterop',
    '--skipLibCheck'
  ], { cwd: REPO, encoding: 'utf8' })
  const pageFile = path.join(outDir, 'apps/desktop/src/main/services/store-collect/kuaishou-page-scripts.js')
  const collectFile = path.join(outDir, 'packages/shared/src/kuaishou-collect.js')
  if (!fs.existsSync(pageFile) || !fs.existsSync(collectFile)) {
    throw new Error('编译生产模块失败：' + String((result && (result.stderr || result.stdout)) || '').slice(0, 400))
  }
  // tsc 不认 tsconfig 的 @shared 别名（这里没传 tsconfig），产物里的 require 仍是别名：改成相对路径。
  const relative = path.relative(path.dirname(pageFile), collectFile).replace(/\\/g, '/')
  const patched = fs.readFileSync(pageFile, 'utf8')
    .replace('require("@shared/kuaishou-collect")', 'require("' + (relative.startsWith('.') ? relative : './' + relative) + '")')
  fs.writeFileSync(pageFile, patched)
  return { pageScripts: require(pageFile), collect: require(collectFile), outDir }
}

function renderPage() {
  const labels = Object.keys(FIXTURE.periods[0].values)
  const cards = labels.map(function (label) {
    return '<div class="card"><div class="label">' + label + '</div><div class="value"></div><div class="delta">较上周期 -</div></div>'
  }).join('')
  const tabs = FIXTURE.tabs.map(function (label) {
    return '<span class="tab">' + label + '</span>'
  }).join('') + FIXTURE.periods.map(function (period) {
    return '<span class="tab" data-period="' + period.key + '">' + period.label + '</span>'
  }).join('')
  const data = {}
  FIXTURE.periods.forEach(function (period) {
    data[period.key] = { date: period.date, values: period.values }
  })
  const script = 'var DATA=' + JSON.stringify(data) + ';' +
    'function apply(key){var d=DATA[key];if(!d)return;document.querySelector(".date").textContent=d.date;' +
    'var cards=document.querySelectorAll(".card");for(var i=0;i<cards.length;i++){var label=cards[i].querySelector(".label").textContent;cards[i].querySelector(".value").textContent=d.values[label];}' +
    'var tabs=document.querySelectorAll(".tab");for(var j=0;j<tabs.length;j++){tabs[j].classList.toggle("selected",tabs[j].getAttribute("data-period")===key);}}' +
    'var tabs=document.querySelectorAll(".tab");for(var k=0;k<tabs.length;k++){tabs[k].addEventListener("click",function(){apply(this.getAttribute("data-period"));});}' +
    'apply("' + FIXTURE.periods[0].key + '");'
  return '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>' + FIXTURE.title + '</title>' +
    '<style>body{font:14px/1.5 system-ui;margin:0;padding:24px;background:#f6f7fb;color:#1f2937}' +
    '.header{display:flex;gap:16px;align-items:center;margin-bottom:18px}.title{font-size:20px;font-weight:700}' +
    '.date{color:#475467}.tab{display:inline-block;margin-left:12px;padding:4px 10px;border-radius:8px;background:#fff;color:#475467;cursor:pointer;user-select:none}' +
    '.tab.selected{background:#e8f3ff;color:rgb(50,107,251)}' +
    '.cards{display:flex;flex-wrap:wrap;gap:12px}.card{width:220px;padding:16px;border-radius:12px;background:#fff}' +
    '.label{color:#667085;font-size:13px}.value{margin-top:8px;font-size:26px;font-weight:700}.delta{margin-top:6px;color:#98a2b3;font-size:12px}' +
    '.foot{margin-top:18px;color:#98a2b3;font-size:12px}</style></head><body>' +
    '<div class="header"><div class="title">商品总览</div>' +
    '<div class="filter"><span class="date"></span>' + tabs + '</div></div>' +
    '<div class="cards">' + cards + '</div>' +
    '<div class="foot">' + FIXTURE.note + '</div>' +
    '<script>' + script + '</script></body></html>'
}

function startServer() {
  return new Promise(function (resolve, reject) {
    const server = http.createServer(function (_req, res) {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      res.end(renderPage())
    })
    server.once('error', reject)
    server.listen(0, '127.0.0.1', function () {
      resolve({ server: server, port: server.address().port })
    })
  })
}

async function waitWebview(port, fragment, timeoutMs) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const list = await (await fetch('http://127.0.0.1:' + port + '/json')).json()
    const target = list.find(function (item) {
      return item.type === 'webview' && String(item.url || '').indexOf(fragment) >= 0
    })
    if (target) {
      const client = new CdpClient(target.webSocketDebuggerUrl)
      await client.ready
      return client
    }
    await sleep(300)
  }
  return null
}

async function clickAt(client, point) {
  await client.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: point.x, y: point.y })
  await client.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: point.x, y: point.y, button: 'left', clickCount: 1 })
  await client.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: point.x, y: point.y, button: 'left', clickCount: 1 })
  await client.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 5, y: 5 })
}

async function readState(wv, scripts) {
  return wv.eval('return ' + scripts.kuaishouStateScript())
}

/**
 * 视口保障：应用停在新标签页/助手页时，店铺 webview 没有布局（clientWidth=0），
 * 点位脚本会如实返回 NOT_HIT。点一下标签条里的样例标签，把店铺画布切到前台。
 */
async function ensureViewport(app, wv, scripts) {
  let state = await readState(wv, scripts)
  if (state && state.clientW > 0) return state
  const rect = await app.eval(
    'var tabs=document.querySelectorAll("[data-test^=browser-tab-]");' +
    'for(var i=0;i<tabs.length;i++){if(String(tabs[i].innerText||"").indexOf(' + JSON.stringify(FIXTURE.title) + ')>=0){' +
    'var r=tabs[i].getBoundingClientRect();return {x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2)}}}' +
    'return null'
  )
  if (!rect || typeof rect.x !== 'number') throw new Error('样例标签不在标签条里，无法把店铺画布切到前台')
  await clickAt(app, rect)
  await sleep(800)
  state = await readState(wv, scripts)
  if (!state || state.clientW <= 0) {
    throw new Error('店铺画布仍没有视口（clientWidth=' + String(state && state.clientW) + '），无法真实点击')
  }
  return state
}

async function clickPeriod(wv, scripts, label) {
  const point = await wv.eval('return ' + scripts.kuaishouPointScript(label))
  if (!point || point.ok !== true) throw new Error('页签不可点击：' + label + ' ' + JSON.stringify(point))
  await clickAt(wv, point)
  await sleep(700)
}

function assertPeriod(checker, collect, tag, state, period) {
  const dates = collect.parseKuaishouDateRange(state.dateText)
  checker.check(tag + ' 日期', !!dates && dates.start === period.start && dates.end === period.end, JSON.stringify(dates))
  const verdict = collect.evaluateKuaishouPeriod(
    { type: period.periodType, label: period.label, days: period.days },
    { dateText: state.dateText, controls: state.controls }
  )
  checker.check(tag + ' 周期判据', verdict.ok && verdict.criterion === 'DATE_RANGE', 'criterion=' + verdict.criterion)
  collect.KUAISHOU_FIELDS.forEach(function (field) {
    const dom = (state.fields || []).find(function (item) { return item.label === field.label })
    const raw = String((dom && dom.raw) || '')
    const normalized = collect.normalizeKuaishouValue(field, raw)
    const actual = normalized.status === 'VALUE' ? normalized.value : (normalized.status === 'NULL' ? null : 'INVALID:' + normalized.reason)
    const expected = period.expected[field.key]
    checker.check(tag + ' ' + field.label, actual === expected, JSON.stringify(actual) + ' vs ' + JSON.stringify(expected) + ' raw=' + JSON.stringify(raw.replace(/\s+/g, ' ')))
    const display = collect.formatKuaishouValue({
      key: field.key,
      label: field.label,
      status: normalized.status === 'VALUE' ? 'VALUE' : 'NULL',
      value: normalized.status === 'VALUE' ? normalized.value : null,
      unit: field.unit,
      raw: raw.slice(0, 80)
    })
    checker.check(tag + ' ' + field.label + ' 展示', display === period.display[field.key], display + ' vs ' + period.display[field.key])
  })
}

async function main() {
  const opts = parseArgs(process.argv.slice(2))
  const app = await waitForMainWindow(opts.port)
  if (!app) {
    console.log('SKIP：' + opts.port + ' 上没有 CDP。请先用 --remote-debugging-port=' + opts.port + ' 启动应用，再重跑。')
    process.exit(2)
  }
  const store = opts.store ? { id: opts.store, name: opts.store } : findKuaishouStore(opts.db || defaultDbPath())
  if (!store) {
    console.log('SKIP：本机没有在营快手店（可用 --store 指定店铺 id，--db 指定库文件）。')
    app.close()
    process.exit(2)
  }
  const loaded = loadProductionModules()
  const server = await startServer()
  const url = 'http://127.0.0.1:' + server.port + '/sample'
  const checker = createChecker()
  let wv = null
  let tabId = null
  try {
    const created = await app.eval(
      'try {' +
      'await window.shopilot.browser.open(' + JSON.stringify(store.id) + ', { display: true });' +
      'await window.shopilot.browser.display(' + JSON.stringify(store.id) + ');' +
      'await new Promise(function (resolve) { setTimeout(resolve, 500) });' +
      'var tab = await window.shopilot.browser.tab.create(' + JSON.stringify(store.id) + ', ' + JSON.stringify(url) + ', { activate: true });' +
      'return tab && tab.ok ? tab.data.tabId : null' +
      '} catch (error) { return String((error && error.message) || error) }'
    )
    if (typeof created !== 'string' || !created) throw new Error('创建样例标签失败：' + String(created))
    tabId = created
    wv = await waitWebview(opts.port, '127.0.0.1:' + server.port, 20000)
    if (!wv) throw new Error('样例标签没有出现在 CDP target 列表')
    const first = FIXTURE.periods[0]
    const second = FIXTURE.periods[1]
    const initial = await ensureViewport(app, wv, loaded.pageScripts)
    assertPeriod(checker, loaded.collect, '默认 ' + first.label, initial, first)
    await clickPeriod(wv, loaded.pageScripts, second.label)
    assertPeriod(checker, loaded.collect, '点击 ' + second.label, await readState(wv, loaded.pageScripts), second)
    await clickPeriod(wv, loaded.pageScripts, first.label)
    assertPeriod(checker, loaded.collect, '点回 ' + first.label, await readState(wv, loaded.pageScripts), first)
    process.exitCode = checker.summary('快手样例页回归') ? 0 : 1
  } finally {
    if (wv) wv.close()
    if (tabId) {
      try {
        await app.eval('return await window.shopilot.browser.tab.close(' + JSON.stringify(store.id) + ', ' + JSON.stringify(tabId) + ')')
      } catch { /* 标签可能已关闭 */ }
    }
    app.close()
    server.server.close()
    if (!opts.keepCache) fs.rmSync(loaded.outDir, { recursive: true, force: true })
  }
}

main().catch(function (error) {
  console.error('FAIL：' + String((error && error.message) || error))
  process.exitCode = 1
})

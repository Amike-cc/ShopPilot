/**
 * 罗盘下载器 v2.9.2「批量复制一次复制全部」验收（CDP，2026-11-17）
 *
 * 前置：
 *   1. 应用以 --remote-debugging-port=9412 启动（LUOPAN_CDP_PORT 可覆盖）；
 *   2. 插件中心已安装 luopan-downloader 2.9.2（脚本会先经 IPC 覆盖安装一次）；
 *   3. 该店铺会话已登录罗盘。
 *
 * 判据：
 *   · 扩展运行版本 = 2.9.2；
 *   · 详情页「N 条视频」抓取结束后点一次「批量复制」，按钮进入整表解析（进度分母 >= 解锁
 *     条数，不再出现「再点下一批」）；
 *   · 剪贴板每一行都是 https://www.douyin.com/video/<纯数字>，无 ref、无重复；
 *   · 若换链配额足够：剪贴板行数 = 页面 N；若配额不足：页面必须如实显示「未解析」/配额，
 *     且复制行数 > 旧版 20 条上限（证明不是又分批了）。
 *
 * 用法：node tools/acceptance/luopan-copy-all-cdp-verify.js
 */
const fs = require('fs')
const path = require('path')
const { CdpClient, waitForMainWindow, createChecker, sleep } = require('./cdp-client')

const PORT = Number(process.env.LUOPAN_CDP_PORT || 9412)
const STORE_ID = process.env.LUOPAN_STORE_ID || 'store_485d9ec1e549231e555cc84bc5c59a81'
const KNOWN_PID = String(process.env.LUOPAN_PID || '')
const RANK_URL = 'https://compass.jinritemai.com/shop/chance/product-rank'
const REPORT = path.join(__dirname, '..', '..', 'artifacts', 'luopan-copy-all-report.json')
const OK_LINK = /^https:\/\/www\.douyin\.com\/video\/\d+$/
const PLUGIN_KEY = 'luopan-downloader'

const checker = createChecker()
const json = v => JSON.stringify(v)

async function findTarget(kind, urlPart, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json()
      const hit = list.find(item => item.type === kind && String(item.url || '').includes(urlPart))
      if (hit) {
        const c = new CdpClient(hit.webSocketDebuggerUrl)
        await c.ready
        return c
      }
    } catch { /* retry */ }
    await sleep(400)
  }
  return null
}

/** 在扩展的隔离世界里求值（storage / manifest 只有那里能读） */
const extCtxCache = new WeakMap()
async function extEval(guest, expression) {
  let ctxId = extCtxCache.get(guest)
  if (!ctxId) {
    const contexts = []
    const listener = ev => {
      try {
        const msg = JSON.parse(ev.data)
        if (msg.method === 'Runtime.executionContextCreated') contexts.push(msg.params.context)
      } catch { /* ignore */ }
    }
    guest.ws.addEventListener('message', listener)
    await guest.send('Runtime.enable')
    await sleep(700)
    guest.ws.removeEventListener('message', listener)
    for (const c of contexts) {
      if (!(c.auxData && !c.auxData.isDefault && String(c.origin || '').indexOf('chrome-extension://') === 0)) continue
      try {
        const loaded = await guest.send('Runtime.evaluate', {
          expression: 'window.__lpLoaded === true', contextId: c.id, returnByValue: true
        }).then(r => r.result.value)
        if (loaded) { ctxId = c.id; break }
      } catch { /* next context */ }
    }
    if (!ctxId) return null
    extCtxCache.set(guest, ctxId)
  }
  try {
    const res = await guest.send('Runtime.evaluate', {
      expression, contextId: ctxId, awaitPromise: true, returnByValue: true
    })
    if (res.exceptionDetails) return null
    return res.result.value
  } catch {
    extCtxCache.delete(guest)
    return null
  }
}

/** 真鼠标点击（CDP Input 派发 isTrusted 事件，带 user activation，剪贴板写入才稳） */
async function trustedClick(guest, selector) {
  try { await guest.send('Page.bringToFront') } catch { /* webview 目标可能不支持 */ }
  const rect = await guest.eval(`const el = document.querySelector(${json(selector)})
    if (!el) return null
    el.scrollIntoView({ block: 'center', inline: 'center' })
    const r = el.getBoundingClientRect()
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 }`)
  if (!rect) return false
  await guest.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: rect.x, y: rect.y, button: 'none' })
  await guest.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: rect.x, y: rect.y, button: 'left', clickCount: 1 })
  await guest.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: rect.x, y: rect.y, button: 'left', clickCount: 1 })
  return true
}

function readStorage(guest) {
  return extEval(guest, "new Promise(r => chrome.storage.local.get(['lpLastCopy','lpCopyErr','lpLastCopyStats'], r))")
}
function clearStorage(guest) {
  return extEval(guest, "new Promise(r => chrome.storage.local.remove(['lpLastCopy','lpCopyErr','lpCopyErrAt','lpLastCopyStats'], () => r(true)))")
}

const STOP_RE = /已复制|再点一次|解析失败|暂无|无可复制|还在抓取|正在解析/
async function waitButtonText(guest, selector, pattern, timeoutMs) {
  const deadline = Date.now() + timeoutMs
  let text = ''
  let lastProgress = ''
  while (Date.now() < deadline) {
    text = await guest.eval(`return (document.querySelector(${json(selector)}) || {}).textContent || 'gone'`)
    if (/^解析链接 /.test(text)) lastProgress = text
    if (pattern.test(text)) return { text, lastProgress }
    await sleep(1000)
  }
  return { text, lastProgress }
}

function reportPath(data) {
  fs.mkdirSync(path.dirname(REPORT), { recursive: true })
  fs.writeFileSync(REPORT, JSON.stringify(data, null, 2))
}

async function main() {
  const report = { at: new Date().toISOString(), port: PORT, storeId: STORE_ID, pluginKey: PLUGIN_KEY }
  const ui = await waitForMainWindow(PORT, { timeoutMs: 25000 })
  if (!ui) throw new Error('主窗口 CDP 未就绪')
  // 剪贴板写入需要窗口在前台（Electron 的 transient activation 规则）
  try { await ui.send('Page.bringToFront') } catch { /* 主窗口目标可能不支持 */ }

  const install = await ui.eval(`return await window.shopilot.extensions.installFromCatalog(${json(PLUGIN_KEY)})`)
  report.installOk = !!(install && install.ok)
  checker.check('内置插件覆盖安装成功', report.installOk, JSON.stringify(install).slice(0, 160))
  const items = (install && install.data && install.data.list && install.data.list.items) || []
  const installed = items.find(item => item.name && item.name.indexOf('带货视频下载') >= 0)
  report.installedVersion = installed ? installed.version : ''
  checker.check('已安装 2.9.2', report.installedVersion === '2.9.2', report.installedVersion)

  await ui.eval(`return await window.shopilot.browser.open(${json(STORE_ID)})`)
  const tabs = await ui.eval(`return await window.shopilot.browser.tab.list(${json(STORE_ID)})`)
  const tabId = tabs && tabs.data && tabs.data.tabs && tabs.data.tabs[0] && tabs.data.tabs[0].id
  if (!tabId) throw new Error('店铺没有可用标签页')
  const navUrl = `${RANK_URL}?lpv=${Date.now()}`
  await ui.eval(`return await window.shopilot.browser.navigate(${json(STORE_ID)}, ${json(tabId)}, ${json(navUrl)})`)
  await sleep(5000)

  let guest = await findTarget('webview', 'compass.jinritemai.com', 20000)
  if (!guest) throw new Error('找不到罗盘 webview')
  await guest.send('Emulation.setFocusEmulationEnabled', { enabled: true })
  report.extVer = await extEval(guest, 'chrome.runtime.getManifest().version')
  checker.check('内容脚本运行版本 2.9.2', report.extVer === '2.9.2', report.extVer)

  const pidProbe = KNOWN_PID ? { pid: KNOWN_PID, from: 'env' } : await guest.eval(`return (async () => {
    const entries = performance.getEntriesByType('resource').filter(e => e.name.indexOf('/product_rank/video_bring_good') >= 0)
    const last = entries[entries.length - 1]
    async function tryFetch(url) {
      try {
        const r = await fetch(url, { credentials: 'include' })
        const j = await r.json()
        const list = (j.data && j.data.data_result) || []
        return { st: j.st, msg: j.msg || '', count: list.length, pid: String((list[0] && list[0].product_info && list[0].product_info.id) || '') }
      } catch (e) { return { error: String((e && e.message) || e) } }
    }
    let out = last ? await tryFetch(last.name) : { error: 'no page request' }
    if (!out.pid) {
      const base = last ? last.name : (location.origin + '/compass_api/shop/product/product_rank/video_bring_good?industry_id=4&category_id=1000003282,1000009114&brand_type=-1&price_bin=%E4%B8%8D%E9%99%90&date_type=21&rank_data_type=1&activity_id=')
      const u = new URL(base)
      ;['msToken', 'a_bogus', 'verifyFp', 'fp'].forEach(k => u.searchParams.delete(k))
      u.searchParams.set('page_no', '1')
      u.searchParams.set('page_size', '10')
      out = await tryFetch(u.toString())
    }
    return out
  })()`)
  report.pidProbe = pidProbe
  const pid = pidProbe && pidProbe.pid
  checker.check('拿到竞品 product_id', !!pid, report.pidProbe ? JSON.stringify(report.pidProbe).slice(0, 200) : '')

  if (pid) {
    await guest.eval(`location.href = ${json(`https://compass.jinritemai.com/shop/chance/rank-product/detail?product_id=${pid}&date_type=21`)}; return true`)
    await sleep(3500)
    guest = await findTarget('webview', 'compass.jinritemai.com', 20000)
    if (!guest) throw new Error('详情页 webview 丢失')
    await guest.send('Emulation.setFocusEmulationEnabled', { enabled: true })
    await guest.eval(`const b = [...document.querySelectorAll('[role=tab], .aurora-tabs-tab-btn')].find(el => (el.textContent || '').trim() === '视频分析'); if (b) b.click(); return true`)

    // 等到抓取结束：.lp-dinfo 显示「N 条视频」，而不是「抓取中」
    const dDeadline = Date.now() + 90000
    let ready = null
    while (Date.now() < dDeadline) {
      ready = await guest.eval(`return {
        info: (document.querySelector('.lp-dinfo') || {}).textContent || '',
        disabled: !!(document.querySelector('[data-dact="copy"]') || {}).disabled,
        chip: (document.querySelector('.lp-errchip') || {}).textContent || ''
      }`)
      if (ready && /(\d+) 条视频/.test(ready.info) && !ready.disabled) break
      await sleep(1500)
    }
    report.detailReady = ready
    const expected = ready && /(\d+) 条视频/.exec(ready.info) ? Number(/(\d+) 条视频/.exec(ready.info)[1]) : 0
    report.detailExpected = expected
    checker.check('详情视频抓取结束', expected > 0 && !ready.disabled, JSON.stringify(ready))

    if (expected > 0 && !ready.disabled) {
      await clearStorage(guest)
      const first = await trustedClick(guest, '[data-dact="copy"]')
      const firstWait = await waitButtonText(guest, '[data-dact="copy"]', STOP_RE, 240000)
      report.firstClick = first
      report.firstText = firstWait.text
      report.progressSeen = firstWait.lastProgress
      const progressMatch = /解析链接 \d+\/(\d+)/.exec(firstWait.lastProgress)
      checker.check('点一次即进入整表解析（不是 20 条一批）',
        !!progressMatch && Number(progressMatch[1]) > 20,
        firstWait.lastProgress || '(no progress text)')

      let finalText = firstWait.text
      if (!/已复制/.test(finalText)) {
        // 异步解析耗尽 user activation：第二次点击是纯写入，不再解析
        const second = await trustedClick(guest, '[data-dact="copy"]')
        const secondWait = await waitButtonText(guest, '[data-dact="copy"]', /已复制|解析失败|复制失败|暂无/, 60000)
        report.secondClick = second
        finalText = secondWait.text
      }
      report.finalText = finalText
      checker.check('按钮报告复制成功', /已复制 \d+ 条/.test(finalText), finalText)

      await sleep(800)
      const st = await readStorage(guest)
      const copied = st && st.lpLastCopy ? String(st.lpLastCopy) : ''
      const stats = (st && st.lpLastCopyStats) || null
      report.copyErr = st && st.lpCopyErr ? String(st.lpCopyErr) : null
      report.stats = stats
      const lines = copied ? copied.split('\n').filter(Boolean) : []
      report.lines = lines.length
      report.uniqueLines = new Set(lines).size
      report.allNumeric = lines.length > 0 && lines.every(line => OK_LINK.test(line))
      report.allUnique = lines.length > 0 && report.uniqueLines === lines.length
      report.quotaOut = /配额|未解析|限流|上限/.test(firstWait.text + ' ' + finalText + ' ' + String(ready.chip || ''))

      checker.check('剪贴板每行都是纯数字抖音链接', report.allNumeric, `lines=${lines.length} err=${report.copyErr}`)
      checker.check('剪贴板无重复', report.allUnique, `lines=${lines.length} unique=${report.uniqueLines}`)
      checker.check('整表条目数超过旧版 20 条上限', !!(stats && stats.items > 20), JSON.stringify(stats))

      // 配额足够时：每个占位都解析成功（filled=items），剪贴板行数=统计的 urls；
      // 配额用尽时：必须如实报「未解析」并给出可继续的文案（不能假装复制全了）。
      const allResolved = !!(stats && stats.unresolved === 0 && stats.filled === stats.items && lines.length === stats.urls && lines.length > 0)
      const quotaHonest = !!(stats && stats.unresolved > 0 && report.quotaOut && /未解析/.test(firstWait.text) && lines.length === stats.urls)
      checker.check('一次性覆盖全部（配额内全量 / 配额用尽如实报）',
        allResolved || quotaHonest,
        `copied=${lines.length} stats=${JSON.stringify(stats)} quotaOut=${report.quotaOut} first=${firstWait.text}`)
    }
  }

  report.pass = checker.summary('罗盘 2.9.2 批量复制一次复制全部')
  reportPath(report)
  process.exit(report.pass ? 0 : 1)
}

main().catch(error => {
  reportPath({ fatal: String((error && error.stack) || error) })
  console.error('LUOPAN_COPY_ALL_VERIFY_CRASH', error && error.message)
  process.exit(2)
})

/* Isolated NSIS downgrade/rollback rehearsal using the previous local installer. */
const { spawn, spawnSync, execFileSync } = require('child_process')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { childEnv } = require('./app-launch')

const ROOT = path.resolve(__dirname, '../..')
/** 从 release/ 自动取最新的两个安装包，避免硬编码版本号在发版后立即失效（2026-12-06 审查 P3-16）。 */
function installerFiles() {
  let names = []
  try { names = fs.readdirSync(path.join(ROOT, 'release')) } catch { return [] }
  const parse = name => {
    const m = /^ShopPilot-Setup-(\d+(?:\.\d+)*)\.exe$/i.exec(name)
    return m ? m[1].split('.').map(Number) : null
  }
  const compare = (a, b) => {
    const av = parse(a); const bv = parse(b)
    if (!av || !bv) return 0
    for (let i = 0; i < Math.max(av.length, bv.length); i++) {
      const d = (av[i] || 0) - (bv[i] || 0)
      if (d !== 0) return d
    }
    return 0
  }
  return names.filter(name => parse(name)).sort(compare)
}
const installers = installerFiles()
const CURRENT_SETUP = installers.length >= 2 ? path.join(ROOT, 'release', installers[installers.length - 1]) : ''
const PREVIOUS_SETUP = installers.length >= 2 ? path.join(ROOT, 'release', installers[installers.length - 2]) : ''
const PORT = Number(process.env.SHOPPILOT_ROLLBACK_PORT || 9252)
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

class CDP {
  constructor(url) {
    this.ws = new WebSocket(url)
    this.id = 0
    this.pending = new Map()
    this.ready = new Promise((resolve, reject) => { this.ws.onopen = resolve; this.ws.onerror = reject })
    this.ws.onmessage = event => {
      const message = JSON.parse(event.data)
      if (message.id == null) return
      const pending = this.pending.get(message.id)
      if (!pending) return
      this.pending.delete(message.id)
      message.error ? pending.reject(new Error(message.error.message)) : pending.resolve(message.result)
    }
  }
  async eval(code) {
    await this.ready
    const id = ++this.id
    const result = await new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      this.ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression: `(async()=>{${code}})()`, awaitPromise: true, returnByValue: true } }))
    })
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text)
    return result.result?.value
  }
  close() { try { this.ws.close() } catch {} }
}

async function waitFor(fn, timeoutMs = 90000) {
  const end = Date.now() + timeoutMs
  while (Date.now() < end) {
    try {
      const value = await fn()
      if (value) return value
    } catch {}
    await sleep(500)
  }
  throw new Error('timeout waiting for rollback condition')
}

/**
 * 本次临时安装目录里的 ShopPilot.exe —— NSIS 静默安装会按 runAfterFinish 自动拉起应用，
 * 那个实例不是我们的直接子进程，所以只能按**安装路径**收敛（路径是本次运行独有的临时目录）。
 */
let installTarget = null

/**
 * 只结束"本次安装目录里"的 ShopPilot 进程。
 * 不用 `taskkill /IM ShopPilot.exe /T /F`：那会把**并发跑着的其它验收套件**连根杀掉
 * （2026-10-18 实测过一次：某个套件运行中被别的运行掐死）。
 * 清理上一轮残留统一收敛到 run-acceptance.ps1 开头的 Kill-ShopPilot，脚本自己不做全局清理。
 */
function killStray(exe = installTarget) {
  if (!exe) return
  const escaped = String(exe).replace(/'/g, "''")
  try {
    execFileSync('powershell.exe', ['-NoProfile', '-Command',
      `Get-Process -Name ShopPilot -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq '${escaped}' } | Stop-Process -Force -ErrorAction SilentlyContinue`
    ], { stdio: 'ignore' })
  } catch {}
}

function productVersion(exe) {
  const escaped = exe.replace(/'/g, "''")
  return execFileSync('powershell.exe', ['-NoProfile', '-Command', `(Get-Item -LiteralPath '${escaped}').VersionInfo.ProductVersion`], { encoding: 'utf8' }).trim()
}

async function waitForStableFile(file) {
  await waitFor(() => fs.existsSync(file))
  let previous = ''
  let stable = 0
  while (stable < 4) {
    const stat = fs.statSync(file)
    const signature = `${stat.size}:${stat.mtimeMs}`
    if (signature === previous) stable++
    else stable = 0
    previous = signature
    await sleep(500)
  }
}

async function install(setup, installDir) {
  const child = spawn(setup, ['/S', `/D=${installDir}`], { detached: true, stdio: 'ignore' })
  child.unref()
  const exe = path.join(installDir, 'ShopPilot.exe')
  installTarget = exe
  await waitForStableFile(exe)
  await sleep(1500)
  killStray(exe)
  return exe
}

async function launch(exe, userData, port) {
  const appData = path.join(userData, 'appdata')
  const child = spawn(exe, ['--no-sandbox', `--remote-debugging-port=${port}`, `--user-data-dir=${userData}`, '--disable-features=CalculateNativeWinOcclusion'], {
    cwd: path.dirname(exe), stdio: ['ignore', 'pipe', 'pipe'], env: childEnv({ APPDATA: appData, LOCALAPPDATA: appData, SHOPILOT_DISABLE_CDP_FP: '1' })
  })
  await waitFor(async () => fetch(`http://127.0.0.1:${port}/json/version`).then(response => response.ok).catch(() => false), 30000)
  const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json()
  const target = targets.find(item => item.type === 'page' && item.url.includes('index.html'))
  if (!target) throw new Error('rollback app renderer target missing')
  const cdp = new CDP(target.webSocketDebuggerUrl)
  await cdp.eval('return !!window.shopilot')
  return { child, cdp }
}

async function stop(context) {
  context?.cdp?.close()
  if (context?.child?.pid) {
    try { execFileSync('taskkill', ['/PID', String(context.child.pid), '/T', '/F'], { stdio: 'ignore' }) } catch {}
  }
  await sleep(1200)
  // 兜底：NSIS 自动拉起的实例可能还在（按本次安装路径收敛，不碰并发跑的其它套件）
  killStray()
}

async function uninstall(installDir) {
  const uninstaller = path.join(installDir, 'Uninstall ShopPilot.exe')
  if (!fs.existsSync(uninstaller)) return false
  const child = spawn(uninstaller, ['/S'], { detached: true, stdio: 'ignore' })
  child.unref()
  await waitFor(() => {
    const tasks = spawnSync('tasklist', ['/FI', 'IMAGENAME eq Un_A.exe'], { encoding: 'utf8' })
    const tasks2 = spawnSync('tasklist', ['/FI', 'IMAGENAME eq Au_.exe'], { encoding: 'utf8' })
    return !fs.existsSync(path.join(installDir, 'ShopPilot.exe')) && !/Un_A\.exe|Au_\.exe/i.test(`${tasks.stdout || ''}\n${tasks2.stdout || ''}`)
  }, 90000)
  await sleep(2500)
  // The directory is a disposable rehearsal target. Removing it after the
  // NSIS self-copy exits prevents the next install from racing delayed deletes.
  try { fs.rmSync(installDir, { recursive: true, force: true }) } catch {}
  return !fs.existsSync(path.join(installDir, 'ShopPilot.exe'))
}

async function main() {
  const report = { startedAt: new Date().toISOString(), status: 'failed', checks: [], note: 'Temporary directory only; previous local installer 0.4.46 and current 0.4.47. No customer data or real store.' }
  const check = (name, passed, detail = '') => {
    report.checks.push({ name, passed: !!passed, detail: String(detail).slice(0, 300) })
    console.log(`${passed ? 'PASS' : 'FAIL'} - ${name}${detail ? ` :: ${detail}` : ''}`)
  }
  const tempRoot = path.join(os.tmpdir(), `shopilot-rollback-${Date.now()}`)
  const installDir = path.join(tempRoot, 'installed')
  const userData = path.join(tempRoot, 'userdata')
  let context
  try {
    if (!fs.existsSync(CURRENT_SETUP) || !fs.existsSync(PREVIOUS_SETUP)) throw new Error('current or previous installer missing')
    fs.mkdirSync(tempRoot, { recursive: true })
    const currentExe = await install(CURRENT_SETUP, installDir)
    check('0.4.47 installs into an isolated directory', fs.existsSync(currentExe), productVersion(currentExe))
    check('current installer binary reports version 0.4.47', productVersion(currentExe).startsWith('0.4.47'))
    context = await launch(currentExe, userData, PORT)
    const created = await context.cdp.eval(`return await window.shopilot.store.create({name:'rollback-fixture',platform:'本地回滚夹具',adminUrl:'http://127.0.0.1:1/'})`)
    check('current installed build writes a temporary fixture store', created?.ok === true)
    await stop(context); context = null
    const removedCurrent = await uninstall(installDir)
    check('rollback rehearsal stops and removes current build before downgrade', removedCurrent && !fs.existsSync(currentExe))

    const previousExe = await install(PREVIOUS_SETUP, installDir)
    const previousVersion = productVersion(previousExe)
    check('previous 0.4.46 installer replaces the current binary', previousVersion.startsWith('0.4.46'), previousVersion)
    context = await launch(previousExe, userData, PORT)
    const previousStores = await context.cdp.eval('return await window.shopilot.store.list()')
    check('previous build starts after rollback and preserves fixture store', previousStores?.ok === true && (previousStores.data || []).some(store => store.name === 'rollback-fixture'))
    await stop(context); context = null
    const removedPrevious = await uninstall(installDir)
    check('rollback rehearsal removes previous build before restoring current', removedPrevious && !fs.existsSync(previousExe))

    const restoredExe = await install(CURRENT_SETUP, installDir)
    check('current 0.4.47 installer can be restored after rollback', productVersion(restoredExe).startsWith('0.4.47'), productVersion(restoredExe))
    context = await launch(restoredExe, userData, PORT)
    const restoredStores = await context.cdp.eval('return await window.shopilot.store.list()')
    check('restored current build preserves fixture store', restoredStores?.ok === true && (restoredStores.data || []).some(store => store.name === 'rollback-fixture'))
    await stop(context); context = null

    const removed = await uninstall(installDir)
    check('rollback rehearsal cleanup removes temporary install directory', removed && !fs.existsSync(path.join(installDir, 'ShopPilot.exe')))
    check('rollback rehearsal preserves temporary user data for recovery', fs.existsSync(userData))
    report.status = report.checks.every(item => item.passed) ? 'passed' : 'failed'
  } catch (error) {
    report.error = String(error?.stack || error)
    console.error('INSTALLER_ROLLBACK_FAIL', report.error)
  } finally {
    await stop(context)
    try { await uninstall(installDir) } catch {}
    try { fs.rmSync(tempRoot, { recursive: true, force: true }) } catch {}
    report.finishedAt = new Date().toISOString()
    fs.mkdirSync(path.join(ROOT, 'artifacts', 'agent'), { recursive: true })
    fs.writeFileSync(path.join(ROOT, 'artifacts', 'agent', 'installer-rollback-report.json'), JSON.stringify(report, null, 2))
  }
  if (report.status !== 'passed') process.exitCode = 1
}

main().catch(error => { console.error(error); process.exitCode = 1 })

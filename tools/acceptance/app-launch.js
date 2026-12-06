/**
 * Acceptance app launcher.
 *
 * The source Electron runner is useful during development, but on this Windows
 * host it can fail before Chromium creates its lock/DevToolsActivePort. Acceptance
 * should exercise the same final executable users receive. Set
 * SHOPILOT_ACCEPTANCE_APP to override the executable, or set
 * SHOPILOT_ACCEPTANCE_SOURCE=1 to force the source runner.
 */
const path = require('path')
const fs = require('fs')

function resolveApp(root) {
  const override = process.env.SHOPILOT_ACCEPTANCE_APP
  if (override && fs.existsSync(override)) return { executable: override, packaged: true }
  const packaged = path.join(root, 'release', 'win-unpacked', 'ShopPilot.exe')
  if (process.env.SHOPILOT_ACCEPTANCE_SOURCE !== '1' && fs.existsSync(packaged)) {
    // 打包产物必须不落后于 out/：否则验收静默跑旧代码，PASS 不能作为本版证据
    // （2026-10-17 实测：out 12:40、app.asar 11:32，m1 的失败项在旧包里根本不存在；
    //  2026-11-29 审查把它从"只警告"改成默认阻断，允许用环境变量显式接受旧包）。
    let stale = false
    try {
      const outMain = path.join(root, 'apps', 'desktop', 'out', 'main', 'index.js')
      const asar = path.join(root, 'release', 'win-unpacked', 'resources', 'app.asar')
      stale = fs.existsSync(outMain) && fs.existsSync(asar) && fs.statSync(outMain).mtimeMs > fs.statSync(asar).mtimeMs + 1000
    } catch {
      // 文件时间读不到（权限/被杀软占用）时不阻断；只有"确认落后"才拒绝。
      stale = false
    }
    if (stale) {
      if (process.env.SHOPILOT_ACCEPTANCE_ALLOW_STALE === '1') {
        console.warn('[app-launch] 警告：out/ 比 release/win-unpacked 新，按 SHOPILOT_ACCEPTANCE_ALLOW_STALE=1 继续跑旧包')
      } else {
        throw new Error('[app-launch] out/ 比 release/win-unpacked 新：验收会跑旧代码，拒绝作为本版证据。请先 `pnpm build` 再 `pnpm exec electron-builder --win --x64 --dir`；确需跑旧包请设 SHOPILOT_ACCEPTANCE_ALLOW_STALE=1')
      }
    }
    return { executable: packaged, packaged: true }
  }
  return {
    // 本机源码运行器：pnpm junction 里的 electron 会崩（见 start-shoppilot.cmd 注释），
    // 允许用 SHOPILOT_ACCEPTANCE_RUNTIME 指向独立 runtime 副本。
    executable: process.env.SHOPILOT_ACCEPTANCE_RUNTIME || path.join(root, 'node_modules', 'electron', 'dist', 'electron.exe'),
    packaged: false
  }
}

/**
 * 强制使用源码运行器：依赖「进程内测试钩子」的阶段必须走这里——生产包里钩子被统一验收门禁
 * 关掉（services/acceptance-gate.ts），拿打包产物跑只会得到"钩子没执行"的假失败。
 *
 * 源码运行器必须保证 out/ 是本版源码构建出来的：否则 stage2 会拿着旧主进程产物跑出假 PASS。
 * resolveApp 的 release 陈旧检查覆盖不到这条路径，所以这里单独比一次主进程 bundle 的 mtime。
 */
function newestSourceMtime(root) {
  let newest = 0
  const visit = dir => {
    let entries
    try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch { return }
    for (const entry of entries) {
      if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) visit(full)
      else {
        try { newest = Math.max(newest, fs.statSync(full).mtimeMs) } catch { /* 读不到的源文件不参与 */ }
      }
    }
  }
  // 主进程 bundle 的输入：主进程源码 + 共享包 + 构建配置
  visit(path.join(root, 'apps', 'desktop', 'src', 'main'))
  visit(path.join(root, 'packages', 'shared', 'src'))
  for (const file of ['electron.vite.config.ts', 'package.json']) {
    try { newest = Math.max(newest, fs.statSync(path.join(root, file)).mtimeMs) } catch { /* 缺文件时交给构建报错 */ }
  }
  return newest
}

function sourceApp(root) {
  const outMain = path.join(root, 'apps', 'desktop', 'out', 'main', 'index.js')
  if (!fs.existsSync(outMain)) {
    throw new Error('[app-launch] apps/desktop/out 不存在：源码运行器需要先 `pnpm build`')
  }
  let stale = false
  try { stale = newestSourceMtime(root) > fs.statSync(outMain).mtimeMs + 1000 } catch { stale = false }
  if (stale) {
    if (process.env.SHOPILOT_ACCEPTANCE_ALLOW_STALE === '1') {
      console.warn('[app-launch] 警告：out/ 落后于源码，按 SHOPILOT_ACCEPTANCE_ALLOW_STALE=1 继续跑源码产物')
    } else {
      throw new Error('[app-launch] out/ 落后于源码：源码验收会跑旧主进程产物，不能作为本版证据。请先 `pnpm build`')
    }
  }
  return {
    executable: process.env.SHOPILOT_ACCEPTANCE_RUNTIME || path.join(root, 'node_modules', 'electron', 'dist', 'electron.exe'),
    packaged: false
  }
}

function appArgs(root, app, { port, userData, extra = [] } = {}) {
  // 验收必须跑在隔离的数据目录里：不传 userData 等于直接读写用户的真实库
  // （2026-12-05 审查：15 个启动脚本正是这样对着真实库跑的）。确需真实数据的探针不要走本函数。
  if (!userData || !String(userData).trim()) {
    throw new Error('[app-launch] 缺少 userData：验收启动必须指定隔离的 --user-data-dir，拒绝使用默认数据目录')
  }
  const args = []
  if (!app.packaged) args.push(root)
  args.push('--no-sandbox')
  if (port !== undefined && port !== null) args.push(`--remote-debugging-port=${port}`)
  args.push(`--user-data-dir=${userData}`)
  args.push(...extra)
  return args
}

/**
 * 启动被测应用要用的环境变量。
 *
 * 默认带 `SHOPILOT_ACCEPTANCE=1`（验收钩子的运行期开关；数据目录隔离由应用侧
 * "带 --user-data-dir 就一定用它"保证，不依赖这个变量）。调用方显式传了就以调用方为准。
 *
 * 必须剥掉 `ELECTRON_RUN_AS_NODE`：从 DSH / Electron 宿主里 spawn 出来的子进程会继承它，
 * Electron 于是退化成**纯 Node**，把 `--remote-debugging-port` / `--user-data-dir` 当成
 * Node 的非法选项，打印 `bad option: ...` 后立刻退出（exit 9）——表现就是
 * 「主窗口 CDP 未就绪」，而不是任何功能缺陷（2026-10-18 实测）。
 * 只剥这一个变量：其余宿主变量（代理、locale 等）照旧透传。
 */
function childEnv(extra = {}) {
  const env = { ...process.env, SHOPILOT_ACCEPTANCE: '1', ...extra }
  delete env.ELECTRON_RUN_AS_NODE
  return env
}

module.exports = { resolveApp, sourceApp, appArgs, childEnv }

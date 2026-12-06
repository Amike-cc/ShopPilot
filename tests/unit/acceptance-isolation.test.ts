import { describe, expect, it } from 'vitest'
import { createRequire } from 'node:module'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'

/**
 * 验收隔离（2026-12-05 审查 P0）。
 *
 * Electron 44 实测已把 `--user-data-dir` 原生映射到 `app.getPath('userData')`，但旧版本/手工
 * 参数/相对路径仍可能分裂；应用侧此前只在 `SHOPILOT_ACCEPTANCE=1` 时对齐，而带没带这个变量
 * 全靠每个启动脚本自觉——tools/acceptance 里 15 个脚本、tools/ui 与 tools/release 下全部脚本
 * 都只传了参数没带变量，等于一直对着用户的真实库跑。
 *
 * 两道闸：应用侧"带了参数就一定用它"（兜底/空值 fail-closed），启动器侧"默认带开关、
 * 缺 userData 直接报错"，并对 tools/** 的每个启动脚本做静态检查。
 */

const require = createRequire(import.meta.url)
const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8')
const MAIN = read('apps/desktop/src/main/index.ts')

describe('应用侧：命令行带了 --user-data-dir 就一定用它', () => {
  const align = MAIN.match(/\/\/ 多个同名参数取最后一个[\s\S]*?\n\}\n/)

  it('对齐不再依赖 SHOPILOT_ACCEPTANCE 环境变量', () => {
    expect(align).toBeTruthy()
    const block = align ? align[0] : ''
    expect(block).toContain("app.setPath('userData', cliDir)")
    expect(block).not.toContain('SHOPILOT_ACCEPTANCE')
    // 旧写法：包在验收变量里，没带变量就静默用默认目录
    expect(MAIN).not.toMatch(/if \(process\.env\.SHOPILOT_ACCEPTANCE === '1'\) \{\s*\n\s*const userDataArg/)
  })

  it('相对路径转绝对、空值/不可用目录拒绝启动，绝不回落到默认数据目录', () => {
    const block = align ? align[0] : ''
    expect(block).toContain('const rawArg = process.argv.filter(arg => arg.startsWith(\'--user-data-dir=\')).pop()')
    expect(block).toContain('const cliDir = resolve(raw)')
    expect(block).toContain('mkdirSync(cliDir, { recursive: true })')
    expect(block).toContain("if (!raw) problem = '--user-data-dir 为空'")
    expect(block).toContain('if (problem)')
    expect(block).toContain('app.exit(1)')
  })

  it('对齐发生在单实例锁之前（否则隔离实例会和用户正在用的实例抢同一把锁）', () => {
    expect(MAIN.indexOf("app.setPath('userData', cliDir)")).toBeLessThan(MAIN.indexOf('app.requestSingleInstanceLock()'))
  })
})

describe('启动器：app-launch.js', () => {
  const launch = require('../../tools/acceptance/app-launch.js') as {
    appArgs: (root: string, app: { packaged: boolean }, opts: { port?: string | number; userData?: string | null; extra?: string[] }) => string[]
    childEnv: (extra?: Record<string, string>) => Record<string, string | undefined>
    sourceApp: (root: string) => { executable: string; packaged: boolean }
  }

  it('childEnv 默认带 SHOPILOT_ACCEPTANCE=1，并剥掉 ELECTRON_RUN_AS_NODE', () => {
    const previous = process.env.ELECTRON_RUN_AS_NODE
    process.env.ELECTRON_RUN_AS_NODE = '1'
    try {
      const env = launch.childEnv({ NODE_ENV: 'production' })
      expect(env.SHOPILOT_ACCEPTANCE).toBe('1')
      expect(env.NODE_ENV).toBe('production')
      expect('ELECTRON_RUN_AS_NODE' in env).toBe(false)
      // 调用方显式传了就以调用方为准
      expect(launch.childEnv({ SHOPILOT_ACCEPTANCE: '0' }).SHOPILOT_ACCEPTANCE).toBe('0')
    } finally {
      if (previous === undefined) delete process.env.ELECTRON_RUN_AS_NODE
      else process.env.ELECTRON_RUN_AS_NODE = previous
    }
  })

  it('appArgs 缺 userData 直接报错，绝不带着默认数据目录启动', () => {
    const app = { packaged: false }
    expect(() => launch.appArgs('D:/repo', app, { port: 9300 })).toThrow(/userData/)
    expect(() => launch.appArgs('D:/repo', app, { port: 9300, userData: '   ' })).toThrow(/userData/)
    expect(launch.appArgs('D:/repo', app, { port: 9300, userData: 'D:/tmp/ud' })).toContain('--user-data-dir=D:/tmp/ud')
  })

  it('依赖进程内测试钩子的阶段用源码运行器（生产包里钩子被统一验收门禁关闭）', () => {
    // sourceApp 现在会校验 out/ 不落后于源码；用临时目录构造一个"刚构建完"的根。
    // 测试不能受宿主上同名验收环境变量影响（否则 stale 分支会被 ALLOW_STALE 放行、可执行文件被替换）。
    const previousStale = process.env.SHOPILOT_ACCEPTANCE_ALLOW_STALE
    const previousRuntime = process.env.SHOPILOT_ACCEPTANCE_RUNTIME
    delete process.env.SHOPILOT_ACCEPTANCE_ALLOW_STALE
    delete process.env.SHOPILOT_ACCEPTANCE_RUNTIME
    const root = mkdtempSync(join(tmpdir(), 'shopilot-source-app-'))
    try {
      mkdirSync(join(root, 'apps', 'desktop', 'src', 'main'), { recursive: true })
      mkdirSync(join(root, 'apps', 'desktop', 'out', 'main'), { recursive: true })
      writeFileSync(join(root, 'apps', 'desktop', 'src', 'main', 'index.ts'), '// source\n')
      writeFileSync(join(root, 'apps', 'desktop', 'out', 'main', 'index.js'), '// built\n')
      const source = launch.sourceApp(root)
      expect(source.packaged).toBe(false)
      expect(source.executable).toContain('electron.exe')
      // 源码比 out 新时必须拒绝，避免源码验收跑旧主进程产物
      const future = new Date(Date.now() + 5_000)
      utimesSync(join(root, 'apps', 'desktop', 'src', 'main', 'index.ts'), future, future)
      expect(() => launch.sourceApp(root)).toThrow(/out\/ 落后于源码/)
    } finally {
      rmSync(root, { recursive: true, force: true })
      if (previousStale === undefined) delete process.env.SHOPILOT_ACCEPTANCE_ALLOW_STALE
      else process.env.SHOPILOT_ACCEPTANCE_ALLOW_STALE = previousStale
      if (previousRuntime === undefined) delete process.env.SHOPILOT_ACCEPTANCE_RUNTIME
      else process.env.SHOPILOT_ACCEPTANCE_RUNTIME = previousRuntime
    }
    expect(read('tools/acceptance/m2-runner.js')).toMatch(/const source = sourceApp\(root\)[\s\S]{0,300}appArgs\(root, source, \{ userData \}\)/)
    // 阶段1/2 都固定源码运行器：生产包会门禁掉代理回显/测试钩子，单独跑 stage1 会假失败
    expect(read('tools/acceptance/m2-runner.js')).toMatch(/async function stage1\(\) \{[\s\S]{0,400}const source = sourceApp\(root\)[\s\S]{0,300}appArgs\(root, source, \{ port: PORT, userData \}\)/)
    // 跳过的阶段显示 SKIP，不能把没跑过的阶段汇总成 PASS
    expect(read('tools/acceptance/m2-runner.js')).toContain("v === null ? 'SKIP'")
  })
})

describe('每个会启动被测应用的脚本都自带隔离', () => {
  const acceptanceDir = join(process.cwd(), 'tools', 'acceptance')
  /**
   * 故意使用真实数据的探针：它们本来就不传 --user-data-dir，文件头有说明。
   * 其余 tools/** 下启动 Electron/ShopPilot 的脚本，必须出现隔离目录（--user-data-dir）
   * 或走 appArgs/childEnv 统一启动器；只看 SHOPPILOT_ACCEPTANCE 不算数——那只是钩子开关。
   */
  const REAL_DATA_PROBES = new Set([
    'tools/acceptance/sales-metrics-real-probe.js',
    'tools/acceptance/sales-metrics-anchor-probe.js',
    'tools/acceptance/sales-metrics-soak.js',
    'tools/acceptance/sales-metrics-db-inspect.js',
    'tools/acceptance/m0-db-verify.js',
    'tools/acceptance/cleanup-agent-fixture.js'
  ])
  function walk(dir: string, out: string[] = []): string[] {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name === 'artifacts') continue
      const full = join(dir, entry.name)
      if (entry.isDirectory()) walk(full, out)
      else if (/\.(js|mjs|cjs)$/.test(entry.name)) out.push(full)
    }
    return out
  }

  it('tools/** 下启动被测应用的脚本必须带隔离数据目录（不再因“没写 userData 字样”而跳过）', () => {
    const offenders: string[] = []
    for (const full of walk(join(process.cwd(), 'tools'))) {
      const rel = relative(process.cwd(), full).replace(/\\/g, '/')
      if (rel === 'tools/acceptance/app-launch.js' || REAL_DATA_PROBES.has(rel)) continue
      const source = readFileSync(full, 'utf8')
      // 只看真正启动进程的脚本；不是启动器的工具不参与
      if (!/spawn\(|execFile\(|execFileSync\(/.test(source)) continue
      // 只看会启动 Electron/ShopPilot 的脚本
      if (!/electron\.exe|ShopPilot\.exe|resolveApp\(|sourceApp\(|appArgs\(/.test(source)) continue
      // 必须有隔离目录：统一启动器或显式 --user-data-dir
      if (!/--user-data-dir|appArgs\(|childEnv\(/.test(source)) offenders.push(rel)
    }
    expect(offenders).toEqual([])
  })

  it('CDP 指纹开关没有拼错（拼错时 CDP 指纹不会被禁用，外部 CDP 会与注入争用 debugger）', () => {
    const offenders = readdirSync(acceptanceDir)
      .filter(file => /\.(js|mjs|cjs)$/.test(file))
      .filter(file => readFileSync(join(acceptanceDir, file), 'utf8').includes('SHOPPILOT_DISABLE_CDP_FP'))
    expect(offenders).toEqual([])
  })

  it('隔离实例不会迁移/删除真实 APPDATA 下的 agent-memory（防验收收尾删真实记忆）', () => {
    const source = read('apps/desktop/src/main/services/agent-memory.ts')
    expect(source).toContain('shouldMigrateLegacyMemoryRoot')
    expect(source).toContain("startsWith('--user-data-dir=')")
    expect(source).toContain('老目录保留')
    expect(source).not.toContain('rmSync(legacy')
  })
})

describe('测试钩子都过统一验收门禁（生产包里设同名环境变量也不生效）', () => {
  it('指纹自检 SHOPILOT_FP_AUTOTEST', () => {
    expect(MAIN).toContain("if (process.env.SHOPILOT_FP_AUTOTEST === '1' && acceptanceHooksEnabled()) {")
    expect(MAIN).toContain("import { acceptanceHooksEnabled } from './services/acceptance-gate'")
  })

  it('凭据明文回退 SHOPILOT_ALLOW_PLAINTEXT_CREDENTIALS', () => {
    const source = read('apps/desktop/src/main/services/credential-store.ts')
    expect(source).toContain("return process.env.SHOPILOT_ALLOW_PLAINTEXT_CREDENTIALS === '1' && acceptanceHooksEnabled()")
    expect(source).toContain("import { acceptanceHooksEnabled } from './acceptance-gate'")
  })

  it('代理体检回显地址 SHOPILOT_PROXY_ECHO_URL', () => {
    expect(read('apps/desktop/src/main/browser/proxy-manager.ts')).toContain("new URL((acceptanceHooksEnabled() ? process.env.SHOPILOT_PROXY_ECHO_URL : '') || DEFAULT_PROXY_ECHO_URL)")
  })

  it('店铺清单导入跳过文件框 SHOPILOT_TEST_STORE_IMPORT_CSV', () => {
    expect(read('apps/desktop/src/main/ipc/store-handlers.ts')).toContain("const testFile = acceptanceHooksEnabled() ? String(process.env.SHOPILOT_TEST_STORE_IMPORT_CSV || '') : ''")
  })
})

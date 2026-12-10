import { describe, it, expect, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

// 注入器在注册时会读档案库、失败时写主进程日志：这两个依赖在单测里用假实现顶掉
vi.mock('../../apps/desktop/src/main/db/database', () => ({
  getDatabase: () => ({
    prepare: () => ({
      get: () => ({
        user_agent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.0.0 Safari/537.36',
        language: 'zh-CN',
        timezone: 'Asia/Shanghai',
        screen_width: 1920,
        screen_height: 1080,
        color_depth: 24,
        hardware_concurrency: 8,
        webgl_vendor: 'Google Inc. (NVIDIA)',
        webgl_renderer: 'ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 Direct3D11 vs_5_0 ps_5_0, D3D11)'
      })
    })
  })
}))
vi.mock('../../apps/desktop/src/main/services/logger', () => ({ logMain: vi.fn() }))

import { buildAppliedProbeScript, buildInjectScript, buildWorkerInjectScript, highEntropyConstants, highEntropyValuesForPlatform, parseUaClientHints, platformFromUa, registerFingerprintTarget, unregisterFingerprintTarget, waitForFingerprintReady } from '../../apps/desktop/src/main/browser/fingerprint-injector'

/**
 * 指纹注入脚本的回归网（2026-10-16 审查）。
 *
 * 这里**真的把生成的脚本跑起来**（喂假 navigator/screen），而不是只断言源码里有某个字符串——
 * 之前那版 `availHeight = height - 40` 就是"看着挺合理、跑起来会出负数"的典型。
 *
 * 已确认并在此钉住的缺陷：
 *   ① 改写的 getter 没有 `toString` 伪装 → 平台一句 `.get.toString()` 就能看出不是原生；
 *   ② `navigator.webdriver` / `platform` / `deviceMemory` 缺失（自动化痕迹与常见字段缺口）；
 *   ③ `screen.availHeight` 硬编码 -40，屏幕很矮时得到负数，与 availWidth 口径也不一致；
 *   ④ 注入失败在页面里静默 —— 至少在**主进程日志**要留痕（页面里绝不能打日志：前缀本身是指纹）。
 */

const read = (p: string) => readFileSync(resolve(p), 'utf8')
const INJECTOR = read('apps/desktop/src/main/browser/fingerprint-injector.ts')

const PROFILE = {
  timezone: 'Asia/Shanghai',
  userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.0.0 Safari/537.36',
  language: 'zh-CN',
  screenWidth: 1920,
  screenHeight: 1080,
  colorDepth: 24,
  hardwareConcurrency: 16,
  webglVendor: 'Google Inc. (NVIDIA)',
  webglRenderer: 'ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 Direct3D11 vs_5_0 ps_5_0, D3D11)'
}

/** 把注入脚本跑在一个只有 navigator/screen/window + 可选 DOM 桩的沙箱里 */
function runScript(profile: Record<string, unknown>, extra: Record<string, unknown> = {}): { navigator: any; screen: any; window: any; canvas: any } {
  const sandbox = {
    navigator: {} as Record<string, unknown>,
    screen: {} as Record<string, unknown>,
    window: {} as Record<string, unknown>
  }
  const script = buildInjectScript(profile as never)
  const names = ['navigator', 'screen', 'window', ...Object.keys(extra)]
  const fn = new Function(...names, script)
  // 真实环境里每个文档有各自的 globalThis；单测共用 Node 全局，所以要手动复位"只装一次"的守卫
  delete (globalThis as unknown as Record<string, unknown>).__fpReady
  fn(sandbox.navigator, sandbox.screen, sandbox.window, ...Object.values(extra))
  return { navigator: sandbox.navigator, screen: sandbox.screen, window: sandbox.window, canvas: (extra.HTMLCanvasElement as any)?.prototype }
}

/** 极简 canvas 桩：16×4 像素，getImageData 返回给定像素的副本 */
function canvasStub(pixels: number[]) {
  const base = Uint8ClampedArray.from(pixels)
  class FakeCtx {
    getImageData() {
      // 模拟 Chromium 的 WebIDL brand check：拿 Canvas2D 的方法去 call Offscreen 上下文会抛
      if (!(this instanceof FakeCtx)) throw new TypeError('Illegal invocation')
      return { data: Uint8ClampedArray.from(base) }
    }
    putImageData() { /* 只用于拷贝画布 */ }
  }
  const contexts = new Map<FakeCanvas, FakeCtx>()
  class FakeCanvas {
    width = 16
    height = 4
    getContext() {
      if (!contexts.has(this)) contexts.set(this, new FakeCtx())
      return contexts.get(this)!
    }
    toDataURL() { return 'data:image/png;base64,ORIGINAL' }
  }
  return { HTMLCanvasElement: FakeCanvas, CanvasRenderingContext2D: FakeCtx, document: { createElement: () => new FakeCanvas() }, base }
}

/** OffscreenCanvas 桩：独立接口（不能把 Canvas2D 的方法借过来用） */
function offscreenStub(pixels: number[]) {
  const base = Uint8ClampedArray.from(pixels)
  class FakeOffCtx {
    getImageData() {
      if (!(this instanceof FakeOffCtx)) throw new TypeError('Illegal invocation')
      return { data: Uint8ClampedArray.from(base) }
    }
    putImageData() { FakeOffscreen.putCount += 1 }
  }
  class FakeOffscreen {
    static putCount = 0
    width = 16
    height = 4
    private ctx?: FakeOffCtx
    getContext() {
      if (!this.ctx) this.ctx = new FakeOffCtx()
      return this.ctx
    }
    toDataURL() { return 'data:image/png;base64,OFFSCREEN' }
    convertToBlob() { return Promise.resolve(null) }
  }
  return { OffscreenCanvas: FakeOffscreen, OffscreenCanvasRenderingContext2D: FakeOffCtx, base }
}

describe('注入脚本真跑：值改对了，而且不像被改过', () => {
  it('Edge/Opera/iOS Chrome 不伪造 Google Chrome 品牌（宁可如实报告未生效）', () => {
    expect(parseUaClientHints(PROFILE.userAgent)?.brands.map(b => b.brand)).toContain('Google Chrome')
    for (const token of ['Edg', 'OPR', 'CriOS']) {
      const ua = PROFILE.userAgent.replace('Chrome/152.0.0.0', `${token}/152.0.0.0`)
      expect(parseUaClientHints(ua)).toBeNull()
    }
  })

  it('覆盖 navigator 关键字段，并与 UA 自洽', () => {
    const { navigator } = runScript(PROFILE)
    expect(navigator.userAgent).toBe(PROFILE.userAgent)
    expect(navigator.language).toBe('zh-CN')
    expect(navigator.languages).toEqual(['zh-CN', 'en-US']) // 与请求头 `zh-CN,en-US` 同源，不能只有一个
    expect(navigator.hardwareConcurrency).toBe(16)
    expect(navigator.webdriver).toBe(false)
    expect(navigator.platform).toBe('Win32') // 从 UA 推，不能与 UA 矛盾
    expect([0.25, 0.5, 1, 2, 4, 8]).toContain(navigator.deviceMemory)
    // 真 Chrome 的 UA-CH 对象是稳定引用（每次访问都新建对象是一行可检出的注入特征）
    expect(navigator.userAgentData).toBe(navigator.userAgentData)
    expect(navigator.userAgentData.platform).toBe('Windows')
  })

  it('screen 四项齐全且自洽（availHeight 不许是负数）', () => {
    const normal = runScript(PROFILE)
    expect(normal.screen.width).toBe(1920)
    expect(normal.screen.availWidth).toBe(1920)
    expect(normal.screen.height).toBe(1080)
    expect(normal.screen.availHeight).toBeGreaterThan(0)
    expect(normal.screen.availHeight).toBeLessThanOrEqual(1080)
    expect(normal.screen.availTop).toBe(0)
    expect(normal.screen.availLeft).toBe(0)

    // 回归：屏幕比"任务栏高度"还矮时，旧实现会算出负数
    const tiny = runScript({ ...PROFILE, screenHeight: 30 })
    expect(tiny.screen.availHeight).toBeGreaterThanOrEqual(1)
  })

  it('视口字段跟随窗口实时变化（回归：2026-10-17 收起侧栏后 innerWidth 仍是旧宽度）', () => {
    // 模拟真实 Window：innerWidth 是可变 accessor；注入后必须仍返回实时值，
    // 不能把 document-start 那一刻的宽度固化成常量（否则响应式页面永不回流）。
    let width = 778
    let height = 706
    const win: Record<string, unknown> = {}
    Object.defineProperty(win, 'innerWidth', { configurable: true, get: () => width })
    Object.defineProperty(win, 'innerHeight', { configurable: true, get: () => height })
    Object.defineProperty(win, 'outerWidth', { configurable: true, get: () => 1416 })
    Object.defineProperty(win, 'outerHeight', { configurable: true, get: () => 908 })
    Object.defineProperty(win, 'devicePixelRatio', { configurable: true, get: () => 1.25 })
    const script = buildInjectScript(PROFILE as never)
    delete (globalThis as unknown as Record<string, unknown>).__fpReady
    new Function('navigator', 'screen', 'window', script)({}, {}, win)
    expect(win.innerWidth).toBe(778)
    expect(win.devicePixelRatio).toBe(1.25)
    width = 498
    height = 640
    expect(win.innerWidth).toBe(498)
    expect(win.innerHeight).toBe(640)
    // 宿主窗口宽度不随 webview 容器变化，仍取真实值
    expect(win.outerWidth).toBe(1416)
  })

  it('getter 伪装成原生：toString 不许暴露被改写的事实', () => {
    const { navigator, screen } = runScript(PROFILE)
    const uaGetter = Object.getOwnPropertyDescriptor(navigator, 'userAgent')!.get as () => string
    expect(uaGetter.toString()).toContain('[native code]')
    expect(uaGetter.toString()).not.toContain('P.userAgent')
    const hGetter = Object.getOwnPropertyDescriptor(screen, 'height')!.get as () => number
    expect(hGetter.toString()).toContain('[native code]')
    // 连 Function.prototype.toString 自己也要伪装（否则"toString 被换过"本身就是特征）
    expect(Function.prototype.toString.toString()).toContain('[native code]')
  })

  it('WebGL 供应商/渲染器被改写，且 getParameter 也伪装成原生', () => {
    const sandbox = { navigator: {}, screen: {}, window: { WebGLRenderingContext: function WebGLRenderingContext(this: unknown) {} } as Record<string, unknown> }
    const script = buildInjectScript(PROFILE as never)
    delete (globalThis as unknown as Record<string, unknown>).__fpReady
    new Function('navigator', 'screen', 'window', script)(sandbox.navigator, sandbox.screen, sandbox.window)
    const proto = (sandbox.window.WebGLRenderingContext as any).prototype
    expect(proto.getParameter(37445)).toBe(PROFILE.webglVendor)
    expect(proto.getParameter(37446)).toBe(PROFILE.webglRenderer)
    expect(proto.getParameter.toString()).toContain('[native code]')
  })

  it('通用字段 VENDOR/RENDERER 不再被改写（真机实测掩码值本来就是 "WebKit"，改成厂商串反而露馅）', () => {
    class FakeGL {
      getParameter(p: number) {
        if (p === 7936) return 'WebKit'
        if (p === 7937) return 'WebKit WebGL'
        if (p === 37445) return 'HOST-UNMASKED-VENDOR'
        if (p === 37446) return 'HOST-UNMASKED-RENDERER'
        return `p${p}`
      }
    }
    const sandbox = { navigator: {}, screen: {}, window: { WebGLRenderingContext: FakeGL } as Record<string, unknown> }
    const script = buildInjectScript(PROFILE as never)
    delete (globalThis as unknown as Record<string, unknown>).__fpReady
    new Function('navigator', 'screen', 'window', script)(sandbox.navigator, sandbox.screen, sandbox.window)
    const proto = FakeGL.prototype as unknown as { getParameter: (p: number) => string }
    // 只映射 UNMASKED_*：与档案同源；掩码字段保持浏览器原生值
    expect(proto.getParameter(37445)).toBe(PROFILE.webglVendor)
    expect(proto.getParameter(37446)).toBe(PROFILE.webglRenderer)
    expect(proto.getParameter(7936)).toBe('WebKit')
    expect(proto.getParameter(7937)).toBe('WebKit WebGL')
  })

  it('不往页面 console 打任何日志（日志前缀本身就是指纹）', () => {
    const script = buildInjectScript(PROFILE as never)
    expect(script).not.toContain('console.log')
    expect(script).not.toContain('console.warn')
    expect(script).not.toContain('shopilot')
  })

  it('platform 全平台映射：macOS/Linux 档案不再保留宿主 Win32', () => {
    const mac = {
      ...PROFILE,
      userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.0.0 Safari/537.36'
    }
    const macRun = runScript(mac)
    expect(macRun.navigator.platform).toBe('MacIntel')
    expect(platformFromUa(mac.userAgent)).toBe('MacIntel')
    expect(platformFromUa('Mozilla/5.0 (X11; Linux x86_64) Chrome/152.0.0.0')).toBe('Linux x86_64')
    expect(platformFromUa('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Chrome/152.0.0.0')).toBe('iPhone')
    expect(platformFromUa('')).toBeNull()
  })

  it('高熵值只回请求的键，且与 UA 平台自洽（macOS 不许报 x86、model 用空串）', async () => {
    const mac = runScript({
      ...PROFILE,
      userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.0.0 Safari/537.36'
    })
    const high = await mac.navigator.userAgentData.getHighEntropyValues(['architecture', 'model'])
    expect(Object.keys(high).sort()).toEqual(['architecture', 'model'])
    expect(high.architecture).toBe('arm') // 不能是 x86
    expect(high.model).toBe('')
    // 未请求的键不许回（真实现的行为）
    expect(high.bitness).toBeUndefined()
  })

  it('uaFullVersion 与 Sec-CH-UA-Full-Version 头同值（老风控脚本仍会请求）', async () => {
    const run = runScript(PROFILE)
    const high = await run.navigator.userAgentData.getHighEntropyValues(['uaFullVersion'])
    expect(high.uaFullVersion).toBe('152.0.0.0')
  })

  it('ChromeOS 的 UA-CH 平台与 navigator.platform 自洽（CrOS 不能落到 Windows）', () => {
    const cros = 'Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.0.0 Safari/537.36'
    const hints = parseUaClientHints(cros)
    expect(hints?.platform).toBe('Chrome OS')
    expect(platformFromUa(cros)).toBe('Linux x86_64')
    expect(highEntropyConstants(cros)).toEqual({ architecture: 'x86', bitness: '64', platformVersion: '14500.0.0' })
    const run = runScript({ ...PROFILE, userAgent: cros })
    expect(run.navigator.userAgentData.platform).toBe('Chrome OS')
    expect(run.navigator.userAgentData.mobile).toBe(false)
  })

  it('高熵常量按平台分档；JS 与请求头共用同一张表', () => {
    expect(highEntropyValuesForPlatform('Windows')).toEqual({ architecture: 'x86', bitness: '64', platformVersion: '10.0.0', wow64: false })
    expect(highEntropyValuesForPlatform('macOS')).toEqual({ architecture: 'arm', bitness: '64', platformVersion: '15.0.0', wow64: false })
    expect(highEntropyValuesForPlatform('Chrome OS').platformVersion).toBe('14500.0.0')
    // 未知/空平台保持原来的 Windows 口径，不能冒出 undefined
    expect(highEntropyValuesForPlatform('Unknown').platformVersion).toBe('10.0.0')
    expect(highEntropyValuesForPlatform(null).architecture).toBe('x86')
  })

  it('改写的属性与原生 WebIDL 同为 enumerable：键不能从枚举结果里消失（2026-12-08 修复）', () => {
    // 真机 Chrome 158 实测：原型上的 WebIDL 属性都是 enumerable: true。
    // 旧实现写 false，后果是**键整个从枚举结果里消失**（真机实测 Object.keys(Navigator.prototype)
    // 由 71 个掉到 63 个、for...in navigator 同样少 8 个）——页面一行 for...in 即可检出。
    class FakeNav { }
    class FakeScreen { }
    const nav = new FakeNav()
    const screenStub = { width: 1920, height: 1080 } as Record<string, unknown>
    const windowStub = { innerWidth: 800, innerHeight: 600, outerWidth: 0, outerHeight: 0 }
    delete (globalThis as unknown as Record<string, unknown>).__fpReady
    const script = buildInjectScript(PROFILE)
    new Function('navigator', 'screen', 'window', 'Navigator', 'Screen', script)(
      nav, screenStub, windowStub, FakeNav, FakeScreen
    )
    const navProto = Object.getPrototypeOf(nav)
    const desc = Object.getOwnPropertyDescriptor(navProto, 'userAgent')
    expect(desc).toBeTruthy()
    expect(desc!.enumerable).toBe(true)
    expect(desc!.configurable).toBe(true)
    // 键必须仍在枚举结果里：for...in 与 Object.keys 都能看到它
    const forIn: string[] = []
    for (const k in nav) forIn.push(k)
    expect(forIn).toContain('userAgent')
    expect(forIn).toContain('platform')
    expect(forIn).toContain('language')
    expect(Object.keys(navProto)).toContain('userAgent')
  })

  it('Worker 里改写的属性同样 enumerable（键不能从枚举结果里消失）', () => {
    class WorkerNavigator { }
    const navigator = new WorkerNavigator()
    const globals: Record<string, unknown> = {
      WorkerNavigator, navigator, WebGLRenderingContext: undefined, WebGL2RenderingContext: undefined,
      CanvasRenderingContext2D: undefined, OffscreenCanvas: undefined,
      OffscreenCanvasRenderingContext2D: undefined, AudioBuffer: undefined
    }
    const fn = new Function(...Object.keys(globals), buildWorkerInjectScript(PROFILE as never))
    fn(...Object.values(globals))
    const proto = Object.getPrototypeOf(navigator)
    const desc = Object.getOwnPropertyDescriptor(proto, 'userAgent')
    expect(desc).toBeTruthy()
    expect(desc!.enumerable).toBe(true)
    const forIn: string[] = []
    for (const k in navigator) forIn.push(k)
    expect(forIn).toContain('userAgent')
  })

  it('visualViewport / screen.orientation 改写落在原型上；方向按屏幕而非窗口', () => {
    // 用原型 getter 模拟原生对象；类字段会变成实例自有属性，反而干扰断言
    class FakeVV {
      get width() { return 0 }
      get height() { return 0 }
      get scale() { return 1 }
    }
    class FakeOrient {
      get type() { return 'landscape-primary' }
      get angle() { return 0 }
    }
    const vv = new FakeVV()
    const orientation = new FakeOrient()
    const screenStub = { width: 1920, height: 1080, orientation } as Record<string, unknown>
    const windowStub = { innerWidth: 800, innerHeight: 1200, outerWidth: 0, outerHeight: 0, visualViewport: vv }
    delete (globalThis as unknown as Record<string, unknown>).__fpReady
    const script = buildInjectScript(PROFILE)
    new Function('navigator', 'screen', 'window', 'VisualViewport', 'ScreenOrientation', script)(
      {}, screenStub, windowStub, FakeVV, FakeOrient
    )
    // 原生 getter 在原型上；实例自有属性会被 hasOwnProperty 检出
    expect(Object.getOwnPropertyDescriptor(FakeVV.prototype, 'width')).toBeTruthy()
    expect(Object.getOwnPropertyDescriptor(vv, 'width')).toBeUndefined()
    expect(Object.getOwnPropertyDescriptor(FakeOrient.prototype, 'type')).toBeTruthy()
    expect(Object.getOwnPropertyDescriptor(orientation, 'type')).toBeUndefined()
    // 屏幕 1920×1080 而窗口 800×1200：桌面 Chrome 的方向跟屏幕，不跟窗口
    expect(orientation.type).toBe('landscape-primary')
    expect(orientation.angle).toBe(0)
    expect(vv.width).toBeGreaterThan(0)
  })
})

describe('canvas 噪声：同店稳定、跨店不同（审查 P0 的去匿名化关键）', () => {
  const PIXELS = Array.from({ length: 64 }, (_, i) => (i * 3) % 256)

  function readPixels(noiseSeed: number): number[] {
    const stub = canvasStub(PIXELS)
    runScript({ ...PROFILE, noiseSeed }, {
      HTMLCanvasElement: stub.HTMLCanvasElement,
      CanvasRenderingContext2D: stub.CanvasRenderingContext2D,
      document: stub.document
    } as never)
    const canvas = new (stub.HTMLCanvasElement as any)()
    const data = canvas.getContext('2d').getImageData(0, 0, 16, 4).data as Uint8ClampedArray
    return Array.from(data)
  }

  it('同一个种子两次读到的像素完全一致（同店稳定，页面自己前后对比看不出变化）', () => {
    expect(readPixels(424242)).toEqual(readPixels(424242))
  })

  it('不同种子读到的像素不同（跨店不能被并成一个实体）', () => {
    expect(readPixels(424242)).not.toEqual(readPixels(999999))
  })

  it('同一份画布连续读两次结果一致（有状态的随机序列会让页面一对比就发现被改写）', () => {
    const stub = canvasStub(PIXELS)
    runScript({ ...PROFILE, noiseSeed: 424242 }, {
      HTMLCanvasElement: stub.HTMLCanvasElement,
      CanvasRenderingContext2D: stub.CanvasRenderingContext2D,
      document: stub.document
    } as never)
    const canvas = new (stub.HTMLCanvasElement as any)()
    const first = Array.from(canvas.getContext('2d').getImageData(0, 0, 16, 4).data as Uint8ClampedArray)
    const second = Array.from(canvas.getContext('2d').getImageData(0, 0, 16, 4).data as Uint8ClampedArray)
    expect(second).toEqual(first)
    // 也不能依赖"第几次读"：与新建画布后的首次读取结果一致（真机曾抓到同店两次加载哈希不同）
    expect(second).toEqual(readPixels(424242))
  })

  it('扰动幅度只有 ±1 且只动极少数像素（肉眼不可见，不影响正常显示与截图）', () => {
    const base = Array.from(new Uint8ClampedArray(PIXELS))
    const noised = readPixels(424242)
    const diffs = noised.map((v, i) => v - base[i]).filter(d => d !== 0)
    expect(diffs.length).toBeGreaterThan(0)
    expect(diffs.length).toBeLessThanOrEqual(4)
    for (const d of diffs) expect(Math.abs(d)).toBe(1)
  })

  it('档案屏幕小于当前窗口时按窗口外框抬高（不能出现窗口比屏幕大）', () => {
    const windowStub = { outerWidth: 1920, outerHeight: 1040, innerWidth: 1400, innerHeight: 900 }
    const screenStub = {} as Record<string, unknown>
    const navigatorStub = {} as Record<string, unknown>
    const script = buildInjectScript({ ...PROFILE, screenWidth: 1366, screenHeight: 768 } as never)
    delete (globalThis as unknown as Record<string, unknown>).__fpReady
    new Function('navigator', 'screen', 'window', script)(navigatorStub, screenStub, windowStub)
    expect(screenStub.width).toBe(1920)
    expect(screenStub.height).toBe(1040)
    expect(screenStub.availWidth).toBe(1920)
    expect(Number(screenStub.availHeight)).toBeLessThanOrEqual(1040)
    expect(Number(screenStub.availHeight)).toBeGreaterThanOrEqual(900)
  })

  it('WebGL readPixels 也按店铺噪声（RGBA/UNSIGNED_BYTE，幅度 ±1、连续读取稳定）', () => {
    const PIXELS = Array.from({ length: 256 }, (_, i) => (i * 7) % 256)
    const base = Uint8ClampedArray.from(PIXELS)
    const read = (seed: number): number[] => {
      class FakeGL {
        readPixels(_x: number, _y: number, _w: number, _h: number, format: number, type: number, pixels: Uint8Array) {
          if (format === 6408 && type === 5121) pixels.set(base)
        }
      }
      runScript({ ...PROFILE, noiseSeed: seed }, { WebGLRenderingContext: FakeGL } as never)
      const gl = new FakeGL()
      const out = new Uint8Array(256)
      gl.readPixels(0, 0, 16, 4, 6408, 5121, out)
      return Array.from(out)
    }
    const first = read(424242)
    const second = read(424242)
    expect(second).toEqual(first)
    const diffs = first.map((v, i) => v - base[i]).filter(d => d !== 0)
    expect(diffs.length).toBeGreaterThan(0)
    expect(diffs.length).toBeLessThanOrEqual(4)
    for (const d of diffs) expect(Math.abs(d)).toBe(1)
    expect(read(999999)).not.toEqual(first)
  })

  it('音频同样接上了噪声（getChannelData / getFloatFrequencyData）', () => {
    const script = buildInjectScript({ ...PROFILE, noiseSeed: 7 } as never)
    expect(script).toContain('getChannelData')
    expect(script).toContain('getFloatFrequencyData')
    // 噪声装不上不能影响其它改写：整段有自己的 try/catch
    expect(script).toContain("/* 噪声装不上不影响其它改写 */")
  })

  it('OffscreenCanvas 也被噪声覆盖（不能用 Canvas2D 的方法代打，WebIDL 会抛 Illegal invocation）', () => {
    const canvas = canvasStub(PIXELS)
    const off = offscreenStub(PIXELS)
    runScript({ ...PROFILE, noiseSeed: 424242 }, {
      HTMLCanvasElement: canvas.HTMLCanvasElement,
      CanvasRenderingContext2D: canvas.CanvasRenderingContext2D,
      OffscreenCanvas: off.OffscreenCanvas,
      OffscreenCanvasRenderingContext2D: off.OffscreenCanvasRenderingContext2D,
      document: canvas.document
    } as never)
    const instance = new (off.OffscreenCanvas as any)()
    const noisy = Array.from(instance.getContext('2d').getImageData(0, 0, 16, 4).data as Uint8ClampedArray)
    const diffs = noisy.map((v: number, i: number) => v - off.base[i]).filter((d: number) => d !== 0)
    expect(diffs.length).toBeGreaterThan(0)
    expect(diffs.length).toBeLessThanOrEqual(4)
    for (const d of diffs) expect(Math.abs(d)).toBe(1)
  })

  it('OffscreenCanvas.toDataURL 走独立原生方法且只扰动一次（不再静默回落到宿主真值）', () => {
    const canvas = canvasStub(PIXELS)
    const off = offscreenStub(PIXELS)
    ;(off.OffscreenCanvas as any).putCount = 0
    runScript({ ...PROFILE, noiseSeed: 424242 }, {
      HTMLCanvasElement: canvas.HTMLCanvasElement,
      CanvasRenderingContext2D: canvas.CanvasRenderingContext2D,
      OffscreenCanvas: off.OffscreenCanvas,
      OffscreenCanvasRenderingContext2D: off.OffscreenCanvasRenderingContext2D,
      document: canvas.document
    } as never)
    const instance = new (off.OffscreenCanvas as any)()
    expect(instance.toDataURL()).toBe('data:image/png;base64,OFFSCREEN')
    // 生成了一张带噪声的副本并写回：说明走的是"拷贝后导出"，而不是异常后原样返回
    expect((off.OffscreenCanvas as any).putCount).toBe(1)
    expect(buildInjectScript({ ...PROFILE, noiseSeed: 1 } as never)).toContain('offscreenGet')
  })

  it('没有噪声种子时不装噪声（没播种的档案行为不变）', () => {
    const script = buildInjectScript({ ...PROFILE } as never)
    expect(script).toContain('if (P.noiseSeed != null)')
  })
})

describe('验证口径：补全易矛盾项 + 失败原因如实呈现', () => {
  const SURFACE = read('apps/desktop/src/renderer/src/features/workbench/DashboardBrowserSurface.vue')

  it('verify 覆盖 platform / languages / deviceMemory / UA-CH（此前完全没验）', () => {
    const fn = INJECTOR.match(/export async function verifyStoreFingerprint[\s\S]*?\n\}/)
    expect(fn).toBeTruthy()
    for (const field of ["item('platform'", "item('languages'", "item('deviceMemory'", "item('uaClientHints'"]) {
      expect(fn![0]).toContain(field)
    }
    // 期望值必须与注入脚本同源（都用 platformFromUa），否则"验的"和"注入的"会各说一套
    expect(fn![0]).toContain('platformFromUa(p.user_agent)')
  })

  it('取不到实测值时先如实说原因，而不是伪装成逐项未验证', () => {
    expect(INJECTOR).toContain("state: 'ok' | 'timeout' | 'exception' | 'no-tab'")
    expect(INJECTOR).toContain("field: '实测取值'")
    expect(INJECTOR).toContain('没有已注册的标签页')
    expect(INJECTOR).toContain('页面 4 秒内未响应（可能正在加载）')
    // 超时/异常都要写主进程日志（此前是 console.log + catch{continue} 静默吞）
    expect(INJECTOR).not.toContain("console.log('[fp] collectActualValues")
    expect(INJECTOR).toContain('实测超时（4s）')
    expect(INJECTOR).toContain('实测脚本在页面里抛错')
  })

  it('界面文案按实际覆盖字段措辞，不再宣称"全部字段一致"', () => {
    expect(SURFACE).not.toContain('环境指纹全部字段实测一致')
    expect(SURFACE).toContain('已实测 ${verifiedCount} 项全部一致')
    expect(SURFACE).toContain("item.field === '实测取值'")
    // Worker 测不了时（页面安全策略禁止）要说真实原因，而不是劝人去打开店铺页面
    expect(SURFACE).toContain("item.field === 'workerEnv'")
  })

  it('verify 单独实测 Worker 内环境：核数/语言/时区/显卡/UA-CH 都要与主线程同值', () => {
    const fn = INJECTOR.match(/export async function verifyStoreFingerprint[\s\S]*?\n\}/)
    expect(fn).toBeTruthy()
    for (const field of ["item('workerHardwareConcurrency'", "item('workerLanguage'", "item('workerTimezone'", "item('workerWebglRenderer'", "item('workerUaChPlatform'", "item('workerUaChBrands'"]) {
      expect(fn![0]).toContain(field)
    }
    // 期望值与主线程同一来源（同一份档案列），不是另写一套
    expect(fn![0]).toMatch(/item\('workerHardwareConcurrency', p\.hardware_concurrency, worker\.hardwareConcurrency\)/)
    expect(fn![0]).toMatch(/item\('workerWebglRenderer', p\.webgl_renderer, worker\.webglRenderer\)/)
    expect(INJECTOR).toContain("field: 'workerEnv'")
    expect(INJECTOR).toContain('该页面的安全策略不允许创建 Worker，Worker 内环境无法实测')
  })
})

describe('Worker 内环境注入（2026-12-05 审查：风控会拿 Worker 里的值与主线程比对）', () => {
  function runWorkerScript(profile: Record<string, unknown>, extra: Record<string, unknown> = {}) {
    class WorkerNavigator {}
    class WebGLRenderingContext {
      getParameter(p: number) {
        if (p === 7936) return 'WebKit'
        if (p === 7937) return 'WebKit WebGL'
        if (p === 37445) return 'HOST-UNMASKED-VENDOR'
        if (p === 37446) return 'HOST-UNMASKED-RENDERER'
        return `p${p}`
      }
    }
    const navigator = new WorkerNavigator()
    const script = buildWorkerInjectScript(profile as never)
    const globals: Record<string, unknown> = {
      WorkerNavigator, navigator, WebGLRenderingContext,
      WebGL2RenderingContext: undefined, CanvasRenderingContext2D: undefined,
      OffscreenCanvas: undefined, OffscreenCanvasRenderingContext2D: undefined,
      AudioBuffer: undefined,
      ...extra
    }
    const fn = new Function(...Object.keys(globals), script)
    fn(...Object.values(globals))
    return { navigator: navigator as unknown as Record<string, unknown>, gl: WebGLRenderingContext.prototype as unknown as { getParameter: (p: number) => string } }
  }

  it('WorkerNavigator 报档案值，与主线程脚本同源（UA/语言/核数/内存/平台）', () => {
    const { navigator } = runWorkerScript(PROFILE)
    expect(navigator.userAgent).toBe(PROFILE.userAgent)
    expect(navigator.language).toBe('zh-CN')
    expect(navigator.languages).toEqual(['zh-CN', 'en-US'])
    expect(navigator.hardwareConcurrency).toBe(16)
    expect(navigator.deviceMemory).toBe(8)
    expect(navigator.platform).toBe('Win32')
    // 真机实测（Chromium 152）：WorkerNavigator 没有 webdriver。补一个 false 反而会成为
    // "在 Worker 里 'webdriver' in navigator === true" 的注入特征（2026-12-05 审查）。
    expect('webdriver' in navigator).toBe(false)
    expect(navigator.webdriver).toBeUndefined()
  })

  it('Worker 里的 UA-CH 与主线程同源（真机实测 WorkerNavigator 有 userAgentData）', () => {
    const { navigator } = runWorkerScript(PROFILE)
    const uad = navigator.userAgentData as { platform?: string; mobile?: boolean; brands?: unknown }
    expect(uad).toBeTruthy()
    expect(uad.platform).toBe('Windows')
    expect(uad.mobile).toBe(false)
    expect(uad.brands).toEqual([
      { brand: 'Chromium', version: '152' },
      { brand: 'Not_A Brand', version: '24' },
      { brand: 'Google Chrome', version: '152' }
    ])
    // 真 Chrome 的 userAgentData 是稳定引用，不能每次读都新建对象
    expect(navigator.userAgentData).toBe(uad)
  })

  it('Worker 的 OffscreenCanvas 2D 读像素也加噪声，convertToBlob 只扰动一次', async () => {
    const PIXELS = Array.from({ length: 256 }, (_, i) => (i * 5) % 256)
    const base = Uint8ClampedArray.from(PIXELS)
    let blobPixels: Uint8ClampedArray | null = null
    class FakeOffCtx {
      data = Uint8ClampedArray.from(base)
      // 原生方法：返回副本（与 Chromium 行为一致）
      getImageData() { return { data: Uint8ClampedArray.from(this.data) } }
      putImageData(img: { data: Uint8ClampedArray }) { this.data = Uint8ClampedArray.from(img.data) }
    }
    class FakeOffscreen {
      width = 16
      height = 4
      ctx = new FakeOffCtx()
      getContext() { return this.ctx }
      convertToBlob() { blobPixels = Uint8ClampedArray.from(this.ctx.data); return Promise.resolve('blob') }
    }
    // 关键：Worker 里 getContext('2d') 返回 OffscreenCanvasRenderingContext2D，
    // 不传 CanvasRenderingContext2D，模拟真实 Worker 全局。
    runWorkerScript({ ...PROFILE, noiseSeed: 424242 }, {
      OffscreenCanvas: FakeOffscreen,
      OffscreenCanvasRenderingContext2D: FakeOffCtx
    })

    const canvas = new FakeOffscreen()
    const img = canvas.ctx.getImageData()
    const diffs = Array.from(img.data as Uint8ClampedArray).map((v, i) => v - base[i]).filter(d => d !== 0)
    expect(diffs.length).toBeGreaterThan(0)
    expect(diffs.length).toBeLessThanOrEqual(4)
    for (const d of diffs) expect(Math.abs(d)).toBe(1)

    await canvas.convertToBlob()
    expect(blobPixels).toBeTruthy()
    const blobDiffs = Array.from(blobPixels as unknown as Uint8ClampedArray).map((v, i) => v - base[i]).filter(d => d !== 0)
    expect(blobDiffs.length).toBeGreaterThan(0)
    expect(blobDiffs.length).toBeLessThanOrEqual(4)
    // 双扰动会变成 ±2：getImageData 与 convertToBlob 必须同幅度
    for (const d of blobDiffs) expect(Math.abs(d)).toBe(1)
  })

  it('Worker 里的 WebGL 只映射 UNMASKED_*，掩码字段保持浏览器原生值', () => {
    const { gl } = runWorkerScript(PROFILE)
    expect(gl.getParameter(37445)).toBe(PROFILE.webglVendor)
    expect(gl.getParameter(37446)).toBe(PROFILE.webglRenderer)
    expect(gl.getParameter(7936)).toBe('WebKit')
    expect(gl.getParameter(7937)).toBe('WebKit WebGL')
    expect(gl.getParameter.toString()).toContain('[native code]')
  })

  it('改写的 getter 伪装成原生', () => {
    const { navigator } = runWorkerScript(PROFILE)
    const getter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(navigator), 'hardwareConcurrency')!.get as () => number
    expect(getter.toString()).toContain('[native code]')
    expect(getter.toString()).not.toContain('P.hardwareConcurrency')
  })

  it('档案没给的字段不硬造（核数为空时不定义 deviceMemory / hardwareConcurrency）', () => {
    const { navigator } = runWorkerScript({ ...PROFILE, hardwareConcurrency: null })
    expect((navigator as { hardwareConcurrency?: unknown }).hardwareConcurrency).toBeUndefined()
    expect((navigator as { deviceMemory?: unknown }).deviceMemory).toBeUndefined()
  })

  it('语言列表与 Accept-Language 同口径：en-US 不再重复（主线程/Worker 一致）', () => {
    const en = { ...PROFILE, language: 'en-US' }
    const main = runScript(en)
    expect(main.navigator.languages).toEqual(['en-US'])
    const { navigator } = runWorkerScript(en)
    expect(navigator.languages).toEqual(['en-US'])
  })

  it('Worker 与主线程的高熵值逐键一致（两份 makeUserAgentData 不能漂移）', async () => {
    const keys = ['architecture', 'bitness', 'model', 'platformVersion', 'uaFullVersion', 'wow64']
    const main = runScript(PROFILE)
    const { navigator } = runWorkerScript(PROFILE)
    const readHigh = (uad: unknown): Promise<Record<string, unknown>> =>
      (uad as { getHighEntropyValues: (hints: string[]) => Promise<Record<string, unknown>> }).getHighEntropyValues(keys)
    const mainHigh = await readHigh(main.navigator.userAgentData)
    const workerHigh = await readHigh(navigator.userAgentData)
    expect(workerHigh).toEqual(mainHigh)
    expect(workerHigh.uaFullVersion).toBe('152.0.0.0')
  })
})

describe('接线：失败要留痕、硬编码要消失', () => {
  it('注入失败写主进程日志（不再只写页面注释）', () => {
    expect(INJECTOR).toContain('logMain')
    expect(INJECTOR).toMatch(/注入失败 store=\$\{storeId\}/)
  })

  it('availHeight 不再硬编码 - 40', () => {
    expect(INJECTOR).not.toContain('P.screenHeight - 40')
    expect(INJECTOR).toContain('Math.max(1, screenHeight() - taskbar)')
  })
})

/**
 * 关键回归：注入必须在**页面脚本之前**（document-start），而不是 dom-ready。
 * 这里用假 WebContents 走真实注册路径，断言真的下了 CDP 命令、并在注销时撤销。
 */
describe('注入时机：走 CDP document-start，而不是等 dom-ready', () => {
  function fakeWc(options: { attachFails?: boolean; debuggerOnFails?: boolean; addScriptFailsTimes?: number } = {}) {
    let addScriptFailures = options.addScriptFailsTimes || 0
    const calls: Array<{ method: string; params?: Record<string, unknown>; sessionId?: string }> = []
    const listeners: string[] = []
    const pageListeners = new Map<string, () => void>()
    const debuggerListeners = new Map<string, (...args: unknown[]) => void>()
    const wc = {
      isDestroyed: () => false,
      getURL: () => 'https://example.invalid/page',
      on: (event: string, fn: () => void) => { listeners.push(event); pageListeners.set(event, fn) },
      removeListener: vi.fn(),
      executeJavaScript: vi.fn(async (_script: string, _userGesture?: boolean): Promise<unknown> => undefined),
      debugger: {
        attach: vi.fn(() => { if (options.attachFails) throw new Error('另一个调试会话已占用') }),
        detach: vi.fn(),
        on: vi.fn((event: string, fn: (...args: unknown[]) => void) => {
          if (options.debuggerOnFails && event === 'message') throw new Error('调试器会话不可用')
          debuggerListeners.set(event, fn)
        }),
        removeListener: vi.fn(),
        sendCommand: vi.fn(async (method: string, _params?: Record<string, unknown>, _sessionId?: string): Promise<{ identifier: string }> => {
          calls.push({ method, params: _params, sessionId: _sessionId })
          if (method === 'Page.addScriptToEvaluateOnNewDocument' && addScriptFailures > 0) {
            addScriptFailures -= 1
            throw new Error('登记失败')
          }
          return { identifier: 'script-1' }
        })
      }
    }
    return { wc, calls, listeners, pageListeners, debuggerListeners }
  }

  it('注册即按顺序装好：Page 域 → 时区 → document-start 脚本 → Worker 拦截，并常挂 dom-ready 兜底', async () => {
    const { wc, calls, listeners } = fakeWc()
    registerFingerprintTarget('store-1', 'tab-1', wc as never)
    await waitForFingerprintReady(wc as never, 2000)

    const order = calls.map(c => c.method)
    const addIndex = order.indexOf('Page.addScriptToEvaluateOnNewDocument')
    expect(addIndex).toBeGreaterThan(-1)
    // 真机实测（Chromium 152）：不先启用 Page 域，钩子不会跟着后续整页跳转走
    expect(order.indexOf('Page.enable')).toBeGreaterThanOrEqual(0)
    expect(order.indexOf('Page.enable')).toBeLessThan(addIndex)
    // 时区覆盖在新文档提交时才生效，必须在首次导航之前下发完
    expect(order.indexOf('Emulation.setTimezoneOverride')).toBeGreaterThanOrEqual(0)
    expect(order.indexOf('Emulation.setTimezoneOverride')).toBeLessThan(addIndex)
    expect(calls.find(c => c.method === 'Emulation.setTimezoneOverride')?.params).toMatchObject({ timezoneId: PROFILE.timezone })
    const add = calls[addIndex]
    // 注入的必须是我们的指纹脚本本体，且要在文档开始时就运行
    expect(String(add.params?.source)).toContain('webdriver')
    expect(String(add.params?.source)).toContain('userAgent')
    expect(add.params?.runImmediately).toBe(true)
    expect(calls.find(c => c.method === 'Target.setAutoAttach')?.params).toMatchObject({ autoAttach: true, waitForDebuggerOnStart: true, flatten: true })
    // dom-ready 探测常挂：钩子没覆盖到的文档在这里补注入（而不是只在调试器不可用时才有）
    expect(listeners).toContain('dom-ready')
    unregisterFingerprintTarget('store-1', 'tab-1')
  })

  it('dom-ready 探测：页面脚本跑在注入前面就补注入并留痕；已生效则什么都不做', async () => {
    const { wc, pageListeners } = fakeWc()
    registerFingerprintTarget('store-1a', 'tab-1a', wc as never)
    await waitForFingerprintReady(wc as never, 2000)
    const onDomReady = pageListeners.get('dom-ready')
    expect(onDomReady).toBeTruthy()
    const { logMain } = await import('../../apps/desktop/src/main/services/logger')

    // 探测脚本必须真的按档案里的哨兵字段判断（核数/语言/屏幕），而不是恒真
    const probe = buildAppliedProbeScript({ ...PROFILE, hardwareConcurrency: 4, language: 'ja-JP', screenWidth: 1440, screenHeight: 900 } as never)
    const applied = new Function('navigator', 'screen', 'window', `return ${probe}`)({ userAgent: PROFILE.userAgent, hardwareConcurrency: 4, language: 'ja-JP' }, { width: 1440, height: 900 }, { outerWidth: 0, outerHeight: 0 })
    const notApplied = new Function('navigator', 'screen', 'window', `return ${probe}`)({ userAgent: 'HostUA/1.0', hardwareConcurrency: 8, language: 'zh-CN' }, { width: 1920, height: 1080 }, { outerWidth: 0, outerHeight: 0 })
    expect(applied).toBe(true)
    expect(notApplied).toBe(false)

    // 已生效：只探测一次，不重复注入、不写日志
    vi.mocked(wc.executeJavaScript).mockClear()
    vi.mocked(wc.executeJavaScript).mockResolvedValueOnce(true)
    vi.mocked(logMain).mockClear()
    onDomReady!()
    await Promise.resolve()
    await Promise.resolve()
    expect(wc.executeJavaScript).toHaveBeenCalledTimes(1)
    expect(logMain).not.toHaveBeenCalled()

    // 未生效：探测 + 补注入，并如实写一条 warn
    vi.mocked(wc.executeJavaScript).mockClear()
    vi.mocked(wc.executeJavaScript).mockResolvedValueOnce(false)
    onDomReady!()
    await Promise.resolve()
    await Promise.resolve()
    expect(wc.executeJavaScript).toHaveBeenCalledTimes(2)
    expect(String(vi.mocked(wc.executeJavaScript).mock.calls[1][0])).toContain('webdriver')
    expect(vi.mocked(logMain).mock.calls.some(call => String(call[1]).includes('页面脚本先于环境注入执行'))).toBe(true)
    unregisterFingerprintTarget('store-1a', 'tab-1a')
  })

  it('页面新建 Worker：先在子会话注入环境，再放行；其它目标直接放行', async () => {
    const { wc, calls, debuggerListeners } = fakeWc()
    registerFingerprintTarget('store-w', 'tab-w', wc as never)
    await waitForFingerprintReady(wc as never, 2000)
    const onMessage = debuggerListeners.get('message')
    expect(onMessage).toBeTruthy()

    onMessage!({}, 'Target.attachedToTarget', { sessionId: 'child-worker', waitingForDebugger: true, targetInfo: { type: 'worker' } })
    await Promise.resolve()
    await Promise.resolve()
    const evaluate = calls.find(c => c.method === 'Runtime.evaluate')
    expect(evaluate?.sessionId).toBe('child-worker')
    expect(String(evaluate?.params?.expression)).toContain('WorkerNavigator')
    expect(calls.some(c => c.method === 'Runtime.runIfWaitingForDebugger' && c.sessionId === 'child-worker')).toBe(true)
    // 脚本自身抛错时 sendCommand 是 resolve+exceptionDetails；DB 关闭时 readOverrides 也不能让回调抛异常
    expect(INJECTOR).toContain('exceptionDetails')
    expect(INJECTOR).toContain('try { latest = readOverrides(storeId) } catch')

    // 跨进程 iframe 等其它目标不等注入，立刻放行（页面会话的 document-start 钩子已覆盖）
    const before = calls.length
    onMessage!({}, 'Target.attachedToTarget', { sessionId: 'child-iframe', waitingForDebugger: true, targetInfo: { type: 'iframe' } })
    expect(calls.slice(before)).toEqual([{ method: 'Runtime.runIfWaitingForDebugger', params: {}, sessionId: 'child-iframe' }])
    unregisterFingerprintTarget('store-w', 'tab-w')
  })

  it('Worker 监听器没装上时不开 waitForDebuggerOnStart（否则新 Worker 没人放行、页面卡死）', async () => {
    const { wc, calls } = fakeWc({ debuggerOnFails: true })
    registerFingerprintTarget('store-no-worker-listener', 'tab-1', wc as never)
    await waitForFingerprintReady(wc as never, 2000)
    expect(calls.some(c => c.method === 'Target.setAutoAttach')).toBe(false)
    // document-start 钩子仍照常登记（Worker 覆盖失败不影响主文档）
    expect(calls.some(c => c.method === 'Page.addScriptToEvaluateOnNewDocument')).toBe(true)
    unregisterFingerprintTarget('store-no-worker-listener', 'tab-1')
  })

  it('document-start 一次登记失败后，下一次导航会重试（不永久退化到 dom-ready）', async () => {
    const { wc, calls, pageListeners } = fakeWc({ addScriptFailsTimes: 1 })
    registerFingerprintTarget('store-retry', 'tab-retry', wc as never)
    await waitForFingerprintReady(wc as never, 2000)
    const adds = (): number => calls.filter(c => c.method === 'Page.addScriptToEvaluateOnNewDocument').length
    expect(adds()).toBe(1)
    // 模拟一次整页导航：scriptId 为空说明上次没登记上，应重新尝试
    pageListeners.get('did-navigate')?.()
    await waitForFingerprintReady(wc as never, 2000)
    expect(adds()).toBe(2)
    unregisterFingerprintTarget('store-retry', 'tab-retry')
  })

  it('waitForFingerprintReady 对未注册的页面立即放行，对已注册的页面等钩子装完', async () => {
    await expect(waitForFingerprintReady({ isDestroyed: () => false } as never, 200)).resolves.toBeUndefined()
    let release!: (value: unknown) => void
    const { wc } = fakeWc()
    // 让"登记脚本"这一步悬着，模拟 Electron 文档里"attach 后立即发的命令可能要到导航才返回"
    vi.mocked(wc.debugger.sendCommand).mockImplementation(async (method: string, _params?: Record<string, unknown>) => {
      if (method === 'Page.addScriptToEvaluateOnNewDocument') await new Promise(resolve => { release = resolve })
      return { identifier: 'script-1' }
    })
    registerFingerprintTarget('store-slow', 'tab-slow', wc as never)
    let settled = false
    const waiting = waitForFingerprintReady(wc as never, 5000).then(() => { settled = true })
    for (let i = 0; i < 20 && !release; i++) await Promise.resolve()
    expect(release).toBeTypeOf('function')
    expect(settled).toBe(false)
    release(undefined)
    await waiting
    expect(settled).toBe(true)
    unregisterFingerprintTarget('store-slow', 'tab-slow')
  })

  it('调用方在首次导航前都等钩子就绪（主窗口 guest / 独立窗口 / 后台页 / 客服监控 / 客服 prepare）', () => {
    const readSource = (p: string) => readFileSync(resolve(p), 'utf8')
    // 渲染层是收到 registerWebview 的返回值（带 pendingUrl）才 loadURL 的：等待必须发生在返回之前，
    // 且只在"空 guest 即将首次导航"时等（重挂已加载页不重复等 1.5 秒）
    expect(readSource('apps/desktop/src/main/browser/window-browser-core.ts')).toMatch(/if \(firstNavigationPending\) \{[\s\S]{0,400}await waitForFingerprintReady\(guest\)[\s\S]{0,200}return \{[\s\S]{0,200}pendingUrl,/)
    expect(readSource('apps/desktop/src/main/browser/window-browser-core.ts')).toMatch(/await waitForFingerprintReady\(win\.webContents\)\s+try \{ win\.loadURL\(/)
    expect(readSource('apps/desktop/src/main/browser/background-page.ts')).toMatch(/waitForFingerprintReady\(win\.webContents\)\.then\(\(\) => win\.loadURL\(url\)\)/)
    expect(readSource('apps/desktop/src/main/services/customer-message-monitor.ts')).toMatch(/await waitForFingerprintReady\(wc\)[\s\S]{0,160}wc\.loadURL\(config\.url\)/)
    expect(readSource('apps/desktop/src/main/ipc/customer-service-handlers.ts')).toMatch(/await waitForStoreFingerprintReady\(store\.id, 1500, CUSTOMER_WEBVIEW_FINGERPRINT_PREFIX\)/)
    // 注册与等待共用同一个前缀常量，避免一处改名后 prepare 静默等空
    expect(INJECTOR).toContain("CUSTOMER_WEBVIEW_FINGERPRINT_PREFIX = 'customer-webview:'")
    expect(readSource('apps/desktop/src/main/index.ts')).toContain('${CUSTOMER_WEBVIEW_FINGERPRINT_PREFIX}${guestWebContents.id}')
  })

  it('注销时先撤脚本再 detach（否则脚本一直跟着这个 WebContents）', async () => {
    const { wc, calls } = fakeWc()
    registerFingerprintTarget('store-2', 'tab-2', wc as never)
    await waitForFingerprintReady(wc as never, 2000)
    unregisterFingerprintTarget('store-2', 'tab-2')
    await Promise.resolve()
    const remove = calls.find(c => c.method === 'Page.removeScriptToEvaluateOnNewDocument')
    expect(remove).toBeTruthy()
    expect(remove!.params?.identifier).toBe('script-1')
    expect(wc.debugger.detach).toHaveBeenCalled()
    // 顺序：撤脚本在前、detach 在后
    const send = vi.mocked(wc.debugger.sendCommand)
    const removeCallIndex = send.mock.calls.findIndex(c => c[0] === 'Page.removeScriptToEvaluateOnNewDocument')
    expect(removeCallIndex).toBeGreaterThanOrEqual(0)
    expect(wc.debugger.detach.mock.invocationCallOrder[0]).toBeGreaterThan(send.mock.invocationCallOrder[removeCallIndex])
  })

  it('调试器被别的会话占用时退回 dom-ready 兜底（并且留痕，不再静默）', async () => {
    const { wc, listeners } = fakeWc({ attachFails: true })
    registerFingerprintTarget('store-3', 'tab-3', wc as never)
    await Promise.resolve()
    const { logMain } = await import('../../apps/desktop/src/main/services/logger')
    expect(listeners).toContain('dom-ready')
    expect(wc.executeJavaScript).toHaveBeenCalled()
    expect(logMain).toHaveBeenCalled()
    unregisterFingerprintTarget('store-3', 'tab-3')
  })
})

describe('WebGPU 与 devicePixelRatio（2026-11-08 加固）', () => {
  interface FakeAdapterInfo { vendor: string; architecture: string; description: string }
  interface FakeGpuCtor {
    new (): { requestAdapter: () => Promise<{ info: FakeAdapterInfo }> }
    prototype: { requestAdapter: (this: unknown) => Promise<{ info: FakeAdapterInfo }> }
  }

  /** 最小 WebGPU 桩：adapter.info 是宿主真值，用来验证被改写成"与 WebGL 同源" */
  function gpuStub(): FakeGpuCtor {
    class FakeAdapter {
      info: FakeAdapterInfo = { vendor: 'real-vendor', architecture: 'real-arch', description: 'real' }
    }
    return class FakeGPU {
      requestAdapter(): Promise<{ info: FakeAdapterInfo }> { return Promise.resolve(new FakeAdapter()) }
    }
  }

  it('NVIDIA 档案下 adapter.info 报 nvidia/ampere，而不是宿主真值', async () => {
    const GPU = gpuStub()
    runScript(PROFILE, { GPU })
    const adapter = await new GPU().requestAdapter()
    expect(adapter.info.vendor).toBe('nvidia')
    expect(adapter.info.architecture).toBe('ampere')
    expect(adapter.info.description).toBe('')
  })

  it('AMD 档案映射 rdna-2（不把 AMD 报成 intel）', async () => {
    const GPU = gpuStub()
    runScript({ ...PROFILE, webglVendor: 'Google Inc. (AMD)', webglRenderer: 'ANGLE (AMD, AMD Radeon RX 6800, D3D11)' }, { GPU })
    const adapter = await new GPU().requestAdapter()
    expect(adapter.info.vendor).toBe('amd')
    expect(adapter.info.architecture).toBe('rdna-2')
  })

  it('无法识别的厂商回落 intel，但仍保持"有值且同源"，不返回宿主串', async () => {
    const GPU = gpuStub()
    runScript({ ...PROFILE, webglVendor: 'Unknown', webglRenderer: 'Mystery Graphics' }, { GPU })
    const adapter = await new GPU().requestAdapter()
    expect(adapter.info.vendor).toBe('intel')
    expect(adapter.info.vendor).not.toBe('real-vendor')
  })

  it('requestAdapter 自身也伪装成原生（toString 不暴露补丁）', () => {
    const GPU = gpuStub()
    runScript(PROFILE, { GPU })
    expect(String(GPU.prototype.requestAdapter)).toContain('[native code]')
  })

  it('宿主没有 WebGPU 时不做任何事（不伪造 GPU 存在）', () => {
    const { window: win } = runScript(PROFILE)
    expect(win.GPU).toBeUndefined()
  })

  it('devicePixelRatio 用 readLive 跟随宿主真值，不许改成常量（高分屏仍要报 1.25）', () => {
    // 注入器确实会 define 它，但那是一条**透传实时值**的 getter（readLive），不是常量：
    // 本轮曾想把它对齐成 1，被既有的"视口跟随窗口"用例挡下——高分屏改常量会让页面按错误倍率渲染。
    const line = INJECTOR.split('\n').find(text => text.includes("'devicePixelRatio'") && text.includes('define(')) || ''
    expect(line).toContain('readLive')
    expect(line).not.toContain('=> 1')
  })
})

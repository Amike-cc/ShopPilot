/**
 * 环境指纹注入器 - §4.3 字段实现机制表
 * | User-Agent   → session.setUserAgent（含 acceptLanguages）
 * | UA-CH 头     → webRequest.onBeforeSendHeaders 成对改写（禁止只改 UA 造成矛盾）
 * | 时区         → CDP Emulation.setTimezoneOverride（webContents.debugger；attach 仅限本应用创建的 WebContents）
 * | 语言         → UA acceptLanguages + 主世界注入 navigator.language(s)
 * | 屏幕/色深/CPU→ 主世界注入覆盖 navigator/screen 只读属性（devicePixelRatio 刻意保留宿主真值）
 * | WebGL 展示   → 主世界注入 patch getParameter
 * | WebGPU 信息  → 主世界注入 patch GPU.requestAdapter 返回的 adapter.info（与 WebGL 同源）
 * 任一机制失败 → 该字段如实标记"未验证"，不伪造。
 */

import { WebContents } from 'electron'
import { getDatabase } from '../db/database'
import { logMain } from '../services/logger'
import { hashSeed } from '../stores/profile-seed'
import type { ProfileVerifyItem } from '../stores/profile-manager'
import { isNonChromeBrowserUa } from '../stores/profile-validation'
import { acceptLanguages } from '@shared/browser-language'

interface FpOverrides {
  userAgent: string | null
  language: string | null
  timezone: string | null
  screenWidth: number | null
  screenHeight: number | null
  colorDepth: number | null
  hardwareConcurrency: number | null
  webglVendor: string | null
  webglRenderer: string | null
  /** canvas/audio 噪声种子：由 storeId 确定性派生（同店稳定、跨店不同），不落库 */
  noiseSeed?: number | null
}

interface TabReg {
  wc: WebContents
  attached: boolean
  overrides: FpOverrides | null
  /** document-start 注入脚本的 CDP 标识（注销时要撤掉，否则一直跟着这个 WebContents） */
  scriptId?: string | null
  fallbackListenerAttached?: boolean
  active?: boolean
  /** 时区覆盖 + document-start 钩子的安装结果；首次导航前等它，页面脚本才不会跑在注入前面 */
  ready?: Promise<boolean>
  /** 正在进行的安装（去重用）：did-navigate 的重试不能和首次安装/刷新并发登记两份脚本 */
  installing?: Promise<boolean>
  /** 页面脚本先于注入执行的导航次数（钩子没覆盖到、由 dom-ready 兜底补注入） */
  hookMisses: number
  onDomReady?: () => void
  /** 导航重试监听（注销/重复注册时必须摘掉，否则旧闭包会继续重装脚本） */
  onNavigated?: () => void
  /** 调试器 detach 监听（注销时必须摘掉） */
  onDebuggerDetach?: () => void
  /** 已注销：在途安装/回调看到后必须停止，不能再往这个 WebContents 登记脚本 */
  disposed?: boolean
  /** Worker / 子框架启动拦截的调试器消息监听（注销时要摘掉） */
  onDebuggerMessage?: (event: unknown, method: string, params: any, sessionId?: string) => void
}

/** 启动拦截的兜底时限：无论注入成不成功，目标到点都必须放行，不能把页面的 Worker/iframe 卡死。 */
const WORKER_RESUME_GUARD_MS = 1500
/** 客服 webview 指纹目标的 tabId 前缀：index.ts 注册与 prepare 等待必须用同一个值。 */
export const CUSTOMER_WEBVIEW_FINGERPRINT_PREFIX = 'customer-webview:'
/** 页面内会执行脚本、因而需要改写环境的子目标（主线程之外只有这三类）。 */
const WORKER_TARGET_TYPES = new Set(['worker', 'shared_worker', 'service_worker'])

/** storeId → tabId → 注册表（window-manager 在标签生命周期内调用） */
const tabs = new Map<string, Map<string, TabReg>>()

/** 从 UA 字符串解析 UA-CH 元数据（Chrome 主版本/平台） */
export function parseUaClientHints(ua: string): {
  brands: Array<{ brand: string; version: string }>
  fullVersionList: Array<{ brand: string; version: string }>
  mobile: boolean
  platform: string
} | null {
  // Edge/Opera/iOS Chrome 的 UA 里也带 Chrome/<版本>，但它们的 UA-CH brands 不是
  // Google Chrome；引擎又是 Chromium/Electron，无法真实模拟这些品牌。
  // 返回 null 让上层如实记录“UA-CH 未生效”，而不是伪造一份 Chrome 品牌清单。
  // 名单与 profile-validation 共用，避免校验/注入两处口径漂移。
  if (isNonChromeBrowserUa(ua)) return null
  const chromeMatch = ua.match(/Chrome\/(\d+)\.(\d+)\.(\d+)\.(\d+)/)
  if (!chromeMatch) return null
  const major = chromeMatch[1]
  const full = `${chromeMatch[1]}.${chromeMatch[2]}.${chromeMatch[3]}.${chromeMatch[4]}`
  let platform = 'Windows'
  if (/Android/i.test(ua)) platform = 'Android'
  else if (/iPhone|iPad/i.test(ua)) platform = 'iOS'
  else if (/Mac OS X/i.test(ua)) platform = 'macOS'
  // CrOS 的 UA 里没有 "Linux"（形如 `X11; CrOS x86_64 14541.0.0`），若落到默认值
  // 会报 platform=Windows，与 navigator.platform 的 Linux x86_64 自相矛盾。
  else if (/CrOS/i.test(ua)) platform = 'Chrome OS'
  else if (/Linux/i.test(ua)) platform = 'Linux'
  const greaseBrand = platform === 'Windows' ? 'Not_A Brand' : 'Not)A;Brand'
  const brands = [
    { brand: 'Chromium', version: major },
    { brand: greaseBrand, version: '24' },
    { brand: 'Google Chrome', version: major }
  ]
  return {
    brands,
    fullVersionList: [
      { brand: 'Chromium', version: full },
      { brand: greaseBrand, version: '24.0.0.0' },
      { brand: 'Google Chrome', version: full }
    ],
    mobile: /Mobile/i.test(ua),
    platform
  }
}

function readOverrides(storeId: string): FpOverrides | null {
  const db = getDatabase()
  const row = db.prepare(`
    SELECT user_agent, language, timezone, screen_width, screen_height,
           color_depth, hardware_concurrency, webgl_vendor, webgl_renderer
    FROM browser_profiles WHERE store_id = ?
  `).get(storeId) as any
  if (!row) return null
  return {
    userAgent: row.user_agent || null,
    language: row.language || null,
    timezone: row.timezone || null,
    // canvas/audio 噪声种子：按 storeId 确定性派生（同店稳定、跨店不同），不占库列
    noiseSeed: hashSeed(`noise:${storeId}`),
    screenWidth: row.screen_width ?? null,
    screenHeight: row.screen_height ?? null,
    colorDepth: row.color_depth ?? null,
    hardwareConcurrency: row.hardware_concurrency ?? null,
    webglVendor: row.webgl_vendor ?? null,
    webglRenderer: row.webgl_renderer ?? null
  }
}

/**
 * 从 UA 推 `navigator.platform`：**必须全平台映射**，不能只认 Windows。
 * 旧实现只处理 `/Windows/`，macOS/Linux 档案下 `navigator.platform` 会保留宿主真实值（如 Win32），
 * 与 `userAgentData.platform`、`sec-ch-ua-platform` 三者互相矛盾（2026-10-16 审查 P1）。
 */
export function platformFromUa(userAgent: string | null | undefined): string | null {
  const ua = String(userAgent || '')
  if (!ua) return null
  if (/Windows/i.test(ua)) return 'Win32'
  if (/iPhone|iPod/i.test(ua)) return 'iPhone'
  if (/iPad/i.test(ua)) return 'iPad' // iPadOS 的桌面模式 UA 里会带 Macintosh，先判 iPad
  if (/Android/i.test(ua)) return 'Linux armv8l'
  if (/Macintosh|Mac OS X/i.test(ua)) return 'MacIntel'
  if (/CrOS/i.test(ua)) return 'Linux x86_64'
  if (/Linux/i.test(ua)) return 'Linux x86_64'
  return null // 认不出来就不覆盖（宁可保留真实值，也不给一个自相矛盾的常量）
}

/**
 * 与 UA 平台自洽的高熵常量：macOS 不能报 x86（Apple Silicon 机型下自相矛盾）。
 *
 * **JS 注入与 HTTP 请求头共用这一张表**（session-manager 也导入本函数）：
 * 两处各写一份常量，迟早出现“页面里报 A、Sec-CH-UA-* 头报 B”的可探测矛盾
 * ——CrOS 之前就踩过（JS 报 14500、请求头落到 Windows 的 10.0.0）。
 * 认不出的平台保持与 Windows 一致（原行为）。
 */
export function highEntropyValuesForPlatform(platform: string | null | undefined): { architecture: string; bitness: string; platformVersion: string; wow64: boolean } {
  if (platform === 'macOS' || platform === 'iOS' || platform === 'Android') {
    return { architecture: 'arm', bitness: '64', platformVersion: '15.0.0', wow64: false }
  }
  if (platform === 'Chrome OS') return { architecture: 'x86', bitness: '64', platformVersion: '14500.0.0', wow64: false }
  if (platform === 'Linux') return { architecture: 'x86', bitness: '64', platformVersion: '0.0.0', wow64: false }
  return { architecture: 'x86', bitness: '64', platformVersion: '10.0.0', wow64: false }
}

/** 从 UA 推平台键（与 parseUaClientHints 的取值保持一致），再取高熵常量。 */
export function highEntropyConstants(userAgent: string | null | undefined): { architecture: string; bitness: string; platformVersion: string } {
  const ua = String(userAgent || '')
  const platform = /Macintosh|Mac OS X|iPhone|iPad/i.test(ua) ? 'macOS'
    : /Android/i.test(ua) ? 'Android'
      : /CrOS/i.test(ua) ? 'Chrome OS'
        : /Linux/i.test(ua) ? 'Linux'
          : 'Windows'
  const { architecture, bitness, platformVersion } = highEntropyValuesForPlatform(platform)
  return { architecture, bitness, platformVersion }
}

/** 注入主世界脚本：覆盖 navigator/screen/WebGL（不暴露任何 Electron/IPC 句柄，§10.1） */
export function buildInjectScript(o: FpOverrides): string {
  const payload = {
    ...o,
    clientHints: o.userAgent ? parseUaClientHints(o.userAgent) : null,
    // 平台名与高熵常量都从 UA 推，保证 navigator.platform / userAgentData / sec-ch-ua-platform 三者同源
    platform: platformFromUa(o.userAgent),
    highEntropy: highEntropyConstants(o.userAgent),
    // 与 Session 层 Accept-Language 用**同一个列表**（见 @shared/browser-language）：
    // 界面里 navigator.languages 只有一个元素时，一句比对就能发现环境被改写（2026-10-16 审查 P2）
    languages: acceptLanguages(o.language),
    // deviceMemory 没有档案字段：按核心数给一个自洽值（Chromium 只暴露 0.25/0.5/1/2/4/8）
    deviceMemory: o.hardwareConcurrency && o.hardwareConcurrency >= 8 ? 8 : (o.hardwareConcurrency ? 4 : null)
  }
  return `(() => {
  // 状态只存在本次脚本闭包里，不在 Navigator 上挂 Symbol/自有属性。
  // 真实页面使用 document-start 单次注入；兜底路径由主进程保证监听器幂等。
  const state = { masked: new WeakMap(), canvas: false, canvasGet: null, offscreen: false, offscreenGet: null, webglReadPixels: new WeakSet(), audio: false, audioSeen: new WeakMap(), analyser: false, webgl: new WeakSet() };
  const P = ${JSON.stringify(payload)};
  // Chromium 只暴露 0.25/0.5/1/2/4/8 这几档，越界的值本身就是特征
  const clampDeviceMemory = (v) => [0.25, 0.5, 1, 2, 4, 8].includes(v) ? v : 8;
  try {
    // ① 改写的 getter 必须伪装成原生：平台只要一句
    //    Object.getOwnPropertyDescriptor(Navigator.prototype,'userAgent').get.toString()
    //    就能看出是不是 [native code]（2026-10-16 审查 P1）。这里统一登记 + 代理 toString。
    const nativeToString = Function.prototype.toString;
    const masked = state.masked;
    const mask = (fn, label) => { try { masked.set(fn, 'function ' + (label || fn.name || '') + '() { [native code] }'); } catch (e) {} return fn; };
    const toStringProxy = new Proxy(nativeToString, {
      apply: (target, thisArg, args) => {
        const m = masked.get(thisArg);
        return m !== undefined ? m : Reflect.apply(target, thisArg, args);
      }
    });
    mask(toStringProxy, 'toString');
    try { Object.defineProperty(Function.prototype, 'toString', { value: toStringProxy, writable: true, configurable: true }); } catch (e) {}
    // 原生 Navigator/Screen 放在 prototype 上；只有测试桩等非原生对象才使用自有 getter。
    // 这样页面无法用 hasOwnProperty/自有 descriptor 识别注入层。
    const navigatorTarget = (typeof Navigator !== 'undefined' && navigator instanceof Navigator) ? Navigator.prototype : navigator;
    const screenTarget = (typeof Screen !== 'undefined' && screen instanceof Screen) ? Screen.prototype : screen;
    // enumerable 必须与原生 WebIDL 一致（真机 Chrome 158 实测：原型上的属性都是
    // enumerable: true）。旧实现写 false，后果比"描述符 enumerable 不对"严重得多：
    // 被改写的键会**整个从枚举结果里消失**（Object.keys(Navigator.prototype) 由 71 个
    // 掉到 63 个，for...in navigator 同样少 8 个）——页面一行 for...in 就能看出被改过，
    // 比单个描述符标志明显得多（2026-12-08 修复）。
    // 注意：本段注释位于注入脚本的模板字符串内，不能出现反引号。
    const define = (target, prop, getter, label) => {
      try { Object.defineProperty(target, prop, { get: mask(getter, label || prop), configurable: true, enumerable: true }); } catch (e) {}
    };

    if (P.userAgent) define(navigatorTarget, 'userAgent', () => P.userAgent, 'get userAgent');
    // 自动化痕迹：即使没开 --enable-automation 也显式声明为 false
    define(navigatorTarget, 'webdriver', () => false, 'get webdriver');
    if (P.language) {
      define(navigatorTarget, 'language', () => P.language, 'get language');
      define(navigatorTarget, 'languages', () => P.languages || [P.language], 'get languages');
    }
    if (P.hardwareConcurrency) define(navigatorTarget, 'hardwareConcurrency', () => P.hardwareConcurrency, 'get hardwareConcurrency');
    if (P.deviceMemory) define(navigatorTarget, 'deviceMemory', () => clampDeviceMemory(P.deviceMemory), 'get deviceMemory');
    if (P.platform) define(navigatorTarget, 'platform', () => P.platform, 'get platform');
    if (P.screenWidth) {
      // 物理约束：窗口不可能比屏幕还大。档案屏幕可能小于本机当前窗口（例如档案选了
      // 1366×768、窗口是 1400×900），直接报档案值会让页面看到 innerWidth > screen.width
      // 这种不可能几何（2026-12-07 审查 P1）。这里以窗口外框为下限实时抬高，
      // 既能通过"屏幕不小于窗口"的常规检查，也随窗口缩放保持一致。
      const screenWidth = () => Math.max(P.screenWidth, Number(window.outerWidth) || 0);
      define(screenTarget, 'width', screenWidth, 'get width');
      define(screenTarget, 'availWidth', screenWidth, 'get availWidth');
    }
    if (P.screenHeight) {
      const screenHeight = () => Math.max(P.screenHeight, Number(window.outerHeight) || 0);
      define(screenTarget, 'height', screenHeight, 'get height');
      // 任务栏高度不再硬编码 40：按屏幕高度给一档自洽值并 clamp（<40 的屏幕曾算出负数，
      // 一行断言就能检出 —— 2026-10-16 审查 P2），同时补齐 availTop/availLeft
      const taskbar = P.screenHeight >= 900 ? 48 : 40;
      define(screenTarget, 'availHeight', () => Math.max(1, screenHeight() - taskbar), 'get availHeight');
      define(screenTarget, 'availTop', () => 0, 'get availTop');
      define(screenTarget, 'availLeft', () => 0, 'get availLeft');
    }
    if (P.colorDepth) {
      define(screenTarget, 'colorDepth', () => P.colorDepth, 'get colorDepth');
      define(screenTarget, 'pixelDepth', () => P.colorDepth, 'get pixelDepth');
    }
    // 视口字段必须和实际窗口保持同一套度量：屏幕尺寸是显示器档案，视口尺寸仍取
    // Chromium 当前窗口的真实布局值，避免 screen 与任务引擎看到的 innerWidth 自相矛盾。
    //
    // **必须每次读取都取实时值**：早期实现把 document-start 时的 innerWidth 固化成常量，
    // 用户收起侧栏/缩放窗口后页面仍按旧宽度排版（响应式布局失效），且 innerWidth 与
    // outerWidth/visualViewport 互相矛盾（2026-10-17 真机验收：容器 778→498，innerWidth 不动）。
    // 这里先保存原生 getter，再定义返回实时值的 getter；读不到/为 0 时才回落到启动时快照。
    const nativeGetter = (obj, prop) => {
      try {
        const own = Object.getOwnPropertyDescriptor(obj, prop);
        if (own && typeof own.get === 'function') return own.get;
        let proto = Object.getPrototypeOf(obj);
        while (proto) {
          const d = Object.getOwnPropertyDescriptor(proto, prop);
          if (d && typeof d.get === 'function') return d.get;
          proto = Object.getPrototypeOf(proto);
        }
      } catch (e) {}
      return null;
    };
    const readLive = (obj, prop, fallback) => {
      const get = nativeGetter(obj, prop);
      // 没有原生 getter（测试桩等非常规宿主）时先取快照，绝不能回读 obj[prop]：
      // 那已经是下面 define 出来的本 getter，会无限递归直到栈溢出。
      const snapshot = get ? null : Number(obj[prop]);
      return () => {
        try {
          const v = get ? Number(get.call(obj)) : snapshot;
          if (Number.isFinite(v) && v > 0) return v;
        } catch (e) {}
        return fallback;
      };
    };
    const viewportWidth = Number(window.innerWidth) > 0 ? Number(window.innerWidth) : (P.screenWidth || 1);
    const viewportHeight = Number(window.innerHeight) > 0 ? Number(window.innerHeight) : (P.screenHeight || 1);
    define(window, 'innerWidth', readLive(window, 'innerWidth', viewportWidth), 'get innerWidth');
    define(window, 'innerHeight', readLive(window, 'innerHeight', viewportHeight), 'get innerHeight');
    define(window, 'outerWidth', readLive(window, 'outerWidth', viewportWidth), 'get outerWidth');
    define(window, 'outerHeight', readLive(window, 'outerHeight', viewportHeight), 'get outerHeight');
    define(window, 'devicePixelRatio', readLive(window, 'devicePixelRatio', 1), 'get devicePixelRatio');
    try {
      const vv = window.visualViewport;
      if (vv) {
        // 原生 getter 在 VisualViewport.prototype 上；定义到实例会留下 hasOwnProperty 特征
        const vvTarget = (typeof VisualViewport !== 'undefined' && vv instanceof VisualViewport) ? VisualViewport.prototype : vv;
        define(vvTarget, 'width', readLive(vv, 'width', viewportWidth), 'get width');
        define(vvTarget, 'height', readLive(vv, 'height', viewportHeight), 'get height');
        define(vvTarget, 'scale', readLive(vv, 'scale', 1), 'get scale');
      }
    } catch (e) {}
    try {
      const orientation = screen.orientation;
      if (orientation) {
        // 方向跟随**屏幕**（显示器）而不是窗口形状：窗口拉高时桌面 Chrome 不会报 portrait。
        // 用注入后的 screen 尺寸判断，保证与 screen.width/height 同源；angle 沿用
        // 横屏 0 / 竖屏 90 的常见取值。
        const orientTarget = (typeof ScreenOrientation !== 'undefined' && orientation instanceof ScreenOrientation) ? ScreenOrientation.prototype : orientation;
        const isLandscape = () => Number(screen.width) >= Number(screen.height);
        define(orientTarget, 'type', () => isLandscape() ? 'landscape-primary' : 'portrait-primary', 'get type');
        define(orientTarget, 'angle', () => isLandscape() ? 0 : 90, 'get angle');
      }
    } catch (e) {}
    if (P.userAgent && P.clientHints) {
      const parsed = P.clientHints;
      let cached = null;
      const makeUserAgentData = () => {
        // 真 Chrome 的 navigator.userAgentData 是稳定引用；每次访问都新建对象会让
        // navigator.userAgentData === navigator.userAgentData 变成 false（一行可检出）。
        if (cached) return cached;
        const proto = (typeof NavigatorUAData !== 'undefined' && NavigatorUAData.prototype) ? NavigatorUAData.prototype : Object.prototype;
        const data = Object.create(proto);
        const brands = Object.freeze(parsed.brands.map(item => ({ ...item })));
        // uaFullVersion 是弃用但仍会被老风控脚本请求的键；请求头有 Sec-CH-UA-Full-Version
        // 时 JS 也必须给同一个值，否则一次比对就能发现“头是假的”。
        const fullVersion = parsed.fullVersionList.find(item => item.brand === 'Google Chrome')?.version || parsed.fullVersionList[0]?.version || '';
        const all = {
          architecture: P.highEntropy.architecture,
          bitness: P.highEntropy.bitness,
          brands,
          fullVersionList: Object.freeze(parsed.fullVersionList.map(item => ({ ...item }))),
          mobile: parsed.mobile,
          model: '',
          platform: parsed.platform,
          platformVersion: P.highEntropy.platformVersion,
          uaFullVersion: fullVersion,
          wow64: false
        };
        Object.defineProperties(data, {
          brands: { value: brands, enumerable: true },
          mobile: { value: parsed.mobile, enumerable: true },
          platform: { value: parsed.platform, enumerable: true },
          getHighEntropyValues: { value: mask(function (hints) {
          const requested = Array.isArray(hints) ? hints : [];
          const out = {};
          for (const key of requested) { if (key in all) out[key] = all[key] }
          return Promise.resolve(out);
          }, 'getHighEntropyValues'), enumerable: false },
          toJSON: { value: mask(function () { return { brands, mobile: parsed.mobile, platform: parsed.platform }; }, 'toJSON'), enumerable: false }
        });
        cached = data;
        return data;
      };
      define(navigatorTarget, 'userAgentData', makeUserAgentData, 'get userAgentData');
    }
    if (P.webglVendor || P.webglRenderer) {
      // 打补丁的标记用**无描述 Symbol**：属性名不能带品牌串（曾用带产品名的属性名，
      // 页面一行 Object.keys 就能看出被本软件改过 —— 2026-10-16 审查；说明写在本函数 JSDoc 里，
      // 这份脚本是要注入页面的字符串，里面不留任何品牌串）
      const patch = (proto) => {
        if (!proto || state.webgl.has(proto)) return;
        const orig = proto.getParameter;
        const patched = mask(function (pname) {
          // 只改写 UNMASKED_VENDOR/UNMASKED_RENDERER（37445/37446）。通用的 VENDOR/RENDERER
          // （7936/7937）在真实 Chrome 里恒为 "WebKit" / "WebKit WebGL"（2026-12-05 真机实测宿主值），
          // 把它们也换成显卡串，等于一句 getParameter(gl.VENDOR) 就能看出环境被改写。
          if (P.webglVendor && pname === 37445) return P.webglVendor;
          if (P.webglRenderer && pname === 37446) return P.webglRenderer;
          return orig.call(this, pname);
        }, 'getParameter');
        try { Object.defineProperty(proto, 'getParameter', { value: patched, writable: true, configurable: true }); } catch (e) {}
        try { state.webgl.add(proto); } catch (e) {}
      };
      // 只用 window.* 取构造器：裸全局在某些上下文里不存在，会让整段补丁静默失效
      // （注意：这段是**要注入页面执行的 JS 字符串**，里面不能出现 TS 语法）
      const gl1 = window.WebGLRenderingContext;
      const gl2 = window.WebGL2RenderingContext;
      if (gl1 && gl1.prototype) patch(gl1.prototype);
      if (gl2 && gl2.prototype) patch(gl2.prototype);
    }
    // ①b WebGPU 适配器信息（2026-11-08）：近两年最省事的 GPU 指纹就是 adapter.info。
    //     只改 WebGL 的 UNMASKED_VENDOR/RENDERER 而不改这里，两边会互相矛盾——
    //     WebGL 说 NVIDIA RTX 3060、adapter.info 说 SwiftShader，一眼假。
    //     只改信息字段，不动 features/limits，也不伪造 navigator.gpu 的存在与否。
    if (P.webglVendor || P.webglRenderer) {
      try {
        const GPUClass = window.GPU || (typeof GPU !== 'undefined' ? GPU : null);
        if (GPUClass && GPUClass.prototype && typeof GPUClass.prototype.requestAdapter === 'function') {
          const rawName = String(P.webglRenderer || P.webglVendor || '').toLowerCase();
          let gpuVendor = 'intel';
          let gpuArch = 'gen-12lp';
          if (rawName.indexOf('nvidia') >= 0) { gpuVendor = 'nvidia'; gpuArch = 'ampere' }
          else if (rawName.indexOf('amd') >= 0 || rawName.indexOf('radeon') >= 0) { gpuVendor = 'amd'; gpuArch = 'rdna-2' }
          else if (rawName.indexOf('apple') >= 0) { gpuVendor = 'apple'; gpuArch = 'apple-m1' }
          const origRequest = GPUClass.prototype.requestAdapter;
          const patchedRequest = mask(function () {
            const args = arguments;
            const self = this;
            return Promise.resolve(origRequest.apply(self, args)).then(function (adapter) {
              if (!adapter) return adapter;
              try {
                Object.defineProperty(adapter, 'info', {
                  get: function () {
                    return { vendor: gpuVendor, architecture: gpuArch, device: '', description: '' };
                  },
                  configurable: true, enumerable: true
                });
              } catch (e) {}
              return adapter;
            });
          }, 'requestAdapter');
          try { Object.defineProperty(GPUClass.prototype, 'requestAdapter', { value: patchedRequest, writable: true, configurable: true }); } catch (e) {}
        }
      } catch (e) {}
    }
    // ①c devicePixelRatio 刻意**不注入**：它是宿主当前缩放的真实值，且必须随窗口/显示器变化
    //     （既有验收要求 150% 缩放下仍报 1.25）。硬改成 1 会让高分屏页面按错误倍率渲染，
    //     而"1920 逻辑像素 + 1.25 倍"本身是合法组合，不构成矛盾。
    //     屏幕尺寸与 DPR 的自洽由"screen 用逻辑像素"这一口径保证。
    // ② canvas / audio 噪声（2026-10-16 审查 P0：此前完全没有噪声，画布与音频指纹就是宿主真值）。
    //    种子由主进程按 storeId 派生：**同店每次渲染都一样**（否则页面自己前后对比就能发现），
    //    **跨店不同**（否则多店仍可被并成一个实体）。只扰动"读出来的数据"，
    //    不动渲染结果本身 —— 页面正常显示/我们自己的截图都不受影响。
    if (P.noiseSeed != null) {
      try {
        // ⚠️ 不能用"有状态的随机序列"：那样同一份画布读两次结果不同（页面连续调用两次 toDataURL
        // 一对比就知道被改写），而且同一家店换一次加载顺序噪声就变。真机验收抓到的就是这个。
        // 现在噪声**只由 (种子, 位置)** 决定：同内容永远同结果、跨店不同、与调用次数/顺序无关。
        const mix = (a, b) => {
          let h = (a ^ b) >>> 0;
          h = Math.imul(h ^ (h >>> 15), 0x85EBCA6B) >>> 0;
          h = (h ^ (h >>> 13)) >>> 0;
          return Math.imul(h, 0xC2B2AE35) >>> 0;
        };
        const positions = (lengthInPixels) => {
          const out = [];
          for (let k = 0; k < 4; k++) {
            const h = mix(P.noiseSeed | 0, k + 1);
            out.push(((h >>> 8) % lengthInPixels) * 4);
          }
          return out;
        };
        // 幅度只有 ±1：肉眼不可见，但采样哈希不同
        const perturb = (data) => {
          const pixels = Math.floor(data.length / 4);
          if (pixels <= 0) return data;
          for (const idx of positions(pixels)) {
            if (idx + 2 >= data.length) continue;
            const flip = (mix(P.noiseSeed | 0, idx) & 1) === 1 ? 1 : -1;
            data[idx] = (data[idx] + flip + 256) & 255;
          }
          return data;
        };
        if (typeof HTMLCanvasElement !== 'undefined') {
          const CanvasProto = HTMLCanvasElement.prototype;
          const ctxProto = typeof CanvasRenderingContext2D !== 'undefined' ? CanvasRenderingContext2D.prototype : null;
          if (ctxProto && !state.canvas) {
            const origGet = ctxProto.getImageData;
            try {
              state.canvasGet = origGet;
              Object.defineProperty(ctxProto, 'getImageData', { value: mask(function () {
                const img = origGet.apply(this, arguments);
                try { perturb(img.data) } catch (e) {}
                return img;
              }, 'getImageData'), writable: true, configurable: true });
              state.canvas = true;
            } catch (e) {}
          }
          const origToDataURL = CanvasProto.toDataURL;
          try {
            Object.defineProperty(CanvasProto, 'toDataURL', { value: mask(function () {
              try {
                const ctx = this.getContext && this.getContext('2d');
                if (!ctx || !this.width || !this.height) return origToDataURL.apply(this, arguments);
                // 绕过上面的读出补丁，确保 toDataURL 只扰动一次。
                const img = state.canvasGet
                  ? state.canvasGet.call(ctx, 0, 0, this.width, this.height)
                  : ctx.getImageData(0, 0, this.width, this.height);
                perturb(img.data);
                const copy = document.createElement('canvas');
                copy.width = this.width; copy.height = this.height;
                copy.getContext('2d').putImageData(img, 0, 0);
                return origToDataURL.apply(copy, arguments);
              } catch (e) { return origToDataURL.apply(this, arguments) }
            }, 'toDataURL'), writable: true, configurable: true });
          } catch (e) {}
          const origToBlob = CanvasProto.toBlob;
          if (typeof origToBlob === 'function') try {
            Object.defineProperty(CanvasProto, 'toBlob', { value: mask(function (callback) {
              try {
                const ctx = this.getContext && this.getContext('2d');
                if (!ctx || !this.width || !this.height) return origToBlob.apply(this, arguments);
                const img = state.canvasGet
                  ? state.canvasGet.call(ctx, 0, 0, this.width, this.height)
                  : ctx.getImageData(0, 0, this.width, this.height);
                perturb(img.data);
                const copy = document.createElement('canvas');
                copy.width = this.width; copy.height = this.height;
                copy.getContext('2d').putImageData(img, 0, 0);
                return origToBlob.call(copy, callback, arguments[1], arguments[2]);
              } catch (e) { return origToBlob.apply(this, arguments) }
            }, 'toBlob'), writable: true, configurable: true });
          } catch (e) {}
        }
        // OffscreenCanvas 不经过 HTMLCanvasElement.prototype；风控常用它绕过 toDataURL 补丁。
        if (typeof OffscreenCanvas !== 'undefined' && OffscreenCanvas.prototype) {
          const OffProto = OffscreenCanvas.prototype;
          // OffscreenCanvasRenderingContext2D 与 CanvasRenderingContext2D 是**两个不同的
          // WebIDL 接口**：拿 Canvas2D 的原生 getImageData 去 call 一个 Offscreen 上下文会
          // 触发 Illegal invocation，旧实现因此整条 Offscreen 噪声路径静默失效（页面读到的
          // 仍是宿主真实像素）。这里单独保存 Offscreen 的原生方法并单独打补丁。
          const OffCtxProto = typeof OffscreenCanvasRenderingContext2D !== 'undefined'
            ? OffscreenCanvasRenderingContext2D.prototype
            : null;
          if (OffCtxProto && !state.offscreen) {
            const origOffGet = OffCtxProto.getImageData;
            if (typeof origOffGet === 'function') try {
              state.offscreenGet = origOffGet;
              Object.defineProperty(OffCtxProto, 'getImageData', { value: mask(function () {
                const img = origOffGet.apply(this, arguments);
                try { perturb(img.data) } catch (e) {}
                return img;
              }, 'getImageData'), writable: true, configurable: true });
              state.offscreen = true;
            } catch (e) {}
          }
          const makeNoisyOffscreen = (source) => {
            const ctx = source.getContext && source.getContext('2d');
            if (!ctx || !source.width || !source.height) return null;
            const img = state.offscreenGet
              ? state.offscreenGet.call(ctx, 0, 0, source.width, source.height)
              : ctx.getImageData(0, 0, source.width, source.height);
            perturb(img.data);
            const copy = new OffscreenCanvas(source.width, source.height);
            copy.getContext('2d').putImageData(img, 0, 0);
            return copy;
          };
          const offToDataURL = OffProto.toDataURL;
          if (typeof offToDataURL === 'function') try {
            Object.defineProperty(OffProto, 'toDataURL', { value: mask(function () {
              try { const copy = makeNoisyOffscreen(this); return copy ? offToDataURL.apply(copy, arguments) : offToDataURL.apply(this, arguments); }
              catch (e) { return offToDataURL.apply(this, arguments) }
            }, 'toDataURL'), writable: true, configurable: true });
          } catch (e) {}
          const offToBlob = OffProto.convertToBlob;
          if (typeof offToBlob === 'function') try {
            Object.defineProperty(OffProto, 'convertToBlob', { value: mask(function () {
              try { const copy = makeNoisyOffscreen(this); return copy ? offToBlob.apply(copy, arguments) : offToBlob.apply(this, arguments); }
              catch (e) { return offToBlob.apply(this, arguments) }
            }, 'convertToBlob'), writable: true, configurable: true });
          } catch (e) {}
        }
        // WebGL 像素读取：风控可以跳过 2D canvas，直接渲染 shader 后 readPixels 取哈希。
        // 只对 RGBA/UNSIGNED_BYTE 且不超过 1M 像素的常见指纹读取加 ±1 噪声，
        // 避免影响正常的图像处理/截图功能（2026-12-07 审查 P1）。
        const patchReadPixels = (proto) => {
          if (!proto || state.webglReadPixels.has(proto)) return;
          const origRead = proto.readPixels;
          if (typeof origRead !== 'function') return;
          try {
            Object.defineProperty(proto, 'readPixels', { value: mask(function () {
              const out = origRead.apply(this, arguments);
              try {
                const format = arguments[4], type = arguments[5], pixels = arguments[6];
                if (pixels && pixels.length > 0 && pixels.length <= 4 * 1024 * 1024 &&
                  format === 6408 && type === 5121) perturb(pixels);
              } catch (e) {}
              return out;
            }, 'readPixels'), writable: true, configurable: true });
            state.webglReadPixels.add(proto);
          } catch (e) {}
        };
        if (typeof WebGLRenderingContext !== 'undefined') patchReadPixels(WebGLRenderingContext.prototype);
        if (typeof WebGL2RenderingContext !== 'undefined') patchReadPixels(WebGL2RenderingContext.prototype);
        if (typeof AudioBuffer !== 'undefined' && AudioBuffer.prototype && !state.audio) {
          const origChannel = AudioBuffer.prototype.getChannelData;
          try {
            Object.defineProperty(AudioBuffer.prototype, 'getChannelData', { value: mask(function (channel) {
              const data = origChannel.call(this, channel);
              try {
                // 原生 getChannelData 对同一 AudioBuffer 返回同一份可写数组；
                // 只在首次读取时就地扰动，避免返回副本被探针识别。
                let seen = state.audioSeen.get(this);
                if (!seen) { seen = new Set(); state.audioSeen.set(this, seen); }
                if (!seen.has(channel)) {
                  const pixels = data.length;
                  if (pixels > 0) for (let k = 0; k < 8; k++) {
                    const idx = mix(P.noiseSeed | 0, (k + 1) * 7919) % pixels;
                    const sign = (mix(P.noiseSeed | 0, idx) & 1) === 1 ? 1 : -1;
                    data[idx] = data[idx] + sign * 1e-7;
                  }
                  seen.add(channel);
                }
                return data;
              } catch (e) {}
              return data;
            }, 'getChannelData'), writable: true, configurable: true });
            state.audio = true;
          } catch (e) {}
        }
        if (typeof AnalyserNode !== 'undefined' && AnalyserNode.prototype && !state.analyser) {
          const origFloat = AnalyserNode.prototype.getFloatFrequencyData;
          try {
            Object.defineProperty(AnalyserNode.prototype, 'getFloatFrequencyData', { value: mask(function (array) {
              origFloat.call(this, array);
              try {
                for (let k = 0; k < 4 && array.length; k++) {
                  const idx = mix(P.noiseSeed | 0, (k + 1) * 104729) % array.length;
                  const sign = (mix(P.noiseSeed | 0, idx) & 1) === 1 ? 1 : -1;
                  array[idx] = array[idx] + sign * 1e-4;
                }
              } catch (e) {}
            }, 'getFloatFrequencyData'), writable: true, configurable: true });
            state.analyser = true;
          } catch (e) {}
        }
      } catch (e) { /* 噪声装不上不影响其它改写 */ }
    }
    // 不往页面 console 打任何东西：日志前缀本身就是指纹（失败由主进程 profile:verify 如实呈现）
  } catch (e) { /* 注入失败不写页面日志，主进程侧 verify 会标记未验证 */ }
})();`
}

/**
 * Worker 内的环境改写（2026-12-05 审查）。
 *
 * 真机实测：页面里 `new Worker()` 读到的核数、语言、显卡全是宿主真值——document-start 钩子只管
 * 文档，管不到 Worker；而风控 SDK 恰好用 Worker 里的 navigator.hardwareConcurrency /
 * OffscreenCanvas WebGL 与主线程做一致性比对。这里在 Worker 自己的脚本执行前，经
 * Target.setAutoAttach 拿到的子会话注入同一套值。WorkerNavigator 没有 screen，但**有
 * userAgentData**（2026-12-05 真机实测 Chromium 152）：只改 UA、不改 UA-CH 的话，一句
 * `self.navigator.userAgentData.brands` 就能在 Worker 里读到宿主浏览器品牌/版本。
 * 其余字段与主线程同源；噪声只保留 Worker 里存在的读出路径。
 */
export function buildWorkerInjectScript(o: FpOverrides): string {
  const payload = {
    userAgent: o.userAgent,
    language: o.language,
    languages: acceptLanguages(o.language),
    platform: platformFromUa(o.userAgent),
    hardwareConcurrency: o.hardwareConcurrency,
    deviceMemory: o.hardwareConcurrency && o.hardwareConcurrency >= 8 ? 8 : (o.hardwareConcurrency ? 4 : null),
    webglVendor: o.webglVendor,
    webglRenderer: o.webglRenderer,
    clientHints: o.userAgent ? parseUaClientHints(o.userAgent) : null,
    highEntropy: highEntropyConstants(o.userAgent),
    noiseSeed: o.noiseSeed ?? null
  }
  return `(() => {
  const P = ${JSON.stringify(payload)};
  const nativeToString = Function.prototype.toString;
  const masked = new WeakMap();
  const mask = (fn, label) => { try { masked.set(fn, 'function ' + (label || fn.name || '') + '() { [native code] }'); } catch (e) {} return fn; };
  const toStringProxy = new Proxy(nativeToString, {
    apply: (target, thisArg, args) => {
      const m = masked.get(thisArg);
      return m !== undefined ? m : Reflect.apply(target, thisArg, args);
    }
  });
  mask(toStringProxy, 'toString');
  try { Object.defineProperty(Function.prototype, 'toString', { value: toStringProxy, writable: true, configurable: true }); } catch (e) {}
  // enumerable 与原生 WebIDL 一致（true）：写 false 会让被改写的键从
  // Object.keys(WorkerNavigator.prototype) / for...in 里消失，一行即可检出（2026-12-08 修复）。
  const define = (target, prop, getter, label) => {
    try { Object.defineProperty(target, prop, { get: mask(getter, label || prop), configurable: true, enumerable: true }); } catch (e) {}
  };
  try {
    const proto = (typeof WorkerNavigator !== 'undefined' && WorkerNavigator.prototype) ? WorkerNavigator.prototype : Object.getPrototypeOf(navigator);
    if (P.userAgent) define(proto, 'userAgent', () => P.userAgent, 'get userAgent');
    // 不在 Worker 里定义 webdriver：真机实测 Chromium 152 的 WorkerNavigator 根本没有这个属性，
    // 额外补一个 false 反而让 "在 Worker 里 'webdriver' in navigator === true" 成为注入特征。
    if (P.language) {
      define(proto, 'language', () => P.language, 'get language');
      define(proto, 'languages', () => P.languages || [P.language], 'get languages');
    }
    if (P.hardwareConcurrency) define(proto, 'hardwareConcurrency', () => P.hardwareConcurrency, 'get hardwareConcurrency');
    if (P.deviceMemory) define(proto, 'deviceMemory', () => P.deviceMemory, 'get deviceMemory');
    if (P.platform) define(proto, 'platform', () => P.platform, 'get platform');
    if (P.userAgent && P.clientHints) {
      // Worker 里的 UA-CH 必须与主线程/请求头同源；同一个对象反复返回（真 Chrome 也是稳定引用）
      const parsed = P.clientHints;
      let cached = null;
      const makeUserAgentData = () => {
        if (cached) return cached;
        const uadProto = (typeof NavigatorUAData !== 'undefined' && NavigatorUAData.prototype) ? NavigatorUAData.prototype : Object.prototype;
        const data = Object.create(uadProto);
        const brands = Object.freeze(parsed.brands.map(item => ({ ...item })));
        // uaFullVersion 是弃用但仍会被老风控脚本请求的键；请求头有 Sec-CH-UA-Full-Version
        // 时 JS 也必须给同一个值，否则一次比对就能发现“头是假的”。
        const fullVersion = parsed.fullVersionList.find(item => item.brand === 'Google Chrome')?.version || parsed.fullVersionList[0]?.version || '';
        const all = {
          architecture: P.highEntropy.architecture,
          bitness: P.highEntropy.bitness,
          brands,
          fullVersionList: Object.freeze(parsed.fullVersionList.map(item => ({ ...item }))),
          mobile: parsed.mobile,
          model: '',
          platform: parsed.platform,
          platformVersion: P.highEntropy.platformVersion,
          uaFullVersion: fullVersion,
          wow64: false
        };
        Object.defineProperties(data, {
          brands: { value: brands, enumerable: true },
          mobile: { value: parsed.mobile, enumerable: true },
          platform: { value: parsed.platform, enumerable: true },
          getHighEntropyValues: { value: mask(function (hints) {
            const requested = Array.isArray(hints) ? hints : [];
            const out = {};
            for (const key of requested) { if (key in all) out[key] = all[key] }
            return Promise.resolve(out);
          }, 'getHighEntropyValues'), enumerable: false },
          toJSON: { value: mask(function () { return { brands, mobile: parsed.mobile, platform: parsed.platform }; }, 'toJSON'), enumerable: false }
        });
        cached = data;
        return data;
      };
      define(proto, 'userAgentData', makeUserAgentData, 'get userAgentData');
    }
  } catch (e) {}
  try {
    if (P.webglVendor || P.webglRenderer) {
      const patch = (proto) => {
        if (!proto) return;
        const orig = proto.getParameter;
        const patched = mask(function (pname) {
          if (P.webglVendor && pname === 37445) return P.webglVendor;
          if (P.webglRenderer && pname === 37446) return P.webglRenderer;
          return orig.call(this, pname);
        }, 'getParameter');
        try { Object.defineProperty(proto, 'getParameter', { value: patched, writable: true, configurable: true }); } catch (e) {}
      };
      if (typeof WebGLRenderingContext !== 'undefined') patch(WebGLRenderingContext.prototype);
      if (typeof WebGL2RenderingContext !== 'undefined') patch(WebGL2RenderingContext.prototype);
    }
  } catch (e) {}
  if (P.noiseSeed != null) {
    const mix = (a, b) => {
      let h = (a ^ b) >>> 0;
      h = Math.imul(h ^ (h >>> 15), 0x85EBCA6B) >>> 0;
      h = (h ^ (h >>> 13)) >>> 0;
      return Math.imul(h, 0xC2B2AE35) >>> 0;
    };
    const perturb = (data) => {
      const pixels = Math.floor(data.length / 4);
      if (pixels <= 0) return data;
      for (let k = 0; k < 4; k++) {
        const idx = (((mix(P.noiseSeed | 0, k + 1) >>> 8) % pixels) * 4);
        if (idx + 2 >= data.length) continue;
        const flip = (mix(P.noiseSeed | 0, idx) & 1) === 1 ? 1 : -1;
        data[idx] = (data[idx] + flip + 256) & 255;
      }
      return data;
    };
    // Worker 里同样要覆盖 WebGL readPixels：主线程加了噪声、Worker 不加，
    // 风控在 Worker 里跑一次 shader 哈希就能拿到跨店相同的真值。
    try {
      const patched = new WeakSet();
      const patchRead = (proto) => {
        if (!proto || patched.has(proto)) return;
        const origRead = proto.readPixels;
        if (typeof origRead !== 'function') return;
        Object.defineProperty(proto, 'readPixels', { value: mask(function () {
          const out = origRead.apply(this, arguments);
          try {
            const format = arguments[4], type = arguments[5], pixels = arguments[6];
            if (pixels && pixels.length > 0 && pixels.length <= 4 * 1024 * 1024 &&
              format === 6408 && type === 5121) perturb(pixels);
          } catch (e) {}
          return out;
        }, 'readPixels'), writable: true, configurable: true });
        patched.add(proto);
      };
      if (typeof WebGLRenderingContext !== 'undefined') patchRead(WebGLRenderingContext.prototype);
      if (typeof WebGL2RenderingContext !== 'undefined') patchRead(WebGL2RenderingContext.prototype);
    } catch (e) {}
    // Worker 里 getContext('2d') 返回的是 OffscreenCanvasRenderingContext2D，
    // 与 CanvasRenderingContext2D 是两个不同的 WebIDL 接口（与主线程 Offscreen 同一坑）：
    // 只补后者时 Worker 的 getImageData 仍读宿主真值。这里保存原生方法并单独打补丁。
    let nativeOffGet = null;
    try {
      const offCtxProto = typeof OffscreenCanvasRenderingContext2D !== 'undefined' ? OffscreenCanvasRenderingContext2D.prototype : null;
      if (offCtxProto && typeof offCtxProto.getImageData === 'function') {
        nativeOffGet = offCtxProto.getImageData;
        Object.defineProperty(offCtxProto, 'getImageData', { value: mask(function () {
          const img = nativeOffGet.apply(this, arguments);
          try { perturb(img.data) } catch (e) {}
          return img;
        }, 'getImageData'), writable: true, configurable: true });
      }
    } catch (e) {}
    try {
      const ctxProto = typeof CanvasRenderingContext2D !== 'undefined' ? CanvasRenderingContext2D.prototype : null;
      if (ctxProto) {
        const origGet = ctxProto.getImageData;
        Object.defineProperty(ctxProto, 'getImageData', { value: mask(function () {
          const img = origGet.apply(this, arguments);
          try { perturb(img.data) } catch (e) {}
          return img;
        }, 'getImageData'), writable: true, configurable: true });
      }
    } catch (e) {}
    try {
      const offProto = typeof OffscreenCanvas !== 'undefined' ? OffscreenCanvas.prototype : null;
      const offToBlob = offProto && offProto.convertToBlob;
      if (typeof offToBlob === 'function') Object.defineProperty(offProto, 'convertToBlob', { value: mask(function () {
        try {
          const ctx = this.getContext && this.getContext('2d');
          if (!ctx || !this.width || !this.height) return offToBlob.apply(this, arguments);
          // 用原生 getImageData：补丁版已扰动一次，再调一次会变成 ±2，与主线程不一致。
          const img = nativeOffGet
            ? nativeOffGet.call(ctx, 0, 0, this.width, this.height)
            : ctx.getImageData(0, 0, this.width, this.height);
          perturb(img.data);
          const copy = new OffscreenCanvas(this.width, this.height);
          copy.getContext('2d').putImageData(img, 0, 0);
          return offToBlob.apply(copy, arguments);
        } catch (e) { return offToBlob.apply(this, arguments) }
      }, 'convertToBlob'), writable: true, configurable: true });
    } catch (e) {}
    try {
      if (typeof AudioBuffer !== 'undefined' && AudioBuffer.prototype) {
        const origChannel = AudioBuffer.prototype.getChannelData;
        const seen = new WeakMap();
        Object.defineProperty(AudioBuffer.prototype, 'getChannelData', { value: mask(function (channel) {
          const data = origChannel.call(this, channel);
          try {
            let channels = seen.get(this);
            if (!channels) { channels = new Set(); seen.set(this, channels); }
            if (!channels.has(channel)) {
              const pixels = data.length;
              if (pixels > 0) for (let k = 0; k < 8; k++) {
                const idx = mix(P.noiseSeed | 0, (k + 1) * 7919) % pixels;
                const sign = (mix(P.noiseSeed | 0, idx) & 1) === 1 ? 1 : -1;
                data[idx] = data[idx] + sign * 1e-7;
              }
              channels.add(channel);
            }
          } catch (e) {}
          return data;
        }, 'getChannelData'), writable: true, configurable: true });
      }
    } catch (e) {}
  }
})();`
}

/**
 * Worker / 子框架启动拦截（2026-12-05 审查）：Target.setAutoAttach + waitForDebuggerOnStart。
 *
 * 页面新建 Worker（或跨进程 iframe）时目标会停在启动处，并带着子会话 id 发来
 * Target.attachedToTarget：Worker 在这里注入环境脚本后放行；其它类型直接放行
 * （跨进程 iframe 由页面会话的 document-start 钩子覆盖）。每个目标都有兜底定时器——
 * 注入抛错、会话失效都不能把页面的 Worker / iframe 永久卡在启动处。
 */
function installWorkerCoverage(reg: TabReg, storeId: string): boolean {
  if (process.env.SHOPILOT_DISABLE_WORKER_FP === '1') return false
  if (reg.onDebuggerMessage) return true
  const wc = reg.wc
  const resumed = new Set<string>()
  const resume = (sessionId: string): void => {
    if (!sessionId || resumed.has(sessionId)) return
    resumed.add(sessionId)
    try { wc.debugger.sendCommand('Runtime.runIfWaitingForDebugger', {}, sessionId).catch(() => { /* 目标已离开 */ }) } catch { /* ignore */ }
  }
  const onMessage = (_event: unknown, method: string, params: { sessionId?: string; waitingForDebugger?: boolean; targetInfo?: { type?: string } } | undefined, sessionId?: string): void => {
    if (method !== 'Target.attachedToTarget' || !params?.waitingForDebugger) return
    const child = String(params.sessionId || sessionId || '')
    if (!child) return
    const type = String(params.targetInfo?.type || '')
    if (reg.disposed) { resume(child); return }
    if (!WORKER_TARGET_TYPES.has(type)) { resume(child); return }
    let latest: FpOverrides | null = reg.overrides
    if (!latest) {
      // 退出/换库后数据库可能已关闭：debugger 回调里抛错会变成主进程未捕获异常，
      // 按"没有档案→放行"处理（2026-12-06 审查 P2-5）。
      try { latest = readOverrides(storeId) } catch { latest = null }
    }
    if (!latest) { resume(child); return }
    const timer = setTimeout(() => resume(child), WORKER_RESUME_GUARD_MS)
    if (typeof timer.unref === 'function') timer.unref()
    const done = (): void => { clearTimeout(timer); resume(child) }
    try {
      void wc.debugger.sendCommand('Runtime.evaluate', { expression: buildWorkerInjectScript(latest) }, child).then((result: unknown) => {
        // sendCommand 对"脚本自身抛错"是 resolve + exceptionDetails，不是 reject；只处理 reject 会静默漏掉
        const details = (result as { exceptionDetails?: { text?: unknown; exception?: { description?: unknown } } } | null)?.exceptionDetails
        if (details) {
          const why = String(details.exception?.description || details.text || 'unknown').slice(0, 160)
          logMain('warn', `[fingerprint] Worker 环境注入脚本异常（已放行） store=${storeId}：${why}`)
        }
        done()
      }, (error: unknown) => {
        logMain('warn', `[fingerprint] Worker 环境注入失败（已放行） store=${storeId}：${String((error as Error)?.message || error).slice(0, 160)}`)
        done()
      })
    } catch (error) {
      logMain('warn', `[fingerprint] Worker 环境注入异常（已放行） store=${storeId}：${String((error as Error)?.message || error).slice(0, 160)}`)
      done()
    }
  }
  reg.onDebuggerMessage = undefined
  try { wc.debugger.on('message', onMessage) } catch (error) {
    logMain('warn', `[fingerprint] Worker 启动拦截监听安装失败（Worker 内会读到宿主值） store=${storeId}：${String((error as Error)?.message || error).slice(0, 160)}`)
    // 绝不带病开 waitForDebuggerOnStart：没有监听器就没人放行，页面的 Worker 会被永久卡住。
    return false
  }
  reg.onDebuggerMessage = onMessage
  return true
}

/**
 * 标签页注册（window-manager 在 createTab 调用）
 */
export function registerFingerprintTarget(storeId: string, tabId: string, wc: WebContents): void {
  // 同一 (storeId, tabId) 重复注册（渲染层重载、保活重挂、页面重建）：
  // 先彻底注销旧目标，否则旧的 dom-ready / did-navigate / detach 监听会继续挂在同一个
  // guest 上，每次导航被多个闭包重复探测/注入，旧闭包还持有过期档案。
  if (tabs.get(storeId)?.has(tabId)) unregisterFingerprintTarget(storeId, tabId)
  if (!tabs.has(storeId)) tabs.set(storeId, new Map())
  const reg: TabReg = { wc, attached: false, overrides: readOverrides(storeId), fallbackListenerAttached: false, active: false, hookMisses: 0 }
  tabs.get(storeId)!.set(tabId, reg)

  const o = reg.overrides
  if (!o) return

  /** 主世界注入（让当前文档立即生效）；dom-ready 兜底与调试器不可用时的降级路径都用它。 */
  const inject = (latest: FpOverrides): void => {
    try {
      if (wc.isDestroyed()) return
      wc.executeJavaScript(buildInjectScript(latest), true).catch((error: unknown) => {
        logMain('warn', `[fingerprint] 注入失败 store=${storeId}: ${String((error as Error)?.message || error).slice(0, 160)}`)
      })
    } catch { /* ignore */ }
  }

  /**
   * dom-ready 兜底（2026-12-05 审查）：每次导航后探测一遍，钩子没覆盖到的文档补注入。
   *
   * 真机导航链实测（Chromium 152）：旧实现里 document-start 钩子并没有跟着整页跳转走——
   * 注册后的第一个文档读宿主真值、靠事后 executeJavaScript 才变回档案值，之后每次整页跳转的
   * 新文档则始终是宿主真值。这里用档案里的哨兵字段（核数/语言/屏幕）判断钩子是否生效，
   * 不一致就补注入，并把次数记进 hookMisses + 主进程 warn 日志。注意：verify 看到的是补注入
   * **之后**的值，不能拿它判断首文档有没有漏注入；漏注入只能看 hookMisses/日志。
   */
  const onDomReady = (): void => {
    if (reg.disposed) return
    const latest = reg.overrides || readOverrides(storeId)
    if (!latest || wc.isDestroyed()) return
    let current = ''
    try { current = wc.getURL() || '' } catch { /* 页面已销毁 */ }
    // 初始空白页没有页面脚本可泄露，不值得为它包一层。
    if (current === 'about:blank') return
    wc.executeJavaScript(buildAppliedProbeScript(latest), true).then((applied: unknown) => {
      if (applied === true || wc.isDestroyed()) return
      // CDP 指纹总开关关闭时，dom-ready 事后注入是预期路径；不要把每次导航都记成"漏注入"噪音
      if (process.env.SHOPILOT_DISABLE_CDP_FP !== '1') {
        reg.hookMisses += 1
        logMain('warn', `[fingerprint] 页面脚本先于环境注入执行，已补注入 store=${storeId} tab=${tabId} misses=${reg.hookMisses}`)
      }
      inject(latest)
    }).catch(() => { /* 页面正在跳转，下一次 dom-ready 再探测 */ })
  }
  reg.onDomReady = onDomReady
  reg.fallbackListenerAttached = true
  wc.on('dom-ready', onDomReady)

  // 调试器被别的会话顶掉会 detach：复位状态，下一次导航重装时区与钩子（此前失败完全静默）。
  const onDebuggerDetach = (): void => { reg.attached = false; reg.scriptId = null }
  reg.onDebuggerDetach = onDebuggerDetach
  wc.debugger.on?.('detach', onDebuggerDetach)

  // 任何一步意外抛错都不能让"就绪"变成未处理的拒绝：收敛成"钩子未装上"，交给 dom-ready 兜底。
  reg.ready = ensureDocumentStart(reg, storeId, o).catch((error: unknown): boolean => {
    logMain('warn', `[fingerprint] document-start 安装异常，退回 dom-ready 注入 store=${storeId}：${String((error as Error)?.message || error).slice(0, 160)}`)
    return false
  }).then((installed: boolean) => {
    // 带着真实页面被重新注册的 guest（渲染层重载、保活重挂）没法靠钩子覆盖当前文档：立即探测补一次。
    if (!installed || !wc.isDestroyed()) onDomReady()
    return installed
  })
  const onNavigated = (): void => {
    // 已登记成功就不重复装；attached 但 scriptId 为空 = 上一次登记失败，导航后重试一次
    // （当前文档仍靠 dom-ready 兜底，重试保护的是后续文档）。
    if (reg.attached && reg.scriptId) return
    reg.ready = ensureDocumentStart(reg, storeId, reg.overrides || o)
  }
  reg.onNavigated = onNavigated
  wc.on('did-navigate', onNavigated)
}

/**
 * 安装时区覆盖与 document-start 钩子；返回钩子是否登记成功。
 *
 * 2026-12-05 真机审查的三个事实（导航链探针，Electron 44 / Chromium 152）：
 *   1. 只发 `Page.addScriptToEvaluateOnNewDocument` 时，登记完成后紧接着的首次导航仍可能跑在
 *      钩子前面（Electron 文档也说明 attach 后立即发的命令可能要到导航发生才返回）；
 *   2. 不先启用 Page 域时，钩子没有跟着后续整页跳转走；
 *   3. 时区覆盖是新文档提交时才生效的浏览器侧设置，同样要等它下发完再导航。
 * 所以这里按 Puppeteer 的顺序：启用 Page 域 → 时区 → 登记脚本，全部 await；
 * 调用方在首次导航前等 `reg.ready`（见 waitForFingerprintReady / waitForStoreFingerprintReady）。
 * 时区失败不影响脚本钩子，脚本失败则由 dom-ready 兜底。
 */
async function installDocumentStart(reg: TabReg, storeId: string, o: FpOverrides): Promise<boolean> {
  const wc = reg.wc
  if (reg.disposed || process.env.SHOPILOT_DISABLE_CDP_FP === '1' || wc.isDestroyed()) return false
  try {
    if (!reg.attached) {
      wc.debugger.attach('1.3')
      reg.attached = true
    }
  } catch (error) {
    // 已有其他调试会话等 → 交给 dom-ready 兜底，但必须留痕（此前是静默失败）
    logMain('warn', `[fingerprint] 调试器不可用，退回 dom-ready 注入 store=${storeId}：${String((error as Error)?.message || error).slice(0, 160)}`)
    reg.attached = false
    return false
  }
  if (o.timezone) {
    try {
      await wc.debugger.sendCommand('Emulation.setTimezoneOverride', { timezoneId: o.timezone })
    } catch (error) {
      logMain('warn', `[fingerprint] 时区覆盖失败 store=${storeId}：${String((error as Error)?.message || error).slice(0, 160)}`)
    }
    if (reg.disposed || wc.isDestroyed()) return false
  }
  if (!reg.scriptId) {
    try {
      await wc.debugger.sendCommand('Page.enable')
      if (reg.disposed || wc.isDestroyed()) return false
      const result: unknown = await wc.debugger.sendCommand('Page.addScriptToEvaluateOnNewDocument', { source: buildInjectScript(o), runImmediately: true })
      reg.scriptId = String((result as { identifier?: unknown })?.identifier || '') || null
    } catch (error) {
      reg.scriptId = null
      logMain('warn', `[fingerprint] document-start 注入失败 store=${storeId}：${String((error as Error)?.message || error).slice(0, 160)}`)
    }
  }
  // 注销发生在安装 await 期间：刚登记的脚本必须撤掉，否则会跟着已被替换的 WebContents 一直注入
  if (reg.disposed) {
    if (reg.scriptId && !wc.isDestroyed()) {
      try { await wc.debugger.sendCommand('Page.removeScriptToEvaluateOnNewDocument', { identifier: reg.scriptId }) } catch { /* 已 detach */ }
      reg.scriptId = null
    }
    return false
  }
  if (!reg.scriptId || wc.isDestroyed()) return !!reg.scriptId
  // Worker 启动拦截：钩子登记之后再开；只对之后新建的目标生效，页面里已在跑的 Worker 不会被暂停。
  // 监听器没装上时不能开 waitForDebuggerOnStart——没有监听器就没人放行，页面 Worker 会永久卡住。
  if (installWorkerCoverage(reg, storeId)) {
    try {
      await wc.debugger.sendCommand('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true })
    } catch (error) {
      logMain('warn', `[fingerprint] Worker 启动拦截不可用（Worker 内会读到宿主值） store=${storeId}：${String((error as Error)?.message || error).slice(0, 160)}`)
    }
  }
  return true
}

/**
 * 去重的安装入口：did-navigate 的失败重试不能和首次安装/刷新并发登记两份脚本。
 * 安装失败（Page.addScript 一次性失败）不缓存失败结果，下一次导航会重新尝试。
 */
function ensureDocumentStart(reg: TabReg, storeId: string, o: FpOverrides): Promise<boolean> {
  if (reg.disposed) return Promise.resolve(false)
  if (reg.installing) return reg.installing
  const run = installDocumentStart(reg, storeId, o)
  reg.installing = run
  const clear = (): void => { if (reg.installing === run) reg.installing = undefined }
  void run.then(clear, clear)
  return run
}

/** 探测当前文档是否已经应用了档案里的哨兵字段（UA/核数/语言/屏幕）。 */
export function buildAppliedProbeScript(o: FpOverrides): string {
  const expect = { ua: o.userAgent || null, hc: o.hardwareConcurrency ?? null, lang: o.language || null, w: o.screenWidth ?? null, h: o.screenHeight ?? null }
  return `(() => { try {
    const P = ${JSON.stringify(expect)};
    if (P.ua && navigator.userAgent !== P.ua) return false;
    if (P.hc && navigator.hardwareConcurrency !== P.hc) return false;
    if (P.lang && navigator.language !== P.lang) return false;
    // 屏幕取值与注入脚本同一口径：以窗口外框为下限（窗口不可能大于屏幕）
    if (P.w) {
      const ow = (typeof window !== 'undefined' && Number(window.outerWidth)) || 0;
      const oh = (typeof window !== 'undefined' && Number(window.outerHeight)) || 0;
      const w = Math.max(P.w, ow);
      const h = Math.max(P.h || 0, oh);
      if (screen.width !== w || screen.height !== h) return false;
    }
    return true;
  } catch (e) { return false } })()`
}

/** 按 WebContents 找指纹目标登记（调用方手里只有 guest 句柄）。 */
function findFingerprintTarget(wc: Electron.WebContents): TabReg | undefined {
  for (const byStore of tabs.values()) {
    for (const reg of byStore.values()) if (reg.wc === wc) return reg
  }
  return undefined
}

/**
 * 首次导航前等待时区与 document-start 钩子安装完成（有界：超时照常放行，由 dom-ready 兜底）。
 * Electron 的 webContents.debugger 在 attach 后立刻发的命令可能要到导航发生才返回，
 * 所以这里不能无限等——超时时间就是"最坏情况下开店多等的时间"。
 */
export function waitForFingerprintReady(wc: Electron.WebContents, timeoutMs = 1500): Promise<void> {
  const reg = findFingerprintTarget(wc)
  if (!reg || !reg.ready) return Promise.resolve()
  return new Promise(resolve => {
    let done = false
    const finish = (): void => {
      if (done) return
      done = true
      clearTimeout(timer)
      resolve()
    }
    const timer = setTimeout(finish, timeoutMs)
    if (typeof timer.unref === 'function') timer.unref()
    void (reg.ready || Promise.resolve(true)).then(finish, finish)
  })
}

/**
 * 等某家店某个指纹目标的钩子就绪（客服 guest 在 did-attach 里注册、由渲染层直接 loadURL，
 * 主进程只能在 prepare 里替它等）。目标登记本身是异步的，所以先给一小段时间等它出现。
 *
 * `tabIdPrefix` 用于只等**这次导航的那个页面**：同一家店可能同时开着经营标签页/客服监控页，
 * 随便等一个早已就绪的旧目标并不能保证当前 guest 的钩子装完了。
 */
export async function waitForStoreFingerprintReady(storeId: string, timeoutMs = 1500, tabIdPrefix = ''): Promise<void> {
  const deadline = Date.now() + timeoutMs
  let reg: TabReg | undefined
  while (Date.now() < deadline) {
    const candidates = Array.from(tabs.get(storeId)?.entries() || [])
      .filter(([tabId, item]) => (!tabIdPrefix || tabId.startsWith(tabIdPrefix)) && !item.wc.isDestroyed())
      .map(([, item]) => item)
      // 同一前缀可能同时有新旧两个 guest（渲染层重挂时旧的还没销毁）：先等最新的那个，
      // 不要拿旧 guest 已就绪的 ready 当成本次导航的保证。
      .sort((a, b) => b.wc.id - a.wc.id)
    // 优先等已经挂上安装任务的目标；只有目标存在但没有安装任务（档案缺字段）时立即返回，
    // 不要把 1.5 秒全花在等一个永远不会出现的 ready 上。
    reg = candidates.find(item => !!item.ready) || candidates[0]
    if (reg) break
    await new Promise(resolve => setTimeout(resolve, 25))
  }
  if (reg?.ready) await waitForFingerprintReady(reg.wc, Math.max(0, deadline - Date.now()))
}

/**
 * 重新把最新 Profile 应用到已经存在的 WebContents。
 * Profile 更新不能只改 SQLite：旧 document 的 getter、CDP 时区和后续 document
 * 的 addScript 都会继续捕获旧值。这里在不重复挂业务事件监听的前提下替换脚本，
 * 并可选刷新页面让 session UA/UA-CH 在真实导航中生效。
 */
export async function refreshFingerprintTargets(
  storeId: string,
  options: { reload?: boolean } = {}
): Promise<void> {
  const m = tabs.get(storeId)
  if (!m) return
  for (const reg of m.values()) {
    reg.overrides = readOverrides(storeId)
    const o = reg.overrides
    const wc = reg.wc
    if (!o || wc.isDestroyed()) continue
    try {
      // 先等在跑的安装收尾（它可能用的是旧配置），再撤旧脚本、按新配置登记；
      // 反过来做的话，在跑的安装会在撤掉之后把旧脚本重新登记回来。
      if (reg.installing) await reg.installing.catch(() => false)
      if (reg.attached && reg.scriptId) {
        await wc.debugger.sendCommand('Page.removeScriptToEvaluateOnNewDocument', { identifier: reg.scriptId }).catch(() => undefined)
        reg.scriptId = null
      }
      // 旧脚本已撤、新脚本还没登记：这段时间的导航只能靠 dom-ready 兜底，所以顺序是先登记再刷新。
      reg.ready = ensureDocumentStart(reg, storeId, o)
      await reg.ready
      await wc.executeJavaScript(buildInjectScript(o), true).catch((error: unknown) => {
        logMain('warn', `[fingerprint] 刷新当前文档注入失败 store=${storeId}：${String((error as Error)?.message || error).slice(0, 160)}`)
      })
      // 只刷新用户当前可见的活动标签：后台采集页、客服监控页、独立窗口都在同一个
      // storeId 下注册，跟着 storeId 一起 reload 会打断正在跑的任务（上传/表单/采集），
      // 2026-12-07 审查 P2。非活动标签的 document-start 钩子已经换成新配置，
      // 下一次导航自然生效。
      if (options.reload !== false && reg.active === true && typeof (wc as any).reload === 'function' &&
        (typeof (wc as any).isLoading !== 'function' || !(wc as any).isLoading())) {
        try { wc.reload() } catch (error) { logMain('warn', `[fingerprint] 刷新页面失败 store=${storeId}：${String((error as Error)?.message || error).slice(0, 120)}`) }
      }
    } catch (error) {
      logMain('warn', `[fingerprint] 更新运行时指纹失败 store=${storeId}：${String((error as Error)?.message || error).slice(0, 160)}`)
    }
  }
}

export function unregisterFingerprintTarget(storeId: string, tabId: string): void {
  const m = tabs.get(storeId)
  if (!m) return
  const reg = m.get(tabId)
  if (reg) {
    reg.disposed = true
    // 监听清理各自兜底：任何一步抛错都不能跳过后面的"撤脚本 + detach"，否则脚本会一直跟着这个 WebContents
    try { if (reg.onDomReady) reg.wc.removeListener('dom-ready', reg.onDomReady) } catch { /* 页面已销毁 */ }
    try { if (reg.onNavigated) reg.wc.removeListener('did-navigate', reg.onNavigated) } catch { /* 页面已销毁 */ }
    try { if (reg.onDebuggerDetach) reg.wc.debugger.removeListener('detach', reg.onDebuggerDetach) } catch { /* 已 detach */ }
    try { if (reg.onDebuggerMessage) reg.wc.debugger.removeListener('message', reg.onDebuggerMessage) } catch { /* 已 detach */ }
    try {
      if (reg.attached && !reg.wc.isDestroyed()) {
        // 先撤掉 document-start 脚本再 detach：不然脚本会一直跟着这个 WebContents
        if (reg.scriptId) {
          reg.wc.debugger
            .sendCommand('Page.removeScriptToEvaluateOnNewDocument', { identifier: reg.scriptId })
            .catch(() => { /* 已经随导航/销毁失效 */ })
        }
        reg.wc.debugger.detach()
      }
    } catch { /* ignore */ }
    m.delete(tabId)
  }
  if (m.size === 0) tabs.delete(storeId)
}

/** window-manager 在切换标签页时同步活动目标，verify 只读取用户当前页。 */
export function setFingerprintTargetActive(storeId: string, tabId: string, active: boolean): void {
  const m = tabs.get(storeId)
  const reg = m?.get(tabId)
  if (reg) reg.active = active
}

/** 实测结果：**必须区分"没取到"的原因**，否则界面会把"超时"和"注入没生效"混成一句话 */
export interface ActualValuesResult {
  state: 'ok' | 'timeout' | 'exception' | 'no-tab'
  values: Record<string, any> | null
}

/**
 * 采集页面内实际值（profile:verify 用）。
 *
 * 2026-10-16 审查 P1：原来只返回 `Record|null`，超时/异常/没标签页三种情况全被压成 null，
 * 面板只能一律显示"未验证"，用户无从知道是"没生效"还是"没来得及测"；异常还被 `catch { continue }`
 * 静默吞掉。现在返回 state + 原因，并写主进程日志。
 */
export async function collectActualValues(storeId: string): Promise<ActualValuesResult> {
  const m = tabs.get(storeId)
  if (!m) return { state: 'no-tab', values: null }
  let sawTimeout = false
  let sawException = false
  // 注册顺序不等于用户当前页面（客服监控/独立窗口常常更早注册）。
  // 活动标签页优先，随后才按 WebContents id 稳定排序，避免读到后台页。
  const candidates = Array.from(m.values()).sort((a, b) => Number(b.active === true) - Number(a.active === true) || a.wc.id - b.wc.id)
  for (const reg of candidates) {
    if (reg.wc.isDestroyed() || reg.wc.isCrashed?.()) continue
    try {
      const timeout = new Promise<'timeout'>(r => setTimeout(() => r('timeout'), 4000))
      const result = await Promise.race([
        // 异步探针：UA-CH 的高熵值要 await（真实现就是异步的）
        reg.wc.executeJavaScript(`(async () => {
        try {
          const canvas = document.createElement('canvas');
          const gl = canvas.getContext('webgl');
          let wv = null, wr = null;
          if (gl) {
            const ext = gl.getExtension('WEBGL_debug_renderer_info');
            wv = gl.getParameter(ext ? ext.UNMASKED_VENDOR_WEBGL : gl.VENDOR);
            wr = gl.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER);
          }
          let uaChPlatform = null, uaChArch = null;
          try {
            const uad = navigator.userAgentData;
            if (uad) {
              uaChPlatform = uad.platform ?? null;
              const high = await uad.getHighEntropyValues(['architecture']);
              uaChArch = high && high.architecture ? high.architecture : null;
            }
          } catch (e) { /* UA-CH 不可用就留 null，交给 verify 如实标记 */ }
          // Worker 内环境单独实测（2026-12-05 审查）：风控会拿 Worker 里的核数/语言/时区/显卡
          // 与主线程比对，以前完全没验——Worker 泄漏宿主值时界面照样显示全部已验证。
          let worker = null;
          try {
            worker = await new Promise(resolve => {
              let w = null, settled = false;
              const finish = v => { if (settled) return; settled = true; if (w) { try { w.terminate() } catch (e) {} } resolve(v) };
              const src = "self.onmessage=function(){var n=self.navigator,r=null,uad=null,brands=null;try{var c=new OffscreenCanvas(64,64),g=c.getContext('webgl');if(g){var e=g.getExtension('WEBGL_debug_renderer_info');r=e?g.getParameter(e.UNMASKED_RENDERER_WEBGL):null}}catch(x){}try{uad=n.userAgentData||null;brands=uad&&Array.isArray(uad.brands)?uad.brands.map(function(b){return String(b&&b.brand||'')+'/'+String(b&&b.version||'')}).join(','):null}catch(x){}self.postMessage({hardwareConcurrency:n.hardwareConcurrency,language:n.language,timezone:Intl.DateTimeFormat().resolvedOptions().timeZone,webglRenderer:r,uaChPlatform:uad?uad.platform:null,uaChBrands:brands})}";
              try {
                w = new Worker(URL.createObjectURL(new Blob([src], { type: 'text/javascript' })));
              } catch (e) { finish({ unavailable: 'blocked' }); return }
              w.onmessage = ev => finish(ev.data);
              w.onerror = () => finish({ unavailable: 'blocked' });
              setTimeout(() => finish({ unavailable: 'timeout' }), 1500);
              w.postMessage('go');
            });
          } catch (e) { worker = null }
          return {
            worker,
            userAgent: navigator.userAgent,
            language: navigator.language,
            languages: (navigator.languages || []).join(','),
            platform: navigator.platform,
            deviceMemory: typeof navigator.deviceMemory === 'number' ? navigator.deviceMemory : null,
            uaChPlatform, uaChArch,
            timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
            screen: screen.width + 'x' + screen.height,
            outerWidth: window.outerWidth,
            outerHeight: window.outerHeight,
            innerWidth: window.innerWidth,
            innerHeight: window.innerHeight,
            colorDepth: screen.colorDepth,
            hardwareConcurrency: navigator.hardwareConcurrency,
            webglVendor: wv, webglRenderer: wr
          };
        } catch (e) { return null }
      })()`, true),
        timeout
      ])
      if (result === 'timeout') {
        sawTimeout = true
        logMain('warn', `[fingerprint] 实测超时（4s）：store=${storeId}`)
        continue
      }
      if (result) return { state: 'ok', values: result as Record<string, any> }
      logMain('warn', `[fingerprint] 实测脚本在页面里抛错：store=${storeId}`)
      continue
    } catch (error) {
      sawException = true
      logMain('warn', `[fingerprint] 实测执行失败 store=${storeId}: ${String((error as Error)?.message || error).slice(0, 160)}`)
      continue
    }
  }
  // 有标签但都没测成时保留真实原因；如果两类都发生，超时通常是页面未就绪的主因。
  return { state: m.size > 0 ? (sawTimeout ? 'timeout' : sawException ? 'exception' : 'exception') : 'no-tab', values: null }
}

/**
 * 逐字段 实际值/期望值/已验证|未验证（§6.6；无法验证如实标 unverified，不伪造）
 */
export async function verifyStoreFingerprint(storeId: string): Promise<ProfileVerifyItem[]> {
  const db = getDatabase()
  const p = db.prepare(`
    SELECT user_agent, language, timezone, screen_width, screen_height,
           color_depth, hardware_concurrency, webgl_vendor, webgl_renderer
    FROM browser_profiles WHERE store_id = ?
  `).get(storeId) as any
  if (!p) throw new Error('PROFILE_NOT_FOUND')

  const collected = await collectActualValues(storeId)
  const actual = collected.values
  const item = (field: string, expected: any, actualVal: any): ProfileVerifyItem => ({
    field, expected, actual: actualVal ?? null,
    state: (actualVal != null && String(actualVal) === String(expected)) ? 'verified' : 'unverified'
  })

  // 取不到实测值时先把原因如实摆出来：界面不该把"超时/没标签页"伪装成"逐项未验证"
  const items: ProfileVerifyItem[] = []
  if (collected.state !== 'ok') {
    items.push({
      field: '实测取值',
      expected: '打开店铺页面后实测',
      actual: collected.state === 'no-tab'
        ? '没有已注册的标签页'
        : collected.state === 'exception'
          ? '页面脚本执行失败（请重载页面后重试）'
          : '页面 4 秒内未响应（可能正在加载）',
      state: 'unverified'
    })
  }

  // 屏幕实际值会以当前窗口外框为下限（窗口不可能大于屏幕），期望值必须用同一口径，
  // 否则档案屏幕小于窗口时 verify 会永远显示未验证（2026-12-07 审查 P1）。
  const screenFloorWidth = Math.max(Number(p.screen_width) || 0, Number(actual?.outerWidth) || 0)
  const screenFloorHeight = Math.max(Number(p.screen_height) || 0, Number(actual?.outerHeight) || 0)

  items.push(
    item('userAgent', p.user_agent, actual?.userAgent),
    item('language', p.language, actual?.language),
    item('timezone', p.timezone, actual?.timezone),
    item('screen', `${screenFloorWidth}x${screenFloorHeight}`, actual?.screen),
    item('hardwareConcurrency', p.hardware_concurrency, actual?.hardwareConcurrency),
    // 2026-10-16 审查 P1：以下四项此前**完全没验**，而它们恰好是最容易互相矛盾的地方
    item('platform', platformFromUa(p.user_agent), actual?.platform),
    item('languages', acceptLanguages(p.language)?.join(',') ?? null, actual?.languages),
    item('deviceMemory', p.hardware_concurrency ? (p.hardware_concurrency >= 8 ? 8 : 4) : null, actual?.deviceMemory),
    // 期望值必须与注入脚本同源：`navigator.userAgentData.platform` 是 'Windows'，
    // 而 `navigator.platform` 是 'Win32' —— 真机验收抓到这两者被我错配在一起（恒 unverified）
    item('uaClientHints', parseUaClientHints(p.user_agent)?.platform ?? null, actual?.uaChPlatform)
  )
  if (actual?.screen && (screenFloorWidth !== Number(p.screen_width) || screenFloorHeight !== Number(p.screen_height))) {
    items.push({
      field: 'screenClamped',
      expected: '档案屏幕不小于当前窗口',
      actual: `档案 ${p.screen_width}x${p.screen_height}，窗口 ${actual.outerWidth}x${actual.outerHeight}；页面按 ${screenFloorWidth}x${screenFloorHeight} 上报，建议缩小窗口或改用更大的屏幕档案`,
      state: 'unverified'
    })
  }
  if (p.color_depth != null) items.push(item('colorDepth', p.color_depth, actual?.colorDepth))
  if (p.webgl_vendor) items.push(item('webglVendor', p.webgl_vendor, actual?.webglVendor))
  if (p.webgl_renderer) items.push(item('webglRenderer', p.webgl_renderer, actual?.webglRenderer))

  // Worker 内环境（2026-12-05 审查）：必须与主线程同值，否则风控一比对就露馅
  const worker = actual?.worker && typeof actual.worker === 'object' ? actual.worker as Record<string, unknown> : null
  if (collected.state === 'ok') {
    if (!worker || typeof worker.unavailable === 'string') {
      items.push({
        field: 'workerEnv', expected: '与页面一致',
        actual: worker?.unavailable === 'blocked'
          ? '该页面的安全策略不允许创建 Worker，Worker 内环境无法实测'
          : 'Worker 内环境未能实测（1.5 秒内未响应）',
        state: 'unverified'
      })
    } else {
      items.push(
        item('workerHardwareConcurrency', p.hardware_concurrency, worker.hardwareConcurrency),
        item('workerLanguage', p.language, worker.language),
        item('workerTimezone', p.timezone, worker.timezone),
        item('workerWebglRenderer', p.webgl_renderer, worker.webglRenderer)
      )
      // Worker 里的 UA-CH 也必须同源：只改 userAgent 不改 brands，等于把宿主浏览器
      // （Chromium/Electron 版本）暴露在 self.navigator.userAgentData 里（2026-12-05 真机实测）。
      const hints = parseUaClientHints(String(p.user_agent || ''))
      items.push(
        item('workerUaChPlatform', hints?.platform ?? null, worker.uaChPlatform),
        item('workerUaChBrands', hints ? hints.brands.map(brand => `${brand.brand}/${brand.version}`).join(',') : null, worker.uaChBrands)
      )
    }
  }
  return items
}

/**
 * 店铺环境的随机生成（渲染层，2026-12-01）。
 *
 * 只随机“设备指纹”字段：UA 的 Chrome 主版本跟随当前引擎、屏幕/核数/显卡从真实机型池里取。
 * 语言/时区不随机：它们必须和代理出口的地理位置一致，乱变会制造新的矛盾。
 * 代理绑定、语言、时区由调用方保留。
 */
import type { StoreEnvironmentDraft } from './store-environment'

const SCREEN_POOL = [
  { width: 1920, height: 1080 },
  { width: 1536, height: 864 },
  { width: 1600, height: 900 },
  { width: 2560, height: 1440 },
  { width: 1366, height: 768 },
  { width: 1440, height: 900 },
  { width: 1920, height: 1200 },
  { width: 1680, height: 1050 },
  { width: 2560, height: 1600 },
  { width: 2048, height: 1152 },
  { width: 1600, height: 1024 },
  { width: 1440, height: 960 },
  { width: 1728, height: 1080 }
] as const

const CORE_POOL = [2, 4, 6, 8, 10, 12, 16, 20, 24, 32] as const

const GPU_POOL = [
  { vendor: 'Google Inc. (NVIDIA)', renderer: 'ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 Direct3D11 vs_5_0 ps_5_0, D3D11)' },
  { vendor: 'Google Inc. (NVIDIA)', renderer: 'ANGLE (NVIDIA, NVIDIA GeForce GTX 1660 SUPER Direct3D11 vs_5_0 ps_5_0, D3D11)' },
  { vendor: 'Google Inc. (Intel)', renderer: 'ANGLE (Intel, Intel(R) UHD Graphics 630 Direct3D11 vs_5_0 ps_5_0, D3D11)' },
  { vendor: 'Google Inc. (Intel)', renderer: 'ANGLE (Intel, Intel(R) Iris(R) Xe Graphics Direct3D11 vs_5_0 ps_5_0, D3D11)' },
  { vendor: 'Google Inc. (AMD)', renderer: 'ANGLE (AMD, AMD Radeon RX 6600 Direct3D11 vs_5_0 ps_5_0, D3D11)' },
  { vendor: 'Google Inc. (AMD)', renderer: 'ANGLE (AMD, AMD Radeon(TM) Graphics Direct3D11 vs_5_0 ps_5_0, D3D11)' }
] as const

function randomInt(max: number): number {
  try {
    const values = new Uint32Array(1)
    crypto.getRandomValues(values)
    return values[0] % max
  } catch {
    return Math.floor(Math.random() * max)
  }
}

function chromeVersionFromRuntime(): string {
  try {
    const match = String(navigator.userAgent || '').match(/Chrome\/(\d+)\.(\d+)\.(\d+)\.(\d+)/)
    if (match) {
      // 同一引擎主版本下微调 build/patch：真实不同机器安装的 Chrome 小版本本来就会不同，
      // 但不跨主版本，避免与引擎特性、UA-CH 主版本自相矛盾。
      const major = match[1]
      const build = Math.max(0, Number(match[3]) + randomInt(41) - 20)
      const patch = Math.max(0, Number(match[4]) + randomInt(21) - 10)
      return `${major}.0.${build}.${patch}`
    }
  } catch { /* ignore */ }
  return '124.0.6367.243'
}

export function randomStoreEnvironment(current: StoreEnvironmentDraft): StoreEnvironmentDraft {
  const screen = SCREEN_POOL[randomInt(SCREEN_POOL.length)]
  const cores = CORE_POOL[randomInt(CORE_POOL.length)]
  const gpu = GPU_POOL[randomInt(GPU_POOL.length)]
  const version = chromeVersionFromRuntime()
  return {
    ...current,
    userAgent: `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${version} Safari/537.36`,
    screenWidth: String(screen.width),
    screenHeight: String(screen.height),
    colorDepth: '24',
    hardwareConcurrency: String(cores),
    webglVendor: gpu.vendor,
    webglRenderer: gpu.renderer
  }
}

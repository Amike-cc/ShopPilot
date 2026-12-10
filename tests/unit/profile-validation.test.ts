import { describe, expect, it } from 'vitest'
import { isValidLanguageTag, isValidProfileUserAgent, profilePatchProblem } from '../../apps/desktop/src/main/stores/profile-validation'

const CHROME_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.0.0 Safari/537.36'

describe('环境配置主进程校验（2026-12-07 审查 P2）', () => {
  it('接受桌面 Chrome，拒绝 Edge/Opera/iOS Chrome（UA-CH brands 会对不上）', () => {
    expect(isValidProfileUserAgent(CHROME_UA)).toBe(true)
    expect(isValidProfileUserAgent(CHROME_UA.replace('Chrome/152.0.0.0', 'Edg/152.0.0.0'))).toBe(false)
    expect(isValidProfileUserAgent(CHROME_UA.replace('Chrome/152.0.0.0', 'OPR/120.0.0.0'))).toBe(false)
    expect(isValidProfileUserAgent(CHROME_UA.replace('Chrome/152.0.0.0', 'CriOS/152.0.0.0'))).toBe(false)
    expect(isValidProfileUserAgent('not a ua')).toBe(false)
    // Chromium 派生浏览器：UA 里同样有 Chrome/ 与 Safari/，但 brands 不是 Google Chrome
    for (const brand of ['Vivaldi', 'YaBrowser', 'SamsungBrowser', 'UCBrowser', 'Whale', 'Electron', 'DuckDuckGo', 'Qwant', 'Maxthon']) {
      expect(isValidProfileUserAgent(CHROME_UA + ' ' + brand + '/1.0')).toBe(false)
    }
  })

  it('语言只接受 BCP-47 形态，逗号/空格/中文都拒绝', () => {
    expect(isValidLanguageTag('zh-CN')).toBe(true)
    expect(isValidLanguageTag('en-US')).toBe(true)
    expect(isValidLanguageTag('zh-Hans-CN')).toBe(true)
    expect(isValidLanguageTag('zh-CN,en-US')).toBe(false)
    expect(isValidLanguageTag('中文')).toBe(false)
    expect(isValidLanguageTag('')).toBe(false)
  })

  it('数字字段在主进程也拦越界/NaN（表单可被绕过）', () => {
    expect(profilePatchProblem({ screenWidth: 1920, screenHeight: 1080 })).toBeNull()
    expect(profilePatchProblem({ screenWidth: -1 })).toContain('屏幕宽度')
    expect(profilePatchProblem({ screenHeight: 1.5 })).toContain('屏幕高度')
    expect(profilePatchProblem({ hardwareConcurrency: 0 })).toContain('CPU 核数')
    expect(profilePatchProblem({ colorDepth: 64 })).toBeNull()
    expect(profilePatchProblem({ colorDepth: 65 })).toContain('颜色深度')
  })

  it('WebGL 字符串不接受空值/控制字符/超长', () => {
    expect(profilePatchProblem({ webglVendor: 'Google Inc. (NVIDIA)' })).toBeNull()
    expect(profilePatchProblem({ webglVendor: '' })).toContain('WebGL Vendor')
    expect(profilePatchProblem({ webglRenderer: 'x'.repeat(513) })).toContain('WebGL Renderer')
    expect(profilePatchProblem({ webglRenderer: 'bad\u0000value' })).toContain('WebGL Renderer')
  })
})

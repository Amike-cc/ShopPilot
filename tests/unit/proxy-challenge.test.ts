import { describe, expect, it } from 'vitest'
import { isProxyAuthChallenge } from '../../apps/desktop/src/main/browser/proxy-challenge'

describe('认证挑战：代理 407 vs 站点 Basic（2026-12-07 审查 P1）', () => {
  it('authInfo.isProxy=true 是代理挑战', () => {
    expect(isProxyAuthChallenge({ isProxy: true })).toBe(true)
  })

  it('authInfo.isProxy=false 时，响应头带 Proxy-Authenticate 也绝不能当代理挑战', () => {
    // 普通站点可以返回这个头；旧实现据此把代理账号密码作为 Origin 凭据发给该站点
    expect(isProxyAuthChallenge({
      isProxy: false,
      responseHeaders: { 'Proxy-Authenticate': ['Basic realm="x"'] }
    })).toBe(false)
  })

  it('拿不到 isProxy 的旧 Electron 才回退到响应头判断', () => {
    expect(isProxyAuthChallenge({
      responseHeaders: { 'proxy-authenticate': ['Basic realm="proxy"'] }
    })).toBe(true)
    expect(isProxyAuthChallenge({ responseHeaders: {} })).toBe(false)
    expect(isProxyAuthChallenge(undefined)).toBe(false)
  })

  it('响应头名大小写不敏感', () => {
    expect(isProxyAuthChallenge({ responseHeaders: { 'PROXY-AUTHENTICATE': ['Basic'] } })).toBe(true)
  })
})

/**
 * 认证挑战类型判定（纯函数，便于单测）。
 *
 * Electron 的 `authInfo.isProxy` 是权威三态：
 *   true  → 代理 407；
 *   false → 站点自身的 HTTP Basic，不是代理；
 *   undefined → 旧版本/拿不到，才允许回退到响应头启发式。
 *
 * 不能只看 `Proxy-Authenticate` 响应头：普通站点也能返回这个头，若据此注入绑定代理的
 * 用户名/密码，Chromium 会把它们当作该站点的 Origin 凭据发送并缓存（2026-12-07 审查 P1）。
 */
export interface AuthChallengeDetails {
  isProxy?: boolean
  responseHeaders?: Record<string, string[]>
}

export function isProxyAuthChallenge(details: AuthChallengeDetails | null | undefined): boolean {
  if (!details) return false
  if (details.isProxy === true) return true
  if (details.isProxy === false) return false
  const headers = details.responseHeaders || {}
  return Object.keys(headers).some(key => key.toLowerCase() === 'proxy-authenticate')
}

/**
 * 代理凭据作用域（2026-11-09 审查）。
 *
 * 已保存代理的账号密码只能用于**同一 type/host/port** 的探测；
 * 只凭一个 proxyId 就把凭据解密并发往任意 host，是凭据外发通道。
 */
export interface ProxyEndpointLike {
  type: string
  host: string
  port: number
}

/** 主机名/IP 的比较口径：去空白（含方括号内空白）与 IPv6 方括号、大小写不敏感。 */
export function normalizeProxyEndpointHost(host: string | null | undefined): string {
  // 末尾再 trim 一次：历史手输数据可能是 "[ ::1 ]"，去掉首尾方括号后还留着内部空白，
  // 不收敛就会把同一台机器判成两个出口（2026-12-08 审查补充）。
  return String(host || '').trim().replace(/^\[/, '').replace(/\]$/, '').trim().toLowerCase()
}

export function sameProxyEndpoint(stored: ProxyEndpointLike | null | undefined, draft: ProxyEndpointLike): boolean {
  return !!stored &&
    stored.type === draft.type &&
    normalizeProxyEndpointHost(stored.host) === normalizeProxyEndpointHost(draft.host) &&
    stored.port === draft.port
}

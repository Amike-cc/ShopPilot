/**
 * 代理主机名/IP 的校验与 URL 格式化。
 *
 * Chromium 的 `proxyRules` 要求 IPv6 字面量带方括号（`socks5://[2001:db8::1]:1080`）；
 * Node 的 `net.connect({host})` 却接受裸 IPv6。旧实现两边直接拼字符串，导致
 * IPv6 代理体检通过、绑定成功，但打开店铺时 `setProxy` 才失败（2026-12-07 审查 P1）。
 */
import { isIP } from 'node:net'

/** 去掉用户可能粘贴进来的方括号与空白。 */
export function normalizeProxyHost(host: string | null | undefined): string {
  return String(host || '').trim().replace(/^\[/, '').replace(/\]$/, '')
}

/** 主机名或 IPv4/IPv6 字面量；拒绝协议前缀、路径、空白与明显的注入字符。 */
export function isValidProxyHost(host: string | null | undefined): boolean {
  const value = normalizeProxyHost(host)
  if (!value || value.length > 255) return false
  if (isIP(value) !== 0) return true
  if (!/^[A-Za-z0-9.-]+$/.test(value)) return false
  return value.split('.').every(label =>
    label.length >= 1 && label.length <= 63 && !label.startsWith('-') && !label.endsWith('-')
  )
}

/** 拼进 `proxyRules` 时使用：IPv6 必须加方括号。 */
export function formatProxyHost(host: string | null | undefined): string {
  const value = normalizeProxyHost(host)
  return isIP(value) === 6 ? `[${value}]` : value
}

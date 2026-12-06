import { describe, expect, it } from 'vitest'
import { formatProxyHost, isValidProxyHost, normalizeProxyHost } from '../../apps/desktop/src/main/browser/proxy-host'

describe('代理主机校验与 IPv6 格式化（2026-12-07 审查 P1）', () => {
  it('接受域名、IPv4、IPv6（带不带方括号都归一）', () => {
    expect(isValidProxyHost('proxy.example.com')).toBe(true)
    expect(isValidProxyHost('127.0.0.1')).toBe(true)
    expect(isValidProxyHost('2001:db8::1')).toBe(true)
    expect(isValidProxyHost('[2001:db8::1]')).toBe(true)
    expect(normalizeProxyHost('[2001:db8::1]')).toBe('2001:db8::1')
  })

  it('拒绝协议前缀、路径、空白、非法标签', () => {
    expect(isValidProxyHost('http://proxy.example.com')).toBe(false)
    expect(isValidProxyHost('proxy.example.com/path')).toBe(false)
    expect(isValidProxyHost('proxy example.com')).toBe(false)
    expect(isValidProxyHost('-bad.example.com')).toBe(false)
    expect(isValidProxyHost('')).toBe(false)
  })

  it('IPv6 进 proxyRules 必须加方括号；IPv4/域名保持原样', () => {
    expect(formatProxyHost('2001:db8::1')).toBe('[2001:db8::1]')
    expect(formatProxyHost('[2001:db8::1]')).toBe('[2001:db8::1]')
    expect(formatProxyHost('127.0.0.1')).toBe('127.0.0.1')
    expect(formatProxyHost('proxy.example.com')).toBe('proxy.example.com')
  })
})

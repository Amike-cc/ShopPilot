import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { normalizeProxyEndpointHost, sameProxyEndpoint } from '@shared/proxy-scope'

describe('代理凭据作用域', () => {
  const stored = { type: 'socks5', host: 'proxy.example.com', port: 1080 }

  it('同一 type/host/port 才允许复用已存凭据', () => {
    expect(sameProxyEndpoint(stored, { ...stored })).toBe(true)
  })

  it('只改 host / port / type 任一字段都视为另一个端点', () => {
    expect(sameProxyEndpoint(stored, { ...stored, host: 'evil.example.com' })).toBe(false)
    expect(sameProxyEndpoint(stored, { ...stored, port: 1081 })).toBe(false)
    expect(sameProxyEndpoint(stored, { ...stored, type: 'http' })).toBe(false)
  })

  it('没有已存代理时永不复用', () => {
    expect(sameProxyEndpoint(null, stored)).toBe(false)
    expect(sameProxyEndpoint(undefined, stored)).toBe(false)
  })

  it('host 比较口径统一：大小写/空白/IPv6 方括号不产生假阴性', () => {
    expect(sameProxyEndpoint(
      { type: 'socks5', host: '[2001:db8::1]', port: 1080 },
      { type: 'socks5', host: ' 2001:DB8::1 ', port: 1080 }
    )).toBe(true)
    expect(sameProxyEndpoint(
      { type: 'http', host: 'Proxy.Example.com', port: 8080 },
      { type: 'http', host: 'proxy.example.com', port: 8080 }
    )).toBe(true)
    // 历史脏数据：[ ::1 ]（方括号内有空白）也要归一化到同一口径
    expect(normalizeProxyEndpointHost('[ ::1 ]')).toBe('::1')
    expect(sameProxyEndpoint(
      { type: 'socks5', host: '[ ::1 ]', port: 1080 },
      { type: 'socks5', host: '::1', port: 1080 }
    )).toBe(true)
    // 归一化不能把不同主机合并
    expect(sameProxyEndpoint(
      { type: 'socks5', host: '[2001:db8::1]', port: 1080 },
      { type: 'socks5', host: '2001:db8::2', port: 1080 }
    )).toBe(false)
  })

  it('三处 host 比较口径必须一致：换出口判定 / 凭据复用 / 出口冲突（2026-12-08 修复）', () => {
    // 回归：updateProxy 的"是否换出口"曾用 normalizeProxyHost（不忽略大小写），
    // 而冲突检查与凭据复用用 normalizeProxyEndpointHost（忽略大小写）。
    // 同一个 host 因此被判出两种结论：既被当成"换了出口"（清空已存凭据），
    // 又被当成"同一出口"（若已绑定店铺，更新会被当成与该店铺冲突而直接拒绝）。
    const source = readFileSync('apps/desktop/src/main/browser/proxy-manager.ts', 'utf8').replace(/\r\n/g, '\n')
    const update = source.match(/export async function updateProxy[\s\S]*?\n\}/)
    expect(update).toBeTruthy()
    // 换出口判定必须用统一口径，且两侧都归一化（不能只归一化一边）
    expect(update![0]).toContain('normalizeProxyEndpointHost(merged.host) !== normalizeProxyEndpointHost(existing.host)')
    expect(update![0]).not.toContain('merged.host !== normalizeProxyHost(existing.host)')
    // 归一化口径统一后，大小写不同不再算"换出口"（DNS 大小写不敏感）
    const stored = { type: 'http', host: 'Proxy.Example.com', port: 8080 }
    const draft = { type: 'http', host: 'proxy.example.com', port: 8080 }
    expect(sameProxyEndpoint(stored, draft)).toBe(true)
    expect(normalizeProxyEndpointHost(stored.host)).toBe(normalizeProxyEndpointHost(draft.host))
    // 端口或协议不同仍然是换出口（凭据不能顺带搬过去）
    expect(sameProxyEndpoint(stored, { ...draft, port: 8081 })).toBe(false)
    expect(sameProxyEndpoint(stored, { ...draft, type: 'socks5' })).toBe(false)
  })
})

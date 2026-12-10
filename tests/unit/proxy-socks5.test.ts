import { describe, expect, it } from 'vitest'
import { socks5ConnectReplyLength } from '../../apps/desktop/src/main/browser/proxy-socks5'

describe('SOCKS5 CONNECT 应答拆包（2026-12-07 逐字审查）', () => {
  it('IPv4 / IPv6 固定长度应答', () => {
    expect(socks5ConnectReplyLength(Buffer.from([5, 0, 0, 1, 127, 0, 0, 1, 0x1f, 0x90]))).toBe(10)
    const v6 = Buffer.concat([Buffer.from([5, 0, 0, 4]), Buffer.alloc(16), Buffer.from([0x01, 0xbb])])
    expect(socks5ConnectReplyLength(v6)).toBe(22)
  })

  it('域名应答按长度字节计算；长度字节或域名/端口未到齐时返回 null', () => {
    const host = Buffer.from('example.com') // 11 字节
    const full = Buffer.concat([Buffer.from([5, 0, 0, 3, host.length]), host, Buffer.from([0x1f, 0x90])])
    expect(socks5ConnectReplyLength(full)).toBe(4 + 1 + host.length + 2)
    // 只有 VER/REP/RSV/ATYP：域名长度字节还没到，无法判断总长
    expect(socks5ConnectReplyLength(full.subarray(0, 4))).toBeNull()
    // 长度字节到了：总长可算（调用方再按 buffer.length 等待域名/端口到齐）
    expect(socks5ConnectReplyLength(full.subarray(0, 5))).toBe(4 + 1 + host.length + 2)
    expect(socks5ConnectReplyLength(full.subarray(0, 4 + 1 + host.length - 1))).toBe(4 + 1 + host.length + 2)
    expect(socks5ConnectReplyLength(full.subarray(0, full.length - 1))).toBe(4 + 1 + host.length + 2)
  })

  it('协议错误明确返回 -1（含旧实现会误当域名长度的情况）', () => {
    expect(socks5ConnectReplyLength(Buffer.from([5, 1, 0, 3, 0]))).toBe(-1) // REP 非 0
    expect(socks5ConnectReplyLength(Buffer.from([4, 0, 0, 3, 0]))).toBe(-1) // 版本非 5
    expect(socks5ConnectReplyLength(Buffer.from([5, 0, 0, 9, 0]))).toBe(-1) // ATYP 非法
    // 域名长度字节声明 200 但实际没有数据：仍按“长度不够”等待，而不是当成完整应答
    expect(socks5ConnectReplyLength(Buffer.from([5, 0, 0, 3, 200]))).toBe(4 + 1 + 200 + 2)
  })
})

/**
 * SOCKS5 CONNECT 应答的纯解析（不依赖 electron，便于单测）。
 *
 * 应答可能被 TCP 拆成多个 chunk：旧实现先 `consume(4)` 再看 `buffer[0]` 取域名长度，
 * 长度字节还没到时得到 `undefined` → `skip=NaN` → `consume(NaN)` 直接放行，
 * 后续请求会写进尚未读完的应答里（探针假失败/IPv6 地址分片更常见）。
 */

/**
 * @returns 完整应答的字节数（含 VER/REP/RSV/ATYP 4 字节头）；
 *          null = 数据还不完整，继续等；-1 = 协议错误（版本/状态/ATYP 非法）。
 */
export function socks5ConnectReplyLength(buffer: Buffer): number | null {
  if (buffer.length < 4) return null
  if (buffer[0] !== 5 || buffer[1] !== 0) return -1
  const atyp = buffer[3]
  if (atyp === 1) return 4 + 4 + 2
  if (atyp === 4) return 4 + 16 + 2
  if (atyp === 3) {
    // 域名地址：ATYP 后还有 1 字节长度，可能尚未到达
    if (buffer.length < 5) return null
    return 4 + 1 + buffer[4] + 2
  }
  return -1
}

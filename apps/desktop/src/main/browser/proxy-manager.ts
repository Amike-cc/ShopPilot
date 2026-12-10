/**
 * 代理管理器 - §5.3 / §5.3.1 / §5.4 / §6.3
 * 凭据经 safeStorage 加密保管（credential-store），表内只存引用。
 */

import { randomBytes } from 'crypto'
import { connect, Socket } from 'net'
import { request as httpRequest } from 'http'
import { connect as tlsConnect, TLSSocket } from 'tls'
import { URL } from 'url'
import { getDatabase } from '../db/database'
import { saveProxyCredentials, deleteProxyCredentials, credentialRefs, getProxyCredentials } from '../services/credential-store'
import { reconfigureProxy } from '../browser/session-manager'
import { writeAudit } from '../services/audit-logger'
import { acceptanceHooksEnabled } from '../services/acceptance-gate'
import { normalizeProxyEndpointHost, sameProxyEndpoint } from '@shared/proxy-scope'
import { isValidProxyHost, normalizeProxyHost } from './proxy-host'
import { socks5ConnectReplyLength } from './proxy-socks5'

export type ProxyType = 'http' | 'https' | 'socks5'

export interface ProxyDraft {
  type: ProxyType
  host: string
  port: number
  label?: string
  tags?: string[]
  expiresAt?: number | null
}

export interface ProxyRecord {
  id: string
  type: string
  host: string
  port: number
  label: string | null
  tags: string[]
  expiresAt: number | null
  status: string
  lastIp: string | null
  lastLatencyMs: number | null
  lastCheckedAt: number | null
  hasCredential: boolean
  createdAt: number
  updatedAt: number
}

function generateProxyId(): string {
  return `proxy_${randomBytes(12).toString('hex')}`
}

function mapProxyRow(r: any): ProxyRecord {
  let tags: string[] = []
  try { tags = JSON.parse(r.tags_json || '[]') } catch { tags = [] }
  return {
    id: r.id, type: r.type, host: r.host, port: r.port,
    label: r.label ?? null, tags, expiresAt: r.expires_at ?? null,
    status: r.status, lastIp: r.last_ip ?? null,
    lastLatencyMs: r.last_latency_ms ?? null, lastCheckedAt: r.last_checked_at ?? null,
    hasCredential: !!(r.username_ref || r.password_ref),
    createdAt: r.created_at, updatedAt: r.updated_at
  }
}

/** 校验代理草稿合法性 */
function assertValidDraft(draft: ProxyDraft): void {
  if (!draft || !draft.host) throw new Error('PROXY_INVALID')
  if (!['http', 'https', 'socks5'].includes(draft.type)) throw new Error('PROXY_INVALID')
  if (!Number.isInteger(draft.port) || draft.port < 1 || draft.port > 65535) throw new Error('PROXY_INVALID')
  if (!isValidProxyHost(draft.host)) throw new Error('PROXY_INVALID')
}

function assertCredentialField(value: string | null | undefined): void {
  if (value == null) return
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i)
    if (code < 0x20 || code === 0x7f) throw new Error('PROXY_INVALID')
  }
  if (Buffer.byteLength(value, 'utf8') > 255) throw new Error('PROXY_INVALID')
}

export function createProxy(draft: ProxyDraft, username?: string, password?: string): ProxyRecord {
  assertValidDraft(draft)
  const db = getDatabase()
  const id = generateProxyId()
  const refs = credentialRefs(id)
  const now = Date.now()

  const hasUser = username !== undefined && username !== null && username !== ''
  const hasPass = password !== undefined && password !== null && password !== ''
  assertCredentialField(username)
  assertCredentialField(password)
  const insert = db.prepare(`
    INSERT INTO proxies (id, type, host, port, username_ref, password_ref, label, tags_json,
      expires_at, status, last_ip, last_latency_ms, last_checked_at, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'unchecked', NULL, NULL, NULL, ?, ?)
  `)
  db.transaction(() => {
    if (hasUser || hasPass) saveProxyCredentials(id, username ?? null, password ?? null)
    insert.run(
      id, draft.type, normalizeProxyHost(draft.host), draft.port,
      (hasUser || hasPass) ? refs.usernameRef : null,
      (hasUser || hasPass) ? refs.passwordRef : null,
      draft.label ?? null, JSON.stringify(draft.tags || []),
      draft.expiresAt ?? null, now, now
    )
  })()

  writeAudit('proxy.create', 'success')
  return getProxy(id)!
}

/** 批量导入与单条创建使用同一事务，任一条失败都不留下半批数据。 */
export function createProxiesBatch(items: Array<{ draft: ProxyDraft; username?: string; password?: string }>): ProxyRecord[] {
  if (items.length > 200) throw new Error('PROXY_BATCH_TOO_LARGE')
  const db = getDatabase()
  const createdIds: string[] = []
  db.transaction(() => {
    for (const item of items) {
      assertValidDraft(item.draft)
      assertCredentialField(item.username)
      assertCredentialField(item.password)
      const id = generateProxyId()
      const refs = credentialRefs(id)
      const now = Date.now()
      const hasCredentials = !!((item.username ?? '') || (item.password ?? ''))
      if (hasCredentials) saveProxyCredentials(id, item.username ?? null, item.password ?? null)
      db.prepare(`INSERT INTO proxies (id, type, host, port, username_ref, password_ref, label, tags_json, expires_at, status, last_ip, last_latency_ms, last_checked_at, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'unchecked', NULL, NULL, NULL, ?, ?)`)
        .run(id, item.draft.type, normalizeProxyHost(item.draft.host), item.draft.port, hasCredentials ? refs.usernameRef : null, hasCredentials ? refs.passwordRef : null,
          item.draft.label ?? null, JSON.stringify(item.draft.tags || []), item.draft.expiresAt ?? null, now, now)
      createdIds.push(id)
    }
  })()
  createdIds.forEach(() => writeAudit('proxy.create', 'success'))
  return createdIds.map(id => getProxy(id)!).filter(Boolean)
}

export function getProxy(proxyId: string): ProxyRecord | null {
  const r = getDatabase().prepare('SELECT * FROM proxies WHERE id = ?').get(proxyId)
  return r ? mapProxyRow(r) : null
}

export function listProxies(): ProxyRecord[] {
  return (getDatabase().prepare('SELECT * FROM proxies ORDER BY created_at DESC').all() as any[]).map(mapProxyRow)
}

export async function updateProxy(
  proxyId: string,
  patch: Partial<ProxyDraft> & { username?: string; password?: string }
): Promise<ProxyRecord> {
  const db = getDatabase()
  const existing = getProxy(proxyId)
  if (!existing) throw new Error('PROXY_NOT_FOUND')
  const previousRow = db.prepare('SELECT * FROM proxies WHERE id = ?').get(proxyId) as any
  const previousCredentials = getProxyCredentials(proxyId)

  const merged: ProxyDraft = {
    type: (patch.type ?? existing.type) as ProxyType,
    host: normalizeProxyHost(patch.host ?? existing.host),
    port: patch.port ?? existing.port,
    label: patch.label !== undefined ? patch.label : existing.label ?? undefined,
    tags: patch.tags ?? existing.tags,
    expiresAt: patch.expiresAt !== undefined ? patch.expiresAt : existing.expiresAt
  }
  assertValidDraft(merged)
  assertCredentialField(patch.username)
  assertCredentialField(patch.password)

  const sets: string[] = ['type = ?', 'host = ?', 'port = ?', 'label = ?', 'tags_json = ?', 'expires_at = ?', 'updated_at = ?']
  const vals: any[] = [merged.type, merged.host, merged.port, merged.label ?? null, JSON.stringify(merged.tags || []), merged.expiresAt ?? null, Date.now()]

  /**
   * 改地址必须同时换凭据（2026-11-09 审查）。
   *
   * 旧行为允许只改 host/port 而保留原账号密码：一次 `proxy:update` 就能把旧凭据
   * "搬"到新主机，后续 407 自动注入时发给新主机。这里在地址变化时强制清空旧凭据，
   * 只保留本次 patch 里显式提供的那一半（另一半为空，不会把旧密码带过去）。
   */
  // 比较口径必须与同文件的出口冲突检查（findProxyEndpointConflict）和
  // @shared/proxy-scope 的 sameProxyEndpoint **完全一致**（统一用 normalizeProxyEndpointHost）。
  //
  // 旧实现用 normalizeProxyHost（不忽略大小写），而那两处忽略大小写，于是同一个 host
  // 会被判出两种结论：这里判"换了出口"→清掉已保存的代理凭据；冲突检查又判"同一出口"
  // → 若该代理已绑定给某店铺，更新会被当成与该店铺冲突而直接拒绝。
  // 触发路径：库里存的是用户手输的大小写（如 Proxy.Example.com），表单里改成
  // proxy.example.com —— DNS 大小写不敏感，明明是同一台机器（2026-12-08 修复）。
  //
  // existing.host 还可能是旧版本存下的带方括号 IPv6；normalizeProxyEndpointHost
  // 同时去空白/方括号并忽略大小写，这两种历史数据都能正确识别为"未换出口"。
  const endpointChanged = merged.type !== existing.type
    || normalizeProxyEndpointHost(merged.host) !== normalizeProxyEndpointHost(existing.host)
    || merged.port !== existing.port
  if (endpointChanged) {
    // 修改出口同样受严格隔离约束：A 绑 h:443 时，把 B 的代理记录改成 h:443 也必须拒绝。
    const conflict = findProxyEndpointConflict(merged.host, merged.port, { excludeProxyId: proxyId })
    if (conflict) {
      throw new Error(`PROXY_BOUND_TO_OTHER_STORE: ${proxyConflictMessage(conflict)}`)
    }
  }
  const clearStoredCredentials = endpointChanged && existing.hasCredential
  if (patch.username !== undefined || patch.password !== undefined || clearStoredCredentials) {
    // 部分更新不能把未传入的另一半凭据清空（地址未变时）；地址变了则旧的那一半必须置空，
    // 否则 ref 仍指向已删除的凭据键，列表还会显示「含凭据」。
    const refs = credentialRefs(proxyId)
    sets.push('username_ref = ?', 'password_ref = ?')
    vals.push(
      patch.username !== undefined ? refs.usernameRef : (clearStoredCredentials ? null : refs.usernameRef),
      patch.password !== undefined ? refs.passwordRef : (clearStoredCredentials ? null : refs.passwordRef)
    )
  }

  vals.push(proxyId)
  db.transaction(() => {
    db.prepare(`UPDATE proxies SET ${sets.join(', ')} WHERE id = ?`).run(...vals)
    if (clearStoredCredentials) deleteProxyCredentials(proxyId)
    if (patch.username !== undefined) saveProxyCredentials(proxyId, patch.username)
    if (patch.password !== undefined) saveProxyCredentials(proxyId, undefined, patch.password)
  })()
  // 活动店铺必须立即使用新地址/端口/凭据，不能等下一次打开浏览器。
  const boundStoreIds = (db.prepare('SELECT store_id FROM store_proxies WHERE proxy_id = ? AND mode = ?').all(proxyId, 'bound') as Array<{ store_id: string }>).map(row => row.store_id)
  try {
    await Promise.all(boundStoreIds.map(storeId => reconfigureProxy(storeId)))
  } catch (error) {
    db.transaction(() => {
      db.prepare(`UPDATE proxies SET type=?, host=?, port=?, username_ref=?, password_ref=?, label=?, tags_json=?, expires_at=?, status=?, last_ip=?, last_latency_ms=?, last_checked_at=?, created_at=?, updated_at=? WHERE id=?`)
        .run(previousRow.type, previousRow.host, previousRow.port, previousRow.username_ref, previousRow.password_ref, previousRow.label, previousRow.tags_json, previousRow.expires_at, previousRow.status, previousRow.last_ip, previousRow.last_latency_ms, previousRow.last_checked_at, previousRow.created_at, previousRow.updated_at, proxyId)
      deleteProxyCredentials(proxyId)
      if (previousCredentials) saveProxyCredentials(proxyId, previousCredentials.username, previousCredentials.password)
    })()
    await Promise.all(boundStoreIds.map(storeId => reconfigureProxy(storeId).catch(() => undefined)))
    throw error
  }
  writeAudit('proxy.update', 'success', {
    requestId: JSON.stringify({ proxyId, fields: Object.keys(patch).slice(0, 10), credentialsCleared: clearStoredCredentials })
  })
  return getProxy(proxyId)!
}

export async function deleteProxy(proxyId: string): Promise<{ deleted: boolean; unboundStores: number }> {
  const db = getDatabase()
  const previousRow = db.prepare('SELECT * FROM proxies WHERE id = ?').get(proxyId) as any
  if (!previousRow) return { deleted: false, unboundStores: 0 }
  const previousCredentials = getProxyCredentials(proxyId)
  const bindings = db.prepare('SELECT * FROM store_proxies WHERE proxy_id = ?').all(proxyId) as any[]
  const boundStoreIds = bindings.filter(row => row.mode === 'bound').map(row => row.store_id as string)

  db.transaction(() => {
    db.prepare('DELETE FROM proxies WHERE id = ?').run(proxyId)
    // 外键只会把 proxy_id 置 NULL，mode 仍是 bound；显式回落 direct，
    // 否则界面会继续显示“已绑定代理”而活动 Session 已直连。
    const unbind = db.prepare("UPDATE store_proxies SET mode = 'direct', updated_at = ? WHERE store_id = ? AND mode = 'bound' AND proxy_id IS NULL")
    const now = Date.now()
    for (const storeId of boundStoreIds) unbind.run(now, storeId)
    deleteProxyCredentials(proxyId)
  })()

  try {
    await Promise.all(boundStoreIds.map(storeId => reconfigureProxy(storeId)))
  } catch (error) {
    db.transaction(() => {
      db.prepare(`INSERT INTO proxies (id, type, host, port, username_ref, password_ref, label, tags_json, expires_at, status, last_ip, last_latency_ms, last_checked_at, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(previousRow.id, previousRow.type, previousRow.host, previousRow.port, previousRow.username_ref, previousRow.password_ref, previousRow.label, previousRow.tags_json, previousRow.expires_at, previousRow.status, previousRow.last_ip, previousRow.last_latency_ms, previousRow.last_checked_at, previousRow.created_at, previousRow.updated_at)
      for (const row of bindings) {
        db.prepare(`INSERT INTO store_proxies (store_id, proxy_id, mode, updated_at) VALUES (?, ?, ?, ?)
          ON CONFLICT(store_id) DO UPDATE SET proxy_id=excluded.proxy_id, mode=excluded.mode, updated_at=excluded.updated_at`)
          .run(row.store_id, row.proxy_id, row.mode, row.updated_at)
      }
      if (previousCredentials) saveProxyCredentials(proxyId, previousCredentials.username, previousCredentials.password)
    })()
    await Promise.all(boundStoreIds.map(storeId => reconfigureProxy(storeId).catch(() => undefined)))
    throw error
  }
  writeAudit('proxy.delete', 'success', { requestId: JSON.stringify({ proxyId, unboundStores: boundStoreIds.length }) })
  return { deleted: true, unboundStores: boundStoreIds.length }
}

export interface ProxyCheckResult {
  ok: boolean
  latencyMs: number | null
  httpStatus: number | null
  exitIp: string | null
  geoCountry: string | null
  errorCode: string | null
}

const DEFAULT_PROXY_ECHO_URL = 'https://api.ipify.org?format=json'
/** 体检响应体上限：恶意代理可用持续流绕过空闲超时，必须按总量截断。 */
const MAX_PROXY_BODY_BYTES = 256 * 1024
/** 握手应答缓冲上限（CONNECT 头 / SOCKS5 应答）：防止对端只发数据不给分隔符。 */
const MAX_PROXY_HANDSHAKE_BYTES = 64 * 1024

function proxyAuthHeader(credentials?: { username?: string; password?: string }): string | undefined {
  if (!credentials?.username) return undefined
  return `Basic ${Buffer.from(`${credentials.username}:${credentials.password || ''}`).toString('base64')}`
}

function assertSocks5Fields(credentials: { username?: string; password?: string } | undefined, host: string): void {
  if (Buffer.byteLength(host, 'utf8') > 255) throw new Error('PROXY_SOCKS5_INVALID')
  if (!credentials) return
  if (Buffer.byteLength(credentials.username || '', 'utf8') > 255 || Buffer.byteLength(credentials.password || '', 'utf8') > 255) {
    throw new Error('PROXY_SOCKS5_CREDENTIAL_TOO_LONG')
  }
}

function parseExitIp(body: string): string | null {
  try {
    const parsed = JSON.parse(body) as { ip?: unknown; address?: unknown }
    const candidate = String(parsed.ip ?? parsed.address ?? '').trim()
    return /^(?:\d{1,3}\.){3}\d{1,3}$|^[0-9a-f:]{3,45}$/i.test(candidate) ? candidate : null
  } catch {
    const match = /\b(?:\d{1,3}\.){3}\d{1,3}\b/.exec(body)
    return match?.[0] || null
  }
}

function requestOverConnectedSocket(socket: Socket | TLSSocket, target: URL, timeoutMs: number, connectedTls = false): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    let requestSocket: Socket | TLSSocket = socket
    let settled = false
    const finish = (error?: Error, result?: { status: number; body: string }) => {
      if (settled) return
      settled = true
      try { requestSocket.destroy() } catch { /* already closed */ }
      if (error) reject(error); else resolve(result!)
    }
    const start = (readySocket: Socket | TLSSocket): void => {
      requestSocket = readySocket
      const req = httpRequest({
        method: 'GET', host: target.hostname, port: target.port || (target.protocol === 'https:' ? 443 : 80),
        path: `${target.pathname || '/'}${target.search || ''}`,
        headers: { Host: target.host, Connection: 'close', Accept: 'application/json' },
        createConnection: () => readySocket,
        agent: false
      }, res => {
        const chunks: Buffer[] = []
        let received = 0
        res.on('data', chunk => {
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
          received += buf.length
          if (received > MAX_PROXY_BODY_BYTES) { req.destroy(new Error('PROXY_RESPONSE_TOO_LARGE')); return }
          chunks.push(buf)
        })
        res.on('end', () => finish(undefined, { status: res.statusCode || 0, body: Buffer.concat(chunks).toString('utf8').slice(0, 64 * 1024) }))
        res.on('error', error => finish(error))
      })
      req.setTimeout(timeoutMs, () => { req.destroy(new Error('PROXY_TIMEOUT')) })
      req.on('error', error => finish(error))
      req.end()
    }
    if (connectedTls || target.protocol !== 'https:') { start(socket); return }
    const tlsSocket = tlsConnect({ socket, servername: target.hostname, rejectUnauthorized: true })
    tlsSocket.once('secureConnect', () => start(tlsSocket))
    tlsSocket.once('error', error => finish(error))
    tlsSocket.setTimeout(timeoutMs, () => finish(new Error('PROXY_TIMEOUT')))
  })
}

function connectHttpProxy(draft: ProxyDraft, target: URL, timeoutMs: number, credentials?: { username?: string; password?: string }): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const proxyAuth = proxyAuthHeader(credentials)
    if (draft.type === 'http' && target.protocol === 'http:') {
      const req = httpRequest({
        method: 'GET', host: normalizeProxyHost(draft.host), port: draft.port,
        path: target.toString(), headers: { Host: target.host, Connection: 'close', Accept: 'application/json', ...(proxyAuth ? { 'Proxy-Authorization': proxyAuth } : {}) },
        agent: false
      }, res => {
        const chunks: Buffer[] = []
        let received = 0
        res.on('data', chunk => {
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
          received += buf.length
          if (received > MAX_PROXY_BODY_BYTES) { req.destroy(new Error('PROXY_RESPONSE_TOO_LARGE')); return }
          chunks.push(buf)
        })
        res.on('end', () => resolve({ status: res.statusCode || 0, body: Buffer.concat(chunks).toString('utf8').slice(0, 64 * 1024) }))
        res.on('error', reject)
      })
      req.setTimeout(timeoutMs, () => req.destroy(new Error('PROXY_TIMEOUT')))
      req.on('error', reject)
      req.end()
      return
    }
    const raw = draft.type === 'https'
      ? tlsConnect({ host: normalizeProxyHost(draft.host), port: draft.port, servername: normalizeProxyHost(draft.host), rejectUnauthorized: true })
      : connect({ host: normalizeProxyHost(draft.host), port: draft.port })
    raw.setTimeout(timeoutMs, () => raw.destroy(new Error('PROXY_TIMEOUT')))
    raw.once('error', reject)
    let tunnelStarted = false
    const startTunnel = (): void => {
      if (tunnelStarted) return
      tunnelStarted = true
      const headers = [`CONNECT ${target.hostname}:${target.port || (target.protocol === 'https:' ? 443 : 80)} HTTP/1.1`, `Host: ${target.host}`, 'Connection: keep-alive']
      if (proxyAuth) headers.push(`Proxy-Authorization: ${proxyAuth}`)
      raw.write(`${headers.join('\r\n')}\r\n\r\n`)
    }
    if (draft.type === 'https') raw.once('secureConnect', startTunnel)
    else raw.once('connect', startTunnel)
    let buffer = Buffer.alloc(0)
    const onData = (chunk: Buffer): void => {
      buffer = Buffer.concat([buffer, chunk])
      if (buffer.length > MAX_PROXY_HANDSHAKE_BYTES) { raw.destroy(); reject(new Error('PROXY_INVALID')); return }
      const end = buffer.indexOf('\r\n\r\n')
      if (end < 0) return
      raw.off('data', onData)
      const head = buffer.subarray(0, end).toString('latin1')
      const status = Number(/^HTTP\/\d\.\d\s+(\d+)/i.exec(head)?.[1] || 0)
      if (status !== 200) { raw.destroy(); reject(new Error(`PROXY_HTTP_${status || 'INVALID'}`)); return }
      // CONNECT 之后的响应头后如果已经带了正文，交给后续请求前丢弃；代理不会在此处合法返回正文。
      // HTTPS 代理的第一跳已是 TLS，但 CONNECT 后仍要为目标 HTTPS 建立第二层 TLS。
      requestOverConnectedSocket(raw, target, timeoutMs, false)
        .then(resolve, reject)
    }
    raw.on('data', onData)
  })
}

function connectSocks5Proxy(draft: ProxyDraft, target: URL, timeoutMs: number, credentials?: { username?: string; password?: string }): Promise<{ status: number; body: string }> {
  assertSocks5Fields(credentials, target.hostname)
  return new Promise((resolve, reject) => {
    const raw = connect({ host: normalizeProxyHost(draft.host), port: draft.port })
    raw.setTimeout(timeoutMs, () => raw.destroy(new Error('PROXY_TIMEOUT')))
    raw.once('error', reject)
    let stage: 'greeting' | 'auth' | 'connect' = 'greeting'
    let buffer = Buffer.alloc(0)
    const consume = (length: number): Buffer | null => {
      if (buffer.length < length) return null
      const out = buffer.subarray(0, length); buffer = buffer.subarray(length); return out
    }
    raw.on('data', (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk])
      if (buffer.length > MAX_PROXY_HANDSHAKE_BYTES) { raw.destroy(); reject(new Error('PROXY_INVALID')); return }
      try {
        if (stage === 'greeting') {
          const head = consume(2); if (!head) return
          if (head[0] !== 5) throw new Error('PROXY_SOCKS5_INVALID')
          if (head[1] === 2 && credentials?.username) {
            const user = Buffer.from(credentials.username); const pass = Buffer.from(credentials.password || '')
            raw.write(Buffer.concat([Buffer.from([1, user.length]), user, Buffer.from([pass.length]), pass])); stage = 'auth'; return
          }
          if (head[1] !== 0) throw new Error('PROXY_AUTH_REQUIRED')
          stage = 'connect'
          const host = Buffer.from(target.hostname)
          const port = Number(target.port || (target.protocol === 'https:' ? 443 : 80))
          raw.write(Buffer.concat([Buffer.from([5, 1, 0, 3, host.length]), host, Buffer.from([port >> 8, port & 255])]))
          return
        }
        if (stage === 'auth') {
          const auth = consume(2); if (!auth) return
          if (auth[1] !== 0) throw new Error('PROXY_AUTH_FAILED')
          stage = 'connect'
          const host = Buffer.from(target.hostname)
          const port = Number(target.port || (target.protocol === 'https:' ? 443 : 80))
          raw.write(Buffer.concat([Buffer.from([5, 1, 0, 3, host.length]), host, Buffer.from([port >> 8, port & 255])]))
          return
        }
        // 应答可能拆包：必须等“头 + 地址 + 端口”全部到齐再转发请求，
        // 否则域名长度字节未到时会把请求写进尚未读完的应答（旧实现 skip=NaN 直接放行）。
        const total = socks5ConnectReplyLength(buffer)
        if (total === null) return
        if (total < 0) throw new Error('PROXY_SOCKS5_INVALID')
        if (buffer.length < total) return
        buffer = buffer.subarray(total)
        raw.removeAllListeners('data')
        requestOverConnectedSocket(raw, target, timeoutMs).then(resolve, reject)
      } catch (error) { raw.destroy(); reject(error) }
    })
    raw.once('connect', () => raw.write(Buffer.from([5, credentials?.username ? 2 : 1, 0, ...(credentials?.username ? [2] : [])])))
  })
}

/** 代理体检：真实协议握手 + HTTP 状态 + 出口 IP。只做连接测试不会再被标记为健康。 */
export async function testProxyAsync(
  draft: ProxyDraft,
  opts: { proxyId?: string; timeoutMs?: number } = {}
): Promise<ProxyCheckResult> {
  assertValidDraft(draft)
  const timeoutMs = opts.timeoutMs ?? 4000
  const start = Date.now()
  /**
   * 凭据只在「测试的就是已保存的那个代理」时才取出。
   *
   * 2026-11-09 审查：旧实现只要传了 proxyId 就解密凭据，然后发往 **draft 里的任意 host**；
   * 渲染层一旦被注入，就能拿一个合法 proxyId 把账号密码送到攻击者主机。
   * 这里要求 type/host/port 与库中记录完全一致；改地址后要测试，必须重新输入凭据。
   */
  const stored = opts.proxyId ? getProxy(opts.proxyId) : null
  const credentials = opts.proxyId && sameProxyEndpoint(stored, draft)
    ? getProxyCredentials(opts.proxyId)
    : undefined
  // 出口 IP 探测地址的测试覆盖（把体检指到本地回显服务）只给验收用：生产包里环境变量改不了它
  const echoUrl = new URL((acceptanceHooksEnabled() ? process.env.SHOPILOT_PROXY_ECHO_URL : '') || DEFAULT_PROXY_ECHO_URL)
  let result: ProxyCheckResult
  try {
    const response = draft.type === 'socks5'
      ? await connectSocks5Proxy(draft, echoUrl, timeoutMs, credentials || undefined)
      : await connectHttpProxy(draft, echoUrl, timeoutMs, credentials || undefined)
    const exitIp = parseExitIp(response.body)
    const ok = response.status >= 200 && response.status < 400 && !!exitIp
    result = { ok, latencyMs: Date.now() - start, httpStatus: response.status || null, exitIp, geoCountry: null, errorCode: ok ? null : (!exitIp ? 'PROXY_EXIT_IP_UNAVAILABLE' : 'PROXY_HTTP_STATUS') }
  } catch (error) {
    const msg = String((error as Error)?.message || error)
    result = { ok: false, latencyMs: null, httpStatus: null, exitIp: null, geoCountry: null, errorCode: msg === 'PROXY_TIMEOUT' ? 'PROXY_TIMEOUT' : msg.startsWith('PROXY_') ? msg.slice(0, 64) : 'PROXY_UNREACHABLE' }
  }

  if (opts.proxyId) {
    recordCheck(opts.proxyId, result)
  }
  writeAudit('proxy.test', result.ok ? 'success' : 'failure', {
    requestId: JSON.stringify({ proxyId: opts.proxyId || null, errorCode: result.errorCode })
  })
  return result
}

function recordCheck(proxyId: string, result: ProxyCheckResult): void {
  const db = getDatabase()
  const now = Date.now()
  db.prepare(`
    INSERT INTO proxy_checks (id, proxy_id, ok, http_status, latency_ms, exit_ip, geo_country, error_code, checked_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(`pc_${randomBytes(10).toString('hex')}`, proxyId, result.ok ? 1 : 0, result.httpStatus, result.latencyMs, result.exitIp, result.geoCountry, result.errorCode, now)

  db.prepare(`
    UPDATE proxies SET status = ?, last_ip = ?, last_latency_ms = ?, last_checked_at = ?, updated_at = ? WHERE id = ?
  `).run(result.ok ? 'ok' : 'error', result.exitIp, result.latencyMs, now, now, proxyId)

  // 每代理保留最近 100 条，滚动清理 - §5.3.1
  db.prepare(`
    DELETE FROM proxy_checks WHERE proxy_id = ? AND id NOT IN (
      SELECT id FROM proxy_checks WHERE proxy_id = ? ORDER BY checked_at DESC LIMIT 100
    )
  `).run(proxyId, proxyId)
}

/**
 * 严格隔离：同一个代理出口（host/port）只能给一家在用店铺。
 * 不比较 type：同一 host:port 换 http/https/socks5 仍是同一台服务器；
 * 回收站/已归档店铺仍占用出口——它们恢复后会成为同一设备的再次登录，
 * 必须显式解绑或彻底删除原店铺，新店才能复用这个出口。
 */
function findProxyEndpointConflict(
  host: string,
  port: number,
  options: { excludeProxyId?: string; excludeStoreId?: string } = {}
): { name?: string; status?: string; deletedAt?: number | null } | undefined {
  // 先按端口缩小范围，host 在 JS 里按统一口径比较：SQL 的 lower(host)=lower(?)
  // 对旧版带方括号/空白的 IPv6 记录会漏判，等于给“换条记录复用出口”留了后门。
  const where = ["sp.mode = 'bound'", 'p.port = ?']
  const args: Array<string | number> = [port]
  if (options.excludeProxyId) { where.push('sp.proxy_id <> ?'); args.push(options.excludeProxyId) }
  if (options.excludeStoreId) { where.push('sp.store_id <> ?'); args.push(options.excludeStoreId) }
  const rows = getDatabase().prepare(`
    SELECT p.host AS host, s.name AS name, s.status AS status, s.deleted_at AS deleted_at FROM store_proxies sp
    JOIN proxies p ON p.id = sp.proxy_id
    LEFT JOIN stores s ON s.id = sp.store_id
    WHERE ${where.join(' AND ')}
  `).all(...args) as Array<{ host?: string; name?: string; status?: string; deleted_at?: number | null }>
  const target = normalizeProxyEndpointHost(host)
  const row = rows.find(item => normalizeProxyEndpointHost(item.host) === target)
  return row ? { name: row.name, status: row.status, deletedAt: row.deleted_at } : undefined
}

function proxyConflictMessage(conflict: { name?: string; status?: string; deletedAt?: number | null }): string {
  const location = conflict.deletedAt ? '回收站中的' : conflict.status === 'archived' ? '已归档的' : ''
  return `该代理出口已绑定${location}「${conflict.name || '另一家店铺'}」；严格隔离要求每家店铺使用独立代理出口（请先恢复并解绑或彻底删除原店铺）`
}

/**
 * 绑定/解绑代理到店铺，并即时对活动 session 生效 - §5.4 / §6.3
 * mode：proxyId 非空 = 'bound'，否则 'direct'
 */
export async function bindProxy(storeId: string, proxyId: string | null): Promise<void> {
  const db = getDatabase()
  const proxy = proxyId ? getProxy(proxyId) : null
  if (proxyId && !proxy) throw new Error('PROXY_NOT_FOUND')
  if (proxy) {
    /**
     * 严格店铺隔离（2026-11-30）：同一代理出口只能绑定一家店铺。
     * 共用同一 IP/出口会让平台把两家店并成一个实体；用户要换店复用代理时，
     * 必须先给原店铺换绑或解绑（这里不做静默抢占）。
     *
     * 不能只比 proxy_id：同 host/port 建两条代理记录（甚至换账号）仍然是同一个
     * 代理服务器/出口，必须一起拦；否则"换条记录"就能绕过隔离。
     */
    const conflict = findProxyEndpointConflict(proxy.host, proxy.port, { excludeStoreId: storeId })
    if (conflict) {
      throw new Error(`PROXY_BOUND_TO_OTHER_STORE: ${proxyConflictMessage(conflict)}`)
    }
  }
  const previous = db.prepare('SELECT * FROM store_proxies WHERE store_id = ?').get(storeId) as any
  const mode = proxyId ? 'bound' : 'direct'
  db.transaction(() => {
    db.prepare(`
      INSERT INTO store_proxies (store_id, proxy_id, mode, updated_at)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(store_id) DO UPDATE SET
        proxy_id = excluded.proxy_id, mode = excluded.mode, updated_at = excluded.updated_at
    `).run(storeId, proxyId, mode, Date.now())
  })()

  // 若该店铺浏览器已打开，重新应用代理配置（首次导航前设置）
  try {
    await reconfigureProxy(storeId)
  } catch (error) {
    db.transaction(() => {
      if (previous) db.prepare(`UPDATE store_proxies SET proxy_id=?, mode=?, updated_at=? WHERE store_id=?`).run(previous.proxy_id, previous.mode, previous.updated_at, storeId)
      else db.prepare('DELETE FROM store_proxies WHERE store_id = ?').run(storeId)
    })()
    try { await reconfigureProxy(storeId) } catch { /* 回滚 Session 失败会由下次打开时重新应用 */ }
    throw error
  }
  writeAudit('proxy.bind', 'success', { storeId })
}

export function getStoreProxy(storeId: string): { mode: string; proxyId: string | null } | null {
  const r = getDatabase().prepare('SELECT mode, proxy_id FROM store_proxies WHERE store_id = ?').get(storeId) as any
  return r ? { mode: r.mode, proxyId: r.proxy_id ?? null } : null
}

export function proxyHistory(proxyId: string, limit = 20): Array<Record<string, unknown>> {
  const db = getDatabase()
  return (db.prepare(
    'SELECT * FROM proxy_checks WHERE proxy_id = ? ORDER BY checked_at DESC LIMIT ?'
  ).all(proxyId, Math.min(Math.max(limit, 1), 100)) as any[]).map((r: any) => ({
    id: r.id, ok: r.ok === 1, httpStatus: r.http_status, latencyMs: r.latency_ms,
    exitIp: r.exit_ip, geoCountry: r.geo_country, errorCode: r.error_code, checkedAt: r.checked_at
  }))
}

/** 被店铺绑定的代理清单（巡检对象） */
export function boundProxyRecords(): ProxyRecord[] {
  const db = getDatabase()
  return (db.prepare(`
    SELECT p.* FROM proxies p WHERE p.id IN (
      SELECT DISTINCT proxy_id FROM store_proxies WHERE mode = 'bound' AND proxy_id IS NOT NULL
    ) ORDER BY p.updated_at DESC
  `).all() as any[]).map(mapProxyRow)
}

/**
 * 健康巡检 - §8.1/§13：复检并广播状态事件，**绝不自动切换/静默降级**。
 * emit 注入避免对 window-manager 的反向依赖。
 */
export async function sweepBoundProxies(
  emit: (payload: { proxyId: string; status: string; latencyMs: number | null; httpStatus: number | null; exitIp: string | null; errorCode: string | null }) => void
): Promise<number> {
  let n = 0
  for (const rec of boundProxyRecords()) {
    const before = rec.status
    const r = await testProxyAsync(
      { type: rec.type as ProxyType, host: rec.host, port: rec.port },
      { proxyId: rec.id, timeoutMs: 4000 }
    )
    n++
    const after = r.ok ? 'ok' : 'error'
    if (after !== before || !r.ok) emit({ proxyId: rec.id, status: after, latencyMs: r.latencyMs, httpStatus: r.httpStatus, exitIp: r.exitIp, errorCode: r.errorCode })
  }
  return n
}

/** 单代理复检（开店铺浏览器时的新鲜度检查） */
export async function revalidateProxy(proxyId: string): Promise<{ status: string; latencyMs: number | null; httpStatus: number | null; exitIp: string | null; errorCode: string | null } | null> {
  const rec = getProxy(proxyId)
  if (!rec) return null
  const r = await testProxyAsync(
    { type: rec.type as ProxyType, host: rec.host, port: rec.port },
    { proxyId, timeoutMs: 4000 }
  )
  return { status: r.ok ? 'ok' : 'error', latencyMs: r.latencyMs, httpStatus: r.httpStatus, exitIp: r.exitIp, errorCode: r.errorCode }
}

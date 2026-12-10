// @vitest-environment happy-dom
/**
 * 站点权限询问的渲染层 plumbing（2026-12-10）。
 *
 * 为什么必须单测：弹窗本身很容易"看起来在"，真正的活儿是——主进程事件到达 store、
 * 同 requestId 不重复排队、关闭事件能收掉卡片、锁定时直接拒绝而不是压在锁屏上。
 * 这些都在 store 里，用真实 Pinia + 假 preload 桥就能钉住，不需要起 Electron。
 *
 * 注意：subscribeEvents() 有模块级幂等守卫（eventsSubscribed），所以只在 beforeAll 挂一次，
 * 每个用例只重置队列与锁定状态。
 */
import { describe, expect, it, vi, beforeAll, beforeEach } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { EVENT_CHANNELS } from '@shared/contracts/ipc'
import { useWorkspaceStore } from '../../apps/desktop/src/renderer/src/stores/workspace'

const listeners = new Map<string, Array<(payload: any) => void>>()
const respond = vi.fn(async (_input: { requestId: string; allow: boolean; remember?: boolean }) => ({ ok: true, data: { accepted: true } }))

function emit(channel: string, payload: unknown): void {
  for (const handler of listeners.get(channel) || []) handler(payload)
}

function request(id: string, over: Record<string, unknown> = {}) {
  return { requestId: id, storeId: 'store_a', origin: 'https://example.com', permission: 'media', label: '摄像头', mediaTypes: ['video'], requestedAt: Date.now(), ...over }
}

let ws: ReturnType<typeof useWorkspaceStore>

beforeAll(() => {
  ;(globalThis as any).window = globalThis
  ;(globalThis as any).window.shopilot = {
    on: (channel: string, handler: (payload: any) => void) => {
      const list = listeners.get(channel) || []
      list.push(handler)
      listeners.set(channel, list)
    },
    off: () => { /* 测试里不卸载 */ },
    permissions: { respond }
  }
  setActivePinia(createPinia())
  ws = useWorkspaceStore()
  ws.subscribeEvents()
})

beforeEach(() => {
  ws.permissionQueue = []
  ws.appLocked = false
  respond.mockClear()
})

describe('站点权限询问（渲染层）', () => {
  it('收到请求后入队；同 requestId 不重复入队', () => {
    emit(EVENT_CHANNELS.PERMISSION_REQUEST, request('r1'))
    expect(ws.permissionQueue.map(item => item.requestId)).toEqual(['r1'])
    emit(EVENT_CHANNELS.PERMISSION_REQUEST, request('r1'))
    expect(ws.permissionQueue).toHaveLength(1)
  })

  it('答复后立刻出队，并把 allow/remember 原样交给主进程', async () => {
    emit(EVENT_CHANNELS.PERMISSION_REQUEST, request('r2'))
    await ws.respondPermission('r2', true, true)
    expect(respond).toHaveBeenCalledWith({ requestId: 'r2', allow: true, remember: true })
    expect(ws.permissionQueue).toHaveLength(0)
  })

  it('主进程广播关闭（超时/退出）时，卡片随之移除', () => {
    emit(EVENT_CHANNELS.PERMISSION_REQUEST, request('r3'))
    emit(EVENT_CHANNELS.PERMISSION_REQUEST, request('r4'))
    emit(EVENT_CHANNELS.PERMISSION_REQUEST_CLOSED, { requestId: 'r3' })
    expect(ws.permissionQueue.map(item => item.requestId)).toEqual(['r4'])
  })

  it('应用锁定时直接按拒绝答复，不把弹窗压在锁屏上', () => {
    ws.appLocked = true
    emit(EVENT_CHANNELS.PERMISSION_REQUEST, request('r5'))
    expect(ws.permissionQueue).toHaveLength(0)
    expect(respond).toHaveBeenCalledWith({ requestId: 'r5', allow: false, remember: false })
  })
})

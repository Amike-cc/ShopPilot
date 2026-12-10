/**
 * 体检域的显式错误码。
 *
 * 单独放在叶子模块：解读服务与 IPC 层都要用，但不该为此去 import service.ts
 * （那会把 Electron 的 getDatabase 链路拖进来，单测也无法纯 Node 跑）。
 */
export class StoreHealthError extends Error {
  constructor(public code: string, message: string) {
    super(message)
    this.name = 'StoreHealthError'
  }
}

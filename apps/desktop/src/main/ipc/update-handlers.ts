import { familyHandle } from './family-handle'
import { randomUUID } from 'crypto'
import { IPC_CHANNELS, type IPCResult } from '@shared/contracts/ipc'
import { ipcErrFromUnknown } from './envelope'
import * as UpdateManager from '../services/update-manager'

const success = <T>(data: T): IPCResult<T> => ({ ok: true, data, requestId: randomUUID() })

const handle = familyHandle('应用更新')

export function registerUpdateHandlers(): void {
  handle(IPC_CHANNELS.UPDATE_STATUS, () => {
    try { return success(UpdateManager.getUpdateStatus()) } catch (error) { return ipcErrFromUnknown(error, randomUUID(), { fallback: '更新状态读取失败' }) }
  })
  handle(IPC_CHANNELS.UPDATE_CHECK, async () => {
    try { return success(await UpdateManager.checkForUpdates()) } catch (error) { return ipcErrFromUnknown(error, randomUUID(), { fallback: '更新检查失败' }) }
  })
  handle(IPC_CHANNELS.UPDATE_DOWNLOAD, async () => {
    try { return success(await UpdateManager.downloadUpdate()) } catch (error) { return ipcErrFromUnknown(error, randomUUID(), { fallback: '更新下载失败' }) }
  })
  handle(IPC_CHANNELS.UPDATE_INSTALL, () => {
    try { return success(UpdateManager.installUpdate()) } catch (error) { return ipcErrFromUnknown(error, randomUUID(), { fallback: '更新安装失败' }) }
  })
}

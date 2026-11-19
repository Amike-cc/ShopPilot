/**
 * 任务运行引擎的运行句柄与进程内状态（2026-10-19 P1 重构：由 task-runner.ts 等价搬迁）。
 *
 * 这里只回答"谁在队列里、谁在跑、每个店铺的运行标签页是哪一个"，
 * 不落库、不打日志、不发事件；上层模块共享同一份绑定。
 * `current` / `keepAliveTimer` 是 `let`，跨模块只能走下面的 get/set 口。
 */

import type { TaskStepDef } from '@shared/schemas/task'

export interface RunHandle {
  runId: string
  taskId: string
  taskName: string
  storeId: string
  steps: TaskStepDef[]
  startFrom: number
  skipDone: boolean
  resumeKind: 'new' | 'continue' | 'from-failed'
  status: string
  reason: string
  cancelRequested: boolean
  pauseRequested: boolean
  deniedByConfirm: boolean
  pendingConfirm: ((answer: 'approve' | 'deny' | 'cancel' | 'timeout') => void) | null
  tabId: string | null
  startedOnce: boolean
  /**
   * useTab 记住"本次运行已经选定的那个标签页"：key = tabId/path/urlIncludes 判据，value = 标签页 id。
   *
   * 为什么必须按**运行**记住，而不是每次重新按地址找（2026-10-03 真机实测抓到）：
   * 任务若先开一个页面 P，执行中又新建运行标签页 R，首轮 useTab 若按"地址匹配的第一个标签页"选，
   * 会选中 P —— 于是后续轮次在**错误页面**上继续。记忆住 R 之后，整轮都回同一个页面。
   */
  useTabPick: { key: string; tabId: string } | null
}

export const queue: RunHandle[] = []
export const live = new Map<string, RunHandle>()
let current: RunHandle | null = null
let keepAliveTimer: NodeJS.Timeout | null = null
/** 每个店铺的任务运行标签页（复用以防标签页/渲染进程堆积；浏览器关闭后 id 失效自动重建） */
export const runTabByStore = new Map<string, string>()
export const cancelSig = () => Object.assign(new Error('运行已取消'), { name: 'CancelSignal' })
export const pauseSig = () => Object.assign(new Error('运行已暂停'), { name: 'PauseSignal' })
/**
 * 失败运行句柄保留策略：`retryRunFromFailed` 需要 live 里的句柄才能「从失败恢复」原地续跑，
 * 所以 failed 不能像 succeeded/cancelled 那样立即释放。但无人值守场景失败是常态，
 * 不设上限会慢性泄漏（每失败一次滞留一个持完整步骤数组的句柄）——用 FIFO 上限兜底：
 * 超限淘汰最旧的失败句柄，该运行退化为"请重新运行任务"（与跨进程恢复边界一致）。
 */
export const FAILED_HANDLE_KEEP = 20
export const failedHandles: string[] = []

/** 模块级 let 绑定的跨模块读写口（搬迁自原 task-runner.ts 的同名内联变量，语义不变） */
export const getCurrent = (): RunHandle | null => current
export const setCurrent = (value: RunHandle | null): void => { current = value }
export const getKeepAliveTimer = (): NodeJS.Timeout | null => keepAliveTimer
export const setKeepAliveTimer = (value: NodeJS.Timeout | null): void => { keepAliveTimer = value }

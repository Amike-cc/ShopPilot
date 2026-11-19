import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const SURFACE = readFileSync(resolve('apps/desktop/src/renderer/src/features/workbench/DashboardBrowserSurface.vue'), 'utf8')

describe('浏览器右侧边栏移除 AI 任务中心', () => {
  it('不再渲染通用任务列表、运行、取消或删除控件', () => {
    expect(SURFACE).not.toContain('data-test="task-delete"')
    expect(SURFACE).not.toContain('data-test="task-cancel"')
    expect(SURFACE).not.toContain('data-test="task-new"')
    expect(SURFACE).not.toContain('taskRows = computed')
  })

  it('不再有达人邀约面板；人工确认条仍由通用任务运行事件驱动', () => {
    expect(SURFACE).not.toContain('InvitePanelView')
    expect(SURFACE).not.toContain('data-test="invite-panel"')
    expect(SURFACE).toContain('window.shopilot.task.confirm(runId, approved)')
  })
})

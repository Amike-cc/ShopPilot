import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'

const SURFACE = readFileSync(
  'apps/desktop/src/renderer/src/features/workbench/DashboardBrowserSurface.vue',
  'utf8'
)

describe('浏览器首页按钮', () => {
  it('内部应用页/新标签页上有店铺时也允许点首页', () => {
    expect(SURFACE).toContain('data-test="nav-home"')
    expect(SURFACE).toContain(':disabled="!homeUrl"')
    expect(SURFACE).not.toContain(':disabled="appActive || !homeUrl"')
  })

  it('应用页上点首页会切回浏览器页并导航到店铺首页', () => {
    expect(SURFACE).toContain('if (props.appActive) { emit(\'open-url\', homeUrl.value); return }')
    expect(SURFACE).toContain('void ws.navigate(homeUrl.value)')
  })
})

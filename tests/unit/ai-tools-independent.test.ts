import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

/**
 * AI 工具的独立性守卫。
 *
 * 产品口径：每个工具都有自己的侧栏入口、页面、安装键和模型设置。
 * 2026-12-08 起「对话生图」「商品主图」下线；2026-12-09 起「素材库」下线，
 * 只保留 AI 电商助手。
 */
const read = (path: string) => readFileSync(path, 'utf8')
const dashboard = read('apps/desktop/src/renderer/src/features/workbench/DashboardView.vue')
const appsPage = read('apps/desktop/src/renderer/src/features/workbench/UnifiedAppsPage.vue')
const assistantPage = read('apps/desktop/src/renderer/src/features/workbench/UnifiedAssistantPage.vue')
const settingsPage = read('apps/desktop/src/renderer/src/features/workbench/UnifiedSettingsPage.vue')
const appModules = read('apps/desktop/src/renderer/src/features/workbench/use-app-modules.ts')
const preload = read('apps/desktop/src/preload/index.ts')
const ipcContract = read('packages/shared/src/contracts/ipc.ts')
const newTab = read('apps/desktop/src/renderer/src/features/workbench/NewTabPage.vue')

describe('AI 工具：助手是唯一保留的 AI 入口', () => {
  it('侧栏只剩 AI 电商助手', () => {
    expect(dashboard).toContain("{ key: 'assistant', label: 'AI 电商助手'")
    expect(dashboard).not.toContain("{ key: 'assets', label: '素材库'")
    expect(dashboard).not.toContain('chat-image')
    expect(dashboard).not.toContain('product-main')
    expect(dashboard).not.toContain("{ key: 'ai', label: 'AI 创作'")
    expect(dashboard).toContain("<UnifiedAssistantPage v-else-if=\"activePage === 'assistant'\" />")
    expect(dashboard).not.toContain('UnifiedAssetLibraryPage')
  })

  it('卸载键只剩助手', () => {
    expect(dashboard).toContain("assistant: 'ai-assistant'")
    expect(dashboard).not.toContain("assets: 'ai-assets'")
    expect(dashboard).not.toContain('isAiHubInstalled')
  })

  it('商城只保留助手一张 AI 卡', () => {
    expect(appsPage).toContain("page: 'assistant'")
    expect(appsPage).not.toContain("page: 'assets'")
    expect(appsPage).not.toContain("page: 'chat-image'")
    expect(appsPage).not.toContain("page: 'product-main'")
    expect(appsPage).not.toContain("emit('open-assistant')")
  })

  it('助手拥有完整页面，而不只是悬浮球', () => {
    expect(assistantPage).toContain('<AgentDrawer embedded title="AI 电商助手" />')
    expect(assistantPage).toContain('agent.initialize()')
  })

  it('已下线的工具不再留入口、安装键或 IPC', () => {
    expect(appModules).not.toContain('ai-chat-image')
    expect(appModules).not.toContain('ai-product-main')
    expect(appModules).not.toContain('ai-assets')
    expect(newTab).not.toContain('chat-image')
    expect(newTab).not.toContain('product-main')
    expect(newTab).not.toContain('assets')
    expect(ipcContract).not.toContain('AI_IMAGE_')
    expect(ipcContract).not.toContain('ASSETS_')
    expect(preload).not.toContain('generateImage')
    expect(preload).not.toContain('imageConfigGet')
    expect(preload).not.toContain('assets: {')
    expect(appsPage).not.toContain("'ai-image'")
    expect(ipcContract).not.toContain('AI_IMAGE_TEXT_ANALYZE')
    expect(ipcContract).not.toContain('AI_IMAGE_TEXT_SELL_COPY')
  })
})

describe('AI 工具：设置跟着工具走', () => {
  it('助手只打开文本模型配置', () => {
    expect(assistantPage).toContain(':sections="[\'text\']"')
  })

  it('设置页只保留文本配置卡', () => {
    expect(settingsPage).toContain('onlyAiSections')
    expect(settingsPage).toContain("aiSectionVisible('text')")
    expect(settingsPage).not.toContain("aiSectionVisible('image')")
    expect(settingsPage).not.toContain('imageDraft')
  })
})

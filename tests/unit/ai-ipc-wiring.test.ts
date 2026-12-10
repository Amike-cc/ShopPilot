import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { AI_PROVIDER_PRESETS, normalizeAiEndpoint } from '@shared/constants/ai'

/**
 * AI 域 IPC 接线守卫（2026-11-17）。
 *
 * 这类 bug 单测抓不到，因为两边各自都"正确"：契约有通道、preload 有方法、主进程漏注册。
 * 所以这里做**跨文件一致性**检查：preload 里调用到的每个 AI 通道，主进程必须有 handler。
 */
const preload = readFileSync('apps/desktop/src/preload/index.ts', 'utf8')
const handlers = readFileSync('apps/desktop/src/main/ipc/ai-handlers.ts', 'utf8')

function channelsUsed(source: string): string[] {
  const found = new Set<string>()
  for (const match of source.matchAll(/IPC_CHANNELS\.(AI_[A-Z_]+)/g)) found.add(match[1])
  return [...found].sort()
}

function channelsHandled(source: string): Set<string> {
  const found = new Set<string>()
  for (const match of source.matchAll(/ipcMain\.handle\(\s*IPC_CHANNELS\.(AI_[A-Z_]+)/g)) found.add(match[1])
  return found
}

describe('AI 域 IPC 通道一一对应', () => {
  it('preload 调用的每个 AI 通道都必须有主进程 handler', () => {
    const handled = channelsHandled(handlers)
    const missing = channelsUsed(preload).filter(name => !handled.has(name))
    expect(missing, `这些通道 preload 在调但主进程没注册 handler：${missing.join(', ')}`).toEqual([])
  })

  it('主进程注册的 AI 通道也必须被 preload 声明（不许留没入口的 handler）', () => {
    const used = new Set(channelsUsed(preload))
    const orphan = [...channelsHandled(handlers)].filter(name => !used.has(name))
    expect(orphan, `这些通道有 handler 但 preload 没有方法：${orphan.join(', ')}`).toEqual([])
  })

  it('测试/列表通道落在只读实现上', () => {
    expect(handlers).toContain('AiClient.testAiConnection(')
    expect(handlers).toContain('AiClient.listModels(')
  })
})

describe('设置页的清除 Key 不用阻塞式对话框', () => {
  const settings = readFileSync('apps/desktop/src/renderer/src/features/workbench/UnifiedSettingsPage.vue', 'utf8')

  it('清除 Key 的函数里没有 window.confirm', () => {
    const clearText = settings.slice(settings.indexOf('async function clearKey()'))
    expect(clearText.slice(0, 800)).not.toContain('window.confirm')
  })

  it('两步确认按钮与状态都在', () => {
    expect(settings).toContain('pendingKeyClear')
    expect(settings).toContain('data-test="ai-key-clear-confirm"')
  })
})

describe('AI 配置页的可用性增强', () => {
  const settings = readFileSync('apps/desktop/src/renderer/src/features/workbench/UnifiedSettingsPage.vue', 'utf8')

  it('文本配置有 dirty 状态与放弃更改，保存按钮不重复写无改动配置', () => {
    expect(settings).toContain('const aiDirty = computed')
    expect(settings).toContain('data-test="ai-unsaved"')
    expect(settings).toContain(':disabled="aiSaving || aiConfigLoading || !aiLoaded || !aiDirty"')
    expect(settings).toContain('function discardAiDraft')
  })

  it('超时用秒展示并提供快捷档位；Key 可显示/隐藏；模型列表可筛选', () => {
    expect(settings).toContain('v-model.number="aiTimeoutSeconds"')
    expect(settings).toContain('data-test="ai-timeout"')
    expect(settings).toContain('aiShowKey')
    expect(settings).toContain('filteredAiModels')
  })

  it('未保存修改会阻止切页/关闭并实际回滚草稿', () => {
    expect(settings).toMatch(/function confirmDiscardDrafts[\s\S]{0,700}aiDirty\.value/)
    expect(settings).toMatch(/function confirmDiscardDrafts[\s\S]{0,900}discardAiDraft\(\)/)
  })

  it('生图配置区已彻底移除', () => {
    expect(settings).not.toContain('imageDraft')
    expect(settings).not.toContain('image-ai-config')
    expect(settings).not.toContain('imageConfigSet')
  })
})

describe('AI 服务商预设', () => {
  it('文本预设有唯一 key、可读名称，地址能规范化为完整请求地址', () => {
    expect(new Set(AI_PROVIDER_PRESETS.map(item => item.key)).size).toBe(AI_PROVIDER_PRESETS.length)
    for (const preset of AI_PROVIDER_PRESETS) {
      expect(preset.label.length).toBeGreaterThan(1)
      if (!preset.baseUrl) continue
      expect(normalizeAiEndpoint(preset.baseUrl), `${preset.label} 的地址无法规范化`).toMatch(/\/chat\/completions$/)
    }
  })
})

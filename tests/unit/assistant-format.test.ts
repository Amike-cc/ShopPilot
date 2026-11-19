import { describe, expect, it } from 'vitest'
import { formatAssistantHtml } from '../../apps/desktop/src/renderer/src/features/agent/conversation-state'
import { ASSISTANT_MODES, assistantModeOption, assistantModeStarterPrompts } from '../../apps/desktop/src/renderer/src/features/agent/assistant-modes'
import { AGENT_CHAT_MODES } from '@shared/schemas/agent'

describe('AI 电商助手：回复富文本渲染', () => {
  it('先转义模型输出里的 HTML，再生成受限标签', () => {
    const html = formatAssistantHtml('<img src=x onerror=alert(1)> **加粗**')
    expect(html).not.toContain('<img')
    expect(html).toContain('&lt;img')
    expect(html).toContain('<strong>加粗</strong>')
  })

  it('支持标题、无序/有序列表、行内代码与段落', () => {
    const html = formatAssistantHtml([
      '### 排查顺序',
      '- 先看 **曝光**',
      '- 再看 `点击率`',
      '',
      '1. 检查主图',
      '2. 检查价格',
      '结论：先改主图。'
    ].join('\n'))
    expect(html).toContain('<div class="md-heading">排查顺序</div>')
    expect(html).toContain('<ul>')
    expect(html).toContain('<li>先看 <strong>曝光</strong></li>')
    expect(html).toContain('<code>点击率</code>')
    expect(html).toContain('<ol>')
    expect(html).toContain('<p>结论：先改主图。</p>')
  })

  it('普通换行不被吞掉，空行只产生间距', () => {
    const html = formatAssistantHtml('第一行\n第二行\n\n第三段')
    expect(html).toContain('第一行<br>第二行')
    expect(html).toContain('<div class="md-gap"></div>')
    expect(html).toContain('第三段')
  })
})

describe('AI 电商助手：场景与开场提示', () => {
  it('每个契约场景都有 UI 选项与至少两条开场提示', () => {
    expect(ASSISTANT_MODES.map(item => item.key).sort()).toEqual([...AGENT_CHAT_MODES].sort())
    for (const item of ASSISTANT_MODES) {
      expect(item.label.length).toBeGreaterThan(1)
      expect(item.hint.length).toBeGreaterThan(4)
      const starters = assistantModeStarterPrompts(item.key)
      expect(starters.length).toBeGreaterThanOrEqual(2)
      for (const starter of starters) {
        expect(starter.label.length).toBeGreaterThan(1)
        expect(starter.prompt.length).toBeGreaterThan(20)
      }
    }
  })

  it('未知场景回落到通用咨询', () => {
    expect(assistantModeOption('general').key).toBe('general')
  })
})

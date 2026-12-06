import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'

const SOURCE = readFileSync('apps/desktop/src/main/browser/session-manager.ts', 'utf8').replace(/\r\n/g, '\n')

describe('UA-CH 请求头与真 Chrome 行为一致（2026-12-07 审查 P1）', () => {
  it('高熵头只在源站 Accept-CH 索取且 HTTPS 时发送', () => {
    expect(SOURCE).toContain('onHeadersReceived')
    expect(SOURCE).toContain("name.toLowerCase() !== 'accept-ch'")
    expect(SOURCE).toContain('if (secure && requested)')
    // 高熵字段必须全部包在 wants(...) 里，不能再无条件 set
    for (const hint of [
      'sec-ch-ua-arch',
      'sec-ch-ua-bitness',
      'sec-ch-ua-full-version',
      'sec-ch-ua-full-version-list',
      'sec-ch-ua-model',
      'sec-ch-ua-platform-version',
      'sec-ch-ua-wow64'
    ]) {
      expect(SOURCE).toContain(`wants('${hint}')`)
    }
  })

  it('低熵三项仍然每个请求都发', () => {
    expect(SOURCE).toContain("set('sec-ch-ua', brandsHeader)")
    expect(SOURCE).toContain("set('sec-ch-ua-mobile'")
    expect(SOURCE).toContain("set('sec-ch-ua-platform'")
  })
})

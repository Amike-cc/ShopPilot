import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * 渲染层 test 锚点守卫（2026-12-03 真实用户全功能走查）：
 * `data-test="'invoice-subject-fill-' + group.key"` 少了冒号时，Vue 会把整个表达式
 * 当成静态字符串写进 DOM，按 id 查找的验收/自动化会完全失效（用户功能不受影响）。
 */
const ROOT = 'apps/desktop/src/renderer/src'

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry =>
    entry.isDirectory() ? walk(join(dir, entry.name)) : [join(dir, entry.name)]
  )
}

describe('渲染层 test 锚点', () => {
  it('动态 data-test 使用 v-bind，不能把表达式写成静态字符串', () => {
    const offenders: string[] = []
    for (const file of walk(ROOT).filter(file => file.endsWith('.vue'))) {
      const lines = readFileSync(file, 'utf8').split(/\r?\n/)
      lines.forEach((line, index) => {
        if (/(?<!:)data-test="'/.test(line)) offenders.push(`${relative(ROOT, file)}:${index + 1}`)
      })
    }
    expect(offenders).toEqual([])
  })
})

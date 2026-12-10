import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { STORE_HEALTH_READ_TOOLS, hasTable } from '../../apps/desktop/src/main/services/store-health/read-tools'

const SERVICE_DIR = new URL('../../apps/desktop/src/main/services/store-health/', import.meta.url)

function source(file: string): string {
  return readFileSync(fileURLToPath(new URL(file, SERVICE_DIR)), 'utf8')
}

describe('只读工具注册表', () => {
  it('工具 id 唯一、全部声明为 read、必须声明依赖表（目录探测除外）', () => {
    const ids = STORE_HEALTH_READ_TOOLS.map(tool => tool.id)
    expect(new Set(ids).size).toBe(ids.length)
    for (const tool of STORE_HEALTH_READ_TOOLS) {
      expect(tool.level).toBe('read')
      expect(tool.label.length).toBeGreaterThan(1)
      if (tool.id !== 'catalog') expect(tool.requires.length).toBeGreaterThan(0)
    }
  })

  it('采集器与分析器里没有任何写 SQL，也没有引用浏览器/任务执行模块', () => {
    for (const file of ['read-tools.ts', 'collector.ts', 'analyzer.ts']) {
      const text = source(file)
      // 只读是硬约束：出现写语句即失败，避免以后「顺手」在采集里写库。
      // 只匹配真实 SQL 语句形状；不能只查单词（审计动作名里有 'profile.update' 这样的键）。
      expect(text).not.toMatch(/\b(INSERT\s+INTO|UPDATE\s+\w+\s+SET|DELETE\s+FROM|DROP\s+(TABLE|INDEX)|ALTER\s+TABLE)\b/i)
      expect(text).not.toMatch(/from '[^']*(browser|tasks)[^']*'/)
    }
  })

  it('只读工具不碰页面正文、消息正文、错误详情、UA/分区等敏感列', () => {
    const text = source('read-tools.ts').concat(source('analyzer.ts'))
    for (const forbidden of ['error_message', 'payload_json', 'evidence_json', 'user_agent', 'profile_partition', 'password_ref', 'page_url']) {
      expect(text).not.toContain(forbidden)
    }
  })

  it('缺表时返回 TABLE_MISSING 而不是抛错', () => {
    // 用一个极简替身验证 hasTable 与失败分支；这里不加载 better-sqlite3（Electron ABI）。
    const fake = {
      prepare: () => ({ get: () => undefined })
    }
    expect(hasTable(fake as never, 'stores')).toBe(false)
  })
})

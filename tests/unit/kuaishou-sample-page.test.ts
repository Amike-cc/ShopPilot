import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  KUAISHOU_FIELDS,
  evaluateKuaishouPeriod,
  formatKuaishouValue,
  normalizeKuaishouValue,
  parseKuaishouDateRange,
  type KuaishouCollectValue,
  type KuaishouPeriodType
} from '@shared/kuaishou-collect'

/**
 * 快手样例页（万/亿/千分位、可切页签）的**静态门禁**。
 *
 * 与浏览器回归 tools/acceptance/kuaishou-sample-page-cdp-verify.js 共用同一份 JSON：
 * 那份验证真实点击与真实页面读数，这里验证「页面原文 → 整数分 → 展示」的确定性换算，
 * 随 pnpm test 一起跑，不需要应用在线。
 */

type FixturePeriod = {
  key: string
  periodType: KuaishouPeriodType
  label: string
  days: number
  date: string
  start: string
  end: string
  values: Record<string, string>
  expected: Record<string, number | null>
  display: Record<string, string>
}

const fixture = JSON.parse(readFileSync(resolve('tools/acceptance/kuaishou-sample-page.json'), 'utf8')) as {
  periods: FixturePeriod[]
}

describe('快手样例页夹具：可切换周期 + 万/亿/千分位', () => {
  it('夹具覆盖万、亿、千分位与「-」', () => {
    const text = fixture.periods.map(period => Object.values(period.values).join(' ')).join(' ')
    expect(text).toContain('万')
    expect(text).toContain('亿')
    expect(text).toContain(',')
    expect(text).toContain('-')
  })

  it('日期范围与周期判据（日期优先，不依赖值变化）', () => {
    for (const period of fixture.periods) {
      expect(parseKuaishouDateRange(period.date)).toEqual({ start: period.start, end: period.end })
      const verdict = evaluateKuaishouPeriod(
        { type: period.periodType, label: period.label, days: period.days } as Parameters<typeof evaluateKuaishouPeriod>[0],
        { dateText: period.date, controls: [] }
      )
      expect(verdict.ok).toBe(true)
      expect(verdict.criterion).toBe('DATE_RANGE')
    }
  })

  it('页面原文 → 整数分 → 展示，逐项与夹具一致', () => {
    for (const period of fixture.periods) {
      for (const field of KUAISHOU_FIELDS) {
        const raw = String(period.values[field.label] || '')
        expect(raw, field.label).not.toBe('')
        const expected = period.expected[field.key] ?? null
        const normalized = normalizeKuaishouValue(field, raw)
        if (expected === null) {
          expect(normalized).toEqual({ status: 'NULL' })
          const value: KuaishouCollectValue = { key: field.key, label: field.label, status: 'NULL', value: null, unit: field.unit, raw }
          expect(formatKuaishouValue(value)).toBe(period.display[field.key])
          continue
        }
        expect(normalized).toEqual({ status: 'VALUE', value: expected, unit: field.unit })
        const value: KuaishouCollectValue = { key: field.key, label: field.label, status: 'VALUE', value: expected, unit: field.unit, raw }
        expect(formatKuaishouValue(value)).toBe(period.display[field.key])
      }
    }
  })
})

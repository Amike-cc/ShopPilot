/**
 * 地址栏搜索引擎（2026-12-10）：默认百度，可在设置里换；未知值必须回落默认。
 */
import { describe, expect, it } from 'vitest'
import {
  DEFAULT_SEARCH_ENGINE_KEY,
  SEARCH_ENGINES,
  buildSearchUrl,
  normalizeSearchEngineKey,
  resolveSearchEngine
} from '@shared/search-engines'

describe('搜索引擎目录', () => {
  it('全部是 https，且默认引擎在目录里', () => {
    expect(SEARCH_ENGINES.length).toBeGreaterThanOrEqual(3)
    for (const engine of SEARCH_ENGINES) {
      expect(engine.template.startsWith('https://'), engine.key).toBe(true)
      expect(engine.label.length, engine.key).toBeGreaterThan(0)
    }
    // 默认引擎由用户指定为百度：钉住它，避免以后调目录顺序时悄悄改掉搜索行为
    expect(DEFAULT_SEARCH_ENGINE_KEY).toBe('baidu')
    expect(SEARCH_ENGINES[0].key).toBe('baidu')
    expect(SEARCH_ENGINES.some(engine => engine.key === DEFAULT_SEARCH_ENGINE_KEY)).toBe(true)
  })

  it('未知/空/大小写不同的值都能归一到合法 key', () => {
    expect(normalizeSearchEngineKey('baidu')).toBe('baidu')
    expect(normalizeSearchEngineKey('  Baidu ')).toBe('baidu')
    expect(normalizeSearchEngineKey('nonsense')).toBe(DEFAULT_SEARCH_ENGINE_KEY)
    expect(normalizeSearchEngineKey(null)).toBe(DEFAULT_SEARCH_ENGINE_KEY)
    expect(normalizeSearchEngineKey(42)).toBe(DEFAULT_SEARCH_ENGINE_KEY)
  })

  it('不同引擎生成不同前缀，查询词统一编码（空格与 & 不会串参数）', () => {
    expect(buildSearchUrl('抖店 后台', 'bing')).toBe('https://www.bing.com/search?q=' + encodeURIComponent('抖店 后台'))
    expect(buildSearchUrl('抖店 后台', 'baidu')).toBe('https://www.baidu.com/s?wd=' + encodeURIComponent('抖店 后台'))
    expect(buildSearchUrl('a&b=c', 'google')).toContain('a%26b%3Dc')
    // 未知引擎回落默认，不抛错
    expect(buildSearchUrl('x', 'unknown-engine')).toBe(buildSearchUrl('x', DEFAULT_SEARCH_ENGINE_KEY))
  })

  it('resolveSearchEngine 返回完整对象（label 供界面文案用）', () => {
    expect(resolveSearchEngine('sogou')).toMatchObject({ key: 'sogou', label: '搜狗' })
    expect(resolveSearchEngine('nope').key).toBe(DEFAULT_SEARCH_ENGINE_KEY)
  })
})

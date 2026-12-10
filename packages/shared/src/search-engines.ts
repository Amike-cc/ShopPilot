/**
 * 地址栏搜索引擎目录（2026-12-10）。
 *
 * 之前搜索地址是写死的必应；这里把"用哪个引擎"做成可配置项，同时保持**地址解析仍然纯函数**：
 * 调用方传 engineKey，拿回完整 URL，不在这里读设置、不依赖 electron/vue。
 *
 * 默认引擎是**百度**（2026-12-10 用户要求：搜索走百度）。目录顺序也把百度放第一位——
 * resolveSearchEngine 的兜底取 SEARCH_ENGINES[0]，两处必须同向，否则"默认值"和"兜底值"会打架。
 *
 * 只登记模板本身没有歧义的引擎：全部 https、都用查询串参数（不用 POST/表单），
 * 这样 `encodeURIComponent` 之后的词一定落在 search 参数里。
 */
export interface SearchEngine {
  key: string
  label: string
  /** 查询词直接拼在后面的前缀（完整 URL 前缀） */
  template: string
}

export const SEARCH_ENGINES: readonly SearchEngine[] = Object.freeze([
  { key: 'baidu', label: '百度', template: 'https://www.baidu.com/s?wd=' },
  { key: 'bing', label: '必应', template: 'https://www.bing.com/search?q=' },
  { key: 'google', label: 'Google', template: 'https://www.google.com/search?q=' },
  { key: 'sogou', label: '搜狗', template: 'https://www.sogou.com/web?query=' },
  { key: 'so360', label: '360 搜索', template: 'https://www.so.com/s?q=' }
])

export const DEFAULT_SEARCH_ENGINE_KEY = 'baidu'

/** 未知/空值一律回落到默认引擎：地址栏永远能搜，不因设置里存了脏值而失效。 */
export function normalizeSearchEngineKey(value: unknown): string {
  const key = String(value ?? '').trim().toLowerCase()
  return SEARCH_ENGINES.some(engine => engine.key === key) ? key : DEFAULT_SEARCH_ENGINE_KEY
}

export function resolveSearchEngine(value?: unknown): SearchEngine {
  const key = normalizeSearchEngineKey(value)
  return SEARCH_ENGINES.find(engine => engine.key === key) || SEARCH_ENGINES[0]
}

/** 生成搜索 URL；查询词按 URI 组件编码（空格→%20、&→%26，不会串参数）。 */
export function buildSearchUrl(query: unknown, engineKey?: unknown): string {
  const engine = resolveSearchEngine(engineKey)
  return engine.template + encodeURIComponent(String(query ?? ''))
}

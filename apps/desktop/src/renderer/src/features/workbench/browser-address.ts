/**
 * 地址栏输入解析（2026-11-17）。
 *
 * 浏览器核心行为：地址栏既能开网址，也能搜关键词。此前统一 `https://${输入}`，
 * 输入「拼多多 商家后台」会拼成一个打不开的域名，用户只能先开搜索引擎。
 *
 * 纯函数、零依赖，便于单测钉住「什么算网址、什么算搜索、什么必须拒绝」。
 */
import { DEFAULT_SEARCH_ENGINE_KEY, buildSearchUrl, resolveSearchEngine } from '@shared/search-engines'

export type BrowserAddressResolution =
  | { kind: 'empty' }
  | { kind: 'navigate'; url: string }
  | { kind: 'search'; url: string; query: string }
  | { kind: 'invalid'; reason: string }

/**
 * 默认搜索引擎的 URL 前缀。
 *
 * 具体用哪个引擎由设置 `browser.searchEngine` 决定（见 @shared/search-engines）；
 * 这个常量只是默认值的便捷导出，保留给不关心引擎的调用方与旧测试。
 */
export const BROWSER_SEARCH_BASE = resolveSearchEngine(DEFAULT_SEARCH_ENGINE_KEY).template

export function buildBrowserSearchUrl(query: string, engineKey?: string): string {
  return buildSearchUrl(query, engineKey)
}

function cleanInput(raw: string): string {
  return String(raw || '')
    .replace(/[\u200b-\u200d\ufeff]/g, '')
    .trim()
}

function hasScheme(value: string): boolean {
  return /^[a-z][a-z0-9+.-]*:/i.test(value)
}

function isLoopbackHostPort(hostPort: string): boolean {
  return /^(?:localhost|127(?:\.\d{1,3}){3}|\[::1\])(?::\d{1,5})?$/i.test(hostPort)
}

function navigate(url: string): BrowserAddressResolution {
  try {
    const parsed = new URL(url)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return { kind: 'invalid', reason: '浏览器只支持 http / https 地址' }
    }
    return { kind: 'navigate', url: parsed.toString() }
  } catch {
    return { kind: 'invalid', reason: '网址格式不正确' }
  }
}

export function resolveBrowserAddress(raw: string, engineKey?: string): BrowserAddressResolution {
  const input = cleanInput(raw)
  if (!input) return { kind: 'empty' }

  // localhost:3000 会被 scheme 正则误判成 "localhost:"，必须先认本机地址
  if (isLoopbackHostPort(input.split(/[/?#]/)[0])) return navigate(`http://${input}`)
  if (input.startsWith('//')) return navigate(`https:${input}`)

  if (hasScheme(input)) {
    if (/^https?:\/\//i.test(input)) return navigate(input)
    return { kind: 'invalid', reason: '浏览器只支持 http / https 地址' }
  }

  // 带空白（或中文句子）的输入不是网址：按搜索处理
  if (/\s/.test(input)) return { kind: 'search', url: buildSearchUrl(input, engineKey), query: input }

  const hostPort = input.split(/[/?#]/)[0]
  // 有域名点、且不是以点开头/结尾的怪串 → 当成网址补 https
  if (/^[^.\s]+\.[^.\s]+/.test(hostPort)) return navigate(`https://${input}`)
  // 单个词、数字、中文：按搜索处理（与 Chrome 地址栏一致）
  return { kind: 'search', url: buildSearchUrl(input, engineKey), query: input }
}

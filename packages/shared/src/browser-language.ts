/**
 * `navigator.languages` / `Accept-Language` 的统一口径。
 *
 * 旧实现无条件拼 `,en-US`：档案语言本身就是 `en-US` 时会得到
 * `['en-US', 'en-US']` 与 `Accept-Language: en-US,en-US` —— 重复项本身就是
 * 非真实浏览器的特征（2026-12-07 审查）。这里只在主语言不是英文时补 `en-US`。
 */
export function acceptLanguages(language: string | null | undefined): string[] | null {
  const lang = String(language || '').trim()
  if (!lang) return null
  if (lang.toLowerCase() === 'en-us' || lang.toLowerCase().startsWith('en-')) return [lang]
  return [lang, 'en-US']
}

export function acceptLanguageHeader(language: string | null | undefined): string | undefined {
  const list = acceptLanguages(language)
  return list ? list.join(',') : undefined
}

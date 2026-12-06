import { describe, expect, it } from 'vitest'
import { acceptLanguageHeader, acceptLanguages } from '../../packages/shared/src/browser-language'

describe('Accept-Language / navigator.languages 口径（2026-12-07 审查）', () => {
  it('非英文主语言补一个 en-US', () => {
    expect(acceptLanguages('zh-CN')).toEqual(['zh-CN', 'en-US'])
    expect(acceptLanguageHeader('zh-CN')).toBe('zh-CN,en-US')
    expect(acceptLanguages('ja-JP')).toEqual(['ja-JP', 'en-US'])
  })

  it('英文主语言不再重复追加 en-US', () => {
    expect(acceptLanguages('en-US')).toEqual(['en-US'])
    expect(acceptLanguageHeader('en-US')).toBe('en-US')
    expect(acceptLanguages('en-GB')).toEqual(['en-GB'])
  })

  it('空值不伪造语言', () => {
    expect(acceptLanguages('')).toBeNull()
    expect(acceptLanguages(null)).toBeNull()
    expect(acceptLanguageHeader(undefined)).toBeUndefined()
  })

  it('大小写不敏感', () => {
    expect(acceptLanguages('EN-us')).toEqual(['EN-us'])
  })
})

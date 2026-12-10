import { describe, expect, it } from 'vitest'
import {
  BROWSER_SEARCH_BASE,
  buildBrowserSearchUrl,
  resolveBrowserAddress
} from '../../apps/desktop/src/renderer/src/features/workbench/browser-address'
import {
  CLOSED_TAB_LIMIT,
  peekClosedTab,
  popClosedTab,
  pushClosedTab,
  shouldRememberClosedTab
} from '../../apps/desktop/src/main/browser/closed-tab-stack'

/**
 * 浏览器核心：地址栏解析与关闭标签页恢复栈（2026-11-17）。
 *
 * 地址栏口径（与 Chrome 一致）：像域名的补 https，localhost 用 http，
 * 其余单字/中文/带空格按搜索，非 http(s) scheme 明确拒绝。
 */
describe('地址栏：网址 / 搜索 / 拒绝', () => {
  it('域名补 https，保留路径与查询', () => {
    expect(resolveBrowserAddress('shop123.com')).toEqual({ kind: 'navigate', url: 'https://shop123.com/' })
    expect(resolveBrowserAddress('https://example.com/a?b=1')).toEqual({ kind: 'navigate', url: 'https://example.com/a?b=1' })
    expect(resolveBrowserAddress('  example.com/x  ')).toEqual({ kind: 'navigate', url: 'https://example.com/x' })
    expect(resolveBrowserAddress('//example.com/a')).toEqual({ kind: 'navigate', url: 'https://example.com/a' })
  })

  it('本机地址用 http（localhost / 127.0.0.1 / [::1] 带端口）', () => {
    expect(resolveBrowserAddress('localhost:3000')).toEqual({ kind: 'navigate', url: 'http://localhost:3000/' })
    expect(resolveBrowserAddress('127.0.0.1:8080/admin')).toEqual({ kind: 'navigate', url: 'http://127.0.0.1:8080/admin' })
    expect(resolveBrowserAddress('[::1]:5173')).toEqual({ kind: 'navigate', url: 'http://[::1]:5173/' })
  })

  it('中文、单个词、带空格的输入走搜索，并正确编码', () => {
    const first = resolveBrowserAddress('拼多多 商家后台')
    expect(first.kind).toBe('search')
    expect(first).toMatchObject({ query: '拼多多 商家后台' })
    expect((first as { url: string }).url).toBe(`${BROWSER_SEARCH_BASE}${encodeURIComponent('拼多多 商家后台')}`)
    // 指定引擎：前缀跟随所选引擎，编码口径不变
    const baidu = resolveBrowserAddress('抖店 后台', 'baidu')
    expect(baidu.kind).toBe('search')
    expect((baidu as { url: string }).url).toBe('https://www.baidu.com/s?wd=' + encodeURIComponent('抖店 后台'))
    // 未知引擎回落默认（百度）
    expect((resolveBrowserAddress('抖店', 'nope') as { url: string }).url).toBe(`${BROWSER_SEARCH_BASE}${encodeURIComponent('抖店')}`)
    const second = resolveBrowserAddress('抖店')
    expect(second.kind).toBe('search')
    expect(buildBrowserSearchUrl('a&b=c')).toContain('a%26b%3Dc')
  })

  it('空输入不动作；非 http(s) scheme 明确拒绝', () => {
    expect(resolveBrowserAddress('   ')).toEqual({ kind: 'empty' })
    expect(resolveBrowserAddress('javascript:alert(1)')).toMatchObject({ kind: 'invalid' })
    expect(resolveBrowserAddress('file:///C:/secret.txt')).toMatchObject({ kind: 'invalid' })
    expect(resolveBrowserAddress('about:blank')).toMatchObject({ kind: 'invalid' })
  })

  it('非法 http(s) 地址返回 invalid，不抛错', () => {
    expect(resolveBrowserAddress('https://')).toMatchObject({ kind: 'invalid' })
    expect(resolveBrowserAddress('http://exa mple.com')).toMatchObject({ kind: 'invalid' })
  })
})

describe('关闭标签页：恢复栈', () => {
  const entry = (url: string) => ({ url, title: url, closedAt: 1 })

  it('只记用户看得见的 http(s) 页；采集页/后台页/空白页不记', () => {
    expect(shouldRememberClosedTab({ url: 'https://a.com' })).toBe(true)
    expect(shouldRememberClosedTab({ url: 'http://a.com' })).toBe(true)
    expect(shouldRememberClosedTab({ url: 'about:blank' })).toBe(false)
    expect(shouldRememberClosedTab({ url: 'https://a.com', internal: true })).toBe(false)
    expect(shouldRememberClosedTab({ url: 'https://a.com', worker: true })).toBe(false)
  })

  it('后关的在栈顶，超过上限丢最旧的', () => {
    let stack = [] as ReturnType<typeof entry>[]
    for (let i = 1; i <= CLOSED_TAB_LIMIT + 3; i++) stack = pushClosedTab(stack, entry(`https://e${i}.com`))
    expect(stack).toHaveLength(CLOSED_TAB_LIMIT)
    expect(peekClosedTab(stack)?.url).toBe(`https://e${CLOSED_TAB_LIMIT + 3}.com`)
    expect(stack[0]?.url).toBe('https://e4.com')
  })

  it('pop 只弹栈顶；空栈不伪造记录', () => {
    const stack = [entry('https://a.com'), entry('https://b.com')]
    expect(popClosedTab(stack).map(item => item.url)).toEqual(['https://a.com'])
    expect(popClosedTab([])).toEqual([])
    expect(peekClosedTab([])).toBeNull()
  })
})

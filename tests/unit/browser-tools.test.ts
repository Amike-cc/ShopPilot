import { describe, expect, it } from 'vitest'
import {
  ACTIVE_DOWNLOAD_STATES,
  canControlDownload,
  clampTabKeepAliveLimit,
  clampWarmStoreLimit,
  downloadStateLabel,
  formatFindProgress,
  formatHistoryTime,
  isDownloadActiveState,
  isTerminalDownloadState,
  pdfFileName,
  tabKeepAliveLimitLabel,
  warmStoreLimitLabel
} from '@shared/browser-tools'

describe('下载状态口径', () => {
  it('暂停仍算进行中：不能因为暂停就释放页面/占用计数', () => {
    expect(ACTIVE_DOWNLOAD_STATES).toContain('paused')
    expect(isDownloadActiveState('paused')).toBe(true)
    expect(isTerminalDownloadState('paused')).toBe(false)
  })

  it('三个终态才允许回收 DownloadItem 引用', () => {
    for (const state of ['completed', 'cancelled', 'interrupted']) {
      expect(isTerminalDownloadState(state)).toBe(true)
      expect(isDownloadActiveState(state)).toBe(false)
    }
  })

  it('未知状态既不算进行中也不算终态（不猜、不误杀）', () => {
    expect(isDownloadActiveState('weird')).toBe(false)
    expect(isTerminalDownloadState('weird')).toBe(false)
  })

  it('只有进行中（含暂停）的下载才显示控制按钮', () => {
    expect(canControlDownload('progressing')).toBe(true)
    expect(canControlDownload('paused')).toBe(true)
    expect(canControlDownload('completed')).toBe(false)
    expect(canControlDownload('cancelled')).toBe(false)
  })

  it('文案如实：paused 是「已暂停」，不是「已完成」', () => {
    expect(downloadStateLabel('paused')).toBe('已暂停')
    expect(downloadStateLabel('completed')).toBe('已完成')
    expect(downloadStateLabel('interrupted')).toBe('中断')
    expect(downloadStateLabel('')).toBe('未知状态')
  })
})

describe('查找命中计数', () => {
  it('没命中统一 0/0', () => {
    expect(formatFindProgress(0, 0)).toBe('0/0')
    expect(formatFindProgress(undefined, undefined)).toBe('0/0')
    expect(formatFindProgress(-1, 2)).toBe('0/0')
  })

  it('有命中时展示 当前/总数', () => {
    expect(formatFindProgress(12, 3)).toBe('3/12')
    expect(formatFindProgress(12, 0)).toBe('0/12')
  })
})

describe('多店保活档位', () => {
  it('clamp 到 1–4：越界与脏值都收敛，不会出现 0 家或 99 家', () => {
    expect(clampWarmStoreLimit(2)).toBe(2)
    expect(clampWarmStoreLimit(1)).toBe(1)
    expect(clampWarmStoreLimit(4)).toBe(4)
    expect(clampWarmStoreLimit(0)).toBe(1)
    expect(clampWarmStoreLimit(9)).toBe(4)
    expect(clampWarmStoreLimit('3')).toBe(3)
    expect(clampWarmStoreLimit(null)).toBe(1)
    expect(clampWarmStoreLimit('abc')).toBe(1)
    expect(clampWarmStoreLimit(2.9)).toBe(2)
  })

  it('文案按每店 150MB 估算，便于用户预判内存代价', () => {
    expect(warmStoreLimitLabel(1)).toBe('1 家 · 约 150MB')
    expect(warmStoreLimitLabel(3)).toBe('3 家 · 约 450MB')
    expect(warmStoreLimitLabel(99)).toBe('4 家 · 约 600MB')
  })
})

describe('同店标签页保活档位', () => {
  it('clamp 到 1–6：默认 3，越界与脏值收敛', () => {
    expect(clampTabKeepAliveLimit(3)).toBe(3)
    expect(clampTabKeepAliveLimit(0)).toBe(1)
    expect(clampTabKeepAliveLimit(99)).toBe(6)
    expect(clampTabKeepAliveLimit('4')).toBe(4)
    expect(clampTabKeepAliveLimit(null)).toBe(3)
    expect(clampTabKeepAliveLimit('abc')).toBe(3)
    expect(clampTabKeepAliveLimit(2.9)).toBe(2)
  })

  it('文案按每标签页 110MB 估算', () => {
    expect(tabKeepAliveLimitLabel(1)).toBe('1 个/店 · 约 110MB')
    expect(tabKeepAliveLimitLabel(3)).toBe('3 个/店 · 约 330MB')
    expect(tabKeepAliveLimitLabel(99)).toBe('6 个/店 · 约 660MB')
  })
})

describe('另存为 PDF 的默认文件名', () => {
  it('用页面标题 + 当天日期，后缀固定 .pdf', () => {
    const name = pdfFileName('抖店 · 商品管理', Date.UTC(2026, 11, 10, 4, 0, 0))
    expect(name).toContain('抖店 · 商品管理')
    expect(name.endsWith('.pdf')).toBe(true)
  })

  it('页面标题里的 Windows 非法字符被替换，不产生非法路径', () => {
    const name = pdfFileName('a/b\\c:d*e?f"g<h>i|j', Date.UTC(2026, 0, 2))
    expect(name).not.toMatch(/[\\/:*?"<>|]/)
    expect(name.endsWith('.pdf')).toBe(true)
  })

  it('空标题/纯空白退化为「页面」；结尾点与空格被去掉', () => {
    expect(pdfFileName('   ')).toMatch(/^页面-\d{4}-\d{2}-\d{2}\.pdf$/)
    expect(pdfFileName('订单...')).toMatch(/^订单-\d{4}-\d{2}-\d{2}\.pdf$/)
  })

  it('超长标题被截断，文件名不会无限增长', () => {
    const name = pdfFileName('长'.repeat(400))
    expect(name.length).toBeLessThanOrEqual(120)
  })
})

describe('浏览历史时间文案', () => {
  const now = new Date(2026, 11, 10, 15, 30).getTime()

  it('今天只给时间（HH:mm）', () => {
    expect(formatHistoryTime(new Date(2026, 11, 10, 9, 5).getTime(), now)).toBe('09:05')
    expect(formatHistoryTime(new Date(2026, 11, 10, 0, 0).getTime(), now)).toBe('00:00')
  })

  it('昨天带「昨天」前缀（含跨零点的边界）', () => {
    expect(formatHistoryTime(new Date(2026, 11, 9, 23, 59).getTime(), now)).toBe('昨天 23:59')
    expect(formatHistoryTime(new Date(2026, 11, 9, 0, 0).getTime(), now)).toBe('昨天 00:00')
  })

  it('同年给「月-日」，跨年给完整日期', () => {
    expect(formatHistoryTime(new Date(2026, 0, 2, 8, 7).getTime(), now)).toBe('01-02 08:07')
    expect(formatHistoryTime(new Date(2025, 11, 31, 22, 0).getTime(), now)).toBe('2025-12-31 22:00')
  })
})

import { describe, expect, it } from 'vitest'
import { ASKABLE_PERMISSIONS, isAskablePermission, normalizeOrigin, permissionLabel } from '../../apps/desktop/src/main/services/site-permissions'

describe('站点权限口径', () => {
  it('只有 media / notifications 会询问用户，其余仍按安全默认拒绝', () => {
    expect(ASKABLE_PERMISSIONS).toEqual(['media'])
    expect(isAskablePermission('media')).toBe(true)
    // 通知不在询问名单里：Chromium 的检查层无法表达"待询问"，放行等于未经确认就授权
    for (const other of ['notifications', 'geolocation', 'midi', 'hid', 'serial', 'usb', 'display-capture', 'openExternal']) {
      expect(isAskablePermission(other), other).toBe(false)
    }
  })

  it('权限文案按 mediaTypes 细分（摄像头 / 麦克风 / 两者）', () => {
    expect(permissionLabel('media', ['video'])).toBe('摄像头')
    expect(permissionLabel('media', ['audio'])).toBe('麦克风')
    expect(permissionLabel('media', ['audio', 'video'])).toBe('摄像头和麦克风')
    expect(permissionLabel('media')).toBe('摄像头/麦克风')
    expect(permissionLabel('notifications')).toBe('桌面通知')
    // 未知权限原样返回，不编造中文
    expect(permissionLabel('geolocation')).toBe('geolocation')
  })

  it('origin 归一：只认 http/https，其余（file/about/data）返回 null', () => {
    expect(normalizeOrigin('https://fxg.jinritemai.com/ffa/home?x=1')).toBe('https://fxg.jinritemai.com')
    expect(normalizeOrigin('http://127.0.0.1:8080/a')).toBe('http://127.0.0.1:8080')
    expect(normalizeOrigin('about:blank')).toBeNull()
    expect(normalizeOrigin('file:///C:/x.html')).toBeNull()
    expect(normalizeOrigin('')).toBeNull()
  })
})

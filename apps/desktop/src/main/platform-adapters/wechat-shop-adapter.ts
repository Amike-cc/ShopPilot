import type { PlatformDef } from '@shared/constants/platforms'
import { businessProfileFor } from '@shared/constants/business'
import { DomPlatformAdapter } from './dom-platform-adapter'

const WECHAT_SHOP_HOST = 'store.weixin.qq.com'
/** 项目里已实测的微信小店登录过期文案。 */
const KNOWN_EXPIRED_TEXT = /登录超时|请重新\s*登录|扫码进入我的小店/

/**
 * 微信小店 Adapter：只做登录检测。
 *
 * 正向证据来自实测档案 `BUSINESS_PROFILES['微信小店']`（实测 2026-09-13）——后台首页「经营数据」区，
 * 整页在 `<micro-app shadowdom>` 的 ShadowRoot 内，因此锚点查找全部走 deep。
 */
export class WeChatShopAdapter extends DomPlatformAdapter {
  constructor(platform: PlatformDef) {
    super(platform, {
      profile: businessProfileFor(platform.name),
      probe: { hosts: [WECHAT_SHOP_HOST], expiredText: KNOWN_EXPIRED_TEXT },
      adapterVersion: 'wechat-shop-dom-v1'
    })
  }
}

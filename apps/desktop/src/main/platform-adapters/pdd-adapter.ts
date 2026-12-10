import type { PlatformDef } from '@shared/constants/platforms'
import { businessProfileFor } from '@shared/constants/business'
import { DomPlatformAdapter } from './dom-platform-adapter'

const PDD_HOST = 'mms.pinduoduo.com'

/**
 * 拼多多 Adapter：只做登录检测。
 *
 * 正向证据来自已实测的档案锚点（首页卡片：成交金额 / 成交订单数）。
 * 登录/验证页文案未实测，因此不登记否定判据——拿不到证据就返回 UNKNOWN，不猜。
 */
export class PddAdapter extends DomPlatformAdapter {
  constructor(platform: PlatformDef) {
    super(platform, {
      profile: businessProfileFor(platform.name),
      probe: { hosts: [PDD_HOST] },
      adapterVersion: 'pdd-dom-v1'
    })
  }
}

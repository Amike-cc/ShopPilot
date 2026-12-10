/**
 * 已实测平台（微信小店 / 快手小店 / 抖店 / 拼多多）的 DOM 基类：**只负责登录检测**。
 *
 * 登录检测的证据分两类，**明确证据优先**：
 *   ① 否定证据（页面自己说没登录）：命中 probe 里的 loginPath / verifyText / expiredText
 *      → LOGIN_REQUIRED / VERIFY_REQUIRED；
 *   ② 肯定证据：档案里登记的锚点（`BUSINESS_PROFILES`，每个平台都记录了实测日期与锚点文案）
 *      真的渲染出来了 → LOGGED_IN。
 *
 * 两类都不成立 → UNKNOWN：**不猜**。只凭"主机对得上"绝不返回 LOGGED_IN。
 *
 * 2026-12 删除经营总览/数据分析/经营指标自动采集时，这里原先还带着经营数据采集与证据自检；
 * 采集实现已整段删除，**登录检测必须原样留下**——全项目唯一把店铺置为 online 的路径就是
 * 本类返回 LOGGED_IN（2026-09-30 实测过的故障：退回只看否定证据，登录成功了界面还一直显示离线）。
 */
import type { PlatformDef } from '@shared/constants/platforms'
import type { BusinessProfile } from '@shared/constants/business'
import type { PlatformLoginResult } from '@shared/contracts/platform-adapter'
import type { PlatformAdapter, PlatformAdapterContext } from './platform-adapter'
import { createLoginResult, LOGIN_DETECTION_ONLY_CAPABILITIES } from './platform-adapter'

/** 页面句柄：只用到 executeJavaScript（脚本在页面里跑，只把布尔/长度带回 Main）。 */
export interface PageHandle {
  executeJavaScript(script: string, userGesture?: boolean): Promise<unknown>
}

export interface PlatformLoginProbe {
  /**
   * 允许的 host，**精确匹配（不做后缀模糊）**。
   *
   * 为什么是列表而不是单个字符串：同一家平台的商家后台常由多个域名承载。实测 2026-09-30：
   * 快手小店的店铺平时停在 `https://s.kwaixiaodian.com/zone/home`（页面标题「快手小店」，
   * 页面上有店铺名/商户 ID/商家后台导航），而档案页在 `syt.kwaixiaodian.com`——只登记一个域名时，
   * 停在另一个域名上的店铺永远返回 `PAGE_NOT_RECOGNIZED`，于是"登录成功了，界面还一直显示离线"。
   */
  hosts: readonly string[]
  /** 明确的登录/过期页面文案；命中即 LOGIN_REQUIRED（复用项目已有实测文案） */
  expiredText?: RegExp
  /** 明确的"需要安全验证"文案 */
  verifyText?: RegExp
  /** 登录/验证页路径特征 */
  loginPath?: RegExp
}

export interface DomAdapterOptions {
  /** 已实测档案；只用到其中的锚点文案（正向登录证据）。null = 该平台未实测，只能落到 UNKNOWN。 */
  profile: BusinessProfile | null
  probe: PlatformLoginProbe
  adapterVersion: string
}

export abstract class DomPlatformAdapter implements PlatformAdapter {
  readonly adapterName: string
  readonly adapterVersion: string
  readonly platform: string
  protected readonly profile: BusinessProfile | null
  private readonly probe: PlatformLoginProbe

  constructor(platform: PlatformDef, options: DomAdapterOptions) {
    this.platform = platform.name
    this.adapterName = `${platform.name}DomAdapter`
    this.adapterVersion = options.adapterVersion
    this.profile = options.profile
    this.probe = options.probe
  }

  supports(platform: string): boolean { return platform === this.platform }

  /** 能力位只描述**真实实现边界**：本类只做登录检测。 */
  getCapabilities() {
    return LOGIN_DETECTION_ONLY_CAPABILITIES
  }

  /**
   * 登录检测。证据分两类，**明确证据优先**：
   *   ① 否定证据（页面自己说没登录）：命中 loginPath / verifyText / expiredText
   *      → LOGIN_REQUIRED / VERIFY_REQUIRED；
   *   ② 肯定证据：档案里登记的锚点真的渲染出来了（未登录时平台挡在登录页/
   *      选角色页，那些页面不会有成交金额这类卡片）→ LOGGED_IN。
   *
   * 两类都不成立 → UNKNOWN：**不猜**。只凭"主机对得上"绝不返回 LOGGED_IN（未登录时平台
   * 同样会在这个主机上给出登录页），"当前页恰好不是档案页"也同样是 UNKNOWN——这
   * 两种情况由调用方按"没拿到证据"处理，不得据此断言离线。
   */
  async detectLoginStatus(context: PlatformAdapterContext): Promise<PlatformLoginResult> {
    let url: URL
    try { url = new URL(context.currentUrl) } catch {
      return createLoginResult(context, 'UNKNOWN', 'PAGE_NOT_READY', 'NONE')
    }
    if (!this.probe.hosts.includes(url.hostname.toLowerCase())) {
      return createLoginResult(context, 'UNKNOWN', 'PAGE_NOT_RECOGNIZED', 'URL')
    }
    if (this.probe.loginPath && this.probe.loginPath.test(url.pathname)) {
      return createLoginResult(context, 'LOGIN_REQUIRED', 'EXPLICIT_LOGIN_PAGE', 'URL')
    }
    const wc = context.webContents
    if (!wc || wc.isDestroyed()) return createLoginResult(context, 'UNKNOWN', 'PAGE_NOT_READY', 'NONE')
    // 正则**在页面里**执行，只把布尔判断带回 Main：页面正文不进主进程内存、不进日志。
    // 这是既有平台适配层一直遵守的约定（`pageTextMatches`），不要图省事改成回传 innerText。
    if (this.probe.verifyText) {
      const verifying = await this.pageTextMatches(wc, this.probe.verifyText)
      if (verifying === true) return createLoginResult(context, 'VERIFY_REQUIRED', 'EXPLICIT_VERIFY_PAGE', 'DOM')
    }
    if (this.probe.expiredText) {
      const expired = await this.pageTextMatches(wc, this.probe.expiredText)
      if (expired === true) return createLoginResult(context, 'LOGIN_REQUIRED', 'EXPLICIT_LOGIN_PAGE', 'DOM')
    }
    // 正向证据：档案里登记的锚点**真的渲染出来了**（见 anyProfileAnchorRendered 的说明）。
    // 放在最后：明确的登录页/验证页证据优先，不能被"页面上恰好有同名字样"翻过来。
    if (await this.anyProfileAnchorRendered(wc)) {
      return createLoginResult(context, 'LOGGED_IN', 'PROFILE_ANCHOR_RENDERED', 'DOM')
    }
    return createLoginResult(context, 'UNKNOWN', 'DETECTION_EVIDENCE_INSUFFICIENT', 'DOM')
  }

  /**
   * 正向证据：档案里登记的锚点真的渲染在页面上 → 已登录。
   *
   * 为什么"锚点在"就能证明登录：这些锚点就是店铺首页/经营数据页上的指标卡片（成交金额 /
   * 成交订单数 / 退款金额…）。未登录时平台把访问挡在登录页或选角色页，那种页面根本不会渲染
   * 这些卡片——而它们已被上面的 loginPath / verifyText / expiredText 判据拦走（明确证据优先）。
   *
   * 为什么只判文案在不在、不去读值：登录检测只回答"这个页面能不能用"，
   * 值对不对是业务数据的事；读值要轮询、要处理周期控件，放进检测既慢又容易假阴性。
   *
   * 这不是"猜"：锚点来自 BUSINESS_PROFILES 的**实测档案**，档案没登记的平台
   * （profile 为 null）直接返回 false，仍然只能落到 UNKNOWN。
   */
  private async anyProfileAnchorRendered(wc: PageHandle): Promise<boolean> {
    const anchors = this.profile?.metrics || []
    for (const anchor of anchors) {
      if (await this.pageHasTextDeep(wc, anchor.anchorText)) return true
    }
    return false
  }

  /** 在页面内跑正则，只回布尔；页面不可读时返回 null（区别于"不匹配"）。 */
  private async pageTextMatches(wc: PageHandle, pattern: RegExp): Promise<boolean | null> {
    const script = `(() => {
      const text = String(document.body ? document.body.innerText : '');
      const re = new RegExp(${JSON.stringify(pattern.source)}, ${JSON.stringify(pattern.flags)});
      return re.test(text);
    })()`
    try {
      const result = await wc.executeJavaScript(script, true)
      if (typeof result === 'boolean') return result
      return result == null ? null : Boolean(result)
    } catch { return null }
  }

  /** 在页面（含 ShadowRoot）里找一段文案，只回布尔；页面不可读时按"没找到"处理。 */
  private async pageHasTextDeep(wc: PageHandle, text: string): Promise<boolean> {
    const script = `(() => {
      const want = ${JSON.stringify(text)};
      if (String(document.body ? document.body.innerText : '').includes(want)) return true;
      const walk = (root) => {
        for (const el of root.querySelectorAll('*')) {
          if (!el.shadowRoot) continue;
          if (String(el.shadowRoot.textContent || '').includes(want)) return true;
          if (walk(el.shadowRoot)) return true;
        }
        return false;
      };
      return walk(document);
    })()`
    try { return (await wc.executeJavaScript(script, true)) === true } catch { return false }
  }
}

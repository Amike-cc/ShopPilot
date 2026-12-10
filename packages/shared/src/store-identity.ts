/**
 * 店铺身份判据（2026-12-10 审查 P2-1）：导入判重与手工建店/改名必须用同一把尺子。
 *
 * 为什么是「名称 + 平台 + 后台地址」：这三项相同就已经是同一家店；
 * 只看名称会把「同名不同平台」（比如抖音和小店都叫旗舰店）误判成重复，
 * 只看地址又挡不住"同一后台地址下确实有两家独立店铺"的少见情况（允许靠改名区分）。
 *
 * 全部归一成小写并去首尾空白：用户在 CSV 里写「 柚子货架 」和界面里写「柚子货架」是一回事。
 */
export interface StoreIdentityInput { name: string; platform: string; adminUrl: string }

export function storeIdentityKey(input: StoreIdentityInput): string {
  const name = String(input?.name ?? '').trim().toLowerCase()
  const platform = String(input?.platform ?? '').trim().toLowerCase()
  const adminUrl = String(input?.adminUrl ?? '').trim().toLowerCase()
  return `${name}\u0000${platform}\u0000${adminUrl}`
}

/** 两个店铺是否同一身份（用于建店/改名查重） */
export function isSameStoreIdentity(a: StoreIdentityInput, b: StoreIdentityInput): boolean {
  return storeIdentityKey(a) === storeIdentityKey(b)
}

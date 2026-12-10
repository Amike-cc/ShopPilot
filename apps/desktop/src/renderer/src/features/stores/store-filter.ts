/**
 * 店铺列表筛选（2026-12-10 审查 P2-2）。
 *
 * 抽成纯函数的原因：搜索范围是"用户按什么找店"的产品决定，写死在页面 computed 里
 * 既没法测，也容易被下一处改动悄悄收窄。现在覆盖名称/平台/地址/分组/标签/负责人/
 * 地区/外部编码/营业执照主体/信用代码/备注——按主体或按负责人找店是真实场景。
 */
export interface StoreSearchable {
  name?: string | null
  platform?: string | null
  adminUrl?: string | null
  groupName?: string | null
  tags?: readonly string[] | null
  owner?: string | null
  region?: string | null
  externalCode?: string | null
  licenseName?: string | null
  licenseNo?: string | null
  notes?: string | null
}

export interface StoreListFilter {
  query: string
  platform: string
  /** 分组名；__ungrouped__ 表示"未分组" */
  group: string
}

export function storeSearchText(store: StoreSearchable): string {
  return [
    store.name, store.platform, store.adminUrl, store.groupName,
    ...(store.tags || []),
    store.owner, store.region, store.externalCode, store.licenseName, store.licenseNo, store.notes
  ]
    .filter(value => value !== null && value !== undefined && String(value).trim() !== '')
    .map(value => String(value))
    .join(' ')
    .toLowerCase()
}

export function matchesStoreFilters(store: StoreSearchable, filter: StoreListFilter): boolean {
  const q = String(filter.query || '').trim().toLowerCase()
  const matchesQuery = !q || storeSearchText(store).includes(q)
  const matchesPlatform = !filter.platform || store.platform === filter.platform
  const matchesGroup = !filter.group
    || (filter.group === '__ungrouped__' ? !store.groupName : store.groupName === filter.group)
  return matchesQuery && matchesPlatform && matchesGroup
}

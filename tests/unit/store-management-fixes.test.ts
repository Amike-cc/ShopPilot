/**
 * 店铺管理审查修复（2026-12-10）：身份判重、搜索范围、归档收口与危险操作确认。
 *
 * 纯函数用真实输入锁行为；"归档必须在主进程收口"这类跨模块约束用源码断言锁住——
 * 它们一旦被删掉，界面照常工作，只有任务/Agent 那条路会悄悄退化，实测很难发现。
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { isSameStoreIdentity, storeIdentityKey } from '../../packages/shared/src/store-identity'
import { matchesStoreFilters, storeSearchText } from '../../apps/desktop/src/renderer/src/features/stores/store-filter'
import { STORE_STATUS_LABEL, storeStatusLabel } from '../../packages/shared/src/enums/store-status'

const manager = readFileSync('apps/desktop/src/main/stores/store-manager.ts', 'utf8')
const handlers = readFileSync('apps/desktop/src/main/ipc/store-handlers.ts', 'utf8')
const core = readFileSync('apps/desktop/src/main/browser/window-browser-core.ts', 'utf8')
const runner = readFileSync('apps/desktop/src/main/tasks/task-runner-execute.ts', 'utf8')
const page = readFileSync('apps/desktop/src/renderer/src/features/workbench/UnifiedStorePage.vue', 'utf8')

describe('店铺身份判据', () => {
  it('名称 + 平台 + 地址归一后相同才算同一家店', () => {
    const base = { name: '柚子货架', platform: '拼多多', adminUrl: 'https://mms.pinduoduo.com' }
    expect(isSameStoreIdentity(base, { name: ' 柚子货架 ', platform: '拼多多', adminUrl: 'https://mms.pinduoduo.com' })).toBe(true)
    expect(isSameStoreIdentity(base, { ...base, platform: '快手小店' })).toBe(false)
    expect(isSameStoreIdentity(base, { ...base, adminUrl: 'https://mms.pinduoduo.com/login' })).toBe(false)
    expect(isSameStoreIdentity(base, { ...base, name: '柚子货架2' })).toBe(false)
  })

  it('大小写不敏感（CSV 与界面两种写法算同一家）', () => {
    expect(storeIdentityKey({ name: 'ABC Shop', platform: 'Shopee', adminUrl: 'HTTPS://X.COM' }))
      .toBe(storeIdentityKey({ name: 'abc shop', platform: 'shopee', adminUrl: 'https://x.com' }))
  })
})

describe('店铺搜索范围', () => {
  const store = {
    name: '柚子货架',
    platform: '拼多多',
    adminUrl: 'https://mms.pinduoduo.com',
    groupName: '华东区',
    tags: ['主账号', '售后'],
    owner: '张三',
    region: '上海',
    externalCode: 'EXT-001',
    licenseName: '上海柚子科技有限公司',
    licenseNo: '91310000MA1FL0000X',
    notes: '夜间客服交接'
  }

  it('按负责人 / 执照主体 / 信用代码 / 地区 / 外部编码 / 备注都能搜到（此前搜不到）', () => {
    for (const query of ['张三', '上海柚子', '91310000MA1FL0000X', '上海', 'EXT-001', '夜间客服']) {
      expect(matchesStoreFilters(store, { query, platform: '', group: '' }), query).toBe(true)
    }
  })

  it('平台与分组筛选照旧，__ungrouped__ 命中未分组', () => {
    expect(matchesStoreFilters(store, { query: '', platform: '拼多多', group: '华东区' })).toBe(true)
    expect(matchesStoreFilters(store, { query: '', platform: '抖店', group: '' })).toBe(false)
    expect(matchesStoreFilters(store, { query: '', platform: '', group: '__ungrouped__' })).toBe(false)
    expect(matchesStoreFilters({ name: '无分组店' }, { query: '', platform: '', group: '__ungrouped__' })).toBe(true)
  })

  it('搜索串包含以上字段且空值不产生噪声', () => {
    expect(storeSearchText(store)).toContain('张三')
    expect(storeSearchText({ name: 'x' })).toBe('x')
  })
})

describe('状态文案', () => {
  it('未配置与离线分开（此前 incomplete 也显示离线）', () => {
    expect(storeStatusLabel('incomplete')).toBe('未配置')
    expect(storeStatusLabel('offline')).toBe('离线')
    expect(STORE_STATUS_LABEL.archived).toBe('已归档')
  })
})

describe('主进程收口（源码约束）', () => {
  it('归档先关运行时并广播状态事件', () => {
    const at = manager.indexOf('export function archiveStore')
    const archiveBlock = manager.slice(at, at + 1600)
    expect(archiveBlock).toContain('releaseStoreRuntime(storeId)')
    expect(archiveBlock).toContain('emitStoreStatusChanged(storeId, StoreStatus.ARCHIVED)')
    expect(manager).toContain('emitStoreStatusChanged(storeId, StoreStatus.OFFLINE)')
  })

  it('已归档店铺不能再开浏览器、任务也不再派单，且错误码可识别', () => {
    expect(core).toContain('STORE_ARCHIVED')
    expect(runner).toContain('STORE_ARCHIVED')
    const browserHandlers = readFileSync('apps/desktop/src/main/ipc/browser-handlers.ts', 'utf8')
    expect(browserHandlers).toContain("ERROR_CODES.STORE_ARCHIVED.code")
  })

  it('建店与改名都查重，且新店排在最后', () => {
    expect(manager).toContain('findDuplicateStore')
    expect(manager).toContain('STORE_DUPLICATE')
    expect(manager).toContain('MAX(sort_order)')
    expect(handlers).toContain('STORE_DUPLICATE')
  })
})

describe('界面约束', () => {
  it('彻底删除要求输入店铺名；导出前提示敏感信息', () => {
    expect(page).toContain('bulkConfirm.requireText')
    expect(page).toContain('store-confirm-input')
    expect(page).toContain('}, store.name)')
    expect(page).toContain('导出为明文 CSV')
  })

  it('卡片标题有 tooltip、直连用中性色、平台变更给提示', () => {
    expect(page).toContain('<strong :title="store.name">')
    expect(page).toContain("proxyMode === 'direct' ? 'neutral' : 'ok'")
    expect(page).toContain('.iso-pill.neutral')
    expect(page).toContain('store-edit-platform-warn')
  })

  it('搜索框提示已说明扩到负责人/执照', () => {
    expect(page).toContain('负责人、执照')
  })
})

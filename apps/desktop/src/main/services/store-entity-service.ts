/**
 * 店铺主体（营业执照）写回服务。
 *
 * 数据来源只有一个：任务 `entity.*` 快照（采集在任务里做，本服务**不做任何页面操作**）。
 * 写入规则（宁可少填，不可填错——错一个公司就是错票）：
 *  - 店铺该字段空着 → 写入；
 *  - 已填且与平台一致 → 不动，报 same；
 *  - 已填但与平台不同 → **不覆盖**，把两个值都回报给界面，由用户判断；
 *  - 平台给的是掩码 / 形态不对 → 不写，如实说明（实测微信的信用代码是掩码）。
 *
 * 2026-12：经营总览页删除时，原先放在 services/overview-service.ts 里的本组函数搬到这里
 * （页面与概览/数据分析聚合都已删除，主体写回仍是店铺管理要用到的能力，不能跟着页面一起消失）。
 */
import { getDatabase } from '../db/database'
import * as StoreManager from '../stores/store-manager'
import { writeAudit } from './audit-logger'
import { ENTITY_METRIC_NAME, ENTITY_METRIC_NO, entityProfileFor, entityUnsupportedNote } from '@shared/constants/entity'
import { decideLicenseWrite } from '@shared/store-license'

/** 各店铺最近一次采到的**主体信息**（entity.name / entity.no 快照）；没有就返回空表。 */
export function collectEntities(): Map<string, { name: string | null; no: string | null; capturedAt: number | null }> {
  const db = getDatabase()
  const rows = db.prepare(`
    SELECT store_id, metric, value_json, captured_at FROM (
      SELECT store_id, metric, value_json, captured_at,
             ROW_NUMBER() OVER (PARTITION BY store_id, metric ORDER BY rowid DESC) AS rn
      FROM store_snapshots WHERE metric IN (?, ?)
    ) WHERE rn = 1
  `).all(ENTITY_METRIC_NAME, ENTITY_METRIC_NO) as any[]
  const out = new Map<string, { name: string | null; no: string | null; capturedAt: number | null }>()
  for (const r of rows) {
    let v: any = r.value_json
    try { v = JSON.parse(r.value_json) } catch { /* 保底原样 */ }
    const text = String(v ?? '').trim()
    const hit = out.get(r.store_id) || { name: null, no: null, capturedAt: null }
    if (r.metric === ENTITY_METRIC_NAME && text) hit.name = text
    if (r.metric === ENTITY_METRIC_NO && text) hit.no = text
    if (r.captured_at && (!hit.capturedAt || r.captured_at > hit.capturedAt)) hit.capturedAt = r.captured_at
    out.set(r.store_id, hit)
  }
  return out
}

/**
 * 把**已经采到的**店铺主体写进 stores.license_name / license_no，并如实回报每一家的情况。
 * 只读快照、只改这两列。
 */
export function applyEntityToStores(storeIds?: readonly string[]) {
  const db = getDatabase()
  const selected = [...new Set((storeIds || []).filter(Boolean))]
  const stores = (selected.length
    ? db.prepare(`SELECT id, name, platform, license_name, license_no FROM stores WHERE deleted_at IS NULL AND id IN (${selected.map(() => '?').join(',')}) ORDER BY platform, name`).all(...selected)
    : db.prepare(`SELECT id, name, platform, license_name, license_no FROM stores WHERE deleted_at IS NULL ORDER BY platform, name`).all()) as any[]
  const entities = collectEntities()
  const rows = stores.map(s => {
    const profile = entityProfileFor(s.platform)
    const base = { storeId: s.id, storeName: s.name, platform: s.platform }
    if (!profile) {
      return { ...base, status: 'unsupported' as const, note: entityUnsupportedNote(s.platform) }
    }
    const got = entities.get(s.id) || null
    if (!got || (!got.name && !got.no)) {
      return { ...base, status: 'no-data' as const, note: '没有采到该店的主体信息（个人店铺本来就没有这两行；页面上读不到时不会写入任何值，可再派一次主体采集任务）' }
    }
    const decision = decideLicenseWrite({ licenseName: s.license_name, licenseNo: s.license_no }, got)
    if (Object.keys(decision.write).length) {
      StoreManager.updateStore({ storeId: s.id, patch: decision.write })
    }
    return {
      ...base,
      status: decision.action,
      entity: { name: got.name, no: got.no, capturedAt: got.capturedAt, source: profile.pageUrl, measuredAt: profile.measuredAt },
      written: decision.write,
      conflicts: decision.conflicts,
      rejected: decision.rejected
    }
  })
  const filled = rows.filter(r => r.status === 'fill').length
  writeAudit('store.licenseFromEntity', 'success', { requestId: JSON.stringify({ filled, total: rows.length }) })
  return { appliedAt: Date.now(), filled, rows }
}

/** 智能体 insight 结果形状（与其它 Agent 动作的结果记录一致）。 */
export interface EntityApplyInsight {
  status: 'SUCCEEDED' | 'PARTIAL' | 'FAILED' | 'NOT_VERIFIED' | 'WAITING_CONFIRMATION'
  reasonCode: string
  safeMessage: string
  summary: Record<string, unknown>
  evidence: { source: string; capturedAt: number; counts?: Record<string, number> }
}

/**
 * 单店主体回填（Agent 动作 `entityApply` 用）。与 IPC 已删除前的口径一致：
 * 未确认 → WAITING_CONFIRMATION；冲突保留原值并回报 PARTIAL。
 */
export function applyEntityForAgent(input: { storeId: string; confirmed: boolean }): EntityApplyInsight {
  if (!input.confirmed) return { status: 'WAITING_CONFIRMATION', reasonCode: 'CONFIRMATION_REQUIRED', safeMessage: '主体回填需要人工确认；冲突字段不会覆盖', summary: { storeId: input.storeId }, evidence: { source: 'entity_snapshots', capturedAt: Date.now(), counts: { written: 0 } } }
  const applied = applyEntityToStores([input.storeId])
  const row = applied.rows.find((item: any) => item.storeId === input.storeId) as any
  if (!row) return { status: 'FAILED', reasonCode: 'STORE_NOT_FOUND', safeMessage: '目标店铺不存在', summary: { storeId: input.storeId }, evidence: { source: 'entity_snapshots', capturedAt: Date.now(), counts: { written: 0 } } }
  const written = Object.keys(row.written || {}).length
  const conflicts = (row.conflicts || []).length
  return {
    status: conflicts ? 'PARTIAL' : 'SUCCEEDED',
    reasonCode: conflicts ? 'ENTITY_CONFLICT_PRESERVED' : 'ENTITY_APPLIED',
    safeMessage: conflicts ? '主体存在冲突，已保留原值并提示人工处理' : '主体回填已完成',
    summary: { ...row, writtenFields: written, conflictCount: conflicts },
    evidence: { source: 'entity_snapshots_and_stores', capturedAt: Date.now(), counts: { written, conflicts } }
  }
}

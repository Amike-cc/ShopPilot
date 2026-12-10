import { activateTab, closeTab, createTab, displayStore, getActiveTabId, getStoreTabs, getTabWebContents, openStoreBrowser, setStoreTaskActivity, waitForTabWebContents } from '../../browser/window-manager'
import { getStore } from '../../stores/store-manager'
import { StoreStatus } from '@shared/enums/store-status'
import { logMain } from '../logger'
import {
  KUAISHOU_COLLECT_PAGE,
  KUAISHOU_COLLECT_URL_MARKER,
  KUAISHOU_FIELDS,
  KUAISHOU_PERIODS,
  evaluateKuaishouPeriod,
  kuaishouCollectPreviewSchema,
  normalizeKuaishouValue,
  type KuaishouCollectPeriod,
  type KuaishouCollectPreview,
  type KuaishouCollectValue,
  type KuaishouPeriod
} from '@shared/kuaishou-collect'
import { kuaishouPointScript, kuaishouStateScript } from './kuaishou-page-scripts'

/**
 * 快手小店只读经营数据采集（P2.1 预览）。
 *
 * 设计边界（与 P2.0 空跑结论一致）：
 *  - 借采集专用页（隐藏挂载、保留布局），不碰用户正在看的标签页；
 *  - 先确认 documentElement.clientWidth > 0，否则 STORE_NOT_VISIBLE 零写入；
 *  - 周期判据以页面日期范围优先，选中态仅作兜底且排除 hover；
 *  - 成交退款订单数的「-」映射 null，不写 0；
 *  - 本文件只读数、只返回预览：落库（store_snapshots + 元数据）与审计在 kuaishou-collect-service 里，
 *    两者不共享状态（页面句柄每次都重新取）。
 */

const LAYOUT_WAIT_MS = 10000
const PAGE_WAIT_MS = 45000
const SETTLE_MS = 6000
const PERIOD_SETTLE_MS = 3500

export class KuaishouCollectError extends Error {
  constructor(public code: string, message: string) {
    super(message)
    this.name = 'KuaishouCollectError'
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}

/** 页面脚本可能因页面卡住永不返回；每个 executeJavaScript 都必须有上限。 */
function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_resolve, reject) => setTimeout(() => reject(new KuaishouCollectError('TIMEOUT', label + ' 超时')), ms))
  ])
}

function step(name: string): void {
  logMain('info', '[kuaishou-collect] ' + name)
}

type DomControl = { label: string; found: boolean; color?: string; bg?: string; hover?: boolean }
type DomField = { label: string; found: boolean; raw: string | null }
type DomState = { url: string; clientW: number; clientH: number; dateText: string; controls: DomControl[]; fields: DomField[] }
/** 每步重新取 webContents：渲染层重挂会换 guest，缓存旧句柄会让脚本永远超时。 */
type WcGetter = () => Electron.WebContents
/** 页面求值通道：优先走 debugger 的 CDP Runtime.evaluate（实测该页 executeJavaScript 会挂住）。 */
type EvalPage = (expression: string, timeoutMs?: number) => Promise<unknown>

function createEvalPage(getWc: WcGetter): EvalPage {
  return async (expression: string, timeoutMs = 6000) => {
    const wc = getWc()
    try {
      if (!wc.debugger.isAttached()) wc.debugger.attach('1.3')
      const result = await withTimeout(
        wc.debugger.sendCommand('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }),
        timeoutMs,
        'debugger-eval'
      ) as { exceptionDetails?: unknown; result?: { value?: unknown } } | null
      if (result && result.exceptionDetails) throw new Error('Runtime.evaluate 返回异常')
      return result && result.result ? result.result.value : undefined
    } catch {
      // debugger 被占用/不可用时退回原通道；它仍带超时，不会挂住 IPC。
      return await withTimeout(wc.executeJavaScript(expression, true), timeoutMs, 'js-eval')
    }
  }
}

function assertState(raw: unknown): DomState {
  const state = raw as DomState
  if (!state || typeof state.clientW !== 'number' || typeof state.clientH !== 'number' || !Array.isArray(state.controls) || !Array.isArray(state.fields)) {
    throw new KuaishouCollectError('PAGE_CHANGED', '页面结构已变化，读不到日期/指标区域')
  }
  return state
}

async function waitForLayout(getWc: WcGetter, evalPage: EvalPage): Promise<void> {
  const deadline = Date.now() + LAYOUT_WAIT_MS
  for (;;) {
    const wc = getWc()
    if (wc.isDestroyed()) throw new KuaishouCollectError('BROWSER_CLOSED', '店铺页面已关闭')
    const size = await evalPage('({w:document.documentElement.clientWidth,h:document.documentElement.clientHeight})', 2000).catch(() => null) as { w?: number; h?: number } | null
    if (size && Number(size.w) >= 50 && Number(size.h) >= 50) return
    if (Date.now() >= deadline) {
      throw new KuaishouCollectError('STORE_NOT_VISIBLE', '采集页未挂载或视口为 0（采集专用页没有布局），已停止，零写入')
    }
    await sleep(250)
  }
}

async function loadPage(getWc: WcGetter, evalPage: EvalPage): Promise<void> {
  // 采集页可能由 createTab(url) 已经在加载：再次 loadURL 会造成二次导航，页面可能卡死。
  // 只有当前不在目标页/目标域时才主动导航；不 await loadURL（SPA 的 Promise 可能不 resolve）。
  const firstWc = getWc()
  const current = String(firstWc.getURL() || '')
  if (current.indexOf(KUAISHOU_COLLECT_URL_MARKER) < 0 && current.indexOf('kwaixiaodian.com') < 0) {
    try { void firstWc.loadURL(KUAISHOU_COLLECT_PAGE).catch(() => undefined) } catch { /* 重定向/中止由 URL 轮询判定 */ }
  }
  const deadline = Date.now() + PAGE_WAIT_MS
  for (;;) {
    const wc = getWc()
    if (wc.isDestroyed()) throw new KuaishouCollectError('BROWSER_CLOSED', '店铺页面已关闭')
    const url = wc.getURL()
    if (url.indexOf('login.kwaixiaodian.com') >= 0) {
      throw new KuaishouCollectError('LOGIN_REQUIRED', '快手登录已失效，需要人工登录')
    }
    if (url.indexOf(KUAISHOU_COLLECT_URL_MARKER) >= 0) break
    if (Date.now() >= deadline) {
      throw new KuaishouCollectError('PAGE_NOT_READY', '45 秒内未到达商品总览页')
    }
    await sleep(300)
  }
  // URL 到了不代表页面停止加载：等 isLoading=false（最多 10s），再给 SPA 取数留 settle。
  const idleDeadline = Date.now() + 10000
  while (getWc().isLoading() && Date.now() < idleDeadline) await sleep(300)
  await sleep(SETTLE_MS)
  const body = await evalPage('String(document.body?document.body.innerText:"")', 3000).catch(() => '') as string
  if (body.indexOf('请完成验证') >= 0 || body.indexOf('安全验证') >= 0) {
    throw new KuaishouCollectError('VERIFY_REQUIRED', '页面要求安全验证，采集已停止')
  }
}

async function readState(evalPage: EvalPage): Promise<DomState> {
  const raw = await evalPage(kuaishouStateScript(), 8000).catch((error) => {
    step('read-state-error ' + (error instanceof Error ? error.message : 'unknown'))
    return null
  })
  if (!raw) step('read-state-null')
  return assertState(raw)
}

async function clickPeriod(getWc: WcGetter, evalPage: EvalPage, label: string): Promise<void> {
  const point = await evalPage(kuaishouPointScript(label), 6000).catch((error) => {
    step('period-point-error ' + (error instanceof Error ? error.message : 'unknown'))
    return null
  }) as { ok?: boolean; reason?: string; x?: number; y?: number } | null
  step('period-point ' + label + ' ' + JSON.stringify(point))
  if (!point || point.ok !== true || typeof point.x !== 'number' || typeof point.y !== 'number') {
    throw new KuaishouCollectError('PERIOD_CONTROL_NOT_CLICKABLE', '周期页签不可点击：' + String(point && point.reason || 'UNKNOWN'))
  }
  const wc = getWc()
  wc.sendInputEvent({ type: 'mouseMove', x: point.x, y: point.y })
  wc.sendInputEvent({ type: 'mouseDown', x: point.x, y: point.y, button: 'left', clickCount: 1 })
  wc.sendInputEvent({ type: 'mouseUp', x: point.x, y: point.y, button: 'left', clickCount: 1 })
  // 点完把指针移出控件区：否则 hover 也会变蓝，选中态判据会被骗。
  wc.sendInputEvent({ type: 'mouseMove', x: 5, y: 5 })
  await sleep(PERIOD_SETTLE_MS)
}

async function collectPeriod(getWc: WcGetter, evalPage: EvalPage, period: KuaishouPeriod): Promise<{ period: KuaishouCollectPeriod; ok: boolean; reason?: string }> {
  await clickPeriod(getWc, evalPage, period.label)
  const state = await readState(evalPage)
  const verdict = evaluateKuaishouPeriod(period, { dateText: state.dateText, controls: state.controls })
  const criterion = verdict.criterion === 'CONTROL_SELECTED' ? 'CONTROL_SELECTED' : 'DATE_RANGE'
  if (!verdict.ok) {
    return { period: { periodType: period.type, label: period.label, dateStart: '', dateEnd: '', criterion, values: [] }, ok: false, reason: verdict.reason || 'PERIOD_NOT_APPLIED' }
  }
  const values: KuaishouCollectValue[] = []
  for (const field of KUAISHOU_FIELDS) {
    const dom = state.fields.find(item => item.label === field.label)
    const normalized = normalizeKuaishouValue(field, dom && dom.raw ? dom.raw : '')
    if (normalized.status === 'INVALID') {
      return { period: { periodType: period.type, label: period.label, dateStart: verdict.dates ? verdict.dates.start : '', dateEnd: verdict.dates ? verdict.dates.end : '', criterion, values: [] }, ok: false, reason: 'PAGE_CHANGED:' + normalized.reason }
    }
    values.push({
      key: field.key,
      label: field.label,
      status: normalized.status,
      value: normalized.status === 'VALUE' ? normalized.value : null,
      unit: field.unit,
      raw: String(dom && dom.raw ? dom.raw : '').slice(0, 80)
    })
  }
  return {
    period: {
      periodType: period.type,
      label: period.label,
      dateStart: verdict.dates ? verdict.dates.start : '',
      dateEnd: verdict.dates ? verdict.dates.end : '',
      criterion,
      values
    },
    ok: true
  }
}

function failedPreview(storeId: string, storeName: string, startedAt: number, error: unknown): KuaishouCollectPreview {
  const code = error instanceof KuaishouCollectError ? error.code : 'COLLECT_FAILED'
  const message = error instanceof Error ? error.message : '采集失败'
  return {
    storeId,
    storeName: storeName.slice(0, 80) || '未知店铺',
    platform: '快手小店',
    startedAt,
    finishedAt: Date.now(),
    durationMs: Math.max(0, Date.now() - startedAt),
    status: 'FAILED',
    reasonCode: code.slice(0, 40),
    message: String(message).slice(0, 300),
    periods: []
  }
}

async function runCollection(getWc: WcGetter, evalPage: EvalPage, storeId: string, storeName: string, startedAt: number): Promise<KuaishouCollectPreview> {
  step('run-start')
  await loadPage(getWc, evalPage)
  step('page-loaded')
  const pre = await readState(evalPage)
  step('pre-state ' + JSON.stringify({
    url: pre.url,
    clientW: pre.clientW,
    clientH: pre.clientH,
    controls: pre.controls.map(item => item.label + ':' + (item.found ? 'Y' : 'N')),
    date: String(pre.dateText || '').slice(0, 60),
    fields: pre.fields.map(item => item.label + ':' + (item.found ? 'Y' : 'N'))
  }))
  const first = await collectPeriod(getWc, evalPage, KUAISHOU_PERIODS[0])
  if (!first.ok) {
    throw new KuaishouCollectError('PERIOD_NOT_APPLIED', '近7日周期未生效：' + String(first.reason || 'NO_PERIOD_EVIDENCE'))
  }
  step('period-7d-ok')
  const periods: KuaishouCollectPeriod[] = [first.period]

  let partialReason = ''
  try {
    const second = await collectPeriod(getWc, evalPage, KUAISHOU_PERIODS[1])
    if (second.ok) { periods.push(second.period); step('period-30d-ok') }
    else partialReason = '近30日周期未生效：' + String(second.reason || 'NO_PERIOD_EVIDENCE')
  } catch (error) {
    partialReason = '近30日采集失败：' + (error instanceof Error ? error.message : '未知错误')
  }

  const status = partialReason ? 'PARTIAL' : 'SUCCEEDED'
  return kuaishouCollectPreviewSchema.parse({
    storeId,
    storeName,
    platform: '快手小店',
    startedAt,
    finishedAt: Date.now(),
    durationMs: Math.max(0, Date.now() - startedAt),
    status,
    reasonCode: status === 'SUCCEEDED' ? 'OK' : 'PARTIAL_PERIOD',
    message: status === 'SUCCEEDED' ? '两个周期均按页面日期范围确认' : partialReason.slice(0, 300),
    periods
  })
}

/**
 * 采集专用页在助手页前台时可能没有布局（P2.0 实测）。此时退回到**可见的临时标签页**：
 * 打开/显示该店浏览器 → 新建并激活一个普通标签 → 采集 → 关闭临时标签并恢复原活动页。
 * 仍然要求 clientWidth>0；做不到就 STORE_NOT_VISIBLE，零写入。
 */
async function collectOnVisibleTab(storeId: string, storeName: string, startedAt: number): Promise<KuaishouCollectPreview> {
  step('fallback-visible-start')
  const previousTabId = getActiveTabId(storeId)
  let tempTabId: string | null = null
  setStoreTaskActivity(storeId, true)
  try {
    try { openStoreBrowser(storeId, { display: true, source: 'main' }) } catch { /* 已开/无宿主窗口 */ }
    try { displayStore(storeId, 'main') } catch { /* 渲染层未跟随时由后续布局检查兜底 */ }
    await sleep(600)
    const createdTabId = createTab(storeId, KUAISHOU_COLLECT_PAGE, { activate: true })
    tempTabId = createdTabId
    step('fallback-tab-created')
    const createdWc = await waitForTabWebContents(storeId, createdTabId, 20000)
    try { createdWc.setBackgroundThrottling(false) } catch { /* 页面正在销毁 */ }
    try { createdWc.focus() } catch { /* 页面正在销毁 */ }
    step('fallback-wc-ready')
    const getWc: WcGetter = () => {
      const wc = getTabWebContents(storeId, createdTabId)
      if (!wc) throw new KuaishouCollectError('BROWSER_NOT_READY', '采集标签页未挂载')
      return wc
    }
    const evalPage = createEvalPage(getWc)
    await waitForLayout(getWc, evalPage)
    step('fallback-layout-ok')
    return await withTimeout(runCollection(getWc, evalPage, storeId, storeName, startedAt), 90000, 'fallback-collect')
  } finally {
    if (tempTabId) {
      // 刚建完就关时，渲染层可能还在挂载这一页；关一次不一定真的从主进程状态里消失。
      for (let attempt = 0; attempt < 3; attempt += 1) {
        try { closeTab(storeId, tempTabId) } catch { /* 标签已关闭 */ }
        await sleep(300)
        if (!getStoreTabs(storeId).some(tab => tab.id === tempTabId)) break
      }
      if (getStoreTabs(storeId).some(tab => tab.id === tempTabId)) step('temp-tab-close-failed')
    }
    if (previousTabId) { try { activateTab(storeId, previousTabId) } catch { /* 原标签已关闭 */ } }
    setStoreTaskActivity(storeId, false)
  }
}

export async function collectKuaishouPreview(storeId: string): Promise<KuaishouCollectPreview> {
  const startedAt = Date.now()
  const store = getStore(storeId)
  if (!store) return failedPreview(storeId, '未知店铺', startedAt, new KuaishouCollectError('STORE_NOT_FOUND', '店铺不存在或已移入回收站'))
  if (store.platform !== '快手小店') return failedPreview(storeId, store.name, startedAt, new KuaishouCollectError('STORE_NOT_ELIGIBLE', '该店铺不是快手小店'))
  if (store.status === StoreStatus.ARCHIVED) return failedPreview(storeId, store.name, startedAt, new KuaishouCollectError('STORE_NOT_ELIGIBLE', '店铺已归档，请先恢复'))
  if (store.status === StoreStatus.INCOMPLETE) return failedPreview(storeId, store.name, startedAt, new KuaishouCollectError('STORE_NOT_ELIGIBLE', '店铺配置未完成'))

  step('start store=' + storeId)
  try {
    return await collectOnVisibleTab(storeId, store.name, startedAt)
  } catch (error) {
    return failedPreview(storeId, store.name, startedAt, error)
  }
}

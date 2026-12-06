<template>
  <section :class="['customer-service-workspace', { 'workspace-hidden': !props.active }]" data-test="customer-service-workspace" aria-label="电商客服独立工作区">
    <header class="customer-service-toolbar">
      <button
        type="button"
        class="customer-mobile-nav-toggle"
        data-test="customer-mobile-nav-toggle"
        :aria-expanded="mobileStoreRailOpen"
        :aria-label="mobileStoreRailOpen ? '关闭客服店铺列表' : '打开客服店铺列表'"
        title="店铺列表"
        @click="mobileStoreRailOpen = !mobileStoreRailOpen"
      >
        <span></span><span></span><span></span>
      </button>
      <div class="cs-toolbar-brand">
        <span class="cs-brand-mark" aria-hidden="true">✦</span>
        <div><strong>客服接待台</strong><span>人工接待 · 每店独立会话</span></div>
      </div>
      <div class="workspace-switcher" role="tablist" aria-label="工作区切换">
        <button
          type="button"
          class="workspace-tab"
          data-test="workspace-tab-workbench"
          role="tab"
          aria-selected="false"
          tabindex="0"
          title="返回经营工作台"
          @pointerdown.stop
          @mousedown.stop
          @click.stop.prevent="backToCommerce"
        >
          <span>工作台</span>
        </button>
        <button
          type="button"
          class="workspace-tab active"
          data-test="workspace-tab-customer-service"
          role="tab"
          aria-selected="true"
          tabindex="0"
          title="当前电商客服工作区"
          @pointerdown.stop
          @mousedown.stop
          @click.stop
        >
          <span class="workspace-product-spark" aria-hidden="true">✦</span>
          <span>电商客服</span>
        </button>
      </div>
      <div class="customer-service-toolbar-actions">
        <!-- 新消息提示音开关：可关，选择持久保存到 notify.customerSound -->
        <label class="customer-service-sound-toggle" data-test="customer-sound-toggle" title="客服有新消息时是否响提示音">
          <input type="checkbox" data-test="customer-sound-checkbox" :checked="soundEnabled" @change="onToggleSound($event)" />
          <span>提示音</span>
        </label>
        <label class="customer-service-sound-toggle customer-service-bg-toggle" data-test="customer-background-monitor" title="关闭客服工作区后仍在后台检查未读；每家店会保留一个隐藏页，内存占用更高">
          <input type="checkbox" data-test="customer-background-monitor-checkbox" :checked="backgroundMonitorEnabled" @change="onToggleBackgroundMonitor($event)" />
          <span>后台监控</span>
        </label>
        <span class="customer-service-live"><i aria-hidden="true"></i>实时监控</span>
        <button type="button" class="customer-service-back" data-test="customer-service-back-commerce" @pointerdown.stop @mousedown.stop @click.stop.prevent="backToCommerce">返回经营工作台</button>
      </div>
    </header>

    <div class="customer-service-body">
      <button v-if="mobileStoreRailOpen" type="button" class="customer-mobile-sidebar-backdrop" data-test="customer-mobile-sidebar-backdrop" aria-label="关闭客服店铺列表" @click="mobileStoreRailOpen = false"></button>
      <aside :class="['customer-service-store-rail', { 'mobile-open': mobileStoreRailOpen }]" aria-label="客服店铺列表">
        <div class="cs-rail-head">
          <div class="cs-rail-title"><span class="cs-rail-eyebrow">INBOX</span><strong>接待店铺</strong></div>
          <div class="cs-rail-head-right">
            <span v-if="totalUnread > 0" class="cs-total-unread" data-test="customer-total-unread" :title="`${unreadStoreCount} 家店共 ${totalUnread} 条未读（平台口径，过期状态不计入）`">未读 {{ totalUnread }}</span>
            <span v-else class="store-count">{{ ws.stores.length }}</span>
            <button type="button" class="cs-icon-btn" :class="{ on: unreadFirst }" data-test="customer-sort-unread" :aria-pressed="unreadFirst" title="未读优先排序" @click="toggleUnreadFirst">⇅</button>
            <button type="button" class="cs-icon-btn" data-test="customer-refresh-all" :disabled="checkingAll" :title="checkingAll ? '正在刷新全部店铺消息状态' : '刷新全部店铺消息状态（并发 2）'" @click="checkAllStores">{{ checkingAll ? '…' : '↻' }}</button>
          </div>
        </div>
        <label class="cs-rail-search">
          <span aria-hidden="true">⌕</span>
          <input ref="searchInputEl" :value="storeQuery" data-test="customer-store-search" aria-label="搜索客服店铺" placeholder="搜索店铺或平台" spellcheck="false" @input="onStoreQueryInput" />
          <button v-if="storeQuery" type="button" aria-label="清空搜索" @click="storeQuery = ''">×</button>
        </label>
        <div class="store-rail-filters" data-test="customer-store-filters">
          <button type="button" :class="{ on: railFilter === 'all' }" data-test="customer-filter-all" @click="railFilter = 'all'">全部 {{ ws.stores.length }}</button>
          <button type="button" :class="{ on: railFilter === 'unread' }" data-test="customer-filter-unread" @click="railFilter = 'unread'">有未读 {{ unreadStoreCount }}</button>
          <button type="button" class="store-rail-next" data-test="customer-next-unread" :disabled="!nextUnreadId" title="跳到下一家有未读的店" @click="selectNextUnread">下一家</button>
        </div>
        <div v-if="!ws.ready" class="customer-service-rail-state" data-test="customer-service-loading-state"><span class="state-spinner" aria-hidden="true"></span><span>正在读取店铺…</span></div>
        <div v-else-if="!ws.stores.length" class="customer-service-rail-state" data-test="customer-service-empty-state"><span class="rail-empty-icon" aria-hidden="true">＋</span><strong>暂无店铺</strong><span>先在经营工作台添加店铺。</span></div>
        <div v-else class="customer-service-store-list">
          <button v-for="store in railStores" :key="store.id" type="button" :class="['customer-service-store', { active: store.id === selectedStoreId }]" :data-store-id="store.id" :title="storeRowTitle(store)" @click="selectStore(store.id)">
            <span class="store-avatar" :style="{ background: store.avatarColor || '#8065f5' }" aria-hidden="true">{{ store.name.slice(0, 1) }}</span><span class="store-copy"><strong :title="store.name">{{ store.name }}</strong><small>{{ store.platform }}</small></span><span class="store-state"><small :class="{ unread: (unreadFor(store.id) || 0) > 0 }">{{ railLabelFor(store) }}</small><i :class="['store-state-dot', statusTone(storeStatus(store.id))]" aria-hidden="true"></i></span>
          </button>
          <div v-if="!railStores.length" class="customer-service-rail-state" data-test="customer-no-unread">
            <strong>{{ storeQuery ? '没有匹配的店铺' : '当前没有未读店铺' }}</strong>
            <span>{{ storeQuery ? '换个店铺名或平台名试试。' : '消息状态每 15 秒刷新一次；可点「刷新全部」立即检查。' }}</span>
            <button type="button" class="customer-service-primary" @click="storeQuery = ''; railFilter = 'all'">查看全部店铺</button>
          </div>
        </div>
        <div class="store-rail-footnote"><span class="footnote-icon" aria-hidden="true">i</span><span>每店独立会话；切换店铺只显示当前客服页，返回工作台不会重载经营网页。</span></div>
      </aside>

      <main class="customer-service-main">
        <div v-if="!ws.ready" class="customer-service-state" data-test="customer-service-loading-panel"><div class="customer-service-state-card"><span class="customer-service-state-icon" aria-hidden="true">✦</span><strong>正在准备客服浏览器</strong><span>店铺列表加载完成后，可以直接进入对应平台人工接待。</span></div></div>
        <div v-else-if="!ws.stores.length" class="customer-service-state" data-test="customer-service-empty-panel"><div class="customer-service-state-card"><span class="customer-service-state-icon" aria-hidden="true">＋</span><strong>还没有可接待的店铺</strong><span>请先在经营工作台添加店铺，客服浏览器不会代替你创建店铺。</span><button type="button" class="customer-service-primary" @click="backToCommerce">去添加店铺</button></div></div>
        <div v-else-if="!activeStore" class="customer-service-state"><div class="customer-service-state-card"><span class="customer-service-state-icon" aria-hidden="true">⌁</span><strong>选择一家店铺开始接待</strong><span>左侧店铺使用各自的客服登录会话；页面位置按店铺保存，界面一次只显示所选店铺。</span><span class="sr-only">未接入可靠来源、未读取平台会话时，能力未接入；不会展示推测数字。</span></div></div>
        <section v-else class="customer-service-browser" data-test="customer-service-browser">
          <div class="customer-browser-shell">
            <div class="cs-main-head">
              <div class="cs-store-id">
                <span class="cs-store-avatar" :style="{ background: activeStore.avatarColor || '#8065f5' }" aria-hidden="true">{{ activeStore.name.slice(0, 1) }}</span>
                <div class="cs-store-titles"><strong>{{ activeStore.name }}</strong><span>{{ activeStore.platform }}客服 · 人工接待</span></div>
              </div>
              <div class="cs-head-meta">
                <span class="message-counts" data-test="customer-active-summary" :title="`未读为平台口径；最近检查 ${selectedCheckedLabel}`"><template v-if="selectedUnread !== null">未读 <b>{{ selectedUnread }}</b></template><template v-if="selectedUnread !== null && selectedConversations !== null"> · </template><template v-if="selectedConversations !== null">会话 <b>{{ selectedConversations }}</b></template><em v-if="selectedUnread === null && selectedConversations === null">暂无可读数字</em></span>
                <span class="message-status" role="status" aria-live="polite" :class="statusTone(selectedStatus)" :title="statusMessage(selectedStatus)"><i aria-hidden="true"></i>{{ statusLabel(selectedStatus) }}</span>
                <span class="cs-checked">检查 {{ selectedCheckedLabel }}</span>
              </div>
              <div class="cs-head-actions">
                <button v-if="statusActionLabel" type="button" class="cs-btn primary" data-test="customer-status-action" @click="reloadActive">{{ statusActionLabel }}</button>
                <button type="button" class="cs-btn" :disabled="checkingStoreIds.has(selectedStoreId)" data-test="customer-service-check-now" @click="checkSelected">{{ checkingStoreIds.has(selectedStoreId) ? '检查中…' : '刷新状态' }}</button>
              </div>
            </div>
            <div v-if="platformCapabilityNote" class="cs-capability-note" data-test="customer-capability-note" role="status"><span aria-hidden="true">i</span>{{ platformCapabilityNote }}</div>
            <div class="customer-browser-addressbar"><div class="browser-nav-actions" aria-label="客服网页导航"><button type="button" class="browser-nav-button" title="后退" :disabled="!activeState?.canGoBack" data-test="customer-service-browser-back" @click="goBack"><span aria-hidden="true">‹</span></button><button type="button" class="browser-nav-button" title="前进" :disabled="!activeState?.canGoForward" data-test="customer-service-browser-forward" @click="goForward"><span aria-hidden="true">›</span></button><button type="button" class="browser-nav-button" title="刷新客服页面" data-test="customer-service-browser-reload" @click="reloadActive"><span aria-hidden="true">↻</span></button></div><div class="customer-browser-url" aria-label="当前客服页面地址"><span class="url-lock" aria-hidden="true">⌁</span><span class="url-value" :title="activeDisplayUrl">{{ activeDisplayUrl }}</span></div><span class="customer-browser-load-state" :class="{ loading: activeState?.loading, failed: !!activeState?.failed }"><i aria-hidden="true"></i>{{ activeState?.loading ? '加载中' : activeState?.failed ? '加载失败' : '页面已加载' }}</span></div>
            <div class="customer-service-browser-viewport" data-test="customer-service-browser-viewport">
              <webview v-if="serviceEntry(activeStore)" :key="activeStore.id" :ref="customerWebviewRefCallback(activeStore.id)" class="customer-service-webview" :partition="customerServiceSessionPartition(activeStore.id)" :src="CUSTOMER_SERVICE_WEBVIEW_PLACEHOLDER_SOURCE" :data-store-id="activeStore.id" :aria-label="`${activeStore.name} · ${activeStore.platform}客服页面`" allowpopups @did-attach="handleWebviewAttach(activeStore.id)" @did-start-loading="handleWebviewStart(activeStore.id)" @did-stop-loading="handleWebviewStop(activeStore.id)" @did-finish-load="handleWebviewFinish(activeStore.id)" @did-navigate="handleWebviewNavigate(activeStore.id, $event)" @did-navigate-in-page="handleWebviewNavigate(activeStore.id, $event)" @page-title-updated="handleWebviewTitle(activeStore.id, $event)" @did-fail-load="handleWebviewFailure(activeStore.id, $event)" @destroyed="handleWebviewDestroyed(activeStore.id)"></webview>
              <div v-if="!serviceEntry(activeStore)" class="customer-browser-empty" data-test="customer-service-url-unavailable"><span class="customer-browser-empty-icon" aria-hidden="true">◎</span><strong>暂未配置 {{ activeStore.platform }}客服地址</strong><span>请为该店铺选择四个平台之一。</span></div>
              <div v-else-if="activeState?.failed" class="customer-browser-error" data-test="customer-service-browser-error" role="alert"><span class="customer-browser-error-icon" aria-hidden="true">!</span><strong>客服页面暂时无法加载</strong><span>{{ activeState.failed }}</span><button type="button" class="customer-service-primary" @click="retryActive">重新加载</button></div>
              <div v-else-if="activeState?.loading || !activeState?.navigationStarted || !activeState?.platformLoaded" class="customer-browser-loading" data-test="customer-service-browser-loading"><span class="state-spinner" aria-hidden="true"></span><strong>正在打开 {{ activeStore.platform }}客服</strong><span>首次打开可能需要等待平台登录页返回。</span><button v-if="loadSlow" type="button" class="customer-service-primary" data-test="customer-service-load-retry" @click="reloadActive">加载较慢，重新加载</button></div>
            </div>
            <div class="customer-browser-footer"><span class="footer-primary"><i aria-hidden="true"></i>人工回复</span><span class="footer-note">请直接在上方平台页面接待和发送消息，当前版本不自动生成或代发内容。</span><span class="footer-spacer"></span><span v-if="activeError" class="footer-error" role="alert">{{ activeError }}</span></div>
          </div>
        </section>
      </main>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { useWorkspaceStore, type StoreRow } from '../../stores/workspace'
import { EVENT_CHANNELS } from '@shared/contracts/ipc'
import {
  CUSTOMER_SERVICE_PLATFORMS,
  CUSTOMER_SERVICE_WEBVIEW_PLACEHOLDER_SOURCE,
  customerServiceSessionPartition,
  isAllowedCustomerServiceUrl,
  isCustomerMessageCheckFresh
} from '@shared/contracts/customer-service'
import type { CustomerMessageCheck, CustomerMessageStatus } from '@shared/contracts/customer-service'
import { createStoreScopedCheckController } from './store-scoped-check-controller'
import {
  initCustomerMessageSound,
  isCustomerMessageSoundEnabled,
  setCustomerMessageSoundEnabled
} from './customer-message-sound'
import { resolveCustomerServiceNavigationUrl } from './customer-service-navigation'
import {
  customerCheckedAtLabel,
  customerConversationsOf,
  customerRailLabel,
  customerUnreadOf,
  freshnessNowAfterStatusChange,
  nextUnreadStoreId,
  sortStoresByUnread,
  summarizeCustomerUnread
} from './customer-service-overview'

const props = withDefaults(defineProps<{ active?: boolean }>(), { active: false })
/** 新消息提示音开关（持久在 notify.customerSound；默认开，关掉后一次都不响） */
const soundEnabled = ref(isCustomerMessageSoundEnabled())
async function onToggleSound(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement | null
  const next = input?.checked === true
  const previous = soundEnabled.value
  // IPC 回 {ok:false} 同样是失败：不报的话开关看着已保存，重启后又变回去（2026-12-05 审查）。
  // 失败时把开关恢复原值，别让"看着已保存"和真实持久化状态分叉（2026-12-07 审查）。
  try {
    const result = await window.shopilot.settings.set('notify.customerSound', next)
    if (!result?.ok) {
      if (input) input.checked = previous
      ws.toast(`提示音设置未能保存：${result?.error?.message || '未知原因'}`, 'error')
      return
    }
  } catch {
    if (input) input.checked = previous
    ws.toast('提示音设置未能保存', 'error')
    return
  }
  setCustomerMessageSoundEnabled(next)
  soundEnabled.value = next
}
/**
 * 后台监控（默认关）：开启后关闭客服工作区也继续检查未读；
 * 代价是每店保留一个隐藏页（约 150–300MB），由用户显式选择。
 */
const BACKGROUND_MONITOR_SETTING = 'customerService.backgroundMonitor'
const backgroundMonitorEnabled = ref(false)
async function onToggleBackgroundMonitor(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement | null
  const next = input?.checked === true
  const previous = backgroundMonitorEnabled.value
  // 同上：设置没存上要恢复开关并如实提示，否则"后台监控"看着开着，重启后其实已关。
  try {
    const result = await window.shopilot.settings.set(BACKGROUND_MONITOR_SETTING, next)
    if (!result?.ok) {
      if (input) input.checked = previous
      ws.toast(`后台监控设置未能保存：${result?.error?.message || '未知原因'}`, 'error')
      return
    }
  } catch {
    if (input) input.checked = previous
    ws.toast('后台监控设置未能保存', 'error')
    return
  }
  backgroundMonitorEnabled.value = next
  if (next) void applyMonitorActive(true)
  else if (!props.active) void applyMonitorActive(false)
}
async function initBackgroundMonitor(): Promise<void> {
  try {
    const result = await window.shopilot.settings.get(BACKGROUND_MONITOR_SETTING)
    const value = result?.ok ? (result.data as { value?: unknown } | null)?.value : undefined
    if (typeof value === 'boolean') backgroundMonitorEnabled.value = value
    // 主进程启动时已按设置拉起；这里再确认一次，避免工作区挂载瞬间的 stop 把它关掉。
    if (backgroundMonitorEnabled.value) void applyMonitorActive(true)
  } catch { /* 保持默认关 */ }
}
const emit = defineEmits<{ 'back-commerce': [] }>()
const ws = useWorkspaceStore()
/** 启停监控失败要可见：否则用户以为后台在监控，实际早已停了。 */
async function applyMonitorActive(active: boolean): Promise<void> {
  const bridge = (window as Window & { shopilot?: Window['shopilot'] }).shopilot
  if (!bridge) return
  try {
    const result = await bridge.customerService.setMonitorActive(active)
    if (!result?.ok) ws.toast(`客服监控${active ? '启动' : '停止'}失败：${result?.error?.message || '未知原因'}`, 'error')
    // 进程内事件可能早于本次订阅（渲染层重载）或因为"已经启动/锁定"而不再广播：
    // 以 IPC 返回的**实际** getActive() 为准，而不是请求值（2026-12-07 逐帧审查）。
    else {
      const actual = (result.data as { active?: unknown } | null)?.active
      ws.customerMonitorActive = typeof actual === 'boolean' ? actual : active
    }
  } catch {
    ws.toast(`客服监控${active ? '启动' : '停止'}失败`, 'error')
  }
}
// 客服工作区只保存自己的店铺选择；兼容旧版的 shopilot.customer-service-monitor-store 记忆。
const CUSTOMER_SERVICE_STORE_KEY = 'shopilot.customer-service-browser-store'
const LEGACY_CUSTOMER_SERVICE_STORE_KEY = 'shopilot.customer-service-monitor-store'
interface CustomerBrowserState { serviceUrl: string; url: string; title: string; loading: boolean; attached: boolean; prepared: boolean; navigationStarted: boolean; hasNavigated: boolean; platformLoaded: boolean; failed: string; canGoBack: boolean; canGoForward: boolean }
const selectedStoreId = ref('')
const mobileStoreRailOpen = ref(false)
const visitedStoreIds = ref<string[]>([])
const browserStates = reactive<Record<string, CustomerBrowserState>>({})
const webviewEls = new Map<string, any>()
const webviewRefCallbacks = new Map<string, (element: unknown) => void>()
const webviewGenerations = new Map<string, number>()
const preparingStoreIds = new Set<string>()
let workspaceMounted = false
const statuses = ref<Record<string, CustomerMessageCheck>>({})
const statusListError = ref('')
const { checkingStoreIds, errors: storeCheckErrors, check: runStoreCheck } = createStoreScopedCheckController<unknown>(
  storeId => window.shopilot.customerService.checkNow(storeId),
  (storeId, data) => { statuses.value = { ...statuses.value, [storeId]: data as CustomerMessageCheck } }
)
const activeError = computed(() => storeCheckErrors.get(selectedStoreId.value) || statusListError.value)
const freshnessNow = ref(Date.now())
/** 侧栏筛选：接待员可以只看有未读的店，避免在多家店之间来回找。 */
const railFilter = ref<'all' | 'unread'>('all')
const storeQuery = ref('')
const checkingAll = ref(false)
/** 未读优先：只影响侧栏展示顺序，不改店铺真实排序；偏好保存在本机。 */
const UNREAD_FIRST_KEY = 'shopilot.customer-service-unread-first'
const unreadFirst = ref(false)
try { unreadFirst.value = localStorage.getItem(UNREAD_FIRST_KEY) === '1' } catch { /* 读不到保持默认 */ }
function toggleUnreadFirst(): void {
  unreadFirst.value = !unreadFirst.value
  try { localStorage.setItem(UNREAD_FIRST_KEY, unreadFirst.value ? '1' : '0') } catch { /* 不影响本次会话 */ }
}
const searchInputEl = ref<HTMLInputElement | null>(null)
let statusRefreshTimer: ReturnType<typeof setInterval> | null = null
let freshnessTimer: ReturnType<typeof setInterval> | null = null
const activeStore = computed(() => ws.stores.find(store => store.id === selectedStoreId.value) || null)
const activeState = computed(() => selectedStoreId.value ? browserStates[selectedStoreId.value] || null : null)
const selectedStatus = computed(() => selectedStoreId.value ? statuses.value[selectedStoreId.value] || null : null)
/** 地址栏不显示 webview 的 data: 占位页；平台还没导航成功时显示配置的客服入口。 */
const activeDisplayUrl = computed(() => {
  const url = activeState.value?.url || ''
  if (url && !/^data:/i.test(url)) return url
  return serviceEntry(activeStore.value) || '平台客服地址未配置'
})
const storeIds = computed(() => ws.stores.map(store => store.id))
const unreadSummary = computed(() => summarizeCustomerUnread(statuses.value, storeIds.value, freshnessNow.value))
const totalUnread = computed(() => unreadSummary.value.totalUnread)
const unreadStoreCount = computed(() => unreadSummary.value.unreadStores)
const railStores = computed(() => {
  const base = railFilter.value === 'unread'
    ? ws.stores.filter(store => (customerUnreadOf(statuses.value[store.id], freshnessNow.value) || 0) > 0)
    : ws.stores
  const query = storeQuery.value.trim().toLowerCase()
  const filtered = !query ? base : base.filter(store => `${store.name} ${store.platform}`.toLowerCase().includes(query))
  return unreadFirst.value ? sortStoresByUnread(filtered, statuses.value, freshnessNow.value) : filtered
})
const nextUnreadId = computed(() => nextUnreadStoreId(statuses.value, storeIds.value, selectedStoreId.value, freshnessNow.value))
const selectedUnread = computed(() => customerUnreadOf(selectedStatus.value, freshnessNow.value))
const selectedConversations = computed(() => customerConversationsOf(selectedStatus.value, freshnessNow.value))
const selectedCheckedLabel = computed(() => customerCheckedAtLabel(selectedStatus.value))
/** 登录失效/页面改版时给一个明确动作，别让接待员只看到状态却不知道下一步。 */
const statusActionLabel = computed(() => {
  const status = selectedStatus.value
  if (!status || !isFresh(status)) return ''
  if (status.status === 'LOGIN_REQUIRED') return '重新加载登录页'
  if (status.status === 'PAGE_CHANGED' || status.status === 'ERROR') return '重新加载平台页'
  return ''
})
/** 平台暂时读不到未读数时，明确说明“页面仍可接待”，避免把能力缺口当成故障。 */
const platformCapabilityNote = computed(() => {
  const status = selectedStatus.value
  if (!status || !isFresh(status)) return ''
  const platform = activeStore.value?.platform || '该平台'
  if (status.status === 'NOT_VERIFIED') return `${platform}暂无可核验的未读数字，页面仍可正常接待。`
  if (status.status === 'PAGE_CHANGED') return '平台客服页面结构有变化，未读数字暂不可核验；请打开页面确认后重试。'
  return ''
})
/** 平台页长时间没加载出来时给出显式重试，避免“正在打开”永远转圈。 */
const loadSlow = ref(false)
let loadSlowTimer: ReturnType<typeof setTimeout> | null = null
function clearLoadSlow(): void {
  if (loadSlowTimer) clearTimeout(loadSlowTimer)
  loadSlowTimer = null
  loadSlow.value = false
}
function onStoreQueryInput(event: Event): void { storeQuery.value = (event.target as HTMLInputElement | null)?.value || '' }
function unreadFor(storeId: string): number | null { return customerUnreadOf(statuses.value[storeId], freshnessNow.value) }
function railLabelFor(store: StoreRow): string { return customerRailLabel(statuses.value[store.id], { hasEntry: !!serviceEntry(store), now: freshnessNow.value }) }
function storeRowTitle(store: StoreRow): string {
  const status = statuses.value[store.id]
  const parts = [statusMessage(status)]
  const conversations = customerConversationsOf(status, freshnessNow.value)
  if (conversations !== null) parts.push(`会话 ${conversations}`)
  parts.push(`最近检查 ${customerCheckedAtLabel(status)}`, '未读为平台口径')
  return `${store.name} · ${parts.join(' · ')}`
}
function serviceEntry(store: StoreRow | null): string { return store ? CUSTOMER_SERVICE_PLATFORMS[store.platform]?.url || '' : '' }
function readStoredStoreId(): string { try { return localStorage.getItem(CUSTOMER_SERVICE_STORE_KEY) || localStorage.getItem(LEGACY_CUSTOMER_SERVICE_STORE_KEY) || '' } catch { return '' } }
function webviewGeneration(storeId: string): number { return webviewGenerations.get(storeId) || 0 }
function bumpWebviewGeneration(storeId: string): number { const next = webviewGeneration(storeId) + 1; webviewGenerations.set(storeId, next); return next }
function ensureBrowserState(store: StoreRow): CustomerBrowserState {
  const configuredUrl = serviceEntry(store)
  const existing = browserStates[store.id]
  if (!existing) {
    browserStates[store.id] = { serviceUrl: configuredUrl, url: configuredUrl, title: `${store.platform}客服`, loading: true, attached: false, prepared: false, navigationStarted: false, hasNavigated: false, platformLoaded: false, failed: '', canGoBack: false, canGoForward: false }
  } else if (existing.serviceUrl !== configuredUrl) {
    // 店铺平台/客服入口可能在经营工作台被修改。旧的异步 prepare 不能再把
    // 原平台 URL 加载进同一个 WebView，先使这一代请求失效，再按新入口重来。
    bumpWebviewGeneration(store.id)
    existing.serviceUrl = configuredUrl
    existing.url = configuredUrl
    existing.title = `${store.platform}客服`
    existing.loading = true
    existing.prepared = false
    existing.navigationStarted = false
    existing.hasNavigated = false
    existing.platformLoaded = false
    existing.failed = ''
    existing.canGoBack = false
    existing.canGoForward = false
  }
  return browserStates[store.id]
}
function kickPreparation(storeId: string): void {
  const store = ws.stores.find(item => item.id === storeId)
  const state = browserStates[storeId]
  if (workspaceMounted && props.active && store && state?.attached && !state.navigationStarted && !state.failed && !preparingStoreIds.has(storeId) && serviceEntry(store)) {
    void prepareCustomerService(storeId)
  }
}
function selectStore(storeId: string): void {
  const store = ws.stores.find(item => item.id === storeId)
  if (!store) return
  selectedStoreId.value = storeId
  mobileStoreRailOpen.value = false
  const state = ensureBrowserState(store)
  if (!visitedStoreIds.value.includes(storeId)) visitedStoreIds.value = [...visitedStoreIds.value, storeId]
  try { localStorage.setItem(CUSTOMER_SERVICE_STORE_KEY, storeId) } catch { /* 当前会话仍可继续 */ }
  if (workspaceMounted && state.attached && !state.navigationStarted && serviceEntry(store)) kickPreparation(storeId)
}
/** 通知中心点选的店铺：工作区没激活时切不了，先记下，激活后由 syncSelectedStore 消费。 */
let pendingFocusStoreId = ''
function consumePendingFocusStoreId(ids: readonly string[]): string {
  const target = pendingFocusStoreId
  pendingFocusStoreId = ''
  return target && ids.includes(target) ? target : ''
}
function syncSelectedStore(): void {
  mobileStoreRailOpen.value = false
  const ids = ws.stores.map(store => store.id)
  ws.stores.forEach(ensureBrowserState)
  // 店铺列表会在应用启动时先于客服工作区可见状态加载完成。隐藏工作区不能
  // 因为这次同步就自动选中首店，否则模板会创建客服 webview、准备共享
  // Session 并导航到远程客服页面，用户甚至还没打开客服入口。
  visitedStoreIds.value = visitedStoreIds.value.filter(id => ids.includes(id))
  if (!ids.length) {
    selectedStoreId.value = ''
    return
  }
  // 通知中心指定的店铺优先于"上一次选中的店"（2026-12-05 审查：此前点通知后打开的还是旧店）
  if (ids.includes(selectedStoreId.value)) {
    if (props.active) selectStore(consumePendingFocusStoreId(ids) || selectedStoreId.value)
    return
  }
  if (!props.active) {
    selectedStoreId.value = ''
    return
  }
  const remembered = readStoredStoreId()
  selectStore(consumePendingFocusStoreId(ids) || (ids.includes(remembered) ? remembered : ids[0]))
}
function customerWebviewRefCallback(storeId: string): (element: unknown) => void {
  const existing = webviewRefCallbacks.get(storeId)
  if (existing) return existing
  const callback = (element: unknown): void => {
    const previous = webviewEls.get(storeId)
    if (previous && !element) syncWebviewState(storeId)
    if (previous !== element) bumpWebviewGeneration(storeId)
    if (element) webviewEls.set(storeId, element)
    else webviewEls.delete(storeId)
  }
  webviewRefCallbacks.set(storeId, callback)
  return callback
}
function syncWebviewState(storeId: string): void { const state = browserStates[storeId]; const element = webviewEls.get(storeId); if (!state || !element) return; try { const url = String(element.getURL() || ''); if (url && !/^data:/i.test(url)) state.url = url } catch { /* 页面刚建立时可能尚未有 URL */ } try { state.title = String(element.getTitle() || state.title) } catch { /* ignore */ } try { state.canGoBack = !!element.canGoBack() } catch { state.canGoBack = false } try { state.canGoForward = !!element.canGoForward() } catch { state.canGoForward = false } }
async function waitForWebviewElement(storeId: string, timeoutMs = 5_000, shouldContinue: () => boolean = () => true): Promise<any | null> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline && shouldContinue()) {
    const element = webviewEls.get(storeId)
    if (element) return element
    await new Promise(resolve => setTimeout(resolve, 50))
  }
  return shouldContinue() ? webviewEls.get(storeId) || null : null
}
async function prepareCustomerService(storeId: string): Promise<void> {
  const store = ws.stores.find(item => item.id === storeId)
  const state = browserStates[storeId]
  if (!workspaceMounted || !props.active || !store || !state || state.navigationStarted || preparingStoreIds.has(storeId)) return
  const generation = webviewGeneration(storeId)
  preparingStoreIds.add(storeId)
  const isCurrent = (element?: any): boolean => {
    const currentStore = ws.stores.find(item => item.id === storeId)
    return workspaceMounted && props.active && !!currentStore && browserStates[storeId] === state && webviewGeneration(storeId) === generation &&
      serviceEntry(currentStore) === state.serviceUrl && (!element || webviewEls.get(storeId) === element)
  }
  state.loading = true
  state.failed = ''
  try {
    const result = await window.shopilot.customerService.prepare(storeId)
    if (!isCurrent()) return
    if (!result.ok) {
      state.loading = false
      state.failed = result.error.message
      return
    }
    state.prepared = true
    const preparedUrl = String((result.data as { url?: string } | undefined)?.url || serviceEntry(store))
    const url = resolveCustomerServiceNavigationUrl(store.platform, preparedUrl, state.url, state.hasNavigated)
    if (!isCurrent()) return
    if (!isAllowedCustomerServiceUrl(store.platform, url)) {
      state.loading = false
      state.failed = '客服页面地址不在该平台允许范围内'
      return
    }
    state.url = url
    await nextTick()
    if (!isCurrent()) return
    const element = await waitForWebviewElement(storeId, 5_000, () => isCurrent())
    if (!isCurrent(element)) return
    if (!element || typeof element.loadURL !== 'function') {
      state.loading = false
      state.failed = '客服页面容器尚未就绪，请重新加载'
      return
    }
    state.navigationStarted = true
    state.platformLoaded = false
    state.hasNavigated = true
    await element.loadURL(url)
  } catch {
    if (!isCurrent()) return
    state.navigationStarted = false
    state.loading = false
    state.failed = '客服页面启动失败，请重新加载'
  } finally {
    preparingStoreIds.delete(storeId)
    // 切换工作区、平台更新或 WebView 重挂可能让本次调用在 IPC 返回前失效。
    // 当前容器仍有效时，在这一代结束后重新踢一次，避免留下“已挂载但永不导航”的空页。
    queueMicrotask(() => kickPreparation(storeId))
  }
}
function handleWebviewAttach(storeId: string): void { const state = browserStates[storeId]; if (!state) return; state.attached = true; state.failed = ''; syncWebviewState(storeId); void prepareCustomerService(storeId) }
function handleWebviewStart(storeId: string): void { const state = browserStates[storeId]; if (state) { state.loading = true; state.failed = '' } }
function handleWebviewStop(storeId: string): void { const state = browserStates[storeId]; if (state) state.loading = false; syncWebviewState(storeId) }
function handleWebviewFinish(storeId: string): void { const state = browserStates[storeId]; if (state) { state.loading = false; state.failed = ''; try { const url = String(webviewEls.get(storeId)?.getURL?.() || ''); if (url && !/^data:/i.test(url)) state.platformLoaded = true } catch { /* 页面刚建立时可能读不到 URL */ } } syncWebviewState(storeId) }
function handleWebviewNavigate(storeId: string, event: any): void { const state = browserStates[storeId]; const url = String(event?.url || ''); if (state && url && !/^data:/i.test(url)) { state.url = url; state.platformLoaded = true }; syncWebviewState(storeId) }
function handleWebviewTitle(storeId: string, event: any): void { const state = browserStates[storeId]; if (state && event?.title) state.title = String(event.title) }
function handleWebviewFailure(storeId: string, event: any): void {
  // 子框架加载失败（被拦的广告/统计 iframe、离线资源）不代表平台页打不开：
  // 照旧标成"加载失败"会把其实正常的页面盖住（2026-12-05 审查）。
  if (Number(event?.errorCode) === -3 || event?.isMainFrame === false) return
  const state = browserStates[storeId]; if (!state) return; state.loading = false; state.failed = `加载失败（${event?.errorDescription || event?.errorCode || '未知原因'}）` }
function handleWebviewDestroyed(storeId: string): void { bumpWebviewGeneration(storeId); const state = browserStates[storeId]; if (state) { state.attached = false; state.prepared = false; state.navigationStarted = false } webviewEls.delete(storeId) }
function withActiveWebview(callback: (element: any) => void): void { const element = webviewEls.get(selectedStoreId.value); if (element) callback(element) }
function goBack(): void { withActiveWebview(element => { try { if (element.canGoBack()) element.goBack() } catch { /* 页面尚未就绪 */ } }) }
function goForward(): void { withActiveWebview(element => { try { if (element.canGoForward()) element.goForward() } catch { /* 页面尚未就绪 */ } }) }
function reloadActive(): void { clearLoadSlow(); const state = activeState.value; if (!state?.navigationStarted) { void prepareCustomerService(selectedStoreId.value); return } withActiveWebview(element => { try { element.reload() } catch { /* 页面尚未就绪 */ } }) }
function retryActive(): void { clearLoadSlow(); const store = activeStore.value; if (!store) return; const state = ensureBrowserState(store); state.failed = ''; state.loading = true; if (!state.navigationStarted) { void prepareCustomerService(store.id); return } const element = webviewEls.get(store.id); try { element?.reload() } catch { void prepareCustomerService(store.id) } }
function storeStatus(storeId: string): CustomerMessageCheck | null { return statuses.value[storeId] || null }
function isFresh(status: CustomerMessageCheck | null | undefined): boolean { return !!status && status.freshness !== 'STALE' && isCustomerMessageCheckFresh(status.capturedAt, freshnessNow.value) }
function statusLabel(status: CustomerMessageStatus | CustomerMessageCheck | null | undefined): string { if (typeof status !== 'string' && status && !isFresh(status)) return '状态过期'; const value = typeof status === 'string' ? status : status?.status; if (value === 'CHECKING') return '检查中'; if (value === 'AVAILABLE') return '消息可读取'; if (value === 'LOGIN_REQUIRED') return '待登录'; if (value === 'PAGE_CHANGED') return '页面改版'; if (value === 'ERROR') return '检查失败'; if (value === 'NOT_VERIFIED') return '未验证'; return '未检查' }
function statusTone(status: CustomerMessageStatus | CustomerMessageCheck | null | undefined): string { if (typeof status !== 'string' && status && !isFresh(status)) return 'pending'; const value = typeof status === 'string' ? status : status?.status; if (value === 'AVAILABLE') return 'available'; if (value === 'LOGIN_REQUIRED' || value === 'ERROR') return 'error'; if (value === 'PAGE_CHANGED') return 'changed'; if (value === 'CHECKING') return 'checking'; return 'pending' }
function statusMessage(status: CustomerMessageCheck | null): string { if (status && !isFresh(status)) return '上次检查已超过实时窗口，等待新的平台证据'; return status?.message || '尚未执行客服消息检查' }
function stopStatusTimers(): void { if (statusRefreshTimer) clearInterval(statusRefreshTimer); if (freshnessTimer) clearInterval(freshnessTimer); statusRefreshTimer = null; freshnessTimer = null }
function startStatusTimers(): void { if (statusRefreshTimer) return; statusRefreshTimer = setInterval(() => { void refreshStatuses() }, 15_000); freshnessTimer = setInterval(() => { freshnessNow.value = Date.now() }, 15_000) }
async function refreshStatuses(): Promise<void> { if (!ws.ready || !ws.stores.length) return; try { const result = await window.shopilot.customerService.list({ limit: 200 }); if (!result.ok) { statusListError.value = result.error.message; return } statusListError.value = ''; const next: Record<string, CustomerMessageCheck> = {}; for (const item of (result.data?.items || []) as CustomerMessageCheck[]) next[item.storeId] = item; statuses.value = next } catch { statusListError.value = '读取客服消息状态失败' } }
function checkSelected(): void { const storeId = selectedStoreId.value; if (!storeId) return; void runStoreCheck(storeId) }
/**
 * 刷新全部店铺的消息状态。并发 2：既能让接待员一次看完，又不会同时
 * 拉起四家店的隐藏页（内存与平台风控都吃不消）。
 */
async function checkAllStores(): Promise<void> {
  if (checkingAll.value) return
  const ids = storeIds.value.slice()
  if (!ids.length) return
  checkingAll.value = true
  try {
    const queue = ids.slice()
    const worker = async (): Promise<void> => {
      while (queue.length) await runStoreCheck(queue.shift() as string)
    }
    await Promise.all(Array.from({ length: Math.min(2, queue.length) }, worker))
    await refreshStatuses()
  } finally {
    checkingAll.value = false
  }
}
function selectNextUnread(): void {
  if (nextUnreadId.value) selectStore(nextUnreadId.value)
  else ws.toast('当前没有未读店铺', 'info')
}
function onStatusChanged(payload: unknown): void { const item = payload as CustomerMessageCheck | null; if (!item?.storeId || !item.status) return; statuses.value = { ...statuses.value, [item.storeId]: item } }
function backToCommerce(): void { mobileStoreRailOpen.value = false; emit('back-commerce') }
function onCustomerServiceKeydown(event: KeyboardEvent): void {
  if (!props.active || event.key !== 'Escape' || !mobileStoreRailOpen.value) return
  event.preventDefault()
  mobileStoreRailOpen.value = false
}
/** 通知中心点击某店时切到该店（工作区已挂载的情况）。 */
function onCustomerServiceFocus(event: Event): void {
  const storeId = (event as CustomEvent<{ storeId?: string }>).detail?.storeId
  if (!storeId) return
  // 工作区没激活时 selectStore 不会被采纳，而随后 emit('open-customer-service') 触发的
  // syncSelectedStore 会沿用它记住的 selectedStoreId——通知点的那家店被丢掉（2026-12-05 审查）。
  if (props.active) selectStore(storeId)
  else pendingFocusStoreId = storeId
}
/** 接待快捷键：Ctrl+K 搜索、Alt+↑/↓ 切店、Ctrl+Shift+U 下一家未读。 */
function onCustomerServiceShortcut(event: KeyboardEvent): void {
  if (!props.active) return
  const target = event.target as HTMLElement | null
  if (target && (/^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName) || target.isContentEditable)) return
  const mod = event.ctrlKey || event.metaKey
  if (mod && !event.altKey && !event.shiftKey && (event.key === 'k' || event.key === 'K')) {
    event.preventDefault()
    searchInputEl.value?.focus()
    return
  }
  if (mod && event.shiftKey && !event.altKey && (event.key === 'u' || event.key === 'U')) {
    event.preventDefault()
    selectNextUnread()
    return
  }
  if (event.altKey && !mod && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
    const list = railStores.value
    if (!list.length) return
    event.preventDefault()
    const current = list.findIndex(store => store.id === selectedStoreId.value)
    const step = event.key === 'ArrowDown' ? 1 : -1
    const next = list[(current + step + list.length) % list.length]
    if (next) selectStore(next.id)
  }
}
watch(() => ws.stores.map(store => `${store.id}:${store.platform}:${serviceEntry(store)}`).join('|'), syncSelectedStore, { immediate: true })
// 新结果一到就校准"现在"：freshnessNow 每 15 秒才走一格，不校准的话刚检查完的结果
// 会被判成"状态过期"、未读数不显示，恰好是用户盯着看的那一刻（2026-12-05 审查）。
watch(statuses, next => { freshnessNow.value = freshnessNowAfterStatusChange(next, freshnessNow.value) })
watch(() => props.active, active => { mobileStoreRailOpen.value = false; if (active) syncSelectedStore() })
watch(() => props.active, active => {
  if (!active) return
  void nextTick(() => { if (selectedStoreId.value) kickPreparation(selectedStoreId.value) })
})
watch([selectedStoreId, () => activeState.value?.loading, () => activeState.value?.platformLoaded, () => activeState.value?.failed], () => {
  clearLoadSlow()
  if (!props.active) return
  const state = activeState.value
  if (!state || state.platformLoaded || state.failed) return
  // 加载遮罩在“loading”或“还没开始导航”时都可见；两种都要给超时出口。
  if (!state.loading && state.navigationStarted) return
  loadSlowTimer = setTimeout(() => { loadSlow.value = true }, 20_000)
}, { immediate: true })
watch(() => [props.active, ws.ready, ws.stores.length, ws.appLocked] as const, ([active, ready, count, locked]) => {
  // 后台监控随客服工作区启停：没进客服不启动隐藏页，离开客服立即停并释放。
  if (!active || !ready || !count) {
    stopStatusTimers()
    // 用户开启「后台监控」时，离开客服工作区也不停；默认仍按需停止并释放隐藏页。
    if (!backgroundMonitorEnabled.value) void applyMonitorActive(false)
    return
  }
  if (locked) {
    // 锁定时主进程已 pauseForAppLock 并释放隐藏页；此时 IPC 会被可信校验拒绝，
    // 再发一次停止请求只会换来一条假的"监控停止失败"提示（2026-12-05 审查）。
    stopStatusTimers()
    return
  }
  void applyMonitorActive(true)
  void refreshStatuses()
  startStatusTimers()
}, { immediate: true })
onMounted(() => {
  workspaceMounted = true
  void initCustomerMessageSound().then((enabled) => { soundEnabled.value = enabled })
  void initBackgroundMonitor()
  window.addEventListener('keydown', onCustomerServiceKeydown)
  window.addEventListener('keydown', onCustomerServiceShortcut)
  window.addEventListener('shopilot:customer-service-focus', onCustomerServiceFocus)
  const bridge = (window as Window & { shopilot?: Window['shopilot'] }).shopilot
  if (bridge) bridge.on(EVENT_CHANNELS.CUSTOMER_SERVICE_STATUS_CHANGED, onStatusChanged)
  ws.stores.forEach(ensureBrowserState)
})
onBeforeUnmount(() => {
  workspaceMounted = false
  ws.stores.forEach(store => bumpWebviewGeneration(store.id))
  preparingStoreIds.clear()
  stopStatusTimers()
  clearLoadSlow()
  window.removeEventListener('keydown', onCustomerServiceKeydown)
  window.removeEventListener('keydown', onCustomerServiceShortcut)
  window.removeEventListener('shopilot:customer-service-focus', onCustomerServiceFocus)
  const bridge = (window as Window & { shopilot?: Window['shopilot'] }).shopilot
  if (bridge) {
    bridge.off(EVENT_CHANNELS.CUSTOMER_SERVICE_STATUS_CHANGED, onStatusChanged)
    if (!backgroundMonitorEnabled.value) void applyMonitorActive(false)
  }
})
</script>

<style scoped>
.customer-service-workspace {
  position: absolute; inset: 0; z-index: 20; display: flex; min-width: 0; min-height: 0;
  flex-direction: column; overflow: hidden; background: #f5f6f8; color: #111827; opacity: 1; pointer-events: auto;
  transform: translate3d(0, 0, 0); will-change: transform, opacity;
}
.customer-service-workspace.workspace-hidden { z-index: 0; opacity: 0; pointer-events: none; transform: translate3d(-200vw, 0, 0); }

/* ---------- 顶部：Chrome 风格紧凑工具栏 ---------- */
.customer-service-toolbar {
  position: relative; z-index: 10; display: flex; min-height: 56px; flex: 0 0 56px; align-items: center;
  gap: 16px; padding: 0 148px 0 28px; border-bottom: 1px solid #e5e7eb; background: #fff;
  -webkit-app-region: drag;
}
.customer-mobile-nav-toggle { display: none; width: 32px; height: 32px; flex: 0 0 32px; align-items: center; justify-content: center; flex-direction: column; gap: 4px; border: 1px solid #e5e7eb; border-radius: 8px; background: #fff; cursor: pointer; -webkit-app-region: no-drag; }
.customer-mobile-nav-toggle span { display: block; width: 14px; height: 1.5px; border-radius: 2px; background: #4b5563; }
.customer-mobile-nav-toggle:hover, .customer-mobile-nav-toggle:focus-visible { border-color: #c4b5fd; outline: none; box-shadow: 0 0 0 3px rgba(109, 74, 255, .1); }
.customer-mobile-sidebar-backdrop { display: none; }
.cs-toolbar-brand { display: flex; min-width: 196px; align-items: center; gap: 10px; }
.cs-brand-mark { display: grid; width: 30px; height: 30px; place-items: center; border-radius: 8px; background: #6d4aff; color: #fff; font-size: 15px; }
.cs-toolbar-brand div { display: grid; gap: 1px; }
.cs-toolbar-brand strong { color: #111827; font-size: 14px; }
.cs-toolbar-brand span { color: #6b7280; font-size: 10px; }
.workspace-switcher { display: inline-flex; align-items: center; gap: 2px; padding: 3px; border: 1px solid #e5e7eb; border-radius: 9px; background: #f3f4f6; -webkit-app-region: no-drag; }
.workspace-tab { display: inline-flex; min-height: 26px; align-items: center; gap: 6px; padding: 0 11px; border: 0; border-radius: 7px; background: transparent; color: #6b7280; cursor: pointer; font-size: 11.5px; font-weight: 600; white-space: nowrap; }
.workspace-tab:hover, .workspace-tab:focus-visible { background: #fff; color: #111827; outline: none; }
.workspace-tab.active { background: #fff; color: #111827; box-shadow: 0 1px 3px rgba(17, 24, 39, .08); }
.workspace-product-spark { color: #6d4aff; font-size: 13px; line-height: 1; }
.customer-service-toolbar-actions { display: flex; min-width: 0; align-items: center; gap: 14px; margin-left: auto; -webkit-app-region: no-drag; }
.customer-service-sound-toggle { display: inline-flex; align-items: center; gap: 5px; color: #6b7280; cursor: pointer; font-size: 10.5px; white-space: nowrap; }
.customer-service-sound-toggle input { width: 13px; height: 13px; accent-color: #6d4aff; }
.customer-service-live { display: inline-flex; align-items: center; gap: 6px; color: #15803d; font-size: 10px; white-space: nowrap; }
.customer-service-live i { width: 6px; height: 6px; border-radius: 50%; background: #22c55e; }
.customer-service-back { min-height: 30px; padding: 0 12px; border: 1px solid #e5e7eb; border-radius: 8px; background: #fff; color: #374151; cursor: pointer; font-size: 11px; font-weight: 600; white-space: nowrap; }
.customer-service-back:hover, .customer-service-back:focus-visible { border-color: #c4b5fd; background: #f5f3ff; color: #5b3df5; outline: none; }

/* ---------- 主体 ---------- */
.customer-service-body { display: flex; min-width: 0; min-height: 0; flex: 1; }

/* 左侧接待收件箱 */
.customer-service-store-rail { display: flex; width: 300px; min-width: 248px; flex: 0 0 300px; min-height: 0; flex-direction: column; border-right: 1px solid #e5e7eb; background: #fff; }
.cs-rail-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 16px 16px 10px; }
.cs-rail-title { display: grid; gap: 2px; }
.cs-rail-eyebrow { color: #9ca3af; font-size: 9px; font-weight: 800; letter-spacing: .12em; line-height: 1.2; }
.cs-rail-title strong { color: #111827; font-size: 16px; }
.cs-rail-head-right { display: flex; align-items: center; gap: 6px; }
.cs-total-unread { display: inline-flex; min-height: 22px; align-items: center; padding: 0 8px; border-radius: 999px; background: #fee2e2; color: #b91c1c; font-size: 10.5px; font-weight: 800; white-space: nowrap; }
.store-count { display: inline-flex; min-width: 22px; height: 22px; align-items: center; justify-content: center; padding: 0 6px; border-radius: 999px; background: #f3f4f6; color: #6b7280; font-size: 11px; font-weight: 700; }
.cs-icon-btn { display: grid; width: 28px; height: 28px; place-items: center; border: 1px solid #e5e7eb; border-radius: 8px; background: #fff; color: #4b5563; cursor: pointer; font-size: 14px; }
.cs-icon-btn:hover, .cs-icon-btn:focus-visible { border-color: #c4b5fd; background: #f5f3ff; color: #5b3df5; outline: none; }
.cs-icon-btn:disabled { color: #9ca3af; cursor: progress; }
.cs-icon-btn.on { border-color: #c4b5fd; background: #f3f0ff; color: #5b3df5; }
.cs-capability-note { display: flex; min-height: 28px; flex: 0 0 auto; align-items: center; gap: 7px; padding: 0 12px; border-bottom: 1px solid #fde68a; background: #fffbeb; color: #92400e; font-size: 10.5px; }
.cs-capability-note > span { display: grid; width: 14px; height: 14px; place-items: center; border-radius: 50%; background: #fef3c7; font-size: 9px; font-weight: 800; }
.cs-rail-search { display: flex; align-items: center; gap: 6px; height: 32px; margin: 0 16px 10px; padding: 0 9px; border: 1px solid #e5e7eb; border-radius: 8px; background: #f9fafb; color: #9ca3af; }
.cs-rail-search input { min-width: 0; flex: 1; border: 0; background: transparent; color: #111827; font-size: 12px; outline: none; }
.cs-rail-search button { border: 0; background: transparent; color: #9ca3af; cursor: pointer; font-size: 13px; }
.store-rail-filters { display: flex; gap: 4px; padding: 0 16px 10px; }
.store-rail-filters button { min-height: 24px; padding: 0 8px; border: 1px solid transparent; border-radius: 7px; background: #f3f4f6; color: #6b7280; cursor: pointer; font-size: 10.5px; white-space: nowrap; }
.store-rail-filters button:hover, .store-rail-filters button:focus-visible { background: #ede9fe; color: #5b3df5; outline: none; }
.store-rail-filters button.on { border-color: #ddd6fe; background: #ede9fe; color: #5b3df5; font-weight: 700; }
.store-rail-filters .store-rail-next { margin-left: auto; }
.store-rail-filters .store-rail-next:disabled { color: #b6bdc7; cursor: not-allowed; }
.customer-service-store-list { min-height: 0; flex: 1; overflow-y: auto; padding: 0 8px 10px; scrollbar-width: thin; }
.customer-service-store { display: flex; width: 100%; min-height: 58px; align-items: center; gap: 10px; padding: 9px 8px; border: 0; border-radius: 9px; background: transparent; color: #111827; cursor: pointer; text-align: left; }
.customer-service-store:hover, .customer-service-store:focus-visible { background: #f5f6f8; outline: none; }
.customer-service-store.active { background: #f3f0ff; box-shadow: inset 2px 0 #6d4aff; }
.store-avatar { display: grid; width: 32px; height: 32px; flex: 0 0 32px; place-items: center; border-radius: 8px; color: #fff; font-size: 13px; font-weight: 800; }
.store-copy { display: grid; min-width: 0; flex: 1; gap: 2px; }
.store-copy strong, .store-copy small { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.store-copy strong { color: #111827; font-size: 12.5px; }
.store-copy small { color: #9ca3af; font-size: 10.5px; }
.store-state { display: grid; min-width: 44px; justify-items: end; gap: 4px; }
.store-state small { color: #9ca3af; font-size: 10px; white-space: nowrap; }
.store-state small.unread { padding: 2px 7px; border-radius: 999px; background: #fee2e2; color: #b91c1c; font-weight: 800; }
.store-state-dot { width: 6px; height: 6px; border-radius: 50%; background: #d1d5db; }
.store-state-dot.available { background: #22c55e; }
.store-state-dot.error { background: #ef4444; }
.store-state-dot.checking { background: #6d4aff; }
.store-state-dot.changed { background: #f59e0b; }
.customer-service-rail-state { display: grid; justify-items: center; gap: 8px; padding: 26px 14px; color: #9ca3af; font-size: 11px; text-align: center; }
.customer-service-rail-state strong { color: #374151; font-size: 12px; }
.state-spinner { width: 18px; height: 18px; border: 2px solid #ede9fe; border-top-color: #6d4aff; border-radius: 50%; animation: customer-service-spin .8s linear infinite; }
.rail-empty-icon { display: grid; width: 30px; height: 30px; place-items: center; border-radius: 8px; background: #f3f0ff; color: #6d4aff; font-size: 17px; }
.store-rail-footnote { display: flex; align-items: flex-start; gap: 6px; margin: 0 12px; padding: 10px 2px 14px; border-top: 1px solid #eef0f3; color: #9ca3af; font-size: 10px; line-height: 1.55; }
.footnote-icon { display: grid; width: 14px; height: 14px; flex: 0 0 14px; place-items: center; border-radius: 50%; background: #f3f0ff; color: #6d4aff; font-size: 9px; font-weight: 800; }

/* 右侧接待台 */
.customer-service-main { display: flex; min-width: 0; min-height: 0; flex: 1; flex-direction: column; padding: 12px 14px; background: #f5f6f8; }
.customer-service-browser { display: flex; width: 100%; min-width: 0; min-height: 0; flex: 1; flex-direction: column; }
.customer-browser-shell { display: flex; min-width: 0; min-height: 0; flex: 1; flex-direction: column; overflow: hidden; border: 1px solid #e5e7eb; border-radius: 10px; background: #fff; box-shadow: 0 1px 3px rgba(17, 24, 39, .04); }
.cs-main-head { display: flex; min-height: 56px; flex: 0 0 56px; align-items: center; gap: 14px; padding: 0 14px; border-bottom: 1px solid #eef0f3; }
.cs-store-id { display: flex; min-width: 0; align-items: center; gap: 9px; }
.cs-store-avatar { display: grid; width: 32px; height: 32px; flex: 0 0 32px; place-items: center; border-radius: 8px; color: #fff; font-size: 13px; font-weight: 800; }
.cs-store-titles { display: grid; min-width: 0; gap: 1px; }
.cs-store-titles strong, .cs-store-titles span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.cs-store-titles strong { color: #111827; font-size: 13px; }
.cs-store-titles span { color: #9ca3af; font-size: 10.5px; }
.cs-head-meta { display: flex; min-width: 0; align-items: center; gap: 8px; margin-left: auto; }
.message-counts { display: inline-flex; align-items: center; gap: 3px; min-height: 24px; padding: 0 9px; border-radius: 999px; background: #f3f4f6; color: #4b5563; font-size: 10px; font-weight: 700; white-space: nowrap; }
.message-counts b { color: #111827; font-size: 11px; }
.message-counts em { color: #9ca3af; font-style: normal; font-weight: 600; }
.message-status { display: inline-flex; align-items: center; gap: 6px; min-height: 24px; padding: 0 9px; border-radius: 999px; background: #fffbeb; color: #92400e; font-size: 10px; font-weight: 700; white-space: nowrap; }
.message-status i { width: 6px; height: 6px; border-radius: 50%; background: #f59e0b; }
.message-status.available { background: #ecfdf5; color: #15803d; }
.message-status.available i { background: #22c55e; }
.message-status.error { background: #fef2f2; color: #b91c1c; }
.message-status.error i { background: #ef4444; }
.message-status.checking { background: #f3f0ff; color: #5b3df5; }
.message-status.checking i { background: #6d4aff; }
.cs-checked { color: #9ca3af; font-size: 10px; white-space: nowrap; }
.cs-head-actions { display: flex; align-items: center; gap: 8px; }
.cs-btn { min-height: 28px; padding: 0 10px; border: 1px solid #e5e7eb; border-radius: 7px; background: #fff; color: #374151; cursor: pointer; font-size: 11px; white-space: nowrap; }
.cs-btn:hover, .cs-btn:focus-visible { border-color: #c4b5fd; background: #f5f3ff; color: #5b3df5; outline: none; }
.cs-btn:disabled { color: #9ca3af; cursor: progress; }
.cs-btn.primary { border-color: #6d4aff; background: #6d4aff; color: #fff; }
.cs-btn.primary:hover, .cs-btn.primary:focus-visible { border-color: #5b3df5; background: #5b3df5; color: #fff; }

/* 页面导航条 */
.customer-browser-addressbar { display: flex; min-height: 40px; flex: 0 0 40px; align-items: center; gap: 8px; padding: 0 10px; border-bottom: 1px solid #eef0f3; background: #fafbfc; }
.browser-nav-actions { display: flex; gap: 1px; }
.browser-nav-button { display: grid; width: 26px; height: 26px; place-items: center; border: 0; border-radius: 6px; background: transparent; color: #4b5563; cursor: pointer; font-size: 18px; line-height: 1; }
.browser-nav-button:hover, .browser-nav-button:focus-visible { background: #f3f0ff; color: #5b3df5; outline: none; }
.browser-nav-button:disabled { color: #cbd0d8; cursor: not-allowed; }
.customer-browser-url { display: flex; min-width: 0; min-height: 26px; flex: 1; align-items: center; gap: 6px; padding: 0 9px; border: 1px solid #e5e7eb; border-radius: 7px; background: #fff; color: #6b7280; }
.url-lock { color: #9ca3af; font-size: 11px; }
.url-value { overflow: hidden; font-size: 10.5px; text-overflow: ellipsis; white-space: nowrap; }
.customer-browser-load-state { display: inline-flex; min-width: 56px; align-items: center; gap: 5px; color: #9ca3af; font-size: 10px; white-space: nowrap; }
.customer-browser-load-state i { width: 6px; height: 6px; border-radius: 50%; background: #9ca3af; }
.customer-browser-load-state.loading { color: #5b3df5; }
.customer-browser-load-state.loading i { background: #6d4aff; }
.customer-browser-load-state.failed { color: #b91c1c; }
.customer-browser-load-state.failed i { background: #ef4444; }

/* 页面区域 */
.customer-service-browser-viewport { position: relative; min-width: 0; min-height: 0; flex: 1; overflow: hidden; background: #f9fafb; }
.customer-service-webview { position: absolute; inset: 0; width: 100%; height: 100%; border: 0; background: #fff; }
.customer-browser-loading, .customer-browser-error, .customer-browser-empty { position: absolute; inset: 0; display: grid; align-content: center; justify-items: center; gap: 8px; padding: 30px; background: #fff; color: #6b7280; font-size: 11px; text-align: center; }
.customer-browser-loading strong, .customer-browser-error strong, .customer-browser-empty strong { color: #111827; font-size: 14px; }
.customer-browser-loading .state-spinner { width: 26px; height: 26px; }
.customer-browser-empty-icon, .customer-browser-error-icon { display: grid; width: 42px; height: 42px; place-items: center; border-radius: 12px; background: #f3f0ff; color: #6d4aff; font-size: 20px; font-weight: 800; }
.customer-browser-error-icon { background: #fef2f2; color: #dc2626; }
.customer-browser-error .customer-service-primary { margin-top: 4px; }
.customer-browser-footer { display: flex; min-height: 32px; flex: 0 0 32px; align-items: center; gap: 8px; padding: 0 12px; border-top: 1px solid #eef0f3; color: #9ca3af; font-size: 10px; }
.footer-primary { display: inline-flex; align-items: center; gap: 5px; color: #15803d; font-weight: 700; white-space: nowrap; }
.footer-primary i { width: 6px; height: 6px; border-radius: 50%; background: #22c55e; }
.footer-note { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.footer-spacer { flex: 1; }
.footer-error { overflow: hidden; max-width: 260px; color: #b91c1c; text-overflow: ellipsis; white-space: nowrap; }

/* 空态 */
.customer-service-state { display: grid; min-width: 0; min-height: 0; height: 100%; place-items: center; padding: 24px; }
.customer-service-state-card { display: grid; max-width: 440px; justify-items: center; gap: 8px; padding: 34px 38px; border: 1px solid #e5e7eb; border-radius: 14px; background: #fff; box-shadow: 0 8px 24px rgba(17, 24, 39, .05); text-align: center; }
.customer-service-state-icon { display: grid; width: 44px; height: 44px; place-items: center; border-radius: 12px; background: #f3f0ff; color: #6d4aff; font-size: 20px; font-weight: 700; }
.customer-service-state-card strong { color: #111827; font-size: 16px; }
.customer-service-state-card > span:not(.customer-service-state-icon) { color: #6b7280; font-size: 11px; line-height: 1.65; }
.sr-only { position: absolute; width: 1px; height: 1px; padding: 0; overflow: hidden; clip: rect(0, 0, 0, 0); white-space: nowrap; clip-path: inset(50%); }
.customer-service-primary { min-height: 32px; margin-top: 8px; padding: 0 14px; border: 1px solid #6d4aff; border-radius: 8px; background: #6d4aff; color: #fff; cursor: pointer; font-size: 11px; font-weight: 700; }
.customer-service-primary:hover, .customer-service-primary:focus-visible { border-color: #5b3df5; background: #5b3df5; outline: none; }
@keyframes customer-service-spin { to { transform: rotate(360deg); } }

@media (max-width: 1100px) {
  .customer-service-toolbar { gap: 10px; }
  .cs-toolbar-brand { min-width: 0; }
  .cs-toolbar-brand span { display: none; }
  .customer-service-live { display: none; }
  .customer-service-store-rail { width: 260px; flex-basis: 260px; }
  .cs-checked { display: none; }
}
@media (max-width: 900px) {
  .customer-service-toolbar { padding: 0 148px 0 16px; }
  .customer-service-store-rail { width: 224px; min-width: 200px; flex-basis: 224px; }
  .customer-service-main { padding: 10px; }
  .cs-main-head { gap: 8px; padding: 0 10px; }
  .cs-store-titles span { display: none; }
  .message-counts { display: none; }
  .footer-note { display: none; }
  .store-rail-filters button { padding: 0 6px; }
}
@media (max-width: 720px) {
  .customer-service-toolbar { min-height: 56px; flex-basis: 56px; gap: 8px; padding: 0 12px; }
  .customer-mobile-nav-toggle { display: inline-flex; }
  .cs-toolbar-brand { min-width: 0; flex: 1 1 auto; gap: 8px; }
  .cs-brand-mark { width: 28px; height: 28px; border-radius: 8px; font-size: 14px; }
  .cs-toolbar-brand strong { font-size: 13px; }
  .cs-toolbar-brand span, .customer-service-sound-toggle, .customer-service-live, .customer-service-back { display: none; }
  .customer-service-toolbar .workspace-switcher { flex: 0 0 auto; max-width: 120px; overflow-x: auto; scrollbar-width: none; }
  .customer-service-toolbar .workspace-switcher::-webkit-scrollbar { display: none; }
  .customer-service-toolbar .workspace-tab { padding: 0 7px; font-size: 11px; }
  .customer-service-body { position: relative; }
  .customer-service-store-rail { position: fixed; inset: 56px auto 0 0; z-index: 160; width: min(300px, 88vw); min-width: min(300px, 88vw); flex-basis: auto; transform: translateX(-105%); transition: transform .2s ease; box-shadow: 18px 0 46px rgba(17, 24, 39, .2); }
  .customer-service-store-rail.mobile-open { transform: translateX(0); }
  .customer-mobile-sidebar-backdrop { position: fixed; inset: 56px 0 0; z-index: 150; display: block; border: 0; background: rgba(17, 24, 39, .35); backdrop-filter: blur(2px); cursor: pointer; }
  .customer-service-main { padding: 8px; }
  .cs-main-head { min-height: 52px; flex-basis: 52px; flex-wrap: nowrap; padding: 6px 10px; gap: 6px; }
  .cs-store-id { min-width: 0; flex: 1 1 auto; }
  .cs-head-meta { display: none; }
  .cs-head-actions { margin-left: auto; }
  .customer-browser-addressbar { min-height: 38px; flex-basis: 38px; }
  .customer-browser-footer { min-height: 30px; flex-basis: 30px; }
  .footer-note { display: none; }
}
</style>

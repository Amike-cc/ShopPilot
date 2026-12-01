<template>
  <div class="ui-page overview-page">
    <div class="ui-page__inner">
      <header class="ui-page-head">
        <div class="ui-page-head__copy">
          <span class="ui-eyebrow">WORKSPACE / OVERVIEW</span>
          <h1 class="ui-page-title">经营总览</h1>
          <p class="ui-page-desc">销售、退款与投放一屏看完。数字来自本机最近一次采集，读不到的指标显示「—」。</p>
        </div>
        <div class="ui-page-actions">
          <button
            type="button"
            class="ui-btn ui-btn--secondary"
            data-test="overview-refresh"
            :disabled="collectState.running || dataState === 'loading'"
            @click="refreshData"
          >
            <AppIcon name="refresh" :size="14" />
            {{ refreshLabel }}
          </button>
          <button v-if="aiAssistantInstalled" type="button" class="ui-btn ui-btn--primary" @click="emit('open-assistant')">
            <AppIcon name="sparkles" :size="14" />
            问问 AI
          </button>
        </div>
      </header>

      <div v-if="dataState === 'error'" class="ui-notice ui-notice--error" role="alert">
        <AppIcon name="alert" :size="15" />
        <span>{{ dataError || '首页数据暂时无法读取' }}</span>
        <button type="button" class="ui-btn ui-btn--ghost ui-btn--sm" @click="loadDashboardData">重试</button>
      </div>

      <div
        v-if="invoicesInstalled && invoiceTodoState !== 'loading' && pendingInvoices.length"
        class="ov-todo-banner"
        data-test="overview-invoice-todo"
      >
        <span class="ov-todo-banner__icon"><AppIcon name="receipt" :size="16" /></span>
        <div class="ov-todo-banner__copy">
          <strong>待开发票 {{ pendingInvoices.length }} 家店铺</strong>
          <span>{{ pendingInvoices.slice(0, 4).map(item => item.name).join('、') }}<template v-if="pendingInvoices.length > 4"> 等</template></span>
        </div>
        <button type="button" class="ui-btn ui-btn--secondary ui-btn--sm" @click="emit('open-invoices')">
          去处理<AppIcon name="arrow-right" :size="13" />
        </button>
      </div>

      <section id="sales-trend" class="ui-card ov-summary" data-test="overview-summary">
        <div class="ov-summary-head">
          <div class="ov-summary-title">
            <h2>销售概览</h2>
            <p>{{ periodLabel }} · 核心经营指标</p>
          </div>
          <div class="ov-summary-tools">
            <div class="ui-seg" role="tablist" aria-label="统计范围">
              <button
                v-for="periodOption in periodOptions"
                :key="periodOption.key"
                type="button"
                :class="{ on: period === periodOption.key }"
                :aria-selected="period === periodOption.key"
                role="tab"
                @click="period = periodOption.key"
              >{{ periodOption.label }}</button>
            </div>
            <select v-model="selectedPlatform" class="ui-select ov-platform" aria-label="平台筛选">
              <option value="all">全部平台</option>
              <option v-for="platform in platformOptions" :key="platform" :value="platform">{{ platform }}</option>
            </select>
          </div>
        </div>

        <div class="ov-statusline">
          <span :class="['ui-chip', platformOnlineTone]" :title="`${platformOnlineSummary} 个平台正常连接`">{{ platformOnlineSummary }}</span>
          <span :class="['ui-chip', dataStale ? 'ui-chip--warning' : 'ui-chip--soft']" data-test="overview-data-age">{{ latestDataAt ? `数据 ${dataAgeLabel}` : '尚未采集' }}</span>
          <span class="ov-status-note">{{ !latestDataAt ? '还没有采集记录，点右上角「刷新数据」开始采集。' : dataStale ? '数据较旧，点右上角「刷新数据」重新采集；缺失字段如实显示「—」。' : '自动采集每 10 分钟一次；缺失字段如实显示「—」，不当成 0。' }}</span>
          <button type="button" class="ui-btn ui-btn--ghost ui-btn--sm ov-analytics-link" @click="emit('navigate', 'analytics')">
            数据分析<AppIcon name="arrow-right" :size="13" />
          </button>
        </div>

        <div class="ov-kpis">
          <div v-for="kpi in kpiRow" :key="kpi.key" class="ov-kpi" :title="kpi.hint">
            <span class="ov-kpi-label">{{ kpi.label }}</span>
            <strong :class="['ov-kpi-value', { placeholder: kpi.value === '—' }]">{{ kpi.value }}</strong>
            <span v-if="kpi.delta !== null" :class="['ov-kpi-delta', deltaClass(kpi)]">
              <AppIcon :name="kpi.delta >= 0 ? 'trend-up' : 'trend-down'" :size="12" />
              {{ Math.abs(kpi.delta).toFixed(1) }}%
            </span>
            <span v-else class="ov-kpi-note">{{ kpi.note }}</span>
          </div>
        </div>

        <div class="ov-trend">
          <div class="ov-trend-head">
            <div class="ov-trend-copy">
              <h3>销售趋势 <span class="ov-trend-scope">{{ trendScopeLabel }}</span></h3>
              <p v-if="trendPlot.length">{{ trendCaption }}</p>
            </div>
            <div v-if="trendPlot.length" class="ov-legend">
              <span><i class="legend-dot gmv"></i>销售额（左轴）</span>
              <span><i class="legend-dot orders"></i>订单数（右轴）</span>
            </div>
          </div>

          <div class="ov-chart-wrap">
            <div v-if="snapshotState === 'loading' || collectedState === 'loading'" class="ui-loading"><span class="ui-spinner"></span>正在读取趋势数据…</div>
            <div v-else-if="snapshotState === 'error' && collectedState === 'error'" class="ui-empty ui-empty--compact">
              <div class="ui-empty__icon"><AppIcon name="alert" :size="20" /></div>
              <strong class="ui-empty__title">趋势数据读取失败</strong>
              <button type="button" class="ui-btn ui-btn--secondary ui-btn--sm" @click="loadSnapshots(); loadCollectedMetrics()">
                <AppIcon name="refresh" :size="13" />重试
              </button>
            </div>
            <div v-else-if="!trendPlot.length" class="ov-trend-empty">
              <AppIcon name="chart" :size="16" />
              <span>{{ trendEmptyHint }}</span>
              <button type="button" class="ui-btn ui-btn--ghost ui-btn--sm" @click="emit('navigate', 'analytics')">
                去数据分析<AppIcon name="arrow-right" :size="12" />
              </button>
            </div>
            <template v-else>
              <svg class="ov-chart" viewBox="0 0 920 260" role="img" aria-label="销售额和订单数趋势图" @mouseleave="hoveredPoint = null">
                <defs>
                  <linearGradient id="gmv-fill" x1="0" x2="0" y1="0" y2="1">
                    <stop class="gmv-stop-top" offset="0" stop-opacity=".18" />
                    <stop class="gmv-stop-bottom" offset="1" stop-opacity="0" />
                  </linearGradient>
                </defs>
                <g class="chart-grid">
                  <template v-for="tick in chartYAxis" :key="tick.value">
                    <line x1="62" :y1="tick.y" x2="874" :y2="tick.y" />
                    <text class="chart-y-label" x="48" :y="tick.y + 4" text-anchor="end">{{ tick.label }}</text>
                  </template>
                  <template v-if="orderPath">
                    <text v-for="tick in chartYAxisOrders" :key="`o-${tick.value}`" class="chart-y-label chart-y-label--right" x="882" :y="tick.y + 4" text-anchor="start">{{ tick.label }}</text>
                  </template>
                  <line v-for="point in trendPlot" :key="`v-${point.key}`" class="chart-grid-v" :x1="point.x" y1="18" :x2="point.x" y2="216" />
                </g>
                <path v-if="gmvAreaPath" :d="gmvAreaPath" class="chart-area" />
                <path v-if="orderPath" :d="orderPath" class="chart-line order-line" />
                <path v-if="gmvPath" :d="gmvPath" class="chart-line gmv-line" />
                <g v-for="point in trendPlot" :key="point.key">
                  <text v-if="point.showLabel" class="chart-x-label" :x="point.x" y="244" text-anchor="middle">{{ point.label }}</text>
                  <circle v-if="point.gmvY !== null" class="chart-point gmv-point" :cx="point.x" :cy="point.gmvY" r="3" @mouseenter="hoveredPoint = point" />
                  <circle v-if="point.ordersY !== null" class="chart-point order-point" :cx="point.x" :cy="point.ordersY" r="2.6" @mouseenter="hoveredPoint = point" />
                </g>
                <line v-if="hoveredPoint" class="chart-guide" :x1="hoveredPoint.x" y1="14" :x2="hoveredPoint.x" y2="216" />
                <circle v-if="hoveredPoint && hoveredPoint.gmvY !== null" class="chart-hover-dot gmv" :cx="hoveredPoint.x" :cy="hoveredPoint.gmvY" r="4" />
                <circle v-if="hoveredPoint && hoveredPoint.ordersY !== null" class="chart-hover-dot orders" :cx="hoveredPoint.x" :cy="hoveredPoint.ordersY" r="4" />
              </svg>
              <div v-if="hoveredPoint" class="trend-tooltip" :style="tooltipStyle">
                <strong>{{ hoveredPoint.fullLabel }}</strong>
                <span v-if="hoveredPoint.gmv !== null"><i class="legend-dot gmv"></i>销售额 <b>{{ formatNumber(hoveredPoint.gmv) }}</b></span>
                <span v-if="hoveredPoint.orders !== null"><i class="legend-dot orders"></i>订单数 <b>{{ formatNumber(hoveredPoint.orders) }}</b></span>
              </div>
            </template>
          </div>
        </div>
      </section>
    </div>
  </div>
</template>

<script setup lang="ts">
import AppIcon from '../../../components/ui/AppIcon.vue'
import { computed } from 'vue'
import { useDashboardOverview, type LoadState } from '../use-dashboard-overview'
import { isModuleInstalled } from '../use-app-modules'

/**
 * 「经营总览」页（2026-12-01 二次重构）。
 *
 * 只保留一条主线：销售概览 KPI → 趋势 → 数据状态。
 * 删除：只有一个入口的「快捷操作」卡、与顶部按钮重复的 AI 推广卡、
 * 与店铺管理重复的大块「平台同步状态」卡；待开发票收成一条紧凑待办条。
 * 数据层仍完全沿用 use-dashboard-overview.ts，不改采集/口径/趋势算法。
 */
defineProps<{
  invoiceTodoState: LoadState
  pendingInvoices: Array<{ id: string; name: string; badge: string; tone: string }>
}>()
const emit = defineEmits<{
  navigate: [page: 'stores' | 'analytics']
  'open-invoices': []
  'open-assistant': []
  notice: [message: string]
  'refresh-invoice-todo': []
}>()

const {
  period, periodOptions, selectedPlatform, platformOptions,
  dataState, dataError, snapshotState, collectedState, hoveredPoint,
  kpiRow, deltaClass, formatNumber,
  trendPlot, chartYAxis, gmvAreaPath, orderPath, gmvPath, tooltipStyle,
  trendCaption, trendEmptyHint, trendScopeLabel,
  dataAgeLabel, dataStale, latestDataAt, chartYAxisOrders,
  platformOnlineSummary, platformOnlineTone,
  collectState, refreshLabel, refreshData, loadDashboardData, loadSnapshots, loadCollectedMetrics
} = useDashboardOverview({
  onNotice: message => emit('notice', message),
  refreshInvoiceTodo: () => emit('refresh-invoice-todo')
})

const aiAssistantInstalled = computed(() => isModuleInstalled('ai-assistant'))
const invoicesInstalled = computed(() => isModuleInstalled('invoices'))
const periodLabel = computed(() => periodOptions.find(option => option.key === period.value)?.label || '')
</script>

<style scoped>
/* ---------------- 经营总览 ----------------
   单一主线：KPI → 趋势 → 数据状态。使用 tokens.css 令牌，不引入独立主题。 */
.overview-page {
  padding-top: var(--sp-5);
}

.ov-summary {
  padding: var(--sp-5);
}

.ov-summary-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--sp-3);
  flex-wrap: wrap;
}
.ov-summary-title h2 {
  margin: 0;
  color: var(--ui-text);
  font-size: var(--text-18);
  font-weight: var(--weight-semibold);
}
.ov-summary-title p {
  margin: 4px 0 0;
  color: var(--ui-text-muted);
  font-size: var(--text-12);
}
.ov-summary-tools {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  flex-wrap: wrap;
}
.ov-platform {
  width: 128px;
  height: 30px;
  font-size: var(--text-12);
}

.ov-statusline {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  flex-wrap: wrap;
  margin: var(--sp-3) 0 var(--sp-4);
}
.ov-status-note {
  min-width: 0;
  flex: 1;
  color: var(--ui-text-muted);
  font-size: var(--text-11);
}
.ov-analytics-link {
  flex: 0 0 auto;
}

/* KPI 带：统一底色 + 1px 分隔，不再用六种彩色左边框。 */
.ov-kpis {
  display: grid;
  grid-template-columns: repeat(6, minmax(0, 1fr));
  padding: var(--sp-3);
  border: 1px solid var(--ui-border);
  border-radius: var(--r-md);
  background: var(--ui-surface-sunken);
}
.ov-kpi {
  display: flex;
  min-width: 0;
  flex-direction: column;
  gap: 4px;
  padding: 0 var(--sp-3);
  border-left: 1px solid var(--ui-border);
}
.ov-kpi:first-child {
  padding-left: 0;
  border-left: 0;
}
.ov-kpi-label {
  overflow: hidden;
  color: var(--ui-text-muted);
  font-size: var(--text-12);
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ov-kpi-value {
  overflow: hidden;
  color: var(--ui-text);
  font-family: var(--font-num);
  font-size: var(--text-24);
  font-weight: var(--weight-semibold);
  letter-spacing: -0.03em;
  line-height: 1.15;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ov-kpi-value.placeholder {
  color: var(--ui-text-disabled);
  font-weight: var(--weight-regular);
}
.ov-kpi-delta {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  color: var(--ui-text-muted);
  font-size: var(--text-11);
  font-weight: var(--weight-medium);
}
.ov-kpi-delta.up {
  color: var(--delta-up);
}
.ov-kpi-delta.down {
  color: var(--delta-down);
}
.ov-kpi-note {
  display: -webkit-box;
  overflow: hidden;
  color: var(--ui-text-muted);
  font-size: var(--text-11);
  line-height: 1.4;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
}

/* 趋势区：与 KPI 同卡，用分隔线而不是第二张卡。 */
.ov-trend {
  margin-top: var(--sp-5);
  padding-top: var(--sp-4);
  border-top: 1px solid var(--ui-border);
}
.ov-trend-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--sp-3);
  flex-wrap: wrap;
}
.ov-trend-copy h3 {
  margin: 0;
  color: var(--ui-text);
  font-size: var(--text-14);
  font-weight: var(--weight-semibold);
}
.ov-trend-scope {
  margin-left: 6px;
  color: var(--ui-text-muted);
  font-size: var(--text-11);
  font-weight: var(--weight-regular);
}
.ov-trend-copy p {
  margin: 4px 0 0;
  color: var(--ui-text-muted);
  font-size: var(--text-11);
  line-height: var(--leading-snug);
}
.ov-chart-wrap {
  position: relative;
  min-height: 0;
  margin-top: var(--sp-2);
}
.ov-trend-empty {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 14px 12px;
  border: 1px dashed var(--ui-border);
  border-radius: var(--r-md);
  background: var(--ui-surface-sunken);
  color: var(--ui-text-muted);
  font-size: var(--text-11);
}
.ov-trend-empty > span {
  min-width: 0;
  flex: 1;
  line-height: var(--leading-snug);
}
.ov-chart {
  display: block;
  width: 100%;
  height: auto;
  overflow: visible;
}
.chart-grid line,
.chart-grid-v {
  stroke: var(--ui-border);
  stroke-width: 1;
}
.chart-grid-v {
  stroke: var(--ui-surface-sunken);
}
.chart-y-label,
.chart-x-label {
  fill: var(--ui-text-muted);
  font-size: 10.5px;
  font-family: var(--font-num);
}
.chart-y-label--right {
  fill: var(--ui-text-muted);
}
.gmv-stop-top,
.gmv-stop-bottom {
  stop-color: var(--brand-500);
}
.chart-area {
  fill: url(#gmv-fill);
}
.chart-line {
  fill: none;
  stroke-width: 2;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.gmv-line {
  stroke: var(--brand);
}
.order-line {
  stroke: #14b8a6;
  stroke-dasharray: 4 3;
  stroke-width: 1.6;
}
.chart-point {
  cursor: pointer;
  transition: r var(--dur-fast) var(--ease);
}
.gmv-point {
  fill: var(--ui-surface);
  stroke: var(--brand);
  stroke-width: 2;
}
.order-point {
  fill: var(--ui-surface);
  stroke: #14b8a6;
  stroke-width: 1.8;
}
.chart-point:hover {
  r: 5;
}
.chart-guide {
  stroke: var(--ui-border-strong);
  stroke-dasharray: 3 3;
}
.chart-hover-dot.gmv {
  fill: var(--brand);
  stroke: var(--ui-surface);
  stroke-width: 2;
}
.chart-hover-dot.orders {
  fill: #14b8a6;
  stroke: var(--ui-surface);
  stroke-width: 2;
}
.trend-tooltip {
  position: absolute;
  top: 8px;
  display: flex;
  min-width: 168px;
  flex-direction: column;
  gap: 4px;
  padding: 9px 11px;
  border: 1px solid var(--ui-border);
  border-radius: var(--r-md);
  background: var(--ui-surface);
  box-shadow: var(--e2);
  transform: translateX(-50%);
  pointer-events: none;
}
.trend-tooltip strong {
  color: var(--ui-text);
  font-size: var(--text-12);
  font-weight: var(--weight-semibold);
}
.trend-tooltip span {
  display: flex;
  align-items: center;
  gap: 5px;
  color: var(--ui-text-muted);
  font-size: var(--text-11);
}
.trend-tooltip b {
  margin-left: auto;
  color: var(--ui-text);
  font-variant-numeric: tabular-nums;
}
.ov-legend {
  display: flex;
  align-items: center;
  gap: var(--sp-4);
  color: var(--ui-text-muted);
  font-size: var(--text-11);
}
.ov-legend span {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}
.legend-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
}
.legend-dot.gmv {
  background: var(--brand);
}
.legend-dot.orders {
  background: #14b8a6;
}

/* 待开发票：只保留一条紧凑待办条。 */
.ov-todo-banner {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  margin-bottom: var(--sp-4);
  padding: 10px 12px;
  border: 1px solid var(--warning-border);
  border-radius: var(--r-md);
  background: var(--warning-soft);
}
.ov-todo-banner__icon {
  display: grid;
  width: 30px;
  height: 30px;
  flex: 0 0 30px;
  place-items: center;
  border-radius: var(--r-sm);
  background: var(--ui-surface);
  color: var(--warning-text);
}
.ov-todo-banner__copy {
  display: flex;
  min-width: 0;
  flex: 1;
  flex-direction: column;
  gap: 2px;
}
.ov-todo-banner__copy strong {
  color: var(--warning-text);
  font-size: var(--text-12);
}
.ov-todo-banner__copy span {
  overflow: hidden;
  color: var(--ui-text-muted);
  font-size: var(--text-11);
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* ---- 响应式 ---- */
@media (max-width: 1280px) {
  .ov-kpis {
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: var(--sp-3) 0;
  }
  .ov-kpi:nth-child(4) {
    padding-left: 0;
    border-left: 0;
  }
}
@media (max-width: 760px) {
  .ov-kpis {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .ov-kpi:nth-child(3) {
    padding-left: 0;
    border-left: 0;
  }
  .ov-kpi:nth-child(5) {
    padding-left: 0;
    border-left: 0;
  }
}
</style>

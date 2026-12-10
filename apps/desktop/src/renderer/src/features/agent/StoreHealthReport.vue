<template>
  <article class="health-report" data-test="store-health-report">
    <header class="hr-head">
      <div class="hr-score" :class="scoreTone" data-test="health-score">
        <strong>{{ report.score.value == null ? '—' : report.score.value }}</strong>
        <small>{{ report.score.value == null ? '暂不评分' : '健康分 / 100' }}</small>
      </div>
      <div class="hr-head-text">
        <div class="hr-title-row">
          <h3>全店体检</h3>
          <span class="hr-time">{{ formatTime(report.generatedAt) }} · {{ report.durationMs }} ms</span>
        </div>
        <p class="hr-verdict">{{ report.verdict }}</p>
        <div class="hr-chips">
          <span v-if="report.counts.p0" class="hr-chip p0">P0 {{ report.counts.p0 }}</span>
          <span v-if="report.counts.p1" class="hr-chip p1">P1 {{ report.counts.p1 }}</span>
          <span v-if="report.counts.p2" class="hr-chip p2">P2 {{ report.counts.p2 }}</span>
          <span v-if="report.counts.gaps" class="hr-chip gap">未采集 {{ report.counts.gaps }}</span>
          <span v-if="!report.counts.p0 && !report.counts.p1 && !report.counts.p2" class="hr-chip ok">无阻断问题</span>
        </div>
        <div class="hr-actions">
          <button type="button" class="hr-action primary" data-test="health-interpret" :disabled="interpreting" @click="runInterpret">
            {{ interpreting ? '解读中…' : interpretation ? '重新解读' : 'AI 解读' }}
          </button>
          <button type="button" class="hr-action" data-test="health-copy" :disabled="copying" @click="copyMarkdown">
            {{ copyState === 'done' ? '已复制' : copyState === 'error' ? '复制失败' : '复制 Markdown' }}
          </button>
          <span v-if="actionNote" class="hr-action-note">{{ actionNote }}</span>
        </div>
      </div>
    </header>

    <section v-if="interpreting || interpretation || interpretError" class="hr-section hr-interpret" data-test="health-interpretation">
      <div class="hr-interpret-head">
        <strong>AI 解读</strong>
        <small v-if="interpretMeta">{{ interpretMeta }}</small>
      </div>
      <p v-if="interpreting" class="hr-note">正在把报告摘要交给模型…</p>
      <p v-else-if="interpretError" class="hr-interpret-error">{{ interpretError }}</p>
      <div v-else class="hr-interpret-body" v-html="formatAssistantHtml(interpretation)"></div>
      <p class="hr-note">只发送报告摘要（店铺名、平台、检查结论、证据编号），不含主体代码、URL、页面正文或凭据；解读不改变报告结论。</p>
    </section>

    <section v-if="report.stores.length" class="hr-stores">
      <div v-for="store in report.stores" :key="store.storeId" class="hr-store" data-test="health-store-row">
        <div class="hr-store-head">
          <strong>{{ store.name }}</strong>
          <span>{{ store.platform }} · {{ store.statusLabel }}</span>
          <span class="hr-store-score" :class="storeTone(store.score)">{{ store.score == null ? '—' : store.score }}</span>
        </div>
        <div class="hr-checks">
          <span v-for="check in checksFor(store)" :key="check.id" :class="['hr-check', check.level]" :title="`${check.detail}（权重 ${check.weight}）`">
            {{ check.label }} · {{ check.detail }}
          </span>
          <span v-if="!checksFor(store).length" class="hr-check ok">各项检查正常</span>
        </div>
      </div>
    </section>

    <section v-if="businessStores.length || missingBusiness.length" class="hr-section hr-business" data-test="health-business">
      <details open>
        <summary>经营数据（只读采集 {{ businessStores.length }} 家）</summary>
        <div v-for="store in businessStores" :key="store.storeId" class="hr-biz-store">
          <div class="hr-biz-head">
            <strong>{{ store.name }}</strong>
            <span>
              {{ store.platform }} ·
              {{ store.business?.ageDays === 0 ? '今天采集' : `${store.business?.ageDays} 天前采集` }}
              <template v-if="store.business?.stale"> · 已过期，建议重新采集</template>
            </span>
          </div>
          <table class="hr-biz-table">
            <thead>
              <tr><th>口径</th><th>页面日期</th><th>成交金额</th><th>成交订单</th><th>成交件数</th><th>退款金额</th><th>退款订单</th></tr>
            </thead>
            <tbody>
              <tr v-for="period in store.business?.periods || []" :key="period.periodType">
                <td>{{ period.periodType === 'LAST_7_DAYS' ? '近7日' : '近30日' }}</td>
                <td>{{ period.periodStart }}～{{ period.periodEnd }}</td>
                <td>{{ businessValue(period, 'gmv') }}</td>
                <td>{{ businessValue(period, 'paidOrders') }}</td>
                <td>{{ businessValue(period, 'units') }}</td>
                <td>{{ businessValue(period, 'refundAmount') }}</td>
                <td>{{ businessValue(period, 'refundOrders') }}</td>
              </tr>
            </tbody>
          </table>
        </div>
        <p v-if="missingBusiness.length" class="hr-note">未采集经营数据：{{ missingBusiness.map(store => store.name).join('、') }}（当前只接入快手小店）。</p>
      </details>
    </section>

    <details v-if="report.risks.length" open class="hr-section" data-test="health-risk-list">
      <summary>风险与处理（{{ report.risks.length }}）</summary>
      <ol class="hr-risk-list">
        <li v-for="risk in report.risks" :key="risk.id" :class="risk.severity.toLowerCase()">
          <span class="hr-sev">{{ risk.severity }}</span>
          <div class="hr-item-body">
            <strong>{{ risk.title }}</strong>
            <p>{{ risk.detail }}</p>
            <em v-if="risk.action">→ {{ risk.action }}</em>
            <small v-if="risk.evidenceIds.length">证据 {{ risk.evidenceIds.join('、') }}</small>
          </div>
        </li>
      </ol>
    </details>

    <details v-if="report.actions.length" open class="hr-section" data-test="health-action-list">
      <summary>7 日行动（{{ report.actions.length }}）</summary>
      <ol class="hr-action-list">
        <li v-for="action in report.actions" :key="action.id">
          <span class="hr-day">D{{ action.day }}</span>
          <div class="hr-item-body"><strong>{{ action.title }}</strong><p>{{ action.detail }}</p></div>
        </li>
      </ol>
    </details>

    <details v-if="report.opportunities.length" class="hr-section">
      <summary>机会（{{ report.opportunities.length }}）</summary>
      <ul class="hr-plain-list">
        <li v-for="item in report.opportunities" :key="item.id">
          <strong>{{ item.title }}</strong>
          <p>{{ item.detail }}</p>
          <em v-if="item.action">→ {{ item.action }}</em>
        </li>
      </ul>
    </details>

    <details v-if="report.observations.length" class="hr-section">
      <summary>观察项（{{ report.observations.length }}）</summary>
      <ul class="hr-plain-list">
        <li v-for="item in report.observations" :key="item.id">
          <strong>{{ item.title }}</strong>
          <p>{{ item.detail }}</p>
        </li>
      </ul>
    </details>

    <details v-if="report.gaps.length" class="hr-section" data-test="health-gap-list">
      <summary>未采集（{{ report.gaps.length }}）</summary>
      <ul class="hr-plain-list">
        <li v-for="gap in report.gaps" :key="gap.id">
          <strong>{{ gap.label }}</strong>
          <p>{{ gap.reason }}</p>
          <em v-if="gap.suggestedAction">→ {{ gap.suggestedAction }}</em>
        </li>
      </ul>
    </details>

    <details class="hr-section hr-evidence">
      <summary>评分口径与证据索引（{{ report.evidence.length }} 条）</summary>
      <p class="hr-formula">{{ report.score.formula }}</p>
      <p class="hr-formula">已覆盖权重 {{ report.score.coveredWeight }}/{{ report.score.totalWeight }}<span v-if="report.score.excludedDimensions.length"> · 未计入：{{ report.score.excludedDimensions.join('、') }}</span></p>
      <div class="hr-evidence-scroll">
        <table>
          <thead><tr><th>编号</th><th>来源</th><th>引用</th><th>字段</th><th>观测时间</th><th>说明</th></tr></thead>
          <tbody>
            <tr v-for="item in report.evidence" :key="item.id">
              <td>{{ item.id }}</td>
              <td>{{ item.source }}</td>
              <td class="hr-ref" :title="item.ref">{{ item.ref }}</td>
              <td>{{ item.field }}</td>
              <td>{{ item.observedAt ? formatTime(item.observedAt) : '—' }}</td>
              <td>{{ item.note }}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <p class="hr-note">证据只记录表名、行 id、字段与时间，不含页面正文、消息内容、URL 或登录凭据。</p>
    </details>

    <footer class="hr-boundary">{{ report.dataBoundary }}</footer>
  </article>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import type { StoreHealthReport, StoreHealthStore } from '@shared/schemas/store-health'
import { formatAssistantHtml } from './conversation-state'

const props = defineProps<{ report: StoreHealthReport }>()

/**
 * contextBridge 不能克隆 Vue 的响应式 Proxy（真机报 "An object could not be cloned."）。
 * 所有跨进程调用前先降级成纯 JSON —— 与 stores/agent.ts 里对 Pinia 对象做的一致。
 */
function plainReport(): StoreHealthReport {
  return JSON.parse(JSON.stringify(props.report)) as StoreHealthReport
}

const interpretation = ref('')
const interpreting = ref(false)
const interpretError = ref('')
const interpretMeta = ref('')
const copyState = ref<'idle' | 'done' | 'error'>('idle')
const copying = ref(false)
const actionNote = ref('')

function interpretErrorText(code: string, fallback: string): string {
  if (code === 'AI_NOT_CONFIGURED') return '还没配置模型：先在「设置 → AI 配置」填写接口地址、模型名与 Key。'
  if (code === 'AI_TIMEOUT') return '模型响应超时，可以稍后重试。'
  if (code === 'AI_RATE_LIMITED' || code === 'AI_PROVIDER_OVERLOADED') return '模型请求过于频繁，稍后再试。'
  if (code === 'AGENT_HEALTH_EMPTY_INTERPRETATION') return '模型没有返回正文，可以重试一次。'
  return fallback || '解读失败，可以重试一次。'
}

async function runInterpret(): Promise<void> {
  if (interpreting.value) return
  interpreting.value = true
  interpretError.value = ''
  actionNote.value = ''
  try {
    const result = await window.shopilot.agent.healthInterpret(plainReport())
    if (!result.ok) throw result.error
    interpretation.value = result.data.text
    interpretMeta.value = `${result.data.model} · ${result.data.elapsedMs} ms`
  } catch (error: any) {
    interpretError.value = interpretErrorText(String(error?.code || ''), String(error?.message || ''))
  } finally {
    interpreting.value = false
  }
}

async function writeClipboard(text: string): Promise<void> {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text)
    return
  }
  // 旧内核或权限受限时的兜底：临时 textarea + execCommand。
  const area = document.createElement('textarea')
  area.value = text
  area.style.position = 'fixed'
  area.style.opacity = '0'
  document.body.appendChild(area)
  area.select()
  const ok = document.execCommand('copy')
  document.body.removeChild(area)
  if (!ok) throw new Error('copy failed')
}

async function copyMarkdown(): Promise<void> {
  if (copying.value) return
  copying.value = true
  actionNote.value = ''
  try {
    const result = await window.shopilot.agent.healthMarkdown(plainReport())
    if (!result.ok) throw result.error
    await writeClipboard(result.data.markdown)
    copyState.value = 'done'
    actionNote.value = `已复制 ${result.data.markdown.length} 字符，可直接粘贴到文档或群里。`
    setTimeout(() => { copyState.value = 'idle' }, 2500)
  } catch {
    copyState.value = 'error'
    actionNote.value = '复制失败，可以重试一次。'
  } finally {
    copying.value = false
  }
}
const businessStores = computed(() => props.report.stores.filter(store => !!store.business && store.business.periods.length > 0))
const missingBusiness = computed(() => props.report.stores.filter(store => !store.business || !store.business.periods.length))

const scoreTone = computed(() => {
  const value = props.report.score.value
  if (value == null) return 'unknown'
  if (value >= 80) return 'good'
  if (value >= 60) return 'fair'
  return 'poor'
})

function storeTone(score: number | null) {
  if (score == null) return 'unknown'
  if (score >= 80) return 'good'
  if (score >= 60) return 'fair'
  return 'poor'
}

/** 每店只展示需要看的 3 条：风险 > 注意 > 未采集；全正常时显示一条「各项正常」。 */
function checksFor(store: StoreHealthStore) {
  const order: Record<string, number> = { risk: 0, warn: 1, unknown: 2, ok: 3 }
  return [...store.checks]
    .filter(check => check.level !== 'ok')
    .sort((a, b) => (order[a.level] ?? 9) - (order[b.level] ?? 9))
    .slice(0, 3)
}

/** 经营指标展示：金额整数分 → ¥x.xx；「未采集」不显示成 0。 */
function businessValue(period: NonNullable<StoreHealthStore['business']>['periods'][number], key: string): string {
  const item = period.values.find(value => value.key === key)
  if (!item || item.status !== 'VALUE' || item.value == null) return '未采集'
  return item.unit === 'MINOR_CNY' ? '¥' + (item.value / 100).toFixed(2) : String(item.value)
}

function formatTime(at: number) {
  return new Intl.DateTimeFormat('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).format(new Date(at))
}
</script>

<style scoped>
.health-report { display:flex;flex-direction:column;gap:9px;margin-top:6px;padding:10px;border:1px solid rgba(109,91,208,.24);border-radius:10px;background:#fff;color:var(--color-text-primary); }
.hr-head { display:flex;gap:10px;align-items:flex-start; }
.hr-score { flex:0 0 auto;display:grid;place-items:center;width:62px;padding:6px 4px;border-radius:9px;background:#eef4ff;color:#1d4ed8; }
.hr-score strong { font-size:22px;line-height:1.1; }.hr-score small { font-size:9px;color:#4b5b76;text-align:center;line-height:1.3; }
.hr-score.good { background:#ecfdf3;color:#067647; }.hr-score.fair { background:#fffaeb;color:#b54708; }.hr-score.poor { background:#fef3f2;color:#b42318; }.hr-score.unknown { background:#f2f4f7;color:#475467; }
.hr-head-text { min-width:0;flex:1;display:flex;flex-direction:column;gap:4px; }
.hr-title-row { display:flex;align-items:baseline;gap:8px; }.hr-title-row h3 { margin:0;font-size:13px; }.hr-time { margin-left:auto;color:var(--color-text-muted);font-size:9.5px; }
.hr-verdict { margin:0;font-size:11px;line-height:1.55;color:#344054; }
.hr-chips { display:flex;flex-wrap:wrap;gap:4px; }
.hr-actions { display:flex;align-items:center;gap:5px;flex-wrap:wrap;margin-top:3px; }
.hr-action { border:1px solid #d0d5dd;border-radius:7px;padding:3px 9px;background:#fff;color:#344054;font-size:10px;cursor:pointer; }
.hr-action.primary { border-color:rgba(109,91,208,.5);background:rgba(109,91,208,.08);color:#4c3fb5;font-weight:700; }
.hr-action:hover:not(:disabled) { border-color:rgba(109,91,208,.65); }
.hr-action:disabled { opacity:.55;cursor:default; }
.hr-action-note { font-size:9.5px;color:#667085;line-height:1.4; }
.hr-interpret { border-color:rgba(109,91,208,.28);background:#fbfaff; }
.hr-interpret-head { display:flex;align-items:baseline;gap:6px; }
.hr-interpret-head strong { font-size:11px;color:#3f3a8f; }
.hr-interpret-head small { margin-left:auto;color:#98a2b3;font-size:9px; }
.hr-interpret-body { margin-top:4px;font-size:10.5px;line-height:1.6;color:#344054; }
.hr-interpret-body :deep(p) { margin:0 0 4px; }
.hr-interpret-body :deep(.md-heading) { margin:4px 0 2px;font-weight:700; }
.hr-interpret-body :deep(ul), .hr-interpret-body :deep(ol) { margin:2px 0 4px;padding-left:16px; }
.hr-interpret-body :deep(li) { margin:1px 0; }
.hr-interpret-body :deep(strong) { color:#1d2939; }
.hr-interpret-body :deep(code) { border-radius:3px;padding:0 3px;background:#eef2f6;font-size:9.5px; }
.hr-interpret-error { margin:4px 0 0;font-size:10px;line-height:1.5;color:#b42318; }
.hr-chip { border-radius:99px;padding:1px 7px;font-size:9.5px;font-weight:700; }
.hr-chip.p0 { background:#fef3f2;color:#b42318; }.hr-chip.p1 { background:#fffaeb;color:#b54708; }.hr-chip.p2 { background:#f2f4f7;color:#475467; }.hr-chip.gap { background:#eef2f6;color:#475467; }.hr-chip.ok { background:#ecfdf3;color:#067647; }
.hr-stores { display:flex;flex-direction:column;gap:6px; }
.hr-store { padding:7px 8px;border:1px solid #e7ebf3;border-radius:8px;background:#fbfcfe; }
.hr-store-head { display:flex;align-items:baseline;gap:6px;font-size:10.5px;color:var(--color-text-muted); }.hr-store-head strong { color:var(--color-text-primary);font-size:11.5px; }
.hr-store-score { margin-left:auto;font-weight:700;color:#475467; }.hr-store-score.good { color:#067647; }.hr-store-score.fair { color:#b54708; }.hr-store-score.poor { color:#b42318; }
.hr-checks { display:flex;flex-wrap:wrap;gap:4px;margin-top:4px; }
.hr-check { border:1px solid #e4e9f2;border-radius:6px;padding:1px 6px;font-size:9.5px;color:#475467;background:#fff; }
.hr-check.risk { border-color:#f5b5ae;background:#fef3f2;color:#b42318; }.hr-check.warn { border-color:#f3d08a;background:#fffaeb;color:#b54708; }.hr-check.unknown { border-style:dashed;color:#667085; }.hr-check.ok { color:#067647; }
.hr-biz-store { margin-top:6px;border-top:1px dashed #e7ebf3;padding-top:5px; }
.hr-biz-head { display:flex;gap:8px;align-items:baseline;font-size:10.5px; }.hr-biz-head span { color:#667085;font-size:9.5px; }
.hr-biz-table { width:100%;margin-top:4px;border-collapse:collapse;font-size:9.5px;color:#344054; }
.hr-biz-table th, .hr-biz-table td { text-align:right;padding:2px 4px;border-bottom:1px solid #f2f4f7;white-space:nowrap; }
.hr-biz-table th:nth-child(1), .hr-biz-table td:nth-child(1), .hr-biz-table th:nth-child(2), .hr-biz-table td:nth-child(2) { text-align:left; }
.hr-section { border:1px solid #e7ebf3;border-radius:8px;padding:6px 8px;background:#fbfcfe; }
.hr-section summary { cursor:pointer;font-size:10.5px;font-weight:700;color:#344054; }
.hr-risk-list,.hr-action-list { display:flex;flex-direction:column;gap:5px;margin:6px 0 0;padding:0;list-style:none; }
.hr-risk-list li { display:flex;gap:6px;align-items:flex-start;padding-left:5px;border-left:2px solid #e4e7ec; }
.hr-risk-list li.p0 { border-left-color:#d92d20; }.hr-risk-list li.p1 { border-left-color:#f79009; }.hr-risk-list li.p2 { border-left-color:#98a2b3; }
.hr-sev { flex:0 0 auto;border-radius:4px;padding:0 4px;font-size:9px;font-weight:800;line-height:1.5;background:#f2f4f7;color:#475467; }
.hr-risk-list li.p0 .hr-sev { background:#fee4e2;color:#b42318; }.hr-risk-list li.p1 .hr-sev { background:#fef0c7;color:#93370d; }
.hr-item-body { min-width:0;display:flex;flex-direction:column;gap:1px; }.hr-item-body strong { font-size:10.5px; }.hr-item-body p { margin:0;font-size:10px;line-height:1.45;color:#475467; }.hr-item-body em { font-style:normal;font-size:10px;color:#3f3a8f;line-height:1.45; }.hr-item-body small { font-size:9px;color:#98a2b3; }
.hr-action-list li { display:flex;gap:6px;align-items:flex-start; }.hr-day { flex:0 0 auto;border-radius:4px;padding:0 4px;font-size:9px;font-weight:800;background:#eef4ff;color:#1d4ed8;line-height:1.6; }
.hr-plain-list { display:flex;flex-direction:column;gap:5px;margin:6px 0 0;padding:0;list-style:none; }.hr-plain-list li { display:flex;flex-direction:column;gap:1px; }.hr-plain-list strong { font-size:10.5px; }.hr-plain-list p { margin:0;font-size:10px;color:#475467;line-height:1.45; }.hr-plain-list em { font-style:normal;font-size:10px;color:#3f3a8f;line-height:1.45; }
.hr-formula { margin:6px 0 0;font-size:9.5px;line-height:1.5;color:#667085; }
.hr-evidence-scroll { max-height:190px;overflow:auto;margin-top:5px;border:1px solid #eef1f6;border-radius:6px;background:#fff; }
.hr-evidence table { width:100%;border-collapse:collapse;font-size:9.5px; }.hr-evidence th,.hr-evidence td { padding:3px 5px;border-bottom:1px solid #f1f3f7;text-align:left;vertical-align:top;white-space:nowrap; }.hr-evidence th { position:sticky;top:0;background:#f8fafc;color:#667085;font-weight:600; }.hr-evidence td:last-child { white-space:normal; }
.hr-ref { max-width:110px;overflow:hidden;text-overflow:ellipsis; }
.hr-note { margin:4px 0 0;font-size:9px;color:#98a2b3;line-height:1.45; }
.hr-boundary { font-size:9px;line-height:1.5;color:#98a2b3; }
@media(max-width:520px){.hr-head{flex-direction:column}.hr-score{width:100%;display:flex;gap:6px;align-items:baseline}}
</style>

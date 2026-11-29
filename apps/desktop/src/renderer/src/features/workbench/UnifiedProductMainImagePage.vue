<template>
  <section class="pm-page" data-test="product-main-page">
    <header class="pm-head">
      <div class="pm-brand">
        <button type="button" class="pm-brand-mark" aria-label="返回首页" @click="emit('go-home')"><img :src="brandMark" alt="" /></button>
        <strong>ShopPilot</strong>
        <span class="pm-brand-sub">商品主图</span>
      </div>
      <div class="pm-head-actions">
        <button
          type="button"
          class="pm-ghost"
          data-test="product-main-reset"
          :disabled="busy || (!results.length && !sources.length)"
          @click="resetAll"
        ><AppIcon name="trash" :size="13" />清空</button>
        <AiToolSettings title="商品主图 · 模型设置" :sections="['image']" @closed="reloadConfig" />
      </div>
    </header>

    <div class="pm-body">
      <aside class="pm-panel" data-test="product-main-panel">
        <div class="pm-panel-scroll">
        <!-- 商品图片：本工具必须有参考图，所以放在第一步，且是唯一必填项 -->
        <section class="pm-block">
          <div class="pm-block-head">
            <span>商品图片</span>
            <em>{{ sources.length }} / {{ PRODUCT_MAIN_MAX_SOURCES }}</em>
          </div>
          <div
            class="pm-drop"
            :class="{ dragging, full: sources.length >= PRODUCT_MAIN_MAX_SOURCES }"
            data-test="product-main-drop"
            title="正面图最重要；多角度实拍能让模型更准地保持商品外观"
            @click="fileInput?.click()"
            @dragenter.prevent="dragging = true"
            @dragover.prevent="dragging = true"
            @dragleave.prevent="dragging = false"
            @drop.prevent="onDrop"
          >
            <input
              ref="fileInput"
              class="visually-hidden"
              type="file"
              multiple
              accept="image/png,image/jpeg,image/webp"
              data-test="product-main-file-input"
              @change="onFileChange"
            />
            <div v-if="!sources.length" class="pm-drop-empty">
              <span class="pm-drop-icon" aria-hidden="true"><AppIcon name="upload" :size="20" /></span>
              <strong>上传商品实拍图</strong>
              <span>点击选择或拖进来 · PNG / JPEG / WebP · 单张 ≤ 5MB</span>
            </div>
            <div v-else class="pm-thumbs">
              <figure v-for="(source, index) in sources" :key="source.id" class="pm-thumb" @click.stop>
                <img :src="source.dataUrl" :alt="source.name" />
                <button
                  type="button"
                  aria-label="移除这张商品图"
                  :data-test="`product-main-remove-source-${index}`"
                  @click.stop="removeSource(source.id)"
                ><AppIcon name="close" :size="11" /></button>
              </figure>
              <button
                v-if="sources.length < PRODUCT_MAIN_MAX_SOURCES"
                type="button"
                class="pm-thumb-add"
                data-test="product-main-add-source"
                @click.stop="fileInput?.click()"
              >
                <AppIcon name="plus" :size="16" />
                <span>继续添加</span>
              </button>
            </div>
          </div>
          <p v-if="inputError" class="pm-inline-error" role="alert" data-test="product-main-input-error">{{ inputError }}</p>
        </section>

        <section class="pm-block">
          <div class="pm-block-head"><span>商品信息</span><em>选填</em></div>
          <label class="pm-field">
            <span>商品名称</span>
            <input
              v-model="productName"
              type="text"
              :maxlength="PRODUCT_MAIN_NAME_MAX"
              data-test="product-main-name"
              placeholder="例如：100% 羊毛双面提花围巾"
              @keydown.ctrl.enter.prevent="generate"
            />
          </label>
          <label class="pm-field">
            <span>卖点 / 补充要求</span>
            <textarea
              v-model="sellingPoints"
              rows="2"
              :maxlength="PRODUCT_MAIN_POINTS_MAX"
              data-test="product-main-selling-points"
              title="卖点只作为构图与氛围参考，不会在图片里生成文字"
              placeholder="例如：强调柔软质感、礼盒包装、适合秋冬通勤"
              @keydown.ctrl.enter.prevent="generate"
            ></textarea>
          </label>
        </section>

        <section class="pm-block">
          <div class="pm-block-head"><span>主图风格</span></div>
          <div class="pm-styles" data-test="product-main-styles">
            <button
              v-for="item in PRODUCT_MAIN_STYLES"
              :key="item.key"
              type="button"
              :class="['pm-style', { active: style === item.key }]"
              :data-test="`product-main-style-${item.key}`"
              :aria-pressed="style === item.key"
              @click="style = item.key"
            >
              <strong>{{ item.label }}</strong>
              <small>{{ item.description }}</small>
              <span class="pm-style-check" aria-hidden="true"><AppIcon v-if="style === item.key" name="check" :size="10" /></span>
            </button>
          </div>
        </section>

        <section class="pm-block">
          <div class="pm-block-head"><span>优化目标</span></div>
          <div class="pm-goals" data-test="product-main-goals">
            <button
              v-for="item in PRODUCT_MAIN_GOALS"
              :key="item.key"
              type="button"
              :class="['pm-goal', { active: goal === item.key }]"
              :data-test="`product-main-goal-${item.key}`"
              :aria-pressed="goal === item.key"
              @click="goal = item.key"
            >{{ item.label }}</button>
          </div>
          <p class="pm-block-hint">{{ selectedGoal.description }}</p>
        </section>

        <section class="pm-block">
          <div class="pm-block-head"><span>输出设置</span></div>
          <div class="pm-params">
            <label class="pm-select">
              <span>比例</span>
              <select v-model="ratio" data-test="product-main-ratio" :disabled="busy">
                <option v-for="item in PRODUCT_MAIN_RATIO_OPTIONS" :key="item.key" :value="item.key">{{ item.label }} · {{ item.hint }}</option>
              </select>
            </label>
            <label class="pm-select">
              <span>张数</span>
              <select v-model.number="imageCount" data-test="product-main-count" :disabled="busy">
                <option v-for="count in PRODUCT_MAIN_COUNT_OPTIONS" :key="count" :value="count">{{ count }} 张</option>
              </select>
            </label>
          </div>
          <p class="pm-block-hint" data-test="product-main-compliance">{{ complianceHint }}</p>
        </section>

        </div>

        <div class="pm-panel-foot">
          <div class="pm-config-line" :class="{ off: !configured }" data-test="product-main-model">
            <AppIcon name="sparkles" :size="13" />
            <span :title="configured ? `生图模型：${model}` : '生图模型未配置，点右上角「模型设置」补齐'">{{ model || '未配置生图模型' }}</span>
          </div>
          <p v-if="configError" class="pm-config-error" role="alert">{{ configError }}</p>
          <button
            type="button"
            class="pm-generate"
            data-test="product-main-generate"
            :disabled="busy || !sources.length"
            :title="!sources.length ? '请先上传至少 1 张商品实拍图' : '生成会调用已配置的生图接口并消耗额度'"
            @click="generate"
          >
            <span v-if="busy" class="pm-spinner" aria-hidden="true"></span>
            <AppIcon v-else name="sparkles" :size="16" />
            {{ busy ? (phase || '生成中…') : '生成商品主图' }}
          </button>
          <span class="pm-cost-hint">生成会消耗生图接口额度；结果自动存入素材库。</span>
        </div>
      </aside>

      <section class="pm-stage">
        <header class="pm-stage-head">
          <div class="pm-stage-copy">
            <span class="dashboard-eyebrow">AI 工具 / 商品主图</span>
            <h1>生成商品主图</h1>
            <p>上传商品实拍图，选择风格与比例。生成时只替换背景、光线与构图，商品本身保持不变。</p>
          </div>
          <div class="pm-stage-badges" data-test="product-main-summary">
            <span class="pm-badge"><AppIcon name="image" :size="11" />{{ styleLabel }}</span>
            <span class="pm-badge"><AppIcon name="zap" :size="11" />{{ goalLabel }}</span>
            <span class="pm-badge">{{ productMainRatioLabel(ratio) }}</span>
            <span class="pm-badge">{{ imageCount }} 张</span>
          </div>
        </header>

        <div v-if="notice" :class="['pm-notice', { error: noticeIsError }]" role="status" data-test="product-main-notice">{{ notice }}</div>

        <div v-if="error" class="pm-error" role="alert" data-test="product-main-error">
          <span class="pm-error-icon" aria-hidden="true"><AppIcon name="alert" :size="17" /></span>
          <div class="pm-error-copy">
            <strong>生成失败</strong>
            <p>{{ error }}</p>
          </div>
          <button v-if="canRetry" type="button" class="pm-retry" data-test="product-main-retry" @click="retry">
            <AppIcon name="refresh" :size="13" />按原参数重试
          </button>
        </div>

        <div v-if="!results.length && !busy" class="pm-empty" data-test="product-main-empty">
          <span class="pm-empty-mark" aria-hidden="true"><AppIcon name="box" :size="28" /></span>
          <h2>三步生成可上架的主图</h2>
          <p>不需要写提示词：上传实拍图，选好风格、优化目标和比例，剩下的交给模型。</p>
          <ol class="pm-steps">
            <li><b>1</b><div><strong>上传商品实拍图</strong><span>1–3 张，正面图最重要；多角度实拍能更准地保持商品外观。</span></div></li>
            <li><b>2</b><div><strong>选风格、目标与比例</strong><span>白底适合首图，场景适合详情页；点击率/转化率目标会改变模型侧重。</span></div></li>
            <li><b>3</b><div><strong>生成并自动入库</strong><span>结果自动写入素材库，可保存到本地或作为参考图继续调整；多轮结果会保留下来对比。</span></div></li>
          </ol>
        </div>

        <div v-if="busy" class="pm-generating" data-test="product-main-generating" role="status">
          <span class="pm-spinner" aria-hidden="true"></span>
          <div class="pm-generating-copy">
            <strong>{{ phase || '正在生成商品主图…' }}</strong>
            <span>{{ styleLabel }} · {{ goalLabel }} · {{ productMainRatioLabel(ratio) }} · {{ imageCount }} 张</span>
          </div>
          <button v-if="cancelable" type="button" class="pm-cancel" data-test="product-main-cancel" @click="cancel">取消</button>
        </div>

        <div v-if="results.length" class="pm-results-head" data-test="product-main-results-head">
          <span>工作区 · {{ results.length }} 张（多轮结果保留，便于 A/B 对比）</span>
          <button type="button" data-test="product-main-clear-results" :disabled="busy" @click="clearResults">
            <AppIcon name="trash" :size="12" />清空结果
          </button>
        </div>

        <div v-if="results.length" class="pm-results" :class="{ single: results.length === 1 }" data-test="product-main-results">
          <figure v-for="(result, index) in results" :key="`${result.assetId || result.url.slice(-24)}-${index}`" class="pm-result">
            <div class="pm-result-media">
              <img
                v-if="result.url"
                :src="result.url"
                :alt="`商品主图 ${index + 1}`"
                :data-test="`product-main-result-${index}`"
                loading="lazy"
                @click="openPreview(result.url, index + 1)"
              />
              <!-- 历史恢复时原图可能已被删：如实说"图没了"，别给破图 -->
              <div v-else-if="result.assetMissing" class="pm-result-missing" data-test="product-main-asset-missing">
                <strong>这张结果的原图不可用</strong>
                <p v-if="canRetry">素材库记录缺失或原图已被删除，可以按原参数重新生成。</p>
                <p v-else>素材库记录缺失或原图已被删除；重启后商品实拍图不会保留，请重新上传后再生成。</p>
                <button v-if="canRetry" type="button" @click="retry">按原参数重新生成</button>
              </div>
              <div v-else class="pm-result-loading" data-test="product-main-asset-loading">正在从素材库读取原图…</div>
            </div>
            <figcaption>
              <span class="pm-result-meta">
                {{ result.styleLabel }} · {{ result.goalLabel }} · {{ result.ratioLabel }}<template v-if="result.elapsedMs"> · {{ (result.elapsedMs / 1000).toFixed(1) }}s</template>
              </span>
              <span v-if="result.url" class="pm-result-actions">
                <button type="button" :data-test="`product-main-save-${index}`" @click="saveImage(result.url, index + 1)">
                  <AppIcon name="download" :size="12" />保存
                </button>
                <span
                  v-if="result.assetId"
                  class="pm-asset-saved"
                  :data-test="`product-main-asset-saved-${index}`"
                  title="已自动存入素材库"
                ><AppIcon name="check" :size="11" />已入库</span>
                <button
                  v-else-if="result.assetError"
                  type="button"
                  class="pm-asset-retry"
                  :title="result.assetError"
                  :data-test="`product-main-asset-retry-${index}`"
                  @click="persistResults([result], '')"
                >重试入库</button>
                <span v-else class="pm-asset-pending" :data-test="`product-main-asset-pending-${index}`">入库中…</span>
                <button type="button" class="primary" :data-test="`product-main-use-source-${index}`" @click="useResultAsSource(result)">继续调整</button>
              </span>
            </figcaption>
          </figure>
        </div>
      </section>
    </div>

    <!-- 结果图放大：主图要核对主体有没有变形/被裁，缩略图看不准 -->
    <Teleport to="body">
      <div v-if="preview" class="pm-lightbox" data-test="product-main-preview" role="dialog" aria-modal="true" aria-label="查看商品主图" @click.self="closePreview">
        <button type="button" class="pm-lightbox-close" aria-label="关闭预览" data-test="product-main-preview-close" @click="closePreview">×</button>
        <img :src="preview.url" :alt="`商品主图 ${preview.index} 放大查看`" @click="closePreview" />
        <span class="pm-lightbox-cap">第 {{ preview.index }} 张 · 点击图片或按 Esc 关闭</span>
      </div>
    </Teleport>
  </section>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import AppIcon from '../../components/ui/AppIcon.vue'
import AiToolSettings from './AiToolSettings.vue'
import brandMark from '../../assets/generated/shopilot-logo-generated.png'
import {
  PRODUCT_MAIN_COUNT_OPTIONS,
  PRODUCT_MAIN_GOALS,
  PRODUCT_MAIN_MAX_SOURCES,
  PRODUCT_MAIN_NAME_MAX,
  PRODUCT_MAIN_POINTS_MAX,
  PRODUCT_MAIN_RATIO_OPTIONS,
  PRODUCT_MAIN_STYLES,
  productMainRatioLabel
} from './product-main-image'
import { useProductMainImage } from './use-product-main-image'

const emit = defineEmits<{ 'go-home': []; 'busy-change': [busy: boolean] }>()
const {
  productName,
  sellingPoints,
  style,
  goal,
  ratio,
  imageCount,
  sources,
  results,
  busy,
  phase,
  notice,
  noticeIsError,
  inputError,
  error,
  configError,
  model,
  configured,
  styleLabel,
  goalLabel,
  canRetry,
  cancelable,
  reloadConfig,
  addSourceFiles,
  removeSource,
  useResultAsSource,
  reset,
  clearResults,
  generate,
  retry,
  cancel,
  persistResults,
  restoreSession,
  saveImage
} = useProductMainImage()

const fileInput = ref<HTMLInputElement | null>(null)
const dragging = ref(false)
const preview = ref<{ url: string; index: number } | null>(null)

/** 选中的优化目标说明（按钮只放标签，说明跟着选择走，不再重复三行字） */
const selectedGoal = computed(() => PRODUCT_MAIN_GOALS.find(item => item.key === goal.value) || PRODUCT_MAIN_GOALS[0])
/**
 * 平台首图合规提示：1:1 + 白底是最稳的组合。
 * 不绝对化——不同平台/类目的审核口径不完全一样，所以写"更偏好"而不是"必须"。
 */
const complianceHint = computed(() => style.value === 'white' && ratio.value === '1:1'
  ? '1 : 1 + 白底，最稳的平台首图规格'
  : '平台首图更偏好 1 : 1 白底；当前设置更适合详情页或投放素材')

function openPreview(url: string, index: number): void {
  preview.value = { url, index }
}
function closePreview(): void {
  preview.value = null
}
function onPreviewKeydown(event: KeyboardEvent): void {
  if (!preview.value || event.key !== 'Escape') return
  event.preventDefault()
  closePreview()
}

function onFileChange(event: Event): void {
  const input = event.target as HTMLInputElement
  const files = Array.from(input.files || [])
  input.value = ''
  void addSourceFiles(files)
}
function onDrop(event: DragEvent): void {
  dragging.value = false
  const files = Array.from(event.dataTransfer?.files || [])
  void addSourceFiles(files)
}
function resetAll(): void {
  reset()
  preview.value = null
}

watch(busy, value => emit('busy-change', value))
onMounted(() => {
  void reloadConfig()
  void restoreSession()
  window.addEventListener('keydown', onPreviewKeydown)
})
onBeforeUnmount(() => window.removeEventListener('keydown', onPreviewKeydown))
</script>

<style scoped>
.pm-page{display:flex;min-width:0;min-height:0;flex:1;flex-direction:column;overflow:hidden;color:var(--dash-text);background:var(--ui-canvas)}
.pm-head{display:flex;align-items:center;justify-content:space-between;gap:16px;min-height:58px;flex:0 0 58px;padding:0 24px;border-bottom:1px solid var(--ui-border);background:rgba(255,255,255,.96);backdrop-filter:blur(10px);z-index:5}
.pm-brand{display:flex;align-items:center;gap:8px;min-width:0;color:#1e2a41;font-size:15px}
.pm-brand-mark{display:grid;place-items:center;width:30px;height:30px;padding:0;border:1px solid var(--ui-border);border-radius:8px;background:#fff;cursor:pointer;box-shadow:var(--e1)}
.pm-brand-mark img{width:22px;height:22px;object-fit:contain}
.pm-brand-sub{padding-left:8px;border-left:1px solid var(--ui-border);color:var(--ui-text-muted);font-size:11px;font-weight:500;white-space:nowrap}
.pm-head-actions{display:flex;align-items:center;gap:9px;min-width:0;flex-wrap:wrap;justify-content:flex-end}
.pm-ghost{display:inline-flex;align-items:center;gap:5px;min-height:30px;padding:0 10px;border:1px solid var(--ui-border);border-radius:7px;background:#fff;color:var(--ui-text-soft);font-size:10.5px;cursor:pointer}
.pm-ghost:hover:not(:disabled){border-color:var(--brand-border);color:var(--brand-text)}
.pm-ghost:disabled{opacity:.5;cursor:not-allowed}
.pm-body{display:flex;min-height:0;flex:1}

/* 左侧参数栏：参数区自己滚动，底部生成按钮固定可见 */
.pm-panel{display:flex;width:348px;flex:0 0 348px;flex-direction:column;min-height:0;overflow:hidden;border-right:1px solid var(--ui-border);background:var(--ui-surface)}
.pm-panel-scroll{display:flex;flex:1;min-height:0;flex-direction:column;gap:10px;overflow:auto;padding:14px 18px 8px}
.pm-block{display:flex;flex-direction:column;gap:6px}
.pm-block-head{display:flex;align-items:center;justify-content:space-between;gap:8px;color:var(--ui-text-soft);font-size:11.5px;font-weight:600}
.pm-block-head em{color:var(--ui-text-muted);font-size:10px;font-style:normal;font-weight:500}
.pm-block-hint{margin:0;color:var(--ui-text-muted);font-size:10px;line-height:1.55}
.pm-drop{position:relative;display:grid;place-items:center;min-height:96px;padding:10px;border:1.5px dashed var(--ui-border-strong);border-radius:12px;background:var(--ui-surface-subtle);cursor:pointer;transition:border-color .15s,background .15s}
.pm-drop:hover,.pm-drop.dragging{border-color:var(--brand-border);background:var(--brand-soft)}
.pm-drop.full{cursor:default}
.pm-drop-empty{display:flex;align-items:center;justify-content:center;flex-direction:column;gap:5px;text-align:center;pointer-events:none}
.pm-drop-icon{display:grid;place-items:center;width:42px;height:42px;margin-bottom:3px;border-radius:12px;background:#fff;color:var(--brand-text);box-shadow:var(--e1)}
.pm-drop-empty strong{color:var(--ui-text);font-size:12px}
.pm-drop-empty>span:last-child{color:var(--ui-text-muted);font-size:9.5px;line-height:1.5}
.pm-thumbs{display:grid;width:100%;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px}
.pm-thumb{position:relative;aspect-ratio:1;margin:0;overflow:hidden;border:1px solid var(--ui-border);border-radius:9px;background:#f1f4fa}
.pm-thumb img{width:100%;height:100%;object-fit:cover}
.pm-thumb button{position:absolute;top:4px;right:4px;display:grid;place-items:center;width:18px;height:18px;padding:0;border:0;border-radius:50%;background:rgba(8,12,22,.62);color:#fff;cursor:pointer}
.pm-thumb-add{display:flex;aspect-ratio:1;align-items:center;justify-content:center;flex-direction:column;gap:3px;padding:0;border:1px dashed var(--ui-border-strong);border-radius:9px;background:transparent;color:var(--ui-text-muted);font-size:9px;cursor:pointer}
.pm-thumb-add:hover{border-color:var(--brand-border);color:var(--brand-text);background:#fff}
.pm-inline-error{margin:0;padding:7px 9px;border:1px solid rgba(217,45,32,.24);border-radius:8px;background:var(--danger-soft);color:var(--danger-text);font-size:10.5px;line-height:1.55}
.pm-field{display:flex;flex-direction:column;gap:5px}
.pm-field>span,.pm-select>span{color:var(--ui-text-soft);font-size:10.5px;font-weight:500}
.pm-field input,.pm-field textarea{width:100%;min-width:0;padding:7px 9px;border:1px solid var(--ui-border);border-radius:8px;outline:0;background:var(--ui-surface);color:var(--ui-text);font:inherit;font-size:11.5px;line-height:1.5;resize:vertical}
.pm-field input:focus,.pm-field textarea:focus{border-color:var(--brand-border);box-shadow:0 0 0 3px rgba(109,74,255,.09)}
.pm-field input::placeholder,.pm-field textarea::placeholder{color:var(--ui-text-muted)}
.pm-styles{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:7px}
.pm-style{position:relative;display:flex;min-width:0;flex-direction:column;gap:3px;padding:7px 8px;border:1px solid var(--ui-border);border-radius:9px;background:var(--ui-surface);text-align:left;cursor:pointer;transition:border-color .15s,background .15s}
.pm-style:hover{border-color:var(--brand-border);background:var(--ui-surface-subtle)}
.pm-style.active{border-color:var(--brand);background:var(--brand-soft);box-shadow:0 0 0 1px var(--brand) inset}
.pm-style strong{color:var(--ui-text);font-size:11px}
.pm-style small{color:var(--ui-text-muted);font-size:9px;line-height:1.45}
.pm-style.active strong{color:var(--brand-text)}
.pm-style-check{position:absolute;top:7px;right:7px;display:grid;place-items:center;width:15px;height:15px;border:1px solid var(--ui-border-strong);border-radius:50%;background:#fff;color:#fff}
.pm-style.active .pm-style-check{border-color:var(--brand);background:var(--brand)}
.pm-goals{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:4px;padding:3px;border:1px solid var(--ui-border);border-radius:9px;background:var(--ui-surface-subtle)}
.pm-goal{min-width:0;padding:6px 3px;border:0;border-radius:7px;background:transparent;color:var(--ui-text-soft);font-size:10px;cursor:pointer;white-space:nowrap}
.pm-goal:hover{color:var(--brand-text)}
.pm-goal.active{background:#fff;color:var(--brand-text);font-weight:600;box-shadow:var(--e1)}
.pm-params{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}.pm-select{display:flex;min-width:0;flex-direction:column;gap:5px}
.pm-select select{width:100%;min-width:0;padding:7px 8px;border:1px solid var(--ui-border);border-radius:8px;outline:0;background:var(--ui-surface);color:var(--ui-text);font:inherit;font-size:10.5px;cursor:pointer}
.pm-select select:focus{border-color:var(--brand-border)}
.pm-select select:disabled{opacity:.55;cursor:not-allowed}
.pm-panel-foot{display:flex;flex-direction:column;gap:6px;padding:7px 18px 10px;border-top:1px solid var(--ui-border);background:var(--ui-surface)}
.pm-config-line{display:inline-flex;max-width:100%;align-items:center;gap:6px;width:fit-content;padding:4px 8px;border:1px solid var(--ui-border);border-radius:7px;background:var(--ui-surface-subtle);color:var(--ui-text-soft);font-size:10px}
.pm-config-line span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.pm-config-line.off{color:var(--warning-text);background:var(--warning-soft);border-color:rgba(247,144,9,.28)}
.pm-config-error{margin:0;padding:7px 9px;border:1px solid rgba(247,144,9,.32);border-radius:8px;background:var(--warning-soft);color:var(--warning-text);font-size:10.5px;line-height:1.5}
.pm-generate{display:inline-flex;min-height:38px;align-items:center;justify-content:center;gap:8px;padding:0 16px;border:0;border-radius:11px;background:linear-gradient(135deg,#6d4aff,#8a6bff);color:#fff;font-size:12.5px;font-weight:600;cursor:pointer;box-shadow:0 12px 26px -16px rgba(109,74,255,.75)}
.pm-generate:hover:not(:disabled){filter:brightness(1.04)}
.pm-generate:disabled{background:#e8ecf4;color:#a7b0c0;box-shadow:none;cursor:not-allowed}
.pm-cost-hint{color:var(--ui-text-muted);font-size:9.5px;line-height:1.5;text-align:center}
.pm-spinner{width:14px;height:14px;flex:0 0 auto;border:2px solid rgba(109,74,255,.22);border-top-color:#6d4aff;border-radius:50%;animation:pm-spin .8s linear infinite}
.pm-generate .pm-spinner{border-color:rgba(255,255,255,.35);border-top-color:#fff}
@keyframes pm-spin{to{transform:rotate(360deg)}}

/* 右侧结果区 */
.pm-stage{display:flex;min-width:0;min-height:0;flex:1;flex-direction:column;gap:14px;overflow:auto;padding:22px 24px 28px}
.pm-stage-head{display:flex;align-items:flex-start;justify-content:space-between;gap:18px}
.pm-stage-copy{min-width:0}
.pm-stage-copy h1{margin:5px 0 7px;color:#172033;font-size:24px;letter-spacing:-.02em}
.pm-stage-copy p{max-width:700px;margin:0;color:var(--ui-text-muted);font-size:12px;line-height:1.65}
.pm-stage-badges{display:flex;flex-wrap:wrap;justify-content:flex-end;gap:6px}
.pm-badge{display:inline-flex;align-items:center;gap:4px;height:24px;padding:0 8px;border:1px solid var(--ui-border);border-radius:999px;background:var(--ui-surface);color:var(--ui-text-soft);font-size:9.5px;white-space:nowrap}
.pm-notice{margin:0;padding:8px 11px;border:1px solid rgba(18,183,106,.26);border-radius:9px;background:var(--success-soft);color:var(--success-text);font-size:11px;line-height:1.55}
.pm-notice.error{border-color:rgba(217,45,32,.26);background:var(--danger-soft);color:var(--danger-text)}
.pm-error{display:flex;align-items:flex-start;gap:10px;padding:12px 14px;border:1px solid rgba(217,45,32,.24);border-radius:11px;background:var(--danger-soft)}
.pm-error-icon{display:grid;place-items:center;width:30px;height:30px;flex:0 0 30px;border-radius:9px;background:#fff;color:var(--danger-text)}
.pm-error-copy{min-width:0;flex:1}
.pm-error-copy strong{color:var(--danger-text);font-size:11.5px}
.pm-error-copy p{margin:4px 0 0;overflow-wrap:anywhere;color:var(--danger-text);font-size:11px;line-height:1.55}
.pm-retry{display:inline-flex;align-items:center;gap:4px;flex:0 0 auto;padding:5px 10px;border:1px solid rgba(217,45,32,.3);border-radius:7px;background:#fff;color:var(--danger-text);font-size:10.5px;cursor:pointer}
.pm-retry:hover{border-color:var(--danger-text)}
.pm-empty{display:flex;min-height:360px;align-items:center;justify-content:center;flex-direction:column;padding:36px 24px;border:1px dashed var(--ui-border);border-radius:15px;background:var(--ui-surface);text-align:center}
.pm-empty-mark{display:grid;place-items:center;width:58px;height:58px;margin-bottom:14px;border-radius:18px;background:linear-gradient(145deg,#6d4aff,#9b7bff);color:#fff;box-shadow:0 14px 30px -16px rgba(109,74,255,.7)}
.pm-empty h2{margin:0 0 6px;color:#172033;font-size:18px}
.pm-empty>p{max-width:520px;margin:0;color:var(--ui-text-muted);font-size:11.5px;line-height:1.65}
.pm-steps{display:grid;width:min(760px,100%);grid-template-columns:repeat(3,minmax(0,1fr));gap:10px;margin:22px 0 0;padding:0;list-style:none;text-align:left}
.pm-steps li{display:flex;align-items:flex-start;gap:9px;padding:12px;border:1px solid var(--ui-border);border-radius:11px;background:var(--ui-surface-subtle)}
.pm-steps b{display:grid;place-items:center;width:22px;height:22px;flex:0 0 22px;border-radius:7px;background:var(--brand-soft);color:var(--brand-text);font-size:10px}
.pm-steps strong{display:block;margin-bottom:3px;color:var(--ui-text);font-size:11px}
.pm-steps span{color:var(--ui-text-muted);font-size:10px;line-height:1.55}
.pm-generating{display:flex;align-items:center;gap:11px;padding:13px 15px;border:1px dashed rgba(109,74,255,.35);border-radius:12px;background:rgba(109,74,255,.05)}
.pm-generating-copy{display:flex;min-width:0;flex:1;flex-direction:column;gap:2px}
.pm-generating-copy strong{color:var(--ui-text);font-size:11.5px}
.pm-generating-copy span{color:var(--ui-text-muted);font-size:10px}
.pm-cancel{flex:0 0 auto;padding:5px 11px;border:1px solid rgba(217,45,32,.32);border-radius:7px;background:#fff;color:var(--danger-text);font-size:10.5px;cursor:pointer}
.pm-cancel:hover{border-color:var(--danger-text)}
.pm-results-head{display:flex;align-items:center;justify-content:space-between;gap:10px;color:var(--ui-text-muted);font-size:10.5px}
.pm-results-head button{display:inline-flex;align-items:center;gap:4px;flex:0 0 auto;padding:4px 9px;border:1px solid var(--ui-border);border-radius:7px;background:#fff;color:var(--ui-text-soft);font-size:10px;cursor:pointer}
.pm-results-head button:hover:not(:disabled){border-color:var(--brand-border);color:var(--brand-text)}
.pm-results-head button:disabled{opacity:.5;cursor:not-allowed}
.pm-results{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px;align-items:start}
.pm-results.single{grid-template-columns:minmax(0,1fr)}
.pm-result{display:flex;min-width:0;flex-direction:column;margin:0;overflow:hidden;border:1px solid var(--ui-border);border-radius:13px;background:var(--ui-surface);box-shadow:var(--e1)}
.pm-result-media{position:relative;background:#f1f4fa}
.pm-result-media img{display:block;width:100%;max-height:520px;object-fit:contain;cursor:zoom-in}
.pm-result-missing,.pm-result-loading{display:flex;min-height:180px;align-items:center;justify-content:center;flex-direction:column;gap:6px;padding:18px 14px;text-align:center}
.pm-result-missing strong{color:var(--danger-text);font-size:11.5px}
.pm-result-missing p{margin:0;color:var(--ui-text-muted);font-size:10.5px}
.pm-result-missing button{padding:4px 10px;border:1px solid rgba(217,45,32,.32);border-radius:6px;background:#fff;color:var(--danger-text);font-size:10.5px;cursor:pointer}
.pm-result-loading{color:var(--ui-text-muted);font-size:10.5px}
.pm-result figcaption{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:8px 9px;border-top:1px solid var(--ui-border);flex-wrap:wrap}
.pm-result-meta{min-width:0;overflow:hidden;color:var(--ui-text-muted);font-size:9.5px;text-overflow:ellipsis;white-space:nowrap}
.pm-result-actions{display:inline-flex;align-items:center;gap:5px;flex:0 0 auto}
.pm-result-actions button{display:inline-flex;align-items:center;gap:4px;padding:3px 8px;border:1px solid var(--ui-border);border-radius:6px;background:#fff;color:var(--ui-text-soft);font-size:10px;cursor:pointer}
.pm-result-actions button:hover{border-color:var(--brand-border);color:var(--brand-text)}
.pm-result-actions button.primary{border-color:var(--brand);background:var(--brand);color:#fff}
.pm-asset-saved{display:inline-flex;align-items:center;gap:3px;padding:3px 6px;border-radius:6px;background:var(--success-soft);color:var(--success-text);font-size:10px;white-space:nowrap}
.pm-asset-pending{padding:3px 6px;color:var(--ui-text-muted);font-size:10px;white-space:nowrap}
.pm-asset-retry{padding:3px 8px;border:1px solid rgba(217,45,32,.32);border-radius:6px;background:#fff;color:var(--danger-text);font-size:10px;cursor:pointer}
.pm-lightbox{position:fixed;inset:0;z-index:var(--z-overlay);display:flex;align-items:center;justify-content:center;flex-direction:column;gap:10px;padding:32px;background:rgba(8,12,22,.84);backdrop-filter:blur(4px)}
.pm-lightbox img{max-width:min(92vw,1200px);max-height:calc(100vh - 120px);object-fit:contain;border-radius:10px;box-shadow:0 24px 80px rgba(0,0,0,.5);cursor:zoom-out}
.pm-lightbox-close{position:absolute;top:18px;right:20px;width:34px;height:34px;border:1px solid rgba(255,255,255,.28);border-radius:50%;background:rgba(255,255,255,.1);color:#fff;font-size:18px;line-height:1;cursor:pointer}
.pm-lightbox-cap{color:rgba(255,255,255,.72);font-size:11px}
.visually-hidden{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
@media(max-width:1180px){
  .pm-panel{width:318px;flex-basis:318px}
  .pm-steps{grid-template-columns:minmax(0,1fr)}
}
@media(max-width:980px){
  .pm-head{align-items:flex-start;flex-direction:column;height:auto;min-height:58px;padding:10px 16px;gap:8px}
  .pm-head-actions{justify-content:flex-start}
  .pm-body{flex-direction:column;overflow:auto}
  .pm-panel{width:100%;flex:0 0 auto;overflow:visible;border-right:0;border-bottom:1px solid var(--ui-border)}
  .pm-panel-scroll{overflow:visible}
  .pm-stage{overflow:visible;padding:18px 16px 24px}
  .pm-stage-head{flex-direction:column;gap:10px}
  .pm-stage-badges{justify-content:flex-start}
}
</style>

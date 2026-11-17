<template>
  <section class="chat-image-page" data-test="chat-image-page">
    <header class="ci-head">
      <div class="ci-brand">
        <button type="button" class="ci-brand-mark" aria-label="返回首页" @click="emit('go-home')"><img :src="brandMark" alt="" /></button>
        <strong>ShopPilot</strong>
        <span class="ci-brand-sub">对话生图</span>
      </div>
      <div class="ci-head-actions">
        <button type="button" class="ci-ghost" data-test="chat-image-new" :disabled="busy || !messages.length" @click="resetChat">新对话</button>
        <AiToolSettings title="对话生图 · 模型设置" :sections="['image']" @closed="reloadConfig" />
      </div>
    </header>

    <div class="ci-body">
      <div ref="scrollArea" class="ci-thread" data-test="chat-image-thread">
        <div v-if="!messages.length && !busy" class="ci-empty">
          <div class="ci-empty-mark" aria-hidden="true"><AppIcon name="message" :size="26" /></div>
          <h1>描述画面，连续对话改图</h1>
          <p>每条消息直接生成图片；生成后可点「基于这张改」，把结果作为下一轮参考图继续调整。</p>
          <div class="ci-examples">
            <button v-for="example in EXAMPLES" :key="example" type="button" data-test="chat-image-example" @click="useExample(example)">{{ example }}</button>
          </div>
        </div>

        <template v-for="message in messages" :key="message.id">
          <div v-if="message.role === 'user'" class="ci-row user" data-test="chat-image-user-message">
            <div class="ci-bubble user">
              <div v-if="message.reference" class="ci-ref-inline">
                <img :src="message.reference.dataUrl" :alt="message.reference.name" />
                <span>参考图 · {{ message.reference.name }}</span>
              </div>
              <p>{{ message.text }}</p>
            </div>
          </div>
          <div v-else class="ci-row assistant" data-test="chat-image-assistant-message">
            <div class="ci-bubble assistant">
              <div v-if="message.params" class="ci-msg-params" data-test="chat-image-message-params">
                <span class="ci-msg-model" :title="message.params.model">{{ message.params.model }}</span>
                <span>{{ message.params.ratioLabel }}</span>
                <span>{{ message.params.count }} 张</span>
              </div>
              <div v-if="message.canceled" class="ci-canceled" data-test="chat-image-canceled">
                <strong>已取消生成</strong>
                <p>这次请求已中断，没有产生结果。</p>
                <button
                  type="button"
                  class="ci-retry"
                  :data-test="`chat-image-retry-${message.id}`"
                  :disabled="busy"
                  @click="retry(message.id)"
                >
                  <AppIcon name="refresh" :size="13" />按原参数重试
                </button>
              </div>
              <div v-else-if="message.error" class="ci-error" role="alert">
                <strong>生成失败</strong>
                <p>{{ message.error }}</p>
                <button
                  type="button"
                  class="ci-retry"
                  :data-test="`chat-image-retry-${message.id}`"
                  :disabled="busy"
                  @click="retry(message.id)"
                >
                  <AppIcon name="refresh" :size="13" />按原参数重试
                </button>
              </div>
              <div v-else-if="message.images?.length" class="ci-result-grid" :class="{ single: message.images.length === 1 }">
                <figure v-for="(image, imageIndex) in message.images" :key="image.url.slice(-32) + imageIndex" class="ci-result">
                  <img
                    v-if="image.url"
                    :src="image.url"
                    :alt="`对话生成图片 ${imageIndex + 1}`"
                    loading="lazy"
                    :data-test="`chat-image-result-${message.id}-${imageIndex}`"
                    @load="scrollToBottom(false)"
                    @click="openPreview(image.url, imageIndex + 1)"
                  />
                  <!-- 历史恢复时原图可能已被删：如实说"图没了"，别给破图，也别假装能保存 -->
                  <div v-else-if="image.assetMissing" class="ci-result-missing" data-test="chat-image-asset-missing">
                    <strong>原图已从素材库删除</strong>
                    <p>本地只留了这条提示词记录，图找不回来了。</p>
                    <button type="button" :data-test="`chat-image-regen-${message.id}-${imageIndex}`" :disabled="busy" @click="retry(message.id)">按原参数重新生成</button>
                  </div>
                  <div v-else class="ci-result-loading" data-test="chat-image-asset-loading">正在从素材库读取原图…</div>
                  <figcaption>
                    <span class="ci-result-meta">{{ image.model }}<template v-if="image.elapsedMs"> · {{ (image.elapsedMs / 1000).toFixed(1) }}s</template></span>
                    <span v-if="image.url" class="ci-result-actions">
                      <button type="button" :data-test="`chat-image-save-${message.id}-${imageIndex}`" @click="saveImage(image.url, imageIndex + 1)">保存</button>
                      <!-- 生成即自动入库（2026-11-17）：成功只显示状态，失败才给重试入口 -->
                      <span
                        v-if="image.assetId"
                        class="ci-asset-saved"
                        :data-test="`chat-image-asset-saved-${message.id}-${imageIndex}`"
                        title="已自动存入素材库"
                      ><AppIcon name="check" :size="12" />已入库</span>
                      <button
                        v-else-if="image.assetError"
                        type="button"
                        class="ci-asset-retry"
                        :title="image.assetError"
                        :data-test="`chat-image-asset-retry-${message.id}-${imageIndex}`"
                        :disabled="busy"
                        @click="persistGeneratedImages([image], '')"
                      >重试入库</button>
                      <span
                        v-else
                        class="ci-asset-pending"
                        :data-test="`chat-image-asset-pending-${message.id}-${imageIndex}`"
                      >入库中…</span>
                      <button type="button" class="primary" :data-test="`chat-image-use-reference-${message.id}-${imageIndex}`" @click="useResultAsReference(message, image)">基于这张改</button>
                    </span>
                  </figcaption>
                </figure>
              </div>
            </div>
          </div>
        </template>

        <div v-if="busy" class="ci-generating" data-test="chat-image-generating" role="status">
          <span class="ci-spinner" aria-hidden="true"></span>
          <span>{{ phase || '正在生成图片…' }}</span>
        </div>
      </div>

      <div class="ci-composer-wrap">
        <div v-if="reference" class="ci-reference-chip" data-test="chat-image-reference">
          <img :src="reference.dataUrl" :alt="reference.name" />
          <span>下一轮参考图：{{ reference.name }}</span>
          <button type="button" aria-label="移除参考图" @click="clearReference">×</button>
        </div>
        <div v-if="configError" class="ci-config-error" role="alert">{{ configError }}</div>
        <div v-if="attachError" class="ci-config-error" role="alert">{{ attachError }}</div>
        <div v-if="notice" :class="['ci-notice', { error: noticeIsError }]" role="status">{{ notice }}</div>
        <!-- 输入卡（2026-11-17 按设计稿重排）：+ 上传 / 多行输入 / 底部一排参数与发送 -->
        <div class="ci-composer">
          <div class="ci-composer-main">
            <button type="button" class="ci-attach" title="上传参考图（也可直接粘贴截图）" aria-label="上传参考图" :disabled="busy" @click="materialInput?.click()">
              <AppIcon name="plus" :size="18" />
            </button>
            <input ref="materialInput" class="visually-hidden" type="file" accept="image/png,image/jpeg" data-test="chat-image-material-input" @change="onMaterialFiles" />
            <textarea
              ref="composerInput"
              v-model="draft"
              rows="2"
              maxlength="1000"
              data-test="chat-image-input"
              placeholder="上传或粘贴参考图、输入文字或主体，描述你想生成的图片。"
              @paste="onPaste"
              @keydown.enter.exact.prevent="sendMessage"
            ></textarea>
          </div>

          <div class="ci-composer-bar" data-test="chat-image-composer-meta">
            <!-- 只有一种生成模式：这里是标签，不是假下拉（点开什么都没有比不给箭头更糟） -->
            <span class="ci-mode" title="当前只有图片生成模式"><AppIcon name="image" :size="13" />图片生成</span>
            <span
              class="ci-chip"
              :class="{ off: !configured }"
              data-test="chat-image-model"
              :title="configured ? `生图模型：${model}` : '生图模型未配置，点右上角「模型设置」补齐'"
            ><AppIcon name="sparkles" :size="13" />{{ model || '未配置模型' }}</span>
            <label class="ci-pick" title="生成比例">
              <AppIcon name="grid" :size="13" />
              <select v-model="ratio" data-test="chat-image-ratio" :disabled="busy">
                <option v-for="item in CHAT_IMAGE_RATIO_OPTIONS" :key="item.key" :value="item.key">{{ item.label }}</option>
              </select>
              <AppIcon name="chevron-down" :size="11" />
            </label>
            <label class="ci-pick" title="本轮生成张数">
              <AppIcon name="copy" :size="13" />
              <select v-model.number="imageCount" data-test="chat-image-count" :disabled="busy">
                <option v-for="count in CHAT_IMAGE_COUNT_OPTIONS" :key="count" :value="count">{{ count }} 张</option>
              </select>
              <AppIcon name="chevron-down" :size="11" />
            </label>
            <span class="ci-bar-spacer"></span>
            <button v-if="busy" type="button" class="ci-send-round cancel" data-test="chat-image-cancel" :disabled="!cancelable" :title="cancelable ? '取消本次生成' : '正在收尾'" @click="cancel">
              <AppIcon name="close" :size="15" />
            </button>
            <button v-else type="button" class="ci-send-round" data-test="chat-image-send" :disabled="!draft.trim() || !configured" title="发送（回车）" aria-label="发送" @click="sendMessage">
              <AppIcon name="arrow-up" :size="16" />
            </button>
          </div>
        </div>
        <p class="ci-disclaimer">内容由 AI 生成，请注意甄别</p>
      </div>
    </div>

    <!-- 结果图放大：生成图常有细节要核对，缩略图看不准；Esc / 点空白关闭 -->
    <Teleport to="body">
      <div v-if="preview" class="ci-lightbox" data-test="chat-image-preview" role="dialog" aria-modal="true" aria-label="查看生成图片" @click.self="closePreview">
        <button type="button" class="ci-lightbox-close" aria-label="关闭预览" data-test="chat-image-preview-close" @click="closePreview">×</button>
        <img :src="preview.url" :alt="`生成图片 ${preview.index} 放大查看`" @click="closePreview" />
        <span class="ci-lightbox-cap">第 {{ preview.index }} 张 · 点击图片或按 Esc 关闭</span>
      </div>
    </Teleport>
  </section>
</template>

<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import AppIcon from '../../components/ui/AppIcon.vue'
import AiToolSettings from './AiToolSettings.vue'
import brandMark from '../../assets/generated/shopilot-logo-generated.png'
import {
  CHAT_IMAGE_COUNT_OPTIONS,
  CHAT_IMAGE_MAX_REFERENCE_BYTES,
  CHAT_IMAGE_RATIO_OPTIONS
} from './chat-image'
import { useChatImage, type ChatImageMessage, type ChatImageResult } from './use-chat-image'
import { takePendingAssetReference } from './asset-library-bridge'

const emit = defineEmits<{ 'go-home': []; 'busy-change': [busy: boolean] }>()
const {
  messages,
  draft,
  ratio,
  imageCount,
  reference,
  busy,
  phase,
  notice,
  noticeIsError,
  configError,
  model,
  configured,
  reloadConfig,
  setReference,
  clearReference,
  reset,
  send,
  retry,
  cancel,
  cancelable,
  persistGeneratedImages,
  restoreSession,
  saveImage
} = useChatImage()

const EXAMPLES = [
  '白色背景的商品主图，柔和阴影，主体居中',
  '春季女装模特街拍，暖色调，浅景深',
  '咖啡杯场景图，木质桌面，清晨侧光'
]

/** 输入框上方的控制条：比例/张数在这里直接改（原来在顶栏，敲字时要抬头去找） */

const scrollArea = ref<HTMLElement | null>(null)
const composerInput = ref<HTMLTextAreaElement | null>(null)
const materialInput = ref<HTMLInputElement | null>(null)
const attachError = ref('')
/** 结果图放大查看（null = 关闭）；生成图常要核对细节，缩略图看不准 */
const preview = ref<{ url: string; index: number } | null>(null)

/** 离底部这么近才算"还在看最新" —— 用户往上翻历史时不要把他拽回底部 */
const NEAR_BOTTOM_PX = 140
function nearBottom(): boolean {
  const area = scrollArea.value
  if (!area) return true
  return area.scrollHeight - area.scrollTop - area.clientHeight <= NEAR_BOTTOM_PX
}
/**
 * 滚到底。force=true 只用在"我自己刚发了一条"之后；
 * 新结果落地、图片解码完成一律不强制，避免打断上翻阅读。
 */
function scrollToBottom(force = false): void {
  if (!force && !nearBottom()) return
  void nextTick(() => {
    const area = scrollArea.value
    if (area) area.scrollTop = area.scrollHeight
  })
}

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

function useExample(text: string): void {
  draft.value = text
  composerInput.value?.focus()
}
async function sendMessage(): Promise<void> {
  await send()
  scrollToBottom(true)
  composerInput.value?.focus()
}
function resetChat(): void {
  reset()
  preview.value = null
  attachError.value = ''
}
function useResultAsReference(message: ChatImageMessage, image: ChatImageResult): void {
  setReference({
    name: `对话结果-${new Date(message.at).toLocaleTimeString('zh-CN', { hour12: false })}.png`,
    dataUrl: image.url
  })
  composerInput.value?.focus()
}
/**
 * 把一张图片文件变成「下一轮参考图」。
 *
 * 上传与粘贴共用：两处的校验（类型 / 5MB）必须一致，否则"粘贴能过、上传不过"这类差异
 * 会变成难复现的怪事。文案里带上来源，用户知道是哪次操作被拒了。
 */
function applyReferenceFile(file: File, origin: '上传' | '粘贴'): void {
  attachError.value = ''
  if (!/^image\/(png|jpeg)$/i.test(file.type)) {
    attachError.value = `${origin}的内容不是 PNG / JPEG，无法作为参考图`
    return
  }
  if (file.size > CHAT_IMAGE_MAX_REFERENCE_BYTES) {
    attachError.value = `${origin}的图片 ${(file.size / 1024 / 1024).toFixed(1)}MB，超过参考图 5MB 上限`
    return
  }
  const reader = new FileReader()
  reader.onload = () => setReference({ name: file.name || `${origin}的图片-${Date.now()}.png`, dataUrl: String(reader.result || '') })
  reader.onerror = () => { attachError.value = `${origin}的图片读取失败，请重试一次` }
  reader.readAsDataURL(file)
}
function onMaterialFiles(event: Event): void {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (file) applyReferenceFile(file, '上传')
}
/**
 * 粘贴入图：截图直接当参考图，省掉"存成文件再点上传"。
 * 只有剪贴板里**真带图片**时才拦默认行为，普通文本粘贴照旧。
 */
function onPaste(event: ClipboardEvent): void {
  const items = event.clipboardData?.items
  if (!items) return
  for (const item of items) {
    if (item.kind !== 'file') continue
    const file = item.getAsFile()
    if (!file || !/^image\//i.test(file.type)) continue
    event.preventDefault()
    const named = file.name ? file : new File([file], `粘贴的图片-${Date.now()}.png`, { type: file.type })
    applyReferenceFile(named, '粘贴')
    return
  }
}

watch(busy, value => emit('busy-change', value))
// 只在"还在看最新"时跟随；新消息落地不强制滚动
watch(() => messages.value.length, () => scrollToBottom(false), { flush: 'post' })
watch(attachError, () => scrollToBottom(false), { flush: 'post' })
// 开始打字就把上次的参考图错误收掉，别让它一直挂在那儿
watch(draft, () => { if (attachError.value) attachError.value = '' })
onMounted(() => {
  void reloadConfig()
  // 恢复上次会话（图按 assetId 从素材库读回，见 use-chat-image.restoreSession）
  void restoreSession()
  window.addEventListener('keydown', onPreviewKeydown)
  const pending = takePendingAssetReference()
  if (pending) setReference(pending)
})
onBeforeUnmount(() => window.removeEventListener('keydown', onPreviewKeydown))
</script>

<style scoped>
.chat-image-page{display:flex;min-width:0;min-height:0;flex:1;flex-direction:column;overflow:hidden;color:var(--dash-text);background:var(--ui-canvas)}
.ci-head{display:flex;align-items:center;justify-content:space-between;gap:16px;min-height:58px;flex:0 0 58px;padding:0 24px;border-bottom:1px solid var(--ui-border);background:rgba(255,255,255,.96);backdrop-filter:blur(10px);z-index:5}
.ci-brand{display:flex;align-items:center;gap:8px;min-width:0;color:#1e2a41;font-size:15px}
.ci-brand-mark{display:grid;place-items:center;width:30px;height:30px;padding:0;border:1px solid var(--ui-border);border-radius:8px;background:#fff;cursor:pointer;box-shadow:var(--e1)}
.ci-brand-mark img{width:22px;height:22px;object-fit:contain}
.ci-brand-sub{padding-left:8px;border-left:1px solid var(--ui-border);color:var(--ui-text-muted);font-size:11px;font-weight:500;white-space:nowrap}
.ci-head-actions{display:flex;align-items:center;gap:9px;min-width:0;flex-wrap:wrap;justify-content:flex-end}
.ci-ghost{min-height:30px;padding:0 10px;border:1px solid var(--ui-border);border-radius:7px;background:#fff;color:var(--ui-text-soft);font-size:10.5px;cursor:pointer}
.ci-ghost:hover:not(:disabled){border-color:var(--brand-border);color:var(--brand-text)}
.ci-ghost:disabled{opacity:.5;cursor:not-allowed}
.ci-body{display:flex;min-height:0;flex:1;flex-direction:column}
.ci-thread{flex:1;min-height:0;overflow:auto;padding:24px max(24px,calc((100% - 900px)/2)) 18px;scroll-behavior:smooth}
.ci-empty{display:flex;min-height:100%;align-items:center;justify-content:center;flex-direction:column;text-align:center;padding:40px 0}
.ci-empty-mark{display:grid;place-items:center;width:58px;height:58px;margin-bottom:16px;border-radius:18px;background:linear-gradient(145deg,#6d4aff,#9b7bff);color:#fff;box-shadow:0 14px 30px -16px rgba(109,74,255,.7)}
.ci-empty h1{margin:0 0 8px;color:#172033;font-size:24px;letter-spacing:-.02em}
.ci-empty p{max-width:560px;margin:0;color:var(--ui-text-muted);font-size:12px;line-height:1.7}
.ci-examples{display:flex;flex-wrap:wrap;justify-content:center;gap:8px;margin-top:18px}
.ci-examples button{max-width:260px;padding:7px 12px;border:1px solid var(--ui-border);border-radius:999px;background:var(--ui-surface);color:var(--ui-text-soft);font-size:11px;cursor:pointer}
.ci-examples button:hover{border-color:var(--brand-border);color:var(--brand-text);background:var(--brand-soft)}
.ci-row{display:flex;margin:0 0 16px}
.ci-row.user{justify-content:flex-end}
.ci-row.assistant{justify-content:flex-start}
.ci-bubble{max-width:min(720px,88%);border-radius:14px;padding:12px 14px;font-size:12.5px;line-height:1.7;box-shadow:var(--e1)}
.ci-bubble.user{background:var(--brand);color:#fff;border-bottom-right-radius:4px}
.ci-bubble.user p{margin:0;white-space:pre-wrap;overflow-wrap:anywhere}
.ci-bubble.assistant{width:auto;max-width:min(760px,92%);border:1px solid var(--ui-border);background:var(--ui-surface);color:var(--ui-text)}
.ci-ref-inline{display:inline-flex;align-items:center;gap:7px;margin-bottom:8px;padding:4px 7px;border-radius:8px;background:rgba(255,255,255,.18);font-size:10px}
/* 消息里的生图参数（模型 · 比例 · 张数）：一行小字，长了省略模型名，别把气泡撑爆 */
.ci-msg-params{display:flex;align-items:center;gap:0;margin-bottom:8px;color:var(--ui-text-muted);font-size:9.5px}
.ci-msg-params>span{position:relative;padding:0 7px;white-space:nowrap}
.ci-msg-params>span+span::before{content:'';position:absolute;left:0;top:50%;width:2px;height:2px;margin-top:-1px;border-radius:50%;background:currentColor;opacity:.55}
.ci-msg-params>span:first-child{padding-left:0}
.ci-msg-model{max-width:220px;overflow:hidden;text-overflow:ellipsis}
/* 输入框上方常驻控制条：模型只读，比例/张数直接改 */
.ci-ref-inline img{width:34px;height:34px;border-radius:6px;object-fit:cover}
.ci-result-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}
.ci-result-grid.single{grid-template-columns:minmax(0,1fr)}
.ci-result{display:flex;min-width:0;flex-direction:column;margin:0;overflow:hidden;border:1px solid var(--ui-border);border-radius:11px;background:var(--ui-surface-subtle)}
.ci-result img{display:block;width:100%;max-height:460px;object-fit:contain;background:#f1f4fa;cursor:zoom-in}
.ci-result-missing,.ci-result-loading{display:flex;min-height:150px;align-items:center;justify-content:center;flex-direction:column;gap:6px;padding:18px 14px;background:#f6f8fc;text-align:center}
.ci-result-missing strong{color:var(--danger-text);font-size:11.5px}
.ci-result-missing p{margin:0;color:var(--ui-text-muted);font-size:10.5px;line-height:1.5}
.ci-result-missing button{padding:4px 10px;border:1px solid rgba(217,45,32,.32);border-radius:6px;background:#fff;color:var(--danger-text);font-size:10.5px;cursor:pointer}
.ci-result-loading{color:var(--ui-text-muted);font-size:10.5px}
.ci-result figcaption{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:7px 8px;border-top:1px solid var(--ui-border);flex-wrap:wrap}
.ci-result-meta{min-width:0;overflow:hidden;color:var(--ui-text-muted);font-size:9.5px;text-overflow:ellipsis;white-space:nowrap}
.ci-result-actions{display:inline-flex;gap:5px;flex:0 0 auto}
.ci-result-actions button{padding:3px 8px;border:1px solid var(--ui-border);border-radius:6px;background:#fff;color:var(--ui-text-soft);font-size:10px;cursor:pointer}
.ci-result-actions button:hover{border-color:var(--brand-border);color:var(--brand-text)}
.ci-result-actions button.primary{border-color:var(--brand);background:var(--brand);color:#fff}
.ci-asset-saved{display:inline-flex;align-items:center;gap:3px;padding:3px 6px;border-radius:6px;background:var(--success-soft);color:var(--success-text);font-size:10px;white-space:nowrap}
.ci-asset-pending{padding:3px 6px;color:var(--ui-text-muted);font-size:10px;white-space:nowrap}
.ci-asset-retry{padding:3px 8px;border:1px solid rgba(217,45,32,.32);border-radius:6px;background:#fff;color:var(--danger-text);font-size:10px;cursor:pointer}
.ci-asset-retry:hover:not(:disabled){border-color:var(--danger-text)}
.ci-asset-retry:disabled{opacity:.5;cursor:not-allowed}
.ci-error{padding:2px 0}
.ci-error strong{color:var(--danger-text);font-size:11px}
.ci-error p{margin:5px 0 0;color:var(--danger-text);font-size:11.5px;line-height:1.55;overflow-wrap:anywhere}
.ci-retry{display:inline-flex;align-items:center;gap:4px;margin-top:9px;padding:3px 9px;border:1px solid rgba(217,45,32,.32);border-radius:6px;background:#fff;color:var(--danger-text);font-size:10.5px;cursor:pointer}
.ci-retry:hover:not(:disabled){border-color:var(--danger-text)}
.ci-retry:disabled{opacity:.5;cursor:not-allowed}
/* 取消后的灰色态：取消不是失败，别用红色 */
.ci-canceled{padding:2px 0;color:var(--ui-text-muted)}
.ci-canceled strong{display:block;color:var(--ui-text-soft);font-size:11px}
.ci-canceled p{margin:5px 0 0;font-size:11.5px;line-height:1.55}
.ci-canceled .ci-retry{color:var(--ui-text-soft);border-color:var(--ui-border)}
.ci-canceled .ci-retry:hover:not(:disabled){border-color:var(--brand-border);color:var(--brand-text)}
/* 结果图放大：遮罩层单独放在 body 上（Teleport），不受气泡 overflow 裁剪 */
.ci-lightbox{position:fixed;inset:0;z-index:var(--z-overlay);display:flex;align-items:center;justify-content:center;flex-direction:column;gap:10px;padding:32px;background:rgba(8,12,22,.84);backdrop-filter:blur(4px)}
.ci-lightbox img{max-width:min(92vw,1200px);max-height:calc(100vh - 120px);object-fit:contain;border-radius:10px;box-shadow:0 24px 80px rgba(0,0,0,.5);cursor:zoom-out}
.ci-lightbox-close{position:absolute;top:18px;right:20px;width:34px;height:34px;border:1px solid rgba(255,255,255,.28);border-radius:50%;background:rgba(255,255,255,.1);color:#fff;font-size:18px;line-height:1;cursor:pointer}
.ci-lightbox-cap{color:rgba(255,255,255,.72);font-size:11px}
.ci-generating{display:flex;align-items:center;gap:9px;margin:2px 0 16px;padding:10px 12px;border:1px dashed rgba(109,74,255,.35);border-radius:11px;background:rgba(109,74,255,.05);color:var(--ui-text-muted);font-size:11.5px}
.ci-spinner{width:13px;height:13px;border:2px solid rgba(109,74,255,.24);border-top-color:#6d4aff;border-radius:50%;animation:ci-spin .8s linear infinite}
@keyframes ci-spin{to{transform:rotate(360deg)}}
.ci-composer-wrap{flex:0 0 auto;padding:0 max(24px,calc((100% - 900px)/2)) 16px;background:linear-gradient(180deg,transparent,var(--ui-canvas) 32%)}
.ci-reference-chip{display:flex;align-items:center;gap:7px;width:fit-content;max-width:100%;margin:0 0 7px;padding:4px 8px 4px 4px;border:1px solid var(--brand-border);border-radius:9px;background:var(--brand-soft);color:var(--brand-text);font-size:10.5px}
.ci-reference-chip img{width:30px;height:30px;border-radius:6px;object-fit:cover}
.ci-reference-chip span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ci-reference-chip button{display:grid;place-items:center;width:18px;height:18px;padding:0;border:0;border-radius:50%;background:rgba(0,0,0,.08);color:inherit;cursor:pointer}
.ci-config-error,.ci-notice{margin:0 0 7px;padding:7px 10px;border-radius:8px;font-size:11px;line-height:1.5}
.ci-config-error{border:1px solid rgba(247,144,9,.32);background:var(--warning-soft);color:var(--warning-text)}
.ci-notice{border:1px solid rgba(18,183,106,.26);background:var(--success-soft);color:var(--success-text)}
.ci-notice.error{border-color:rgba(217,45,32,.26);background:var(--danger-soft);color:var(--danger-text)}
/* 输入卡（2026-11-17 设计稿）：一张卡片包住 上传 / 输入 / 参数 / 发送 四块 */
.ci-composer{border:1px solid var(--ui-border-strong);border-radius:16px;background:var(--ui-surface);box-shadow:0 12px 30px -26px rgba(15,23,42,.5)}
.ci-composer:focus-within{border-color:var(--brand-border);box-shadow:0 0 0 3px rgba(109,74,255,.1)}
.ci-composer-main{display:flex;align-items:flex-start;gap:10px;padding:10px 10px 4px}
.ci-attach{display:grid;place-items:center;width:40px;height:40px;flex:0 0 40px;padding:0;border:1px solid var(--ui-border);border-radius:12px;background:var(--ui-surface-subtle);color:var(--ui-text-muted);cursor:pointer}
.ci-attach:hover:not(:disabled){color:var(--brand-text);border-color:var(--brand-border)}
.ci-attach:disabled{opacity:.5;cursor:not-allowed}
.ci-composer textarea{min-width:0;flex:1;min-height:40px;max-height:160px;padding:10px 4px;border:0;outline:0;resize:none;background:transparent;color:var(--ui-text);font:inherit;font-size:12.5px;line-height:1.6}
.ci-composer-bar{display:flex;align-items:center;gap:4px;flex-wrap:wrap;padding:2px 10px 9px}
.ci-mode,.ci-chip,.ci-pick{display:inline-flex;align-items:center;gap:5px;height:26px;padding:0 8px;border:1px solid transparent;border-radius:8px;color:var(--ui-text-muted);font-size:10.5px;white-space:nowrap}
.ci-mode{color:var(--brand-text);background:var(--brand-soft);border-color:var(--brand-border)}
.ci-chip{min-width:0;max-width:240px;overflow:hidden;text-overflow:ellipsis}
.ci-chip.off{color:var(--warning-text);background:var(--warning-soft);border-color:rgba(247,144,9,.28)}
.ci-pick{cursor:pointer}
.ci-pick:hover{border-color:var(--ui-border);color:var(--ui-text-soft)}
.ci-pick select{min-width:0;max-width:150px;padding:0;border:0;outline:0;background:transparent;color:inherit;font:inherit;font-size:10.5px;cursor:pointer;appearance:none}
.ci-pick select:disabled{opacity:.55;cursor:not-allowed}
.ci-pick .ui-icon{flex:0 0 auto;opacity:.7}
.ci-bar-spacer{flex:1}
.ci-send-round{display:grid;place-items:center;width:32px;height:32px;flex:0 0 32px;padding:0;border:0;border-radius:50%;background:var(--brand);color:#fff;cursor:pointer}
.ci-send-round:disabled{background:#e8ecf4;color:#a7b0c0;cursor:not-allowed}
.ci-send-round.cancel{border:1px solid rgba(217,45,32,.35);background:#fff;color:var(--danger-text)}
.ci-disclaimer{margin:9px 0 0;text-align:center;color:var(--ui-text-muted);font-size:10px}
.visually-hidden{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
@media(max-width:1100px){
  .ci-head{align-items:flex-start;flex-direction:column;height:auto;min-height:58px;padding:10px 16px;gap:8px}
  .ci-head-actions{justify-content:flex-start}
  .ci-thread,.ci-composer-wrap{padding-left:16px;padding-right:16px}
}
</style>

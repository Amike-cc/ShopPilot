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
          <p>每条消息直接生成图片；可上传最多 {{ CHAT_IMAGE_MAX_REFERENCES }} 张参考图（商品图、风格图、细节图），生成后可点「基于这张改」继续调整。</p>
          <div class="ci-examples">
            <button v-for="example in EXAMPLES" :key="example" type="button" data-test="chat-image-example" @click="useExample(example)">{{ example }}</button>
          </div>
        </div>

        <template v-for="message in messages" :key="message.id">
          <div v-if="message.role === 'user'" class="ci-row user" data-test="chat-image-user-message">
            <div class="ci-bubble user">
              <div v-if="message.references?.length" class="ci-ref-inline-list">
                <div v-for="(reference, referenceIndex) in message.references" :key="reference.id || referenceIndex" class="ci-ref-inline">
                  <img :src="reference.dataUrl" :alt="reference.name" />
                  <span>参考图 · {{ reference.name }}</span>
                </div>
              </div>
              <p>{{ message.text }}</p>
              <div class="ci-bubble-actions">
                <span class="ci-time">{{ formatTime(message.at) }}</span>
                <button type="button" :data-test="`chat-image-copy-${message.id}`" @click="copyPrompt(message.text)">复制</button>
                <button type="button" :data-test="`chat-image-edit-${message.id}`" :disabled="busy" @click="editMessage(message)">编辑重发</button>
              </div>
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
                <p v-if="errorHint(message)" class="ci-error-hint" data-test="chat-image-error-hint">{{ errorHint(message) }}</p>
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
                <figure v-for="(image, imageIndex) in message.images" :key="image.assetId || `${message.id}-${imageIndex}`" class="ci-result">
                  <img
                    v-if="image.url"
                    :src="image.url"
                    :alt="`对话生成图片 ${imageIndex + 1}`"
                    loading="lazy"
                    :data-test="`chat-image-result-${message.id}-${imageIndex}`"
                    @load="scrollToBottom(false)"
                    @click="openPreview(message, imageIndex)"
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
                      <!-- 生成即自动入库：成功只显示状态，失败才给重试入口 -->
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
              <div v-if="!message.canceled && !message.error && message.images?.length" class="ci-msg-actions">
                <span class="ci-time">{{ formatTime(message.at) }}</span>
                <button type="button" :data-test="`chat-image-regenerate-${message.id}`" :disabled="busy" @click="retry(message.id)">
                  <AppIcon name="refresh" :size="12" />重新生成
                </button>
                <button v-if="message.prompt" type="button" :data-test="`chat-image-copy-prompt-${message.id}`" @click="copyPrompt(message.prompt)">
                  <AppIcon name="copy" :size="12" />复制提示词
                </button>
              </div>
            </div>
          </div>
        </template>

        <div v-if="busy" class="ci-generating" data-test="chat-image-generating" role="status">
          <span class="ci-spinner" aria-hidden="true"></span>
          <div class="ci-generating-copy">
            <strong>{{ phase || '正在生成图片…' }}</strong>
            <span class="ci-generating-meta" data-test="chat-image-elapsed">已用 {{ elapsedLabel }}</span>
            <span v-if="activePromptPreview" class="ci-generating-prompt">{{ activePromptPreview }}</span>
          </div>
        </div>
      </div>

      <div class="ci-composer-wrap">
        <div v-if="references.length" class="ci-refs" data-test="chat-image-reference">
          <div v-for="(reference, referenceIndex) in references" :key="reference.id" class="ci-ref" :data-test="`chat-image-reference-${referenceIndex}`">
            <img :src="reference.dataUrl" :alt="reference.name" />
            <span :title="reference.name">{{ reference.name }}</span>
            <button type="button" aria-label="移除这张参考图" @click="removeReference(reference.id || '')">×</button>
          </div>
          <button
            v-if="references.length < CHAT_IMAGE_MAX_REFERENCES"
            type="button"
            class="ci-ref-add"
            data-test="chat-image-add-reference"
            title="继续添加参考图"
            @click="materialInput?.click()"
          ><AppIcon name="plus" :size="14" /></button>
        </div>
        <div v-if="configError" class="ci-config-error" role="alert">{{ configError }}</div>
        <div v-if="attachError" class="ci-config-error" role="alert" data-test="chat-image-attach-error">{{ attachError }}</div>
        <div v-if="notice" :class="['ci-notice', { error: noticeIsError }]" role="status">{{ notice }}</div>
        <!-- 输入卡：+ 上传 / 多行输入 / 底部一排参数与发送 -->
        <div
          class="ci-composer"
          :class="{ dragging }"
          @dragenter.prevent="dragging = true"
          @dragover.prevent="dragging = true"
          @dragleave.prevent="dragging = false"
          @drop.prevent="onDrop"
        >
          <div class="ci-composer-main">
            <button type="button" class="ci-attach" title="上传参考图（最多 3 张，也可直接粘贴/拖入）" aria-label="上传参考图" :disabled="busy" @click="materialInput?.click()">
              <AppIcon name="plus" :size="18" />
            </button>
            <input ref="materialInput" class="visually-hidden" type="file" multiple accept="image/png,image/jpeg,image/webp" data-test="chat-image-material-input" @change="onMaterialFiles" />
            <textarea
              ref="composerInput"
              v-model="draft"
              rows="2"
              maxlength="1000"
              data-test="chat-image-input"
              placeholder="描述画面，或上传/粘贴/拖入参考图后描述要改什么。"
              @input="resizeComposer"
              @paste="onPaste"
              @keydown="onComposerKeydown"
            ></textarea>
          </div>

          <div class="ci-composer-bar" data-test="chat-image-composer-meta">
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
            <span v-if="references.length" class="ci-ref-count">{{ references.length }}/{{ CHAT_IMAGE_MAX_REFERENCES }} 参考图</span>
            <span class="ci-bar-spacer"></span>
            <!-- 只有"真的可取消"（请求已开始、cancelKey 已拿到）才显示取消键：
                 准备阶段（读配置/校验参考图）busy 已为 true，但此时点取消没有任何对象，
                 显示一个禁用按钮只会让用户以为"点了没反应"（2026-11-29 验收实测）。 -->
            <button v-if="cancelable" type="button" class="ci-send-round cancel" data-test="chat-image-cancel" title="取消本次生成" @click="cancel">
              <AppIcon name="close" :size="15" />
            </button>
            <button v-else type="button" class="ci-send-round" data-test="chat-image-send" :disabled="busy || !draft.trim() || !configured" :title="busy ? '正在准备本次生成…' : '发送（Enter / Ctrl+Enter；Shift+Enter 换行）'" aria-label="发送" @click="sendMessage">
              <AppIcon name="arrow-up" :size="16" />
            </button>
          </div>
        </div>
        <div class="ci-composer-foot">
          <span v-if="dragging" class="ci-drop-hint">松开即可添加参考图</span>
          <span class="ci-disclaimer">内容由 AI 生成，请注意甄别</span>
          <span class="ci-shortcut-hint">Enter 发送 · Shift+Enter 换行</span>
        </div>
      </div>
    </div>

    <!-- 结果图放大：可左右切换同一轮的多张结果；Esc / 点空白关闭 -->
    <Teleport to="body">
      <div v-if="preview" class="ci-lightbox" data-test="chat-image-preview" role="dialog" aria-modal="true" aria-label="查看生成图片" @click.self="closePreview">
        <button type="button" class="ci-lightbox-close" aria-label="关闭预览" data-test="chat-image-preview-close" @click="closePreview">×</button>
        <button v-if="preview.urls.length > 1" type="button" class="ci-lightbox-nav prev" aria-label="上一张" data-test="chat-image-preview-prev" @click.stop="stepPreview(-1)">‹</button>
        <img :src="preview.urls[preview.index]" :alt="`生成图片 ${preview.index + 1} 放大查看`" @click.stop="stepPreview(1)" />
        <button v-if="preview.urls.length > 1" type="button" class="ci-lightbox-nav next" aria-label="下一张" data-test="chat-image-preview-next" @click.stop="stepPreview(1)">›</button>
        <span class="ci-lightbox-cap" data-test="chat-image-preview-counter">
          {{ preview.index + 1 }} / {{ preview.urls.length }} · ← → 切换 · Esc 关闭
        </span>
      </div>
    </Teleport>
  </section>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import AppIcon from '../../components/ui/AppIcon.vue'
import AiToolSettings from './AiToolSettings.vue'
import brandMark from '../../assets/generated/shopilot-logo-generated.png'
import {
  CHAT_IMAGE_COUNT_OPTIONS,
  CHAT_IMAGE_MAX_REFERENCES,
  CHAT_IMAGE_RATIO_OPTIONS,
  chatImageErrorHint,
  chatImageFileError
} from './chat-image'
import { useChatImage, type ChatImageMessage, type ChatImageResult } from './use-chat-image'
import { takePendingAssetReference } from './asset-library-bridge'

const emit = defineEmits<{ 'go-home': []; 'busy-change': [busy: boolean] }>()
const {
  messages,
  draft,
  ratio,
  imageCount,
  references,
  busy,
  phase,
  elapsedSeconds,
  activePrompt,
  notice,
  noticeIsError,
  configError,
  model,
  configured,
  reloadConfig,
  addReference,
  removeReference,
  setResultAsReference,
  reset,
  send,
  retry,
  cancel,
  cancelable,
  persistGeneratedImages,
  restoreSession,
  restoreDraft,
  saveImage,
  copyPrompt
} = useChatImage()

const EXAMPLES = [
  '白色背景的商品主图，柔和阴影，主体居中',
  '春季女装模特街拍，暖色调，浅景深',
  '咖啡杯场景图，木质桌面，清晨侧光'
]

const scrollArea = ref<HTMLElement | null>(null)
const composerInput = ref<HTMLTextAreaElement | null>(null)
const materialInput = ref<HTMLInputElement | null>(null)
const attachError = ref('')
const dragging = ref(false)
const preview = ref<{ urls: string[]; index: number } | null>(null)

const elapsedLabel = computed(() => {
  const seconds = elapsedSeconds.value
  return seconds >= 60 ? `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}` : `${seconds}s`
})
/** 生成中显示本轮的提示词开头，切页回来也知道在等什么 */
const activePromptPreview = computed(() => {
  const prompt = String(activePrompt.value || '').trim()
  return prompt ? `${prompt.slice(0, 60)}${prompt.length > 60 ? '…' : ''}` : ''
})

/** 离底部这么近才算"还在看最新" —— 用户往上翻历史时不要把他拽回底部 */
const NEAR_BOTTOM_PX = 140
function nearBottom(): boolean {
  const area = scrollArea.value
  if (!area) return true
  return area.scrollHeight - area.scrollTop - area.clientHeight <= NEAR_BOTTOM_PX
}
function scrollToBottom(force = false): void {
  if (!force && !nearBottom()) return
  void nextTick(() => {
    const area = scrollArea.value
    if (area) area.scrollTop = area.scrollHeight
  })
}

function formatTime(at: number): string {
  const date = new Date(at)
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`
}
function errorHint(message: ChatImageMessage): string {
  return chatImageErrorHint(message.errorCode, message.error)
}

function resizeComposer(): void {
  const el = composerInput.value
  if (!el) return
  el.style.height = 'auto'
  el.style.height = `${Math.min(el.scrollHeight, 160)}px`
}

function useExample(text: string): void {
  draft.value = text
  composerInput.value?.focus()
}
async function sendMessage(): Promise<void> {
  await send()
  resizeComposer()
  scrollToBottom(true)
  composerInput.value?.focus()
}
/**
 * Enter 发送；Shift+Enter 换行；中文输入法组词时的 Enter 绝不能触发发送
 * （`isComposing` 在部分 Chromium/IME 组合下不置位，keyCode 229 是兜底）。
 */
function onComposerKeydown(event: KeyboardEvent): void {
  if (event.key !== 'Enter' || event.shiftKey) return
  if (event.isComposing || event.keyCode === 229) return
  event.preventDefault()
  void sendMessage()
}
function resetChat(): void {
  reset()
  preview.value = null
  attachError.value = ''
  resizeComposer()
}
function useResultAsReference(message: ChatImageMessage, image: ChatImageResult): void {
  setResultAsReference(image, message.at)
  composerInput.value?.focus()
}
function editMessage(message: ChatImageMessage): void {
  if (message.role !== 'user' || busy.value) return
  draft.value = message.text
  references.value = (message.references || []).map((reference, index) => ({
    ...reference,
    id: reference.id || `edit-${Date.now()}-${index}`
  })).slice(0, CHAT_IMAGE_MAX_REFERENCES)
  void nextTick(() => {
    resizeComposer()
    composerInput.value?.focus()
    scrollToBottom(false)
  })
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result || ''))
    reader.onerror = () => reject(new Error('图片读取失败'))
    reader.readAsDataURL(file)
  })
}

/**
 * 上传/粘贴/拖入共用：逐张校验并尽量保留成功的那几张。
 * 一次选 5 张时，第 2 张格式不对不应该让另外 4 张也白选。
 */
async function applyReferenceFiles(files: File[], origin: '上传' | '粘贴' | '拖入'): Promise<void> {
  attachError.value = ''
  if (!files.length) return
  const remaining = CHAT_IMAGE_MAX_REFERENCES - references.value.length
  if (remaining <= 0) {
    attachError.value = `最多引用 ${CHAT_IMAGE_MAX_REFERENCES} 张参考图，请先移除一张`
    return
  }
  const accepted = files.slice(0, remaining)
  const ignored = files.length - accepted.length
  const failures: string[] = []
  for (const file of accepted) {
    const reason = chatImageFileError(file)
    if (reason) {
      failures.push(`${file.name || '图片'}：${reason}`)
      continue
    }
    try {
      const dataUrl = await readFileAsDataUrl(file)
      const rejected = addReference({ name: file.name || `${origin}的图片-${Date.now()}.png`, dataUrl })
      if (rejected) failures.push(rejected)
    } catch {
      failures.push(`${file.name || '图片'}：读取失败，请重试`)
    }
  }
  if (ignored > 0) failures.push(`最多 ${CHAT_IMAGE_MAX_REFERENCES} 张，多出的 ${ignored} 张已忽略`)
  if (failures.length) attachError.value = failures.join('；')
}
function onMaterialFiles(event: Event): void {
  const input = event.target as HTMLInputElement
  const files = Array.from(input.files || [])
  input.value = ''
  void applyReferenceFiles(files, '上传')
}
/**
 * 粘贴入图：截图/复制图片直接当参考图，省掉"存成文件再点上传"。
 * 只有剪贴板里**真带图片**时才拦默认行为，普通文本粘贴照旧。
 */
function onPaste(event: ClipboardEvent): void {
  const items = event.clipboardData?.items
  if (!items) return
  const files: File[] = []
  for (const item of items) {
    if (item.kind !== 'file') continue
    const file = item.getAsFile()
    if (!file || !/^image\//i.test(file.type)) continue
    files.push(file.name ? file : new File([file], `粘贴的图片-${Date.now()}.png`, { type: file.type }))
  }
  if (!files.length) return
  event.preventDefault()
  void applyReferenceFiles(files, '粘贴')
}
function onDrop(event: DragEvent): void {
  dragging.value = false
  const files = Array.from(event.dataTransfer?.files || [])
  void applyReferenceFiles(files, '拖入')
}

function openPreview(message: ChatImageMessage, imageIndex: number): void {
  const images = message.images || []
  const urls = images.map(image => image.url).filter(Boolean)
  if (!urls.length) return
  // 有资产缺失时按"可用图"重新定位，避免打开到空图
  const target = images[imageIndex]?.url
  const index = target ? Math.max(0, urls.indexOf(target)) : 0
  preview.value = { urls, index }
}
function stepPreview(delta: number): void {
  if (!preview.value || preview.value.urls.length < 2) return
  preview.value = {
    urls: preview.value.urls,
    index: (preview.value.index + delta + preview.value.urls.length) % preview.value.urls.length
  }
}
function closePreview(): void {
  preview.value = null
}
function onPreviewKeydown(event: KeyboardEvent): void {
  if (!preview.value) return
  if (event.key === 'Escape') { event.preventDefault(); closePreview(); return }
  if (event.key === 'ArrowLeft') { event.preventDefault(); stepPreview(-1); return }
  if (event.key === 'ArrowRight') { event.preventDefault(); stepPreview(1) }
}

watch(busy, value => emit('busy-change', value))
watch(() => messages.value.length, () => scrollToBottom(false), { flush: 'post' })
watch(attachError, () => scrollToBottom(false), { flush: 'post' })
watch(draft, () => {
  if (attachError.value) attachError.value = ''
  void nextTick(resizeComposer)
})
onMounted(() => {
  void reloadConfig()
  void restoreSession()
  void restoreDraft()
  void nextTick(() => {
    resizeComposer()
    const pending = takePendingAssetReference()
    if (pending) {
      addReference({ name: pending.name, dataUrl: pending.dataUrl })
    }
  })
  window.addEventListener('keydown', onPreviewKeydown)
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
.ci-empty p{max-width:600px;margin:0;color:var(--ui-text-muted);font-size:12px;line-height:1.7}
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
.ci-ref-inline-list{display:flex;flex-wrap:wrap;gap:6px;margin-bottom:8px}
.ci-ref-inline{display:inline-flex;align-items:center;gap:7px;padding:4px 7px;border-radius:8px;background:rgba(255,255,255,.18);font-size:10px}
.ci-ref-inline img{width:34px;height:34px;border-radius:6px;object-fit:cover}
.ci-bubble-actions,.ci-msg-actions{display:flex;align-items:center;gap:8px;margin-top:8px;font-size:9.5px}
.ci-bubble-actions{color:rgba(255,255,255,.76)}
.ci-msg-actions{color:var(--ui-text-muted)}
.ci-bubble-actions button,.ci-msg-actions button{display:inline-flex;align-items:center;gap:3px;padding:2px 6px;border:0;border-radius:5px;background:rgba(255,255,255,.14);color:inherit;font-size:9.5px;cursor:pointer}
.ci-msg-actions button{background:transparent;border:1px solid var(--ui-border)}
.ci-msg-actions button:hover{border-color:var(--brand-border);color:var(--brand-text)}
.ci-time{opacity:.66;font-variant-numeric:tabular-nums}
/* 消息里的生图参数（模型 · 比例 · 张数） */
.ci-msg-params{display:flex;align-items:center;gap:0;margin-bottom:8px;color:var(--ui-text-muted);font-size:9.5px}
.ci-msg-params>span{position:relative;padding:0 7px;white-space:nowrap}
.ci-msg-params>span+span::before{content:'';position:absolute;left:0;top:50%;width:2px;height:2px;margin-top:-1px;border-radius:50%;background:currentColor;opacity:.55}
.ci-msg-params>span:first-child{padding-left:0}
.ci-msg-model{max-width:220px;overflow:hidden;text-overflow:ellipsis}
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
.ci-error-hint{color:var(--ui-text-muted)!important;font-size:10.5px!important}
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
.ci-lightbox-nav{position:absolute;top:50%;width:42px;height:60px;margin-top:-30px;border:1px solid rgba(255,255,255,.25);border-radius:10px;background:rgba(255,255,255,.1);color:#fff;font-size:30px;line-height:1;cursor:pointer}
.ci-lightbox-nav.prev{left:18px}
.ci-lightbox-nav.next{right:18px}
.ci-lightbox-cap{color:rgba(255,255,255,.72);font-size:11px}
.ci-generating{display:flex;align-items:flex-start;gap:9px;margin:2px 0 16px;padding:10px 12px;border:1px dashed rgba(109,74,255,.35);border-radius:11px;background:rgba(109,74,255,.05);color:var(--ui-text-muted);font-size:11.5px}
.ci-generating-copy{display:flex;min-width:0;flex:1;flex-direction:column;gap:2px}
.ci-generating-copy strong{color:var(--ui-text);font-size:11.5px}
.ci-generating-meta{color:var(--brand-text);font-size:10px;font-variant-numeric:tabular-nums}
.ci-generating-prompt{overflow:hidden;color:var(--ui-text-muted);font-size:10px;text-overflow:ellipsis;white-space:nowrap}
.ci-spinner{width:13px;height:13px;flex:0 0 auto;margin-top:1px;border:2px solid rgba(109,74,255,.24);border-top-color:#6d4aff;border-radius:50%;animation:ci-spin .8s linear infinite}
@keyframes ci-spin{to{transform:rotate(360deg)}}
.ci-composer-wrap{flex:0 0 auto;padding:0 max(24px,calc((100% - 900px)/2)) 12px;background:linear-gradient(180deg,transparent,var(--ui-canvas) 32%)}
.ci-refs{display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin:0 0 7px}
.ci-ref{display:inline-flex;max-width:240px;align-items:center;gap:6px;padding:3px 6px 3px 3px;border:1px solid var(--brand-border);border-radius:9px;background:var(--brand-soft);color:var(--brand-text);font-size:10px}
.ci-ref img{width:30px;height:30px;flex:0 0 30px;border-radius:6px;object-fit:cover}
.ci-ref>span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ci-ref button{display:grid;place-items:center;width:18px;height:18px;flex:0 0 18px;padding:0;border:0;border-radius:50%;background:rgba(0,0,0,.08);color:inherit;cursor:pointer}
.ci-ref-add{display:grid;place-items:center;width:36px;height:36px;padding:0;border:1px dashed var(--brand-border);border-radius:9px;background:#fff;color:var(--brand-text);cursor:pointer}
.ci-ref-add:hover{background:var(--brand-soft)}
.ci-config-error,.ci-notice{margin:0 0 7px;padding:7px 10px;border-radius:8px;font-size:11px;line-height:1.5}
.ci-config-error{border:1px solid rgba(247,144,9,.32);background:var(--warning-soft);color:var(--warning-text)}
.ci-notice{border:1px solid rgba(18,183,106,.26);background:var(--success-soft);color:var(--success-text)}
.ci-notice.error{border-color:rgba(217,45,32,.26);background:var(--danger-soft);color:var(--danger-text)}
/* 输入卡：一张卡片包住 上传 / 输入 / 参数 / 发送 四块 */
.ci-composer{border:1px solid var(--ui-border-strong);border-radius:16px;background:var(--ui-surface);box-shadow:0 12px 30px -26px rgba(15,23,42,.5);transition:border-color .15s,background .15s}
.ci-composer:focus-within{border-color:var(--brand-border);box-shadow:0 0 0 3px rgba(109,74,255,.1)}
.ci-composer.dragging{border-color:var(--brand);background:var(--brand-soft)}
.ci-composer-main{display:flex;align-items:flex-start;gap:10px;padding:10px 10px 4px}
.ci-attach{display:grid;place-items:center;width:40px;height:40px;flex:0 0 40px;padding:0;border:1px solid var(--ui-border);border-radius:12px;background:var(--ui-surface-subtle);color:var(--ui-text-muted);cursor:pointer}
.ci-attach:hover:not(:disabled){color:var(--brand-text);border-color:var(--brand-border)}
.ci-attach:disabled{opacity:.5;cursor:not-allowed}
.ci-composer textarea{min-width:0;flex:1;min-height:40px;max-height:160px;padding:10px 4px;border:0;outline:0;resize:none;background:transparent;color:var(--ui-text);font:inherit;font-size:12.5px;line-height:1.6}
.ci-composer-bar{display:flex;align-items:center;gap:4px;flex-wrap:wrap;padding:2px 10px 9px}
.ci-mode,.ci-chip,.ci-pick,.ci-ref-count{display:inline-flex;align-items:center;gap:5px;height:26px;padding:0 8px;border:1px solid transparent;border-radius:8px;color:var(--ui-text-muted);font-size:10.5px;white-space:nowrap}
.ci-mode{color:var(--brand-text);background:var(--brand-soft);border-color:var(--brand-border)}
.ci-chip{min-width:0;max-width:240px;overflow:hidden;text-overflow:ellipsis}
.ci-chip.off{color:var(--warning-text);background:var(--warning-soft);border-color:rgba(247,144,9,.28)}
.ci-ref-count{color:var(--brand-text);background:var(--brand-soft);border-color:var(--brand-border)}
.ci-pick{cursor:pointer}
.ci-pick:hover{border-color:var(--ui-border);color:var(--ui-text-soft)}
.ci-pick select{min-width:0;max-width:150px;padding:0;border:0;outline:0;background:transparent;color:inherit;font:inherit;font-size:10.5px;cursor:pointer;appearance:none}
.ci-pick select:disabled{opacity:.55;cursor:not-allowed}
.ci-pick .ui-icon{flex:0 0 auto;opacity:.7}
.ci-bar-spacer{flex:1}
.ci-send-round{display:grid;place-items:center;width:32px;height:32px;flex:0 0 32px;padding:0;border:0;border-radius:50%;background:var(--brand);color:#fff;cursor:pointer}
.ci-send-round:disabled{background:#e8ecf4;color:#a7b0c0;cursor:not-allowed}
.ci-send-round.cancel{border:1px solid rgba(217,45,32,.35);background:#fff;color:var(--danger-text)}
.ci-composer-foot{display:flex;align-items:center;justify-content:space-between;gap:8px;margin:7px 2px 0;color:var(--ui-text-muted);font-size:10px}
.ci-drop-hint{color:var(--brand-text)}
.ci-shortcut-hint{white-space:nowrap}
.ci-disclaimer{text-align:center;flex:1}
.visually-hidden{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
@media(max-width:1100px){
  .ci-head{align-items:flex-start;flex-direction:column;height:auto;min-height:58px;padding:10px 16px;gap:8px}
  .ci-head-actions{justify-content:flex-start}
  .ci-thread,.ci-composer-wrap{padding-left:16px;padding-right:16px}
  .ci-shortcut-hint{display:none}
}
</style>

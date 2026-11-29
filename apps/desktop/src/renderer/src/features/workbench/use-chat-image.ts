import { computed, getCurrentInstance, onBeforeUnmount, ref, watch } from 'vue'
import {
  CHAT_IMAGE_MAX_REFERENCES,
  buildChatImagePrompt,
  chatImageAssetName,
  chatImageRatioLabel,
  chatImageRequestSize,
  chatImageSaveName,
  chatImageSourceFromDataUrl,
  clampChatImageCount,
  type ChatImageRatio
} from './chat-image'

/** 「对话生图」的会话状态：每条用户消息就是一次生图请求，参考图只作用于下一轮。 */
export interface ChatImageAttachment {
  /** 界面列表的稳定 key（历史/草稿不持久化参考图，只在内存里用） */
  id?: string
  name: string
  dataUrl: string
}

export interface ChatImageResult {
  url: string
  model: string
  elapsedMs: number
  /** 已进素材库的条目 id（2026-11-17：生成即入库，不再等用户点按钮） */
  assetId?: string
  /** 入库失败原因（如素材库满）；图片仍然可看、可手动重试入库 */
  assetError?: string
  /** 从历史恢复时原图已不在素材库（被删）——界面显示占位，不显示破图 */
  assetMissing?: boolean
}

/** 这一轮生成实际用的参数（模型、比例、张数在对话里回显） */
export interface ChatImageRequestParams {
  model: string
  ratio: ChatImageRatio
  ratioLabel: string
  count: number
}

export interface ChatImageMessage {
  id: string
  role: 'user' | 'assistant'
  text: string
  at: number
  /** 用户这一轮附带的参考图（用于回显；可能多张） */
  references?: ChatImageAttachment[]
  /**
   * 这一轮附带的参考图张数。会话持久化只存文字/参数（base64 太大），
   * 恢复后靠它判断"原参数重试"是否缺少参考图，而不是静默按纯文字重发。
   */
  referenceCount?: number
  params?: ChatImageRequestParams
  /**
   * 产生这条结果的提示词原文（助手消息）。
   * 失败重试与成功结果「重新生成」都靠它，不依赖往上翻找用户消息。
   */
  prompt?: string
  images?: ChatImageResult[]
  error?: string
  /** 主进程错误码：界面据此给可操作建议（chatImageErrorHint） */
  errorCode?: string
  /** 用户主动取消：不是失败，不显示红色 */
  canceled?: boolean
}

const CHAT_IMAGE_HISTORY_KEY = 'ui.chatImage.session.v1'
/** 草稿：切页/重启后还能接着敲（只存文本与参数，不存 base64 参考图） */
const CHAT_IMAGE_DRAFT_KEY = 'ui.chatImage.draft.v1'
const HISTORY_MAX_MESSAGES = 24
const HISTORY_PROMPT_MAX = 1000

interface StoredImage {
  assetId?: string
  model?: string
  elapsedMs?: number
}

interface StoredMessage {
  id: string
  role: 'user' | 'assistant'
  text: string
  at: number
  prompt?: string
  params?: ChatImageRequestParams
  canceled?: boolean
  error?: string
  errorCode?: string
  referenceCount?: number
  images?: StoredImage[]
}

interface StoredSession {
  v: 1
  savedAt: number
  messages: StoredMessage[]
}

interface StoredDraft {
  v: 1
  savedAt: number
  draft: string
  ratio: ChatImageRatio
  count: number
}

export interface ChatImageSubmitOptions {
  ratio?: ChatImageRatio
  count?: number
  /** 重试/重生成时沿用原来的参考图；不传则用输入区当前引用 */
  references?: ChatImageAttachment[]
  /** 重试/重生成：替换这条助手消息，而不是再追一轮 */
  replaceMessageId?: string
}

interface ImageConfigView {
  imageModel?: string
  hasImageKey?: boolean
  imageEndpoint?: string
  resolvedImageEndpoint?: string
}

type GenerateImageResponse = {
  images?: Array<{ b64Json?: string; mimeType?: string; url?: string }>
  model?: string
  elapsedMs?: number
}

function errorCodeOf(error: unknown): string {
  const code = String((error as { code?: string } | null)?.code || '')
  if (code) return code
  const match = /^([A-Z][A-Z0-9_]+):/.exec(String((error as Error)?.message || error))
  return match?.[1] || ''
}

/** 这一轮实际带了几张参考图：内存里优先，恢复出来的消息只有计数。 */
function referenceCountOf(message: ChatImageMessage): number {
  return message.references?.length ?? message.referenceCount ?? 0
}

export function useChatImage() {
  const messages = ref<ChatImageMessage[]>([])
  const draft = ref('')
  const ratio = ref<ChatImageRatio>('1:1')
  const imageCount = ref(1)
  /** 下一轮要用的参考图（最多 3 张）；发送后自动清空，避免无意识连续改同一组图 */
  const references = ref<ChatImageAttachment[]>([])
  const busy = ref(false)
  const phase = ref('')
  /** 本次生成已耗时（秒）：长请求时让用户知道还在跑 */
  const elapsedSeconds = ref(0)
  /** 正在生成的提示词（界面在生成卡片里显示开头） */
  const activePrompt = ref('')
  const notice = ref('')
  const noticeIsError = ref(false)
  const config = ref<ImageConfigView | null>(null)
  const configLoading = ref(false)
  const configError = ref('')
  let seq = 0
  let historyLoaded = false
  let draftLoaded = false
  let persistTimer: ReturnType<typeof setTimeout> | null = null
  let draftTimer: ReturnType<typeof setTimeout> | null = null
  let elapsedTimer: ReturnType<typeof setInterval> | null = null
  /**
   * 当前可取消请求的 key。必须是 ref：`cancelable` 是 computed，若 key 是非响应式变量，
   * 只有 busy 变化时才重算——而 busy 现在在"取 key 之前"就置 true（防双击），
   * 计算属性会先读到空 key 且不再重算，取消按钮就永远不出现（2026-11-29 验收实测）。
   */
  const activeCancelKey = ref('')
  let cancelRequested = false

  const model = computed(() => config.value?.imageModel || '')
  const configured = computed(() => Boolean(
    config.value?.hasImageKey && config.value?.imageEndpoint && config.value?.resolvedImageEndpoint && config.value?.imageModel
  ))

  function id(prefix: string): string {
    seq += 1
    return `${prefix}-${Date.now()}-${seq}`
  }
  function say(text: string, isError = false): void {
    notice.value = text
    noticeIsError.value = isError
  }

  function startElapsed(): void {
    stopElapsed()
    const startedAt = Date.now()
    elapsedSeconds.value = 0
    elapsedTimer = setInterval(() => {
      elapsedSeconds.value = Math.max(0, Math.floor((Date.now() - startedAt) / 1000))
    }, 250)
  }
  function stopElapsed(): void {
    if (elapsedTimer) clearInterval(elapsedTimer)
    elapsedTimer = null
  }

  function serializeSession(): StoredSession {
    return {
      v: 1,
      savedAt: Date.now(),
      messages: messages.value.slice(-HISTORY_MAX_MESSAGES).map(message => ({
        id: message.id,
        role: message.role,
        text: message.text,
        at: message.at,
        ...(message.prompt ? { prompt: message.prompt.slice(0, HISTORY_PROMPT_MAX) } : {}),
        ...(message.params ? { params: message.params } : {}),
        ...(message.canceled ? { canceled: true } : {}),
        ...(message.error ? { error: message.error } : {}),
        ...(message.errorCode ? { errorCode: message.errorCode } : {}),
        ...(referenceCountOf(message) ? { referenceCount: referenceCountOf(message) } : {}),
        ...(message.images?.length
          ? { images: message.images.map(image => ({ assetId: image.assetId, model: image.model, elapsedMs: image.elapsedMs })) }
          : {})
      }))
    }
  }

  /** 写盘失败不打扰用户：会话缓存是锦上添花，不能让它拖垮生成流程 */
  async function persistSession(): Promise<void> {
    try {
      // 必须转纯 JSON：messages 是 Vue 响应式代理，IPC 的结构化克隆会直接报
      // "An object could not be cloned."
      const payload = JSON.parse(JSON.stringify(serializeSession()))
      await window.shopilot.settings.set(CHAT_IMAGE_HISTORY_KEY, payload)
    } catch (error) {
      console.warn('[chat-image] 会话缓存写入失败', error)
    }
  }

  function schedulePersist(): void {
    if (persistTimer) clearTimeout(persistTimer)
    persistTimer = setTimeout(() => { persistTimer = null; void persistSession() }, 500)
  }

  /** 草稿只存输入文本与参数；参考图是 base64，不进设置（会瞬间顶满 64KB 配额） */
  async function persistDraft(): Promise<void> {
    try {
      const payload: StoredDraft = {
        v: 1,
        savedAt: Date.now(),
        draft: draft.value.slice(0, HISTORY_PROMPT_MAX),
        ratio: ratio.value,
        count: clampChatImageCount(imageCount.value)
      }
      await window.shopilot.settings.set(CHAT_IMAGE_DRAFT_KEY, JSON.parse(JSON.stringify(payload)))
    } catch (error) {
      console.warn('[chat-image] 草稿写入失败', error)
    }
  }

  function scheduleDraftPersist(): void {
    if (!draftLoaded) return
    if (draftTimer) clearTimeout(draftTimer)
    draftTimer = setTimeout(() => { draftTimer = null; void persistDraft() }, 400)
  }

  /** 启动时恢复未发送草稿；没有就安静跳过 */
  async function restoreDraft(): Promise<void> {
    if (draftLoaded) return
    draftLoaded = true
    try {
      const result = await window.shopilot.settings.get(CHAT_IMAGE_DRAFT_KEY)
      if (!result.ok) return
      const stored = result.data?.value as StoredDraft | null | undefined
      if (!stored || stored.v !== 1) return
      if (typeof stored.draft === 'string' && stored.draft.trim() && !draft.value) draft.value = stored.draft.slice(0, HISTORY_PROMPT_MAX)
      if (stored.ratio) ratio.value = stored.ratio
      if (stored.count) imageCount.value = clampChatImageCount(stored.count)
    } catch {
      /* 草稿读失败按"没有草稿"处理 */
    }
  }

  async function hydrateHistoryImages(list: ChatImageMessage[]): Promise<void> {
    const queue = list.flatMap(message => (message.images || []).filter(image => image.assetId && !image.url))
    if (!queue.length) return
    const worker = async (): Promise<void> => {
      for (let image = queue.shift(); image; image = queue.shift()) {
        try {
          const result = await window.shopilot.assets.read(String(image.assetId))
          if (!result.ok) throw new Error(result.error.message)
          image.url = String((result.data as { dataUrl?: string } | undefined)?.dataUrl || '')
          if (!image.url) throw new Error('空的图片数据')
        } catch {
          image.assetMissing = true
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(4, queue.length) }, worker))
  }

  async function restoreSession(): Promise<void> {
    if (historyLoaded || messages.value.length) return
    historyLoaded = true
    try {
      const result = await window.shopilot.settings.get(CHAT_IMAGE_HISTORY_KEY)
      if (!result.ok) return
      const stored = result.data?.value as StoredSession | null | undefined
      if (!stored || stored.v !== 1 || !Array.isArray(stored.messages) || !stored.messages.length) return
      messages.value = stored.messages.map(message => ({
        id: String(message.id || id('restored')),
        role: message.role === 'user' ? 'user' : 'assistant',
        text: String(message.text || ''),
        at: Number(message.at) || Date.now(),
        ...(message.prompt ? { prompt: String(message.prompt) } : {}),
        ...(message.params ? { params: message.params } : {}),
        ...(message.canceled ? { canceled: true } : {}),
        ...(message.error ? { error: String(message.error) } : {}),
        ...(message.errorCode ? { errorCode: String(message.errorCode) } : {}),
        ...(Number(message.referenceCount) > 0 ? { referenceCount: Number(message.referenceCount) } : {}),
        images: (message.images || []).map(image => ({
          url: '',
          model: String(image.model || '—'),
          elapsedMs: Number(image.elapsedMs || 0),
          assetId: image.assetId,
          assetMissing: !image.assetId
        }))
      }))
      say(`已恢复上次会话（${messages.value.length} 条）；原图从素材库读回`)
      void hydrateHistoryImages(messages.value)
    } catch { /* 历史读失败按"没有历史"处理，不阻断新建 */ }
  }

  async function reloadConfig(): Promise<void> {
    configLoading.value = true
    configError.value = ''
    try {
      const result = await window.shopilot.ai.imageConfigGet()
      if (!result.ok) throw new Error(result.error.message)
      config.value = (result.data || null) as ImageConfigView | null
    } catch (error) {
      config.value = null
      configError.value = `读取生图配置失败：${error instanceof Error ? error.message : String(error)}`
    } finally {
      configLoading.value = false
    }
  }

  /** 添加一张参考图；返回空串表示成功，否则是要上屏的原因 */
  function addReference(attachment: ChatImageAttachment): string {
    if (attachment.dataUrl && references.value.some(item => item.dataUrl === attachment.dataUrl)) return ''
    if (references.value.length >= CHAT_IMAGE_MAX_REFERENCES) {
      return `最多引用 ${CHAT_IMAGE_MAX_REFERENCES} 张参考图`
    }
    references.value = [...references.value, { ...attachment, id: attachment.id || id('ref') }]
    return ''
  }

  function removeReference(referenceId: string): void {
    references.value = references.value.filter(item => item.id !== referenceId)
  }

  function clearReferences(): void {
    references.value = []
  }

  /** 把某张结果设为下一轮参考图（替换当前引用，避免无意叠加） */
  function setResultAsReference(result: ChatImageResult, at = Date.now()): void {
    if (!result.url) {
      say('这张结果图已不可用，无法作为参考图', true)
      return
    }
    references.value = [{
      id: id('ref'),
      name: `对话结果-${new Date(at).toLocaleTimeString('zh-CN', { hour12: false }).replace(/:/g, '')}.png`,
      dataUrl: result.url
    }]
  }

  function reset(): void {
    if (busy.value) return
    messages.value = []
    if (persistTimer) { clearTimeout(persistTimer); persistTimer = null }
    void persistSession()
    draft.value = ''
    references.value = []
    notice.value = ''
    noticeIsError.value = false
    scheduleDraftPersist()
  }

  /**
   * 把这一轮生成的图片全部写进素材库。
   * 不 await 阻塞出图；逐张报错；去重交给主进程 sha256。
   */
  async function persistGeneratedImages(images: ChatImageResult[], shortfall: string): Promise<void> {
    let saved = 0
    let duplicated = 0
    const failures: string[] = []
    for (const [index, image] of images.entries()) {
      if (image.assetId) { saved += 1; continue }
      try {
        const result = await window.shopilot.assets.addDataUrl({
          dataUrl: image.url,
          name: chatImageAssetName(index + 1),
          tags: ['AI生成'],
          source: 'chat-image'
        })
        if (!result.ok) throw new Error(result.error.message)
        const item = result.data?.item as { id?: string } | undefined
        image.assetId = String(item?.id || '')
        if (result.data?.duplicate) duplicated += 1
        else saved += 1
        image.assetError = ''
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        image.assetError = message
        if (!failures.includes(message)) failures.push(message)
      }
    }
    const parts: string[] = []
    if (saved) parts.push(`已存入素材库 ${saved} 张`)
    if (duplicated) parts.push(`其中 ${duplicated} 张库里已有`)
    if (failures.length) parts.push(`有 ${images.length - saved - duplicated} 张没能存入素材库：${failures.join('；')}`)
    if (shortfall) parts.push(shortfall)
    if (parts.length) say(parts.join('；'), failures.length > 0)
  }

  /**
   * 一次生成（文本与参数都从入参来，send() 只是薄包装）。
   * 失败重试与成功结果「重新生成」共用同一条路径，按原参数重发。
   */
  async function submit(rawText: string, options: ChatImageSubmitOptions = {}): Promise<void> {
    const text = String(rawText || '').trim()
    if (!text || busy.value) return
    notice.value = ''
    noticeIsError.value = false
    // 先占位再 await：入口检查与下方 busy=true 之间隔着两次网络/IPC 往返，
    // 快速双击或回车会重复通过检查，发两次付费生图（2026-11-29 审查）。
    busy.value = true
    await reloadConfig()
    if (!configured.value) {
      configError.value = '生图接口未配置或凭据不完整，请点右上角「模型设置」补齐后再试。'
      busy.value = false
      return
    }

    const requestedRatio = options.ratio || ratio.value
    const attachments = options.references !== undefined ? options.references : references.value
    const requested = clampChatImageCount(options.count ?? imageCount.value)
    const requestedModel = model.value
    const retrying = Boolean(options.replaceMessageId)
    const sourceImages: Array<{ name: string; mimeType: string; b64Json: string }> = []
    for (const [index, attachment] of attachments.entries()) {
      const source = chatImageSourceFromDataUrl(attachment.dataUrl, attachment.name)
      if (!source) {
        say(`第 ${index + 1} 张参考图数据无效，请重新上传`, true)
        busy.value = false
        return
      }
      sourceImages.push(source)
    }

    if (retrying) {
      messages.value = messages.value.filter(message => message.id !== options.replaceMessageId)
    } else {
      messages.value.push({
        id: id('user'),
        role: 'user',
        text,
        at: Date.now(),
        references: attachments.map(item => ({ ...item })),
        referenceCount: attachments.length
      })
      draft.value = ''
      references.value = []
      scheduleDraftPersist()
    }

    busy.value = true
    phase.value = retrying ? '正在重试…' : '正在生成图片…'
    activePrompt.value = text
    startElapsed()
    const cancelKey = `ci-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
    activeCancelKey.value = cancelKey
    cancelRequested = false
    try {
      const result = await window.shopilot.ai.generateImage({
        prompt: buildChatImagePrompt(text, sourceImages.length > 0, requestedRatio),
        size: chatImageRequestSize(requestedRatio),
        n: requested,
        confirmed: true,
        cancelKey,
        ...(sourceImages.length ? { sourceImages } : {})
      })
      if (!result.ok) {
        const code = String((result.error as { code?: string } | undefined)?.code || '')
        if (cancelRequested || code === 'AI_CANCELLED') {
          messages.value.push({
            id: id('assistant'),
            role: 'assistant',
            text: '',
            at: Date.now(),
            prompt: text,
            references: attachments.map(item => ({ ...item })),
            referenceCount: attachments.length,
            params: {
              model: String(requestedModel || '—'),
              ratio: requestedRatio,
              ratioLabel: chatImageRatioLabel(requestedRatio),
              count: requested
            },
            canceled: true
          })
          schedulePersist()
          say('已取消生成，可点「按原参数重试」再来一次')
          return
        }
        const error = new Error(result.error.message) as Error & { code?: string }
        error.code = code || 'AI_REQUEST_FAILED'
        throw error
      }
      const data = (result.data || {}) as GenerateImageResponse
      const images = (Array.isArray(data.images) ? data.images : [])
        .map(item => item?.b64Json ? `data:${item.mimeType || 'image/png'};base64,${item.b64Json}` : String(item?.url || ''))
        .filter(Boolean)
      if (!images.length) throw new Error('接口没有返回可预览的图片')
      const results: ChatImageResult[] = images.map(url => ({
        url,
        model: String(data.model || requestedModel || '—'),
        elapsedMs: Number(data.elapsedMs || 0)
      }))
      messages.value.push({
        id: id('assistant'),
        role: 'assistant',
        text: '',
        at: Date.now(),
        prompt: text,
        references: attachments.map(item => ({ ...item })),
        referenceCount: attachments.length,
        params: {
          model: String(data.model || requestedModel || '—'),
          ratio: requestedRatio,
          ratioLabel: chatImageRatioLabel(requestedRatio),
          count: requested
        },
        images: results
      })
      const shortfall = images.length < requested ? `请求 ${requested} 张，接口实际返回 ${images.length} 张` : ''
      schedulePersist()
      void persistGeneratedImages(results, shortfall).then(() => schedulePersist())
    } catch (error) {
      const code = errorCodeOf(error)
      messages.value.push({
        id: id('assistant'),
        role: 'assistant',
        text: '',
        at: Date.now(),
        prompt: text,
        references: attachments.map(item => ({ ...item })),
        referenceCount: attachments.length,
        params: {
          model: String(requestedModel || '—'),
          ratio: requestedRatio,
          ratioLabel: chatImageRatioLabel(requestedRatio),
          count: requested
        },
        error: error instanceof Error ? error.message : String(error),
        errorCode: code || 'AI_REQUEST_FAILED'
      })
      schedulePersist()
    } finally {
      if (activeCancelKey.value === cancelKey) activeCancelKey.value = ''
      busy.value = false
      phase.value = ''
      activePrompt.value = ''
      stopElapsed()
    }
  }

  async function cancel(): Promise<void> {
    const key = activeCancelKey.value
    if (!busy.value || !key) return
    cancelRequested = true
    phase.value = '正在取消…'
    try {
      await window.shopilot.ai.cancelImage(key)
    } catch {
      /* 请求恰好已结束：走正常收尾 */
    }
  }

  const cancelable = computed(() => busy.value && Boolean(activeCancelKey.value))

  async function send(): Promise<void> {
    await submit(draft.value)
  }

  /** 按那条消息记录的提示词与参数重发（失败重试 / 成功结果重新生成共用） */
  async function retry(messageId: string): Promise<void> {
    const target = messages.value.find(message => message.id === messageId)
    if (!target || busy.value) return
    const text = String(target.prompt || (target.role === 'user' ? target.text : '') || '').trim()
    if (!text) {
      say('这条消息没有记录提示词，无法重试；请重新描述一次', true)
      return
    }
    /**
     * 会话持久化不存参考图（base64 太大）。恢复后点「按原参数重试」若静默按纯文字重发，
     * 出来的图与用户当初参考的商品无关、还会产生费用。缺参考图时明确要求重新添加。
     */
    if ((target.referenceCount || 0) > 0 && !(target.references?.length)) {
      say('这条记录的参考图没有被保存（会话只持久化文字与参数）。请重新添加参考图后再试，避免生成与原图无关的结果。', true)
      return
    }
    await submit(text, {
      ratio: target.params?.ratio,
      count: target.params?.count,
      references: target.references ?? [],
      replaceMessageId: messageId
    })
  }

  async function saveImage(url: string, index: number): Promise<void> {
    const match = /^data:(image\/[a-z0-9.+-]+);base64,([\s\S]+)$/i.exec(url)
    if (!match) { say('这张图没有可保存的 base64 数据', true); return }
    try {
      const result = await window.shopilot.ai.saveImage({
        b64Json: match[2],
        mimeType: match[1].toLowerCase(),
        suggestedName: chatImageSaveName(index)
      })
      if (!result.ok) throw new Error(result.error.message)
      if (result.data?.canceled) { say('已取消保存'); return }
      say(`已保存：${String(result.data?.path || '')}`)
    } catch (error) {
      say(`保存失败：${error instanceof Error ? error.message : String(error)}`, true)
    }
  }

  /** 复制提示词：点击手势内同步调用，失败就如实提示 */
  async function copyPrompt(text: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(text)
      say('已复制提示词')
    } catch {
      say('复制失败：请手动选中文本复制', true)
    }
  }

  watch([draft, ratio, imageCount], () => scheduleDraftPersist())

  /**
   * 离开页面时把还在防抖窗口里的草稿/会话立即落盘：
   * 用户切页后组件会卸载，400–500ms 的防抖来不及写就丢了输入。
   */
  // 只在组件 setup 里挂卸载钩子；单测直接调用 composable 时没有实例，不产生 Vue 警告
  if (getCurrentInstance()) {
    onBeforeUnmount(() => {
      stopElapsed()
      if (persistTimer) { clearTimeout(persistTimer); persistTimer = null }
      if (draftTimer) { clearTimeout(draftTimer); draftTimer = null }
      if (draftLoaded) void persistDraft()
      if (messages.value.length) void persistSession()
    })
  }

  return {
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
    config,
    configLoading,
    configError,
    model,
    configured,
    reloadConfig,
    addReference,
    removeReference,
    clearReferences,
    setResultAsReference,
    reset,
    send,
    submit,
    retry,
    persistGeneratedImages,
    restoreSession,
    restoreDraft,
    cancel,
    cancelable,
    say,
    saveImage,
    copyPrompt
  }
}

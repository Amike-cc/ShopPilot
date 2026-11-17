import { computed, ref } from 'vue'
import {
  buildChatImagePrompt,
  chatImageAssetName,
  chatImageRatioLabel,
  chatImageRequestSize,
  clampChatImageCount,
  chatImageSaveName,
  chatImageSourceFromDataUrl,
  type ChatImageRatio
} from './chat-image'

/** 「对话生图」的会话状态：每条用户消息就是一次生图请求，参考图只作用于下一轮。 */
export interface ChatImageAttachment {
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

/**
 * 这一轮生成实际用的参数（2026-11-15 用户要求「模型、比例、张数在对话框显示」）。
 *
 * 存在**助手消息**上而不是用户消息上：参数是这次生成的事实，失败时也要留着，
 * 用户能直接从对话里对上"当时选的什么、为什么只出一张"。
 * `model` 取接口回报的模型（可能和服务配置不同），取不到才退回配置值。
 */
export interface ChatImageRequestParams {
  model: string
  ratio: ChatImageRatio
  /** 比例的中文标签，与下拉框同源（见 chatImageRatioLabel） */
  ratioLabel: string
  /** 本轮请求的张数（已收口到 1–4） */
  count: number
}

export interface ChatImageMessage {
  id: string
  role: 'user' | 'assistant'
  text: string
  at: number
  /** 用户这一轮附带的参考图（用于回显） */
  reference?: ChatImageAttachment | null
  /** 这一轮的生图参数（仅助手消息） */
  params?: ChatImageRequestParams
  /**
   * 产生这条结果（或这次失败）的提示词原文（仅助手消息）。
   *
   * 存在的唯一理由：失败重试要能拿回原文。此前只能靠"往上翻找上一条用户消息"，
   * 一旦中间插了别的轮次就会重试错内容。
   */
  prompt?: string
  images?: ChatImageResult[]
  error?: string
  /**
   * 用户主动取消（2026-11-17）。与 `error` 互斥：取消不是故障，不该显示成红色失败气泡，
   * 也不该被审计成失败——但要留一条消息，让"按原参数重试"有落点。
   */
  canceled?: boolean
}

/**
 * 设置键必须落在主进程的白名单前缀里（`ui.` / `update.` / `invite.` …），
 * 否则 `settings:set` 直接报"键不在白名单内"——第一版用了 `chatImage.session.v1`，
 * 于是写入被静默拒绝、重启后永远是空会话。
 */
const CHAT_IMAGE_HISTORY_KEY = 'ui.chatImage.session.v1'
/** 只保留最近这么多条：会话是"最近在做什么"的记录，不是无限归档 */
const HISTORY_MAX_MESSAGES = 24
/** 设置值上限 64KB：单条提示词截到 1000 字符，避免几轮长描述就把配额顶满 */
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
  images?: StoredImage[]
}

interface StoredSession {
  v: 1
  savedAt: number
  messages: StoredMessage[]
}

/** 一次生成的入参：失败重试时用它把"当时的选择"原样还原，而不是拿当前选择器去覆盖 */
export interface ChatImageSubmitOptions {
  ratio?: ChatImageRatio
  count?: number
  /** 重试时沿用原来的参考图（不再从下一轮引用里取） */
  reference?: ChatImageAttachment | null
  /** 重试：替换这条失败消息，而不是再追一轮 */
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

export function useChatImage() {
  const messages = ref<ChatImageMessage[]>([])
  const draft = ref('')
  const ratio = ref<ChatImageRatio>('1:1')
  const imageCount = ref(1)
  /** 下一轮要用的参考图；发送后自动清空，避免无意识地连续改同一张 */
  const reference = ref<ChatImageAttachment | null>(null)
  const busy = ref(false)
  const phase = ref('')
  const notice = ref('')
  const noticeIsError = ref(false)
  const config = ref<ImageConfigView | null>(null)
  const configLoading = ref(false)
  const configError = ref('')
  let seq = 0
  /** 会话缓存：只存提示词/参数/素材 id，图在素材库里按 id 读回（不把 base64 塞进设置） */
  let historyLoaded = false
  let persistTimer: ReturnType<typeof setTimeout> | null = null
  /** 当前在飞请求的取消键：渲染层生成、交给主进程中断 fetch（主进程的 requestId 调用方拿不到） */
  let activeCancelKey = ''
  /** 用户点了取消：主进程可能已经先返回，用它把"取消"和"真的失败"分开 */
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

  /**
   * 会话历史（2026-11-17 优化）。
   *
   * 之前关掉页面这一整段对话就没了——图虽然进了素材库，但"哪句提示词、什么比例、几轮改出来的"
   * 全丢。这里只存**轻量索引**：提示词 / 参数 / 素材 id，图按 id 从素材库读回，
   * 不把 base64 写进设置（几十兆塞进 app_settings 是灾难）。
   */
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
        ...(message.images?.length
          ? { images: message.images.map(image => ({ assetId: image.assetId, model: image.model, elapsedMs: image.elapsedMs })) }
          : {})
      }))
    }
  }

  /** 写盘失败不打扰用户：会话缓存是锦上添花，不能让它拖垮生成流程 */
  async function persistSession(): Promise<void> {
    try {
      // 必须转成纯 JSON 再发：messages 是 Vue 响应式代理，IPC 的结构化克隆会直接报
      // "An object could not be cloned."（这条踩过——日志里只看到空 catch，什么都没有）
      const payload = JSON.parse(JSON.stringify(serializeSession()))
      await window.shopilot.settings.set(CHAT_IMAGE_HISTORY_KEY, payload)
    } catch (error) {
      // 不打断用户，但不能装没事：空 catch 让"键不在白名单"这种错误藏了整整一轮
      console.warn('[chat-image] 会话缓存写入失败', error)
    }
  }

  /** 合并短时间内的多次变更（一次生成会连续改 messages 与 assetId） */
  function schedulePersist(): void {
    if (persistTimer) clearTimeout(persistTimer)
    persistTimer = setTimeout(() => { persistTimer = null; void persistSession() }, 500)
  }

  /** 按素材 id 把原图读回来；并发 4，失败标 assetMissing（素材被删） */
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

  /** 启动时恢复上次会话；没有历史就安静地什么都不做 */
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

  function setReference(attachment: ChatImageAttachment | null): void {
    reference.value = attachment
    if (attachment) say(`已引用「${attachment.name}」，下一条消息会基于它修改`)
  }

  function clearReference(): void {
    reference.value = null
  }

  function reset(): void {
    if (busy.value) return
    messages.value = []
    if (persistTimer) { clearTimeout(persistTimer); persistTimer = null }
    void persistSession()
    draft.value = ''
    reference.value = null
    notice.value = ''
    noticeIsError.value = false
  }

  /**
   * 把这一轮生成的图片**全部**写进素材库（2026-11-17 用户要求"生成的所有图片都要放在素材库"）。
   *
   * 三个判断：
   * · 不 await：图先上屏，入库逐张后台做——4 张图串行写盘要 1–3 秒，不能把"生成中"拖长；
   * · 逐张报错：素材库满（`ASSET_LIBRARY_FULL`）时**不能**整轮静默丢，那张标 `assetError` 留重试按钮，
   *   其余成功的照常标记；
   * · 去重交给主进程（sha256）：接口重复返回同一张时不会把库塞满，值当"库里已有"。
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
   * 一次生成（重构 2026-11-16）。
   *
   * 之前 `send()` 把"读输入框 / 读选择器 / 清引用 / 发请求"全揉在一起，导致两件事做不到：
   *   · 失败重试——拿不回"当时用的提示词和参数"，只能让用户重敲；
   *   · 参数回放——重试必须按**原来的**比例/张数，而不是当前选择器。
   * 现在文本与参数都从入参来，`send()` 只是它的一个薄包装。
   */
  async function submit(rawText: string, options: ChatImageSubmitOptions = {}): Promise<void> {
    const text = String(rawText || '').trim()
    if (!text || busy.value) return
    notice.value = ''
    noticeIsError.value = false
    await reloadConfig()
    if (!configured.value) {
      configError.value = '生图接口未配置或凭据不完整，请点右上角「模型设置」补齐后再试。'
      return
    }

    const requestedRatio = options.ratio || ratio.value
    const attachment = options.reference !== undefined ? options.reference : reference.value
    const source = attachment ? chatImageSourceFromDataUrl(attachment.dataUrl, attachment.name) : null
    const requested = clampChatImageCount(options.count ?? imageCount.value)
    const requestedModel = model.value
    const retrying = Boolean(options.replaceMessageId)

    if (retrying) {
      // 重试：把失败的那条原位替换掉，不重复追加用户消息（否则对话里会出现两遍同样的话）
      messages.value = messages.value.filter(message => message.id !== options.replaceMessageId)
    } else {
      messages.value.push({
        id: id('user'),
        role: 'user',
        text,
        at: Date.now(),
        reference: attachment
      })
      draft.value = ''
      reference.value = null
    }

    busy.value = true
    phase.value = retrying ? '正在重试…' : '正在生成图片…'
    // 每次请求一个取消键；重试也要重新生成，复用旧键会取消到别人的请求
    const cancelKey = `ci-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
    activeCancelKey = cancelKey
    cancelRequested = false
    try {
      const result = await window.shopilot.ai.generateImage({
        prompt: buildChatImagePrompt(text, Boolean(source)),
        size: chatImageRequestSize(requestedRatio),
        n: requested,
        confirmed: true,
        cancelKey,
        ...(source ? { sourceImages: [source] } : {})
      })
      if (!result.ok) {
        // 用户取消：主进程回 AI_CANCELLED；本地也可能拿到别的码（请求恰好先失败），
        // 以"点过取消"为准，避免把取消说成失败让用户去查配置
        const code = String((result.error as { code?: string } | undefined)?.code || '')
        if (cancelRequested || code === 'AI_CANCELLED') {
          messages.value.push({
            id: id('assistant'),
            role: 'assistant',
            text: '',
            at: Date.now(),
            prompt: text,
            reference: attachment,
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
        throw new Error(result.error.message)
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
        reference: attachment,
        params: {
          model: String(data.model || requestedModel || '—'),
          ratio: requestedRatio,
          ratioLabel: chatImageRatioLabel(requestedRatio),
          count: requested
        },
        images: results
      })
      const shortfall = images.length < requested ? `请求 ${requested} 张，接口实际返回 ${images.length} 张` : ''
      // 生成即入库（2026-11-17 用户要求）：不 await，图先上屏，入库在后台逐张完成
      schedulePersist()
      void persistGeneratedImages(results, shortfall).then(() => schedulePersist())
    } catch (error) {
      messages.value.push({
        id: id('assistant'),
        role: 'assistant',
        text: '',
        at: Date.now(),
        prompt: text,
        reference: attachment,
        // 失败时也留下参数：用户能看出"是 2 张都没出来，还是比例选错了"，也是重试的依据
        params: {
          model: String(requestedModel || '—'),
          ratio: requestedRatio,
          ratioLabel: chatImageRatioLabel(requestedRatio),
          count: requested
        },
        error: error instanceof Error ? error.message : String(error)
      })
      schedulePersist()
    } finally {
      if (activeCancelKey === cancelKey) activeCancelKey = ''
      busy.value = false
      phase.value = ''
    }
  }

  /**
   * 取消正在进行的生图（2026-11-17）。
   *
   * 判断：渲染层只负责"告诉主进程停"，真正中断 fetch 在主进程。这里不立刻把 busy 置 false——
   * 请求收尾（成功/取消/失败）会走同一条 finally，提前放开会让用户看到"空窗"时又点一次发送。
   */
  async function cancel(): Promise<void> {
    const key = activeCancelKey
    if (!busy.value || !key) return
    cancelRequested = true
    phase.value = '正在取消…'
    try {
      await window.shopilot.ai.cancelImage(key)
    } catch {
      // 主进程已经结束这次请求：走正常收尾即可，不额外打扰
    }
  }

  /** 当前能否取消（UI 用它决定按钮是否可点） */
  const cancelable = computed(() => busy.value && Boolean(activeCancelKey))

  /** 发送输入框里的内容（读取当前选择器） */
  async function send(): Promise<void> {
    await submit(draft.value)
  }

  /**
   * 失败重试：按那条消息记录的提示词与参数重发。
   * 没有记录提示词（理论上不会有）时如实提示，不猜一条去发。
   */
  async function retry(messageId: string): Promise<void> {
    const failed = messages.value.find(message => message.id === messageId)
    if (!failed || busy.value) return
    const text = String(failed.prompt || '').trim()
    if (!text) {
      say('这条消息没有记录提示词，无法重试；请重新描述一次', true)
      return
    }
    await submit(text, {
      ratio: failed.params?.ratio,
      count: failed.params?.count,
      reference: failed.reference ?? null,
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

  return {
    messages,
    draft,
    ratio,
    imageCount,
    reference,
    busy,
    phase,
    notice,
    noticeIsError,
    config,
    configLoading,
    configError,
    model,
    configured,
    reloadConfig,
    setReference,
    clearReference,
    reset,
    send,
    submit,
    retry,
    persistGeneratedImages,
    restoreSession,
    cancel,
    cancelable,
    say,
    saveImage
  }
}

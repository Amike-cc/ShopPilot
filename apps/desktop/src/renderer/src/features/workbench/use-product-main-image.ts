import { computed, onBeforeUnmount, ref } from 'vue'
import {
  PRODUCT_MAIN_MAX_RESULTS,
  PRODUCT_MAIN_MAX_SOURCES,
  PRODUCT_MAIN_SESSION_MAX_RESULTS,
  buildProductMainImagePrompt,
  clampProductMainCount,
  productMainAssetName,
  productMainFileError,
  productMainGoalLabel,
  productMainRatioLabel,
  productMainRequestSize,
  productMainSaveName,
  productMainSourceFromDataUrl,
  productMainStyleLabel,
  type ProductMainGoalKey,
  type ProductMainRatio,
  type ProductMainStyleKey
} from './product-main-image'

/** 上传的一张商品实拍图（只活在当前页面内存里；不写进设置，避免 base64 撑爆配额） */
export interface ProductMainSource {
  id: string
  name: string
  dataUrl: string
}

export interface ProductMainResult {
  url: string
  model: string
  elapsedMs: number
  style: ProductMainStyleKey
  styleLabel: string
  goal: ProductMainGoalKey
  goalLabel: string
  ratioLabel: string
  /** 已进素材库的条目 id；生成成功即自动入库 */
  assetId?: string
  /** 入库失败原因（库满/坏图）；图仍可看、可手动重试 */
  assetError?: string
  /** 从历史恢复时原图已不在素材库（被删） */
  assetMissing?: boolean
}

/** 一次生成的快照：重试必须按当时的提示词、比例、张数、优化目标与参考图重发。 */
interface ProductMainRequest {
  prompt: string
  size: '1024x1024' | '1536x1024' | '1024x1536'
  n: number
  style: ProductMainStyleKey
  goal: ProductMainGoalKey
  ratio: ProductMainRatio
  sources: ProductMainSource[]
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

interface StoredResult {
  assetId?: string
  model?: string
  elapsedMs?: number
  style?: string
  styleLabel?: string
  goal?: string
  goalLabel?: string
  ratioLabel?: string
}

interface StoredSession {
  v: 1
  savedAt: number
  style?: string
  goal?: string
  ratio?: string
  count?: number
  productName?: string
  sellingPoints?: string
  results?: StoredResult[]
}

/**
 * 设置键必须带 `ui.` 前缀（settings:set 白名单），否则写入被静默拒绝。
 * 只存参数与素材 id，不存 base64——图在素材库，按 id 读回。
 */
const PRODUCT_MAIN_HISTORY_KEY = 'ui.productMain.session.v1'

export function useProductMainImage() {
  const productName = ref('')
  const sellingPoints = ref('')
  const style = ref<ProductMainStyleKey>('white')
  const goal = ref<ProductMainGoalKey>('balanced')
  const ratio = ref<ProductMainRatio>('1:1')
  const imageCount = ref(1)
  const sources = ref<ProductMainSource[]>([])
  const results = ref<ProductMainResult[]>([])

  const busy = ref(false)
  const phase = ref('')
  const notice = ref('')
  const noticeIsError = ref(false)
  /** 上传/参数校验错误（就地显示在上传区，不冒充"生成失败"） */
  const inputError = ref('')
  /** 生成失败原因（结果区显示，带重试） */
  const error = ref('')
  const config = ref<ImageConfigView | null>(null)
  const configLoading = ref(false)
  const configError = ref('')

  let seq = 0
  let lastRequest: ProductMainRequest | null = null
  let historyLoaded = false
  let persistTimer: ReturnType<typeof setTimeout> | null = null
  /**
   * 必须是 ref：`cancelable` 是 computed，而 busy 在"取 key 之前"就置 true（防双击）。
   * 非响应式 key 会让计算属性先读到空值且不再重算，取消按钮永远不出现（2026-11-29 验收实测）。
   */
  const activeCancelKey = ref('')
  let cancelRequested = false

  const model = computed(() => config.value?.imageModel || '')
  const configured = computed(() => Boolean(
    config.value?.hasImageKey && config.value?.imageEndpoint && config.value?.resolvedImageEndpoint && config.value?.imageModel
  ))
  const styleLabel = computed(() => productMainStyleLabel(style.value))
  const goalLabel = computed(() => productMainGoalLabel(goal.value))
  const canRetry = computed(() => Boolean(lastRequest) && !busy.value)
  const cancelable = computed(() => busy.value && Boolean(activeCancelKey.value))

  function id(prefix: string): string {
    seq += 1
    return `${prefix}-${Date.now()}-${seq}`
  }
  function say(text: string, isError = false): void {
    notice.value = text
    noticeIsError.value = isError
  }

  async function reloadConfig(): Promise<void> {
    configLoading.value = true
    configError.value = ''
    try {
      const result = await window.shopilot.ai.imageConfigGet()
      if (!result.ok) throw new Error(result.error.message)
      config.value = (result.data || null) as ImageConfigView | null
    } catch (e) {
      config.value = null
      configError.value = `读取生图配置失败：${e instanceof Error ? e.message : String(e)}`
    } finally {
      configLoading.value = false
    }
  }

  function readFileAsDataUrl(file: File): Promise<string> {
    return new Promise((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(String(reader.result || ''))
      reader.onerror = () => reject(new Error('图片读取失败'))
      reader.readAsDataURL(file)
    })
  }

  function addSource(source: { name: string; dataUrl: string }): void {
    inputError.value = ''
    if (sources.value.length >= PRODUCT_MAIN_MAX_SOURCES) {
      inputError.value = `最多上传 ${PRODUCT_MAIN_MAX_SOURCES} 张商品图，请先移除一张`
      return
    }
    sources.value.push({ id: id('src'), name: source.name, dataUrl: source.dataUrl })
  }

  /**
   * 上传商品图（点击选择与拖拽共用）。
   *
   * 逐张校验并保留成功的那几张：一次选 5 张时，第 2 张格式不对不应该让另外 4 张也白选。
   * 超出的张数明确说明"多的被忽略了"，不静默丢弃。
   */
  async function addSourceFiles(files: File[]): Promise<void> {
    inputError.value = ''
    if (!files.length) return
    const remaining = PRODUCT_MAIN_MAX_SOURCES - sources.value.length
    if (remaining <= 0) {
      inputError.value = `最多上传 ${PRODUCT_MAIN_MAX_SOURCES} 张商品图，请先移除一张`
      return
    }
    const accepted = files.slice(0, remaining)
    const ignored = files.length - accepted.length
    const failures: string[] = []
    for (const file of accepted) {
      const reason = productMainFileError(file)
      if (reason) {
        failures.push(`${file.name || '图片'}：${reason}`)
        continue
      }
      try {
        const dataUrl = await readFileAsDataUrl(file)
        addSource({ name: file.name || `商品图-${sources.value.length + 1}.png`, dataUrl })
      } catch {
        failures.push(`${file.name || '图片'}：读取失败，请重试`)
      }
    }
    if (ignored > 0) failures.push(`最多 ${PRODUCT_MAIN_MAX_SOURCES} 张，多出的 ${ignored} 张已忽略`)
    if (failures.length) inputError.value = failures.join('；')
  }

  function removeSource(sourceId: string): void {
    sources.value = sources.value.filter(item => item.id !== sourceId)
    inputError.value = ''
  }

  function clearSources(): void {
    sources.value = []
    inputError.value = ''
  }

  /** 把某张生成结果作为下一轮的商品参考图（想继续调背景/风格时用）。 */
  function useResultAsSource(result: ProductMainResult): void {
    if (!result.url) {
      say('这张结果图已不可用，无法作为参考图', true)
      return
    }
    sources.value = [{
      id: id('src'),
      name: `商品主图-${new Date().toLocaleTimeString('zh-CN', { hour12: false }).replace(/:/g, '')}.png`,
      dataUrl: result.url
    }]
    inputError.value = ''
    say('已把这张结果设为商品参考图，可调整风格或卖点后重新生成')
  }

  function reset(): void {
    if (busy.value) return
    results.value = []
    sources.value = []
    error.value = ''
    inputError.value = ''
    notice.value = ''
    noticeIsError.value = false
    lastRequest = null
    if (persistTimer) { clearTimeout(persistTimer); persistTimer = null }
    void persistSession()
  }

  /** 只清结果、保留上传图与参数：多轮 A/B 做完后重新开始，不用重传商品图。 */
  function clearResults(): void {
    if (busy.value) return
    results.value = []
    error.value = ''
    lastRequest = null
    if (persistTimer) { clearTimeout(persistTimer); persistTimer = null }
    void persistSession()
  }

  function serializeSession(): StoredSession {
    return {
      v: 1,
      savedAt: Date.now(),
      style: style.value,
      goal: goal.value,
      ratio: ratio.value,
      count: imageCount.value,
      productName: productName.value.slice(0, 60),
      sellingPoints: sellingPoints.value.slice(0, 300),
      results: results.value.slice(-PRODUCT_MAIN_SESSION_MAX_RESULTS).map(result => ({
        assetId: result.assetId,
        model: result.model,
        elapsedMs: result.elapsedMs,
        style: result.style,
        styleLabel: result.styleLabel,
        goal: result.goal,
        goalLabel: result.goalLabel,
        ratioLabel: result.ratioLabel
      }))
    }
  }

  async function persistSession(): Promise<void> {
    try {
      // 必须转纯 JSON：Vue 响应式代理过不了 IPC 的结构化克隆
      const payload = JSON.parse(JSON.stringify(serializeSession()))
      await window.shopilot.settings.set(PRODUCT_MAIN_HISTORY_KEY, payload)
    } catch (e) {
      console.warn('[product-main] 会话缓存写入失败', e)
    }
  }

  function schedulePersist(): void {
    if (persistTimer) clearTimeout(persistTimer)
    persistTimer = setTimeout(() => { persistTimer = null; void persistSession() }, 500)
  }

  /** 启动时恢复上次结果：只回填参数与素材 id，原图按 id 从素材库读回。 */
  async function restoreSession(): Promise<void> {
    if (historyLoaded || results.value.length) return
    historyLoaded = true
    try {
      const result = await window.shopilot.settings.get(PRODUCT_MAIN_HISTORY_KEY)
      if (!result.ok) return
      const stored = result.data?.value as StoredSession | null | undefined
      if (!stored || stored.v !== 1 || !Array.isArray(stored.results) || !stored.results.length) return
      if (stored.style) style.value = stored.style as ProductMainStyleKey
      if (stored.goal) goal.value = stored.goal as ProductMainGoalKey
      if (stored.ratio) ratio.value = stored.ratio as ProductMainRatio
      if (stored.count) imageCount.value = clampProductMainCount(stored.count)
      if (stored.productName) productName.value = String(stored.productName).slice(0, 60)
      if (stored.sellingPoints) sellingPoints.value = String(stored.sellingPoints).slice(0, 300)
      results.value = stored.results.slice(-PRODUCT_MAIN_MAX_RESULTS).map(item => ({
        url: '',
        model: String(item.model || '—'),
        elapsedMs: Number(item.elapsedMs || 0),
        style: (item.style || style.value) as ProductMainStyleKey,
        styleLabel: String(item.styleLabel || productMainStyleLabel(item.style || style.value)),
        goal: (item.goal || goal.value) as ProductMainGoalKey,
        goalLabel: String(item.goalLabel || productMainGoalLabel(item.goal || goal.value)),
        ratioLabel: String(item.ratioLabel || productMainRatioLabel(stored.ratio)),
        assetId: item.assetId,
        assetMissing: !item.assetId
      }))
      say(`已恢复上次生成的 ${results.value.length} 张主图（原图从素材库读回）`)
      void hydrateResults(results.value)
      // 只恢复展示，不把旧请求当成"可重试"（参考图没有持久化）
      lastRequest = null
    } catch {
      /* 历史读失败按"没有历史"处理，不阻断新生成 */
    }
  }

  /** 按素材 id 并发读回原图，失败标 assetMissing（素材被删），不显示破图。 */
  async function hydrateResults(list: ProductMainResult[]): Promise<void> {
    const queue = list.filter(item => item.assetId && !item.url)
    if (!queue.length) return
    const worker = async (): Promise<void> => {
      for (let item = queue.shift(); item; item = queue.shift()) {
        try {
          const result = await window.shopilot.assets.read(String(item.assetId))
          if (!result.ok) throw new Error(result.error.message)
          item.url = String((result.data as { dataUrl?: string } | undefined)?.dataUrl || '')
          if (!item.url) throw new Error('空的图片数据')
        } catch {
          item.assetMissing = true
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(4, queue.length) }, worker))
  }

  /**
   * 生成成功即全部写进素材库（与对话生图同一口径：图先上屏，入库后台逐张做）。
   * 素材名带风格与序号，标签带「商品主图」，来源单独记 `product-main` 便于筛选。
   */
  async function persistResults(images: ProductMainResult[], shortfall = ''): Promise<void> {
    let saved = 0
    let duplicated = 0
    const failures: string[] = []
    for (const [index, image] of images.entries()) {
      if (image.assetId) { saved += 1; continue }
      try {
        const result = await window.shopilot.assets.addDataUrl({
          dataUrl: image.url,
          name: productMainAssetName(index + 1, image.style, image.goal),
          tags: ['AI生成', '商品主图', image.styleLabel, image.goalLabel],
          source: 'product-main'
        })
        if (!result.ok) throw new Error(result.error.message)
        const item = result.data?.item as { id?: string } | undefined
        image.assetId = String(item?.id || '')
        if (result.data?.duplicate) duplicated += 1
        else saved += 1
        image.assetError = ''
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e)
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

  function toSourceImages(request: ProductMainRequest): Array<{ name: string; mimeType: string; b64Json: string }> | null {
    const out: Array<{ name: string; mimeType: string; b64Json: string }> = []
    for (const [index, source] of request.sources.entries()) {
      const parsed = productMainSourceFromDataUrl(source.dataUrl, source.name)
      if (!parsed) {
        inputError.value = `第 ${index + 1} 张商品图数据无效，请重新上传`
        return null
      }
      out.push(parsed)
    }
    return out
  }

  /**
   * 生成商品主图。
   *
   * 与文生图不同，这里**必须**有商品实拍图：没有参考图就只是"画一张商品图"，
   * 出来的东西和用户自己的商品无关，不能当主图用。校验失败只提示，不发请求、不花钱。
   */
  async function generate(): Promise<void> {
    if (busy.value) return
    error.value = ''
    notice.value = ''
    noticeIsError.value = false
    inputError.value = ''
    if (!sources.value.length) {
      inputError.value = '请先上传至少 1 张商品实拍图'
      return
    }
    // 从入口检查到 runGeneration 内部 busy=true 之间隔着 reloadConfig 的异步窗口：
    // 快速双击/回车会在这里再次通过 busy 检查，发两次付费请求。先占位，失败路径复位。
    busy.value = true
    await reloadConfig()
    if (!configured.value) {
      configError.value = '生图接口未配置或凭据不完整，请点右上角「模型设置」补齐后再试。'
      busy.value = false
      return
    }

    const request: ProductMainRequest = {
      prompt: buildProductMainImagePrompt({
        style: style.value,
        goal: goal.value,
        productName: productName.value,
        sellingPoints: sellingPoints.value
      }),
      size: productMainRequestSize(ratio.value),
      n: clampProductMainCount(imageCount.value),
      style: style.value,
      goal: goal.value,
      ratio: ratio.value,
      sources: sources.value.slice()
    }
    const sourceImages = toSourceImages(request)
    if (!sourceImages) { busy.value = false; return }
    await runGeneration(request, sourceImages, '正在生成商品主图…')
  }

  /**
   * 真正发请求并落地结果（生成与重试共用）。
   *
   * 抽出来的原因：两条路径此前各写一份"发请求 → 解析 → 入库"，任何一处改漏都会出现
   * "重试没入库/取消文案不一致"这类只在失败时暴露的差异。
   */
  async function runGeneration(
    request: ProductMainRequest,
    sourceImages: Array<{ name: string; mimeType: string; b64Json: string }>,
    phaseText: string
  ): Promise<void> {
    lastRequest = request
    busy.value = true
    phase.value = phaseText
    const cancelKey = `pm-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
    activeCancelKey.value = cancelKey
    cancelRequested = false
    try {
      const result = await window.shopilot.ai.generateImage({
        prompt: request.prompt,
        size: request.size,
        n: request.n,
        confirmed: true,
        cancelKey,
        sourceImages
      })
      if (!result.ok) {
        const code = String((result.error as { code?: string } | undefined)?.code || '')
        if (cancelRequested || code === 'AI_CANCELLED') {
          say('已取消生成，可点「按原参数重试」再来一次')
          return
        }
        throw new Error(result.error.message)
      }
      const data = (result.data || {}) as GenerateImageResponse
      const urls = (Array.isArray(data.images) ? data.images : [])
        .map(item => item?.b64Json ? `data:${item.mimeType || 'image/png'};base64,${item.b64Json}` : String(item?.url || ''))
        .filter(Boolean)
      if (!urls.length) throw new Error('接口没有返回可预览的图片')
      const generated: ProductMainResult[] = urls.map(url => ({
        url,
        model: String(data.model || model.value || '—'),
        elapsedMs: Number(data.elapsedMs || 0),
        style: request.style,
        styleLabel: productMainStyleLabel(request.style),
        goal: request.goal,
        goalLabel: productMainGoalLabel(request.goal),
        ratioLabel: productMainRatioLabel(request.ratio)
      }))
      // 多轮结果累积（最多 8 张）：点击率/转化率是两组不同的方案时，要能在同一屏里对比
      results.value = [...results.value, ...generated].slice(-PRODUCT_MAIN_MAX_RESULTS)
      const shortfall = urls.length < request.n ? `请求 ${request.n} 张，接口实际返回 ${urls.length} 张` : ''
      // 先立即落一次索引：用户生成完马上关掉页面时，这一组参数与结果不能因为 500ms 防抖而丢
      void persistSession()
      schedulePersist()
      // 素材 id 落库后再立即写一次索引：只靠 500ms 防抖时，用户生成完马上重载会读到"没有 id"的旧索引
      void persistResults(generated, shortfall).then(() => {
        void persistSession()
        schedulePersist()
      })
    } catch (e) {
      error.value = e instanceof Error ? e.message : String(e)
      say(`生成失败：${error.value}`, true)
    } finally {
      if (activeCancelKey.value === cancelKey) activeCancelKey.value = ''
      busy.value = false
      phase.value = ''
    }
  }

  /** 按上一次的提示词与参数重试（不读当前输入框，避免重试时参数被改过）。 */
  async function retry(): Promise<void> {
    const request = lastRequest
    if (!request || busy.value) return
    const sourceImages = toSourceImages(request)
    if (!sourceImages) return
    error.value = ''
    notice.value = ''
    noticeIsError.value = false
    await runGeneration(request, sourceImages, '正在重试…')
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

  async function saveImage(url: string, index: number): Promise<void> {
    const match = /^data:(image\/[a-z0-9.+-]+);base64,([\s\S]+)$/i.exec(url)
    if (!match) { say('这张图没有可保存的 base64 数据', true); return }
    try {
      const result = await window.shopilot.ai.saveImage({
        b64Json: match[2],
        mimeType: match[1].toLowerCase(),
        suggestedName: productMainSaveName(index)
      })
      if (!result.ok) throw new Error(result.error.message)
      if (result.data?.canceled) { say('已取消保存'); return }
      say(`已保存：${String(result.data?.path || '')}`)
    } catch (e) {
      say(`保存失败：${e instanceof Error ? e.message : String(e)}`, true)
    }
  }

  // 页面卸载后不要再把延迟写入触发的 IPC 打到已销毁的组件上下文上（防抖定时器要清掉）。
  onBeforeUnmount(() => {
    if (persistTimer) { clearTimeout(persistTimer); persistTimer = null }
  })

  return {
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
    config,
    configLoading,
    configError,
    model,
    configured,
    styleLabel,
    goalLabel,
    canRetry,
    cancelable,
    reloadConfig,
    addSource,
    addSourceFiles,
    removeSource,
    clearSources,
    useResultAsSource,
    reset,
    clearResults,
    generate,
    retry,
    cancel,
    persistResults,
    restoreSession,
    saveImage
  }
}

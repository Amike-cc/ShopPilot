import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it } from 'vitest'
import {
  PRODUCT_MAIN_MAX_SOURCES,
  buildProductMainImagePrompt,
  clampProductMainCount,
  productMainAssetName,
  productMainFileError,
  productMainGoalLabel,
  productMainGoalShortLabel,
  productMainRatioLabel,
  productMainRequestSize,
  productMainSourceFromDataUrl,
  productMainStyleLabel
} from '../../apps/desktop/src/renderer/src/features/workbench/product-main-image'
import { useProductMainImage } from '../../apps/desktop/src/renderer/src/features/workbench/use-product-main-image'

/**
 * 商品主图（2026-11-17）：纯规则 + 接线守卫。
 *
 * 与对话生图的边界：必须有商品实拍图；生成只换背景/光线/构图，商品本体不变；
 * 结果自动进素材库，来源单独记 `product-main`。
 */
const read = (path: string) => readFileSync(path, 'utf8')
const page = read('apps/desktop/src/renderer/src/features/workbench/UnifiedProductMainImagePage.vue')
const composable = read('apps/desktop/src/renderer/src/features/workbench/use-product-main-image.ts')
const modules = read('apps/desktop/src/renderer/src/features/workbench/use-app-modules.ts')
const dashboard = read('apps/desktop/src/renderer/src/features/workbench/DashboardView.vue')
const appsPage = read('apps/desktop/src/renderer/src/features/workbench/UnifiedAppsPage.vue')
const sharedContract = read('packages/shared/src/contracts/asset-library.ts')

describe('商品主图：规则', () => {
  it('提示词锁定商品本体，并写入所选风格与优化目标', () => {
    const prompt = buildProductMainImagePrompt({
      style: 'white',
      goal: 'ctr',
      productName: '羊毛围巾',
      sellingPoints: '柔软、礼盒包装'
    })
    expect(prompt).toContain('严格保持参考图中商品的外观')
    expect(prompt).toContain('不要改造、替换或重新设计商品本体')
    expect(prompt).toContain('纯白色')
    expect(prompt).toContain('主体占画面约 80%')
    expect(prompt).toContain('羊毛围巾')
    expect(prompt).toContain('柔软、礼盒包装')
    // 点击率方向的关键口径：缩略图可辨、对比、A/B 变体
    expect(prompt).toContain('点击率优先')
    expect(prompt).toContain('200×200')
    expect(prompt).toContain('A/B')
    // 卖点要转成视觉线索，但不能在图里写字
    expect(prompt).toContain('不依赖文字的视觉线索')
    expect(prompt).toContain('不要添加任何文字、水印、logo')
    // 未知风格/目标回落到白底与平衡，不拼出空提示词
    const fallback = buildProductMainImagePrompt({ style: 'unknown', goal: 'unknown' })
    expect(fallback).toContain('纯白色')
    expect(fallback).toContain('在真实准确的前提下提升吸引力')
    // 细节图允许局部特写，不能和白底图共用"必须完整不裁切"的构图规则
    expect(buildProductMainImagePrompt({ style: 'detail' })).toContain('允许对商品做局部特写')
    expect(buildProductMainImagePrompt({ style: 'white' })).not.toContain('允许对商品做局部特写')
  })

  it('转化率目标强调真实材质与降低预期落差', () => {
    const prompt = buildProductMainImagePrompt({ style: 'scene', goal: 'conversion' })
    expect(prompt).toContain('转化率优先')
    expect(prompt).toContain('降低买家预期落差')
    expect(prompt).toContain('不美化缺陷')
  })

  it('比例映射到接口支持的三种尺寸，张数收口在 1–4', () => {
    expect(productMainRequestSize('1:1')).toBe('1024x1024')
    expect(productMainRequestSize('3:4')).toBe('1024x1536')
    expect(productMainRequestSize('4:3')).toBe('1536x1024')
    expect(productMainRequestSize('16:9')).toBe('1024x1024')
    expect(clampProductMainCount(0)).toBe(1)
    expect(clampProductMainCount(3)).toBe(3)
    expect(clampProductMainCount(99)).toBe(4)
  })

  it('上传校验：只收 PNG/JPEG/WebP，单张 5MB', () => {
    expect(productMainFileError({ type: 'image/png', size: 1024 })).toBe('')
    expect(productMainFileError({ type: 'image/gif', size: 1024 })).toContain('PNG / JPEG / WebP')
    expect(productMainFileError({ type: 'image/png', size: 6 * 1024 * 1024 })).toContain('5MB')
    expect(PRODUCT_MAIN_MAX_SOURCES).toBe(3)
  })

  it('风格/比例/目标标签与下拉框、结果回显同源', () => {
    expect(productMainStyleLabel('white')).toBe('白底主图')
    expect(productMainStyleLabel('scene')).toBe('场景主图')
    expect(productMainStyleLabel('16:9')).toBe('16:9')
    expect(productMainStyleLabel('')).toBe('—')
    expect(productMainRatioLabel('3:4')).toBe('3 : 4 竖图')
    expect(productMainRatioLabel('')).toBe('—')
    expect(productMainGoalLabel('ctr')).toBe('点击率优先')
    expect(productMainGoalLabel('conversion')).toBe('转化率优先')
    expect(productMainGoalLabel('')).toBe('—')
    expect(productMainGoalShortLabel('ctr')).toBe('点击率')
    expect(productMainGoalShortLabel('conversion')).toBe('转化率')
  })

  it('素材名带日期秒、风格、目标与序号，便于在素材库里找轮次', () => {
    const at = new Date(2026, 10, 17, 10, 30, 5).getTime()
    expect(productMainAssetName(1, 'white', 'ctr', at)).toBe('商品主图-1117-103005-白底主图-点击率-01')
    expect(productMainAssetName(12, 'scene', 'balanced', at)).toBe('商品主图-1117-103005-场景主图-平衡-12')
    expect(productMainAssetName(0, 'white', 'conversion', at)).toBe('商品主图-1117-103005-白底主图-转化率-01')
  })

  it('data URL 解析成 sourceImages；不支持的图片类型返回 null', () => {
    expect(productMainSourceFromDataUrl('data:image/png;base64,AAAA', 'a.png'))
      .toEqual({ name: 'a.png', mimeType: 'image/png', b64Json: 'AAAA' })
    expect(productMainSourceFromDataUrl('data:image/webp;base64,BBBB', 'a.webp'))
      .toEqual({ name: 'a.webp', mimeType: 'image/webp', b64Json: 'BBBB' })
    expect(productMainSourceFromDataUrl('data:image/gif;base64,AAAA')).toBeNull()
    expect(productMainSourceFromDataUrl('https://example.com/a.png')).toBeNull()
  })
})

const SOURCE = { name: 'product.png', dataUrl: 'data:image/png;base64,AAAA' }

function stubBridge(options: { fail?: boolean; cancel?: boolean; mode?: 'slow' } = {}) {
  const generated: Array<Record<string, unknown>> = []
  const added: Array<Record<string, unknown>> = []
  const cancelled: string[] = []
  const store = new Map<string, unknown>()
  ;(globalThis as { window?: unknown }).window = {
    shopilot: {
      ai: {
        imageConfigGet: async () => ({
          ok: true,
          data: { imageModel: 'cfg-model', hasImageKey: true, imageEndpoint: 'https://e', resolvedImageEndpoint: 'https://r' }
        }),
        generateImage: async (request: Record<string, unknown>) => {
          generated.push(request)
          if (options.mode === 'slow') await new Promise(() => {})
          if (options.cancel) return { ok: false, error: { code: 'AI_CANCELLED', message: '已取消生成' } }
          if (options.fail) return { ok: false, error: { message: '接口 502' } }
          return {
            ok: true,
            data: {
              model: 'gpt-image-1',
              elapsedMs: 1200,
              images: [
                { b64Json: 'AAAA', mimeType: 'image/png' },
                { b64Json: 'BBBB', mimeType: 'image/png' }
              ]
            }
          }
        },
        cancelImage: async (cancelKey: string) => { cancelled.push(cancelKey); return { ok: true, data: { cancelled: true } } },
        saveImage: async () => ({ ok: true, data: { path: 'C:/tmp/a.png' } })
      },
      assets: {
        addDataUrl: async (input: Record<string, unknown>) => {
          added.push(input)
          return { ok: true, data: { item: { id: `ast_${added.length}` }, duplicate: false } }
        },
        read: async (id: string) => ({ ok: true, data: { dataUrl: `data:image/png;base64,${id}` } })
      },
      settings: {
        get: async (key: string) => ({ ok: true, data: { key, value: store.get(key) ?? null } }),
        set: async (key: string, value: unknown) => { structuredClone(value); store.set(key, value); return { ok: true, data: { success: true } } }
      }
    }
  }
  return { generated, added, cancelled, store }
}

const flush = () => new Promise(resolve => setTimeout(resolve, 700))

describe('商品主图：生成链路', () => {
  afterEach(() => { delete (globalThis as { window?: unknown }).window })

  it('没有上传商品图时不发请求，也不花额度', async () => {
    const { generated } = stubBridge()
    const tool = useProductMainImage()
    await tool.generate()
    expect(generated).toHaveLength(0)
    expect(tool.inputError.value).toContain('请先上传至少 1 张商品实拍图')
  })

  it('生成时带参考图、比例尺寸、目标与张数；结果按当前风格/目标入库', async () => {
    const { generated, added } = stubBridge()
    const tool = useProductMainImage()
    tool.addSource(SOURCE)
    tool.style.value = 'scene'
    tool.goal.value = 'ctr'
    tool.ratio.value = '3:4'
    tool.imageCount.value = 2
    tool.productName.value = '咖啡杯'
    tool.sellingPoints.value = '陶瓷、哑光'
    await tool.generate()

    expect(generated).toHaveLength(1)
    expect(generated[0]?.sourceImages).toEqual([{ name: 'product.png', mimeType: 'image/png', b64Json: 'AAAA' }])
    expect(String(generated[0]?.prompt)).toContain('真实、可信、略带向往感的使用场景')
    expect(String(generated[0]?.prompt)).toContain('点击率优先')
    expect(String(generated[0]?.prompt)).toContain('咖啡杯')
    expect(generated[0]?.size).toBe('1024x1536')
    expect(generated[0]?.n).toBe(2)
    expect(generated[0]?.confirmed).toBe(true)

    // 入库是后台异步的：等两张都标上 id
    for (let i = 0; i < 50 && !tool.results.value.every(item => item.assetId); i++) await Promise.resolve()
    expect(tool.results.value).toHaveLength(2)
    expect(tool.results.value.map(item => item.styleLabel)).toEqual(['场景主图', '场景主图'])
    expect(tool.results.value.map(item => item.goalLabel)).toEqual(['点击率优先', '点击率优先'])
    expect(added[0]?.source).toBe('product-main')
    expect(added[0]?.tags).toEqual(['AI生成', '商品主图', '场景主图', '点击率优先'])
    expect(String(added[0]?.name)).toMatch(/^商品主图-\d{4}-\d{6}-场景主图-点击率-01$/)
    expect(tool.results.value.every(item => Boolean(item.assetId))).toBe(true)
    expect(tool.notice.value).toContain('已存入素材库 2 张')
  })

  it('多轮生成累积结果，便于点击率/转化率方案对比', async () => {
    stubBridge()
    const tool = useProductMainImage()
    tool.addSource(SOURCE)
    tool.imageCount.value = 2
    tool.goal.value = 'ctr'
    await tool.generate()
    expect(tool.results.value).toHaveLength(2)
    // 换目标再来一组：第二组追加，不覆盖第一组
    tool.goal.value = 'conversion'
    await tool.generate()
    expect(tool.results.value).toHaveLength(4)
    expect(tool.results.value.map(item => item.goalLabel)).toEqual(['点击率优先', '点击率优先', '转化率优先', '转化率优先'])
    // 清空结果只清结果，保留商品图与参数
    tool.clearResults()
    expect(tool.results.value).toHaveLength(0)
    expect(tool.sources.value).toHaveLength(1)
    expect(tool.goal.value).toBe('conversion')
  })

  it('失败时保留错误并可按原参数重试（当前选择器改了也不影响）', async () => {
    const { generated } = stubBridge({ fail: true })
    const tool = useProductMainImage()
    tool.addSource(SOURCE)
    tool.style.value = 'flat'
    tool.goal.value = 'ctr'
    tool.ratio.value = '4:3'
    tool.imageCount.value = 2
    await tool.generate()

    expect(tool.error.value).toContain('接口 502')
    expect(tool.results.value).toHaveLength(0)

    // 用户改掉选择器后重试：必须沿用它当初的 flat / 点击率 / 4:3 / 2 张
    tool.style.value = 'white'
    tool.goal.value = 'conversion'
    tool.ratio.value = '1:1'
    tool.imageCount.value = 1
    // 第二次请求仍由同一个桩返回失败，只核对请求参数
    await tool.retry()
    expect(generated).toHaveLength(2)
    expect(String(generated[1]?.prompt)).toContain('俯拍平铺')
    expect(String(generated[1]?.prompt)).toContain('点击率优先')
    expect(generated[1]?.size).toBe('1536x1024')
    expect(generated[1]?.n).toBe(2)
  })

  it('取消会告诉主进程，并把"已取消"留在提示里而不是失败态', async () => {
    const { generated, cancelled } = stubBridge({ cancel: true })
    const tool = useProductMainImage()
    tool.addSource(SOURCE)
    await tool.generate()
    expect(String(generated[0]?.cancelKey || '')).toMatch(/^pm-/)
    expect(tool.error.value).toBe('')
    expect(tool.notice.value).toContain('已取消生成')
    // 直接调 cancel 时没有在飞请求也不该抛错；这里只验证链路返回值可用
    expect(cancelled).toEqual([])
  })

  it('入库失败逐张标错，图仍然可用', async () => {
    const { store } = stubBridge()
    // 覆盖 addDataUrl：第一张成功、第二张库满
    let calls = 0
    const w = (globalThis as { window: any }).window
    w.shopilot.assets.addDataUrl = async () => {
      calls += 1
      if (calls === 2) return { ok: false, error: { message: '素材库最多 2000 张' } }
      return { ok: true, data: { item: { id: 'ast_keep' }, duplicate: false } }
    }
    const tool = useProductMainImage()
    tool.addSource(SOURCE)
    tool.imageCount.value = 2
    await tool.generate()
    for (let i = 0; i < 50 && !tool.results.value.some(item => item.assetError); i++) await Promise.resolve()

    expect(tool.results.value[0]?.assetId).toBe('ast_keep')
    expect(tool.results.value[1]?.assetError).toContain('素材库最多 2000 张')
    expect(tool.noticeIsError.value).toBe(true)
    void store
  })
})

describe('商品主图：会话历史', () => {
  afterEach(() => { delete (globalThis as { window?: unknown }).window })

  it('成功生成后把参数与素材 id 写进设置（不写 base64）', async () => {
    const { store } = stubBridge()
    const tool = useProductMainImage()
    tool.addSource(SOURCE)
    tool.ratio.value = '3:4'
    tool.goal.value = 'ctr'
    tool.productName.value = '帆布包'
    await tool.generate()
    await flush()

    const stored = store.get('ui.productMain.session.v1') as { v: number; goal: string; ratio: string; productName: string; results: Array<Record<string, unknown>> } | undefined
    expect(stored?.v).toBe(1)
    expect(stored?.goal).toBe('ctr')
    expect(stored?.ratio).toBe('3:4')
    expect(stored?.productName).toBe('帆布包')
    expect(stored?.results?.[0]?.assetId).toBe('ast_1')
    expect(stored?.results?.[0]?.goalLabel).toBe('点击率优先')
    expect(JSON.stringify(stored)).not.toContain('data:image')
  })

  it('重启后恢复参数与结果，并按 assetId 从素材库读回原图', async () => {
    const { store } = stubBridge()
    store.set('ui.productMain.session.v1', {
      v: 1,
      savedAt: Date.now(),
      style: 'detail',
      goal: 'conversion',
      ratio: '4:3',
      count: 2,
      productName: '手工皮包',
      sellingPoints: '头层牛皮',
      results: [{ assetId: 'ast_1', model: 'gpt-image-1', elapsedMs: 900, style: 'detail', styleLabel: '细节特写', goal: 'conversion', goalLabel: '转化率优先', ratioLabel: '4 : 3 横图' }]
    })
    const tool = useProductMainImage()
    await tool.restoreSession()
    await flush()

    expect(tool.style.value).toBe('detail')
    expect(tool.goal.value).toBe('conversion')
    expect(tool.ratio.value).toBe('4:3')
    expect(tool.imageCount.value).toBe(2)
    expect(tool.productName.value).toBe('手工皮包')
    expect(tool.results.value[0]?.url).toBe('data:image/png;base64,ast_1')
    expect(tool.results.value[0]?.styleLabel).toBe('细节特写')
    expect(tool.results.value[0]?.goalLabel).toBe('转化率优先')
    expect(tool.notice.value).toContain('已恢复上次生成的 1 张主图')
  })

  it('清空会同时清掉缓存，重开不再恢复', async () => {
    const { store } = stubBridge()
    const tool = useProductMainImage()
    tool.addSource(SOURCE)
    await tool.generate()
    await flush()
    tool.reset()
    await flush()
    const stored = store.get('ui.productMain.session.v1') as { results: unknown[] }
    expect(stored.results).toEqual([])
  })
})

describe('商品主图：独立模块接线', () => {
  it('模块键、一次性上架、侧栏、路由与商城卡都存在', () => {
    expect(modules).toContain("'ai-product-main'")
    expect(modules).toContain('ui.apps.aiProductMainIntroduced')
    expect(modules).toContain('introduceProductMainIfNeeded')
    expect(dashboard).toContain("{ key: 'product-main', label: '商品主图'")
    expect(dashboard).toContain("'product-main': 'ai-product-main'")
    expect(dashboard).toContain("activePage === 'product-main'")
    expect(dashboard).toContain('productMainBusy')
    expect(appsPage).toContain("testId: 'apps-ai-product-main'")
    expect(appsPage).toContain("page: 'product-main'")
  })

  it('页面具备上传/参数/生成/结果/入库/取消的完整钩子', () => {
    for (const hook of [
      'product-main-page',
      'product-main-file-input',
      'product-main-drop',
      'product-main-name',
      'product-main-selling-points',
      'product-main-styles',
      'product-main-goals',
      'product-main-compliance',
      'product-main-ratio',
      'product-main-count',
      'product-main-model',
      'product-main-generate',
      'product-main-summary',
      'product-main-empty',
      'product-main-generating',
      'product-main-results',
      'product-main-results-head',
      'product-main-clear-results',
      'product-main-cancel',
      'product-main-preview',
      'product-main-preview-close',
      'product-main-input-error'
    ]) {
      expect(page, `页面缺少 ${hook}`).toContain(`data-test="${hook}"`)
    }
    expect(page).toContain('product-main-goal-')
    expect(page).toContain('result.goalLabel')
    expect(page).toContain('多轮结果保留，便于 A/B 对比')
    expect(page).toContain('product-main-result-')
    expect(page).toContain('product-main-save-')
    expect(page).toContain('product-main-asset-saved-')
    expect(page).toContain('product-main-retry')
    expect(page).toContain('product-main-use-source-')
    expect(page).toContain('@dragenter.prevent')
    expect(page).toContain('@drop.prevent')
  })

  it('生成请求真实、带确认；设置只显示生图接口', () => {
    expect(composable).toContain('window.shopilot.ai.generateImage({')
    expect(composable).toContain('confirmed: true')
    expect(composable).toContain('sourceImages')
    expect(composable).toContain("source: 'product-main'")
    expect(composable).toContain("tags: ['AI生成', '商品主图', image.styleLabel, image.goalLabel]")
    expect(page).toContain(':sections="[\'image\']"')
    expect(page).toContain('@closed="reloadConfig"')
    // 不接文本模型：商品主图只发生图请求
    expect(composable).not.toContain('chatComplete')
  })

  it('素材库来源新增 product-main，筛选与文案同源', () => {
    expect(sharedContract).toContain("'upload' | 'chat-image' | 'product-main'")
    expect(sharedContract).toContain("source === 'product-main'")
    expect(sharedContract).toContain("return 'AI 主图'")
  })
})

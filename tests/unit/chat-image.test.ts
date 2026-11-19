import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it } from 'vitest'
import {
  CHAT_IMAGE_MAX_REFERENCES,
  buildChatImagePrompt,
  chatImageAssetName,
  chatImageErrorHint,
  chatImageFileError,
  chatImageRatioLabel,
  chatImageRequestSize,
  chatImageSaveName,
  chatImageSourceFromDataUrl,
  clampChatImageCount
} from '../../apps/desktop/src/renderer/src/features/workbench/chat-image'
import { useChatImage } from '../../apps/desktop/src/renderer/src/features/workbench/use-chat-image'

/**
 * 对话生图（2026-11-14）：纯规则 + 接线守卫。
 * 对话本身不接文本模型：用户消息就是提示词；「基于这张改」把结果作为 sourceImages 续改。
 */
const read = (path: string) => readFileSync(path, 'utf8')
const page = read('apps/desktop/src/renderer/src/features/workbench/UnifiedChatImagePage.vue')
const composable = read('apps/desktop/src/renderer/src/features/workbench/use-chat-image.ts')
const modules = read('apps/desktop/src/renderer/src/features/workbench/use-app-modules.ts')
const dashboard = read('apps/desktop/src/renderer/src/features/workbench/DashboardView.vue')
const appsPage = read('apps/desktop/src/renderer/src/features/workbench/UnifiedAppsPage.vue')

describe('对话生图：规则', () => {
  it('比例映射到接口支持的三种尺寸', () => {
    expect(chatImageRequestSize('1:1')).toBe('1024x1024')
    expect(chatImageRequestSize('3:4')).toBe('1024x1536')
    expect(chatImageRequestSize('4:3')).toBe('1536x1024')
  })

  it('张数收口在 1–4', () => {
    expect(clampChatImageCount(0)).toBe(1)
    expect(clampChatImageCount(2)).toBe(2)
    expect(clampChatImageCount(99)).toBe(4)
  })

  it('有参考图时明确只改指定部分；无参考图时是普通文生图', () => {
    const plain = buildChatImagePrompt('白色背景的运动鞋主图', false)
    expect(plain).toContain('白色背景的运动鞋主图')
    expect(plain).toContain('不要添加水印')
    const edited = buildChatImagePrompt('把背景换成海边日落', true)
    expect(edited).toContain('基于参考图修改')
    expect(edited).toContain('参考图可能有多张')
    expect(edited).toContain('只修改用户指定的部分')
    expect(edited).toContain('保持参考图中未被要求修改的主体')
    expect(buildChatImagePrompt('   ', false)).toBe('')
  })

  it('比例写进提示词：1:1 方图 / 3:4 竖图 / 4:3 横图', () => {
    expect(buildChatImagePrompt('商品图', false, '1:1')).toContain('1:1 方图构图')
    expect(buildChatImagePrompt('商品图', false, '3:4')).toContain('3:4 竖图构图')
    expect(buildChatImagePrompt('商品图', false, '4:3')).toContain('4:3 横图构图')
    expect(buildChatImagePrompt('商品图', false, '')).not.toContain('构图，主体')
  })

  it('参考图校验：最多 3 张、PNG/JPEG/WebP、单张 5MB', () => {
    expect(CHAT_IMAGE_MAX_REFERENCES).toBe(3)
    expect(chatImageFileError({ type: 'image/png', size: 1024 })).toBe('')
    expect(chatImageFileError({ type: 'image/webp', size: 1024 })).toBe('')
    expect(chatImageFileError({ type: 'image/gif', size: 1024 })).toContain('PNG / JPEG / WebP')
    expect(chatImageFileError({ type: 'image/jpeg', size: 6 * 1024 * 1024 })).toContain('5MB')
  })

  it('失败提示把错误码翻译成可操作建议；未知错误不硬编', () => {
    expect(chatImageErrorHint('AI_IMAGE_NOT_CONFIGURED', '未配置')).toContain('模型设置')
    expect(chatImageErrorHint('AI_TIMEOUT', '超时')).toContain('减少一次生成的张数')
    expect(chatImageErrorHint('AI_REQUEST_FAILED', 'HTTP 401 unauthorized')).toContain('Key')
    expect(chatImageErrorHint('AI_REQUEST_FAILED', 'HTTP 429 rate limit')).toContain('限流')
    expect(chatImageErrorHint('UNKNOWN', '怪错误')).toBe('')
  })

  it('data URL 解析成 sourceImages；非图片返回 null', () => {
    const source = chatImageSourceFromDataUrl('data:image/png;base64,AAAA', 'a.png')
    expect(source).toEqual({ name: 'a.png', mimeType: 'image/png', b64Json: 'AAAA' })
    expect(chatImageSourceFromDataUrl('https://example.com/a.png')).toBeNull()
    expect(chatImageSaveName(2, 1700000000000)).toBe('chat-image-1700000000000-2.png')
  })

  it('自动入库的素材名带日期与序号（便于在素材库里按名字找轮次）', () => {
    const at = new Date(2026, 10, 17, 0, 54, 12).getTime()
    expect(chatImageAssetName(1, at)).toBe('对话生图-1117-0054-01')
    expect(chatImageAssetName(12, at)).toBe('对话生图-1117-0054-12')
    // 0 / 负数按第 1 张算，不生成 -00
    expect(chatImageAssetName(0, at)).toBe('对话生图-1117-0054-01')
  })

  it('比例标签与下拉框同源：未知 key 原样返回、空值给破折号，不编造', () => {
    expect(chatImageRatioLabel('1:1')).toBe('1 : 1 方图')
    expect(chatImageRatioLabel('4:3')).toBe('4 : 3 横图')
    expect(chatImageRatioLabel('16:9')).toBe('16:9')
    expect(chatImageRatioLabel('')).toBe('—')
    expect(chatImageRatioLabel(undefined)).toBe('—')
  })
})

/**
 * 2026-11-15 用户要求「模型、比例、张数在对话框显示」：
 * 参数记在**助手消息**上（失败也记），这样对话里能直接对上"当时选的什么、出没出来"。
 */
describe('对话生图：每轮参数记录', () => {
  afterEach(() => { delete (globalThis as { window?: unknown }).window })

  function stubBridge(options: { ok?: boolean; model?: string } = {}) {
    const calls: Array<Record<string, unknown>> = []
    ;(globalThis as { window?: unknown }).window = {
      shopilot: {
        ai: {
          imageConfigGet: async () => ({
            ok: true,
            data: { imageModel: 'cfg-model', hasImageKey: true, imageEndpoint: 'https://e', resolvedImageEndpoint: 'https://r' }
          }),
          generateImage: async (request: Record<string, unknown>) => {
            calls.push(request)
            if (options.ok === false) return { ok: false, error: { message: '接口 500' } }
            return {
              ok: true,
              data: {
                images: [{ b64Json: 'AAAA', mimeType: 'image/png' }],
                model: options.model || 'gpt-image-1',
                elapsedMs: 1500
              }
            }
          },
          saveImage: async () => ({ ok: true, data: {} })
        }
      }
    }
    return calls
  }

  it('成功轮次：助手消息带上接口回报的模型、比例标签与张数，请求本身也一致', async () => {
    const calls = stubBridge()
    const chat = useChatImage()
    chat.draft.value = '白色背景的商品主图'
    chat.ratio.value = '4:3'
    chat.imageCount.value = 4
    await chat.send()

    const assistant = chat.messages.value.find(message => message.role === 'assistant')
    expect(assistant?.params).toEqual({ model: 'gpt-image-1', ratio: '4:3', ratioLabel: '4 : 3 横图', count: 4 })
    // 记录值与真正发出去的请求不能两张皮
    expect(calls[0]?.size).toBe('1536x1024')
    expect(calls[0]?.n).toBe(4)
  })

  it('失败轮次也留参数：能看出"是没出来，还是比例选错了"', async () => {
    stubBridge({ ok: false })
    const chat = useChatImage()
    chat.draft.value = '春季女装街拍'
    chat.ratio.value = '3:4'
    chat.imageCount.value = 2
    await chat.send()

    const assistant = chat.messages.value.find(message => message.role === 'assistant')
    expect(assistant?.error).toContain('接口 500')
    expect(assistant?.params).toEqual({ model: 'cfg-model', ratio: '3:4', ratioLabel: '3 : 4 竖图', count: 2 })
    // 重试要靠它把提示词拿回来
    expect(assistant?.prompt).toBe('春季女装街拍')
  })
})

/**
 * 2026-11-16 重构：`send()` 拆成 `submit(text, options)` + `retry(id)`。
 * 重点在"重试要按当时的参数、且不能把用户那句话再追加一遍"。
 */
describe('对话生图：失败重试', () => {
  afterEach(() => { delete (globalThis as { window?: unknown }).window })

  function stubBridge(plan: Array<'ok' | 'fail'>) {
    const calls: Array<Record<string, unknown>> = []
    ;(globalThis as { window?: unknown }).window = {
      shopilot: {
        ai: {
          imageConfigGet: async () => ({
            ok: true,
            data: { imageModel: 'cfg-model', hasImageKey: true, imageEndpoint: 'https://e', resolvedImageEndpoint: 'https://r' }
          }),
          generateImage: async (request: Record<string, unknown>) => {
            calls.push(request)
            const step = plan.shift() || 'ok'
            if (step === 'fail') return { ok: false, error: { message: '接口 502' } }
            return { ok: true, data: { images: [{ b64Json: 'AAAA', mimeType: 'image/png' }], model: 'gpt-image-1', elapsedMs: 800 } }
          },
          saveImage: async () => ({ ok: true, data: {} })
        }
      }
    }
    return calls
  }

  it('重试替换失败消息、按原比例与张数重发，不重复追加用户消息', async () => {
    const calls = stubBridge(['fail', 'ok'])
    const chat = useChatImage()
    chat.draft.value = '木质桌面上的咖啡杯'
    chat.ratio.value = '4:3'
    chat.imageCount.value = 4
    await chat.send()

    const failed = chat.messages.value.find(message => message.role === 'assistant')
    expect(failed?.error).toContain('接口 502')

    // 用户中途把选择器改掉了：重试不该跟着改，要用这条消息记录的原参数
    chat.ratio.value = '1:1'
    chat.imageCount.value = 1
    await chat.retry(failed!.id)

    expect(chat.messages.value.filter(message => message.role === 'user')).toHaveLength(1)
    expect(chat.messages.value.filter(message => message.role === 'assistant')).toHaveLength(1)
    expect(chat.messages.value.some(message => message.error)).toBe(false)
    expect(calls).toHaveLength(2)
    expect(calls[1]?.size).toBe('1536x1024')
    expect(calls[1]?.n).toBe(4)
    expect(calls[1]?.prompt).toContain('木质桌面上的咖啡杯')
    const reborn = chat.messages.value.find(message => message.role === 'assistant')
    expect(reborn?.params).toEqual({ model: 'gpt-image-1', ratio: '4:3', ratioLabel: '4 : 3 横图', count: 4 })
  })

  it('没有记录提示词的失败消息不给重试（不猜一条去发）', async () => {
    const calls = stubBridge(['ok'])
    const chat = useChatImage()
    // 手工塞一条没有 prompt 的失败消息，模拟历史遗留数据
    chat.messages.value.push({ id: 'legacy-fail', role: 'assistant', text: '', at: Date.now(), error: '旧记录' })
    await chat.retry('legacy-fail')
    expect(calls).toHaveLength(0)
    expect(chat.notice.value).toContain('无法重试')
  })
})

/**
 * 2026-11-17 用户要求「生成的所有图片都要放在素材库中」：
 * 生成成功即写库，不等用户点按钮；库满等失败要逐张如实标注，不能静默丢。
 */
describe('对话生图：生成即入库', () => {
  afterEach(() => { delete (globalThis as { window?: unknown }).window })

  function stubBridge(plan: Array<'ok' | 'duplicate' | 'full'>) {
    const added: Array<Record<string, unknown>> = []
    ;(globalThis as { window?: unknown }).window = {
      shopilot: {
        ai: {
          imageConfigGet: async () => ({
            ok: true,
            data: { imageModel: 'cfg-model', hasImageKey: true, imageEndpoint: 'https://e', resolvedImageEndpoint: 'https://r' }
          }),
          generateImage: async () => ({
            ok: true,
            data: {
              model: 'gpt-image-1',
              elapsedMs: 900,
              images: [{ b64Json: 'AAAA', mimeType: 'image/png' }, { b64Json: 'BBBB', mimeType: 'image/png' }]
            }
          }),
          saveImage: async () => ({ ok: true, data: {} })
        },
        assets: {
          addDataUrl: async (input: Record<string, unknown>) => {
            added.push(input)
            const step = plan.shift() || 'ok'
            if (step === 'full') return { ok: false, error: { message: '素材库最多 2000 张，请先删掉一些再导入' } }
            return { ok: true, data: { item: { id: `ast_${added.length}` }, duplicate: step === 'duplicate' } }
          }
        }
      }
    }
    return added
  }

  it('生成的每一张都写进素材库，并标上条目 id', async () => {
    const added = stubBridge(['ok', 'ok'])
    const chat = useChatImage()
    chat.draft.value = '白色背景的托特包'
    chat.imageCount.value = 2
    await chat.send()
    // 入库是后台异步做的：等它跑完
    for (let i = 0; i < 50 && !chat.messages.value.some(m => m.images?.every(img => img.assetId)); i++) await Promise.resolve()

    const images = chat.messages.value.find(m => m.role === 'assistant')?.images || []
    expect(added).toHaveLength(2)
    expect(images.map(img => img.assetId)).toEqual(['ast_1', 'ast_2'])
    expect(added[0]?.source).toBe('chat-image')
    expect(String(added[0]?.name)).toMatch(/^对话生图-\d{4}-\d{4}-01$/)
    expect(chat.notice.value).toContain('已存入素材库 2 张')
  })

  it('库满时逐张标错：图仍然能看，并给出失败原因（不静默丢）', async () => {
    stubBridge(['ok', 'full'])
    const chat = useChatImage()
    chat.draft.value = '春季街拍'
    chat.imageCount.value = 2
    await chat.send()
    for (let i = 0; i < 50 && !chat.messages.value.some(m => m.images?.some(img => img.assetError)); i++) await Promise.resolve()

    const images = chat.messages.value.find(m => m.role === 'assistant')?.images || []
    expect(images[0]?.assetId).toBeTruthy()
    expect(images[1]?.assetId).toBeUndefined()
    expect(images[1]?.assetError).toContain('素材库最多 2000 张')
    expect(chat.notice.value).toContain('没能存入素材库')
    expect(chat.noticeIsError.value).toBe(true)
  })

  it('库里已有同一张（sha256 去重）算成功，不算失败', async () => {
    stubBridge(['duplicate', 'duplicate'])
    const chat = useChatImage()
    chat.draft.value = '重复图'
    chat.imageCount.value = 2
    await chat.send()
    for (let i = 0; i < 50 && !chat.messages.value.some(m => m.images?.every(img => img.assetId)); i++) await Promise.resolve()

    const images = chat.messages.value.find(m => m.role === 'assistant')?.images || []
    expect(images.every(img => Boolean(img.assetId))).toBe(true)
    expect(images.every(img => !img.assetError)).toBe(true)
    expect(chat.noticeIsError.value).toBe(false)
  })
})

/**
 * 2026-11-17 优化：会话历史。
 * 图进素材库、会话索引进设置（提示词/参数/assetId），重启后按 id 把原图读回来。
 */
describe('对话生图：会话历史', () => {
  afterEach(() => { delete (globalThis as { window?: unknown }).window })

  function stubBridge(options: { readFails?: boolean } = {}) {
    const store = new Map<string, unknown>()
    const reads: string[] = []
    ;(globalThis as { window?: unknown }).window = {
      shopilot: {
        ai: {
          imageConfigGet: async () => ({
            ok: true,
            data: { imageModel: 'cfg-model', hasImageKey: true, imageEndpoint: 'https://e', resolvedImageEndpoint: 'https://r' }
          }),
          generateImage: async () => ({
            ok: true,
            data: { model: 'gpt-image-1', elapsedMs: 800, images: [{ b64Json: 'AAAA', mimeType: 'image/png' }] }
          }),
          saveImage: async () => ({ ok: true, data: {} })
        },
        assets: {
          addDataUrl: async () => ({ ok: true, data: { item: { id: 'ast_keep' }, duplicate: false } }),
          read: async (id: string) => {
            reads.push(id)
            if (options.readFails) return { ok: false, error: { message: '素材原图丢失，可能被手动删除' } }
            return { ok: true, data: { dataUrl: `data:image/png;base64,${id}`, item: { id } } }
          }
        },
        settings: {
          get: async (key: string) => ({ ok: true, data: { key, value: store.get(key) ?? null } }),
          // 模拟真实 IPC 边界：结构化克隆会把 Vue 响应式代理打回原形（这条曾让持久化静默失效）
          set: async (key: string, value: unknown) => { structuredClone(value); store.set(key, value); return { ok: true, data: { success: true } } }
        }
      }
    }
    return { store, reads }
  }

  const flush = () => new Promise(resolve => setTimeout(resolve, 700))

  it('生成后把提示词/参数/素材 id 写进设置（不写 base64）', async () => {
    const { store } = stubBridge()
    const chat = useChatImage()
    chat.draft.value = '白色背景的帆布包'
    chat.ratio.value = '4:3'
    await chat.send()
    await flush()

    const stored = store.get('ui.chatImage.session.v1') as { v: number; messages: Array<Record<string, unknown>> } | undefined
    expect(stored?.v).toBe(1)
    const assistant = stored?.messages.find(message => message.role === 'assistant') as Record<string, unknown> | undefined
    expect(assistant?.prompt).toBe('白色背景的帆布包')
    expect((assistant?.params as Record<string, unknown>).ratio).toBe('4:3')
    const images = assistant?.images as Array<Record<string, unknown>>
    expect(images[0]?.assetId).toBe('ast_keep')
    // 关键：不把 base64 塞进设置
    expect(JSON.stringify(stored)).not.toContain('data:image')
  })

  it('重启后恢复会话，并按 assetId 从素材库读回原图', async () => {
    const { store, reads } = stubBridge()
    store.set('ui.chatImage.session.v1', {
      v: 1,
      savedAt: Date.now(),
      messages: [
        { id: 'u1', role: 'user', text: '白色背景的帆布包', at: 1 },
        { id: 'a1', role: 'assistant', text: '', at: 2, prompt: '白色背景的帆布包', params: { model: 'gpt-image-1', ratio: '1:1', ratioLabel: '1 : 1 方图', count: 1 }, images: [{ assetId: 'ast_1', model: 'gpt-image-1', elapsedMs: 900 }] }
      ]
    })
    const chat = useChatImage()
    await chat.restoreSession()
    await flush()

    expect(chat.messages.value).toHaveLength(2)
    const restored = chat.messages.value[1]
    expect(restored?.prompt).toBe('白色背景的帆布包')
    expect(restored?.params?.ratioLabel).toBe('1 : 1 方图')
    expect(restored?.images?.[0]?.url).toBe('data:image/png;base64,ast_1')
    expect(reads).toContain('ast_1')
    expect(chat.notice.value).toContain('已恢复上次会话')
  })

  it('原图被删时标 assetMissing，不编造图片', async () => {
    const { store } = stubBridge({ readFails: true })
    store.set('ui.chatImage.session.v1', {
      v: 1,
      savedAt: Date.now(),
      messages: [
        { id: 'a1', role: 'assistant', text: '', at: 2, prompt: 'x', images: [{ assetId: 'ast_gone', model: 'm', elapsedMs: 1 }] }
      ]
    })
    const chat = useChatImage()
    await chat.restoreSession()
    await flush()

    const image = chat.messages.value[0]?.images?.[0]
    expect(image?.assetMissing).toBe(true)
    expect(image?.url).toBe('')
  })

  it('新对话会把缓存一并清空（否则重开又"恢复"回来）', async () => {
    const { store } = stubBridge()
    const chat = useChatImage()
    chat.draft.value = '临时会话'
    await chat.send()
    await flush()
    chat.reset()
    await flush()

    const stored = store.get('ui.chatImage.session.v1') as { messages: unknown[] }
    expect(stored.messages).toEqual([])
  })
})

/**
 * 2026-11-17：生成中取消。判断点是"取消"不能被渲染成失败，
 * 且必须把同一个 cancelKey 交给主进程（否则主进程无从中断 fetch）。
 */
describe('对话生图：取消生成', () => {
  afterEach(() => { delete (globalThis as { window?: unknown }).window })

  function stubBridge(mode: 'cancelled' | 'slow') {
    const generated: Array<Record<string, unknown>> = []
    const cancelled: string[] = []
    ;(globalThis as { window?: unknown }).window = {
      shopilot: {
        ai: {
          imageConfigGet: async () => ({
            ok: true,
            data: { imageModel: 'cfg-model', hasImageKey: true, imageEndpoint: 'https://e', resolvedImageEndpoint: 'https://r' }
          }),
          generateImage: async (request: Record<string, unknown>) => {
            generated.push(request)
            if (mode === 'slow') {
              // 永远不返回：模拟"上游很慢"，由测试主动调 cancel()
              await new Promise(() => {})
            }
            return { ok: false, error: { code: 'AI_CANCELLED', message: '已取消生成' } }
          },
          cancelImage: async (cancelKey: string) => { cancelled.push(cancelKey); return { ok: true, data: { cancelled: true } } },
          saveImage: async () => ({ ok: true, data: {} })
        }
      }
    }
    return { generated, cancelled }
  }

  it('取消后留一条"已取消"消息，不显示成失败，并且能按原参数重试', async () => {
    const { generated } = stubBridge('cancelled')
    const chat = useChatImage()
    chat.draft.value = '木质桌面上的咖啡杯'
    await chat.send()

    const assistant = chat.messages.value.find(message => message.role === 'assistant')
    expect(assistant?.canceled).toBe(true)
    expect(assistant?.error).toBeUndefined()
    expect(chat.notice.value).toContain('已取消生成')
    // 取消键必须真的交给主进程，否则它无从中断请求
    expect(String(generated[0]?.cancelKey || '')).toMatch(/^ci-/)
    // 取消的消息要能重试
    expect(assistant?.prompt).toBe('木质桌面上的咖啡杯')
  })

  it('点取消会把当前 cancelKey 发给主进程，且取消期间仍处于 busy', async () => {
    const { generated, cancelled } = stubBridge('slow')
    const chat = useChatImage()
    chat.draft.value = '慢速测试'
    const pending = chat.send()

    // 等 generateImage 真的被调用（busy 已置位）
    for (let i = 0; i < 50 && !generated.length; i++) await Promise.resolve()
    expect(chat.busy.value).toBe(true)
    expect(chat.cancelable.value).toBe(true)

    await chat.cancel()
    expect(cancelled).toEqual([generated[0]?.cancelKey])
    pending.catch(() => {})
  })
})

describe('对话生图：多参考图 / 草稿 / 成功重生成', () => {
  afterEach(() => { delete (globalThis as { window?: unknown }).window })

  function stubBridge(plan: Array<'ok' | 'timeout'> = []) {
    const calls: Array<Record<string, unknown>> = []
    const added: Array<Record<string, unknown>> = []
    const store = new Map<string, unknown>()
    ;(globalThis as { window?: unknown }).window = {
      shopilot: {
        ai: {
          imageConfigGet: async () => ({
            ok: true,
            data: { imageModel: 'cfg-model', hasImageKey: true, imageEndpoint: 'https://e', resolvedImageEndpoint: 'https://r' }
          }),
          generateImage: async (request: Record<string, unknown>) => {
            calls.push(request)
            const step = plan.shift() || 'ok'
            if (step === 'timeout') {
              return { ok: false, error: { code: 'AI_TIMEOUT', message: '请求超过 600000ms 未返回' } }
            }
            return {
              ok: true,
              data: { model: 'gpt-image-1', elapsedMs: 800, images: [{ b64Json: 'AAAA', mimeType: 'image/png' }] }
            }
          },
          saveImage: async () => ({ ok: true, data: {} }),
          cancelImage: async () => ({ ok: true, data: {} })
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
    return { calls, added, store }
  }

  it('最多 3 张参考图；重复图不重复加；三张全部进入 sourceImages', async () => {
    const { calls } = stubBridge()
    const chat = useChatImage()
    expect(chat.addReference({ name: 'a.png', dataUrl: 'data:image/png;base64,AAAA' })).toBe('')
    expect(chat.addReference({ name: 'b.jpg', dataUrl: 'data:image/jpeg;base64,BBBB' })).toBe('')
    expect(chat.addReference({ name: 'c.webp', dataUrl: 'data:image/webp;base64,CCCC' })).toBe('')
    // 重复 dataUrl 不算新图
    expect(chat.addReference({ name: 'again.png', dataUrl: 'data:image/png;base64,AAAA' })).toBe('')
    expect(chat.references.value).toHaveLength(3)
    expect(chat.addReference({ name: 'd.png', dataUrl: 'data:image/png;base64,DDDD' })).toContain('最多引用 3 张')

    chat.draft.value = '三张参考图合成一张主图'
    await chat.send()
    expect(calls[0]?.sourceImages).toEqual([
      { name: 'a.png', mimeType: 'image/png', b64Json: 'AAAA' },
      { name: 'b.jpg', mimeType: 'image/jpeg', b64Json: 'BBBB' },
      { name: 'c.webp', mimeType: 'image/webp', b64Json: 'CCCC' }
    ])
    expect(chat.messages.value[0]?.references).toHaveLength(3)
    // 发送后清空下一轮引用，避免无意识连续改同一组图
    expect(chat.references.value).toHaveLength(0)
  })

  it('草稿恢复文本/比例/张数，修改后自动落盘', async () => {
    const { store } = stubBridge()
    store.set('ui.chatImage.draft.v1', { v: 1, savedAt: Date.now(), draft: '未发出的草稿', ratio: '3:4', count: 2 })
    const chat = useChatImage()
    await chat.restoreDraft()
    expect(chat.draft.value).toBe('未发出的草稿')
    expect(chat.ratio.value).toBe('3:4')
    expect(chat.imageCount.value).toBe(2)

    chat.draft.value = '改过的草稿'
    await new Promise(resolve => setTimeout(resolve, 600))
    const stored = store.get('ui.chatImage.draft.v1') as { draft: string; ratio: string; count: number }
    expect(stored.draft).toBe('改过的草稿')
    expect(stored.ratio).toBe('3:4')
    expect(stored.count).toBe(2)
  })

  it('成功结果可以重新生成：替换原助手消息、保留用户消息、沿用参考图与参数', async () => {
    const { calls } = stubBridge()
    const chat = useChatImage()
    chat.addReference({ name: 'ref.png', dataUrl: 'data:image/png;base64,AAAA' })
    chat.draft.value = '白色背景的商品主图'
    chat.ratio.value = '4:3'
    await chat.send()
    const firstAssistant = chat.messages.value.find(message => message.role === 'assistant')!
    expect(firstAssistant.images).toHaveLength(1)

    await chat.retry(firstAssistant.id)
    expect(chat.messages.value.filter(message => message.role === 'user')).toHaveLength(1)
    expect(chat.messages.value.filter(message => message.role === 'assistant')).toHaveLength(1)
    expect(chat.messages.value.find(message => message.role === 'assistant')?.id).not.toBe(firstAssistant.id)
    expect(calls).toHaveLength(2)
    expect(calls[1]?.size).toBe('1536x1024')
    expect(calls[1]?.sourceImages).toHaveLength(1)
  })

  it('失败消息记录错误码，供界面给出可操作建议', async () => {
    stubBridge(['timeout'])
    const chat = useChatImage()
    chat.draft.value = '超时用例'
    await chat.send()
    const assistant = chat.messages.value.find(message => message.role === 'assistant')
    expect(assistant?.errorCode).toBe('AI_TIMEOUT')
    expect(chatImageErrorHint(assistant?.errorCode, assistant?.error)).toContain('减少一次生成的张数')
  })
})

describe('对话生图：独立模块接线', () => {
  it('模块键、侧栏入口、页面路由、商城卡都存在', () => {
    expect(modules).toContain("'ai-chat-image'")
    expect(modules).toContain('CHAT_IMAGE_INTRODUCED_KEY')
    expect(modules).toContain('introduceChatImageIfNeeded')
    expect(dashboard).toContain("{ key: 'chat-image', label: '对话生图'")
    expect(dashboard).toContain("'chat-image': 'ai-chat-image'")
    expect(dashboard).toContain("activePage === 'chat-image'")
    expect(appsPage).toContain("testId: 'apps-ai-chat-image'")
    expect(appsPage).toContain("page: 'chat-image'")
  })

  it('页面：输入/发送/消息/结果/参考图/保存的完整钩子', () => {
    for (const hook of [
      'chat-image-page',
      'chat-image-thread',
      'chat-image-input',
      'chat-image-send',
      'chat-image-ratio',
      'chat-image-count',
      'chat-image-reference',
      'chat-image-add-reference',
      'chat-image-user-message',
      'chat-image-assistant-message',
      'chat-image-generating',
      'chat-image-material-input',
      'chat-image-new',
      'chat-image-model',
      'chat-image-composer-meta',
      'chat-image-preview',
      'chat-image-preview-close',
      'chat-image-preview-prev',
      'chat-image-preview-next',
      'chat-image-preview-counter',
      'chat-image-error-hint',
      'chat-image-elapsed',
      'chat-image-attach-error'
    ]) {
      expect(page, `页面缺少 ${hook}`).toContain(`data-test="${hook}"`)
    }
    expect(page).toContain('基于这张改')
    expect(page).toContain('chat-image-save-')
    expect(page).toContain('chat-image-use-reference-')
    expect(page).toContain('chat-image-retry-')
    expect(page).toContain('chat-image-regenerate-')
    expect(page).toContain('chat-image-copy-prompt-')
    expect(page).toContain('chat-image-edit-')
    // 粘贴/拖入/上传共用同一套校验
    expect(page).toContain('@paste="onPaste"')
    expect(page).toContain('@drop.prevent="onDrop"')
    expect(page).toContain('applyReferenceFiles')
  })

  it('中文输入法组词回车不误发；Enter 发送、Shift+Enter 换行、Ctrl+Enter 也可发送', () => {
    expect(page).toContain('@keydown="onComposerKeydown"')
    expect(page).toContain('event.isComposing')
    expect(page).toContain('event.keyCode === 229')
    expect(page).toContain("event.key !== 'Enter' || event.shiftKey")
    expect(page).not.toContain('@keydown.enter.exact.prevent="sendMessage"')
    expect(page).toContain('Shift+Enter 换行')
  })

  it('比例/张数搬到输入框上方，顶栏不再重复一份', () => {
    const [beforeComposer, afterComposer] = page.split('data-test="chat-image-composer-meta"')
    expect(beforeComposer).not.toContain('data-test="chat-image-ratio"')
    expect(beforeComposer).not.toContain('data-test="chat-image-count"')
    expect(afterComposer).toContain('data-test="chat-image-ratio"')
    expect(afterComposer).toContain('data-test="chat-image-count"')
  })

  it('按设计稿：模型也搬进输入卡底排，顶栏不再重复', () => {
    const [beforeComposer, afterComposer] = page.split('data-test="chat-image-composer-meta"')
    expect(beforeComposer).not.toContain('data-test="chat-image-model"')
    expect(afterComposer).toContain('data-test="chat-image-model"')
    // 设计稿的圆形发送键与底部免责声明
    expect(page).toContain('ci-send-round')
    expect(page).toContain('内容由 AI 生成，请注意甄别')
    expect(page).toContain('描述画面，或上传/粘贴/拖入参考图后描述要改什么')
  })

  it('滚动只在"还在看最新"时跟随，发自己的消息才强制到底', () => {
    expect(page).toContain('NEAR_BOTTOM_PX')
    expect(page).toContain('function nearBottom()')
    expect(page).toContain('scrollToBottom(true)')
    expect(page).toContain('@load="scrollToBottom(false)"')
  })

  it('会话历史接线：启动恢复 + 原图缺失/读取中的占位', () => {
    expect(page).toContain('void restoreSession()')
    expect(page).toContain('chat-image-asset-missing')
    expect(page).toContain('chat-image-asset-loading')
    expect(page).toContain('chat-image-regen-')
    const composable = read('apps/desktop/src/renderer/src/features/workbench/use-chat-image.ts')
    expect(composable).toContain("CHAT_IMAGE_HISTORY_KEY = 'ui.chatImage.session.v1'")
    // 键必须落在 settings 通道的白名单前缀里，否则写入会被静默拒绝
    expect(composable).toMatch(/CHAT_IMAGE_HISTORY_KEY = 'ui\./)
    expect(composable).toContain('HISTORY_MAX_MESSAGES')
  })

  it('生成中可取消：按钮、已取消气泡与取消链路都在', () => {
    expect(page).toContain('data-test="chat-image-cancel"')
    expect(page).toContain('data-test="chat-image-canceled"')
    expect(page).toContain('@click="cancel"')
    const handlers = read('apps/desktop/src/main/ipc/ai-handlers.ts')
    const preload = read('apps/desktop/src/preload/index.ts')
    const envTypes = read('apps/desktop/src/renderer/src/env.d.ts')
    const ipc = read('packages/shared/src/contracts/ipc.ts')
    const client = read('apps/desktop/src/main/services/ai-client.ts')
    // 通道、注册、preload、类型声明四件套，少一件取消就发不出去
    expect(ipc).toContain("AI_IMAGE_CANCEL: 'ai:image:cancel'")
    expect(handlers).toContain('IPC_CHANNELS.AI_IMAGE_CANCEL')
    expect(handlers).toContain('inFlightImageRequests')
    expect(preload).toContain('cancelImage: (cancelKey: string)')
    expect(envTypes).toContain('cancelImage: (cancelKey: string)')
    // 主进程必须把外部 signal 合进 fetch，并把取消与超时分开
    expect(client).toContain('AbortSignal.any([timeoutAc.signal, opts.signal])')
    expect(client).toContain("new AiError('AI_CANCELLED', '已取消生成')")
  })

  it('生图请求真实、带确认与多参考图；保存走主进程另存为', () => {
    expect(composable).toContain('window.shopilot.ai.generateImage({')
    expect(composable).toContain('confirmed: true')
    expect(composable).toContain('...(sourceImages.length ? { sourceImages } : {})')
    expect(composable).toContain('buildChatImagePrompt(text, sourceImages.length > 0, requestedRatio)')
    expect(composable).toContain('window.shopilot.ai.saveImage({')
    expect(composable).toContain("throw new Error('接口没有返回可预览的图片')")
    // 不接文本模型，不偷偷把对话发给另一个供应商
    expect(composable).not.toContain('chatComplete')
  })

  it('设置只显示生图接口；生成中离开会被拦截', () => {
    expect(page).toContain(':sections="[\'image\']"')
    expect(page).toContain("@closed=\"reloadConfig\"")
    expect(dashboard).toContain('const chatImageBusy = ref(false)')
    expect(dashboard).toContain("activePage.value === 'chat-image' && chatImageBusy.value")
    expect(dashboard).toContain("activeNav.value = '对话生图'")
  })
})

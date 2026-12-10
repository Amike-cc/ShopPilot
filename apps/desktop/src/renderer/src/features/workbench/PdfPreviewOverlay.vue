<script setup lang="ts">
/**
 * 应用内 PDF 预览（2026-12-10）。
 *
 * 为什么自己渲染：绑定运行时的 Chromium PDF 插件不可用（最小窗口实测 embeds 恒为 0，
 * 标签页只能显示灰底），依赖运行时能力不可控；这里用 pdfjs 把字节画到 canvas，
 * 与外部程序、系统"默认 PDF 阅读器"都无关。
 *
 * 字节由主进程校验后经 IPC 传进来（渲染层不碰文件系统），本组件只负责画。
 */
import { nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import type * as PdfjsTypes from 'pdfjs-dist'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import { decodeBase64ToBytes } from '@shared/browser-tools'
import AppIcon from '../../components/ui/AppIcon.vue'

const props = defineProps<{ fileName: string; data: string }>()
const emit = defineEmits<{ close: [] }>()

/**
 * pdfjs 只在真正要预览时加载：它连主包会让启动包从 ~0.9MB 涨到 ~1.8MB，
 * 而 PDF 预览是低频动作，没有理由让每个用户先付这份下载。
 */
let pdfjsPromise: Promise<typeof PdfjsTypes> | null = null
function loadPdfjs(): Promise<typeof PdfjsTypes> {
  if (!pdfjsPromise) {
    pdfjsPromise = import('pdfjs-dist').then(mod => {
      // 同源静态资源：CSP 的 script-src 为 self，不能走 blob: 工人
      mod.GlobalWorkerOptions.workerSrc = workerUrl
      return mod
    })
  }
  return pdfjsPromise
}

const scroller = ref<HTMLElement | null>(null)
const canvas = ref<HTMLCanvasElement | null>(null)
const page = ref(1)
const pageCount = ref(0)
const zoom = ref(1)
const loading = ref(true)
const error = ref('')

let doc: any = null
let renderToken = 0

async function renderPage(): Promise<void> {
  const target = canvas.value
  if (!doc || !target) return
  const token = ++renderToken
  try {
    const current = await doc.getPage(page.value)
    if (token !== renderToken) return
    const base = current.getViewport({ scale: 1 })
    // 先按容器宽度铺满，再乘用户缩放：默认"适应宽度"，与 Chrome 的初始视图一致
    // 扣掉 body 的左右 padding 和可能的滚动条余量：算太宽会让页面右侧被切掉
    const available = Math.max(240, (scroller.value?.clientWidth || 900) - 44)
    const fit = available / base.width
    const viewport = current.getViewport({ scale: Math.max(0.15, fit * zoom.value) })
    const dpr = window.devicePixelRatio || 1
    target.width = Math.floor(viewport.width * dpr)
    target.height = Math.floor(viewport.height * dpr)
    target.style.width = `${Math.floor(viewport.width)}px`
    target.style.height = `${Math.floor(viewport.height)}px`
    const ctx = target.getContext("2d")
    if (!ctx) return
    // v5+ 的 render 同时接受 canvas 与 canvasContext；两个都给，避免小版本差异
    const task = current.render({ canvasContext: ctx, canvas: target, viewport, transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined } as any)
    await task.promise
  } catch (err: any) {
    if (token === renderToken) error.value = 'PDF 渲染失败：' + (err?.message || '未知错误')
  }
}

async function loadDocument(): Promise<void> {
  const bytes = decodeBase64ToBytes(props.data)
  if (!bytes.length) { loading.value = false; error.value = '文件内容为空，无法预览'; return }
  try {
    const pdfjs = await loadPdfjs()
    doc = await pdfjs.getDocument({ data: bytes, useWorkerFetch: false }).promise
    pageCount.value = doc.numPages || 0
    loading.value = false
    await nextTick()
    await renderPage()
  } catch (err: any) {
    loading.value = false
    error.value = 'PDF 打不开：' + (err?.message || '文件可能已损坏')
  }
}

async function go(step: number): Promise<void> {
  const next = page.value + step
  if (next < 1 || next > pageCount.value) return
  page.value = next
  await renderPage()
  scroller.value?.scrollTo({ top: 0 })
}

async function setZoom(delta: number): Promise<void> {
  zoom.value = Math.min(3, Math.max(0.5, Number((zoom.value + delta).toFixed(2))))
  await renderPage()
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape') { event.preventDefault(); emit('close'); return }
  if (event.key === 'PageDown' || event.key === 'ArrowRight') { void go(1); return }
  if (event.key === 'PageUp' || event.key === 'ArrowLeft') { void go(-1) }
}

onMounted(() => {
  window.addEventListener('keydown', onKeydown)
  void loadDocument()
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeydown)
  renderToken++
  try { void doc?.destroy() } catch { /* 已销毁 */ }
  doc = null
})
</script>

<template>
  <div class="pdf-overlay" data-test="pdf-preview-overlay" role="dialog" aria-modal="true" :aria-label="`PDF 预览：${fileName}`">
    <header class="pdf-head">
      <AppIcon name="file" :size="15" />
      <span class="pdf-name" :title="fileName">{{ fileName }}</span>
      <span v-if="pageCount" class="pdf-count" data-test="pdf-page-count">{{ page }} / {{ pageCount }}</span>
      <div class="pdf-tools">
        <button type="button" class="pdf-btn" data-test="pdf-prev" :disabled="page <= 1" @click="go(-1)">上一页</button>
        <button type="button" class="pdf-btn" data-test="pdf-next" :disabled="!pageCount || page >= pageCount" @click="go(1)">下一页</button>
        <button type="button" class="pdf-btn" data-test="pdf-zoom-out" :disabled="zoom <= 0.5" @click="setZoom(-0.25)">－</button>
        <span class="pdf-zoom" data-test="pdf-zoom">{{ Math.round(zoom * 100) }}%</span>
        <button type="button" class="pdf-btn" data-test="pdf-zoom-in" :disabled="zoom >= 3" @click="setZoom(0.25)">＋</button>
        <button type="button" class="pdf-btn primary" data-test="pdf-close" @click="emit('close')"><AppIcon name="close" :size="13" />关闭</button>
      </div>
    </header>
    <div ref="scroller" class="pdf-body" data-test="pdf-body">
      <div v-if="loading" class="pdf-hint" data-test="pdf-loading">正在打开 PDF…</div>
      <div v-else-if="error" class="pdf-hint error" data-test="pdf-error">{{ error }}</div>
      <canvas v-show="!loading && !error" ref="canvas" class="pdf-canvas" data-test="pdf-canvas"></canvas>
    </div>
  </div>
</template>

<style scoped>
/* 不用 backdrop-filter：整屏毛玻璃叠在几千像素高的 PDF canvas 上会让合成器卡住
   （实测开着浮层时 CDP 截图会一直挂着），纯半透明底就够区分层级。 */
.pdf-overlay { position: fixed; inset: 0; z-index: 200; display: flex; flex-direction: column; background: rgba(32, 33, 36, .78); }
.pdf-head { flex: 0 0 auto; display: flex; align-items: center; gap: 8px; height: 44px; padding: 0 12px; background: #202124; color: #e8eaed; }
.pdf-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 12.5px; }
.pdf-count { flex: 0 0 auto; color: #9aa0a6; font-size: 11px; }
.pdf-tools { margin-left: auto; display: flex; align-items: center; gap: 6px; }
.pdf-btn { height: 26px; padding: 0 9px; display: inline-flex; align-items: center; gap: 4px; border: 1px solid #5f6368; border-radius: 6px; background: transparent; color: #e8eaed; font: inherit; font-size: 11px; cursor: pointer; }
.pdf-btn:hover:not(:disabled) { background: rgba(232, 234, 237, .14); }
.pdf-btn:disabled { opacity: .45; cursor: not-allowed; }
.pdf-btn.primary { border-color: #8ab4f8; color: #8ab4f8; }
.pdf-zoom { min-width: 40px; text-align: center; color: #9aa0a6; font-size: 11px; }
.pdf-body { flex: 1; min-height: 0; overflow: auto; display: flex; align-items: flex-start; justify-content: center; padding: 16px; }
.pdf-hint { margin: auto; color: #e8eaed; font-size: 12px; }
.pdf-hint.error { color: #f28b82; }
.pdf-canvas { align-self: flex-start; border-radius: 3px; background: #fff; box-shadow: 0 10px 30px -12px rgba(0, 0, 0, .6); }
/* 让浏览器把 canvas 当独立图层，避免每次滚动/缩放都重排整页 */
.pdf-canvas { will-change: transform; }
</style>

<script setup lang="ts">
/**
 * 下载全局视图（2026-12-10）。
 *
 * 为什么是独立页面而不是右侧栏页签：工具栏浮层负责"刚下完的几个文件"，
 * 全量列表（跨店铺、按状态/关键词筛、逐条清空）放在页面上，和 Chrome 的 chrome://downloads 一个思路；
 * 右侧栏此前就明确不承载下载（只放收藏/历史/环境），不为了这个功能把那个决定推翻。
 */
import { computed, onMounted, ref } from 'vue'
import { canControlDownload, downloadStateLabel, formatFileSize, isPdfFileName } from '@shared/browser-tools'
import AppIcon from '../../components/ui/AppIcon.vue'
import PdfPreviewOverlay from './PdfPreviewOverlay.vue'
import { useWorkspaceStore } from '../../stores/workspace'

const ws = useWorkspaceStore()

const downloadGroupChips: Array<{ key: 'all' | 'active' | 'done' | 'failed'; label: string }> = [
  { key: 'all', label: '全部' },
  { key: 'active', label: '进行中' },
  { key: 'done', label: '已完成' },
  { key: 'failed', label: '未完成' }
]
const queryDraft = ref(ws.downloadQuery)
const busyIds = ref<string[]>([])
const clearConfirming = ref(false)
const pdfPreview = ref<{ fileName: string; data: string } | null>(null)

const storeOptions = computed(() => ws.stores.filter(row => row.status !== 'archived'))
const activeCount = computed(() => ws.allDownloads.filter(row => canControlDownload(row.state)).length)

function isPdf(item: { fileName?: string }): boolean {
  return isPdfFileName(item?.fileName)
}

function shortUrl(value: string | null): string {
  if (!value) return ''
  try { return new URL(value).host } catch { return value }
}

function applyFilters(): void {
  ws.downloadQuery = queryDraft.value
  void ws.refreshAllDownloads()
}

function setGroup(key: 'all' | 'active' | 'done' | 'failed'): void {
  ws.downloadFilterGroup = key
  void ws.refreshAllDownloads()
}

function controlMessage(result: string): { text: string; kind: 'info' | 'error' } | null {
  if (result === 'paused') return { text: '已暂停下载', kind: 'info' }
  if (result === 'resumed') return { text: '已继续下载', kind: 'info' }
  if (result === 'cannot-resume') return { text: '该下载源不支持断点续传，只能重新下载', kind: 'error' }
  if (result === 'not-active') return { text: '该下载已结束或已不在本进程中，无法继续', kind: 'info' }
  return null
}

async function controlDownload(id: string, action: 'pause' | 'resume' | 'cancel'): Promise<void> {
  if (busyIds.value.includes(id)) return
  busyIds.value = [...busyIds.value, id]
  try {
    const res = await window.shopilot.download[action](id)
    if (!res.ok) { ws.toast('下载控制失败：' + (res.error?.message || '未知原因'), 'error'); return }
    const result = String((res.data as { result?: string } | null)?.result || '')
    const message = controlMessage(result)
    if (message) ws.toast(message.text, message.kind)
    await ws.refreshAllDownloads()
  } finally {
    busyIds.value = busyIds.value.filter(item => item !== id)
  }
}

async function openFile(id: string): Promise<void> {
  const res = await window.shopilot.download.open(id)
  if (!res.ok) { ws.toast('打开失败：' + (res.error?.message || '未知原因'), 'error'); return }
  const result = String((res.data as { result?: string; success?: boolean } | null)?.result || '')
  if (result === 'missing') { ws.toast('文件已被移动或删除', 'error'); return }
  if (result === 'blocked') { ws.toast('出于安全考虑，不在应用内直接启动可执行文件', 'error'); return }
}

async function showInFolder(id: string): Promise<void> {
  const res = await window.shopilot.download.showInFolder(id)
  if (!res.ok) { ws.toast('打开文件夹失败：' + (res.error?.message || '未知原因'), 'error'); return }
  const result = String((res.data as { result?: string } | null)?.result || '')
  if (result === 'missing') ws.toast('文件已被移动或删除', 'error')
}

async function preview(item: { id: string }): Promise<void> {
  const payload = await ws.readPdfPreview({ downloadId: item.id })
  if (payload) pdfPreview.value = payload
}

async function removeRecord(item: { id: string }): Promise<void> {
  const ok = await ws.removeDownloadRecord(item.id)
  if (ok) ws.toast('已从列表移除（文件保留）', 'info')
}

async function clearRecords(): Promise<void> {
  clearConfirming.value = false
  const cleared = await ws.clearDownloadRecords()
  ws.toast(cleared ? `已清空 ${cleared} 条下载记录（文件保留）` : '没有可清空的记录', cleared ? 'success' : 'info')
}

onMounted(() => { void ws.refreshAllDownloads() })
</script>

<template>
  <section class="downloads-page" data-test="downloads-page">
    <header class="dl-head">
      <div class="dl-title">
        <h1>下载</h1>
        <p>跨店铺的全部下载记录<template v-if="activeCount"> · {{ activeCount }} 个进行中</template></p>
      </div>
      <div class="dl-head-actions">
        <button type="button" class="dl-btn" data-test="downloads-refresh" @click="ws.refreshAllDownloads()"><AppIcon name="refresh" :size="13" />刷新</button>
        <button type="button" class="dl-btn danger" data-test="downloads-clear" :disabled="!ws.allDownloads.length" @click="clearConfirming = true">清空已结束</button>
      </div>
    </header>

    <div class="dl-filters">
      <input
        v-model="queryDraft"
        type="search"
        class="dl-search"
        data-test="downloads-search"
        placeholder="搜索文件名或来源地址"
        aria-label="搜索下载记录"
        @input="applyFilters"
      />
      <select v-model="ws.downloadFilterStoreId" class="dl-select" data-test="downloads-store-filter" aria-label="按店铺筛选" @change="applyFilters">
        <option value="">全部店铺</option>
        <option v-for="row in storeOptions" :key="row.id" :value="row.id">{{ row.name }}</option>
      </select>
      <div class="dl-chips" role="tablist" aria-label="按状态筛选">
        <button
          v-for="chip in downloadGroupChips"
          :key="chip.key"
          type="button"
          role="tab"
          class="dl-chip"
          :class="{ on: ws.downloadFilterGroup === chip.key }"
          :aria-selected="ws.downloadFilterGroup === chip.key"
          :data-test="`downloads-chip-${chip.key}`"
          @click="setGroup(chip.key)"
        >{{ chip.label }}</button>
      </div>
    </div>

    <div v-if="clearConfirming" class="dl-confirm" data-test="downloads-clear-confirm" role="alertdialog">
      <span>清空当前筛选下已结束的记录？文件不会被删除，进行中的下载不受影响。</span>
      <div class="dl-confirm-actions">
        <button type="button" class="dl-btn primary" data-test="downloads-clear-ok" @click="clearRecords">清空</button>
        <button type="button" class="dl-btn" data-test="downloads-clear-cancel" @click="clearConfirming = false">取消</button>
      </div>
    </div>

    <div v-if="ws.allDownloadsError" class="dl-empty" role="alert" data-test="downloads-error"><span>{{ ws.allDownloadsError }}</span></div>
    <div v-else-if="ws.allDownloadsLoading && !ws.allDownloads.length" class="dl-empty"><span>正在读取下载记录…</span></div>
    <div v-else-if="!ws.allDownloads.length" class="dl-empty" data-test="downloads-empty"><span>没有符合条件的下载</span></div>
    <ul v-else class="dl-list">
      <li v-for="item in ws.allDownloads" :key="item.id" class="dl-row" data-test="download-row">
        <span class="dl-icon"><AppIcon :name="isPdf(item) ? 'file' : 'download'" :size="16" /></span>
        <span class="dl-copy">
          <strong :title="item.fileName">{{ item.fileName }}</strong>
          <small>{{ item.storeName || '店铺已删除' }} · {{ downloadStateLabel(item.state) }} · {{ formatFileSize(item.sizeBytes) }}<template v-if="item.pageUrl"> · {{ shortUrl(item.pageUrl) }}</template></small>
        </span>
        <span class="dl-actions">
          <template v-if="canControlDownload(item.state)">
            <button type="button" class="dl-btn" data-test="download-row-pause" :disabled="busyIds.includes(item.id)" @click="controlDownload(item.id, item.state === 'paused' ? 'resume' : 'pause')">{{ item.state === 'paused' ? '继续' : '暂停' }}</button>
            <button type="button" class="dl-btn danger" data-test="download-row-cancel" :disabled="busyIds.includes(item.id)" @click="controlDownload(item.id, 'cancel')">取消</button>
          </template>
          <template v-else>
            <button v-if="item.state === 'completed' && isPdf(item)" type="button" class="dl-btn" data-test="download-row-preview" @click="preview(item)">预览</button>
            <button v-if="item.state === 'completed'" type="button" class="dl-btn" data-test="download-row-open" @click="openFile(item.id)">打开</button>
            <button type="button" class="dl-btn" data-test="download-row-folder" @click="showInFolder(item.id)">位置</button>
          </template>
          <button type="button" class="dl-remove" title="从列表中移除（不删除文件）" aria-label="从列表中移除" data-test="download-row-remove" @click="removeRecord(item)"><AppIcon name="close" :size="13" /></button>
        </span>
      </li>
    </ul>

    <PdfPreviewOverlay v-if="pdfPreview" :file-name="pdfPreview.fileName" :data="pdfPreview.data" @close="pdfPreview = null" />
  </section>
</template>

<style scoped>
.downloads-page { min-width: 0; height: 100%; overflow: auto; padding: 22px 24px 32px; background: #fff; }
.downloads-page > * { max-width: 1080px; margin-left: auto; margin-right: auto; }
.dl-head { display: flex; align-items: flex-end; justify-content: space-between; gap: 12px; margin-bottom: 14px; }
.dl-title h1 { margin: 0; color: #202124; font-size: 18px; font-weight: 700; }
.dl-title p { margin: 4px 0 0; color: #5f6368; font-size: 12px; }
.dl-head-actions { display: flex; gap: 8px; }
.dl-btn { height: 28px; padding: 0 10px; display: inline-flex; align-items: center; gap: 4px; border: 1px solid #dadce0; border-radius: 6px; background: #fff; color: #3c4043; font: inherit; font-size: 11.5px; cursor: pointer; }
.dl-btn:hover:not(:disabled) { background: rgba(60, 64, 67, .06); }
.dl-btn:disabled { opacity: .5; cursor: not-allowed; }
.dl-btn.primary { border-color: #6d4aff; color: #4a2bd8; }
.dl-btn.danger { border-color: #f3b3ae; color: #c5221f; }
.dl-filters { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-bottom: 12px; }
.dl-search { flex: 1; min-width: 220px; height: 30px; padding: 0 10px; border: 1px solid #dadce0; border-radius: 7px; font: inherit; font-size: 12px; }
.dl-search:focus { outline: none; border-color: #6d4aff; box-shadow: 0 0 0 3px rgba(109, 74, 255, .10); }
.dl-select { height: 30px; padding: 0 8px; border: 1px solid #dadce0; border-radius: 7px; background: #fff; color: #3c4043; font: inherit; font-size: 12px; }
.dl-chips { display: flex; gap: 4px; }
.dl-chip { height: 26px; padding: 0 10px; border: 1px solid transparent; border-radius: 13px; background: rgba(60, 64, 67, .06); color: #5f6368; font: inherit; font-size: 11.5px; cursor: pointer; }
.dl-chip.on { background: rgba(109, 74, 255, .12); border-color: rgba(109, 74, 255, .35); color: #4a2bd8; }
.dl-confirm { padding: 10px 12px; border: 1px solid #f3b3ae; border-radius: 8px; background: #fef7f6; color: #a8610b; font-size: 12px; line-height: 1.5; margin-bottom: 12px; }
.dl-confirm-actions { display: flex; gap: 8px; margin-top: 8px; }
.dl-empty { padding: 28px 0; color: #5f6368; font-size: 12px; text-align: center; }
.dl-list { list-style: none; margin: 0; padding: 0; }
.dl-row { display: flex; align-items: center; gap: 10px; padding: 9px 6px; border-bottom: 1px solid rgba(60, 64, 67, .08); }
.dl-icon { flex: 0 0 auto; color: #5f6368; }
.dl-copy { min-width: 0; flex: 1; display: flex; flex-direction: column; gap: 2px; }
.dl-copy strong { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: #202124; font-size: 12.5px; font-weight: 600; }
.dl-copy small { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: #5f6368; font-size: 11px; }
.dl-actions { flex: 0 0 auto; display: flex; align-items: center; gap: 6px; }
.dl-remove { width: 22px; height: 22px; display: grid; place-items: center; border: 0; border-radius: 5px; background: transparent; color: #5f6368; cursor: pointer; }
.dl-remove:hover { background: rgba(197, 34, 31, .10); color: #c5221f; }
</style>

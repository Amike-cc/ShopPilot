<script setup lang="ts">
/**
 * 书签全局视图（2026-12-10）。
 *
 * 右侧栏「收藏」是按当前店铺可见性列的（该店 + 全局），单店视角下看不到别家收藏过什么；
 * 这里把**所有店铺 + 全局**的收藏按「店铺 → 文件夹 → 书签」摊开，支持搜索、迁移文件夹与增删改，
 * 和下载页同一思路（host 页 shopilot://bookmarks），不占右侧栏。
 */
import { computed, onMounted, ref } from 'vue'
import AppIcon from '../../components/ui/AppIcon.vue'
import { useWorkspaceStore } from '../../stores/workspace'

type ScopeFolder = { id: string; name: string }
type ScopeItem = { id: string; title: string; url: string; folderId: string | null; storeId: string | null }
interface ScopeGroup {
  key: string
  storeId: string | null
  name: string
  folders: Array<{ folder: ScopeFolder; items: ScopeItem[] }>
  rootItems: ScopeItem[]
}

const emit = defineEmits<{ 'open-bookmark': [payload: { url: string; storeId: string | null }] }>()
const ws = useWorkspaceStore()

const queryDraft = ref(ws.bookmarkQuery)
const creating = ref(false)
const creatingFolder = ref(false)
const newTitle = ref('')
const newUrl = ref('')
const newScope = ref('')
const newFolderId = ref('')
const newFolderName = ref('')
const newFolderScope = ref('')
const editingId = ref<string | null>(null)
const editTitle = ref('')
const editUrl = ref('')
const editFolderId = ref('')
const renamingFolderId = ref<string | null>(null)
const folderRenameDraft = ref('')

const storeOptions = computed(() => ws.stores.filter(row => row.status !== 'archived'))

function scopeName(storeId: string | null): string {
  if (!storeId) return '全局收藏'
  const store = ws.stores.find(row => row.id === storeId)
  return store ? `${store.name}（${store.platform}）` : '店铺已删除'
}

/** 某个作用域下可选的文件夹（全局书签只能进全局文件夹，店铺书签只能进该店文件夹） */
function foldersFor(storeId: string | null): ScopeFolder[] {
  return ws.allBookmarkFolders
    .filter(folder => (folder.storeId || null) === (storeId || null))
    .map(folder => ({ id: folder.id, name: folder.name }))
}

/** 按「作用域 → 文件夹 / 根级」分组；全局排最前，其余按店铺名 */
const scopeGroups = computed<ScopeGroup[]>(() => {
  const map = new Map<string, ScopeGroup>()
  const ensure = (storeId: string | null): ScopeGroup => {
    const key = storeId || ''
    const existing = map.get(key)
    if (existing) return existing
    const group: ScopeGroup = { key, storeId, name: scopeName(storeId), folders: [], rootItems: [] }
    map.set(key, group)
    return group
  }
  for (const folder of ws.allBookmarkFolders) {
    ensure(folder.storeId || null).folders.push({ folder: { id: folder.id, name: folder.name }, items: [] })
  }
  for (const item of ws.allBookmarks) {
    const group = ensure(item.storeId || null)
    const target = item.folderId ? group.folders.find(entry => entry.folder.id === item.folderId) : null
    if (target) target.items.push(item)
    else group.rootItems.push(item)
  }
  const groups = [...map.values()]
  // 搜索时把"整块都没命中"的店铺/文件夹收掉，否则结果里全是空标题
  const visible = ws.bookmarkQuery.trim()
    ? groups.filter(group => group.rootItems.length > 0 || group.folders.some(entry => entry.items.length > 0))
    : groups
  return visible.sort((a, b) => (a.storeId ? 1 : 0) - (b.storeId ? 1 : 0) || a.name.localeCompare(b.name, 'zh-Hans-CN'))
})

function shortUrl(value: string): string {
  try { return new URL(value).host } catch { return value }
}

function applyFilters(): void {
  ws.bookmarkQuery = queryDraft.value
  void ws.refreshAllBookmarks()
}

function resetCreate(): void {
  creating.value = false
  newTitle.value = ''
  newUrl.value = ''
  newScope.value = ''
  newFolderId.value = ''
}

async function submitCreate(): Promise<void> {
  const title = newTitle.value.trim()
  const url = newUrl.value.trim()
  if (!title || !url) { ws.toast('标题和网址都要填', 'info'); return }
  if (!/^https?:\/\//i.test(url)) { ws.toast('网址必须是 http/https', 'error'); return }
  const res = await window.shopilot.bookmark.create({
    title,
    url,
    ...(newScope.value ? { storeId: newScope.value } : {}),
    ...(newFolderId.value ? { folderId: newFolderId.value } : {})
  })
  if (!res.ok) { ws.toast('新建收藏失败：' + res.error.message, 'error'); return }
  resetCreate()
  await Promise.all([ws.refreshAllBookmarks(), ws.refreshBookmarks()])
  ws.toast('已新建收藏', 'success')
}

function startEdit(item: ScopeItem): void {
  editingId.value = item.id
  editTitle.value = item.title
  editUrl.value = item.url
  editFolderId.value = item.folderId || ''
}

async function submitEdit(item: ScopeItem): Promise<void> {
  const title = editTitle.value.trim()
  const url = editUrl.value.trim()
  if (!title || !url) { ws.toast('标题和网址都要填', 'info'); return }
  if (!/^https?:\/\//i.test(url)) { ws.toast('网址必须是 http/https', 'error'); return }
  const res = await window.shopilot.bookmark.update({
    bookmarkId: item.id,
    title,
    url,
    folderId: editFolderId.value || null
  })
  if (!res.ok) { ws.toast('保存收藏失败：' + res.error.message, 'error'); return }
  editingId.value = null
  await Promise.all([ws.refreshAllBookmarks(), ws.refreshBookmarks()])
  ws.toast('已保存', 'success')
}

async function remove(item: ScopeItem): Promise<void> {
  const res = await window.shopilot.bookmark.delete(item.id)
  if (!res.ok) { ws.toast('删除收藏失败：' + res.error.message, 'error'); return }
  await Promise.all([ws.refreshAllBookmarks(), ws.refreshBookmarks()])
  ws.toast('已删除收藏', 'info')
}

async function submitFolder(): Promise<void> {
  const name = newFolderName.value.trim()
  if (!name) { ws.toast('文件夹名称不能为空', 'info'); return }
  const res = await window.shopilot.bookmark.folderCreate({
    name,
    ...(newFolderScope.value ? { storeId: newFolderScope.value } : {})
  })
  if (!res.ok) { ws.toast('新建文件夹失败：' + res.error.message, 'error'); return }
  creatingFolder.value = false
  newFolderName.value = ''
  newFolderScope.value = ''
  await ws.refreshAllBookmarks()
  ws.toast('已新建文件夹', 'success')
}

async function submitRenameFolder(folderId: string): Promise<void> {
  const name = folderRenameDraft.value.trim()
  if (!name) { ws.toast('文件夹名称不能为空', 'info'); return }
  const res = await window.shopilot.bookmark.folderRename(folderId, name)
  if (!res.ok) { ws.toast('重命名失败：' + res.error.message, 'error'); return }
  renamingFolderId.value = null
  await ws.refreshAllBookmarks()
}

async function removeFolder(folderId: string): Promise<void> {
  const res = await window.shopilot.bookmark.folderDelete(folderId)
  if (!res.ok) { ws.toast('删除文件夹失败：' + res.error.message, 'error'); return }
  await Promise.all([ws.refreshAllBookmarks(), ws.refreshBookmarks()])
  ws.toast('已删除文件夹（里面的收藏回到根级）', 'info')
}

onMounted(() => { void ws.refreshAllBookmarks() })
</script>

<template>
  <section class="bookmarks-page" data-test="bookmarks-page">
    <header class="bm-head">
      <div class="bm-title">
        <h1>收藏</h1>
        <p>全部店铺的收藏与文件夹</p>
      </div>
      <div class="bm-head-actions">
        <button type="button" class="bm-btn" data-test="bookmarks-new" @click="creating = !creating; creatingFolder = false">新建收藏</button>
        <button type="button" class="bm-btn" data-test="bookmarks-new-folder" @click="creatingFolder = !creatingFolder; creating = false">新建文件夹</button>
        <button type="button" class="bm-btn" data-test="bookmarks-refresh" @click="ws.refreshAllBookmarks()"><AppIcon name="refresh" :size="13" />刷新</button>
      </div>
    </header>

    <form v-if="creating" class="bm-form" data-test="bookmarks-create-form" @submit.prevent="submitCreate">
      <input v-model="newTitle" maxlength="300" placeholder="标题" data-test="bookmarks-new-title" />
      <input v-model="newUrl" spellcheck="false" placeholder="网址（http/https）" data-test="bookmarks-new-url" />
      <select v-model="newScope" aria-label="归属店铺" data-test="bookmarks-new-scope" @change="newFolderId = ''">
        <option value="">全局</option>
        <option v-for="row in storeOptions" :key="row.id" :value="row.id">{{ row.name }}</option>
      </select>
      <select v-model="newFolderId" aria-label="所属文件夹" data-test="bookmarks-new-folder">
        <option value="">（根级）</option>
        <option v-for="folder in foldersFor(newScope || null)" :key="folder.id" :value="folder.id">{{ folder.name }}</option>
      </select>
      <button type="submit" class="bm-btn primary" data-test="bookmarks-new-save">保存</button>
      <button type="button" class="bm-btn" @click="resetCreate">取消</button>
    </form>

    <form v-if="creatingFolder" class="bm-form" data-test="bookmarks-folder-form" @submit.prevent="submitFolder">
      <input v-model="newFolderName" maxlength="80" placeholder="文件夹名称" data-test="bookmarks-folder-name" />
      <select v-model="newFolderScope" aria-label="文件夹归属" data-test="bookmarks-folder-scope">
        <option value="">全局</option>
        <option v-for="row in storeOptions" :key="row.id" :value="row.id">{{ row.name }}</option>
      </select>
      <button type="submit" class="bm-btn primary" data-test="bookmarks-folder-save">保存</button>
      <button type="button" class="bm-btn" @click="creatingFolder = false">取消</button>
    </form>

    <div class="bm-filters">
      <input
        v-model="queryDraft"
        type="search"
        class="bm-search"
        data-test="bookmarks-search"
        placeholder="搜索标题或网址"
        aria-label="搜索收藏"
        @input="applyFilters"
      />
      <select v-model="ws.bookmarkFilterStoreId" class="bm-select" data-test="bookmarks-store-filter" aria-label="按店铺筛选" @change="applyFilters">
        <option value="">全部店铺</option>
        <option v-for="row in storeOptions" :key="row.id" :value="row.id">{{ row.name }}</option>
      </select>
    </div>

    <div v-if="ws.allBookmarksError" class="bm-empty" role="alert" data-test="bookmarks-error"><span>{{ ws.allBookmarksError }}</span></div>
    <div v-else-if="ws.allBookmarksLoading && !scopeGroups.length" class="bm-empty"><span>正在读取收藏…</span></div>
    <div v-else-if="!scopeGroups.length" class="bm-empty" data-test="bookmarks-empty"><span>还没有收藏</span></div>

    <template v-else>
      <section v-for="group in scopeGroups" :key="group.key" class="bm-scope" data-test="bookmarks-scope">
      <h2 class="bm-scope-title" data-test="bookmarks-scope-name">{{ group.name }}</h2>

      <div v-for="entry in group.folders" :key="entry.folder.id" class="bm-folder" data-test="bookmarks-folder">
        <div class="bm-folder-head">
          <AppIcon name="folder" :size="14" />
          <template v-if="renamingFolderId === entry.folder.id">
            <input v-model="folderRenameDraft" maxlength="80" class="bm-inline-input" data-test="bookmarks-folder-rename-input" />
            <button type="button" class="bm-btn primary" data-test="bookmarks-folder-rename-save" @click="submitRenameFolder(entry.folder.id)">保存</button>
            <button type="button" class="bm-btn" @click="renamingFolderId = null">取消</button>
          </template>
          <template v-else>
            <strong>{{ entry.folder.name }}</strong>
            <span class="bm-count">{{ entry.items.length }}</span>
            <span class="bm-folder-actions">
              <button type="button" class="bm-link" data-test="bookmarks-folder-rename" @click="renamingFolderId = entry.folder.id; folderRenameDraft = entry.folder.name">重命名</button>
              <button type="button" class="bm-link danger" data-test="bookmarks-folder-delete" @click="removeFolder(entry.folder.id)">删除</button>
            </span>
          </template>
        </div>
        <div v-if="!entry.items.length" class="bm-folder-empty">空文件夹</div>
        <ul class="bm-list">
          <li v-for="item in entry.items" :key="item.id" class="bm-row" data-test="bookmarks-row">
            <template v-if="editingId === item.id">
              <input v-model="editTitle" class="bm-inline-input" maxlength="300" data-test="bookmarks-edit-title" />
              <input v-model="editUrl" class="bm-inline-input" spellcheck="false" data-test="bookmarks-edit-url" />
              <select v-model="editFolderId" class="bm-select" data-test="bookmarks-edit-folder" aria-label="所属文件夹">
                <option value="">（根级）</option>
                <option v-for="folder in foldersFor(item.storeId || null)" :key="folder.id" :value="folder.id">{{ folder.name }}</option>
              </select>
              <button type="button" class="bm-btn primary" data-test="bookmarks-edit-save" @click="submitEdit(item)">保存</button>
              <button type="button" class="bm-btn" @click="editingId = null">取消</button>
            </template>
            <template v-else>
              <button type="button" class="bm-open" :title="item.url" data-test="bookmarks-open" @click="emit('open-bookmark', { url: item.url, storeId: item.storeId })">
                <strong>{{ item.title || item.url }}</strong>
                <small>{{ shortUrl(item.url) }}</small>
              </button>
              <button type="button" class="bm-btn" data-test="bookmarks-edit" @click="startEdit(item)">编辑</button>
              <button type="button" class="bm-remove" title="删除收藏" aria-label="删除收藏" data-test="bookmarks-remove" @click="remove(item)"><AppIcon name="close" :size="13" /></button>
            </template>
          </li>
        </ul>
      </div>

      <div v-if="group.rootItems.length" class="bm-folder">
        <div class="bm-folder-head"><AppIcon name="bookmark" :size="14" /><strong>根级</strong><span class="bm-count">{{ group.rootItems.length }}</span></div>
        <ul class="bm-list">
          <li v-for="item in group.rootItems" :key="item.id" class="bm-row" data-test="bookmarks-row">
            <template v-if="editingId === item.id">
              <input v-model="editTitle" class="bm-inline-input" maxlength="300" data-test="bookmarks-edit-title" />
              <input v-model="editUrl" class="bm-inline-input" spellcheck="false" data-test="bookmarks-edit-url" />
              <select v-model="editFolderId" class="bm-select" data-test="bookmarks-edit-folder" aria-label="所属文件夹">
                <option value="">（根级）</option>
                <option v-for="folder in foldersFor(item.storeId || null)" :key="folder.id" :value="folder.id">{{ folder.name }}</option>
              </select>
              <button type="button" class="bm-btn primary" data-test="bookmarks-edit-save" @click="submitEdit(item)">保存</button>
              <button type="button" class="bm-btn" @click="editingId = null">取消</button>
            </template>
            <template v-else>
              <button type="button" class="bm-open" :title="item.url" data-test="bookmarks-open" @click="emit('open-bookmark', { url: item.url, storeId: item.storeId })">
                <strong>{{ item.title || item.url }}</strong>
                <small>{{ shortUrl(item.url) }}</small>
              </button>
              <button type="button" class="bm-btn" data-test="bookmarks-edit" @click="startEdit(item)">编辑</button>
              <button type="button" class="bm-remove" title="删除收藏" aria-label="删除收藏" data-test="bookmarks-remove" @click="remove(item)"><AppIcon name="close" :size="13" /></button>
            </template>
          </li>
        </ul>
        </div>
      </section>
    </template>
  </section>
</template>

<style scoped>
.bookmarks-page { min-width: 0; height: 100%; overflow: auto; padding: 22px 24px 32px; background: #fff; }
.bookmarks-page > * { max-width: 1080px; margin-left: auto; margin-right: auto; }
.bm-head { display: flex; align-items: flex-end; justify-content: space-between; gap: 12px; margin-bottom: 14px; }
.bm-title h1 { margin: 0; color: #202124; font-size: 18px; font-weight: 700; }
.bm-title p { margin: 4px 0 0; color: #5f6368; font-size: 12px; }
.bm-head-actions { display: flex; gap: 8px; }
.bm-btn { height: 28px; padding: 0 10px; display: inline-flex; align-items: center; gap: 4px; border: 1px solid #dadce0; border-radius: 6px; background: #fff; color: #3c4043; font: inherit; font-size: 11.5px; cursor: pointer; }
.bm-btn:hover:not(:disabled) { background: rgba(60, 64, 67, .06); }
.bm-btn.primary { border-color: #6d4aff; color: #4a2bd8; }
.bm-form { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; padding: 10px 12px; margin-bottom: 12px; border: 1px solid #dadce0; border-radius: 8px; background: #fafafa; }
.bm-form input { flex: 1; min-width: 160px; height: 28px; padding: 0 8px; border: 1px solid #dadce0; border-radius: 6px; font: inherit; font-size: 12px; }
.bm-filters { display: flex; gap: 8px; margin-bottom: 14px; }
.bm-search { flex: 1; min-width: 220px; height: 30px; padding: 0 10px; border: 1px solid #dadce0; border-radius: 7px; font: inherit; font-size: 12px; }
.bm-search:focus { outline: none; border-color: #6d4aff; box-shadow: 0 0 0 3px rgba(109, 74, 255, .10); }
.bm-select { height: 28px; padding: 0 8px; border: 1px solid #dadce0; border-radius: 6px; background: #fff; color: #3c4043; font: inherit; font-size: 11.5px; }
.bm-empty { padding: 28px 0; color: #5f6368; font-size: 12px; text-align: center; }
.bm-scope { margin-bottom: 18px; }
.bm-scope-title { margin: 0 0 8px; color: #202124; font-size: 13px; font-weight: 700; }
.bm-folder { margin-bottom: 10px; padding-left: 2px; }
.bm-folder-head { display: flex; align-items: center; gap: 6px; color: #5f6368; font-size: 11.5px; }
.bm-folder-head strong { color: #3c4043; }
.bm-count { padding: 0 6px; border-radius: 9px; background: rgba(60, 64, 67, .08); color: #5f6368; font-size: 10.5px; }
.bm-folder-actions { margin-left: auto; display: flex; gap: 8px; }
.bm-link { padding: 0; border: 0; background: transparent; color: #1a73e8; font: inherit; font-size: 11px; cursor: pointer; }
.bm-link.danger { color: #c5221f; }
.bm-folder-empty { padding: 6px 0 6px 20px; color: #80868b; font-size: 11px; }
.bm-list { list-style: none; margin: 4px 0 0; padding: 0; }
.bm-row { display: flex; align-items: center; gap: 8px; padding: 6px 4px 6px 20px; border-bottom: 1px solid rgba(60, 64, 67, .08); }
.bm-open { min-width: 0; flex: 1; display: flex; flex-direction: column; gap: 2px; padding: 0; border: 0; background: transparent; text-align: left; cursor: pointer; }
.bm-open strong { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: #202124; font-size: 12.5px; font-weight: 600; }
.bm-open small { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: #5f6368; font-size: 11px; }
.bm-inline-input { flex: 1; min-width: 120px; height: 26px; padding: 0 8px; border: 1px solid #dadce0; border-radius: 6px; font: inherit; font-size: 11.5px; }
.bm-remove { width: 22px; height: 22px; display: grid; place-items: center; border: 0; border-radius: 5px; background: transparent; color: #5f6368; cursor: pointer; }
.bm-remove:hover { background: rgba(197, 34, 31, .10); color: #c5221f; }
</style>

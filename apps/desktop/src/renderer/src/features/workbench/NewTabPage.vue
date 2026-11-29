<template>
  <section class="chrome-newtab" data-test="chrome-newtab">
    <div class="nt-wrap">
      <div class="nt-brand">
        <div class="nt-mark">S</div>
        <strong>ShopPilot</strong>
        <span>多平台经营工作台 · 从店铺或工作台开始</span>
      </div>

      <button type="button" class="nt-search" data-test="chrome-newtab-search" @click="$emit('command')">
        <AppIcon name="search" :size="18" />
        <span>搜索店铺、功能，或输入网址</span>
        <kbd>Ctrl K</kbd>
      </button>

      <div class="nt-section">
        <div class="nt-head"><h2>常用店铺</h2><button type="button" @click="$emit('navigate', 'stores')">管理店铺</button></div>
        <div class="store-grid">
          <button
            v-for="store in stores"
            :key="store.id"
            type="button"
            class="store-card"
            :data-test="'chrome-newtab-store-' + store.id"
            @click="$emit('open-store', store.id)"
          >
            <span class="store-avatar" :style="{ background: platformColor(store.platform) }">{{ store.name.slice(0, 1) }}</span>
            <span class="store-copy">
              <b>{{ store.name }}</b>
              <small>{{ store.platform }} · {{ store.status === 'online' ? '在线' : store.status === 'needs_login' ? '需登录' : '离线' }}</small>
            </span>
          </button>
          <button v-if="!stores.length" type="button" class="store-card empty" @click="$emit('add-store')">
            <span class="store-avatar" style="background:#6d4aff">+</span>
            <span class="store-copy"><b>添加店铺</b><small>登录第一个平台店铺</small></span>
          </button>
        </div>
      </div>

      <div class="nt-section">
        <div class="nt-head"><h2>工作台</h2><button type="button" @click="$emit('navigate', 'apps')">全部应用</button></div>
        <div class="app-grid">
          <button v-for="app in apps" :key="app.key" type="button" class="app-tile" :data-test="'chrome-newtab-app-' + app.key" @click="$emit('navigate', app.key)">
            <span class="app-ic" :class="{ violet: app.violet }"><AppIcon :name="app.icon" :size="17" /></span>
            {{ app.label }}
          </button>
        </div>
      </div>

      <p class="nt-foot">Ctrl+K 搜索 · Ctrl+T 新标签页 · 每个店铺独立会话，互不影响</p>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import AppIcon from '../../components/ui/AppIcon.vue'
import { useWorkspaceStore } from '../../stores/workspace'
import { isModuleInstalled } from './use-app-modules'

defineEmits<{
  'open-store': [storeId: string]
  navigate: [page: string]
  command: []
  'add-store': []
}>()

const ws = useWorkspaceStore()
const stores = computed(() => ws.stores.filter(store => store.status !== 'archived').slice(0, 4))

const allApps = [
  { key: 'overview', label: '经营总览', icon: 'home' },
  { key: 'analytics', label: '数据分析', icon: 'chart' },
  { key: 'invoices', label: '发票中心', icon: 'receipt', module: 'invoices' },
  { key: 'tax', label: '涉税信息', icon: 'percent', module: 'tax' },
  { key: 'assistant', label: 'AI 助手', icon: 'sparkles', module: 'ai-assistant', violet: true },
  { key: 'chat-image', label: '对话生图', icon: 'image', module: 'ai-chat-image', violet: true },
  { key: 'product-main', label: '商品主图', icon: 'box', module: 'ai-product-main', violet: true },
  { key: 'assets', label: '素材库', icon: 'folder', module: 'ai-assets' },
  { key: 'apps', label: '应用商城', icon: 'grid' },
  { key: 'settings', label: '设置中心', icon: 'settings' }
]
const apps = computed(() => allApps.filter(app => !app.module || isModuleInstalled(app.module)))

function platformColor(platform: string): string {
  if (platform.includes('抖')) return '#fe2c55'
  if (platform.includes('拼')) return '#e02e24'
  if (platform.includes('微信')) return '#07c160'
  if (platform.includes('快手')) return '#ff5000'
  return '#6d4aff'
}
</script>

<style scoped>
.chrome-newtab { min-height: 100%; padding: 48px 24px 40px; background: radial-gradient(700px 360px at 50% -10%, rgba(109, 74, 255, .10), transparent 65%), #fff; color: #202124; }
.nt-wrap { width: min(780px, 100%); margin: 0 auto; }
.nt-brand { display: flex; flex-direction: column; align-items: center; gap: 9px; margin-bottom: 20px; }
.nt-mark { width: 46px; height: 46px; border-radius: 14px; display: grid; place-items: center; background: linear-gradient(145deg, #7c5cff, #4a2bd8); color: #fff; font-size: 20px; font-weight: 800; box-shadow: 0 12px 26px -12px rgba(109, 74, 255, .9); }
.nt-brand strong { font-size: 20px; letter-spacing: -.4px; }
.nt-brand span { color: #5f6368; font-size: 12px; }
.nt-search { width: 100%; height: 46px; display: flex; align-items: center; gap: 10px; padding: 0 8px 0 16px; margin-bottom: 28px; border: 1px solid #dadce0; border-radius: 23px; background: #fff; color: #5f6368; font: inherit; font-size: 13px; text-align: left; cursor: text; box-shadow: 0 8px 24px -18px rgba(32, 38, 50, .35); }
.nt-search span { flex: 1; color: #80868b; }
.nt-search kbd { padding: 3px 7px; border-radius: 5px; border: 1px solid #dadce0; color: #5f6368; font-size: 10px; font-family: inherit; }
.nt-section { margin-bottom: 22px; }
.nt-head { display: flex; align-items: center; margin-bottom: 10px; }
.nt-head h2 { margin: 0; color: #5f6368; font-size: 12px; font-weight: 600; }
.nt-head button { margin-left: auto; border: 0; background: transparent; color: #6d4aff; font: inherit; font-size: 11px; cursor: pointer; }
.store-grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 10px; }
.store-card { display: flex; align-items: center; gap: 10px; padding: 11px 12px; border: 1px solid #e8eaed; border-radius: 10px; background: #fff; color: #202124; font: inherit; text-align: left; cursor: pointer; }
.store-card:hover { border-color: #6d4aff; box-shadow: 0 6px 18px -12px rgba(109, 74, 255, .55); }
.store-avatar { width: 36px; height: 36px; border-radius: 10px; flex: 0 0 auto; display: grid; place-items: center; color: #fff; font-size: 13px; font-weight: 700; }
.store-copy { min-width: 0; display: flex; flex-direction: column; gap: 3px; }
.store-copy b { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 12px; }
.store-copy small { color: #5f6368; font-size: 10px; }
.app-grid { display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); gap: 6px; }
.app-tile { display: flex; flex-direction: column; align-items: center; gap: 7px; padding: 11px 4px; border: 0; border-radius: 10px; background: transparent; color: #3c4043; font: inherit; font-size: 11px; cursor: pointer; }
.app-tile:hover { background: rgba(60, 64, 67, .07); }
.app-ic { width: 36px; height: 36px; display: grid; place-items: center; border-radius: 10px; background: #f1f3f4; color: #3c4043; }
.app-ic.violet { background: #f1edff; color: #5b3df5; }
.nt-foot { margin: 18px 0 0; text-align: center; color: #80868b; font-size: 10.5px; }
@media (max-width: 1180px) { .store-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); } .app-grid { grid-template-columns: repeat(4, minmax(0, 1fr)); } }
</style>

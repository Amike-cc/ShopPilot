<template>
  <section
    :class="['dashboard-shell', { 'workspace-hidden': !props.active }]"
    data-test="dashboard-home"
  >
    <div class="dashboard-browser-host active" data-test="dashboard-browser-host">
    <DashboardBrowserSurface
      :active="props.active"
      :app-active="chromeAppActive"
      :active-app="activePage"
      :app-tabs="chromeAppTabs"
      @navigate-app="openAppTab"
      @navigate-browser="showBrowserPage"
      @close-app-tab="closeAppTab"
      @new-tab="openNewTab"
      @open-store="openStoreFromPage"
      @open-url="openUrlFromChrome"
      @open-store-manager="navigateTo('stores')"
      @add-store="openStoreCreate"
      @open-settings="openSettingsTab"
    >
      <template #toolbar-actions>
        <div class="chrome-apps-wrap">
          <button type="button" class="chrome-tool-btn" data-test="chrome-apps-btn" title="应用" @click.stop="appLauncherOpen = !appLauncherOpen">
            <AppIcon name="apps" :size="18" />
          </button>
          <div v-show="appLauncherOpen" class="chrome-popover chrome-apps-menu" data-test="chrome-apps-menu" @click.stop>
            <div class="chrome-popover-label">工作台</div>
            <button
              v-for="item in visibleNavItems"
              :key="item.key"
              type="button"
              class="chrome-menu-item dashboard-nav-item"
              :data-test="`nav-${item.key}`"
              @click="chooseAppFromMenu(item.key)"
            >
              <AppIcon :name="item.icon" :size="15" /><span>{{ item.label }}</span>
            </button>
            <div class="chrome-popover-sep"></div>
            <button type="button" class="chrome-menu-item" data-test="settings-open-btn" @click="chooseAppFromMenu('settings')">
              <AppIcon name="settings" :size="15" /><span>设置中心</span>
            </button>
          </div>
        </div>
        <div class="chrome-extensions-wrap">
          <button type="button" class="chrome-tool-btn" data-test="chrome-extensions-btn" :aria-expanded="extensionsMenuOpen" title="扩展程序" @click.stop="toggleExtensionsMenu">
            <AppIcon name="puzzle" :size="17" />
            <i v-if="extensionMenuMaster && extensionMenuEnabledCount" class="chrome-tool-dot"></i>
          </button>
          <div v-show="extensionsMenuOpen" class="chrome-popover chrome-extensions-menu" data-test="chrome-extensions-menu" @click.stop>
            <div class="chrome-popover-label">扩展程序</div>
            <div v-if="!extensionMenuMaster && extensionMenuItems.length" class="chrome-extensions-note">扩展总开关已关闭，扩展不会加载到店铺页面。</div>
            <button v-if="!extensionMenuMaster && extensionMenuItems.length" type="button" class="chrome-menu-item" data-test="chrome-extensions-enable-master" @click="enableExtensionsMasterFromMenu">开启扩展总开关</button>
            <div v-if="extensionsMenuLoading" class="chrome-extensions-note">正在读取扩展…</div>
            <div v-else-if="!extensionMenuItems.length" class="chrome-extensions-note">暂无扩展。可加载本地已解压的扩展程序。</div>
            <button
              v-for="item in extensionMenuItems"
              :key="item.id"
              type="button"
              class="chrome-extensions-row"
              :class="{ on: item.enabled }"
              :disabled="!extensionMenuMaster || item.status === 'invalid'"
              :data-test="'chrome-extension-row-' + item.id"
              :title="item.loadError || (extensionMenuMaster ? (item.enabled ? '点击停用' : '点击启用') : '请先开启扩展总开关')"
              @click="toggleExtensionFromMenu(item)"
            >
              <span class="chrome-extensions-icon"><AppIcon name="puzzle" :size="15" /></span>
              <span class="chrome-extensions-copy"><b>{{ item.name }}</b><small>{{ item.loadError || `${item.enabled ? '已启用' : '已停用'} · v${item.version}${item.requestsHeaders ? ' · 可改请求头' : ''}` }}</small></span>
              <span class="chrome-extensions-switch" :class="{ on: item.enabled }"><i></i></span>
            </button>
            <div class="chrome-popover-sep"></div>
            <button type="button" class="chrome-menu-item" data-test="chrome-extensions-manage" @click="openExtensionsPage">管理扩展程序</button>
            <button type="button" class="chrome-menu-item" data-test="chrome-extensions-import" :disabled="extensionsMenuBusy" @click="importExtensionFromMenu">加载已解压的扩展程序</button>
            <p v-if="extensionsMenuError" class="chrome-extensions-error">{{ extensionsMenuError }}</p>
          </div>
        </div>
        <div class="chrome-notice-wrap">
          <button type="button" class="chrome-tool-btn" data-test="notification-bell" :aria-expanded="notificationOpen" title="通知" @click="notificationOpen = !notificationOpen">
            <AppIcon name="bell" :size="17" />
            <i v-if="notificationCount" class="chrome-tool-dot"></i>
          </button>
          <div v-if="notificationOpen" class="chrome-popover chrome-notice-menu" data-test="notification-center" role="dialog" aria-label="通知中心">
            <header class="notification-head"><strong>通知</strong><span>{{ notificationCount }} 条</span></header>
            <div v-if="!notifications.length" class="notification-empty" data-test="notification-empty">暂无通知。客服未读会出现在这里。</div>
            <button
              v-for="item in notifications"
              :key="item.id"
              type="button"
              class="notification-item"
              :class="'tone-' + item.tone"
              :data-test="'notification-item-' + item.id"
              @click="runNotification(item)"
            >
              <strong>{{ item.title }}</strong>
              <span>{{ item.detail }}</span>
            </button>
          </div>
        </div>
        <div class="chrome-profile-wrap">
          <button type="button" class="chrome-profile" data-test="chrome-profile" title="账户与店铺" @click.stop="profileOpen = !profileOpen">{{ profileInitial }}</button>
          <div v-show="profileOpen" class="chrome-popover chrome-profile-menu" data-test="chrome-profile-menu" @click.stop>
            <div class="chrome-profile-head"><strong>{{ ws.stores.length }} 家店铺</strong><span>本地工作区</span></div>
            <button type="button" class="chrome-menu-item" data-test="chrome-profile-customer-service" @click="profileAction('customer-service')">
              <AppIcon name="user" :size="15" /><span>电商客服</span><b v-if="customerUnreadTotal > 0" data-test="customer-service-unread">{{ customerUnreadTotal > 99 ? '99+' : customerUnreadTotal }}</b>
            </button>
            <button type="button" class="chrome-menu-item" data-test="rail-new" @click="profileAction('add-store')"><AppIcon name="plus" :size="15" /><span>添加店铺</span></button>
            <button type="button" class="chrome-menu-item" data-test="trash-open" @click="profileAction('trash')"><AppIcon name="trash" :size="15" /><span>回收站</span></button>
            <div class="chrome-popover-sep"></div>
            <button type="button" class="chrome-menu-item" @click="profileAction('settings')"><AppIcon name="settings" :size="15" /><span>设置中心</span></button>
            <button type="button" class="chrome-menu-item" @click="profileAction('apps')"><AppIcon name="apps" :size="15" /><span>应用商城</span></button>
          </div>
        </div>
      </template>

      <template #app-content>
        <NewTabPage
          v-if="activePage === 'newtab'"
          @open-store="openStoreFromPage"
          @navigate="navigateFromNewTab"
          @focus-address="focusChromeAddress"
          @add-store="openStoreCreate"
        />
        <UnifiedStorePage v-else-if="activePage === 'stores'" @open-store="openStoreFromPage" />
        <UnifiedDataPage v-else-if="activePage === 'analytics'" mode="analytics" @open-store="openStoreFromPage" />
        <UnifiedDataPage v-else-if="activePage === 'invoices'" mode="invoices" @open-store="openStoreFromPage" />
        <UnifiedDataPage v-else-if="activePage === 'tax'" mode="tax" @open-store="openStoreFromPage" />
        <UnifiedSettingsPage v-else-if="activePage === 'settings'" ref="settingsPageRef" :initial-tab="settingsTab" @close="closeSettings" />
        <UnifiedChatImagePage v-else-if="activePage === 'chat-image'" @go-home="navigateTo('overview')" @busy-change="chatImageBusy = $event" />
        <UnifiedProductMainImagePage v-else-if="activePage === 'product-main'" @go-home="navigateTo('overview')" @busy-change="productMainBusy = $event" />
        <UnifiedAssetLibraryPage v-else-if="activePage === 'assets'" @go-home="navigateTo('overview')" @use-as-reference="navigateTo('chat-image')" />
        <UnifiedAssistantPage v-else-if="activePage === 'assistant'" />
        <UnifiedAppsPage v-else-if="activePage === 'apps'" @navigate="navigateTo" />
        <UnifiedExtensionsPage v-else-if="activePage === 'extensions'" />
        <DashboardOverviewPage
          v-else-if="activePage === 'overview'"
          :invoice-todo-state="invoiceTodoState"
          :pending-invoices="pendingInvoices"
          @navigate="navigateTo"
          @open-invoices="navigateTo('invoices')"
          @open-assistant="openAssistant"
          @notice="showNotice"
          @refresh-invoice-todo="loadInvoiceTodo"
        />
      </template>
    </DashboardBrowserSurface>
    </div>


    <!-- 店铺右键菜单 -->
    <div
      v-if="storeContext.open && storeContext.store"
      class="dashboard-context-menu ui-menu"
      data-test="store-ctx"
      role="menu"
      :style="{ left: `${storeContext.x}px`, top: `${storeContext.y}px` }"
      @click.stop
    >
      <div class="ui-menu__label">{{ storeContext.store.name }}</div>
      <button type="button" class="ui-menu__item" data-test="ctx-toggle" role="menuitem" @click="storeContextAction('toggle')">
        <AppIcon :name="ws.openStoreIds.includes(storeContext.store.id) ? 'stop' : 'panel'" :size="14" />
        {{ ws.openStoreIds.includes(storeContext.store.id) ? '关闭浏览器' : '打开浏览器' }}
      </button>
      <button type="button" class="ui-menu__item" data-test="ctx-standalone" role="menuitem" :disabled="!canOpenStandalone" @click="storeContextAction('standalone')">
        <AppIcon name="external" :size="14" />在独立窗口打开当前标签页
      </button>
      <div class="ui-menu__sep"></div>
      <button type="button" class="ui-menu__item" data-test="ctx-rename" role="menuitem" @click="storeContextAction('rename')">
        <AppIcon name="edit" :size="14" />重命名…
      </button>
      <button type="button" class="ui-menu__item" data-test="ctx-readname" role="menuitem" @click="storeContextAction('readname')">
        <AppIcon name="refresh" :size="14" />读取并更新店铺名（从页面）
      </button>
      <button type="button" class="ui-menu__item" data-test="ctx-copyid" role="menuitem" @click="storeContextAction('copyid')">
        <AppIcon name="tag" :size="14" />复制店铺 ID
      </button>
      <div class="ui-menu__sep"></div>
      <button type="button" class="ui-menu__item ui-menu__item--danger" data-test="ctx-trash" role="menuitem" @click="storeContextAction('trash')">
        <AppIcon name="trash" :size="14" />移入回收站
      </button>
    </div>

    <!-- 重命名 -->
    <div v-if="renameDialog.open" class="ui-overlay" data-test="rename-dialog" @click.self="renameDialog.open = false">
      <section class="ui-dialog" role="dialog" aria-modal="true" aria-label="重命名店铺">
        <div class="ui-dialog__head">
          <div><h2>重命名店铺</h2><p>只改本机显示名，不影响平台店铺名称。</p></div>
          <button type="button" class="ui-icon-btn" aria-label="关闭" @click="renameDialog.open = false"><AppIcon name="close" :size="15" /></button>
        </div>
        <div class="ui-dialog__body">
          <input v-model="renameDialog.value" class="ui-input" data-test="rename-input" maxlength="60" placeholder="店铺名称" @keydown.enter="saveStoreRename">
        </div>
        <div class="ui-dialog__foot">
          <button type="button" class="ui-btn ui-btn--secondary" @click="renameDialog.open = false">取消</button>
          <button type="button" class="ui-btn ui-btn--primary" data-test="rename-save" :disabled="!renameDialog.value.trim()" @click="saveStoreRename">保存</button>
        </div>
      </section>
    </div>

    <!-- 复制环境配置已移除：严格隔离要求每店独立指纹，禁止跨店克隆 -->

    <!-- 通用确认：可能叠在回收站浮层之上（点「彻底删除」），必须显式抬高层级 -->
    <div v-if="confirmDialog.open" class="ui-overlay ui-overlay--stacked" data-test="confirm-dialog" @click.self="dismissConfirmDialog">
      <section class="ui-dialog" role="alertdialog" aria-modal="true" aria-label="确认操作">
        <div class="ui-dialog__head">
          <div><h2>{{ confirmDialog.title }}</h2><p>{{ confirmDialog.message }}</p></div>
        </div>
        <div class="ui-dialog__foot">
          <button type="button" class="ui-btn ui-btn--secondary" @click="dismissConfirmDialog">取消</button>
          <button type="button" class="ui-btn ui-btn--danger-solid" data-test="confirm-ok" @click="runConfirmDialog">确认</button>
        </div>
      </section>
    </div>

    <!-- 添加店铺 -->
    <div v-if="createStoreDialog.open" class="ui-overlay" data-test="store-create-dialog" @click.self="createStoreDialog.open = false">
      <form class="ui-dialog" @submit.prevent="submitStoreCreate">
        <div class="ui-dialog__head">
          <div><h2>添加店铺</h2><p>创建后会为这家店分配独立的浏览器会话与环境配置。</p></div>
          <button type="button" class="ui-icon-btn" aria-label="关闭" @click="createStoreDialog.open = false"><AppIcon name="close" :size="15" /></button>
        </div>
        <div class="ui-dialog__body dialog-form">
          <label class="ui-field">
            <span class="ui-field__label">店铺名称</span>
            <input v-model="createStoreDialog.name" class="ui-input" data-test="store-name" required placeholder="例如：美国主站">
          </label>
          <label class="ui-field">
            <span class="ui-field__label">平台</span>
            <select v-model="createStoreDialog.platform" class="ui-select" data-test="platform-select" data-unified-test="store-platform" @change="onCreatePlatformChange">
              <option v-for="platform in availablePlatforms" :key="platform.name" :value="platform.name">{{ platform.name }}</option>
              <option value="其他">其他（自定义平台）</option>
            </select>
          </label>
          <label class="ui-field">
            <span class="ui-field__label">后台地址</span>
            <input v-model="createStoreDialog.adminUrl" class="ui-input" data-test="admin-url" required placeholder="https://…">
            <span v-if="createStoreDialog.adminUrl" class="ui-field__hint">已按所选平台填入默认后台地址，可自行修改</span>
          </label>
          <StoreEnvironmentFields v-model="createStoreEnv" :proxies="createStoreProxies" mode="create" />
          <div v-if="createStoreError" class="ui-notice ui-notice--error" role="alert">{{ createStoreError }}</div>
        </div>
        <!-- modal-actions / btn-primary 是 m1 验收脚本点「创建」用的类名锚点，保留别名不改脚本 -->
        <div class="ui-dialog__foot modal-actions">
          <button type="button" class="ui-btn ui-btn--secondary btn-ghost" @click="createStoreDialog.open = false">取消</button>
          <button type="submit" class="ui-btn ui-btn--primary btn-primary" :disabled="createStoreBusy || !createStoreDialog.name.trim() || !createStoreDialog.adminUrl.trim()">
            {{ createStoreBusy ? '创建中…' : '创建' }}
          </button>
        </div>
      </form>
    </div>

    <!-- 回收站 -->
    <div v-if="ws.trashOpen" class="ui-overlay" data-test="trash-dialog" @click.self="closeTrash">
      <div class="ui-dialog ui-dialog--wide" role="dialog" aria-modal="true" aria-label="回收站">
        <div class="ui-dialog__head">
          <div><h2>回收站</h2><p>移入回收站的店铺会保留会话与环境配置，可随时恢复。</p></div>
          <button type="button" class="ui-icon-btn" aria-label="关闭" @click="closeTrash"><AppIcon name="close" :size="15" /></button>
        </div>
        <div class="ui-dialog__body">
          <div v-if="!ws.trashStores.length" class="ui-empty ui-empty--compact">
            <div class="ui-empty__icon"><AppIcon name="trash" :size="20" /></div>
            <strong class="ui-empty__title">回收站是空的</strong>
            <span class="ui-empty__desc">被移入回收站的店铺会出现在这里，可恢复或彻底删除。</span>
          </div>
          <div v-for="trashStore in ws.trashStores" :key="trashStore.id" class="trash-row">
            <PlatformIcon :name="trashStore.platform" :size="22" />
            <div class="trash-meta">
              <div>{{ trashStore.name }}</div>
              <div class="ui-row__sub">{{ trashStore.platform }}</div>
            </div>
            <button type="button" class="ui-btn ui-btn--secondary ui-btn--sm" @click="ws.restoreStore(trashStore.id)">
              <AppIcon name="arrow-left" :size="13" />恢复
            </button>
            <button type="button" class="ui-btn ui-btn--danger ui-btn--sm" @click="confirmPurge(trashStore)">
              <AppIcon name="trash" :size="13" />彻底删除
            </button>
          </div>
        </div>
        <div class="ui-dialog__foot">
          <button type="button" class="ui-btn ui-btn--secondary" @click="closeTrash">关闭</button>
        </div>
      </div>
    </div>

    <div v-if="notice" class="appbar-notice" role="status">
      <AppIcon name="info" :size="14" />{{ notice }}
    </div>
    <div class="ui-toast-host" aria-live="polite" aria-atomic="false">
      <div
        v-for="toast in ws.toasts"
        :key="toast.id"
        :class="['ui-toast', 'toast', toast.kind === 'error' ? 'ui-toast--error' : toast.kind === 'success' ? 'ui-toast--success' : '']"
      >{{ toast.text }}</div>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import PlatformIcon from '../../components/PlatformIcon.vue'
import AppIcon from '../../components/ui/AppIcon.vue'
import DashboardBrowserSurface from './DashboardBrowserSurface.vue'
// 首屏按需加载：这些页面级重资产（数据中心/设置）只在用户真正
// 切到对应页签时才拉取对应 chunk，首屏 JS 不再把它们打进来。组件名与 props/emits 用法不变。
const UnifiedStorePage = defineAsyncComponent(() => import('./UnifiedStorePage.vue'))
const UnifiedDataPage = defineAsyncComponent(() => import('./UnifiedDataPage.vue'))
const UnifiedSettingsPage = defineAsyncComponent(() => import('./UnifiedSettingsPage.vue'))
const UnifiedChatImagePage = defineAsyncComponent(() => import('./UnifiedChatImagePage.vue'))
const UnifiedProductMainImagePage = defineAsyncComponent(() => import('./UnifiedProductMainImagePage.vue'))
const UnifiedAssetLibraryPage = defineAsyncComponent(() => import('./UnifiedAssetLibraryPage.vue'))
const UnifiedAssistantPage = defineAsyncComponent(() => import('./UnifiedAssistantPage.vue'))
const UnifiedAppsPage = defineAsyncComponent(() => import('./UnifiedAppsPage.vue'))
const UnifiedExtensionsPage = defineAsyncComponent(() => import('./UnifiedExtensionsPage.vue'))
const NewTabPage = defineAsyncComponent(() => import('./NewTabPage.vue'))
import DashboardOverviewPage from './components/DashboardOverviewPage.vue'
import { waitForWorkspaceReady } from './use-dashboard-overview'
import StoreEnvironmentFields from './StoreEnvironmentFields.vue'
import {
  applyStoreEnvironment,
  buildStoreEnvironmentPatch,
  emptyStoreEnvironment,
  type ProxyOption,
  type StoreEnvironmentDraft
} from '../stores/store-environment'
import { ensureAppModulesLoaded, isModuleInstalled, type OptionalModuleKey } from './use-app-modules'
import { buildWorkbenchNotifications, type WorkbenchNotificationItem } from './notification-center'
import { useAgentStore } from '../../stores/agent'
import { useWorkspaceStore, type StoreRow } from '../../stores/workspace'
import { EVENT_CHANNELS } from '@shared/contracts/ipc'
import type { BrowserExtensionItem, BrowserExtensionListResult } from '@shared/contracts/extensions'

type LoadState = 'loading' | 'ready' | 'empty' | 'error'

const emit = defineEmits<{
  'open-store': [storeId: string]
  'open-customer-service': []
}>()
const props = withDefaults(defineProps<{ active?: boolean }>(), { active: true })

const ws = useWorkspaceStore()
const agent = useAgentStore()
/**
 * 导航模型（2026-11 重构）：icon 改为 AppIcon 的名字，不再依赖 15–20px 的 PNG。
 * 分组按"一天里的使用顺序"排：主控台（看与管）→ 运营（对账与报送）→ 工具（创作与入口）。
 */
type NavItem = { key: string; label: string; icon: string }
const navItems: NavItem[] = [
  { key: 'overview', label: '经营总览', icon: 'home' },
  { key: 'stores', label: '店铺管理', icon: 'store' },
  { key: 'analytics', label: '数据分析', icon: 'chart' },
  { key: 'invoices', label: '发票中心', icon: 'receipt' },
  { key: 'tax', label: '涉税信息', icon: 'percent' },
  { key: 'assistant', label: 'AI 电商助手', icon: 'sparkles' },
  { key: 'chat-image', label: '对话生图', icon: 'message' },
  { key: 'product-main', label: '商品主图', icon: 'box' },
  { key: 'assets', label: '素材库', icon: 'image' },
  { key: 'apps', label: '应用商城', icon: 'grid' }
]
const activeNav = ref('经营总览')
/**
 * 可选模块（发票/涉税/两个 AI 工具）支持在应用商城下载安装/卸载；
 * 卸载后只隐藏入口与路由，数据保留。核心功能（总览/店铺/数据/商城/设置）不在过滤范围。
 */
const OPTIONAL_PAGE_MODULE: Record<string, OptionalModuleKey> = {
  invoices: 'invoices',
  tax: 'tax',
  assistant: 'ai-assistant',
  'chat-image': 'ai-chat-image',
  'product-main': 'ai-product-main',
  assets: 'ai-assets'
}
const visibleNavItems = computed(() => navItems.filter((item) => {
  const moduleKey = OPTIONAL_PAGE_MODULE[item.key]
  return !moduleKey || isModuleInstalled(moduleKey)
}))
void ensureAppModulesLoaded()
const PAGE_TITLES: Record<string, string> = {
  overview: '经营总览', browser: '店铺工作台', stores: '店铺管理',
  assistant: 'AI 电商助手', analytics: '数据分析', invoices: '发票中心', tax: '涉税信息', apps: '应用商城', settings: '设置中心',
  extensions: '扩展程序',
  'chat-image': '对话生图', 'product-main': '商品主图', assets: '素材库', newtab: '新标签页'
}
/**
 * 客服未读总数（2026-10-16「实时检测店铺消息」）：侧栏客服入口红点用。
 * 只累加真读到的正数——读不到的店按 0 算，绝不虚报（口径与 @shared/customer-message-alert 一致）。
 */
const customerUnreadTotal = computed(() =>
  Object.values(ws.customerUnread || {}).reduce((sum, value) => sum + (Number.isFinite(value) && value > 0 ? Number(value) : 0), 0)
)
/** 顶栏时间（设计稿里是实时时钟；每秒走一格，和系统时间一致） */
const nowLabel = ref('')
let clockTimer: number | undefined
function tickClock() {
  const d = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  nowLabel.value = `${d.getMonth() + 1}月${d.getDate()}日 ${pad(d.getHours())}:${pad(d.getMinutes())}`
}
type DashboardPage = 'overview' | 'browser' | 'stores' | 'analytics' | 'apps' | 'extensions' | 'settings' | 'invoices' | 'tax' | 'assistant' | 'chat-image' | 'product-main' | 'assets' | 'newtab'
type SettingsTab = 'entry' | 'ai' | 'security' | 'extensions' | 'maintenance' | 'about'
const activePage = ref<DashboardPage>('overview')
/** 对话生图生成中：消息与结果只在页面内存里，切走会丢。 */
const chatImageBusy = ref(false)
/** 商品主图生成中：同样只在页面内存里；结果虽然会入库，但生成中的请求切页就白等了。 */
const productMainBusy = ref(false)
const settingsReturnPage = ref<DashboardPage>('overview')
const settingsReturnStoreId = ref<string | null>(null)
const settingsTab = ref<SettingsTab>('entry')
/** Chrome 应用页签：经营总览/数据/发票/AI 工具/商城/设置都以内部页签存在。 */
const chromeAppTabKeys = ref<DashboardPage[]>(['overview'])
const chromeAppTabs = computed(() => chromeAppTabKeys.value.map(key => ({ key, label: PAGE_TITLES[key] || key })))
/** 当前显示的是否为应用页签（webview 宿主隐藏但保持挂载）。 */
const chromeAppActive = computed(() => props.active && activePage.value !== 'browser')
const appLauncherOpen = ref(false)
const profileOpen = ref(false)
/** Chrome 工具栏「扩展程序」菜单：列表/启停直接走现有 extensions IPC。 */
const extensionsMenuOpen = ref(false)
const extensionsMenuLoading = ref(false)
const extensionsMenuBusy = ref(false)
const extensionsMenuError = ref('')
const extensionMenuMaster = ref(false)
const extensionMenuItems = ref<BrowserExtensionItem[]>([])
const extensionMenuEnabledCount = computed(() => extensionMenuItems.value.filter(item => item.enabled).length)
const EXTENSIONS_CHANGED_EVENT = 'shopilot:extensions-changed'
function notifyExtensionsChanged(): void {
  window.dispatchEvent(new Event(EXTENSIONS_CHANGED_EVENT))
}
function onExtensionsChanged(): void {
  if (extensionsMenuOpen.value) void refreshExtensionsMenu()
}
/** 店铺页面获得焦点/按 Esc：关闭宿主级瞬时浮层（guest 事件不冒泡到宿主）。 */
function closeHostPopovers(): void {
  extensionsMenuOpen.value = false
  notificationOpen.value = false
  appLauncherOpen.value = false
  profileOpen.value = false
  closeStoreContext()
}
const profileInitial = computed(() => {
  const current = ws.stores.find(item => item.id === ws.displayedStoreId) || ws.stores.find(item => item.status !== 'archived')
  return (current?.name || 'S').slice(0, 1)
})
const storeContext = reactive({ open: false, x: 0, y: 0, store: null as StoreRow | null })
const renameDialog = reactive({ open: false, value: '' })
const confirmDialog = reactive({ open: false, title: '', message: '', action: null as null | (() => Promise<void>) })
const createStoreDialog = reactive({ open: false, name: '', platform: '拼多多', adminUrl: '' })
const createStoreEnv = ref<StoreEnvironmentDraft>(emptyStoreEnvironment())
const createStoreProxies = ref<ProxyOption[]>([])
const createStoreError = ref('')
const createStoreBusy = ref(false)
const availablePlatforms = (((window as Window & { shopilot?: Window['shopilot'] }).shopilot?.platforms || []) as Array<{ name: string; adminUrl: string }>)
/**
 * 设置页整页模式的离开守卫。侧栏导航会直接卸载 UnifiedSettingsPage，
 * 不经过它的「关闭」按钮；未保存的 AI/平台入口草稿必须在这里拦一次。
 */
const settingsPageRef = ref<{ confirmLeave?: () => boolean } | null>(null)
const notice = ref('')
const invoiceTodoState = ref<LoadState>('loading')
const invoiceTodoRows = ref<Array<{ storeId: string; storeName: string; count: number }>>([])
let noticeTimer: number | undefined


/** 顶栏通知中心聚合客服未读（以及后续可扩展的真实状态）。 */
const notificationOpen = ref(false)
const notifications = computed<WorkbenchNotificationItem[]>(() => buildWorkbenchNotifications({
  tasks: [],
  customerUnread: customerUnreadTotal.value,
  customerUnreadByStore: ws.customerUnread,
  stores: ws.stores.map(store => ({ id: store.id, name: store.name, platform: store.platform }))
}))
const notificationCount = computed(() => notifications.value.length)
/** 通知点击：客服走抽屉。 */
async function runNotification(item: WorkbenchNotificationItem) {
  notificationOpen.value = false
  if (item.target === 'customer-service') {
    if (item.storeId) {
      // 通知带店铺时：记住该店并通知已挂载的客服工作区切过去。
      try { localStorage.setItem('shopilot.customer-service-browser-store', item.storeId) } catch { /* 不影响打开 */ }
      window.dispatchEvent(new CustomEvent('shopilot:customer-service-focus', { detail: { storeId: item.storeId } }))
    }
    emit('open-customer-service')
  }
}
const canOpenStandalone = computed(() => !!storeContext.store && ws.displayedStoreId === storeContext.store.id && !!ws.activeTab)

type PendingInvoiceItem = { id: string; name: string; badge: string; tone: string }
const pendingInvoices = computed((): PendingInvoiceItem[] => invoiceTodoRows.value.map(row => ({
    id: `invoice:${row.storeId}`,
    name: `${row.storeName} · 待开发票`,
    badge: `${row.count} 条`,
    tone: 'urgent'
  })).slice(0, 3))


async function loadInvoiceTodo() {
  if (!isModuleInstalled('invoices')) { invoiceTodoRows.value = []; invoiceTodoState.value = 'empty'; return }
  invoiceTodoState.value = 'loading'
  try {
    const response = await window.shopilot.overview.invoiceCenter()
    if (!response.ok) { invoiceTodoRows.value = []; invoiceTodoState.value = 'error'; return }
    const rows = (response.data as { rows?: Array<{ storeId?: unknown; storeName?: unknown; count?: unknown }> } | undefined)?.rows || []
    invoiceTodoRows.value = rows
      .map(row => ({ storeId: String(row.storeId || ''), storeName: String(row.storeName || '未命名店铺'), count: Number(row.count) || 0 }))
      .filter(row => row.storeId && row.count > 0)
    invoiceTodoState.value = invoiceTodoRows.value.length ? 'ready' : 'empty'
  } catch {
    invoiceTodoRows.value = []
    invoiceTodoState.value = 'error'
  }
}
function showNotice(message: string) { notice.value = message; if (noticeTimer) window.clearTimeout(noticeTimer); noticeTimer = window.setTimeout(() => { notice.value = '' }, 3600) }
/**
 * 生图页面正在请求接口时拦截离开：结果只在当前页面内存里，
 * 切页会卸载组件、丢掉已经拿到的图片与文案。
 */
function preventBusyAiStudioExit() {
  if (activePage.value === 'chat-image' && chatImageBusy.value) {
    activeNav.value = '对话生图'
    showNotice('对话仍在生成图片，完成后再离开，避免丢失结果。')
    return true
  }
  if (activePage.value === 'product-main' && productMainBusy.value) {
    activeNav.value = '商品主图'
    showNotice('商品主图仍在生成，完成后再离开，避免白等这一次请求。')
    return true
  }
  return false
}
function canLeaveSettings(): boolean {
  if (activePage.value !== 'settings') return true
  return settingsPageRef.value?.confirmLeave?.() !== false
}
function navigateTo(page: DashboardPage) {
  // 离开设置页前先过它的未保存修改守卫（侧栏/命令面板/应用商城/店铺卡片都走这里）。
  // 用户取消时保持原页，不能先卸载组件再回滚。
  if (page !== 'settings' && !canLeaveSettings()) return
  const moduleKey = OPTIONAL_PAGE_MODULE[page]
  if (moduleKey && !isModuleInstalled(moduleKey)) {
    showNotice(`「${PAGE_TITLES[page] || '该功能'}」未安装，可在应用商城下载安装`)
    page = 'apps'
  }
  if (page !== activePage.value && preventBusyAiStudioExit()) return
  // B4：回到经营总览时补一次发票待办——「待开发票」那几行只在挂载与"停在总览页时的任务终态事件"
  // 里刷新；从发票中心采集完再回来，数字会停在这一轮之前（看起来像"采集没生效"）。
  if (page === 'overview' && activePage.value !== 'overview') void loadInvoiceTodo()
  if (page === 'settings' && activePage.value !== 'settings') {
    settingsReturnPage.value = activePage.value
    settingsReturnStoreId.value = ws.displayedStoreId
  }
  if (page === 'browser') {
    activePage.value = 'browser'
    activeNav.value = '经营总览'
    // 没有显示店铺时补一次（例如从应用页签点“回到浏览器”）
    if (!ws.displayedStoreId && ws.openStoreIds.length) void ws.showStore(ws.openStoreIds[0])
    return
  }
  // 应用页作为内部页签：不摘除 displayedStoreId。webview 宿主保持挂载，
  // 只由外壳用 CSS 隐藏，这样切回浏览器页时页面状态、表单与滚动位置都还在。
  if (!chromeAppTabKeys.value.includes(page)) chromeAppTabKeys.value.push(page)
  activePage.value = page
  activeNav.value = PAGE_TITLES[page] || '经营总览'
}
function openAppTab(key: string): void {
  navigateTo(key as DashboardPage)
}
function showBrowserPage(): void {
  activePage.value = 'browser'
  activeNav.value = '经营总览'
  if (!ws.displayedStoreId && ws.openStoreIds.length) void ws.showStore(ws.openStoreIds[0])
}
function navigateFromNewTab(key: string): void {
  navigateTo(key as DashboardPage)
}
function focusChromeAddress(): void {
  void nextTick(() => {
    const input = document.querySelector<HTMLInputElement>('[data-test="browser-url-input"]')
    input?.focus()
    input?.select()
  })
}
function openNewTab(): void {
  if (!chromeAppTabKeys.value.includes('newtab')) chromeAppTabKeys.value.push('newtab')
  activePage.value = 'newtab'
  activeNav.value = '新标签页'
  // Chrome 语义：新标签页打开后焦点直接在地址栏，输入网址/搜索词即可开始
  focusChromeAddress()
}
function closeAppTab(key: string): void {
  if (key === 'settings' && !canLeaveSettings()) return
  if (key === activePage.value && preventBusyAiStudioExit()) return
  const index = chromeAppTabKeys.value.indexOf(key as DashboardPage)
  chromeAppTabKeys.value = chromeAppTabKeys.value.filter(item => item !== key)
  if (activePage.value !== key) return
  const fallback = chromeAppTabKeys.value[Math.max(0, index - 1)]
    || (ws.displayedStoreId || ws.openStoreIds.length ? 'browser' : 'newtab')
  if (fallback === 'newtab' && !chromeAppTabKeys.value.includes('newtab')) chromeAppTabKeys.value.push('newtab')
  activePage.value = fallback as DashboardPage
  activeNav.value = PAGE_TITLES[fallback] || '经营总览'
}
function chooseAppFromMenu(key: string): void {
  appLauncherOpen.value = false
  navigateTo(key as DashboardPage)
}
function profileAction(action: 'customer-service' | 'add-store' | 'trash' | 'settings' | 'apps'): void {
  profileOpen.value = false
  if (action === 'customer-service') { emit('open-customer-service'); return }
  if (action === 'add-store') { openStoreCreate(); return }
  if (action === 'trash') { openTrash(); return }
  if (action === 'settings') { navigateTo('settings'); return }
  navigateTo('apps')
}

async function refreshExtensionsMenu(): Promise<void> {
  extensionsMenuLoading.value = true
  extensionsMenuError.value = ''
  try {
    const result = await window.shopilot.extensions.list()
    if (!result.ok) throw new Error(result.error?.message || '读取扩展失败')
    const data = result.data as BrowserExtensionListResult | undefined
    extensionMenuMaster.value = data?.master === true
    extensionMenuItems.value = data?.items || []
  } catch (error) {
    extensionsMenuError.value = String((error as Error)?.message || error)
  } finally {
    extensionsMenuLoading.value = false
  }
}
function toggleExtensionsMenu(): void {
  extensionsMenuOpen.value = !extensionsMenuOpen.value
  if (extensionsMenuOpen.value) {
    appLauncherOpen.value = false
    notificationOpen.value = false
    profileOpen.value = false
    void refreshExtensionsMenu()
  }
}
function openExtensionsPage(): void {
  extensionsMenuOpen.value = false
  navigateTo('extensions')
}
async function toggleExtensionFromMenu(item: BrowserExtensionItem): Promise<void> {
  if (extensionsMenuBusy.value) return
  if (!extensionMenuMaster.value) {
    extensionsMenuError.value = '扩展总开关已关闭，请先开启总开关再启用扩展'
    return
  }
  if (item.status === 'invalid') {
    extensionsMenuError.value = item.loadError || '该扩展清单不合法，请先修复'
    return
  }
  extensionsMenuBusy.value = true
  extensionsMenuError.value = ''
  try {
    const result = await window.shopilot.extensions.setEnabled(item.id, !item.enabled)
    if (!result.ok) throw new Error(result.error?.message || '切换扩展失败')
    const data = result.data as BrowserExtensionListResult | undefined
    extensionMenuMaster.value = data?.master === true
    extensionMenuItems.value = data?.items || []
    notifyExtensionsChanged()
    ws.toast(item.enabled ? `已停用「${item.name}」` : `已启用「${item.name}」`, 'success')
  } catch (error) {
    extensionsMenuError.value = String((error as Error)?.message || error)
  } finally {
    extensionsMenuBusy.value = false
  }
}
async function enableExtensionsMasterFromMenu(): Promise<void> {
  if (extensionsMenuBusy.value) return
  extensionsMenuBusy.value = true
  extensionsMenuError.value = ''
  try {
    const result = await window.shopilot.extensions.setMaster(true)
    if (!result.ok) throw new Error(result.error?.message || '开启扩展总开关失败')
    const data = result.data as BrowserExtensionListResult | undefined
    extensionMenuMaster.value = data?.master === true
    extensionMenuItems.value = data?.items || []
    notifyExtensionsChanged()
    ws.toast('已开启浏览器扩展总开关', 'success')
  } catch (error) {
    extensionsMenuError.value = String((error as Error)?.message || error)
  } finally {
    extensionsMenuBusy.value = false
  }
}
async function importExtensionFromMenu(): Promise<void> {
  if (extensionsMenuBusy.value) return
  extensionsMenuBusy.value = true
  extensionsMenuError.value = ''
  try {
    const result = await window.shopilot.extensions.import()
    if (!result.ok) throw new Error(result.error?.message || '导入扩展失败')
    if ((result.data as { canceled?: boolean } | undefined)?.canceled) return
    await refreshExtensionsMenu()
    notifyExtensionsChanged()
    ws.toast('扩展已导入；启用后打开/重载店铺页生效', 'success')
  } catch (error) {
    extensionsMenuError.value = String((error as Error)?.message || error)
  } finally {
    extensionsMenuBusy.value = false
  }
}
/** 应用页签的地址栏输入/书签点击：切回浏览器页并在当前店铺导航（没有店铺时先打开一家）。 */
async function openUrlFromChrome(url: string): Promise<void> {
  activePage.value = 'browser'
  activeNav.value = '经营总览'
  if (!ws.displayedStoreId) {
    const storeId = ws.openStoreIds[0] || ws.stores.find(item => item.status !== 'archived')?.id
    if (!storeId) {
      showNotice('还没有可用店铺，先添加一家店铺再访问网页')
      navigateTo('stores')
      return
    }
    if (ws.openStoreIds.includes(storeId)) await ws.showStore(storeId)
    else await ws.openStore(storeId)
  }
  await nextTick()
  await ws.navigate(url)
}
/** 设置中心页签白名单：环境面板等入口只允许跳到已知页签，未知值回落到默认「平台入口」 */
const SETTINGS_TABS: SettingsTab[] = ['entry', 'ai', 'security', 'extensions', 'maintenance', 'about']
function openSettingsTab(tab?: string) {
  settingsTab.value = (SETTINGS_TABS as string[]).includes(tab || '') ? (tab as SettingsTab) : 'entry'
  navigateTo('settings')
}
function closeSettings() {
  const returnPage = settingsReturnPage.value === 'settings' ? 'overview' : settingsReturnPage.value
  settingsReturnPage.value = 'overview'
  settingsReturnStoreId.value = null
  chromeAppTabKeys.value = chromeAppTabKeys.value.filter(key => key !== 'settings')
  // 返回原来的应用页签；原页签已被关掉时回总览，避免关设置后落到空白
  const target: DashboardPage = returnPage !== 'browser' && chromeAppTabKeys.value.includes(returnPage)
    ? returnPage
    : (returnPage === 'browser' && (ws.displayedStoreId || ws.openStoreIds.length) ? 'browser' : 'overview')
  if (target !== 'browser' && !chromeAppTabKeys.value.includes(target)) chromeAppTabKeys.value.push(target)
  activePage.value = target
  activeNav.value = PAGE_TITLES[target] || '经营总览'
}
async function openStoreFromPage(storeId: string) {
  if (preventBusyAiStudioExit()) return
  if (!canLeaveSettings()) return
  // 从"设置页进入的店铺"不算设置页业务：把返回目标清掉，否则之后点关闭设置会把用户拽回旧状态
  settingsReturnPage.value = 'overview'
  settingsReturnStoreId.value = null
  activePage.value = 'browser'
  activeNav.value = '经营总览'
  // 保险：清掉可能残留的弹层遮挡标志。它一旦为真，mountTab 会被 viewsHiddenForOverlay 拦住，
  // 页面表现就是"标签栏在、中栏全白"（这条路径正是 2026-09-28 审查实测到的复现步骤）。
  void window.shopilot.browser.setViewsObscured(false)
  if (ws.displayedStoreId !== storeId || !ws.openStoreIds.includes(storeId)) await ws.openStore(storeId)
  emit('open-store', storeId)
}

function openStoreCreate() {
  createStoreError.value = ''
  createStoreDialog.name = ''
  createStoreDialog.platform = availablePlatforms[0]?.name || '拼多多'
  createStoreDialog.adminUrl = availablePlatforms[0]?.adminUrl || ''
  createStoreEnv.value = emptyStoreEnvironment()
  createStoreDialog.open = true
  if (window.shopilot) {
    void window.shopilot.proxy.list().then(result => {
      if (result.ok) createStoreProxies.value = (result.data || []) as ProxyOption[]
    }).catch(() => undefined)
  }
}
function onCreatePlatformChange() {
  const platform = availablePlatforms.find(item => item.name === createStoreDialog.platform)
  if (platform) createStoreDialog.adminUrl = platform.adminUrl
}
async function submitStoreCreate() {
  if (!createStoreDialog.name.trim() || !createStoreDialog.adminUrl.trim()) return
  const envCheck = buildStoreEnvironmentPatch(createStoreEnv.value)
  if (envCheck.error) { createStoreError.value = envCheck.error; return }
  createStoreBusy.value = true
  createStoreError.value = ''
  const result = await ws.createStore({ name: createStoreDialog.name.trim(), platform: createStoreDialog.platform, adminUrl: createStoreDialog.adminUrl.trim() })
  if (!result.ok) { createStoreBusy.value = false; createStoreError.value = result.error?.message || '创建失败'; return }
  const storeId = String((result.data as { id?: string } | undefined)?.id || '')
  const envError = storeId ? await applyStoreEnvironment(storeId, createStoreEnv.value, '') : null
  createStoreBusy.value = false
  createStoreDialog.open = false
  createStoreEnv.value = emptyStoreEnvironment()
  if (envError) showNotice(`店铺已创建，但环境保存失败：${envError}`)
}
async function openTrash() {
  await ws.refreshTrash()
  ws.trashOpen = true
}
function closeTrash() { ws.trashOpen = false }
async function confirmPurge(store: StoreRow) {
  confirmDialog.title = '彻底删除店铺'
  confirmDialog.message = `彻底删除「${store.name}」后不可恢复，将清除其环境、下载记录与缓存。`
  confirmDialog.action = async () => { await ws.purgeStore(store.id) }
  confirmDialog.open = true
}
function closeStoreContext() { storeContext.open = false }
async function storeContextAction(kind: 'toggle' | 'standalone' | 'rename' | 'readname' | 'copyid' | 'trash') {
  const store = storeContext.store
  closeStoreContext()
  if (!store) return
  if (kind === 'toggle') {
    if (ws.openStoreIds.includes(store.id)) await ws.closeStore(store.id)
    else openStoreFromPage(store.id)
    return
  }
  if (kind === 'standalone') {
    if (!ws.activeTab || ws.displayedStoreId !== store.id) { showNotice('请先打开该店铺并选中标签页'); return }
    const result = await window.shopilot.browser.openWindow(store.id, ws.activeTab.id)
    showNotice(result.ok ? '已在独立窗口打开当前标签页' : `打开失败：${result.error.message}`)
    return
  }
  if (kind === 'rename') { renameDialog.value = store.name; renameDialog.open = true; return }
  if (kind === 'readname') {
    // 右键是**明确意图**：读出真名就直接更新（不再弹对话框让人确认），与页面加载时的自动改名
    // 同一条写库路径；改了什么用提示说清楚，想手工改名仍走「重命名…」。
    if (!ws.openStoreIds.includes(store.id)) { ws.toast('先打开这家店的浏览器，再去读店铺名', 'info'); return }
    ws.toast('正在从店铺页面读取店铺名…', 'info', 2000)
    const result = await window.shopilot.browser.readStoreName(store.id)
    if (!result.ok) { ws.toast(`读取失败：${result.error.message}`, 'error'); return }
    const data = result.data as { ok?: boolean; name?: string | null; sourceLabel?: string | null; reason?: string | null; pageKind?: string } | null
    if (!data?.name) {
      // 读不到就如实说：登录页说"先登录"，子页面说"回首页再试"，不拿界面词硬凑一个名字
      ws.toast(data?.reason || '这个页面读不到店铺名', data?.pageKind === 'login' ? 'info' : 'error', 5000)
      return
    }
    if (data.name === store.name) { ws.toast(`店铺名已经是「${data.name}」`, 'success'); return }
    const updated = await window.shopilot.store.update({ storeId: store.id, patch: { name: data.name } })
    if (!updated.ok) { ws.toast(`更新店铺名失败：${updated.error.message}`, 'error'); return }
    await ws.refreshStores()
    ws.toast(`店铺名已更新：「${store.name}」→「${data.name}」（来源：${data.sourceLabel || '页面'}）`, 'success', 6000)
    return
  }
  if (kind === 'copyid') {
    try { await navigator.clipboard.writeText(store.id); showNotice('已复制店铺 ID') } catch { showNotice(`复制失败：${store.id}`) }
    return
  }
  confirmDialog.title = '移入回收站'
  confirmDialog.message = `「${store.name}」将移入回收站，会话与环境配置保留，可在店铺管理中恢复。`
  confirmDialog.action = async () => { await ws.moveToTrash(store.id) }
  confirmDialog.open = true
}
async function saveStoreRename() {
  const store = storeContext.store
  const name = renameDialog.value.trim()
  if (!store || !name) return
  const result = await window.shopilot.store.update({ storeId: store.id, patch: { name } })
  if (!result.ok) { showNotice(`重命名失败：${result.error.message}`); return }
  renameDialog.open = false
  await ws.refreshStores()
  showNotice('已重命名')
}
async function runConfirmDialog() {
  const action = confirmDialog.action
  confirmDialog.open = false
  confirmDialog.action = null
  if (action) await action()
}
function dismissConfirmDialog() {
  confirmDialog.open = false
  confirmDialog.action = null
}
async function syncStoreContextOcclusion() {
  const bridge = (window as Window & { shopilot?: Window['shopilot'] }).shopilot
  if (!bridge) return
  await nextTick()
  const menu = document.querySelector('[data-test="store-ctx"]') as HTMLElement | null
  const viewport = document.querySelector('[data-test="dashboard-browser-viewport"]') as HTMLElement | null
  if (!menu || !viewport) { await bridge.browser.setViewsObscured(false); return }
  const m = menu.getBoundingClientRect(); const v = viewport.getBoundingClientRect()
  const overlap = !(m.right <= v.left || m.left >= v.right || m.bottom <= v.top || m.top >= v.bottom)
  await bridge.browser.setViewsObscured(overlap)
}
async function openAssistant() {
  if (!isModuleInstalled('ai-assistant')) {
    showNotice('「AI 电商助手」未安装，可在应用商城下载安装')
    navigateTo('apps')
    return
  }
  // 助手是独立功能页；右下角悬浮球仍保留为不离开当前页的快捷入口。
  navigateTo('assistant')
}
function onKeydown(event: KeyboardEvent) {
  // 两个工作区共存时，快捷键只归当前可见的经营工作台处理。
  if (!props.active) return
  if (event.key === 'Escape') {
    if (extensionsMenuOpen.value) { extensionsMenuOpen.value = false; event.preventDefault() }
    else if (confirmDialog.open) { dismissConfirmDialog(); event.preventDefault() }
    else if (renameDialog.open) { renameDialog.open = false; event.preventDefault() }
    else if (notificationOpen.value) { notificationOpen.value = false; event.preventDefault() }
    else if (storeContext.open) { closeStoreContext(); event.preventDefault() }
    else if (agent.ui.drawerOpen) { agent.setDrawerOpen(false); event.preventDefault() }
  }
}
function onDocumentMouseDown(event: MouseEvent) {
  const target = event.target as HTMLElement | null
  if (storeContext.open && !target?.closest('[data-test="store-ctx"]')) closeStoreContext()
  if (notificationOpen.value && !target?.closest('[data-test="notification-center"]') && !target?.closest('[data-test="notification-bell"]')) {
    notificationOpen.value = false
  }
  if (appLauncherOpen.value && !target?.closest('[data-test="chrome-apps-btn"]') && !target?.closest('[data-test="chrome-apps-menu"]')) {
    appLauncherOpen.value = false
  }
  if (extensionsMenuOpen.value && !target?.closest('.chrome-extensions-wrap')) extensionsMenuOpen.value = false
  if (profileOpen.value && !target?.closest('[data-test="chrome-profile"]') && !target?.closest('[data-test="chrome-profile-menu"]')) {
    profileOpen.value = false
  }
}
watch(() => [storeContext.open, storeContext.x, storeContext.y], () => { void syncStoreContextOcclusion() })
watch(() => ws.trashOpen, open => {
  const bridge = (window as Window & { shopilot?: Window['shopilot'] }).shopilot
  if (bridge) void bridge.browser.setViewsObscured(!!open)
})
function onTaskProgress(event: any) {
  // 原 isOnOverview 的等价写法：容器仍然常驻，「待开发票」卡片只在总览页显示。
  if (activePage.value === 'overview' && (event?.phase === 'finished' || event?.phase === 'failed')) {
    void loadInvoiceTodo()
  }
}
// 主进程**单方面**显示店铺时（Agent 动作 / 开店后自动显示 → BROWSER_DISPLAY_CHANGED，
// workspace 已更新 displayedStoreId 与 displaySource）才把页面切过去：不切的话原生店铺视图
// 会盖住当前页（数据分析/设置…），而用户没有任何界面入口能纠正。
// 渲染层自己请求的显示（displaySource==='renderer'）不跟随——它本来就在正确的页上，
// 跟随会打断它自己的导航时序（实测会让"点店铺卡片进入"这类流程落空）。
watch([() => ws.displayedStoreId, () => ws.displaySource], ([storeId, source]) => {
  // 客服工作区显示时，经营工作台虽然保持挂载，但不跟随后台/Agent 的店铺显示事件改页。
  if (!props.active) return
  if (storeId && source === 'main' && activePage.value !== 'browser') {
    // 设置页有未保存草稿时不许被外部显示事件顶掉。webview 宿主只是被应用页遮住，
    // 不再摘除 displayedStoreId（摘除会连带卸载所有店铺页签）。
    if (!canLeaveSettings()) {
      showNotice('设置页有未保存的修改，已暂时保留当前页面；保存或放弃后再切换。')
      return
    }
    if (preventBusyAiStudioExit()) return
    activePage.value = 'browser'
    activeNav.value = '经营总览'
  }
  // 最后一个标签/店铺关闭后 displayedStoreId 变 null：切到新标签页/总览，避免空白中栏。
  if (!storeId && activePage.value === 'browser') {
    openAppTab('overview')
    void loadInvoiceTodo()
  }
})

onMounted(async () => {
  window.addEventListener('keydown', onKeydown)
  document.addEventListener('mousedown', onDocumentMouseDown)
  window.addEventListener(EXTENSIONS_CHANGED_EVENT, onExtensionsChanged)
  window.shopilot?.on(EVENT_CHANNELS.BROWSER_GUEST_FOCUSED, closeHostPopovers)
  window.shopilot?.on(EVENT_CHANNELS.BROWSER_DISMISS_OVERLAYS, closeHostPopovers)
  // Vite 预览页没有 Electron preload；保留纯渲染层页面可见，便于逐页做界面审查。
  // 桌面应用仍走下面的真实 IPC 初始化路径。
  if (!window.shopilot) {
    tickClock()
    clockTimer = window.setInterval(tickClock, 1000)
    return
  }
  window.shopilot.on(EVENT_CHANNELS.TASK_PROGRESS, onTaskProgress)
  tickClock()
  clockTimer = window.setInterval(tickClock, 1000)
  // DashboardView 现在是应用的真实入口，必须自行完成工作区初始化，不能依赖旧 WorkbenchView 的生命周期。
  await ws.init()
  await waitForWorkspaceReady(ws)
  if (ws.displayedStoreId) { activePage.value = 'browser'; activeNav.value = '经营总览' }
})
// 概览数据（快照/采集指标/趋势）的加载、定时刷新与采集完成监听都在子组件 + use-dashboard-overview 里，
// 容器只在总览页事件（任务终态）时刷新「待开发票」卡片。
onBeforeUnmount(() => { window.removeEventListener('keydown', onKeydown); document.removeEventListener('mousedown', onDocumentMouseDown); window.removeEventListener(EXTENSIONS_CHANGED_EVENT, onExtensionsChanged); window.shopilot?.off(EVENT_CHANNELS.BROWSER_GUEST_FOCUSED, closeHostPopovers); window.shopilot?.off(EVENT_CHANNELS.BROWSER_DISMISS_OVERLAYS, closeHostPopovers); if (window.shopilot) { window.shopilot.off(EVENT_CHANNELS.TASK_PROGRESS, onTaskProgress); void window.shopilot.browser.setViewsObscured(false) } if (noticeTimer) window.clearTimeout(noticeTimer); if (clockTimer) window.clearInterval(clockTimer) })
</script>

<style scoped>
/* ============================================================================
   统一工作台外壳 · 浅色统一风（2026-11 重构）
   设计令牌全部来自 styles/tokens.css；本文件只写"外壳自己的布局"。
   规则：不允许出现硬编码颜色（除透明遮罩），不允许新增圆角/阴影档位。
   ========================================================================== */

.dashboard-shell {
  display: flex;
  width: 100%;
  height: 100%;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  background: var(--ui-canvas);
  color: var(--ui-text);
  font-size: var(--text-13);
}
.dashboard-shell.workspace-hidden {
  position: absolute;
  inset: 0;
  z-index: 0;
  opacity: 0;
  pointer-events: none;
}

/* ---------------- 左栏 ---------------- */
.dashboard-sidebar {
  /* UI v3（2026-11-10）：深色左栏。只在本子树内重定义 ui-* 令牌，
     子元素原本就引用这些变量，因此无需逐条改色；内容区保持浅色。 */
  --ui-surface: #0b1120;
  --ui-surface-subtle: #111a2e;
  --ui-surface-sunken: #172138;
  --ui-border: #1e293b;
  --ui-border-strong: #2a3750;
  --ui-text: #f1f5ff;
  --ui-text-secondary: #c3cce0;
  --ui-text-muted: #8a96b2;
  --ui-text-disabled: #5b6780;
  --brand-soft: rgba(124, 92, 245, 0.18);
  --brand-soft-hover: rgba(124, 92, 245, 0.28);
  --brand-text: #c4b5fd;
  --brand: #7c5cf5;
  --warning-text: #fbbf24;
  --danger-text: #fb7185;
  display: flex;
  width: var(--shell-sidebar-w);
  min-width: var(--shell-sidebar-w);
  flex-direction: column;
  border-right: 1px solid #1e293b;
  background: #0b1120;
  color: var(--ui-text-secondary);
  transition:
    width var(--dur-base) var(--ease),
    min-width var(--dur-base) var(--ease);
}
.dashboard-sidebar.collapsed {
  width: var(--shell-sidebar-collapsed-w);
  min-width: var(--shell-sidebar-collapsed-w);
}
.dashboard-sidebar ::-webkit-scrollbar { width: 8px; }
.dashboard-sidebar ::-webkit-scrollbar-thumb { border-radius: 8px; background: #243049; }
.dashboard-sidebar ::-webkit-scrollbar-track { background: transparent; }

/* 品牌区 */
.sb-brand {
  display: flex;
  height: var(--shell-toolbar-h);
  flex: 0 0 auto;
  align-items: center;
  gap: 10px;
  padding: 0 8px 0 14px;
  border-bottom: 1px solid transparent;
}
.sb-mark {
  width: 28px;
  height: 28px;
  flex: 0 0 28px;
  border-radius: var(--r-sm);
  object-fit: contain;
}
.sb-brand-copy {
  display: flex;
  min-width: 0;
  flex: 1;
  flex-direction: column;
  gap: 0;
  line-height: 1.25;
}
.sb-brand-copy strong {
  color: var(--ui-text);
  font-size: var(--text-14);
  font-weight: var(--weight-semibold);
  letter-spacing: -0.01em;
}
.sb-brand-copy span {
  color: var(--ui-text-muted);
  font-size: 10.5px;
  white-space: nowrap;
}
.sb-collapse {
  opacity: 0;
  transition: opacity var(--dur-fast) var(--ease);
}
.dashboard-sidebar:hover .sb-collapse,
.sb-collapse:focus-visible {
  opacity: 1;
}

/* 导航 */
.sb-nav {
  display: flex;
  min-height: 0;
  flex-direction: column;
  gap: 1px;
  padding: var(--sp-1) 8px var(--sp-2);
  overflow-y: auto;
}
.sb-group {
  display: flex;
  flex-direction: column;
  gap: 1px;
}
.sb-group-title {
  padding: 12px 8px 4px;
  color: var(--ui-text-muted);
  font-size: 10.5px;
  font-weight: var(--weight-semibold);
  letter-spacing: 0.06em;
}
.sb-item {
  display: flex;
  width: 100%;
  height: 34px;
  align-items: center;
  gap: 9px;
  padding: 0 9px;
  border: 0;
  border-radius: var(--r-sm);
  background: transparent;
  color: var(--ui-text-secondary);
  font-size: var(--text-13);
  text-align: left;
  cursor: pointer;
  transition:
    background var(--dur-fast) var(--ease),
    color var(--dur-fast) var(--ease);
}
.sb-item .ui-icon {
  color: var(--ui-text-muted);
  transition: color var(--dur-fast) var(--ease);
}
.sb-item:hover {
  background: var(--ui-surface-sunken);
  color: var(--ui-text);
}
.sb-item:hover .ui-icon {
  color: var(--ui-text-secondary);
}
.sb-item.active {
  background: var(--brand);
  color: #fff;
  font-weight: var(--weight-semibold);
  box-shadow: 0 6px 18px -8px rgba(124, 92, 245, 0.8);
}
.sb-item.active .ui-icon {
  color: #fff;
}
.sb-item-label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* 店铺区 */
.sb-stores {
  display: flex;
  min-height: 0;
  flex: 1;
  flex-direction: column;
  gap: 6px;
  padding: 6px 8px 8px;
  border-top: 1px solid var(--ui-border);
}
.sb-stores-head {
  display: flex;
  align-items: center;
  gap: 6px;
  height: 28px;
  padding: 0 2px 0 6px;
}
.sb-stores-title {
  color: var(--ui-text-muted);
  font-size: var(--text-11);
  font-weight: var(--weight-semibold);
  letter-spacing: 0.04em;
}
.sb-add {
  width: 24px;
  height: 24px;
  margin-left: auto;
  border-radius: var(--r-xs);
}
.sb-search {
  display: flex;
  height: 28px;
  align-items: center;
  gap: 6px;
  padding: 0 8px;
  border-radius: var(--r-xs);
  background: var(--ui-surface-sunken);
  color: var(--ui-text-muted);
}
.sb-search input {
  width: 100%;
  border: 0;
  background: transparent;
  color: var(--ui-text);
  font-size: var(--text-12);
  outline: none;
}
.sb-search input::placeholder {
  color: var(--ui-text-disabled);
}
.sb-store-list {
  display: flex;
  min-height: 0;
  flex: 1;
  flex-direction: column;
  gap: 1px;
  overflow-y: auto;
}
.sb-store {
  display: flex;
  width: 100%;
  height: 34px;
  align-items: center;
  gap: 8px;
  padding: 0 6px 0 8px;
  border: 0;
  border-radius: var(--r-xs);
  background: transparent;
  color: var(--ui-text-secondary);
  text-align: left;
  cursor: pointer;
  transition: background var(--dur-fast) var(--ease);
}
.sb-store:hover {
  background: var(--ui-surface-sunken);
}
.sb-store.displayed {
  background: var(--brand-soft);
}
.sb-store.displayed .sb-store-name {
  color: var(--brand-text);
  font-weight: var(--weight-semibold);
}
.sb-store-name {
  min-width: 0;
  flex: 1;
  overflow: hidden;
  color: var(--ui-text);
  font-size: var(--text-12);
  text-overflow: ellipsis;
  white-space: nowrap;
}
.sb-store-warn {
  flex: 0 0 auto;
  font-size: 10.5px;
  font-weight: var(--weight-medium);
  white-space: nowrap;
}
.sb-store-warn.warning {
  color: var(--warning-text);
}
.sb-store-warn.offline {
  color: var(--danger-text);
}
.sb-store-opening {
  flex: 0 0 auto;
  color: var(--brand-text);
  font-size: 10.5px;
  font-weight: var(--weight-medium);
  white-space: nowrap;
}
.sb-store .ui-dot {
  margin-left: 1px;
}
.store-action {
  display: inline-flex;
  width: 22px;
  height: 22px;
  flex: 0 0 22px;
  align-items: center;
  justify-content: center;
  border-radius: var(--r-xs);
  color: var(--ui-text-disabled);
  opacity: 0;
  transition:
    opacity var(--dur-fast) var(--ease),
    background var(--dur-fast) var(--ease),
    color var(--dur-fast) var(--ease);
}
.sb-store:hover .store-action,
.sb-store.displayed .store-action,
.store-action:focus-visible {
  opacity: 1;
}
.store-action:hover {
  background: var(--brand-soft);
  color: var(--brand);
}

/* 客服未读红点：固定 16px 高，绝不参与行高计算（契约见 customer-message-alert.test.ts）。
   侧栏店铺行与顶部「电商客服」页签共用同一套尺寸，避免两处红点一高一矮。 */
.unread-badge {
  display: inline-flex;
  height: 16px;
  min-width: 16px;
  align-items: center;
  justify-content: center;
  padding: 0 5px;
  font-size: 10.5px;
  line-height: 1;
}
.store-unread-badge {
  margin-left: 2px;
  flex: 0 0 auto;
}
.sb-hint {
  padding: 10px 8px;
  color: var(--ui-text-muted);
  font-size: var(--text-12);
  line-height: var(--leading-snug);
}
.sb-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  padding: 18px 10px;
  color: var(--ui-text-muted);
  font-size: var(--text-12);
  text-align: center;
}
.sb-empty-icon {
  display: grid;
  width: 38px;
  height: 38px;
  place-items: center;
  border-radius: var(--r-md);
  background: var(--ui-surface-sunken);
  color: var(--ui-text-disabled);
}
.sb-link {
  border: 0;
  background: none;
  color: var(--brand-text);
  font-size: var(--text-11);
  cursor: pointer;
}
.sb-link:hover {
  text-decoration: underline;
}

/* 左栏底部 */
.sb-foot {
  display: flex;
  align-items: center;
  gap: 2px;
  padding: 8px;
  border-top: 1px solid var(--ui-border);
}
.sb-settings {
  flex: 1;
}
.sb-trash {
  position: relative;
  flex: 0 0 auto;
}
.sb-trash-count {
  position: absolute;
  top: -1px;
  right: -1px;
  min-width: 14px;
  height: 14px;
  padding: 0 4px;
  border: 1.5px solid var(--ui-surface);
  border-radius: var(--r-full);
  background: var(--danger);
  color: #fff;
  font-size: 9.5px;
  font-weight: var(--weight-semibold);
  line-height: 11px;
  text-align: center;
}

/* 收起态轨道 */
.sb-rail {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 2px;
  padding: 10px 0;
  overflow-y: auto;
  -webkit-app-region: drag;
}
.sb-rail .ui-icon-btn {
  -webkit-app-region: no-drag;
}
.sb-rail-sep {
  width: 20px;
  height: 1px;
  margin: 6px 0;
  flex: 0 0 auto;
  background: var(--ui-border);
}
.sb-rail-btn {
  width: 36px;
  height: 34px;
  border-radius: var(--r-sm);
}
.sb-rail-btn.on {
  background: var(--brand);
  color: #fff;
  box-shadow: 0 6px 16px -8px rgba(124, 92, 245, 0.9);
}
.dashboard-sidebar .sb-rail-btn {
  color: var(--ui-text-secondary);
}
.dashboard-sidebar .sb-rail-btn:hover {
  background: var(--ui-surface-sunken);
  color: var(--ui-text);
}
.dashboard-sidebar .sb-rail-btn.on {
  background: var(--brand);
  color: #fff;
}
.rail-badge {
  position: absolute;
  top: 5px;
  right: 5px;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--danger);
}

/* ---------------- 主区 ---------------- */
.dashboard-main {
  position: relative;
  display: flex;
  min-width: 0;
  min-height: 0;
  flex: 1;
  flex-direction: column;
  overflow: hidden;
  background: var(--ui-canvas);
}
.dashboard-browser-host {
  display: flex;
  min-width: 0;
  min-height: 0;
  flex: 1 1 auto;
}
/* 非当前页：脱离布局流并隐藏视觉/命中，但保留真实尺寸 —— guest 自认可见才会继续渲染，
   渲染层重进浏览器页时也就不需要重建页面（重建 = 丢状态 + 重新登录流程）。 */
.dashboard-browser-host:not(.active) {
  position: absolute;
  inset: 0;
  z-index: 0;
  opacity: 0;
  pointer-events: none;
  transform: translate3d(-200vw, 0, 0);
  will-change: transform;
}
.dashboard-browser-host > :deep(.dashboard-browser-surface) {
  min-width: 0;
  min-height: 0;
  flex: 1 1 auto;
}

/* ---------------- 顶栏 ----------------
   与右上角原生窗口按钮（WCO，高 38px）共存：
   · 右侧留出 148px：原生按钮画在页面之上，不留白会压住内容；
   · 底色固定 #ffffff，与 App.vue 的 TOOLBAR_BG 保持同一色值（overlay 是不透明覆盖层）。 */
.dashboard-toolbar {
  position: relative;
  z-index: var(--z-sticky);
  display: flex;
  height: var(--shell-toolbar-h);
  flex: 0 0 var(--shell-toolbar-h);
  align-items: center;
  gap: var(--sp-3);
  padding: 0 148px 0 18px;
  border-bottom: 1px solid var(--ui-border);
  background: #ffffff;
  -webkit-app-region: drag;
}
.dashboard-toolbar button,
.dashboard-toolbar input,
.dashboard-toolbar select {
  -webkit-app-region: no-drag;
}
.appbar-crumb {
  display: flex;
  min-width: 0;
  align-items: center;
  gap: 5px;
  color: var(--ui-text-muted);
  font-size: var(--text-12);
  white-space: nowrap;
}
.appbar-crumb strong {
  color: var(--ui-text);
  font-size: var(--text-13);
  font-weight: var(--weight-semibold);
}

/* 工作区切换：居中，像"同一窗口里的两块屏" */
.workspace-switch {
  position: absolute;
  top: 50%;
  left: 50%;
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 2px;
  border-radius: var(--r-sm);
  background: var(--ui-surface-sunken);
  transform: translate(-50%, -50%);
}
.workspace-switch > button {
  display: inline-flex;
  height: 26px;
  align-items: center;
  gap: 5px;
  padding: 0 11px;
  border: 0;
  border-radius: var(--r-xs);
  background: transparent;
  color: var(--ui-text-muted);
  font-size: var(--text-12);
  font-weight: var(--weight-medium);
  white-space: nowrap;
  cursor: pointer;
  transition:
    background var(--dur-fast) var(--ease),
    color var(--dur-fast) var(--ease),
    box-shadow var(--dur-fast) var(--ease);
}
.workspace-switch > button:hover {
  color: var(--ui-text);
}
.workspace-switch > button.on {
  background: var(--ui-surface);
  color: var(--ui-text);
  box-shadow: var(--e1);
}

.appbar-actions {
  display: flex;
  min-width: 0;
  align-items: center;
  gap: 6px;
  margin-left: auto;
}
.appbar-search {
  display: inline-flex;
  height: 30px;
  align-items: center;
  gap: 6px;
  padding: 0 6px 0 9px;
  border: 1px solid var(--ui-border);
  border-radius: var(--r-sm);
  background: var(--ui-surface);
  color: var(--ui-text-muted);
  font-size: var(--text-12);
  cursor: pointer;
  transition:
    border-color var(--dur-fast) var(--ease),
    background var(--dur-fast) var(--ease);
}
.appbar-search:hover {
  border-color: var(--ui-border-strong);
  background: var(--ui-surface-subtle);
}
.appbar-search .ui-kbd {
  margin-left: 8px;
}
.appbar-clock {
  padding: 0 4px;
  color: var(--ui-text-muted);
  font-size: var(--text-12);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.appbar-avatar {
  display: inline-grid;
  width: 28px;
  height: 28px;
  place-items: center;
  margin-left: 2px;
  border-radius: 50%;
  background: var(--brand);
  color: #fff;
  font-size: 10.5px;
  font-weight: var(--weight-bold);
  letter-spacing: 0.02em;
}

/* 通知中心 */
.notification-anchor {
  position: relative;
  display: inline-flex;
}
.notification-dot {
  position: absolute;
  top: 5px;
  right: 5px;
  width: 6px;
  height: 6px;
  border: 1.5px solid #fff;
  border-radius: 50%;
  background: var(--danger);
}
.notification-center {
  top: 36px;
  right: 0;
  display: flex;
  width: 322px;
  max-height: 380px;
  flex-direction: column;
  gap: 1px;
  overflow-y: auto;
  padding: 6px;
  box-shadow: var(--e3);
}
.notification-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 4px 8px 8px;
  border-bottom: 1px solid var(--ui-border);
  color: var(--ui-text-muted);
  font-size: var(--text-11);
}
.notification-head strong {
  color: var(--ui-text);
  font-size: var(--text-12);
}
.notification-item {
  display: flex;
  width: 100%;
  flex-direction: column;
  gap: 2px;
  padding: 8px;
  border: 0;
  border-radius: var(--r-xs);
  background: transparent;
  text-align: left;
  cursor: pointer;
}
.notification-item:hover {
  background: var(--ui-surface-sunken);
}
.notification-item strong {
  color: var(--ui-text);
  font-size: var(--text-12);
  font-weight: var(--weight-semibold);
}
.notification-item span {
  color: var(--ui-text-muted);
  font-size: var(--text-11);
  line-height: var(--leading-snug);
}
.notification-item.tone-error strong {
  color: var(--danger-text);
}
.notification-item.tone-warning strong {
  color: var(--warning-text);
}
.notification-empty {
  padding: 16px 10px;
  color: var(--ui-text-muted);
  font-size: var(--text-11);
  line-height: var(--leading-normal);
}

/* ---------------- 弹层补充 ---------------- */
.dashboard-context-menu {
  position: fixed;
  min-width: 208px;
  padding: 4px;
}
.dialog-form {
  display: flex;
  flex-direction: column;
  gap: var(--sp-3);
  padding-top: 2px;
}
.pick-list {
  display: flex;
  max-height: 240px;
  flex-direction: column;
  gap: 1px;
  overflow-y: auto;
  padding: 2px;
  border: 1px solid var(--ui-border);
  border-radius: var(--r-sm);
}
.pick-row {
  display: flex;
  height: 32px;
  align-items: center;
  gap: 8px;
  padding: 0 8px;
  border-radius: var(--r-xs);
  color: var(--ui-text-secondary);
  font-size: var(--text-12);
  cursor: pointer;
}
.pick-row:hover {
  background: var(--ui-surface-sunken);
}
.pick-row input {
  accent-color: var(--brand);
}
.trash-row {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  padding: 8px;
  border-radius: var(--r-sm);
}
.trash-row:hover {
  background: var(--ui-surface-subtle);
}
.trash-meta {
  min-width: 0;
  flex: 1;
  color: var(--ui-text);
  font-size: var(--text-13);
}

/* 顶栏临时提示（不阻断操作的事实说明） */
.appbar-notice {
  position: fixed;
  bottom: 24px;
  left: 50%;
  z-index: var(--z-toast);
  display: inline-flex;
  max-width: 460px;
  align-items: center;
  gap: 7px;
  padding: 8px 14px;
  border: 1px solid var(--ui-border);
  border-radius: var(--r-full);
  background: var(--ui-surface);
  box-shadow: var(--e2);
  color: var(--ui-text-secondary);
  font-size: var(--text-12);
  transform: translateX(-50%);
  animation: ui-slide-up var(--dur-base) var(--ease);
}

/* ---------- 窄屏 ---------- */
@media (max-width: 1360px) {
  .appbar-clock {
    display: none;
  }
}
@media (max-width: 1180px) {
  .dashboard-sidebar {
    width: 220px;
    min-width: 220px;
  }
  .appbar-search span,
  .appbar-search .ui-kbd {
    display: none;
  }
  .appbar-search {
    width: 30px;
    justify-content: center;
    padding: 0;
  }
}
@media (max-width: 980px) {
  .dashboard-sidebar {
    position: absolute;
    top: 0;
    bottom: 0;
    left: 0;
    z-index: var(--z-overlay);
    width: 248px;
    min-width: 248px;
    box-shadow: var(--e3);
    transform: translateX(-100%);
    transition: transform var(--dur-base) var(--ease);
  }
  .dashboard-sidebar.mobile-open {
    transform: none;
  }
  .mobile-sidebar-backdrop {
    position: absolute;
    inset: 0;
    z-index: calc(var(--z-overlay) - 1);
    border: 0;
    background: rgba(16, 24, 40, 0.32);
  }
  .dashboard-toolbar {
    padding-left: 12px;
  }
  .workspace-switch {
    position: static;
    transform: none;
    margin-left: auto;
  }
  .appbar-actions {
    margin-left: 0;
  }
}
@media (min-width: 981px) {
  .mobile-nav-toggle,
  .mobile-sidebar-backdrop {
    display: none;
  }
}
@media (max-width: 760px) {
  /* 这里不能再动 padding-right：原生窗口按钮（WCO）在窄窗口里照样画在右上角，
     收掉留白就会重新压住顶栏右侧的操作（titlebar-toolbar-boundary 测试钉住这一点）。 */
  .appbar-crumb {
    display: none;
  }
}

/* 窄屏汉堡按钮 */
.mobile-nav-toggle {
  display: inline-flex;
  width: 30px;
  height: 30px;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 3px;
  border: 0;
  border-radius: var(--r-xs);
  background: transparent;
  cursor: pointer;
}
.mobile-nav-toggle span {
  display: block;
  width: 15px;
  height: 1.6px;
  border-radius: 2px;
  background: var(--ui-text-secondary);
}
.mobile-nav-toggle:hover {
  background: var(--ui-surface-sunken);
}

/* ===== Chrome 外壳槽位（工具按钮 / 应用菜单 / 通知 / 头像菜单） ===== */
.dashboard-shell { display: flex; flex-direction: column; min-height: 0; }
.dashboard-shell > .dashboard-browser-surface { flex: 1; min-height: 0; }
.chrome-apps-wrap, .chrome-notice-wrap, .chrome-profile-wrap, .chrome-extensions-wrap { position: relative; display: flex; align-items: center; }
.chrome-tool-btn {
  position: relative;
  width: 32px; height: 32px;
  display: grid; place-items: center;
  border: 0; border-radius: 50%;
  background: transparent; color: #3c4043;
  cursor: pointer;
}
.chrome-tool-btn:hover { background: rgba(60, 64, 67, .08); }
.chrome-tool-dot {
  position: absolute; top: 7px; right: 7px;
  width: 7px; height: 7px; border-radius: 50%;
  background: #d93025; border: 2px solid #fff;
}
.chrome-popover {
  position: absolute; top: 36px; right: 0; z-index: 90;
  min-width: 210px;
  padding: 6px;
  border: 1px solid #dadce0;
  border-radius: 10px;
  background: #fff;
  box-shadow: 0 16px 40px -14px rgba(32, 38, 50, .45);
}
.chrome-apps-menu { width: 236px; }
.chrome-profile-menu { width: 252px; }
.chrome-notice-menu { width: 320px; max-height: 420px; overflow: auto; }
.chrome-extensions-menu { width: 320px; max-height: 440px; overflow: auto; }
.chrome-extensions-note { padding: 8px 9px 10px; color: #5f6368; font-size: 11px; line-height: 1.5; }
.chrome-extensions-row {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 7px 9px;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: #202124;
  font: inherit;
  text-align: left;
  cursor: pointer;
}
.chrome-extensions-row:hover { background: rgba(60, 64, 67, .08); }
.chrome-extensions-row:disabled { opacity: .62; cursor: default; }
.chrome-extensions-row:disabled:hover { background: transparent; }
.chrome-extensions-icon {
  width: 26px; height: 26px; flex: 0 0 auto;
  display: grid; place-items: center;
  border-radius: 7px;
  background: #f1f3f4;
  color: #5f6368;
}
.chrome-extensions-copy { min-width: 0; flex: 1; display: flex; flex-direction: column; gap: 1px; }
.chrome-extensions-copy b { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 11.5px; font-weight: 600; }
.chrome-extensions-copy small { color: #5f6368; font-size: 9.5px; }
.chrome-extensions-switch { position: relative; width: 28px; height: 16px; flex: 0 0 auto; border-radius: 999px; background: #dadce0; transition: background .15s; }
.chrome-extensions-switch i { position: absolute; top: 2px; left: 2px; width: 12px; height: 12px; border-radius: 50%; background: #fff; box-shadow: 0 1px 2px rgba(0,0,0,.2); transition: transform .15s; }
.chrome-extensions-switch.on { background: #6d4aff; }
.chrome-extensions-switch.on i { transform: translateX(12px); }
.chrome-extensions-error { margin: 6px 9px; color: #b42318; font-size: 10.5px; line-height: 1.5; }
.chrome-popover-label { padding: 6px 9px 5px; color: #5f6368; font-size: 10px; }
.chrome-popover-sep { height: 1px; margin: 5px 4px; background: #e8eaed; }
.chrome-menu-item {
  width: 100%;
  display: flex; align-items: center; gap: 9px;
  padding: 8px 9px;
  border: 0; border-radius: 7px;
  background: transparent; color: #202124;
  font: inherit; font-size: 12px; text-align: left;
  cursor: pointer;
}
.chrome-menu-item:hover { background: rgba(60, 64, 67, .08); }
.chrome-menu-item b {
  margin-left: auto; min-width: 18px; padding: 1px 6px;
  border-radius: 9px; background: #d93025; color: #fff;
  font-size: 9px; font-weight: 600; text-align: center;
}
.chrome-profile {
  width: 28px; height: 28px; margin-left: 5px;
  display: grid; place-items: center;
  border: 0; border-radius: 50%;
  background: linear-gradient(145deg, #7c5cff, #4a2bd8);
  color: #fff; font-size: 10px; font-weight: 700;
  cursor: pointer;
}
.chrome-profile-head { display: flex; flex-direction: column; gap: 2px; padding: 7px 9px 8px; }
.chrome-profile-head strong { font-size: 12px; }
.chrome-profile-head span { color: #5f6368; font-size: 10px; }
.chrome-notice-menu .notification-head { padding: 6px 8px 8px; }
.chrome-notice-menu .notification-item { width: 100%; border: 0; background: transparent; text-align: left; }
</style>

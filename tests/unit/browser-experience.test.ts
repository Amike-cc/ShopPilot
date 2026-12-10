import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

/**
 * 浏览器常用操作守卫（2026-11-14）。
 *
 * 这些能力都依赖真实 Electron/guest，单测只锁接线：收藏必须走 bookmark.create，
 * 新标签必须把焦点交回地址栏，常用快捷键必须真的在窗口/页面两条路径上绑定。
 */
const surface = readFileSync('apps/desktop/src/renderer/src/features/workbench/DashboardBrowserSurface.vue', 'utf8')
const dashboard = readFileSync('apps/desktop/src/renderer/src/features/workbench/DashboardView.vue', 'utf8')
const core = readFileSync('apps/desktop/src/main/browser/window-browser-core.ts', 'utf8')
const channels = readFileSync('packages/shared/src/contracts/ipc.ts', 'utf8')

describe('浏览器：地址栏与收藏', () => {
  it('店铺切换菜单用独立 test id，不与店铺管理卡片重名', () => {
    expect(surface).toContain('data-test="store-menu-item"')
    expect(surface).not.toContain('data-test="store-card"')
  })

  it('地址栏聚焦即全选并展开联想，支持 Ctrl+L 回到地址栏', () => {
    expect(surface).toContain('ref="urlInput"')
    expect(surface).toContain('@focus="onAddressFocus"')
    expect(surface).toContain('selectAddress(event)')
    expect(surface).toContain('suggestionsOpen.value = true')
    expect(surface).toContain('input.select()')
    expect(surface).toContain("if (key === 'l'")
    expect(surface).toContain('focusAddress()')
  })

  it('收藏当前页走 bookmark.create，并刷新收藏列表', () => {
    expect(surface).toContain('data-test="browser-bookmark"')
    expect(surface).toContain('window.shopilot.bookmark.create({')
    expect(surface).toContain('await ws.refreshBookmarks()')
    expect(surface).toContain("ws.toast('已收藏当前页', 'success')")
    expect(surface).toContain('currentBookmarked')
  })

  it('新标签页打开后地址栏直接可输入（Chrome 内部页签）', () => {
    expect(surface).toContain('data-test="browser-new-tab"')
    expect(surface).toContain('function newTabAndFocus()')
    expect(surface).toContain("emit('new-tab')")
    // 新标签页由外壳打开为 shopilot 内部页签，并把焦点交给顶部地址栏
    expect(dashboard).toContain('function openNewTab()')
    expect(dashboard).toContain("chromeAppTabKeys.value.push('newtab')")
    expect(dashboard).toContain("querySelector<HTMLInputElement>('[data-test=\"browser-url-input\"]')")
  })
})

describe('浏览器：快捷键与标签操作', () => {
  it('补全常用快捷键：新标签/刷新/查找/前进后退/切标签', () => {
    expect(surface).toContain("key === 't'")
    expect(surface).toContain("key === 'r'")
    expect(surface).toContain("key === 'tab'")
    expect(surface).toContain("event.key === 'F5'")
    expect(surface).toContain("event.key === 'ArrowLeft'")
    expect(surface).toContain("event.key === 'ArrowRight'")
    expect(surface).toContain('switchTabByOffset(')
    expect(surface).toContain('activateTabAt(')
  })

  it('中键关标签、双击标签栏空白新建标签、滚轮横滚标签栏、全部标签入口', () => {
    expect(surface).toContain('@auxclick="onTabAuxClick(tab, $event)"')
    expect(surface).toContain('if (event.button !== 1) return')
    expect(surface).toContain('@dblclick.self="$emit(\'new-tab\')"')
    expect(surface).toContain('@wheel="onTabsWheel"')
    expect(surface).toContain('el.scrollLeft += delta')
    expect(surface).toContain('chrome-tab-scroll')
    expect(surface).toContain('ensureActiveTabVisible()')
    expect(surface).toContain('data-test="tabs-list-open"')
    expect(surface).toContain('data-test="tab-list-search"')
  })

  it('焦点在店铺页面里时，快捷键由主进程 before-input-event 转发', () => {
    expect(channels).toContain("BROWSER_SHORTCUT: 'browser:shortcut'")
    expect(core).toContain('BROWSER_SHORTCUT')
    expect(core).toContain("emitShortcut('new-tab')")
    expect(core).toContain("emitShortcut('focus-address')")
    expect(core).toContain("emitShortcut('bookmark')")
    expect(core).toContain("emitShortcut('activate-tab'")
    expect(core).toContain("emitShortcut('back')")
    expect(surface).toContain('BROWSER_SHORTCUT, onBrowserShortcut')
    expect(surface).toContain("case 'new-tab'")
    expect(surface).toContain("case 'bookmark'")
  })
})

/**
 * 2026-11-17 浏览器核心补齐：
 * 前进后退真实可用性、停止加载、关闭标签恢复、地址栏搜索、后台标签不抢焦点。
 */
describe('浏览器：核心导航能力', () => {
  it('前进/后退按钮按 canGoBack/canGoForward 置灰，加载中刷新变停止', () => {
    expect(surface).toContain('data-test="browser-back"')
    expect(surface).toContain(':disabled="!ws.activeTab?.canGoBack"')
    expect(surface).toContain('data-test="browser-forward"')
    expect(surface).toContain(':disabled="!ws.activeTab?.canGoForward"')
    expect(surface).toContain('data-test="browser-stop"')
    expect(surface).toContain('data-test="browser-reload"')
    expect(surface).toContain("ws.tabControl('stop')")
    expect(core).toContain('canGoBack: canNavigate(tab')
    expect(core).toContain('canGoForward: canNavigate(tab')
    expect(core).toContain("action === 'stop' && wc.isLoading()")
    expect(core).toContain("action === 'hard-reload'")
    expect(core).toContain('reloadIgnoringCache()')
    // 加载开始/结束都要广播 tabs，否则界面在加载期间看不到 loading
    const startLoading = core.slice(core.indexOf("wc.on('did-start-loading'"), core.indexOf("wc.on('did-stop-loading'"))
    expect(startLoading).toContain('emitTabs(tab.storeId)')
  })

  it('Ctrl+Shift+T 恢复关闭的标签；Ctrl+Shift+R 忽略缓存刷新', () => {
    expect(surface).toContain("key === 't' && event.shiftKey")
    expect(surface).toContain('ws.reopenClosedTab()')
    expect(surface).toContain("key === 'r' && event.shiftKey")
    expect(surface).toContain("ws.tabControl('hard-reload')")
    expect(core).toContain("emitShortcut('reopen-tab')")
  })

  it('关闭标签页由主进程记账，单关/批量关闭都覆盖', () => {
    expect(core).toContain("from './closed-tab-stack'")
    expect(core).toContain('shouldRememberClosedTab(tab)')
    expect(core).toContain('export function reopenClosedTab')
    expect(core).toContain('closedTabsByStore.set(storeId, popClosedTab(stack))')
    expect(channels).toContain("BROWSER_TAB_REOPEN: 'browser:tab:reopen'")
    expect(surface).toContain('data-test="tabs-menu-reopen"')
    expect(surface).toContain('data-test="tabs-menu-duplicate"')
    expect(surface).toContain('duplicateTabFromMenu')
  })

  it('地址栏既能开网址也能搜关键词，localhost 用 http', () => {
    expect(surface).toContain('resolveBrowserAddress(urlDraft.value, ws.searchEngine)')
    expect(surface).toContain("resolved.kind === 'invalid'")
    expect(surface).toContain('输入网址或搜索词')
  })

  it('页面要求后台开标签时不抢当前页；仍走同一条 createTab', () => {
    expect(core).toContain("activate: disposition !== 'background-tab'")
    expect(core).toContain('disposition=${String(disposition)}')
  })

  it('网页缩放功能已移除：无控件/快捷键/菜单角色，guest 缩放被锁在 100%', () => {
    expect(surface).not.toContain('browser-zoom')
    expect(surface).not.toContain('zoomBy(')
    expect(surface).not.toContain('BROWSER_ZOOM_COMMAND')
    expect(surface).not.toContain("key === '='")
    expect(core).not.toContain('BROWSER_ZOOM_COMMAND')
    expect(core).not.toContain("emitShortcut('zoom")
    expect(core).toContain('网页缩放已移除')
    const isolation = readFileSync('apps/desktop/src/main/browser/isolation.ts', 'utf8')
    expect(isolation).toContain("setZoomMode('disabled')")
    expect(isolation).toContain('setVisualZoomLevelLimits(1, 1)')
    expect(isolation).toContain("webContents.on('zoom-changed'")
    expect(readFileSync('apps/desktop/src/main/index.ts', 'utf8')).toContain('Menu.setApplicationMenu(null)')
  })

  it('下载使用 Chrome 风格工具栏浮层，不再占用右侧栏', () => {
    expect(surface).toContain('data-test="chrome-download-bubble"')
    expect(surface).toContain('class="cdb-progress"')
    expect(surface).toContain('data-test="download-bubble-folder"')
    expect(surface).toContain('data-test="download-bubble-open"')
    expect(surface).toContain('window.shopilot.download.open(')
    expect(surface).not.toContain("panel === 'downloads'")
    expect(surface).not.toContain('rail-downloads')
    // 左侧栏状态与 Ctrl+Shift+E 都已从外壳移除
    expect(dashboard).not.toContain('leftSidebarCollapsed')
    expect(dashboard).not.toContain('mobileNavOpen')
    expect(dashboard).not.toContain("key.toLowerCase() === 'e'")
  })

  it('右上角搜索入口与命令面板已移除；新标签页搜索框改为聚焦地址栏', () => {
    expect(dashboard).not.toContain('data-test="command-open"')
    expect(dashboard).not.toContain('openCommandPalette')
    expect(dashboard).not.toContain('command-palette')
    expect(dashboard).not.toContain("key.toLowerCase() === 'k'")
    const newTab = readFileSync('apps/desktop/src/renderer/src/features/workbench/NewTabPage.vue', 'utf8')
    expect(newTab).toContain("@click=\"$emit('focus-address')\"")
    expect(dashboard).toContain('@focus-address="focusChromeAddress"')
  })

  it('Chrome 扩展菜单/管理页接线：列出扩展、启停、本地加载与管理页签', () => {
    expect(dashboard).toContain('data-test="chrome-extensions-btn"')
    expect(dashboard).toContain('data-test="chrome-extensions-menu"')
    expect(dashboard).toContain('window.shopilot.extensions.setEnabled(')
    expect(dashboard).toContain('window.shopilot.extensions.import()')
    expect(dashboard).toContain("navigateTo('extensions')")
    const page = readFileSync('apps/desktop/src/renderer/src/features/workbench/UnifiedExtensionsPage.vue', 'utf8')
    expect(page).toContain('<AppCenterExtensions standalone />')
    expect(page).toContain('data-test="unified-extensions-page"')
    expect(readFileSync('apps/desktop/src/renderer/src/features/workbench/AppCenterExtensions.vue', 'utf8'))
      .toContain('data-test="extensions-local-import"')
  })

  it('书签 Ctrl/中键点击在后台新标签打开（Chrome 行为）', () => {
    expect(surface).toContain('onBookmarkAuxClick')
    expect(surface).toContain("if (event.button !== 1) return")
    expect(surface).toContain('ws.newTab(url, { background: true })')
    expect(surface).toContain('@auxclick="onBookmarkAuxClick(bookmark, $event)"')
  })
})

/**
 * 2026-11-30 Chrome 布局 P2：
 * omnibox 联想、书签栏完整交互、AI 右侧面板。都只锁接线与语义，
 * 真实交互由 capture-live-chrome.mjs / 验收脚本回归。
 */
describe('Chrome 外壳：omnibox / 书签栏 / AI 侧面板', () => {
  it('omnibox 联想覆盖店铺/收藏/应用/网址搜索，并可直接执行', () => {
    expect(surface).toContain('data-test="omnibox-suggestions"')
    expect(surface).toContain("data-test=\"'omnibox-suggestion-' + item.kind\"")
    expect(surface).toContain('const suggestions = computed<OmniSuggestion[]>')
    expect(surface).toContain('resolveBrowserAddress(query, ws.searchEngine)')
    expect(surface).toContain('for (const row of switchableStores.value)')
    expect(surface).toContain('for (const bookmark of ws.bookmarks)')
    expect(surface).toContain('for (const app of props.appTabs || [])')
    expect(surface).toContain('function runSuggestion(item: OmniSuggestion)')
    expect(surface).toContain("if (item.storeId) { chooseStore(item.storeId); return }")
    expect(surface).toContain("if (item.appKey) { emit('navigate-app', item.appKey); return }")
    // 选中联想后必须收起，避免遮挡页面
    const run = surface.slice(surface.indexOf('function runSuggestion'), surface.indexOf('/** 店铺 chip'))
    expect(run).toContain('suggestionsOpen.value = false')
  })

  it('书签栏支持 Ctrl+Shift+B 显隐、持久化、» 溢出菜单与右键删除', () => {
    expect(surface).toContain('data-test="chrome-bookmarks"')
    expect(surface).toContain('data-test="bookmarks-more"')
    expect(surface).toContain('data-test="bookmarks-overflow-menu"')
    expect(surface).toContain('data-test="bookmark-context-menu"')
    expect(surface).toContain('data-test="bookmark-delete"')
    expect(surface).toContain('function toggleBookmarksBar()')
    expect(surface).toContain("window.shopilot.settings.set('ui.bookmarksBarVisible', bookmarksBarOpen.value)")
    expect(surface).toContain("window.shopilot.settings.get('ui.bookmarksBarVisible')")
    // Chrome 语义：Ctrl+Shift+B 管书签栏，不再兼作右侧栏开关
    expect(surface).toContain("event.ctrlKey && event.shiftKey && event.key.toLowerCase() === 'b'")
    expect(surface).toMatch(/key\.toLowerCase\(\) === 'b'\) \{ event\.preventDefault\(\); toggleBookmarksBar\(\)/)
    expect(surface).toContain('window.shopilot.bookmark.delete(bookmarkId)')
    expect(surface).toContain('await ws.refreshBookmarks()')
    // 溢出项与右键菜单互斥关闭，避免叠在页面上
    expect(surface).toContain('bookmarksOverflowOpen.value = false')
    expect(surface).toContain('bookmarkMenu.open = false')
  })

  it('AI 按钮打开右侧面板，复用 AgentDrawer 且初始化助手', () => {
    expect(surface).toContain('data-test="chrome-ai-panel"')
    expect(surface).toContain('data-test="chrome-ai-side-panel"')
    expect(surface).toContain('<AgentDrawer title="AI 电商助手" @close="aiPanelOpen = false" />')
    expect(surface).toContain('function toggleAiPanel(): void')
    expect(surface).toContain('agent.initialize()')
    // AI 面板打开时不要再叠右侧店铺栏
    expect(surface).toContain('v-if="panelOpen && !appActive && !aiPanelOpen"')
    expect(surface).toContain('v-else-if="!appActive && !aiPanelOpen"')
  })

  it('站点信息弹层展示会话分区/登录态/代理，并可跳到环境与店铺管理', () => {
    expect(surface).toContain('data-test="chrome-site-info"')
    expect(surface).toContain('data-test="chrome-site-popover"')
    expect(surface).toContain('function toggleSiteInfo()')
    // 打开时刷新一次环境（登录态与代理绑定不是常驻数据）与站点权限记录
    expect(surface).toMatch(/function toggleSiteInfo\(\): void \{[\s\S]*?void refreshEnvironment\(\)[\s\S]*?void ws\.refreshSitePermissions\(\)/)
    expect(surface).toContain('const siteProxyLabel = computed')
    expect(surface).toContain('persist:store_${store.id}')
    expect(surface).toContain("openPanel('env')")
    expect(surface).toContain("emit('open-store-manager')")
    // 点弹层外或 Esc 都要收起，避免盖住店铺页
    expect(surface).toContain('siteInfoOpen.value = false')
    expect(surface).toMatch(/onStoreMenuOutside[\s\S]*?siteInfoOpen\.value = false/)
  })

  it('站点安全面板：连接协议、本站权限记录与清除本站数据都在地址栏弹层里', () => {
    // 连接协议：绿=加密 / 黄=明文，判断口径来自共享纯函数（与主进程、单测同源）
    expect(surface).toContain('data-test="site-connection"')
    expect(surface).toContain("describeBrowserConnection(props.appActive ? 'shopilot://workbench'")
    expect(surface).toContain('data-test="site-connection-label"')
    // 本站权限：按当前 origin 过滤（同店不同站点是不同身份，混在一起会误删）
    expect(surface).toContain('data-test="site-permissions"')
    expect(surface).toContain('const originPermissions = computed')
    expect(surface).toMatch(/ws\.sitePermissions\.filter\(row => row\.origin === origin\)/)
    expect(surface).toContain('data-test="site-permissions-empty"')
    expect(surface).toContain('data-test="site-permission-row"')
    expect(surface).toContain('data-test="site-permission-remove"')
    expect(surface).toContain('@click="removeSitePermission(row.permission)"')
    expect(surface).toContain('data-test="site-permission-remove-all"')
    // 清除本站数据：两段式确认（先按钮、再确认），并只清当前 origin
    expect(surface).toContain('data-test="site-clear-data"')
    expect(surface).toContain('data-test="site-clear-data-confirm"')
    expect(surface).toContain('@click="confirmClearSiteData"')
    expect(surface).toContain('const done = await ws.clearOriginData(origin)')
    // 切店铺后旧店记录不能留在新店面板上
    expect(surface).toMatch(/watch\(\(\) => ws\.displayedStoreId,[\s\S]*?ws\.refreshSitePermissions\(\)/)
  })

  it('工具栏下载入口显示进行中数量并打开 Chrome 浮层', () => {
    expect(surface).toContain('data-test="chrome-downloads"')
    expect(surface).toContain('const activeDownloadCount = computed')
    expect(surface).toContain("['in_progress', 'progressing', 'paused']")
    expect(surface).toContain('function toggleDownloadBubble(): void')
    expect(surface).toContain('data-test="chrome-download-bubble"')
    expect(surface).toContain('chrome-count-badge')
  })

  it('下载全局视图：独立内部页承载全量，工具栏浮层只留入口', () => {
    const page = readFileSync('apps/desktop/src/renderer/src/features/workbench/DownloadsPage.vue', 'utf8')
    expect(page).toContain('data-test="downloads-page"')
    // 筛选：状态 chips + 店铺下拉 + 关键词，全部走服务端参数
    expect(page).toContain('downloads-chip-${chip.key}')
    expect(page).toContain('data-test="downloads-store-filter"')
    expect(page).toContain('data-test="downloads-search"')
    expect(page).toContain('void ws.refreshAllDownloads()')
    expect(page).toMatch(/ws\.downloadFilterGroup = key\s*\n\s*void ws\.refreshAllDownloads\(\)/)
    // 逐条：预览 PDF / 打开 / 位置 / 移除记录；进行中给暂停取消
    expect(page).toContain('data-test="download-row-preview"')
    expect(page).toContain('data-test="download-row-open"')
    expect(page).toContain('data-test="download-row-folder"')
    expect(page).toContain('data-test="download-row-remove"')
    expect(page).toContain('data-test="download-row-pause"')
    // 清空必须两段确认，并说明"文件不删、进行中不动"
    expect(page).toContain('data-test="downloads-clear-confirm"')
    expect(page).toContain('data-test="downloads-clear-ok"')
    expect(page).toContain('@click="clearRecords"')
    expect(page).toContain('@click="removeRecord(item)"')
    // 右侧栏仍不承载下载（既有决定），浮层给进入全量页的入口
    expect(surface).not.toContain("panel === 'downloads'")
    expect(surface).toContain('data-test="downloads-open-panel"')
    expect(surface).toContain("emit('navigate-app', 'downloads')")
    // 页面注册与标题
    expect(dashboard).toContain("DownloadsPage v-else-if=\"activePage === 'downloads'\"")
    expect(dashboard).toContain("downloads: '下载'")
  })

  it('书签全局视图：跨店铺分组 + 增删改，右侧栏只留入口', () => {
    const page = readFileSync('apps/desktop/src/renderer/src/features/workbench/BookmarksPage.vue', 'utf8')
    expect(page).toContain('data-test="bookmarks-page"')
    expect(page).toContain('data-test="bookmarks-scope"')
    expect(page).toContain('data-test="bookmarks-folder"')
    expect(page).toContain('data-test="bookmarks-row"')
    // 逐条：打开（带归属店铺）、行内编辑标题/网址/文件夹、删除
    expect(page).toContain('data-test="bookmarks-open"')
    expect(page).toContain("emit('open-bookmark', { url: item.url, storeId: item.storeId })")
    expect(page).toContain('data-test="bookmarks-edit-title"')
    expect(page).toContain('data-test="bookmarks-edit-folder"')
    expect(page).toContain('data-test="bookmarks-remove"')
    // 新建收藏 / 新建文件夹 / 文件夹重命名与删除
    expect(page).toContain('data-test="bookmarks-create-form"')
    expect(page).toContain('data-test="bookmarks-folder-form"')
    expect(page).toContain('data-test="bookmarks-folder-rename"')
    expect(page).toContain('data-test="bookmarks-folder-delete"')
    // 筛选与空态
    expect(page).toContain('data-test="bookmarks-search"')
    expect(page).toContain('data-test="bookmarks-store-filter"')
    expect(page).toContain('data-test="bookmarks-empty"')
    expect(page).toContain('void ws.refreshAllBookmarks()')
    // 右侧栏仍按当前店铺列，只加一个进全量页的入口
    expect(surface).toContain('data-test="bookmarks-open-page"')
    expect(surface).toContain("emit('navigate-app', 'bookmarks')")
    // 页面注册、标题与"点开收藏"的宿主逻辑（先切店再导航）
    expect(dashboard).toContain("BookmarksPage v-else-if=\"activePage === 'bookmarks'\"")
    expect(dashboard).toContain("bookmarks: '收藏'")
    expect(dashboard).toContain('async function openBookmarkFromPage(')
    expect(dashboard).toMatch(/await ws\.showStore\(payload\.storeId\)[\s\S]*?await ws\.navigate\(payload\.url\)/)
  })

  it('重载恢复与浮层性能：state 带 muted、PDF 浮层不用毛玻璃', () => {
    const handlers = readFileSync('apps/desktop/src/main/ipc/browser-handlers.ts', 'utf8')
    const stateStart = handlers.indexOf('IPC_CHANNELS.BROWSER_STATE')
    const stateBlock = handlers.slice(stateStart, stateStart + 2400)
    // 渲染层重载后靠 browser:state 恢复；漏了 muted 会出现「静音着但图标消失」
    expect(stateBlock).toContain('muted: t.muted === true')
    const overlay = readFileSync('apps/desktop/src/renderer/src/features/workbench/PdfPreviewOverlay.vue', 'utf8')
    // 整屏毛玻璃叠在几千像素的 canvas 上会卡住合成器（实测开着浮层时截图一直挂起）
    expect(overlay).not.toMatch(/backdrop-filter\s*:/)
    expect(overlay).toContain('will-change: transform')
  })

  it('PDF 走应用内自渲染：下载条目给预览入口，非 PDF 仍交给系统程序', () => {
    // 运行时没有可用的 Chromium PDF 插件，改为 pdfjs 自渲染（组件见 PdfPreviewOverlay.vue）
    expect(surface).toContain('download-preview-pdf')
    expect(surface).toContain('function isPdfDownload(')
    expect(surface).toContain('function openDownloadEntry(')
    expect(surface).toContain('previewDownload(download)')
    expect(surface).toContain('await ws.readPdfPreview({ downloadId:')
    expect(surface).toContain('isPdfFileName(download?.fileName)')
    expect(surface).toContain('<PdfPreviewOverlay v-if="pdfPreview"')
    // 条目主文案要说明"预览"而不是"打开"，避免用户以为会弹外部程序
    expect(surface).toContain('在应用内预览：')
  })

  it('PDF 预览浮层自带翻页/缩放/关闭，且 pdfjs 按需加载', () => {
    const overlay = readFileSync('apps/desktop/src/renderer/src/features/workbench/PdfPreviewOverlay.vue', 'utf8')
    expect(overlay).toContain('data-test="pdf-preview-overlay"')
    expect(overlay).toContain('data-test="pdf-canvas"')
    expect(overlay).toContain('data-test="pdf-prev"')
    expect(overlay).toContain('data-test="pdf-next"')
    expect(overlay).toContain('data-test="pdf-zoom-in"')
    expect(overlay).toContain('data-test="pdf-close"')
    // 按需加载：pdfjs 连主包会让启动包从 ~0.9MB 涨到 ~1.8MB
    expect(overlay).toContain("import('pdfjs-dist')")
    // 解析失败要给人话，不是空白画布
    expect(overlay).toContain('PDF 打不开：')
    expect(overlay).toContain('decodeBase64ToBytes')
  })
})

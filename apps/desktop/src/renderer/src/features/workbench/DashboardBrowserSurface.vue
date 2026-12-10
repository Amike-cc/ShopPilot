<template>
  <section class="dashboard-browser-surface chrome-shell" data-test="dashboard-browser-surface" aria-label="店铺浏览器">
    <div class="chrome-tabstrip" @dblclick.self="$emit('new-tab')">
      <div class="chrome-store-chip-wrap">
        <button type="button" class="chrome-store-chip" data-test="chrome-store-chip" :class="{ empty: !store }" :title="store ? `当前店铺：${store.name} · ${store.platform} · 每店独立会话` : '选择店铺'" @click.stop="storeMenuOpen = !storeMenuOpen">
          <span class="chrome-store-dot" :style="{ background: store ? platformColor(store.platform) : 'var(--ui-border-strong)' }">{{ store ? store.name.slice(0, 1) : '店' }}</span>
          <span v-if="store" class="chrome-store-status browser-store-dot" :class="statusClass(store.status)" aria-hidden="true"></span>
          <span class="chrome-store-name" data-test="browser-current-store">{{ store ? store.name : '选择店铺' }}</span>
          <span v-if="store" class="chrome-store-plat">{{ store.platform }}</span>
          <AppIcon name="chevron-down" :size="11" />
        </button>
        <div v-show="storeMenuOpen" class="chrome-store-menu" data-test="chrome-store-menu" @click.stop>
          <div class="chrome-menu-label">切换店铺</div>
          <button
            v-for="row in switchableStores"
            :key="row.id"
            type="button"
            class="chrome-store-option store-card"
            :class="{ on: row.id === ws.displayedStoreId, displayed: row.id === ws.displayedStoreId }"
            data-test="store-menu-item"
            :data-store-id="row.id"
            @click="chooseStore(row.id)"
          >
            <span class="chrome-store-dot sm" :style="{ background: platformColor(row.platform) }">{{ row.name.slice(0, 1) }}</span>
            <span class="chrome-store-option-copy"><b class="store-name">{{ row.name }}</b><small>{{ row.platform }} · {{ statusText(row.status) }}</small></span>
            <span v-if="(ws.customerUnread[row.id] || 0) > 0" class="unread-badge store-unread-badge" data-test="store-unread" :title="`${ws.customerUnread[row.id]} 条客服未读${ws.customerMonitorActive ? '' : '（监控已暂停，显示最后读数）'}`" :style="ws.customerMonitorActive ? undefined : { opacity: 0.6 }">{{ ws.customerUnread[row.id] > 99 ? '99+' : ws.customerUnread[row.id] }}</span>
            <span v-if="row.id === ws.displayedStoreId" class="chrome-store-check">✓</span>
          </button>
          <button v-if="ws.displayedStoreId" type="button" class="chrome-store-menu-link" data-test="browser-new-store-tab" @click="newStoreTab">新建店铺标签页</button>
          <div class="chrome-store-menu-sep"></div>
          <button type="button" class="chrome-store-menu-link" @click="closeStoreMenuAnd('open-store-manager')">管理店铺</button>
          <button type="button" class="chrome-store-menu-link" @click="closeStoreMenuAnd('add-store')">+ 添加店铺</button>
        </div>
      </div>

      <div class="chrome-tabs" role="tablist" aria-label="标签页">
        <div ref="tabScrollEl" class="chrome-tab-scroll" @wheel="onTabsWheel">
          <button
            v-for="(tab, tabIndex) in ws.displayedTabs"
            :key="tab.id"
            type="button"
            draggable="true"
            :class="['chrome-tab', 'dashboard-browser-tab', { active: !appActive && ws.activeTab?.id === tab.id, 'multi-selected': isTabSelected(tab.id), pinned: tab.isPinned, dragging: dragTabId === tab.id }]"
            role="tab"
            :aria-selected="!appActive && ws.activeTab?.id === tab.id"
            :aria-label="tab.title || '新标签页'"
            :data-test="'browser-tab-' + tabIndex"
            :data-tab-id="tab.id"
            :title="tab.isPinned ? `${tab.title || tab.url || '新标签页'}（已固定）` : (tab.title || tab.url)"
            @click="onStoreTabClick(tab, $event)"
            @auxclick="onTabAuxClick(tab, $event)"
            @contextmenu.prevent.stop="openTabMenu(tab, $event)"
            @dragstart="onTabDragStart(tab, $event)"
            @dragover.prevent
            @drop.prevent="onTabDrop(tab, $event)"
            @dragend="onTabDragEnd"
          >
            <span v-if="tab.isPinned" class="browser-tab-pin" aria-hidden="true">●</span>
            <span v-if="tab.loading" class="browser-tab-spinner" aria-hidden="true"></span>
            <span v-if="tab.muted" class="browser-tab-muted" title="已静音" aria-label="已静音"><AppIcon name="volume-off" :size="12" /></span>
            <span class="chrome-tab-favicon" :style="{ background: store ? platformColor(store.platform) : '#6d4aff' }">{{ store ? store.name.slice(0, 1) : 'S' }}</span>
            <span class="browser-tab-title" :title="tab.title || tab.url">{{ tab.title || '新标签页' }}</span>
            <span class="browser-tab-close" title="关闭标签页" @click.stop="ws.closeTab(tab.id)"><AppIcon name="close" :size="12" /></span>
          </button>
          <button
            v-for="app in appTabs"
            :key="'app-' + app.key"
            type="button"
            :class="['chrome-tab', 'chrome-app-tab', { active: appActive && activeApp === app.key }]"
            role="tab"
            :aria-selected="appActive && activeApp === app.key"
            :data-test="'chrome-app-tab-' + app.key"
            :title="app.label"
            @click="$emit('navigate-app', app.key)"
            @auxclick="onAppTabAuxClick(app, $event)"
          >
            <span class="chrome-tab-favicon shopilot">SP</span>
            <span class="browser-tab-title">{{ app.label }}</span>
            <span class="browser-tab-close" title="关闭标签页" @click.stop="$emit('close-app-tab', app.key)"><AppIcon name="close" :size="12" /></span>
          </button>
        </div>
        <div class="chrome-tab-actions">
          <button type="button" class="chrome-tab-add" title="新标签页（Ctrl+T）" data-test="browser-new-tab" @click="$emit('new-tab')"><AppIcon name="plus" :size="15" /></button>
          <div class="chrome-tab-list-wrap">
            <button
              type="button"
              class="chrome-tab-add chrome-tab-list-btn"
              data-test="tabs-list-open"
              :aria-expanded="tabListOpen"
              title="所有标签页：搜索、切换与关闭"
              @click.stop="toggleTabList"
            ><AppIcon name="chevron-down" :size="14" /></button>
            <div v-if="tabListOpen" class="chrome-tab-list" data-test="tab-list-popover" @click.stop>
              <div class="chrome-tab-list-head">
                <strong>打开的标签页</strong>
                <span>{{ totalOpenTabs }}</span>
              </div>
              <input
                ref="tabListInput"
                v-model="tabListQuery"
                class="chrome-tab-list-search"
                data-test="tab-list-search"
                spellcheck="false"
                placeholder="搜索标签页"
                @keydown.esc.prevent="closeTabList"
              />
              <div class="chrome-tab-list-section">店铺标签</div>
              <button
                v-for="tab in filteredStoreTabs"
                :key="'list-' + tab.id"
                type="button"
                class="chrome-tab-list-row"
                :class="{ active: !appActive && ws.activeTab?.id === tab.id }"
                :data-test="'tab-list-item-' + tab.id"
                @click="activateTabFromList(tab)"
              >
                <span class="chrome-tab-favicon" :style="{ background: store ? platformColor(store.platform) : '#6d4aff' }">{{ store ? store.name.slice(0, 1) : 'S' }}</span>
                <span class="chrome-tab-list-copy">
                  <b>{{ tab.title || '新标签页' }}</b>
                  <small>{{ hostLabelForUrl(tab.url) }}<template v-if="tab.isPinned"> · 已固定</template></small>
                </span>
                <span class="chrome-tab-list-close" title="关闭标签页" @click.stop="closeTabFromList(tab)"><AppIcon name="close" :size="12" /></span>
              </button>
              <div v-if="filteredAppTabs.length" class="chrome-tab-list-section">应用页</div>
              <button
                v-for="app in filteredAppTabs"
                :key="'list-app-' + app.key"
                type="button"
                class="chrome-tab-list-row"
                :class="{ active: appActive && activeApp === app.key }"
                :data-test="'tab-list-app-' + app.key"
                @click="activateAppFromList(app)"
              >
                <span class="chrome-tab-favicon shopilot">SP</span>
                <span class="chrome-tab-list-copy"><b>{{ app.label }}</b><small>ShopPilot 内部页</small></span>
              </button>
              <div v-if="!filteredStoreTabs.length && !filteredAppTabs.length" class="chrome-tab-list-empty">没有匹配的标签页</div>
            </div>
          </div>
          <div v-if="selectedTabIds.length" class="dashboard-tabs-batch" data-test="tabs-batch-bar">
            <span class="tabs-batch-count" data-test="tabs-batch-count">已选 {{ selectedTabIds.length }} 个</span>
            <button type="button" class="tabs-batch-close" data-test="tabs-batch-close" @click="requestCloseSelected">关闭选中</button>
            <button type="button" class="tabs-batch-clear" data-test="tabs-batch-clear" @click="clearTabSelection">取消</button>
          </div>
        </div>
      </div>
    </div>

    <div class="chrome-toolbar">
      <button type="button" class="chrome-icon-btn" data-test="browser-back" :disabled="!ws.activeTab?.canGoBack" title="后退（Alt+←）" @click="ws.tabControl('back')"><AppIcon name="arrow-left" :size="16" /></button>
      <button type="button" class="chrome-icon-btn" data-test="browser-forward" :disabled="!ws.activeTab?.canGoForward" title="前进（Alt+→）" @click="ws.tabControl('forward')"><AppIcon name="arrow-right" :size="16" /></button>
      <button v-if="ws.activeTab?.loading" type="button" class="chrome-icon-btn" data-test="browser-stop" title="停止加载" @click="ws.tabControl('stop')"><AppIcon name="close" :size="15" /></button>
      <button v-else type="button" class="chrome-icon-btn" data-test="browser-reload" :disabled="appActive || !ws.activeTab" title="刷新（Ctrl+R / F5；Ctrl+Shift+R 忽略缓存）" @click="ws.tabControl('reload')"><AppIcon name="refresh" :size="15" /></button>
        <button type="button" class="chrome-icon-btn" data-test="nav-home" :disabled="!homeUrl" :title="homeUrl ? `店铺首页：${homeUrl}` : '店铺首页'" @click="goHome"><AppIcon name="home" :size="15" /></button>


      <div class="chrome-omnibox-wrap">
      <label class="chrome-omnibox" :class="{ 'app-mode': appActive }" aria-label="当前页面地址">
        <button
          type="button"
          class="chrome-site-chip"
          data-test="chrome-site-info"
          :title="store ? `${store.name} · ${store.platform} · 站点与会话信息` : '当前店铺会话信息'"
          @click.stop.prevent="toggleSiteInfo"
        >
          <span class="chrome-site-dot" :style="{ background: appActive ? 'linear-gradient(145deg,#7c5cff,#4a2bd8)' : (store ? platformColor(store.platform) : '#6d4aff') }">{{ appActive ? 'SP' : (store ? store.name.slice(0, 1) : 'S') }}</span>
          <AppIcon v-if="!appActive" name="lock" :size="13" />
        </button>
        <input
          ref="urlInput"
          v-model="urlDraft"
          spellcheck="false"
          data-test="browser-url-input"
          :placeholder="appActive ? '搜索店铺、功能，或输入网址' : '输入网址或搜索词，回车打开'"
          @focus="onAddressFocus"
          @input="suggestionsOpen = true"
          @keydown.enter="submitUrl"
          @keydown.esc="suggestionsOpen = false"
        />
        <button
          v-if="!appActive"
          type="button"
          class="chrome-icon-btn star"
          :class="{ on: currentBookmarked }"
          data-test="browser-bookmark"
          :disabled="!canBookmark"
          :title="currentBookmarked ? '当前页已在收藏中（Ctrl+D）' : '收藏当前页（Ctrl+D）'"
          :aria-label="currentBookmarked ? '当前页已在收藏中' : '收藏当前页'"
          @click="bookmarkCurrent"
        ><AppIcon name="star" :size="15" /></button>
      </label>
      <div v-if="suggestionsOpen && suggestions.length" class="chrome-suggestions" data-test="omnibox-suggestions" @mousedown.prevent>
        <button
          v-for="item in suggestions"
          :key="item.key"
          type="button"
          class="chrome-suggestion"
          :data-test="'omnibox-suggestion-' + item.kind"
          @mousedown.prevent="runSuggestion(item)"
        >
          <span class="cs-icon" :style="{ background: item.color }">{{ item.iconText }}</span>
          <span class="cs-copy"><b>{{ item.label }}</b><small>{{ item.hint }}</small></span>
          <span class="cs-kind">{{ item.kindLabel }}</span>
        </button>
      </div>
      <div v-if="siteInfoOpen" class="chrome-site-popover" data-test="chrome-site-popover" @click.stop>
        <div class="csp-head">
          <span class="chrome-site-dot" :style="{ background: appActive ? 'linear-gradient(145deg,#7c5cff,#4a2bd8)' : (store ? platformColor(store.platform) : '#6d4aff') }">{{ appActive ? 'SP' : (store ? store.name.slice(0, 1) : 'S') }}</span>
          <span class="csp-copy">
            <b>{{ appActive ? 'ShopPilot 内部页' : (store?.name || '未选择店铺') }}</b>
            <small>{{ appActive ? '应用页签 · 不加载远程站点' : `${store?.platform || '—'} · ${store ? statusText(store.status) : '—'}` }}</small>
          </span>
          <span v-if="!appActive" class="csp-secure"><AppIcon name="lock" :size="12" />独立会话</span>
        </div>
        <div class="csp-conn" :class="connection.kind" data-test="site-connection">
          <AppIcon :name="connection.secure ? 'lock' : (connection.kind === 'insecure' ? 'alert' : 'info')" :size="14" />
          <span class="csp-conn-copy">
            <b data-test="site-connection-label">{{ connection.label }}</b>
            <small>{{ connection.detail }}</small>
          </span>
          <span v-if="connectionHost" class="csp-conn-host" :title="connection.origin || ''">{{ connectionHost }}</span>
        </div>
        <dl class="csp-grid">
          <template v-if="!appActive && store">
            <dt>会话分区</dt><dd :title="`persist:store_${store.id}`">persist:store_{{ store.id.slice(0, 12) }}…</dd>
            <dt>登录状态</dt><dd>{{ sessionState.label }}</dd>
            <dt>代理</dt><dd>{{ siteProxyLabel }}</dd>
          </template>
          <template v-else>
            <dt>页面</dt><dd>{{ activeApp || '浏览器' }}</dd>
            <dt>说明</dt><dd>应用页签与店铺页面共享同一窗口，不访问第三方站点</dd>
          </template>
        </dl>
        <template v-if="!appActive && store">
          <div class="csp-sec" data-test="site-permissions">
            <div class="csp-sec-head">
              <span>本站权限</span>
              <span v-if="originPermissions.length" class="csp-sec-count">{{ originPermissions.length }} 条</span>
            </div>
            <div v-if="ws.sitePermissionsLoading && !originPermissions.length" class="csp-sec-empty">正在读取权限记录…</div>
            <div v-else-if="!originPermissions.length" class="csp-sec-empty" data-test="site-permissions-empty">本站没有权限记录。摄像头/麦克风会先弹窗询问，允许并记住后才记在这里。</div>
            <ul v-else class="csp-perm-list">
              <li v-for="row in originPermissions" :key="row.permission" class="csp-perm" data-test="site-permission-row">
                <span class="csp-perm-name">{{ sitePermissionLabel(row.permission) }}</span>
                <span class="csp-perm-badge" :class="row.decision">{{ sitePermissionDecisionLabel(row.decision) }}</span>
                <button type="button" class="csp-perm-remove" :title="`移除「${sitePermissionLabel(row.permission)}」记录，下次访问会重新询问`" data-test="site-permission-remove" @click="removeSitePermission(row.permission)">移除</button>
              </li>
            </ul>
            <div v-if="foreignPermissionCount" class="csp-sec-note">
              另有 {{ foreignPermissionCount }} 条记录属于其它站点。
              <button type="button" class="csp-link" data-test="site-permission-remove-all" @click="removeAllSitePermissions">全部移除</button>
            </div>
          </div>
          <div class="csp-sec" data-test="site-data">
            <div class="csp-sec-head"><span>本站数据</span></div>
            <template v-if="clearDataConfirm">
              <div class="csp-sec-note warn">清除后本站需要重新登录，页面上的本地状态也会丢失。</div>
              <div class="csp-sec-btns">
                <button type="button" class="csp-action danger" :disabled="clearingSiteData" data-test="site-clear-data-confirm" @click="confirmClearSiteData">{{ clearingSiteData ? '正在清除…' : '确认清除' }}</button>
                <button type="button" class="csp-action" @click="clearDataConfirm = false">取消</button>
              </div>
            </template>
            <template v-else>
              <div class="csp-sec-btns">
                <button type="button" class="csp-action" :disabled="!connection.origin" data-test="site-clear-data" @click="clearDataConfirm = true">{{ connectionHost ? `清除 ${connectionHost} 的数据…` : '清除本站数据（当前页没有站点）' }}</button>
              </div>
              <div class="csp-sec-note">Cookie、本地存储与缓存。权限记录不会随之删除。</div>
            </template>
          </div>
        </template>
        <div class="csp-actions">
          <button v-if="!appActive" type="button" class="csp-action" @click="siteInfoOpen = false; openPanel('env')">环境与代理</button>
          <button v-if="!appActive" type="button" class="csp-action" @click="siteInfoOpen = false; emit('open-store-manager')">店铺管理</button>
          <button type="button" class="csp-action" @click="siteInfoOpen = false">关闭</button>
        </div>
      </div>
      </div>

      <div class="chrome-toolbar-actions">
        <div class="chrome-download-wrap">
          <button
            type="button"
            class="chrome-icon-btn"
            :class="{ on: downloadBubbleOpen }"
            data-test="chrome-downloads"
            :title="activeDownloadCount ? `下载（${activeDownloadCount} 个进行中）` : '下载'"
            :aria-expanded="downloadBubbleOpen"
            @click.stop="toggleDownloadBubble"
          >
            <AppIcon name="download" :size="16" />
            <span v-if="activeDownloadCount" class="chrome-count-badge">{{ activeDownloadCount > 9 ? '9+' : activeDownloadCount }}</span>
          </button>
          <section v-if="downloadBubbleOpen" class="chrome-download-bubble" data-test="chrome-download-bubble" aria-label="下载内容" @click.stop>
            <header class="cdb-head">
              <strong>下载内容</strong>
              <button type="button" class="cdb-refresh" title="刷新下载列表" aria-label="刷新下载列表" @click="ws.refreshDownloads()"><AppIcon name="refresh" :size="13" /></button>
            </header>
            <div v-if="ws.downloadsLoading && !ws.downloads.length" class="cdb-empty" role="status">
              <span>正在读取下载…</span>
            </div>
            <div v-else-if="ws.downloadsError && !ws.downloads.length" class="cdb-empty" role="alert">
              <span>读取下载失败</span>
              <small>{{ ws.downloadsError }}</small>
              <button type="button" class="cdb-action" @click="ws.refreshDownloads()">重试</button>
            </div>
            <div v-else-if="!ws.downloads.length" class="cdb-empty" data-test="download-bubble-empty">
              <AppIcon name="download" :size="26" />
              <span>没有下载内容</span>
              <small>从店铺页面下载的文件会显示在这里</small>
            </div>
            <div v-else class="cdb-list">
              <div
                v-for="download in ws.downloads.slice(0, 10)"
                :key="download.id"
                class="cdb-item"
                :class="{ active: canControlDownload(download.state) }"
                data-test="download-bubble-item"
              >
                <span class="cdb-file-icon"><AppIcon name="download" :size="15" /></span>
                <button
                  type="button"
                  class="cdb-main"
                  :title="download.state !== 'completed' ? `在文件夹中显示：${download.fileName || '未命名文件'}` : (isPdfDownload(download) ? `在应用内预览：${download.fileName || '未命名文件'}` : `打开：${download.fileName || '未命名文件'}`)"
                  @click="openDownloadEntry(download)"
                >
                  <span class="cdb-copy">
                    <strong :title="download.fileName">{{ download.fileName || '未命名文件' }}</strong>
                    <small>{{ downloadState(download.state) }}<template v-if="download.sizeBytes"> · {{ formatSize(download.sizeBytes) }}</template></small>
                  </span>
                  <span v-if="canControlDownload(download.state)" class="cdb-progress" :class="{ indeterminate: downloadPercent(download) <= 0 }">
                    <span :style="{ width: `${downloadPercent(download)}%` }"></span>
                  </span>
                </button>
                <span v-if="canControlDownload(download.state)" class="cdb-actions">
                  <button type="button" class="cdb-action" data-test="download-pause-resume" :disabled="downloadBusy.includes(download.id)" @click="controlDownload(download.id, download.state === 'paused' ? 'resume' : 'pause')">{{ download.state === 'paused' ? '继续' : '暂停' }}</button>
                  <button type="button" class="cdb-action danger" data-test="download-cancel" :disabled="downloadBusy.includes(download.id)" @click="controlDownload(download.id, 'cancel')">取消</button>
                </span>
                <span v-else class="cdb-actions">
                  <button type="button" class="cdb-icon-action" data-test="download-bubble-folder" title="在文件夹中显示" aria-label="在文件夹中显示" @click="showInFolder(download.id)"><AppIcon name="folder" :size="14" /></button>
                  <button v-if="download.state === 'completed' && isPdfDownload(download)" type="button" class="cdb-icon-action" data-test="download-preview-pdf" title="在应用内预览 PDF" aria-label="在应用内预览 PDF" @click="previewDownload(download)"><AppIcon name="file" :size="14" /></button>
                  <button v-if="download.state === 'completed'" type="button" class="cdb-icon-action" data-test="download-bubble-open" title="打开文件" aria-label="打开文件" @click="openDownload(download.id)"><AppIcon name="external" :size="14" /></button>
                </span>
              </div>
            </div>
            <footer class="cdb-foot">
              <button type="button" data-test="downloads-open-panel" @click="openDownloadsPanel"><AppIcon name="download" :size="13" />查看全部下载</button>
              <button v-if="latestCompletedDownload" type="button" @click="showInFolder(String(latestCompletedDownload?.id || ''))"><AppIcon name="folder" :size="13" />打开所在文件夹</button>
            </footer>
          </section>
        </div>
        <button
          type="button"
          class="chrome-icon-btn"
          :class="{ on: aiPanelOpen }"
          data-test="chrome-ai-panel"
          :title="aiPanelOpen ? '收起 AI 助手' : '打开 AI 电商助手（侧面板）'"
          :aria-expanded="aiPanelOpen"
          @click="toggleAiPanel"
        ><AppIcon name="sparkles" :size="17" /></button>
        <slot name="toolbar-actions" />
        <button
          v-if="!appActive && !aiPanelOpen"
          type="button"
          class="chrome-icon-btn"
          data-test="panel-toggle"
          :title="panelOpen ? '收起侧栏' : '展开侧栏'"
          :aria-expanded="panelOpen"
          @click="togglePanel"
        ><AppIcon name="panel-right" :size="16" /></button>
      </div>
    </div>

    <div v-if="bookmarksBarOpen" class="chrome-bookmarks" data-test="chrome-bookmarks">
      <template v-if="ws.bookmarks.length">
        <button
          v-for="bookmark in visibleBookmarks"
          :key="bookmark.id"
          type="button"
          class="chrome-bookmark"
          :title="String(bookmark.url || '')"
          @click="onBookmarkClick(bookmark, $event)"
          @auxclick="onBookmarkAuxClick(bookmark, $event)"
          @contextmenu.prevent.stop="openBookmarkMenu(bookmark, $event)"
        >
          <span class="chrome-bookmark-dot" :style="{ background: store ? platformColor(store.platform) : '#6d4aff' }"></span>
          <span>{{ bookmark.title || bookmark.url }}</span>
        </button>
        <div v-if="overflowBookmarks.length" class="chrome-bookmark-overflow">
          <button type="button" class="chrome-bookmark-more" data-test="bookmarks-more" title="更多收藏" @click.stop="bookmarksOverflowOpen = !bookmarksOverflowOpen">»</button>
          <div v-show="bookmarksOverflowOpen" class="chrome-popover chrome-bookmarks-menu" data-test="bookmarks-overflow-menu" @click.stop>
            <button v-for="bookmark in overflowBookmarks" :key="bookmark.id" type="button" class="chrome-menu-item" @click="openBookmark(String(bookmark.url || '')); bookmarksOverflowOpen = false">
              <span class="chrome-bookmark-dot"></span><span>{{ bookmark.title || bookmark.url }}</span>
            </button>
          </div>
        </div>
        <span class="chrome-bookmark-spacer"></span>
        <button type="button" class="chrome-bookmark-manage" data-test="bookmarks-manage" @click="openPanel('bookmarks')">管理收藏</button>
      </template>
      <span v-else class="chrome-bookmark-empty">暂无收藏 · 点地址栏星标收藏当前页</span>
    </div>

    <div
      v-if="bookmarkMenu.open && bookmarkMenu.bookmark"
      class="chrome-bookmark-context ui-menu"
      data-test="bookmark-context-menu"
      :style="{ left: bookmarkMenu.x + 'px', top: bookmarkMenu.y + 'px' }"
      @click.stop
    >
      <button type="button" class="chrome-menu-item" @click="openBookmark(String(bookmarkMenu.bookmark?.url || '')); bookmarkMenu.open = false">打开</button>
      <button type="button" class="chrome-menu-item" data-test="bookmark-delete" @click="deleteBookmark(String(bookmarkMenu.bookmark?.id || ''))">删除收藏</button>
      <button type="button" class="chrome-menu-item" @click="openPanel('bookmarks'); bookmarkMenu.open = false">管理收藏</button>
    </div>

    <div v-if="findOpen" class="browser-find-bar" data-test="browser-find-bar" role="search">
      <input
        ref="findInput"
        v-model="findQuery"
        class="browser-find-input"
        type="text"
        placeholder="在当前页面查找"
        aria-label="在当前页面查找"
        data-test="browser-find-input"
        @input="onFindInput"
        @keydown="onFindKeydown"
      />
      <span class="browser-find-count" data-test="browser-find-count">{{ findCountLabel }}</span>
      <button type="button" class="browser-find-btn" title="上一个（Shift+Enter）" aria-label="上一个命中" :disabled="!findHasQuery" @click="stepFind(false)">↑</button>
      <button type="button" class="browser-find-btn" title="下一个（Enter）" aria-label="下一个命中" :disabled="!findHasQuery" @click="stepFind(true)">↓</button>
      <button type="button" class="browser-find-btn close" title="关闭（Esc）" aria-label="关闭查找" @click="closeFind">×</button>
    </div>

    <!-- 页面加载进度：Chrome 在标签上转圈，这里再给一条内容区顶部的细进度条（长页面加载时有"还在动"的反馈） -->
    <div v-if="pageLoading" class="browser-load-progress" data-test="browser-load-progress" role="progressbar" aria-label="页面加载中"></div>

    <div class="dashboard-browser-body">
      <div class="dashboard-browser-main">
        <div v-if="appActive" class="chrome-app-host" data-test="chrome-app-host">
          <slot name="app-content" />
        </div>
        <div v-show="!appActive" class="dashboard-browser-viewport viewport" data-test="dashboard-browser-viewport">
          <webview
            v-for="item in openWebviews"
            :key="item.key"
            :ref="webviewRefCallback(item.key)"
            class="dashboard-browser-webview"
            :class="{ active: item.storeId === ws.displayedStoreId && item.tabId === ws.activeTab?.id }"
            :partition="`persist:store_${item.storeId}`"
            src="about:blank"
            :data-store-id="item.storeId"
            :data-tab-id="item.tabId"
            :aria-label="`${item.storeName} · ${item.tabTitle || '新标签页'}`"
            allowpopups
            allowfullscreen
            @did-attach="handleWebviewAttach(item)"
            @did-start-loading="onWebviewLoading(item, true)"
            @did-stop-loading="onWebviewLoading(item, false)"
            @dom-ready="onWebviewDomReady(item)"
            @found-in-page="onFoundInPage"
            @did-fail-load="handleWebviewFailure(item, $event)"
            @did-finish-load="clearWebviewError(item)"
            @destroyed="handleWebviewDestroyed(item)"
          ></webview>
          <div v-if="webviewDiagnostics.length" class="dashboard-browser-webview-diagnostics" :class="{ collapsed: diagnosticsCollapsed }" data-test="webview-diagnostics">
            <!-- 收起态：整条只剩一行胶囊（占位最小化——2026-10-21 用户反馈）；失败数仍可见，展开是主动动作 -->
            <button
              v-if="diagnosticsCollapsed"
              type="button"
              class="mini-btn icon-btn diagnostic-pill"
              :aria-expanded="false"
              aria-label="展开浏览器视图诊断详情（失败列表仍会保留）"
              @click="diagnosticsCollapsed = false"
            >{{ failedDiagnostics.length ? `浏览器诊断 · ${failedDiagnostics.length} 个页面未就绪` : '浏览器诊断 · 连接中' }} ▸</button>
            <template v-else>
              <div class="diagnostic-head">
                <strong>浏览器视图诊断</strong>
                <span class="diagnostic-count">{{ failedDiagnostics.length ? `${failedDiagnostics.length} 个页面未就绪` : '连接中' }}</span>
                <button
                  type="button"
                  class="mini-btn icon-btn diagnostic-collapse"
                  :aria-expanded="true"
                  aria-label="收起诊断详情（失败列表仍会保留）"
                  @click="diagnosticsCollapsed = true"
                >收起</button>
              </div>
              <!-- live region 只包文本：按钮放在 region 外，避免每次店铺/标签切换都被朗读器重播一遍控件 -->
              <div class="diagnostic-list" aria-live="polite" aria-atomic="false">
                <span v-for="diagnostic in webviewDiagnostics" :key="diagnostic.key" class="diagnostic-text">{{ diagnostic.text }}</span>
              </div>
              <div v-if="failedDiagnostics.length" class="diagnostic-actions-list">
                <div v-for="diagnostic in failedDiagnostics" :key="diagnostic.key" class="diagnostic-actions">
                  <span class="diagnostic-action-store">{{ diagnostic.storeName }}</span>
                  <button type="button" class="mini-btn icon-btn" :aria-label="`重试连接 ${diagnostic.storeName}`" @click="retryWebview(diagnostic.key)"><img class="button-icon" :src="browserRetryIcon" alt="" />重试</button>
                  <button type="button" class="mini-btn icon-btn" :aria-label="`检查 ${diagnostic.storeName} 代理`" @click="openProxyPanel(diagnostic)">检查代理</button>
                  <button type="button" class="mini-btn icon-btn" :aria-label="`重新登录 ${diagnostic.storeName}`" @click="reopenHome(diagnostic)">重新登录</button>
                  <button type="button" class="mini-btn icon-btn" :aria-label="`清理 ${diagnostic.storeName} 站点数据（保留登录态）`" @click="clearSiteData(diagnostic)">清理站点数据</button>
                </div>
              </div>
            </template>
          </div>
        </div>
      </div>

      <aside v-if="aiPanelOpen" class="chrome-ai-panel" data-test="chrome-ai-side-panel" aria-label="AI 电商助手">
        <AgentDrawer title="AI 电商助手" @close="aiPanelOpen = false" />
      </aside>

            <aside v-if="panelOpen && !appActive && !aiPanelOpen" class="dashboard-browser-panel right-panel" data-test="right-panel" data-dashboard-test="dashboard-browser-panel" aria-label="店铺工作台侧栏">
        <div class="dashboard-browser-panel-tabs panel-tabs" role="tablist" aria-label="店铺工作台面板">
          <button v-for="item in panelItems" :key="item.key" type="button" :class="['ptab', { active: panel === item.key, on: panel === item.key }]" role="tab" :aria-selected="panel === item.key" @click="selectPanel(item.key)">
            <AppIcon class="panel-tab-icon" :name="item.icon" :size="14" />{{ item.label }}
          </button>
        </div>

        <div v-for="confirmation in confirmations" :key="confirmation.runId" class="confirm-bar" data-test="task-confirm">
          <div class="confirm-copy"><strong>需要人工确认</strong><span>{{ confirmation.message }}<template v-if="confirmation.stepIndex != null">（步骤 {{ confirmation.stepIndex + 1 }}）</template></span></div>
          <div class="confirm-actions"><button type="button" class="confirm-allow" data-test="confirm-allow" @click="confirmRun(confirmation.runId, true)">允许</button><button type="button" class="confirm-deny" data-test="confirm-deny" @click="confirmRun(confirmation.runId, false)">拒绝</button></div>
        </div>

        <div v-if="panel === 'bookmarks'" class="dashboard-browser-panel-body" data-test="bookmarks-panel">
          <div class="browser-panel-heading">
            <strong>收藏</strong>
            <span class="history-head-actions">
              <button type="button" data-test="bookmarks-open-page" @click="emit('navigate-app', 'bookmarks')">全部收藏</button>
              <button type="button" data-test="bookmark-folder-new" @click="folderCreating = !folderCreating">新建文件夹</button>
              <button type="button" @click="ws.refreshBookmarks()"><AppIcon name="refresh" :size="12" />刷新</button>
            </span>
          </div>
          <div v-if="folderCreating" class="bookmark-folder-form" data-test="bookmark-folder-form">
            <input v-model="folderNameDraft" maxlength="80" placeholder="文件夹名称" data-test="bookmark-folder-name" @keydown.enter.prevent="submitCreateFolder" />
            <button type="button" class="mini-btn primary" data-test="bookmark-folder-save" :disabled="!folderNameDraft.trim()" @click="submitCreateFolder">保存</button>
            <button type="button" class="mini-btn" @click="cancelCreateFolder">取消</button>
          </div>
          <div v-if="entryRoutes.length" class="env-sec" data-test="entry-routes">
            <div class="env-h"><PlatformIcon :name="displayedPlatformName" :size="14" /><span class="entry-routes-title">{{ displayedPlatformName }} · 平台入口</span></div>
            <button v-for="route in entryRoutes" :key="route.url" type="button" class="browser-panel-row entry-route" data-test="entry-route" @click="ws.navigate(route.url)"><span class="browser-panel-row-copy"><strong class="row-main">{{ route.title }}</strong><small>{{ shortUrl(route.url) }}</small></span><span class="browser-panel-row-action"><AppIcon name="chevron-right" :size="14" /></span></button>
            <div class="env-note">平台入口由内置适配器提供，页面改版可能调整地址；失效可直接在下方自建收藏。</div>
          </div>
          <div v-if="!ws.bookmarks.length && !ws.bookmarkFolders.length" class="browser-panel-empty"><img class="browser-state-art" :src="bookmarksArt" alt="暂无收藏" /><span>暂无收藏</span></div>

          <div v-for="group in bookmarkGroups" :key="group.id || 'root'" class="bookmark-group">
            <div v-if="group.folder" class="bookmark-folder-head" data-test="bookmark-folder">
              <AppIcon name="folder" :size="13" />
              <template v-if="renamingFolderId === group.folder.id">
                <input v-model="folderRenameDraft" maxlength="80" class="bookmark-folder-rename" data-test="bookmark-folder-rename-input" @keydown.enter.prevent="submitRenameFolder(group.folder.id)" />
                <button type="button" class="mini-btn primary" data-test="bookmark-folder-rename-save" @click="submitRenameFolder(group.folder.id)">保存</button>
                <button type="button" class="mini-btn" @click="renamingFolderId = null">取消</button>
              </template>
              <template v-else>
                <strong>{{ group.folder.name }}</strong>
                <span class="bookmark-folder-count">{{ group.items.length }}</span>
                <span class="bookmark-folder-actions">
                  <button type="button" data-test="bookmark-folder-rename" @click.stop="startRenameFolder(group.folder)">重命名</button>
                  <button type="button" class="danger" data-test="bookmark-folder-delete" @click.stop="ws.deleteBookmarkFolder(group.folder.id)">删除</button>
                </span>
              </template>
            </div>
            <div v-if="group.folder && !group.items.length" class="env-note">空文件夹</div>
            <template v-for="bookmark in group.items" :key="bookmark.id">
              <div v-if="editingBookmarkId === bookmark.id" class="bookmark-edit" data-test="bookmark-edit-form">
                <input v-model="bookmarkEditTitle" maxlength="300" placeholder="标题" data-test="bookmark-edit-title" />
                <input v-model="bookmarkEditUrl" spellcheck="false" placeholder="网址（http/https）" data-test="bookmark-edit-url" />
                <select v-model="bookmarkEditFolder" data-test="bookmark-edit-folder">
                  <option value="">（根级）</option>
                  <option v-for="folder in ws.bookmarkFolders" :key="folder.id" :value="folder.id">{{ folder.name }}</option>
                </select>
                <div class="bookmark-edit-actions">
                  <button type="button" class="mini-btn primary" data-test="bookmark-edit-save" @click="saveBookmarkEdit(bookmark)">保存</button>
                  <button type="button" class="mini-btn" data-test="bookmark-edit-cancel" @click="editingBookmarkId = null">取消</button>
                </div>
              </div>
              <div v-else class="browser-panel-row bookmark-row" data-test="bookmark-row" role="button" tabindex="0" @click="ws.navigate(bookmark.url)" @keydown.enter.prevent="ws.navigate(bookmark.url)">
                <span class="browser-panel-row-copy"><strong>{{ bookmark.title || bookmark.url }}</strong><small>{{ shortUrl(bookmark.url) }}</small></span>
                <span class="browser-panel-row-action" title="编辑收藏" @click.stop="startEditBookmark(bookmark)"><AppIcon name="settings" :size="13" /></span>
                <span class="browser-panel-row-action danger" title="删除收藏" @click.stop="removeBookmark(bookmark.id)"><AppIcon name="close" :size="12" /></span>
              </div>
            </template>
          </div>
        </div>

        <div v-else-if="panel === 'history'" class="dashboard-browser-panel-body panel-body history-body" data-test="history-panel">
          <div class="browser-panel-heading">
            <strong>历史</strong>
            <span class="history-head-actions">
              <button type="button" data-test="history-clear" :disabled="!ws.history.length" @click="ws.clearHistory()">清空</button>
              <button type="button" @click="ws.refreshHistory()"><AppIcon name="refresh" :size="12" />刷新</button>
            </span>
          </div>
          <input v-model="historyQuery" class="history-search" data-test="history-search" type="search" placeholder="搜索标题或网址" aria-label="搜索浏览历史" />
          <div v-if="!filteredHistory.length" class="browser-panel-empty" data-test="history-empty"><span>{{ historyQuery ? '没有匹配的记录' : '暂无浏览记录' }}</span></div>
          <button v-for="item in filteredHistory" :key="item.id" type="button" class="browser-panel-row" data-test="history-row" @click="ws.navigate(item.url)">
            <span class="browser-panel-row-copy">
              <strong>{{ item.title || item.url }}</strong>
              <small>{{ shortUrl(item.url) }} · {{ formatHistoryTime(item.visitedAt) }}<template v-if="item.visitCount > 1"> · {{ item.visitCount }} 次</template></small>
            </span>
            <span class="browser-panel-row-action danger" title="删除这条记录" @click.stop="ws.removeHistory(item.id)"><AppIcon name="close" :size="12" /></span>
          </button>
        </div>

        <div v-else-if="panel === 'env'" class="dashboard-browser-panel-body panel-body env-body">
          <div class="browser-panel-heading"><strong>环境与安全</strong><button type="button" @click="refreshEnvironment"><AppIcon name="refresh" :size="12" />刷新</button></div>
          <div class="env-sec">
            <div class="env-h">网络出口</div>
            <div class="bind-row"><select v-model="proxyBindId" aria-label="网络出口" @change="applyBind"><option value="">直连（不使用代理）</option><option v-for="p in proxies" :key="p.id" :value="p.id">{{ p.label || `${p.host}:${p.port}` }}</option></select></div>
            <div v-if="envBindingNote" class="env-note">{{ envBindingNote }}</div>
            <div v-if="proxyAuthObserved" class="env-note ok">✔ 最近一次代理认证已由主进程安全处理</div>
          </div>

          <div class="env-sec">
            <div class="env-h">代理列表</div>
            <div v-if="!proxies.length" class="proxy-item proxy-empty-row"><img class="browser-inline-art" :src="networkArt" alt="暂无代理" /><div class="p-info"><div class="row-main">暂无代理</div><div class="row-sub">添加代理后可检测或删除</div></div></div>
            <div v-for="p in proxies" :key="p.id" class="proxy-item">
              <span class="p-dot" :class="`proxy-${p.status}`" :title="`状态：${p.status}`"></span>
              <div class="p-info"><div class="row-main">{{ p.label || p.host }}<span v-if="p.hasCredential" title="含凭据"> 🔑</span></div><div class="row-sub">{{ p.type }}://{{ p.host }}:{{ p.port }} · {{ p.lastLatencyMs != null ? `${p.lastLatencyMs} ms` : '未检测' }}</div></div>
              <button type="button" class="mini-btn" :disabled="testingIds.includes(p.id)" @click="testProxy(p)">{{ testingIds.includes(p.id) ? '…' : '检测' }}</button>
              <button type="button" class="row-del" title="删除" @click="removeProxy(p.id)"><AppIcon name="trash" :size="14" /></button>
            </div>
            <div class="proxy-add">
              <input v-model="np.label" placeholder="名称（可选）" />
              <div class="add-line"><select v-model="np.type" aria-label="代理类型"><option value="http">http</option><option value="https">https</option><option value="socks5">socks5</option></select><input v-model="np.host" class="f-host" placeholder="主机" /><input v-model.number="np.port" class="f-port" type="number" placeholder="端口" /></div>
              <div class="add-line"><input v-model="np.user" placeholder="用户名（可选）" autocomplete="off" /><input v-model="np.pass" type="password" placeholder="密码（可选，本机加密存储）" autocomplete="new-password" /></div>
              <button type="button" class="mini-btn primary" :disabled="!np.host || !np.port" @click="addProxy"><img class="button-icon" :src="settingsSaveIcon" alt="" />保存代理</button>
            </div>
          </div>

          <div class="env-sec">
            <div class="env-h">环境指纹 <span class="env-lock-state" :class="{ locked: profileLocked }">{{ profileLocked ? '已锁定' : '可修改' }}</span><button type="button" class="mini-btn env-action" data-test="profile-edit" :disabled="profileBusy" @click="openProfileEditor">{{ profileOpen ? '收起编辑' : '编辑指纹' }}</button><button type="button" class="mini-btn env-action" :disabled="verifying" @click="verifyEnv">{{ verifying ? '验证中…' : '打开店铺页面后验证' }}</button></div>
            <div v-if="profileOpen" class="profile-editor" data-test="profile-editor">
              <div v-if="profileError" class="env-note error" role="alert">{{ profileError }}</div>
              <label class="profile-field profile-field-wide"><span>User-Agent</span><input v-model="profileDraft.userAgent" data-test="profile-user-agent" :disabled="profileLocked" spellcheck="false" /></label>
              <div class="profile-grid">
                <label class="profile-field"><span>语言</span><input v-model="profileDraft.language" data-test="profile-language" :disabled="profileLocked" placeholder="zh-CN" /></label>
                <label class="profile-field"><span>时区</span><input v-model="profileDraft.timezone" data-test="profile-timezone" :disabled="profileLocked" placeholder="Asia/Shanghai" /></label>
                <label class="profile-field"><span>屏幕宽</span><input v-model.number="profileDraft.screenWidth" type="number" min="1" max="16384" :disabled="profileLocked" /></label>
                <label class="profile-field"><span>屏幕高</span><input v-model.number="profileDraft.screenHeight" type="number" min="1" max="16384" :disabled="profileLocked" /></label>
                <label class="profile-field"><span>色深</span><input v-model.number="profileDraft.colorDepth" type="number" min="1" max="64" :disabled="profileLocked" /></label>
                <label class="profile-field"><span>CPU 核心</span><input v-model.number="profileDraft.hardwareConcurrency" type="number" min="1" max="256" :disabled="profileLocked" /></label>
                <label class="profile-field"><span>WebGL 厂商</span><input v-model="profileDraft.webglVendor" :disabled="profileLocked" /></label>
                <label class="profile-field"><span>WebGL 渲染器</span><input v-model="profileDraft.webglRenderer" :disabled="profileLocked" /></label>
              </div>
              <div class="profile-actions">
                <button type="button" class="mini-btn primary" data-test="profile-save" :disabled="profileBusy || profileLocked" @click="saveProfile">{{ profileBusy ? '保存中…' : '保存指纹' }}</button>
                <button type="button" class="mini-btn" data-test="profile-lock" :disabled="profileBusy" @click="toggleProfileLock">{{ profileLocked ? '解锁环境' : '锁定环境' }}</button>
              </div>
              <div class="env-note">锁定后不可修改，会话包导入也不会覆盖本店指纹。保存会刷新已打开页面。</div>
            </div>
            <div v-if="!verifyItems.length" class="env-note env-empty-note"><img class="browser-inline-art" :src="networkArt" alt="环境尚未验证" /><span>未验证。字段实际值需在店铺浏览器打开后采集，无法验证的字段如实标记“未验证”。</span></div>
            <div v-for="item in verifyItems" :key="item.field" class="verify-item"><img class="verify-status-icon" :src="item.state === 'verified' ? verifiedIcon : unknownIcon" :alt="item.state === 'verified' ? '已验证' : '未验证'" /><div class="v-info"><div class="row-main">{{ item.field }}</div><div class="row-sub" :title="`期望 ${item.expected} / 实际 ${item.actual ?? '—'}`">期望 {{ clip(item.expected) }} → 实际 {{ clip(item.actual) }}</div></div></div>
          </div>

          <div class="env-sec" data-test="session-sec">
            <div class="env-h">会话与 Cookie <button type="button" class="mini-btn env-action" data-test="session-check-login" :disabled="loginCheckBusy || !loginCheckReady" :title="loginCheckTitle" @click="checkLoginStatus">{{ loginCheckButtonText(loginCheckBusy) }}</button></div>
            <!-- 主进程返回的会话状态：以前只写进 ref 没有上屏，用户看不到"需检查" -->
            <div :class="['env-note', `session-state-${sessionState.kind}`]" data-test="session-state"><strong>会话状态：{{ sessionState.label }}</strong> · {{ sessionState.detail }}</div>
            <!-- 主动检测结果：tone 决定颜色，label + detail 直接上屏；结构不认识时如实显示「未识别」 -->
            <div v-if="loginCheckView" :class="['env-note', `login-check-${loginCheckView.tone}`]" data-test="session-check-login-result"><strong>{{ loginCheckView.label }}</strong> · {{ loginCheckView.detail }}</div>
            <!-- 行内提示：检测失败的原因，或按钮为什么点不动（不用 alert / window.confirm） -->
            <div v-if="loginCheckNote" class="env-note" data-test="session-check-login-note">{{ loginCheckNote }}</div>
            <div class="cf-btns"><button type="button" class="mini-btn" data-test="btn-export-session" :disabled="secBusy" @click="exportSession"><img class="button-icon" :src="sessionExportIcon" alt="" />导出加密会话包…</button><button type="button" class="mini-btn" data-test="btn-import-session" :disabled="secBusy" @click="importSession"><img class="button-icon" :src="sessionImportIcon" alt="" />导入会话包…</button></div>
            <div class="env-note">导出包经口令加密并带有效期；口令由主进程托管窗口采集，不经过界面脚本。</div>
            <input v-model="ckSearch" class="ck-search" placeholder="搜索 Cookie（名称/域）" @input="refreshCookies" />
            <div class="row-sub cookie-count">共 {{ cookiesTotal }} 条<span v-if="ckSearch">（筛选后 {{ cookies.length }}）</span></div>
            <div v-for="cookie in cookies.slice(0, 40)" :key="cookie.domain + cookie.path + cookie.name" class="proxy-item ck-item"><div class="p-info"><div class="row-main" :title="cookie.valuePreview">{{ cookie.name }}<span v-if="cookie.httpOnly" class="ck-flag">HttpOnly</span><span v-if="cookie.secure" class="ck-flag">Secure</span></div><div class="row-sub">{{ cookie.domain }}{{ cookie.path }} · {{ cookie.session ? '会话级' : cookie.expires }} · {{ cookie.valuePreview }}</div></div><button type="button" class="row-del" title="删除该 Cookie" @click="delCookie(cookie)"><AppIcon name="trash" :size="14" /></button></div>
            <button v-if="cookiesTotal > 0" type="button" class="mini-btn danger-btn" @click="clearCookies">清空该店铺全部 Cookie</button>
          </div>

          <div class="env-sec" data-test="lock-sec">
            <div class="env-h">应用锁</div>
            <template v-if="!ws.securityEnabled">
              <div class="env-note">未设置主密码。设置后可随时锁定应用；锁定会隐藏浏览器视图并拒绝业务操作。</div>
              <button type="button" class="mini-btn primary" data-test="lock-open-settings" @click="emit('open-settings', 'security')">去设置中心设置主密码 →</button>
            </template>
            <template v-else>
              <div class="cf-btns"><button type="button" class="mini-btn primary" data-test="btn-lock-now" @click="lockNow"><img class="button-icon" :src="securityLockIcon" alt="" />立即锁定</button><button type="button" class="mini-btn" data-test="lock-open-settings" @click="emit('open-settings', 'security')">安全设置 →</button></div>
              <div class="env-note">空闲自动锁定：{{ ws.idleMinutes ? ws.idleMinutes + ' 分钟' : '关闭' }}（在「设置中心 → 安全」中调整）</div>
            </template>
          </div>

          <div class="env-sec" data-test="diag-sec">
            <div class="env-h">备份与诊断</div>
            <div class="env-note">备份、恢复、诊断包与审计导出已移至「设置中心 → 数据与维护」，避免两处入口各自演化。</div>
            <button type="button" class="mini-btn" data-test="diag-open-settings" @click="emit('open-settings', 'maintenance')">打开数据与维护 →</button>
          </div>
        </div>
      </aside>

      <aside v-else-if="!appActive && !aiPanelOpen" class="dashboard-browser-panel right-panel collapsed panel-rail" data-test="right-panel" data-dashboard-test="dashboard-browser-panel" aria-label="已收起的店铺工作台侧栏">
        <button type="button" class="panel-rail-expand" data-test="panel-expand" title="展开侧栏" @click="setPanelOpen(true)"><img :src="panelExpandIcon" alt="" /></button>
        <button v-for="item in panelItems" :key="item.key" type="button" class="panel-rail-button" :class="{ on: panel === item.key }" :data-test="`rail-${item.key}`" :title="item.label" @click="openPanel(item.key)"><AppIcon :name="item.icon" :size="17" /></button>
      </aside>
    </div>

    <!-- 标签页右键菜单：关闭/复制/固定/批量关闭/恢复（批量项会先弹二次确认） -->
    <div
      v-if="tabMenu.open"
      class="tabs-context-menu"
      data-test="tabs-context-menu"
      role="menu"
      :style="{ left: tabMenu.x + 'px', top: tabMenu.y + 'px' }"
    >
      <button type="button" role="menuitem" data-test="tabs-menu-close" @click="closeTabFromMenu">关闭标签页</button>
      <button type="button" role="menuitem" data-test="tabs-menu-duplicate" :disabled="!menuTarget || !menuTarget.url || menuTarget.url === 'about:blank'" @click="duplicateTabFromMenu">复制标签页</button>
      <button type="button" role="menuitem" data-test="tabs-menu-toggle-pin" :disabled="!menuTarget" @click="togglePinFromMenu">{{ pinMenuLabelText }}</button>
      <button type="button" role="menuitem" data-test="tabs-menu-toggle-mute" :disabled="!menuTarget" @click="toggleMuteFromMenu">{{ menuTarget?.muted ? '取消静音' : '静音标签页' }}</button>
      <button type="button" role="menuitem" data-test="tabs-menu-close-others" :disabled="!menuOtherCount && !menuOtherIncludesPinned" @click="requestCloseOthers()">
        关闭其他标签页<span class="tabs-menu-count">{{ menuOtherIncludesPinned ? visibleTabs.length - 1 : menuOtherCount }}</span>
      </button>
      <button type="button" role="menuitem" data-test="tabs-menu-close-all" :disabled="!visibleTabs.length" @click="requestCloseAll()">
        关闭全部标签页<span class="tabs-menu-count">{{ menuAllIncludesPinned ? visibleTabs.length : menuAllCount }}</span>
      </button>
      <button type="button" role="menuitem" data-test="tabs-menu-reopen" @click="reopenClosedFromMenu">重新打开关闭的标签页</button>
      <template v-if="selectedTabIds.length > 1">
        <div class="tabs-menu-sep"></div>
        <button type="button" role="menuitem" data-test="tabs-menu-close-selected" @click="requestCloseSelected">
          关闭选中的 {{ selectedTabIds.length }} 个
        </button>
      </template>
    </div>

    <!-- 批量关闭二次确认：不用 window.confirm，避免阻塞渲染进程与 CDP 会话 -->
    <div v-if="pendingTabClose" class="tabs-confirm-mask" data-test="tabs-close-confirm" @click.self="cancelTabClose">
      <div class="tabs-confirm-card" role="alertdialog" aria-modal="true" aria-labelledby="tabs-confirm-title">
        <h3 id="tabs-confirm-title" data-test="tabs-close-title">{{ pendingTabClose.title }}</h3>
        <p data-test="tabs-close-detail">{{ pendingTabClose.detail }}</p>
        <div class="tabs-confirm-actions">
          <button type="button" class="tabs-confirm-cancel" data-test="tabs-close-cancel" @click="cancelTabClose">取消</button>
          <button type="button" class="tabs-confirm-ok" data-test="tabs-close-ok" @click="confirmTabClose">确认关闭</button>
        </div>
      </div>
    </div>

    <div v-if="pendingPanelConfirmation" class="tabs-confirm-mask" data-test="panel-confirm" @click.self="cancelPanelConfirmation">
      <div class="tabs-confirm-card" role="alertdialog" aria-modal="true" aria-labelledby="panel-confirm-title">
        <h3 id="panel-confirm-title">{{ pendingPanelConfirmation.title }}</h3>
        <p>{{ pendingPanelConfirmation.detail }}</p>
        <div class="tabs-confirm-actions">
          <button type="button" class="tabs-confirm-cancel" data-test="panel-confirm-cancel" @click="cancelPanelConfirmation">取消</button>
          <button type="button" class="tabs-confirm-ok" data-test="panel-confirm-ok" @click="confirmPanelConfirmation">确认</button>
        </div>
      </div>
    </div>

    <PdfPreviewOverlay v-if="pdfPreview" :file-name="pdfPreview.fileName" :data="pdfPreview.data" @close="pdfPreview = null" />
  </section>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import AppIcon from '../../components/ui/AppIcon.vue'
import AgentDrawer from '../agent/AgentDrawer.vue'
import PdfPreviewOverlay from './PdfPreviewOverlay.vue'
import bookmarksArt from '../../assets/ui/browser/bookmarks.png'
import networkArt from '../../assets/ui/browser/network.png'
import securityLockIcon from '../../assets/generated/ui-icons/security-lock-gen.png'
import browserRetryIcon from '../../assets/generated/ui-icons/browser-retry-gen.png'
import sessionExportIcon from '../../assets/generated/ui-icons/session-export-gen.png'
import sessionImportIcon from '../../assets/generated/ui-icons/session-import-gen.png'
import settingsSaveIcon from '../../assets/generated/ui-icons/settings-save-gen.png'
import panelExpandIcon from '../../assets/generated/ui-icons/panel-expand-gen.png'
import verifiedIcon from '../../assets/generated/ui-icons/browser-verified-gen.png'
import unknownIcon from '../../assets/generated/ui-icons/browser-unknown-gen.png'
import { useWorkspaceStore } from '../../stores/workspace'
import { useAgentStore } from '../../stores/agent'
import { EVENT_CHANNELS } from '@shared/contracts/ipc'
// 标签栏「固定 / 拖拽重排」的纯逻辑（菜单文案、落点 → 新顺序）
// 「主动检测登录状态」的纯逻辑（结果文案 / 按钮文案 / 按钮门控）
import { canCheckLogin, describeLoginCheckResult, loginCheckBlockedReason, loginCheckButtonText, type LoginCheckView } from './session-login-state'
// 视图诊断判据与词表（2026-10-16 审查第 8 条 / V4）：与主进程的 did-fail-load 监听、
// 「视图体检」读同一份定义，避免两处各写一遍、各错一半
import { BROWSER_VIEW_STATE_SENTENCE, classifyLoadFailure } from '@shared/view-state'
import { looksLikePlaceholderStoreName } from '@shared/store-name'
import { platformHomeUrl } from '@shared/constants/platforms'
// 页面内工具的口径（缩放档位 / 下载状态 / 查找计数）与主进程、单测同源
import { canControlDownload, describeBrowserConnection, downloadStateLabel, formatFindProgress, formatHistoryTime, isPdfFileName, sitePermissionDecisionLabel, sitePermissionLabel } from '@shared/browser-tools'
import { useBrowserTabs } from './use-browser-tabs'
import type { TabInfo } from '../../env'

import { useStoreWebviews, type OpenWebviewEntry, type ViewDiagnostic } from './use-store-webviews'
import { resolveBrowserAddress } from './browser-address'
import { resolveSearchEngine } from '@shared/search-engines'
import { mergeWebviewOrder } from './webview-order'
import { storeStatusLabel } from '@shared/enums/store-status'
const emit = defineEmits<{
  // 环境面板的跳转入口：打开设置中心并落到指定页签（安全 / 数据与维护）
  'open-settings': [tab?: string]
  // Chrome 外壳：应用页签、新标签页、店铺切换与地址栏跳转
  'navigate-app': [key: string]
  'close-app-tab': [key: string]
  'new-tab': []
  'open-store': [storeId: string]
  'open-url': [url: string]
  'navigate-browser': []
  'open-store-manager': []
  'add-store': []
}>()
const props = defineProps<{
  active?: boolean
  appActive?: boolean
  activeApp?: string
  appTabs?: Array<{ key: string; label: string }>
}>()

const ws = useWorkspaceStore()
const agent = useAgentStore()

/** Chrome 右侧 AI 面板（复用对话助手，不新开应用页签）。 */
const aiPanelOpen = ref(false)
function toggleAiPanel(): void {
  aiPanelOpen.value = !aiPanelOpen.value
  if (aiPanelOpen.value) void agent.initialize().catch(() => undefined)
}

/** 地址栏联想：店铺 / 收藏 / 已打开应用页 / 直接打开或搜索。 */
const suggestionsOpen = ref(false)
function onAddressFocus(event: FocusEvent): void {
  selectAddress(event)
  suggestionsOpen.value = true
}
interface OmniSuggestion {
  key: string
  kind: 'store' | 'bookmark' | 'history' | 'app' | 'url' | 'search'
  kindLabel: string
  label: string
  hint: string
  iconText: string
  color: string
  storeId?: string
  appKey?: string
  url?: string
}
const suggestions = computed<OmniSuggestion[]>(() => {
  const query = urlDraft.value.trim()
  const lower = query.toLowerCase()
  const list: OmniSuggestion[] = []
  const matches = (text: string): boolean => !lower || text.toLowerCase().includes(lower)

  if (query) {
    const resolved = resolveBrowserAddress(query, ws.searchEngine)
    if (resolved.kind === 'navigate' || resolved.kind === 'search') {
      list.push({
        key: `url:${resolved.url}`,
        kind: resolved.kind === 'search' ? 'search' : 'url',
        kindLabel: resolved.kind === 'search' ? '搜索' : '打开',
        label: resolved.kind === 'search' ? `搜索“${query}”` : resolved.url,
        hint: resolved.kind === 'search' ? `用${searchEngineLabel.value}搜索` : '在当前标签页打开',
        iconText: resolved.kind === 'search' ? '⌕' : '↗',
        color: resolved.kind === 'search' ? '#e8f0fe' : '#e6f4ea',
        url: resolved.url
      })
    }
  }

  for (const row of switchableStores.value) {
    if (!matches(`${row.name} ${row.platform}`)) continue
    list.push({
      key: `store:${row.id}`,
      kind: 'store',
      kindLabel: '店铺',
      label: row.name,
      hint: `${row.platform} · ${statusText(row.status)}`,
      iconText: row.name.slice(0, 1),
      color: platformColor(row.platform),
      storeId: row.id
    })
  }

  for (const bookmark of ws.bookmarks) {
    if (!matches(`${bookmark.title || ''} ${bookmark.url || ''}`)) continue
    list.push({
      key: `bookmark:${bookmark.id}`,
      kind: 'bookmark',
      kindLabel: '收藏',
      label: String(bookmark.title || bookmark.url || '收藏'),
      hint: String(bookmark.url || ''),
      iconText: '★',
      color: '#1a73e8',
      url: String(bookmark.url || '')
    })
  }

  // 历史建议：只取最近 40 条参与匹配（够用且不让长历史拖慢输入）
  for (const item of ws.history.slice(0, 40)) {
    if (!matches(`${item.title || ''} ${item.url}`)) continue
    list.push({
      key: `history:${item.id}`,
      kind: 'history',
      kindLabel: '历史',
      label: String(item.title || item.url),
      hint: shortUrl(item.url),
      iconText: '↺',
      color: '#f1f3f4',
      url: item.url
    })
  }

  for (const app of props.appTabs || []) {
    if (!matches(app.label)) continue
    list.push({
      key: `app:${app.key}`,
      kind: 'app',
      kindLabel: '应用',
      label: app.label,
      hint: 'ShopPilot 内部页',
      iconText: 'SP',
      color: '#6d4aff',
      appKey: app.key
    })
  }
  return list.slice(0, 8)
})
function runSuggestion(item: OmniSuggestion): void {
  suggestionsOpen.value = false
  if (item.storeId) { chooseStore(item.storeId); return }
  if (item.appKey) { emit('navigate-app', item.appKey); return }
  if (!item.url) return
  if (props.appActive) { emit('open-url', item.url); return }
  void ws.navigate(item.url)
}

/** 站点信息弹层（点地址栏前的锁/平台图标）：会话分区、登录态、代理出口、站点安全。 */
const siteInfoOpen = ref(false)
function toggleSiteInfo(): void {
  siteInfoOpen.value = !siteInfoOpen.value
  suggestionsOpen.value = false
  clearDataConfirm.value = false
  if (!siteInfoOpen.value) return
  void refreshEnvironment()
  // 权限记录只在打开面板时读：它很少变，没必要跟着每次导航刷新
  void ws.refreshSitePermissions()
}

/* ---------------- 站点安全：连接协议 / 本站权限 / 清除本站数据 ---------------- */
// 协议判断与主进程、单测同源（只讲协议事实，不猜证书主体）
const connection = computed(() => describeBrowserConnection(props.appActive ? 'shopilot://workbench' : (ws.activeTab?.url || '')))
const connectionHost = computed(() => {
  const origin = connection.value.origin
  if (!origin) return ''
  try { return new URL(origin).host } catch { return origin }
})
/** 本站权限：只列当前 origin 的记录（同店不同站点是不同身份，混在一起会误删） */
const originPermissions = computed(() => {
  const origin = connection.value.origin
  if (!origin) return []
  return ws.sitePermissions.filter(row => row.origin === origin)
})
const foreignPermissionCount = computed(() => {
  const origin = connection.value.origin
  return ws.sitePermissions.filter(row => row.origin !== origin).length
})
const clearDataConfirm = ref(false)
const clearingSiteData = ref(false)

async function removeSitePermission(permission: string): Promise<void> {
  const origin = connection.value.origin
  if (!origin) return
  const removed = await ws.forgetSitePermission({ origin, permission })
  ws.toast(removed ? '已移除该权限记录，下次访问会重新询问' : '没有可移除的权限记录', removed ? 'success' : 'info')
}
async function removeAllSitePermissions(): Promise<void> {
  const removed = await ws.forgetSitePermission({})
  ws.toast(removed ? `已移除 ${removed} 条站点权限记录` : '没有可移除的权限记录', removed ? 'success' : 'info')
}
async function confirmClearSiteData(): Promise<void> {
  const origin = connection.value.origin
  if (!origin || clearingSiteData.value) return
  clearingSiteData.value = true
  const done = await ws.clearOriginData(origin)
  clearingSiteData.value = false
  clearDataConfirm.value = false
  if (done) ws.toast(`已清除 ${connectionHost.value || origin} 的 Cookie、本地存储与缓存`, 'success')
}
// 切店铺后弹层可能还开着：旧店的记录不能留在新店的面板上
watch(() => ws.displayedStoreId, () => {
  clearDataConfirm.value = false
  if (siteInfoOpen.value) void ws.refreshSitePermissions()
})
const siteProxyLabel = computed(() => {
  if (!store.value) return '—'
  if (!proxyBindId.value) return '直连'
  const proxy = proxies.value.find(item => item.id === proxyBindId.value)
  return proxy ? (proxy.label || `${proxy.host}:${proxy.port}`) : '已绑定代理'
})
const activeDownloadCount = computed(() =>
  ws.downloads.filter((row: { state?: string }) => ['in_progress', 'progressing', 'paused'].includes(String(row?.state || ''))).length
)
const latestCompletedDownload = computed(() => ws.downloads.find((row: { state?: string }) => row.state === 'completed') || null)
/** Chrome 风格下载浮层：挂在工具栏下载按钮上，不再占用右侧栏。 */
const downloadBubbleOpen = ref(false)
function toggleDownloadBubble(): void {
  downloadBubbleOpen.value = !downloadBubbleOpen.value
  if (!downloadBubbleOpen.value) return
  siteInfoOpen.value = false
  suggestionsOpen.value = false
  void ws.refreshDownloads()
}
/** PDF 走应用内预览（Chromium 内置查看器），其它类型仍交给系统默认程序 */
function isPdfDownload(download: { fileName?: string }): boolean {
  return isPdfFileName(download?.fileName)
}
/** 点下载条目：未完成 → 在文件夹中显示；PDF → 应用内预览；其它 → 系统打开 */
function openDownloadEntry(download: { id?: string; state?: string; fileName?: string }): void {
  if (download.state !== 'completed') { showInFolder(String(download.id || '')); return }
  if (isPdfDownload(download)) { previewDownload(download); return }
  openDownload(String(download.id || ''))
}
/** 应用内 PDF 预览：字节由主进程校验后取回，交给 PdfPreviewOverlay 用 pdfjs 自渲染 */
const pdfPreview = ref<{ fileName: string; data: string } | null>(null)
async function previewDownload(download: { id?: string }): Promise<void> {
  const payload = await ws.readPdfPreview({ downloadId: String(download.id || '') })
  if (payload) pdfPreview.value = payload
}
/** 下载浮层 → 「下载」页签：浮层只放最近 10 条，全量列表在内部页（chrome://downloads 同思路） */
function openDownloadsPanel(): void {
  downloadBubbleOpen.value = false
  emit('navigate-app', 'downloads')
}function downloadPercent(download: { id?: string; state?: string }): number {
  const progress = ws.downloadProgress[String(download.id || '')]
  if (progress && progress.totalBytes > 0) {
    return Math.min(100, Math.max(0, Math.round((progress.receivedBytes / progress.totalBytes) * 100)))
  }
  return download.state === 'completed' ? 100 : 0
}

/** 店铺 chip：无左侧轨道后，这是切店的唯一常驻入口。 */
const storeMenuOpen = ref(false)
const switchableStores = computed(() => ws.stores.filter(row => row.status !== 'archived'))
function platformColor(platform: string): string {
  if (platform.includes('抖')) return '#fe2c55'
  if (platform.includes('拼')) return '#e02e24'
  if (platform.includes('微信')) return '#07c160'
  if (platform.includes('快手')) return '#ff5000'
  return '#6d4aff'
}
function statusText(status: string): string {
  try { return storeStatusLabel(status) } catch { return status }
}
function statusClass(status: string): string {
  return status === 'online' ? 'online' : ['needs_login', 'proxy_error'].includes(status) ? 'warning' : 'offline'
}
async function chooseStore(storeId: string): Promise<void> {
  storeMenuOpen.value = false
  if (!storeId || storeId === ws.displayedStoreId) return
  emit('open-store', storeId)
}
function closeStoreMenuAnd(action: 'open-store-manager' | 'add-store'): void {
  storeMenuOpen.value = false
  // defineEmits 的重载按事件名逐个声明，联合类型匹配不到单个重载（vue-tsc 会报错）；
  // 这里显式分支，保证每个调用点都是字面量事件名。
  if (action === 'add-store') emit('add-store')
  else emit('open-store-manager')
}
/** 当前店铺内新开一个普通标签页（+ 默认打开 Chrome 新标签页，这个入口保留旧的高频动作）。 */
function newStoreTab(): void {
  storeMenuOpen.value = false
  void ws.newTab().then(() => focusAddress())
}
function openBookmark(url: string): void {
  if (props.appActive) { emit('open-url', url); return }
  void ws.navigate(url)
}
/** Chrome 行为：Ctrl/Cmd+点击或中键点击书签在后台新标签打开，不切走当前页。 */
function onBookmarkClick(bookmark: { url?: string | null }, event: MouseEvent): void {
  const url = String(bookmark.url || '')
  if (!url) return
  if (event.ctrlKey || event.metaKey) { event.preventDefault(); void ws.newTab(url, { background: true }); return }
  openBookmark(url)
}
function onBookmarkAuxClick(bookmark: { url?: string | null }, event: MouseEvent): void {
  if (event.button !== 1) return
  const url = String(bookmark.url || '')
  if (!url) return
  event.preventDefault()
  void ws.newTab(url, { background: true })
}
function onStoreMenuOutside(event: MouseEvent): void {
  const target = event.target as HTMLElement | null
  if (!target?.closest('.chrome-store-chip-wrap')) storeMenuOpen.value = false
  if (!target?.closest('.chrome-omnibox-wrap')) suggestionsOpen.value = false
  if (!target?.closest('.chrome-omnibox-wrap')) siteInfoOpen.value = false
  if (!target?.closest('.chrome-bookmark-overflow')) bookmarksOverflowOpen.value = false
  if (!target?.closest('.chrome-bookmark-context')) bookmarkMenu.open = false
  if (!target?.closest('.chrome-download-wrap')) downloadBubbleOpen.value = false
  if (!target?.closest('.chrome-tab-list-wrap')) tabListOpen.value = false
}
/** 点店铺页签时必须离开应用页签：否则 tab 激活了但内容区还停留在应用页。 */
function onStoreTabClick(tab: TabInfo, event: MouseEvent): void {
  emit('navigate-browser')
  onTabClick(tab, event)
}
// ---------- 标签栏状态机（多选 / 菜单 / 批量关闭 / 固定与拖拽 / 快捷键诊断）----------
// 状态与事件接线全部在 use-browser-tabs.ts；这里只保留 onTabCloseRequested 这一个主进程事件入口。
const {
  urlDraft,
  selectedTabIds,
  tabMenu,
  pendingTabClose,
  pendingPanelConfirmation,
  visibleTabs,
  menuTarget,
  menuOtherCount,
  menuAllCount,
  menuAllIncludesPinned,
  menuOtherIncludesPinned,
  pinMenuLabelText,
  dragTabId,
  isTabSelected,
  clearTabSelection,
  onTabClick,
  openTabMenu,
  closeTabMenu,
  onTabMenuOutside,
  requestCloseSelected,
  requestCloseOthers,
  requestCloseAll,
  closeTabFromMenu,
  duplicateTabFromMenu,
  reopenClosedFromMenu,
  togglePinFromMenu,
  toggleMuteFromMenu,
  onTabDragStart,
  onTabDrop,
  onTabDragEnd,
  cancelTabClose,
  askPanelConfirmation,
  cancelPanelConfirmation,
  confirmPanelConfirmation,
  confirmTabClose,
  inputDiagnostic,
  describeKeyboardEvent,
  onBrowserKeyup,
} = useBrowserTabs({
  // 登录检测结果是按店铺算的：换店必须清掉，否则会把上一家的结论显示给下一家
  resetLoginCheckState: () => {
    loginCheckView.value = null
    loginCheckError.value = ''
    loginCheckNotifiedStore.value = null
  }
})
function onTabCloseRequested(payload: { storeId?: string, tabId?: string, mode?: 'all' | 'others' }): void {
  inputDiagnostic('ipc BROWSER_TAB_CLOSE_REQUESTED', {
    payload,
    active: props.active === true,
    displayedStoreId: ws.displayedStoreId
  })
  if (!props.active || !payload || payload.storeId !== ws.displayedStoreId) return
  if (payload.mode === 'all') requestCloseAll()
  else if (payload.mode === 'others') requestCloseOthers(payload.tabId || undefined)
}

// ---------- 标签页滚动与「所有标签页」列表 ----------
// Chrome 的标签栏在标签多时会把页签压缩到最小宽度，再提供右侧入口查看全部标签；
// 这里把页签放进独立滚动区，保证 + / 全部标签入口 / 批量操作条不会被裁掉。
const tabScrollEl = ref<HTMLElement | null>(null)
const tabListOpen = ref(false)
const tabListQuery = ref('')
const tabListInput = ref<HTMLInputElement | null>(null)
const totalOpenTabs = computed(() => visibleTabs.value.length + (props.appTabs?.length || 0))
const filteredStoreTabs = computed(() => {
  const query = tabListQuery.value.trim().toLowerCase()
  if (!query) return visibleTabs.value
  return visibleTabs.value.filter(tab => `${tab.title || ''} ${tab.url || ''}`.toLowerCase().includes(query))
})
const filteredAppTabs = computed(() => {
  const query = tabListQuery.value.trim().toLowerCase()
  const apps = props.appTabs || []
  if (!query) return apps
  return apps.filter(app => `${app.label} ${app.key}`.toLowerCase().includes(query))
})
function hostLabelForUrl(url?: string): string {
  if (!url || url === 'about:blank') return '空白页'
  try {
    return new URL(url).hostname || url
  } catch {
    return url
  }
}
function ensureTabVisible(selector: string): void {
  const scroller = tabScrollEl.value
  if (!scroller) return
  const target = scroller.querySelector(selector) as HTMLElement | null
  if (!target) return
  const viewport = scroller.getBoundingClientRect()
  const rect = target.getBoundingClientRect()
  let delta = 0
  if (rect.left < viewport.left) delta = rect.left - viewport.left - 6
  else if (rect.right > viewport.right) delta = rect.right - viewport.right + 6
  if (delta) scroller.scrollBy({ left: delta, behavior: 'auto' })
}
function ensureActiveTabVisible(): void {
  if (props.appActive && props.activeApp) {
    ensureTabVisible(`[data-test="chrome-app-tab-${props.activeApp}"]`)
    return
  }
  if (ws.activeTab?.id) ensureTabVisible(`[data-tab-id="${ws.activeTab.id}"]`)
}
function toggleTabList(): void {
  tabListOpen.value = !tabListOpen.value
  if (!tabListOpen.value) return
  closeTabMenu()
  void nextTick(() => tabListInput.value?.focus())
}
function closeTabList(): void {
  tabListOpen.value = false
  tabListQuery.value = ''
}
function activateTabFromList(tab: TabInfo): void {
  closeTabList()
  emit('navigate-browser')
  void ws.activateTab(tab.id)
}
function closeTabFromList(tab: TabInfo): void {
  void ws.closeTab(tab.id)
}
function activateAppFromList(app: { key: string; label: string }): void {
  closeTabList()
  emit('navigate-app', app.key)
}
function onAppTabAuxClick(app: { key: string }, event: MouseEvent): void {
  if (event.button !== 1) return
  event.preventDefault()
  emit('close-app-tab', app.key)
}
watch(
  [() => ws.activeTab?.id, () => ws.displayedStoreId, () => props.appActive, () => props.activeApp, () => visibleTabs.value.length, () => (props.appTabs || []).length],
  async () => {
    await nextTick()
    ensureActiveTabVisible()
  },
  { flush: 'post', immediate: true }
)
watch(() => ws.displayedStoreId, () => closeTabList())
watch([() => ws.activeTab?.id, () => props.appActive, () => props.activeApp], () => {
  if (tabListOpen.value) closeTabList()
})

const store = computed(() => ws.stores.find(item => item.id === ws.displayedStoreId) || null)
/** 当前活动 webview 自己上报的加载状态（webview 事件不经过主进程，最可靠） */
const webviewLoading = ref(false)
function onWebviewLoading(item: { storeId: string; tabId: string }, loading: boolean): void {
  if (item.storeId !== ws.displayedStoreId || item.tabId !== ws.activeTab?.id) return
  webviewLoading.value = loading
}
/** 当前店铺页在加载（应用页不显示进度条） */
const pageLoading = computed(() => !props.appActive && (webviewLoading.value || ws.activeTab?.loading === true))

// ---------- 浏览器常用动作：地址栏聚焦 / 收藏当前页 / 标签切换 ----------
const urlInput = ref<HTMLInputElement | null>(null)
const currentUrl = computed(() => ws.activeTab?.url || urlDraft.value || '')
const canBookmark = computed(() => Boolean(ws.displayedStoreId) && /^https?:\/\//i.test(currentUrl.value))
const currentBookmarked = computed(() =>
  Boolean(currentUrl.value) && ws.bookmarks.some((item: { url?: string }) => String(item?.url || '') === currentUrl.value)
)
function selectAddress(event: FocusEvent): void {
  // 与浏览器一致：点进地址栏即全选，直接输入就替换
  const input = event.target as HTMLInputElement
  input.select()
}
function focusAddress(): void {
  void nextTick(() => { urlInput.value?.focus(); urlInput.value?.select() })
}
/** Ctrl+T / + 打开 Chrome 式新标签页（应用页签），不再在当前店铺里塞空白页。 */
function newTabAndFocus(): void {
  emit('new-tab')
}
async function bookmarkCurrent(): Promise<void> {
  if (!canBookmark.value) return
  if (currentBookmarked.value) {
    ws.toast('当前页已在收藏中', 'info')
    openPanel('bookmarks')
    return
  }
  const result = await window.shopilot.bookmark.create({
    storeId: ws.displayedStoreId || undefined,
    url: currentUrl.value,
    title: ws.activeTab?.title || currentUrl.value
  })
  if (!result.ok) { ws.toast('收藏失败: ' + result.error.message, 'error'); return }
  await ws.refreshBookmarks()
  ws.toast('已收藏当前页', 'success')
}
/** 打印当前标签页：系统打印对话框由主进程弹出，失败时如实提示而不是静默 */
function printActiveTab(): void {
  const storeId = ws.displayedStoreId
  const tab = ws.activeTab
  if (!storeId || !tab) { ws.toast('没有可打印的页面', 'info'); return }
  void window.shopilot.browser.print(storeId, tab.id).then(result => {
    if (!result.ok) ws.toast('打印失败：' + result.error.message, 'error')
  }).catch(error => ws.toast('打印失败：' + String(error?.message || error), 'error'))
}

function switchTabByOffset(delta: number): void {
  const tabs = ws.displayedTabs
  if (tabs.length < 2) return
  const index = tabs.findIndex(tab => tab.id === ws.activeTab?.id)
  const next = tabs[(index + delta + tabs.length) % tabs.length]
  if (next) void ws.activateTab(next.id)
}
function activateTabAt(index: number): void {
  const tabs = ws.displayedTabs
  if (!tabs.length) return
  const target = index >= 8 ? tabs[tabs.length - 1] : tabs[index]
  if (target) void ws.activateTab(target.id)
}
function onTabAuxClick(tab: { id: string }, event: MouseEvent): void {
  if (event.button !== 1) return
  event.preventDefault()
  void ws.closeTab(tab.id)
}
/** 标签多到溢出时，鼠标滚轮/触控板横向滚动标签栏（与浏览器一致），不触发页面滚动 */
function onTabsWheel(event: WheelEvent): void {
  const el = event.currentTarget as HTMLElement | null
  if (!el || el.scrollWidth <= el.clientWidth + 1) return
  const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY
  if (!delta) return
  event.preventDefault()
  el.scrollLeft += delta
}
const platformHomeUrls = ref<Record<string, string>>({})
const homeUrl = computed(() => store.value
  // 优先级：用户在设置中心按平台覆盖 → 平台档案声明的具体首页（如抖店 trade/dashboard）→ 店铺后台地址
  ? platformHomeUrls.value[store.value.platform] || platformHomeUrl(store.value.platform) || store.value.adminUrl || ''
  : '')
type PanelKey = 'bookmarks' | 'history' | 'env'
const panel = ref<PanelKey>('bookmarks')
const panelOpen = ref(false)
/* ---------------- 收藏：分组、行内编辑、文件夹 ---------------- */
const folderCreating = ref(false)
const folderNameDraft = ref('')
const renamingFolderId = ref<string | null>(null)
const folderRenameDraft = ref('')
const editingBookmarkId = ref<string | null>(null)
const bookmarkEditTitle = ref('')
const bookmarkEditUrl = ref('')
/** 编辑表单里的文件夹（空串 = 根级） */
const bookmarkEditFolder = ref('')

/** 分组渲染：根级在前，随后按文件夹顺序；空文件夹也显示（否则删不掉、看不出里面有没有东西） */
const bookmarkGroups = computed(() => {
  const list: Array<{ id: string | null; folder: any | null; items: any[] }> = [
    { id: null, folder: null, items: ws.bookmarks.filter((item: any) => !item.folderId) }
  ]
  for (const folder of ws.bookmarkFolders) {
    list.push({ id: folder.id, folder, items: ws.bookmarks.filter((item: any) => item.folderId === folder.id) })
  }
  return list
})

function cancelCreateFolder(): void {
  folderCreating.value = false
  folderNameDraft.value = ''
}

async function submitCreateFolder(): Promise<void> {
  const name = folderNameDraft.value.trim()
  if (!name) return
  await ws.createBookmarkFolder(name)
  cancelCreateFolder()
}

function startRenameFolder(folder: { id: string; name: string }): void {
  renamingFolderId.value = folder.id
  folderRenameDraft.value = folder.name
}

async function submitRenameFolder(folderId: string): Promise<void> {
  const name = folderRenameDraft.value.trim()
  if (!name) return
  await ws.renameBookmarkFolder(folderId, name)
  renamingFolderId.value = null
}

function startEditBookmark(bookmark: { id: string; title?: string; url?: string; folderId?: string | null }): void {
  editingBookmarkId.value = bookmark.id
  bookmarkEditTitle.value = bookmark.title || ''
  bookmarkEditUrl.value = bookmark.url || ''
  bookmarkEditFolder.value = bookmark.folderId || ''
}

async function saveBookmarkEdit(bookmark: { id: string }): Promise<void> {
  await ws.updateBookmark(bookmark.id, {
    title: bookmarkEditTitle.value.trim(),
    url: bookmarkEditUrl.value.trim(),
    folderId: bookmarkEditFolder.value || null
  })
  editingBookmarkId.value = null
}

/** 当前搜索引擎的展示名（地址栏建议里的"用百度搜索"） */
const searchEngineLabel = computed(() => resolveSearchEngine(ws.searchEngine).label)
/** 历史面板的本地过滤（只过滤已加载的最近 200 条，不发 IPC） */
const historyQuery = ref('')
const filteredHistory = computed(() => {
  const q = historyQuery.value.trim().toLowerCase()
  if (!q) return ws.history
  return ws.history.filter(item => String(item.title || '').toLowerCase().includes(q) || String(item.url).toLowerCase().includes(q))
})
const panelItems: Array<{ key: PanelKey; label: string; icon: string }> = [
  { key: 'bookmarks', label: '收藏', icon: 'star' },
  { key: 'history', label: '历史', icon: 'history' },
  { key: 'env', label: '环境', icon: 'network' }
]

// ---------------- Chrome 书签栏（Ctrl+Shift+B 显隐 / » 溢出 / 右键删除）----------------
// 行为对齐 Chrome：书签栏只展示前若干项，其余收进 «» 菜单；右键可打开/删除/管理。
// 显隐状态落 settings（ui.bookmarksBarVisible），重启后保持。
interface BookmarkLike { id: string; title?: string | null; url?: string | null }
const BOOKMARK_BAR_LIMIT = 8
const bookmarksBarOpen = ref(true)
const bookmarksOverflowOpen = ref(false)
const bookmarkMenu = reactive<{ open: boolean; x: number; y: number; bookmark: BookmarkLike | null }>({
  open: false, x: 0, y: 0, bookmark: null
})
const visibleBookmarks = computed(() => ws.bookmarks.slice(0, BOOKMARK_BAR_LIMIT))
const overflowBookmarks = computed(() => ws.bookmarks.slice(BOOKMARK_BAR_LIMIT))
function toggleBookmarksBar(): void {
  bookmarksBarOpen.value = !bookmarksBarOpen.value
  bookmarksOverflowOpen.value = false
  bookmarkMenu.open = false
  void window.shopilot.settings.set('ui.bookmarksBarVisible', bookmarksBarOpen.value).then(result => {
    if (!result.ok) ws.toast(`书签栏状态保存失败：${result.error.message}`, 'error')
  })
}
function openBookmarkMenu(bookmark: BookmarkLike, event: MouseEvent): void {
  bookmarkMenu.open = true
  bookmarkMenu.x = event.clientX
  bookmarkMenu.y = event.clientY
  bookmarkMenu.bookmark = bookmark
}
async function deleteBookmark(bookmarkId: string): Promise<void> {
  bookmarkMenu.open = false
  if (!bookmarkId) return
  const result = await window.shopilot.bookmark.delete(bookmarkId)
  if (!result.ok) { ws.toast(`删除收藏失败：${result.error.message}`, 'error'); return }
  ws.toast('已删除收藏', 'success')
  await ws.refreshBookmarks()
}
const sessionState = ref({ kind: 'loading', label: '读取中', detail: '正在读取店铺会话状态' })
interface ProxyLite { id: string; type: string; host: string; port: number; label: string | null; status: string; hasCredential: boolean; lastLatencyMs: number | null }
const proxies = ref<ProxyLite[]>([])
const proxyBindId = ref('')
const envBindingNote = ref('')
const proxyAuthObserved = ref(false)
const testingIds = ref<string[]>([])
const verifyItems = ref<Array<{ field: string; expected: unknown; actual: unknown; state: string }>>([])
const verifying = ref(false)
/**
 * 环境指纹编辑（2026-11-09）：后端一直有 profile:update / profile:lock，
 * 但界面只有"验证"，用户无法改 UA/时区/分辨率，也无法锁定防误改。
 * 这里只编辑已实测可注入的字段；保存由主进程 refreshProfileRuntime 同步到已打开页面。
 */
const profileOpen = ref(false)
const profileBusy = ref(false)
const profileError = ref('')
const profileLocked = ref(false)
const profileDraft = reactive({
  userAgent: '',
  language: '',
  timezone: '',
  screenWidth: 0,
  screenHeight: 0,
  colorDepth: 0,
  hardwareConcurrency: 0,
  webglVendor: '',
  webglRenderer: ''
})
const np = reactive({ label: '', type: 'http', host: '', port: null as number | null, user: '', pass: '' })
const cookies = ref<any[]>([])
const cookiesTotal = ref(0)
const ckSearch = ref('')
const secBusy = ref(false)
const confirmations = computed(() => Object.values(ws.confirmations).filter(Boolean))

// ---------------- 页面内查找与缩放（2026-11-08）----------------
//
// 两条能力都只作用于「当前显示店铺的当前标签页」——不是所有 guest：
//   · 查找：`<webview>.findInPage` 作用于该 guest，切标签后原命中高亮会留在旧页面上，
//     所以切换时主动 stopFindInPage 并收起查找条；
//   · 缩放：Chromium 的缩放是按 origin 记的，换站会回落，所以每次 dom-ready 都重新套一次，
//     并按店铺持久化到 localStorage（用户换店回来还是他调过的比例）。
const findOpen = ref(false)
const findQuery = ref('')
const findInput = ref<HTMLInputElement | null>(null)
const findMatches = ref(0)
const findActiveOrdinal = ref(0)
const findCountLabel = computed(() => formatFindProgress(findMatches.value, findActiveOrdinal.value))
const findHasQuery = computed(() => findQuery.value.trim().length > 0)

/** 当前活动 guest 的登记键（storeId:tabId），与 openWebviews 的 key 同构 */
const activeWebviewKey = computed(() => {
  const storeId = ws.displayedStoreId
  const tabId = ws.activeTab?.id
  return storeId && tabId ? `${storeId}:${tabId}` : ''
})

function activeWebviewEl(): any | null {
  const key = activeWebviewKey.value
  if (!key) return null
  return webviewEls.get(key) || null
}

function onWebviewDomReady(item: OpenWebviewEntry): void {
  void handleWebviewAttach(item)
}

/* ----- 查找 ----- */

/**
 * 首次 findInPage 的兜底重试（2026-11-17）。
 *
 * 真机验收稳定复现：页面刚加载完、焦点还在主窗口时，第一次 findInPage(..., findNext:false)
 * 不产生 found-in-page 事件，计数停在 0/0；用户再按一次「下一个」才出结果。
 * 这不是"没命中"（真有 0 命中也会回事件）——对用户就是"打开查找、输入关键词、什么都没有"。
 * 500ms 内没等到任何结果就重发一次；只重发一次，不掩盖真正的 0 命中。
 */
let findRetryTimer: ReturnType<typeof setTimeout> | null = null
let findRequestAt = 0
let findResultAt = 0
let findRetryCount = 0

function clearFindRetry(): void {
  if (findRetryTimer) {
    clearTimeout(findRetryTimer)
    findRetryTimer = null
  }
  findRetryCount = 0
}

function runFind(forward: boolean, findNext: boolean, text = findQuery.value): void {
  const el = activeWebviewEl()
  clearFindRetry()
  if (!el || !text) {
    findMatches.value = 0
    findActiveOrdinal.value = 0
    return
  }
  findRequestAt = Date.now()
  try {
    // findNext=false：文本变化时从头找；true：在当前结果上跳上/下一个
    el.findInPage(text, { forward, findNext })
  } catch { /* guest 未 attach：输入框仍可用，等页面就绪再查 */ }
  /**
   * 首次请求的兜底重试：真机验收里页面刚加载完后的第一次 findInPage 可能收不到
   * found-in-page（确有 0 命中时会回事件，所以"没事件"不等于"没命中"）。
   * 最多补 3 次、每次 600ms；用户继续输入会重新计时，不会干扰新的关键词。
   */
  const schedule = (): void => {
    if (findRetryCount >= 1) return
    findRetryCount += 1
    findRetryTimer = setTimeout(() => {
      findRetryTimer = null
      if (findResultAt >= findRequestAt) return
      if (findQuery.value !== text) return
      // 关键：补发时用 findNext=true。真机实测首次 findNext=false 收不到事件，
      // 而点一次「下一个」（findNext=true）立刻出结果——重试要按同一条有效路径走。
      try { el.findInPage(text, { forward, findNext: true }) } catch { /* 页面已切走 */ }
    }, 500)
  }
  schedule()
}

function stepFind(forward: boolean): void {
  if (!findHasQuery.value) return
  runFind(forward, true)
}

/**
 * 输入即查：**从事件里取当前值**，不依赖 v-model 是否已经同步到 ref。
 *
 * 真机验收稳定复现：第一下输入时 v-model 尚未更新，runFind 读到空串直接返回，
 * 用户看到「输入了关键词但计数不动」，再敲一下或点下一个才出结果。
 */
function onFindInput(event: Event): void {
  const value = (event.target as HTMLInputElement | null)?.value ?? ''
  if (findQuery.value !== value) findQuery.value = value
  runFind(false, false, value)
}

function stopFind(action: 'clearSelection' | 'keepSelection' | 'activateSelection' = 'clearSelection'): void {
  const el = activeWebviewEl()
  if (!el) return
  try { el.stopFindInPage(action) } catch { /* 未 attach / 已卸载 */ }
}

function onFoundInPage(event: any): void {
  // 多标签会共用这个监听：只认当前活动元素，否则 A 店的命中数会显示到 B 店页面上
  const el = activeWebviewEl()
  if (!el || event?.target !== el) return
  findResultAt = Date.now()
  const result = event?.result || {}
  findMatches.value = Number(result.matches) || 0
  findActiveOrdinal.value = Number(result.activeMatchOrdinal) || 0
}

function openFind(): void {
  if (!activeWebviewKey.value) return
  findOpen.value = true
  // 再次 Ctrl+F：把焦点交回输入框并全选，符合浏览器习惯（不用先点一下）
  nextTick(() => { findInput.value?.focus(); findInput.value?.select() })
}

function closeFind(): void {
  findOpen.value = false
  clearFindRetry()
  stopFind('clearSelection')
  findMatches.value = 0
  findActiveOrdinal.value = 0
  findQuery.value = ''
}

function onFindKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape') { event.preventDefault(); closeFind(); return }
  if (event.key === 'Enter') { event.preventDefault(); stepFind(!event.shiftKey) }
}

/* ----- 快捷键（页面内的由主进程 before-input-event 转发，这里处理焦点在界面上时）----- */

function onFindRequested(payload: { storeId?: string }): void {
  if (!props.active) return
  if (payload?.storeId && payload.storeId !== ws.displayedStoreId) return
  openFind()
}

/** webview 内的点击/按键不会冒泡到宿主：主进程单独通知时收起所有瞬时浮层。 */
function dismissTransientOverlays(): void {
  downloadBubbleOpen.value = false
  siteInfoOpen.value = false
  suggestionsOpen.value = false
  bookmarksOverflowOpen.value = false
  bookmarkMenu.open = false
  storeMenuOpen.value = false
  tabListOpen.value = false
  if (tabMenu.open) closeTabMenu()
}
function onGuestFocused(payload: { storeId?: string }): void {
  if (!props.active) return
  if (payload?.storeId && payload.storeId !== ws.displayedStoreId) return
  dismissTransientOverlays()
}
function onDismissOverlaysRequested(payload: { storeId?: string }): void {
  if (!props.active) return
  if (payload?.storeId && payload.storeId !== ws.displayedStoreId) return
  dismissTransientOverlays()
}

/** 页面内浏览器快捷键：主进程只转发动作，状态与 UI 都在这里处理 */
function onBrowserShortcut(payload: { storeId?: string; action?: string; index?: number }): void {
  if (!props.active) return
  if (payload?.storeId && payload.storeId !== ws.displayedStoreId) return
  switch (payload?.action) {
    case 'new-tab': void newTabAndFocus(); break
    case 'focus-address': focusAddress(); break
    case 'bookmark': void bookmarkCurrent(); break
    case 'next-tab': switchTabByOffset(1); break
    case 'prev-tab': switchTabByOffset(-1); break
    case 'activate-tab': activateTabAt(Number(payload.index) || 0); break
    case 'reload': void ws.tabControl('reload'); break
    case 'hard-reload': void ws.tabControl('hard-reload'); break
    case 'stop': void ws.tabControl('stop'); break
    case 'reopen-tab': void ws.reopenClosedTab(); break
    case 'back': void ws.tabControl('back'); break
    case 'forward': void ws.tabControl('forward'); break
  }
}

function onWindowKeydown(event: KeyboardEvent): void {
  if (!props.active) return
  // F11：窗口全屏（Chrome 同键位）。焦点在店铺页面里时由主进程 guest 的 before-input-event 处理，
  // 这里覆盖"焦点在地址栏/标签栏/侧栏"的情况——两条路互斥，不会同一次按键切两次。
  if (event.key === 'F11') {
    event.preventDefault()
    void window.shopilot.windowChrome.toggleFullScreen()
    return
  }
  if (!(event.ctrlKey || event.metaKey)) {
    // Esc 只在查找条开着时收口，避免抢走地址栏/对话框自己的 Esc 语义
    if (event.key === 'Escape' && findOpen.value) { event.preventDefault(); closeFind() }
    return
  }
  const key = event.key.toLowerCase()
  if (key === 'f') { event.preventDefault(); openFind(); return }
  // Ctrl+P：打印当前页（与 Chrome 同键位）。不带 shift/alt，避免与"另存为/无痕"类习惯冲突。
  if (key === 'p' && !event.shiftKey && !event.altKey) { event.preventDefault(); printActiveTab(); return }
  // Ctrl+K：定位地址栏（与 Chrome 一致；Ctrl+L 也保留）
  if (key === 'k' && !event.shiftKey && !event.altKey) { event.preventDefault(); focusAddress(); return }
}

// 换店/换标签：查找必须收口（否则计数与高亮指向另一个页面）
watch(activeWebviewKey, () => {
  if (findOpen.value) closeFind()
})

/* ----- 下载控制（暂停 / 继续 / 取消）----- */

const downloadBusy = ref<string[]>([])

function downloadControlMessage(result: string): { text: string; kind: 'info' | 'error' } | null {
  if (result === 'paused') return { text: '已暂停下载', kind: 'info' }
  if (result === 'resumed') return { text: '已继续下载', kind: 'info' }
  if (result === 'cannot-resume') return { text: '该下载源不支持断点续传，只能重新下载', kind: 'error' }
  if (result === 'not-active') return { text: '该下载已结束或已不在本进程中，无法继续', kind: 'info' }
  return null
}

async function controlDownload(downloadId: string, action: 'pause' | 'resume' | 'cancel'): Promise<void> {
  if (downloadBusy.value.includes(downloadId)) return
  downloadBusy.value = [...downloadBusy.value, downloadId]
  try {
    const response = await window.shopilot.download[action](downloadId)
    if (!response.ok) {
      ws.toast('下载控制失败：' + (response.error?.message || '未知原因'), 'error')
      return
    }
    const result = String((response.data as { result?: string } | null)?.result || '')
    const message = downloadControlMessage(result)
    if (message) ws.toast(message.text, message.kind)
    await ws.refreshDownloads()
  } catch {
    ws.toast('下载控制请求异常', 'error')
  } finally {
    downloadBusy.value = downloadBusy.value.filter(id => id !== downloadId)
  }
}

/**
 * 店铺页面 = 主窗口 Renderer DOM 里的真实 Electron `<webview>`，每个打开店铺保留当前活动页一个。
 *
 * 生命周期：元素挂载 → `did-attach` → 主进程 `browser:registerWebview` 校验并绑定 guest →
 * 用主进程返回的 `pendingUrl` 做首次导航（此时店铺 Session、代理配置与指纹注入都已就绪）。
 * 主进程只认自己注册过的 guest，Renderer 不能凭 webContentsId 直接拿到页面句柄。
 *
 * 每家打开的店铺只保留当前活动标签页的 guest；切换标签页时旧 guest 随 DOM 卸载，
 * URL/标题/登录态由主进程数据库与持久化 partition 保留，重新切回再按 URL 恢复。
 * 这避免一个店铺的历史标签页数量直接线性放大 Chromium renderer 内存。
 */
/**
 * 期望挂载的 webview 集合（2026-11-18 标签保活）：
 *   · 每个已打开店铺的**活动页**始终挂载（与旧行为一致，切店保住当前页）；
 *   · 当前显示店铺里主进程标记 `keepAlive` 的后台标签也挂载（LRU，上限由设置控制）；
 *   · 采集专用页仍按原逻辑隐藏挂载。
 * 真正的 DOM 顺序交给 webviewOrder 合并，新增只追加、不移动旧元素。
 */
const desiredWebviews = computed<OpenWebviewEntry[]>(() => {
  const entries: OpenWebviewEntry[] = []
  for (const storeId of ws.openStoreIds) {
    const store = ws.stores.find(item => item.id === storeId)
    const tabs = ws.tabsByStore[storeId] || []
    const activeId = ws.activeTabIdByStore[storeId] || tabs.slice().sort((a, b) => a.orderIndex - b.orderIndex)[0]?.id
    const activeTab = tabs.find(tab => tab.id === activeId)
    const visible = tabs
      .filter(tab => tab.internal !== true && (tab.id === activeTab?.id || tab.keepAlive === true))
      .sort((a, b) => a.orderIndex - b.orderIndex)
    if (activeTab && !visible.some(tab => tab.id === activeTab.id)) visible.push(activeTab)
    for (const tab of visible) {
      entries.push({
        key: `${storeId}:${tab.id}`,
        storeId,
        tabId: tab.id,
        storeName: store?.name || '店铺',
        tabTitle: tab.title || ''
      })
    }
    // 采集专用标签页：**隐藏挂载**（class 计算天然不是 active → opacity:0），
    // 后台采集因此有真实页面可读，而用户的标签页一点没动（2026-10-02「采集任务时不要影响浏览器使用」）。
    for (const tab of tabs) {
      if (tab.internal !== true || tab.id === activeTab?.id) continue
      entries.push({
        key: `${storeId}:${tab.id}`,
        storeId,
        tabId: tab.id,
        storeName: store?.name || '店铺',
        tabTitle: tab.title || '',
        internal: true
      })
    }
  }
  return entries
})

/** 当前已挂载 webview 的稳定顺序：只追加/删除，绝不为新标签重排已有元素 */
const webviewOrder = ref<string[]>([])
watch(desiredWebviews, (list) => {
  const next = mergeWebviewOrder(webviewOrder.value, list.map(entry => entry.key))
  const changed = next.length !== webviewOrder.value.length || next.some((key, index) => key !== webviewOrder.value[index])
  if (changed) webviewOrder.value = next
}, { immediate: true, flush: 'sync' })

const openWebviews = computed<OpenWebviewEntry[]>(() => {
  const byKey = new Map(desiredWebviews.value.map(entry => [entry.key, entry]))
  return webviewOrder.value.map(key => byKey.get(key)).filter((entry): entry is OpenWebviewEntry => Boolean(entry))
})

// ---------- webview 适配层（ADR-001：元素登记/attach/看门狗/诊断动作见 use-store-webviews.ts）----------
// 组件只保留模板与布局；这里传入活动 guest 列表与诊断动作用到的面板入口。
const webviews = useStoreWebviews({ openWebviews, selectPanel, refreshEnvironment, platformHomeUrls })
const {
  webviewEls,
  webviewFailures,
  webviewAttached,
  diagnosticsCollapsed,
  webviewRefCallback,
  handleWebviewAttach,
  clearAttachWatchdog,
  retryWebview,
  handleWebviewDestroyed,
  openProxyPanel,
  reopenHome,
  clearSiteData,
} = webviews
const webviewDiagnostics = computed<ViewDiagnostic[]>(() => openWebviews.value
  // 采集专用页不参与诊断：它是后台自己的页面，用户没让它出现，就不该在界面上闪"正在连接店铺页面…"
  // （它的状态在设置中心「视图体检」里可见）
  .filter(item => !item.internal)
  // 失败态与「连接中」是两个独立门控（2026-10-16 审查 P1）：
  // 失败必须不受 guestAttached 约束——注册成功后 guestAttached 恒为 true，
  // 而 did-fail-load 只在注册成功之后才会发生，旧的 `!webviewAttached` 过滤会把
  // 网络/代理失败（用户最常见的故障）整个吞掉，只剩白屏。
  .map(item => ({
    key: item.key,
    storeId: item.storeId,
    tabId: item.tabId,
    storeName: item.storeName,
    failure: webviewFailures[item.key] as string | undefined,
    attached: webviewAttached(item)
  }))
  .filter(row => !!row.failure || !row.attached)
  .map(row => ({
    key: row.key,
    storeId: row.storeId,
    tabId: row.tabId,
    storeName: row.storeName,
    failed: !!row.failure,
    // 文案与「视图体检」同源（@shared/view-state）：两处不再各写一套措辞
    text: row.failure
      ? `${row.storeName}：${BROWSER_VIEW_STATE_SENTENCE.load_failed}——${row.failure}`
      : `${row.storeName}：${BROWSER_VIEW_STATE_SENTENCE.connecting}`
  })))

/** 失败条目单独取一份：动作按钮要放在 live region 之外 */
const failedDiagnostics = computed(() => webviewDiagnostics.value.filter(diagnostic => diagnostic.failed))

/** 浮层可收起（2026-10-16 审查 P3-10）：它是绝对定位、会盖住平台页面左下角 */
function clearWebviewError(item: OpenWebviewEntry): void {
  // 只有"已经真正挂上"的视图才配清失败态：未注册时 about:blank 加载完也会触发
  // did-finish-load，清掉注册失败的如实原因后界面退回"正在连接…"，
  // 用户从此刻起既看不到原因、也没有重试按钮（2026-10-16 用户实报的现场）。
  if (!webviewAttached(item)) return
  delete webviewFailures[item.key]
  clearAttachWatchdog(item.key)
  void maybeAutoNameStore(item)
}

/** 本会话里已经自动命名过的店铺：一次就够，别每加载一页就写一次库 */
const autoNamedStores = new Set<string>()

/**
 * 页面加载完成 → 把**占位名**的店铺自动改成平台上写的真名（2026-10-16 用户要求）。
 *
 * 为什么只动占位名：`11121`「店铺1」这种是建店时的出生名，改成真名只有好处；
 * 而「慕么美」「福气满满」可能是用户**有意**起的内部代号，被平台名悄悄覆盖、且每次开页
 * 都再覆盖一次，属于帮倒忙。手输的名字一律不碰（右键「读取店铺名」可随时手动采用）。
 *
 * 全程可见、可回退：写库走 store:update（和手动改名同一条路）、刷新列表、并弹提示告知
 * 改成了什么——不静默改数据。
 */
async function maybeAutoNameStore(item: OpenWebviewEntry): Promise<void> {
  if (item.internal) return
  if (autoNamedStores.has(item.storeId)) return
  const store = ws.stores.find(row => row.id === item.storeId)
  if (!store || !looksLikePlaceholderStoreName(store.name)) return
  autoNamedStores.add(item.storeId)
  const result = await window.shopilot.browser.readStoreName(item.storeId, item.tabId)
  if (!result.ok) {
    // 页面还没就绪/读超时：不是"这家店没有真名"，留着下次页面加载再试
    autoNamedStores.delete(item.storeId)
    return
  }
  const data = result.data as { name?: string | null; sourceLabel?: string | null } | null
  if (!data?.name || data.name === store.name) return
  const updated = await window.shopilot.store.update({ storeId: item.storeId, patch: { name: data.name } })
  if (!updated.ok) return
  autoNamedStores.delete(item.storeId)
  await ws.refreshStores()
  ws.toast(`店铺名已按店铺页面自动更新：「${store.name}」→「${data.name}」（来源：${data.sourceLabel || '页面'}）`, 'success', 6000)
}

function handleWebviewFailure(item: OpenWebviewEntry, event: any): void {
  // 判据与主进程同源（@shared/view-state.classifyLoadFailure）：
  // · 子框架（广告/统计/第三方登录 iframe）失败不是整页失败；
  // · 被取消的加载（-3 = net::ERR_ABORTED，Electron 对 did-fail-load 的定义就包含 cancelled）
  //   也不是失败——只豁免 -3、或者只看 isMainFrame，都会漏掉另一半（2026-10-16 审查 P3-8）。
  const reason = classifyLoadFailure(event)
  if (!reason) return
  const message = `加载失败（${reason}）`
  webviewFailures[item.key] = message
  // 渲染层有到主日志的现成桥接（main/index.ts 的 console-message 监听，level>=2 才记）：
  // 落一条 warn，诊断包的 app.log 才查得到"哪个店、哪个标签页、因为什么失败"（审查 P2-6）
  console.warn(`[webview-diagnostics] ${item.storeName}(${item.storeId.slice(0, 8)}/${item.tabId.slice(0, 8)}) ${message}`)
}


// 侧栏「平台入口」：由内置适配器按店铺平台提供
const entryRoutes = ref<Array<{ title: string; url: string }>>([])
const displayedPlatformName = computed(() => store.value?.platform || '')
async function refreshEntryRoutes() {
  const storeId = ws.displayedStoreId
  if (!storeId) { entryRoutes.value = []; return }
  const result = await window.shopilot.bookmark.entryRoutes(storeId)
  if (ws.displayedStoreId !== storeId) return
  entryRoutes.value = result.ok ? (result.data.routes || []) : []
}
function submitUrl() {
  suggestionsOpen.value = false
  const resolved = resolveBrowserAddress(urlDraft.value, ws.searchEngine)
  if (resolved.kind === 'empty') return
  if (resolved.kind === 'invalid') { ws.toast(resolved.reason, 'info'); return }
  // 应用页签里输入地址：交给外壳切回浏览器页并导航，不在应用页上硬开 webview
  if (props.appActive) { emit('open-url', resolved.url); return }
  void ws.navigate(resolved.url)
}

function goHome() {
  if (!homeUrl.value) return
  // 内部应用页/新标签页上点首页：由外壳切回浏览器页并导航，
  // 不能直接 ws.navigate（当前活动的是应用页，webview 还在后面）。
  if (props.appActive) { emit('open-url', homeUrl.value); return }
  void ws.navigate(homeUrl.value)
}

async function refreshPlatformHomeUrls() {
  const result = await window.shopilot.settings.get('platform.homeUrls')
  if (result.ok && result.data?.value && typeof result.data.value === 'object') platformHomeUrls.value = result.data.value
}

function selectPanel(next: PanelKey) {
  panel.value = next
  if (next === 'bookmarks') void ws.refreshBookmarks()
  if (next === 'history') void ws.refreshHistory()
  if (next === 'bookmarks') void refreshEntryRoutes()
  if (next === 'env') void refreshEnvironment()
}

function togglePanel() {
  if (panelOpen.value && confirmations.value.length) {
    ws.toast('有待人工确认的任务，确认完成前不能收起侧栏', 'info')
    return
  }
  void setPanelOpen(!panelOpen.value)
}
async function setPanelOpen(next: boolean) {
  panelOpen.value = next
  const result = await window.shopilot.settings.set('ui.rightPanelCollapsed', !next)
  if (!result.ok) ws.toast(`侧栏状态保存失败：${result.error.message}`, 'error')
}
function openPanel(next: PanelKey) { panel.value = next; void setPanelOpen(true); selectPanel(next) }

function onBrowserKeydown(event: KeyboardEvent) {
  // 客服工作区打开时经营工作台整体隐藏，但本组件常驻挂载、监听仍在 window 上。
  // 没有这道守卫，在客服里按 Ctrl+W / Ctrl+R / Ctrl+L / Ctrl+1-9 会作用到背后的经营标签
  // （焦点落在客服侧栏按钮或搜索框时，keydown 一样会冒泡到 window）。（2026-12-05 审查）
  if (!props.active) return
  inputDiagnostic('keydown', describeKeyboardEvent(event))
  if (event.ctrlKey && event.shiftKey && event.key.toLowerCase() === 'b') { event.preventDefault(); toggleBookmarksBar(); return }
  // Esc 逐层退出：确认框 → 右键菜单 → 多选
  if (event.key === 'Escape') {
    if (downloadBubbleOpen.value) { event.preventDefault(); downloadBubbleOpen.value = false; return }
    if (siteInfoOpen.value) { event.preventDefault(); siteInfoOpen.value = false; return }
    if (bookmarkMenu.open) { event.preventDefault(); bookmarkMenu.open = false; return }
    if (bookmarksOverflowOpen.value) { event.preventDefault(); bookmarksOverflowOpen.value = false; return }
    if (suggestionsOpen.value) { event.preventDefault(); suggestionsOpen.value = false; return }
    if (tabListOpen.value) { event.preventDefault(); closeTabList(); return }
    if (pendingPanelConfirmation.value) { event.preventDefault(); cancelPanelConfirmation(); return }
    if (pendingTabClose.value) { event.preventDefault(); pendingTabClose.value = null; return }
    if (tabMenu.open) { event.preventDefault(); closeTabMenu(); return }
    if (selectedTabIds.value.length) { event.preventDefault(); clearTabSelection(); return }
    // 没有浮层可退时，Esc = 停止加载（与浏览器一致）
    if (ws.activeTab?.loading) { event.preventDefault(); void ws.tabControl('stop') }
    return
  }
  if (!ws.displayedStoreId) return
  if (event.key === 'F5') { event.preventDefault(); void ws.tabControl('reload'); return }
  // Alt+← / Alt+→：与浏览器一致的前进后退
  if (event.altKey && !event.ctrlKey && !event.metaKey) {
    if (event.key === 'ArrowLeft') { event.preventDefault(); void ws.tabControl('back') }
    else if (event.key === 'ArrowRight') { event.preventDefault(); void ws.tabControl('forward') }
    return
  }
  if (!(event.ctrlKey || event.metaKey)) return
  const key = event.key.toLowerCase()
  if (key === 't' && event.shiftKey && !event.altKey) { event.preventDefault(); void ws.reopenClosedTab(); return }
  if (key === 't' && !event.shiftKey && !event.altKey) { event.preventDefault(); void newTabAndFocus(); return }
  if (key === 'l' && !event.shiftKey && !event.altKey) { event.preventDefault(); focusAddress(); return }
  if (key === 'd' && !event.shiftKey && !event.altKey) { event.preventDefault(); void bookmarkCurrent(); return }
  if (key === 'r' && event.shiftKey && !event.altKey) { event.preventDefault(); void ws.tabControl('hard-reload'); return }
  if (key === 'r' && !event.shiftKey) { event.preventDefault(); void ws.tabControl('reload'); return }
  if (key === 'tab') { event.preventDefault(); switchTabByOffset(event.shiftKey ? -1 : 1); return }
  if (!event.shiftKey && !event.altKey && /^[1-9]$/.test(key)) { event.preventDefault(); activateTabAt(Number(key) - 1); return }
  if (key !== 'w') return
  event.preventDefault()
  // Ctrl+Shift+W 关闭全部 / Ctrl+Alt+W 关闭其他（都先弹确认）；Ctrl+W 关当前页（与浏览器一致）
  if (event.shiftKey) { requestCloseAll(); return }
  if (event.altKey) { requestCloseOthers(ws.activeTab?.id); return }
  if (ws.activeTab) void ws.closeTab(ws.activeTab.id)
  else ws.toast('没有可关闭的标签页', 'info')
}

function shortUrl(value: string) {
  try { return new URL(value).host } catch { return value }
}

function formatSize(value: number) {
  if (value < 1024) return `${value} B`
  if (value < 1048576) return `${(value / 1024).toFixed(1)} KB`
  return `${(value / 1048576).toFixed(1)} MB`
}

function downloadState(value: string) {
  // 文案与主进程/单测同源（@shared/browser-tools）：paused 这类新状态不再各写一份映射
  return downloadStateLabel(value)
}

// ---------- 主动检测登录状态（session.checkLoginStatus / SESSION_EXPIRED）----------
// 会话区此前只有被动读数与导入导出；这里补上"主动查一次登录态"的入口，
// 并接上主进程在确认"未登录/过期"时广播的 SESSION_EXPIRED（此前是一条死契约）。
const loginCheckBusy = ref(false)
const loginCheckView = ref<LoginCheckView | null>(null)
const loginCheckError = ref('')
/**
 * 已经提示过"登录态不可用"的店铺：一次检测既会产生 IPC 返回、又会触发 SESSION_EXPIRED
 * 事件，两条路各弹一次就是重复提示。登录态恢复正常或切换店铺时重置。
 */
const loginCheckNotifiedStore = ref<string | null>(null)

/** 检测要读店铺页面：活动标签的 guest 已经 attach 才算页面可用 */
const loginCheckPageAttached = computed(() => ws.activeTab?.guestAttached === true)
const loginCheckGate = computed(() => ({ storeId: ws.displayedStoreId, pageAttached: loginCheckPageAttached.value, appLocked: ws.appLocked }))
const loginCheckReady = computed(() => canCheckLogin(loginCheckGate.value))
/** 按钮 title：被挡住时说明原因（可用时为空字符串，等于没有 tooltip） */
const loginCheckTitle = computed(() => loginCheckBlockedReason(loginCheckGate.value))
// 行内提示：IPC 失败优先，其次是"按钮为什么点不动"
const loginCheckNote = computed(() => loginCheckError.value || loginCheckTitle.value)

/** 同一家店的一次"登录态不可用"只提示一次（IPC 结果与事件共用这一道闸） */
function notifyLoginExpired(storeId: string, text: string): void {
  if (loginCheckNotifiedStore.value === storeId) return
  loginCheckNotifiedStore.value = storeId
  ws.toast(text, 'error')
}

async function checkLoginStatus(): Promise<void> {
  const storeId = ws.displayedStoreId
  if (!storeId || loginCheckBusy.value) return
  const blocked = loginCheckBlockedReason({ storeId, pageAttached: loginCheckPageAttached.value, appLocked: ws.appLocked })
  if (blocked) { loginCheckError.value = blocked; return }
  loginCheckBusy.value = true
  loginCheckError.value = ''
  try {
    const result = await window.shopilot.session.checkLoginStatus(storeId)
    // 切店了就丢掉这次结果，避免把 A 店的结论写到 B 店的会话块上
    if (ws.displayedStoreId !== storeId) return
    if (!result.ok) {
      // 失败不吞：主进程的错误消息原样上屏（行内提示，不弹 alert）
      loginCheckView.value = null
      loginCheckError.value = `检测失败：${result.error.message}`
      return
    }
    const view = describeLoginCheckResult(result.data)
    loginCheckView.value = view
    if (view.expired) notifyLoginExpired(storeId, `${view.label}：${view.detail}`)
    else loginCheckNotifiedStore.value = null // 登录态恢复：下次再过期要重新提示
  } catch (error) {
    loginCheckView.value = null
    loginCheckError.value = `检测失败：${error instanceof Error ? error.message : String(error)}`
  } finally {
    loginCheckBusy.value = false
  }
}

/** 主进程主动检测到"登录态不可用"时的广播（SESSION_EXPIRED）：只认当前显示的店铺 */
function onSessionExpired(payload: { storeId?: string; reasonCode?: string; safeMessage?: string }): void {
  if (!payload || payload.storeId !== ws.displayedStoreId) return
  const reasonCode = payload.reasonCode || 'LOGIN_REQUIRED'
  const safeMessage = payload.safeMessage || '主进程检测到该店铺登录态不可用'
  // 事件只带安全摘要（没有完整 PlatformLoginResult），如实按"登录态不可用"上屏。
  // 这里**不再回调** checkLoginStatus：检测本身就会发这个事件，回调会形成
  // 事件 → 检测 → 事件 的循环，还会再打一次页面。
  loginCheckView.value = {
    tone: 'warning',
    label: '登录态已失效',
    detail: `${safeMessage}（${reasonCode}）— 请到店铺页面重新登录`,
    expired: true
  }
  loginCheckError.value = ''
  notifyLoginExpired(payload.storeId, `登录态已失效：${safeMessage}`)
}

async function refreshEnvironment() {
  const proxyResult = await window.shopilot.proxy.list()
  if (proxyResult.ok) proxies.value = proxyResult.data || []
  const storeId = ws.displayedStoreId
  if (!storeId) return
  proxyAuthObserved.value = false
  sessionState.value = { kind: 'loading', label: '读取中', detail: '正在读取店铺会话状态' }
  const sessionResult = await window.shopilot.session.status(storeId)
  if (ws.displayedStoreId !== storeId) return
  if (!sessionResult.ok) {
    sessionState.value = { kind: 'error', label: '读取失败', detail: sessionResult.error.message }
  } else {
    const status = sessionResult.data?.status || sessionResult.data?.state || sessionResult.data?.binding?.status
    const ready = status === 'READY' || status === 'ready' || status === 'online' || sessionResult.data?.ok === true
    sessionState.value = ready ? { kind: 'ready', label: '可用', detail: '会话状态由主进程返回' } : { kind: 'partial', label: '需检查', detail: String(status || '主进程未提供可用标记') }
    const binding = sessionResult.data?.binding
    proxyBindId.value = binding?.mode === 'bound' ? (binding.proxyId || '') : ''
    envBindingNote.value = binding?.mode === 'bound' ? '当前：绑定代理' : '当前：直连'
    proxyAuthObserved.value = sessionResult.data?.proxyAuthObserved === true
  }
  await Promise.all([refreshCookies(), ws.refreshSecurity()])
}

async function applyBind() {
  const storeId = ws.displayedStoreId
  if (!storeId) return
  const result = await window.shopilot.proxy.bind(storeId, proxyBindId.value || null)
  if (result.ok) { ws.toast(proxyBindId.value ? '已绑定代理，对打开中的店铺即时生效' : '已切回直连', 'success'); void refreshEnvironment() }
  else ws.toast(`绑定失败：${result.error.message}`, 'error')
}

async function testProxy(proxy: ProxyLite) {
  testingIds.value = [...testingIds.value, proxy.id]
  const result = await window.shopilot.proxy.test({ type: proxy.type, host: proxy.host, port: proxy.port }, proxy.id)
  testingIds.value = testingIds.value.filter(id => id !== proxy.id)
  if (result.ok && result.data?.ok) {
    const detail = [result.data.httpStatus ? `HTTP ${result.data.httpStatus}` : '', result.data.exitIp ? `出口 ${result.data.exitIp}` : '', result.data.latencyMs != null ? `${result.data.latencyMs} ms` : ''].filter(Boolean).join(' · ')
    ws.toast(`代理可用${detail ? `（${detail}）` : ''}`, 'success')
  } else {
    const detail = result.ok ? [result.data?.errorCode || '出口异常', result.data?.httpStatus ? `HTTP ${result.data.httpStatus}` : ''].filter(Boolean).join(' · ') : result.error.message
    ws.toast(`代理不可用：${detail}`, 'error')
  }
  void refreshEnvironment()
}

async function addProxy() {
  const result = await window.shopilot.proxy.create({ type: np.type, host: np.host.trim(), port: Number(np.port), label: np.label.trim() || undefined }, np.user || undefined, np.pass || undefined)
  if (!result.ok) { ws.toast(`保存失败：${result.error.message}`, 'error'); return }
  ws.toast('代理已保存（凭据经本机加密存储，不回显）', 'success')
  np.label = ''; np.host = ''; np.port = null; np.user = ''; np.pass = ''
  void refreshEnvironment()
}

async function removeProxy(id: string) {
  askPanelConfirmation({
    title: '删除代理？',
    detail: '绑定它的店铺会回退直连，平台将可能看到真实 IP。',
    action: async () => {
      const result = await window.shopilot.proxy.delete(id)
      if (!result.ok) { ws.toast(`删除失败：${result.error.message}`, 'error'); return }
      if (proxyBindId.value === id) proxyBindId.value = ''
      // 回落直连是**用户必须知道**的结果（真实 IP 会暴露给平台），不能只静默删掉
      const unbound = Number((result.data as any)?.unboundStores || 0)
      if (unbound > 0) ws.toast(`已删除代理：${unbound} 家店铺已回退直连（对面看到的是你的真实 IP），请重新绑定或确认可直连`, 'error')
      else ws.toast('已删除代理', 'success')
      void refreshEnvironment()
    }
  })
}

async function verifyEnv() {
  const storeId = ws.displayedStoreId
  if (!storeId) return
  verifying.value = true
  const result = await window.shopilot.profile.verify(storeId)
  verifying.value = false
  if (ws.displayedStoreId !== storeId) return
  if (!result.ok) { ws.toast(`验证失败：${result.error.message}`, 'error'); return }
  verifyItems.value = result.data?.items || []
  const verifiedCount = verifyItems.value.filter(item => item.state === 'verified').length
  const failed = verifyItems.value.filter(item => item.state !== 'verified').length
  // 文案按**实际覆盖到的字段**措辞（2026-10-16 审查）：此前一句"全部字段实测一致"，
  // 而 platform / UA-CH / languages / deviceMemory 这些最易矛盾的项根本没在验证范围内。
  // 「workerEnv」同理：页面安全策略禁止 Worker 时要说真实原因，而不是劝人去打开店铺页面。
  const detail = verifyItems.value.find(item => item.field === '实测取值')?.actual
    || verifyItems.value.find(item => item.field === 'workerEnv')?.actual
  ws.toast(
    failed
      ? `已实测 ${verifiedCount} 项一致、${failed} 项未验证${detail ? `（${detail}）` : '（点「验证环境」前先打开该店铺页面）'}`
      : `已实测 ${verifiedCount} 项全部一致`,
    failed ? 'info' : 'success'
  )
}

type ProfileDraftSource = {
  locked?: unknown
  userAgent?: unknown
  language?: unknown
  timezone?: unknown
  screenWidth?: unknown
  screenHeight?: unknown
  colorDepth?: unknown
  hardwareConcurrency?: unknown
  webglVendor?: unknown
  webglRenderer?: unknown
}

function fillProfileDraft(profile: ProfileDraftSource | null | undefined): void {
  profileLocked.value = profile?.locked === true
  profileDraft.userAgent = String(profile?.userAgent || '')
  profileDraft.language = String(profile?.language || '')
  profileDraft.timezone = String(profile?.timezone || '')
  profileDraft.screenWidth = Number(profile?.screenWidth) || 0
  profileDraft.screenHeight = Number(profile?.screenHeight) || 0
  profileDraft.colorDepth = Number(profile?.colorDepth) || 0
  profileDraft.hardwareConcurrency = Number(profile?.hardwareConcurrency) || 0
  profileDraft.webglVendor = String(profile?.webglVendor || '')
  profileDraft.webglRenderer = String(profile?.webglRenderer || '')
}

async function openProfileEditor(): Promise<void> {
  if (profileOpen.value) { profileOpen.value = false; return }
  const storeId = ws.displayedStoreId
  if (!storeId) return
  profileBusy.value = true
  profileError.value = ''
  try {
    const result = await window.shopilot.profile.get(storeId)
    if (!result.ok) throw new Error(result.error.message)
    fillProfileDraft(result.data)
    profileOpen.value = true
  } catch (error) {
    profileError.value = String((error as Error)?.message || error)
    ws.toast(`读取环境配置失败：${profileError.value}`, 'error')
  } finally {
    profileBusy.value = false
  }
}

async function saveProfile(): Promise<void> {
  const storeId = ws.displayedStoreId
  if (!storeId || profileBusy.value || profileLocked.value) return
  profileBusy.value = true
  profileError.value = ''
  try {
    const patch: Record<string, unknown> = {
      userAgent: profileDraft.userAgent.trim(),
      language: profileDraft.language.trim(),
      timezone: profileDraft.timezone.trim(),
      screenWidth: Number(profileDraft.screenWidth),
      screenHeight: Number(profileDraft.screenHeight)
    }
    if (profileDraft.colorDepth > 0) patch.colorDepth = Number(profileDraft.colorDepth)
    if (profileDraft.hardwareConcurrency > 0) patch.hardwareConcurrency = Number(profileDraft.hardwareConcurrency)
    if (profileDraft.webglVendor.trim()) patch.webglVendor = profileDraft.webglVendor.trim()
    if (profileDraft.webglRenderer.trim()) patch.webglRenderer = profileDraft.webglRenderer.trim()
    const result = await window.shopilot.profile.update(storeId, patch)
    if (!result.ok) throw new Error(result.error.message)
    fillProfileDraft(result.data)
    ws.toast('环境指纹已保存；已打开的店铺页会自动刷新', 'success')
    verifyItems.value = []
  } catch (error) {
    profileError.value = String((error as Error)?.message || error)
    ws.toast(`保存环境指纹失败：${profileError.value}`, 'error')
  } finally {
    profileBusy.value = false
  }
}

async function toggleProfileLock(): Promise<void> {
  const storeId = ws.displayedStoreId
  if (!storeId || profileBusy.value) return
  profileBusy.value = true
  profileError.value = ''
  try {
    const result = await window.shopilot.profile.lock(storeId, !profileLocked.value)
    if (!result.ok) throw new Error(result.error.message)
    fillProfileDraft(result.data)
    ws.toast(profileLocked.value
      ? '环境已锁定：指纹不可修改，会话包导入也不会覆盖'
      : '环境已解锁：现在可以修改指纹', 'success')
  } catch (error) {
    profileError.value = String((error as Error)?.message || error)
    ws.toast(`切换环境锁定失败：${profileError.value}`, 'error')
  } finally {
    profileBusy.value = false
  }
}

function clip(value: unknown) {
  const text = value == null ? '—' : String(value)
  return text.length > 46 ? `${text.slice(0, 43)}…` : text
}

async function refreshCookies() {
  const storeId = ws.displayedStoreId
  if (!storeId) { cookies.value = []; cookiesTotal.value = 0; return }
  const result = await window.shopilot.session.cookies(storeId, ckSearch.value || undefined)
  if (ws.displayedStoreId !== storeId) return
  if (result.ok) { cookies.value = result.data?.items || []; cookiesTotal.value = result.data?.total || 0 }
}

/**
 * 会话包里的「本地存储」摘要（2026-11-08）。
 * 只说实际发生了什么：带上了几站几项、多少因超限没带、多少站点读取失败——
 * 不把"部分成功"写成一句笼统的"已导出"。
 */
function describeStorage(data: any, action: '导出' | '导入'): { text: string; partial: boolean } {
  const origins = Number(data?.storageOrigins || 0)
  const items = Number(data?.storageItems || 0)
  const skipped = Number(data?.storageSkipped || 0) + Number(data?.storageSkippedOrigins || 0)
  const failed = Number(data?.storageFailedOrigins || 0)
  const parts: string[] = []
  if (items > 0) parts.push(`${origins} 个站点 ${items} 项本地存储`)
  if (action === '导出' && skipped > 0) parts.push(`${skipped} 项超出上限未打包`)
  if (failed > 0) parts.push(`${failed} 个站点${action === '导出' ? '读取失败' : '写入失败'}`)
  return { text: parts.join('，'), partial: skipped > 0 || failed > 0 }
}

async function exportSession() {
  const storeId = ws.displayedStoreId
  if (!storeId) return
  secBusy.value = true
  const result = await window.shopilot.session.export(storeId)
  secBusy.value = false
  if (result.ok) {
    const storage = describeStorage(result.data, '导出')
    ws.toast(
      `会话包已导出（${result.data.cookieCount} 条 Cookie${storage.text ? ' · ' + storage.text : ''}，有效期至 ${new Date(result.data.expiresAt).toLocaleDateString()}）`,
      storage.partial ? 'info' : 'success'
    )
  } else if (result.error.code !== 'SESSION_CANCELLED') ws.toast(`导出失败：${result.error.message}`, 'error')
  if (result.ok) void refreshCookies()
}

async function importSession() {
  const storeId = ws.displayedStoreId
  if (!storeId) return
  secBusy.value = true
  const result = await window.shopilot.session.import(storeId, '', true)
  secBusy.value = false
  if (result.ok) {
    const storage = describeStorage(result.data, '导入')
    const profileNote = result.data?.profileRestored
      ? ' · 已恢复包内指纹配置'
      : result.data?.profileIncluded && result.data?.profileSkippedReason
        ? ` · 指纹未恢复（${result.data.profileSkippedReason === 'locked' ? '目标环境已锁定' : result.data.profileSkippedReason === 'duplicate' ? '与另一店指纹重复' : '保存失败'}）`
        : ''
    ws.toast(
      `会话已导入：${result.data.imported} 条 Cookie 生效${result.data.failed ? `（${result.data.failed} 条失败）` : ''}${storage.text ? ' · ' + storage.text : ''}${profileNote}`,
      storage.partial ? 'info' : 'success'
    )
  } else if (result.error.code !== 'SESSION_CANCELLED') ws.toast(`导入失败：${result.error.message}`, 'error')
  void refreshCookies()
}

async function delCookie(cookie: any) {
  const storeId = ws.displayedStoreId
  if (!storeId) return
  await window.shopilot.session.deleteCookie(storeId, cookie.name, cookie.domain, cookie.path, cookie.secure)
  void refreshCookies()
}

async function clearCookies() {
  const storeId = ws.displayedStoreId
  if (!storeId) return
  askPanelConfirmation({
    title: '清空店铺 Cookie？',
    detail: `「${store.value?.name || storeId}」的登录态将失效，需要重新登录。`,
    action: async () => {
      const result = await window.shopilot.session.clearCookies(storeId)
      if (result.ok) ws.toast('Cookie 已清空', 'success')
      else ws.toast(`清空失败：${result.error.message}`, 'error')
      void refreshCookies()
    }
  })
}

/**
 * 应用锁的「设置 / 更换 / 移除 / 空闲锁定」已整体迁移到「设置中心 → 安全」（单一入口）。
 * 侧栏只保留最高频的「立即锁定」快捷与跳转链接，避免两处各自演化。
 */
async function lockNow() {
  const result = await window.shopilot.security.lock()
  if (result.ok) await ws.refreshSecurity()
  else ws.toast(result.error.message, 'error')
}

async function removeBookmark(id: string) {
  const result = await window.shopilot.bookmark.delete(id)
  if (result.ok) await ws.refreshBookmarks()
}

async function showInFolder(id: string) {
  if (!id) return
  const result = await window.shopilot.download.showInFolder(id)
  const reason = result.ok ? String((result.data as { result?: string } | null)?.result || '') : ''
  if (!result.ok || reason === 'missing' || reason === 'not-found') {
    ws.toast(reason === 'missing' ? '文件已被移动或删除' : reason === 'not-found' ? '下载记录不存在' : `打开文件夹失败：${result.ok ? '未知原因' : (result.error?.message || '未知原因')}`, 'error')
  }
}

/** Chrome 行为：点击已完成的下载项直接打开文件。 */
async function openDownload(id: string): Promise<void> {
  const result = await window.shopilot.download.open(id)
  const reason = result.ok ? String((result.data as { result?: string } | null)?.result || '') : ''
  if (result.ok && reason === 'opened') return
  ws.toast(
    reason === 'missing' ? '文件已被移动或删除'
      : reason === 'not-found' ? '下载记录不存在'
        : reason === 'not-ready' ? '下载尚未完成，不能打开'
          : reason === 'blocked' ? '为安全起见，可执行文件请在文件夹中手动打开'
            : reason === 'failed' ? '系统无法打开该文件'
              : `打开文件失败：${result.ok ? '未知原因' : (result.error?.message || '未知原因')}`,
    'error'
  )
}

async function confirmRun(runId: string, approved: boolean) {
  const result = await window.shopilot.task.confirm(runId, approved)
  if (!result.ok) {
    ws.toast(`确认失败：${result.error.message}`, 'error')
    return
  }
  ws.clearConfirmation(runId)
  await ws.refreshTasks()
}

watch(() => ws.activeTab?.url, value => {
  // 新标签页的内部地址不显示给用户：地址栏留空，直接显示占位提示，输入即替换
  urlDraft.value = value && value !== 'about:blank' ? value : ''
}, { immediate: true })
// 应用页签激活时地址栏显示 shopilot://；切回浏览器页恢复当前 tab URL
watch([() => props.appActive, () => props.activeApp], ([appActive, app]) => {
  if (appActive) urlDraft.value = `shopilot://${app || 'newtab'}`
  else urlDraft.value = ws.activeTab?.url && ws.activeTab.url !== 'about:blank' ? ws.activeTab.url : ''
}, { immediate: true })
watch(() => confirmations.value.length, count => { if (count > 0) panelOpen.value = true })
// 宿主不再随切页销毁（页面状态要留住），因此"回到浏览器页时重读设置"必须显式做：
// 平台首页地址可能刚在设置中心被改过，靠旧的"重新挂载"刷新已经不成立。
watch(() => props.active, active => {
  if (!active) return
  void refreshPlatformHomeUrls()
  void refreshEntryRoutes()
  if (panel.value === 'env') void refreshEnvironment()
})
watch(() => ws.proxyEpoch, () => { if (panel.value === 'env') void refreshEnvironment() })
watch(() => ws.displayedStoreId, () => { verifyItems.value = []; if (panel.value === 'env') void refreshEnvironment(); if (panel.value === 'bookmarks') void refreshEntryRoutes() })
watch(() => panel.value, value => { if (value === 'env') void refreshEnvironment() })
onMounted(async () => {
  const saved = await window.shopilot.settings.get('ui.rightPanelCollapsed')
  // Chrome 默认收起右侧面板；只有用户显式保存过“展开”才恢复展开
  panelOpen.value = saved.ok && saved.data?.value === false
  const bookmarksSaved = await window.shopilot.settings.get('ui.bookmarksBarVisible')
  if (bookmarksSaved.ok && bookmarksSaved.data?.value === false) bookmarksBarOpen.value = false
  window.addEventListener('keydown', onBrowserKeydown)
  window.addEventListener('keyup', onBrowserKeyup)
  window.addEventListener('keydown', onWindowKeydown)
  document.addEventListener('mousedown', onTabMenuOutside)
  document.addEventListener('mousedown', onStoreMenuOutside)
  window.shopilot.on(EVENT_CHANNELS.BROWSER_TAB_CLOSE_REQUESTED, onTabCloseRequested)
  window.shopilot.on(EVENT_CHANNELS.SESSION_EXPIRED, onSessionExpired)
  // 焦点在店铺页面里时按键由主进程 before-input-event 转发（页面脚本吞不掉）
  window.shopilot.on(EVENT_CHANNELS.BROWSER_FIND_REQUESTED, onFindRequested)
  window.shopilot.on(EVENT_CHANNELS.BROWSER_SHORTCUT, onBrowserShortcut)
  window.shopilot.on(EVENT_CHANNELS.BROWSER_GUEST_FOCUSED, onGuestFocused)
  window.shopilot.on(EVENT_CHANNELS.BROWSER_DISMISS_OVERLAYS, onDismissOverlaysRequested)
  void ws.refreshTasks()
  void ws.refreshSecurity()
  void refreshPlatformHomeUrls()
  void refreshEntryRoutes()
})

onBeforeUnmount(() => {
  // 看门狗与 ref 闭包一起清（2026-10-16 审查 P4-11）：否则卸载后定时器仍会跑，
  // 往已经没人看的 reactive 表里写失败态
  webviews.dispose()
  clearFindRetry()
  pendingPanelConfirmation.value = null
  window.removeEventListener('keydown', onBrowserKeydown)
  window.removeEventListener('keyup', onBrowserKeyup)
  window.removeEventListener('keydown', onWindowKeydown)
  document.removeEventListener('mousedown', onTabMenuOutside)
  document.removeEventListener('mousedown', onStoreMenuOutside)
  window.shopilot.off(EVENT_CHANNELS.BROWSER_TAB_CLOSE_REQUESTED, onTabCloseRequested)
  window.shopilot.off(EVENT_CHANNELS.SESSION_EXPIRED, onSessionExpired)
  window.shopilot.off(EVENT_CHANNELS.BROWSER_FIND_REQUESTED, onFindRequested)
  window.shopilot.off(EVENT_CHANNELS.BROWSER_SHORTCUT, onBrowserShortcut)
  window.shopilot.off(EVENT_CHANNELS.BROWSER_GUEST_FOCUSED, onGuestFocused)
  window.shopilot.off(EVENT_CHANNELS.BROWSER_DISMISS_OVERLAYS, onDismissOverlaysRequested)
})
</script>

<style scoped>
.dashboard-browser-surface {
  /* 这块是**浅色**表面：面板里不少文字沿用深色主题的浅色 token，在白底上对比度只有 1~2.6:1
     （用户实报「字体颜色看不清楚」，2026-10-02）。这里就地换掉 muted 灰，面板内所有 muted 文字
     （页签、空状态、进度百分比、字段标签、行副标题）一起回到 WCAG AA 之上；其余浅色字逐个改。 */
  --dash-text-muted: #5b6472;
  min-width: 0;
  min-height: 0;
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 16px 20px 20px;
  overflow: hidden;
  background: radial-gradient(circle at 60% 0%, rgba(55, 76, 130, .14), transparent 40%);
}
.dashboard-browser-address {
  display: flex;
  align-items: center;
}
.browser-nav-button,
.dashboard-browser-tab-add,
.dashboard-browser-panel-toggle {
  border: 1px solid var(--dash-border);
  border-radius: 8px;
  background: #ffffff;
  color: var(--dash-text-soft);
  cursor: pointer;
}
.browser-nav-button:hover,
.browser-nav-button:focus-visible,
.dashboard-browser-tab-add:hover,
.dashboard-browser-tab-add:focus-visible,
.dashboard-browser-panel-toggle:hover,
.dashboard-browser-panel-toggle:focus-visible { border-color: rgba(145, 116, 255, .7); color: var(--dash-text); outline: none; }
.dashboard-browser-tabs { display: flex; min-width: 0; align-items: stretch; gap: 5px; min-height: 34px; overflow-x: auto; }
.dashboard-browser-tab { display: flex; min-width: 130px; max-width: 240px; align-items: center; gap: 7px; padding: 0 9px; border: 1px solid transparent; border-radius: 8px 8px 0 0; background: #f4f6fb; color: var(--dash-text-muted); cursor: pointer; }
.dashboard-browser-tab.active { border-color: var(--dash-border); border-bottom-color: rgba(139, 92, 246, .75); background: #ffffff; color: var(--dash-text); }
.dashboard-browser-tab:hover { color: var(--dash-text); }
.browser-tab-title { overflow: hidden; flex: 1; text-overflow: ellipsis; white-space: nowrap; text-align: left; font-size: 11px; }
.browser-tab-close { display:grid;place-items:center;flex: 0 0 auto; color: var(--dash-text-muted); line-height: 1; }.browser-tab-close .ui-icon { opacity:.72; }.browser-tab-close:hover .ui-icon { opacity:1; }
.browser-tab-close:hover { color: #d92d20; }
.browser-tab-spinner { width: 9px; height: 9px; flex: 0 0 auto; border: 1px solid rgba(150, 137, 255, .28); border-top-color: #b99aff; border-radius: 50%; animation: dashboard-browser-spin .8s linear infinite; }
/* 固定标签：一键"关闭其他/全部"会跳过它，必须让用户在标签上就看得出来 */
.browser-tab-pin { flex: 0 0 auto; font-size: 8px; line-height: 1; color: #8b5cf6; }
/* 静音标记：与固定标记同尺寸占位，标题不会被挤到两行 */
/* 内容区顶部加载进度：不确定时长，用两段滑动的条表示"还在动"（与 Chrome 的不确定进度一致） */
/* 收藏：分组标题与行内编辑表单 */
.bookmark-group { display: flex; flex-direction: column; }
.bookmark-folder-head { display: flex; align-items: center; gap: 6px; margin: 8px 0 2px; padding: 0 2px; color: var(--dash-text-soft); font-size: 11px; }
.bookmark-folder-head strong { font-weight: 600; }
.bookmark-folder-count { color: var(--dash-text-muted); font-size: 10px; }
.bookmark-folder-actions { display: flex; gap: 4px; margin-left: auto; }
.bookmark-folder-actions button { padding: 0 5px; height: 18px; border: 0; border-radius: 5px; background: transparent; color: var(--dash-text-muted); font-size: 10px; cursor: pointer; }
.bookmark-folder-actions button:hover { background: #f2f4f8; color: var(--dash-text); }
.bookmark-folder-actions button.danger:hover { color: #d92d20; }
.bookmark-folder-rename { width: 90px; height: 20px; padding: 0 6px; border: 1px solid var(--dash-border); border-radius: 6px; font-size: 11px; }
.bookmark-folder-form { display: flex; align-items: center; gap: 6px; margin: 6px 0 8px; }
.bookmark-folder-form input { min-width: 0; flex: 1; height: 26px; padding: 0 8px; border: 1px solid var(--dash-border); border-radius: 8px; font-size: 12px; }
.bookmark-row { cursor: pointer; }
.bookmark-edit { display: flex; flex-direction: column; gap: 6px; margin: 4px 0 6px; padding: 8px; border: 1px solid #d9ccff; border-radius: 8px; background: #faf8ff; }
.bookmark-edit input, .bookmark-edit select { width: 100%; height: 26px; padding: 0 8px; border: 1px solid var(--dash-border); border-radius: 7px; background: #fff; font-size: 12px; }
.bookmark-edit-actions { display: flex; justify-content: flex-end; gap: 6px; }
/* 历史面板：搜索框与标题行同一密度 */
.history-head-actions { display: flex; align-items: center; gap: 6px; }
.history-search { width: 100%; height: 28px; margin: 6px 0 8px; padding: 0 9px; border: 1px solid var(--dash-border); border-radius: 8px; background: #fff; font-size: 12px; }
.history-search:focus { border-color: #8b5cf6; outline: none; }
.browser-load-progress { position: relative; height: 2px; background: rgba(109, 74, 255, .12); overflow: hidden; }
.browser-load-progress::after { content: ''; position: absolute; inset: 0; width: 40%; background: #6d4aff; animation: browser-load-slide 1.1s ease-in-out infinite; }
@keyframes browser-load-slide { 0% { transform: translateX(-100%); } 100% { transform: translateX(300%); } }
.browser-tab-muted { display: grid; flex: 0 0 auto; place-items: center; color: #5f6368; }
.browser-tab-muted .ui-icon { opacity: .8; }
.dashboard-browser-tab.multi-selected { border-color: #8b5cf6; background: #f1ebff; color: #4c1d95; }
.dashboard-browser-tab.multi-selected.active { background: #ffffff; }
/* 拖拽重排：被拖项淡出即可，落点按左右半在 JS 里算（见 tab-bar-actions.ts） */
.dashboard-browser-tab.dragging { opacity: .55; }
/* 多选工具条：只在真的选中时出现，避免常驻挤占标签宽度 */
.dashboard-tabs-batch { display: flex; align-items: center; gap: 6px; margin-left: 6px; padding: 0 8px; height: 26px; align-self: center; border: 1px solid #d9ccff; border-radius: 999px; background: #f7f3ff; white-space: nowrap; }
.tabs-batch-count { font-size: 11px; color: #5b21b6; }
.tabs-batch-close, .tabs-batch-clear { padding: 0 8px; height: 20px; line-height: 20px; border: 1px solid transparent; border-radius: 999px; background: transparent; font-size: 11px; cursor: pointer; }
.tabs-batch-close { color: #b42318; border-color: #f3c7c1; background: #fff5f3; }
.tabs-batch-close:hover { background: #ffe7e2; }
.tabs-batch-clear { color: #5b6472; }
.tabs-batch-clear:hover { color: var(--dash-text); }
/* 标签页右键菜单：fixed 定位（clientX/clientY 是视口坐标），层级压过 webview 容器 */
.tabs-context-menu { position: fixed; z-index: 60; display: flex; flex-direction: column; min-width: 190px; padding: 4px; border: 1px solid var(--dash-border); border-radius: 10px; background: #ffffff; box-shadow: 0 12px 32px rgba(24, 39, 75, .18); }
.tabs-context-menu button { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 7px 10px; border: 0; border-radius: 6px; background: transparent; color: var(--dash-text); font-size: 12px; text-align: left; cursor: pointer; }
.tabs-context-menu button:hover:not(:disabled) { background: #f2f4f8; }
.tabs-context-menu button:disabled { color: #a7aebb; cursor: default; }
.tabs-menu-count { min-width: 18px; padding: 0 5px; border-radius: 999px; background: #eef1f6; color: #5b6472; font-size: 10px; text-align: center; }
.tabs-menu-sep { height: 1px; margin: 4px 6px; background: var(--dash-border); }
/* 二次确认：自定义浮层而不是 window.confirm —— 原生对话框会阻塞渲染进程（连 CDP 求值一起卡住） */
.tabs-confirm-mask { position: fixed; inset: 0; z-index: 70; display: grid; place-items: center; background: rgba(17, 24, 39, .38); }
.tabs-confirm-card { width: min(420px, calc(100vw - 48px)); padding: 18px 20px; border-radius: 14px; background: #ffffff; box-shadow: 0 24px 60px rgba(17, 24, 39, .28); }
.tabs-confirm-card h3 { margin: 0 0 8px; font-size: 15px; color: var(--dash-text); }
.tabs-confirm-card p { margin: 0 0 16px; font-size: 12px; line-height: 1.7; color: #5b6472; }
.tabs-confirm-actions { display: flex; justify-content: flex-end; gap: 8px; }
.tabs-confirm-actions button { min-width: 84px; height: 32px; border-radius: 8px; font-size: 12px; cursor: pointer; }
.tabs-confirm-cancel { border: 1px solid var(--dash-border); background: #ffffff; color: var(--dash-text); }
.tabs-confirm-cancel:hover { background: #f4f6fb; }
.tabs-confirm-ok { border: 1px solid #b42318; background: #d92d20; color: #ffffff; }
.tabs-confirm-ok:hover { background: #b42318; }
.dashboard-browser-tab-add { display:grid;place-items:center;width: 34px; min-width: 34px; height: 30px; align-self: center; }.dashboard-browser-tab-add .ui-icon { color:var(--dash-text-muted); }
/* 侧栏开关：原先在头部栏，头部整条移除后挪到标签栏右端（margin-left:auto 保证永远贴在右端）。
   收起时把箭头翻转成"指向左"，语义与面板从右侧收/放一致 */
.dashboard-browser-panel-toggle { display:grid;place-items:center; width: 30px; min-width: 30px; height: 30px; margin-left: auto; align-self: center; }.dashboard-browser-panel-toggle .ui-icon { color:var(--dash-text-muted); }
.dashboard-browser-panel-toggle.collapsed img { transform: scaleX(-1); }
.dashboard-browser-address { gap: 6px; min-height: 38px; padding: 0 8px; border: 1px solid var(--dash-border); border-radius: 10px; background: #f7f9fd; }
.browser-nav-button { display:grid;place-items:center; width: 28px; height: 28px; padding: 0; line-height: 1; }.browser-nav-button .ui-icon { color:var(--dash-text-soft); }
.browser-nav-button:disabled { cursor: default; opacity: .4; }
.bookmark-btn.on { color: #b45309; background: rgba(245, 158, 11, .12); }
.bookmark-btn.on .ui-icon { fill: currentColor; }
.dashboard-browser-url .ui-icon { flex:0 0 auto; color:var(--dash-text-muted); }.dashboard-browser-url { min-width: 0; flex: 1; display: flex; align-items: center; gap: 7px; height: 28px; padding: 0 9px; border: 1px solid rgba(111, 137, 177, .16); border-radius: 7px; background: #ffffff; color: var(--dash-text-muted); }
.dashboard-browser-url:focus-within { border-color: rgba(135, 102, 246, .7); box-shadow: 0 0 0 2px rgba(135, 102, 246, .12); }
.dashboard-browser-url input { min-width: 0; flex: 1; border: 0; outline: 0; background: transparent; color: var(--dash-text-soft); font-size: 11px; }
.dashboard-browser-hint { flex: 0 0 auto; color: var(--dash-text-muted); font-size: 10px; }
/* 当前店铺徽标：取代原来无信息的「页面内嵌」提示，让收起左栏时也知道现在是谁的会话 */
.dashboard-browser-store { display: inline-flex; align-items: center; gap: 5px; min-width: 0; max-width: 210px; flex: 0 1 auto; padding: 3px 8px; border: 1px solid var(--dash-border); border-radius: 999px; background: var(--ui-surface-subtle); color: var(--dash-text-soft); font-size: 10.5px; }
.dashboard-browser-store strong { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: var(--weight-medium); }
.browser-store-dot { width: 6px; height: 6px; flex: 0 0 6px; border-radius: 50%; background: #94a3b8; }
.browser-store-dot.online { background: #12b76a; }
.browser-store-dot.warning { background: #f79009; }
.browser-store-dot.offline { background: #ef4444; }
.dashboard-browser-body { min-width: 0; min-height: 0; flex: 1; display: flex; gap: 12px; overflow: hidden; }
.dashboard-browser-surface.picker-mode .dashboard-browser-body { flex: 0 0 clamp(320px, calc(100vh - 190px), 1000px); width: calc(100% - min(980px, 70vw)); max-width: calc(100% - min(980px, 70vw)); height: clamp(320px, calc(100vh - 190px), 1000px); align-self: flex-start; }
.dashboard-browser-surface.picker-mode .dashboard-browser-panel { display: none; }
.dashboard-browser-main { min-width: 0; min-height: 0; flex: 1; display: flex; }
.dashboard-browser-viewport { position: relative; min-width: 0; min-height: 0; flex: 1; overflow: hidden; border: 1px solid var(--dash-border); border-radius: 12px; background: #ffffff; box-shadow: 0 12px 28px rgba(0, 0, 0, .2); }
/* 真实店铺页面（DOM <webview>）：撑满视口容器。未激活的店铺/标签页用 opacity + pointer-events
   隐藏而**不**用 display/visibility —— 后者会让 guest 自认不可见，平台页面会停止渲染；
   opacity 保持"页面可见"语义，同时用户看不到也点不到。 */
.dashboard-browser-webview { position: absolute; inset: 0; display: flex; width: 100%; height: 100%; border: 0; opacity: 0; pointer-events: none; z-index: 0; }
.dashboard-browser-webview.active { opacity: 1; pointer-events: auto; z-index: 1; }
.dashboard-browser-webview-diagnostics { position: absolute; left: 10px; bottom: 10px; z-index: 3; display: flex; max-width: min(560px, calc(100% - 20px)); flex-direction: column; gap: 4px; padding: 8px 10px; border: 1px solid rgba(242, 165, 87, .36); border-radius: 8px; background: #fff8ec; color: #92400e; font-size: 10px; line-height: 1.5; }
/* 收起态：一行胶囊，padding 与最大宽度都收紧到内容自适应——占位最小化（2026-10-21 用户反馈） */
.dashboard-browser-webview-diagnostics.collapsed { max-width: calc(100% - 20px); width: fit-content; padding: 3px 8px; gap: 0; }
.diagnostic-pill { border: 0; background: transparent; color: inherit; font: inherit; padding: 0; display: flex; align-items: center; gap: 4px; cursor: pointer; }
.diagnostic-pill:hover { text-decoration: underline; }
.diagnostic-pill:focus-visible { outline: 2px solid rgba(146, 64, 14, .55); outline-offset: 1px; }
/* 头部：标题 + 失败条数 + 收起。收起后只剩这一行，避免浮层长期盖住平台页面左下角（审查 P3-10） */
.diagnostic-head { display: flex; align-items: center; gap: 8px; }
.diagnostic-head strong { color: #7a3d0a; font-size: 10px; }
.diagnostic-count { flex: 0 0 auto; color: var(--dash-text-muted); font-size: 9px; }
.diagnostic-collapse { margin-left: auto; }
.diagnostic-collapse:focus-visible { outline: 2px solid rgba(146, 64, 14, .55); outline-offset: 1px; }
.diagnostic-list { display: flex; flex-direction: column; gap: 4px; }
.diagnostic-actions-list { display: flex; flex-direction: column; gap: 4px; margin-top: 2px; }
.diagnostic-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; padding-top: 4px; border-top: 1px dashed rgba(146, 64, 14, .22); }
.diagnostic-action-store { color: var(--dash-text-muted); font-size: 9px; }
/* 关键动作必须有可见焦点（规范 §17.2）：浮层底色是浅黄，只靠 .mini-btn 的边框换色偏弱 */
.dashboard-browser-webview-diagnostics .mini-btn:focus-visible { outline: 2px solid rgba(146, 64, 14, .55); outline-offset: 1px; border-color: rgba(146, 64, 14, .6); }
/* 只给文本行设换行规则：不再用 `span { display:flex }` 一刀切（会把按钮行与计数也变成 flex 行） */
.dashboard-browser-webview-diagnostics .diagnostic-text { display: block; overflow-wrap: anywhere; }
.dashboard-browser-panel { width: 320px; min-width: 320px; min-height: 0; display: flex; flex-direction: column; overflow: hidden; border: 1px solid var(--dash-border); border-radius: 12px; background: #ffffff; }
.dashboard-browser-panel.collapsed { width: 44px; min-width: 44px; align-items: center; }
.panel-rail-expand, .panel-rail-button { display:grid; place-items:center; width: 30px; height: 30px; margin: 7px 0 0; border: 0; border-radius: 7px; background: transparent; color: var(--dash-text-muted); cursor: pointer; }
.panel-rail-expand:hover, .panel-rail-expand:focus-visible, .panel-rail-button:hover, .panel-rail-button:focus-visible, .panel-rail-button.on { background: rgba(124, 92, 255, .14); color: #4c1d95; outline: none; }
.panel-rail-expand { display:grid;place-items:center; border-bottom: 1px solid var(--dash-border); border-radius: 0; }.panel-rail-expand img { width:16px;height:16px;object-fit:contain; }
.dashboard-browser-panel-tabs { display: grid; grid-template-columns: repeat(4, 1fr); gap: 2px; padding: 7px; border-bottom: 1px solid var(--dash-border); background: #f7f9fd; }
.dashboard-browser-panel-tabs button { display:inline-flex; align-items:center; justify-content:center; gap:4px; min-width: 0; height: 30px; padding: 0 3px; border: 0; border-radius: 6px; background: transparent; color: var(--dash-text-muted); font-size: 10px; cursor: pointer; }
.dashboard-browser-panel-tabs button:hover, .dashboard-browser-panel-tabs button:focus-visible { background: rgba(124, 92, 255, .12); color: var(--dash-text); outline: none; }
.dashboard-browser-panel-tabs button.active { background: var(--brand-soft); color: #4c1d95; }.panel-tab-icon { flex:0 0 auto; }
.confirm-bar { display: flex; align-items: flex-start; gap: 9px; padding: 9px 10px; border-bottom: 1px solid rgba(242, 165, 87, .26); background: rgba(245, 158, 11, .12); }
.env-confirm-bar { position: fixed; top: 108px; right: 24px; z-index: 300; width: min(296px, calc(100vw - 48px)); box-sizing: border-box; border: 1px solid rgba(242,165,87,.38); border-radius: 9px; box-shadow: 0 14px 32px rgba(0,0,0,.3); }
.confirm-copy { min-width: 0; flex: 1; display: flex; flex-direction: column; gap: 4px; color: #92400e; font-size: 10px; line-height: 1.45; }
.confirm-copy span { overflow-wrap: anywhere; color: var(--dash-text-soft); }
.confirm-actions { display: flex; flex: 0 0 auto; gap: 4px; }
.confirm-actions button { height: 25px; padding: 0 7px; border: 1px solid var(--dash-border); border-radius: 6px; background: #ffffff; color: var(--dash-text-soft); cursor: pointer; font-size: 10px; }
.confirm-actions button:hover, .confirm-actions button:focus-visible { outline: none; border-color: rgba(124, 92, 255, .55); color: var(--dash-text); }
.confirm-actions .confirm-allow { border-color: rgba(6, 118, 71, .35); color: #067647; }
.dashboard-browser-panel-body { min-height: 0; flex: 1; overflow-y: auto; padding: 12px; scrollbar-width: thin; scrollbar-color: rgba(137,153,189,.32) transparent; }
.browser-panel-heading { display: flex; align-items: center; justify-content: space-between; margin-bottom: 10px; color: var(--dash-text-soft); font-size: 12px; }
.browser-panel-heading-actions { display: inline-flex; align-items: center; gap: 7px; }
.browser-panel-heading button { display:inline-flex; align-items:center; gap:4px; border: 0; background: transparent; color: #5b3df5; font-size: 10px; cursor: pointer; }
.browser-panel-heading button:hover { color: #4326d9; text-decoration: underline; }
.browser-panel-empty { display: grid; min-height: 150px; place-items: center; color: var(--dash-text-muted); font-size: 11px; text-align: center; gap: 4px; }
.browser-state-art { display: block; width: min(132px, 72%); height: auto; border-radius: 14px; opacity: .92; }
.browser-inline-art { display: block; width: 44px; height: 44px; object-fit: contain; border-radius: 9px; opacity: .9; }
.env-empty-note { display: flex; align-items: center; gap: 8px; }
.browser-panel-empty.compact { min-height: 44px; }
.browser-panel-row { display: flex; width: 100%; min-height: 48px; align-items: center; gap: 8px; padding: 7px 5px; border: 0; border-bottom: 1px solid rgba(111,137,177,.1); background: transparent; color: var(--dash-text-soft); text-align: left; cursor: pointer; }
.browser-panel-row:hover, .browser-panel-row:focus-visible { background: #f7f9fd; color: var(--dash-text); outline: none; }
.browser-panel-row-copy { min-width: 0; flex: 1; display: flex; flex-direction: column; gap: 4px; }
.browser-panel-row-copy strong { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 11px; font-weight: 600; }
.browser-panel-row-copy small { overflow: hidden; color: var(--dash-text-muted); text-overflow: ellipsis; white-space: nowrap; font-size: 10px; }
/* 行内删除图标：delete.png 是生成的大图（512px），必须显式限尺寸，否则会把整行撑成一张红叉大图 */
.browser-panel-row-action { display:grid;place-items:center; flex: 0 0 auto; width: 22px; height: 22px; border: 0; background: transparent; color: var(--dash-text-muted); cursor: pointer; }
.browser-panel-row-action img { width: 14px; height: 14px; object-fit: contain; opacity: .72; }
.browser-panel-row-action:hover img { opacity: 1; }
.browser-panel-row-action.danger:hover { color: #d92d20; }
.browser-panel-row-action .ui-icon { color:var(--dash-text-muted); }
.browser-panel-row-action:hover { color: var(--dash-text); }

/* ---- 页面内查找条 ---- */
.browser-find-bar { display: flex; flex: 0 0 auto; align-items: center; gap: 6px; padding: 6px 8px; border: 1px solid var(--dash-border); border-radius: 10px; background: #fff; }
.browser-find-input { flex: 1; min-width: 0; height: 26px; padding: 0 8px; border: 1px solid rgba(111,137,177,.24); border-radius: 7px; background: #f7f9fd; color: var(--dash-text); font-size: 12px; }
.browser-find-input:focus { outline: none; border-color: rgba(109,74,255,.55); background: #fff; }
.browser-find-count { flex: 0 0 auto; min-width: 44px; text-align: right; color: var(--dash-text-muted); font-size: 11px; font-variant-numeric: tabular-nums; }
.browser-find-btn { width: 26px; height: 26px; padding: 0; border: 1px solid rgba(111,137,177,.24); border-radius: 7px; background: #fff; color: var(--dash-text-soft); font-size: 12px; line-height: 1; cursor: pointer; }
.browser-find-btn:hover:not(:disabled) { border-color: rgba(109,74,255,.5); color: var(--dash-text); }
.browser-find-btn:disabled { cursor: default; opacity: .45; }
.browser-find-btn.close { font-size: 14px; }
.browser-env-card { display: flex; min-height: 42px; flex-direction: column; justify-content: center; gap: 4px; margin-bottom: 7px; padding: 8px 9px; border: 1px solid rgba(111,137,177,.13); border-radius: 8px; background: #f7f9fd; }
.browser-env-card span, .browser-env-card small { color: var(--dash-text-muted); font-size: 10px; }
.browser-env-card strong { color: var(--dash-text-soft); font-size: 11px; }
.browser-env-card strong.state-online, .browser-env-card strong.state-ready { color: var(--dash-green); }
.browser-env-card strong.state-needs_login, .browser-env-card strong.state-partial { color: var(--dash-orange); }
.browser-env-card strong.state-error, .browser-env-card strong.state-offline { color: #ef6a7b; }
.browser-panel-note { margin-top: 12px; color: var(--dash-text-muted); font-size: 10px; line-height: 1.55; }
.env-body { padding: 0; }
.env-sec { padding: 12px 14px; border-bottom: 1px solid var(--dash-border); }
.env-h { display: flex; align-items: center; gap: 8px; margin-bottom: 9px; color: var(--dash-text-soft); font-size: 11px; font-weight: 600; letter-spacing: .3px; }
.env-action { margin-left: auto; }
.bind-row { display: flex; align-items: center; gap: 8px; }
.bind-row select, .proxy-add input, .add-line select, .add-line input, [data-test="session-sec"] input, [data-test="lock-sec"] input, [data-test="diag-sec"] input { box-sizing: border-box; border: 1px solid var(--dash-border); border-radius: 7px; background: #ffffff; color: var(--dash-text-soft); font: inherit; }
.bind-row select { width: 100%; min-height: 30px; padding: 0 8px; font-size: 10px; }
.env-note { margin-top: 7px; color: var(--dash-text-muted); font-size: 10px; line-height: 1.5; }
.env-note.ok { color: #067647; }
/* 登录检测结果的四种语体：success/warning/error 各有自己的颜色，info 沿用 muted */
.env-note.login-check-success { color: #067647; }
.env-note.login-check-warning { color: #b54708; }
.env-note.login-check-error { color: #b42318; }
.env-note.login-check-info { color: var(--dash-text-muted); }
.env-note.session-state-ready { color: #067647; }
.env-note.session-state-partial { color: #b54708; }
.env-note.session-state-error { color: #b42318; }
.env-lock-state { padding: 1px 6px; border-radius: 4px; background: #eef1f7; color: var(--dash-text-muted); font-size: 9px; font-weight: 500; }
.env-lock-state.locked { background: #fff4e5; color: #b54708; }
.profile-editor { margin: 8px 0 2px; padding: 10px; border: 1px dashed var(--dash-border); border-radius: 9px; background: #f7f9fd; }
.profile-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 7px; }
.profile-field { display: flex; min-width: 0; flex-direction: column; gap: 4px; margin-bottom: 7px; color: var(--dash-text-muted); font-size: 9px; }
.profile-field-wide { grid-column: 1 / -1; }
.profile-field input { box-sizing: border-box; width: 100%; min-height: 27px; padding: 0 7px; border: 1px solid var(--dash-border); border-radius: 6px; background: #ffffff; color: var(--dash-text-soft); font: inherit; font-size: 10px; }
.profile-field input:disabled { background: #eef1f7; color: var(--dash-text-muted); }
.profile-actions { display: flex; gap: 7px; margin-top: 2px; }
.env-note.error { color: #b42318; }
.proxy-item { display: flex; min-width: 0; align-items: center; gap: 7px; padding: 7px 0; border-top: 1px solid rgba(111,137,177,.08); }
.p-dot { width: 7px; height: 7px; flex: 0 0 7px; border-radius: 50%; background: #78849b; }.p-dot.proxy-ok { background: #20d19a; }.p-dot.proxy-error { background: #ef6a7b; }
.p-info, .v-info { min-width: 0; flex: 1; }
.row-main { overflow: hidden; color: var(--dash-text-soft); text-overflow: ellipsis; white-space: nowrap; font-size: 10px; }.row-sub { overflow: hidden; color: var(--dash-text-muted); text-overflow: ellipsis; white-space: nowrap; font-size: 9px; }
.button-icon { width:14px;height:14px;object-fit:contain;vertical-align:middle;margin-right:4px; }.mini-btn { min-height: 25px; padding: 0 8px; border: 1px solid var(--dash-border); border-radius: 6px; background: #ffffff; color: var(--dash-text-soft); cursor: pointer; font-size: 9px; white-space: nowrap; }.mini-btn:hover:not(:disabled), .mini-btn:focus-visible { border-color: rgba(145,116,255,.7); color: var(--dash-text); outline: none; }.mini-btn:disabled { cursor: not-allowed; opacity: .48; }.mini-btn.primary { border-color: #5b3df5; background: #6d4aff; color: #ffffff; }
.row-del { display:grid;place-items:center; width: 21px; height: 23px; flex: 0 0 21px; border: 0; border-radius: 5px; background: transparent; color: #78849b; cursor: pointer; font-size: 15px; }.row-del .ui-icon { color:inherit; }.row-del:hover, .row-del:focus-visible { background: rgba(217,45,32,.14); color: #d92d20; outline: none; }.row-del:disabled { cursor: default; opacity: .56; }
.proxy-add { display: flex; flex-direction: column; gap: 6px; margin-top: 9px; }.proxy-add > input, .add-line input, .add-line select { min-height: 28px; padding: 0 7px; font-size: 9px; }.add-line { display: flex; gap: 6px; }.add-line select { width: 74px; min-width: 74px; flex: 0 0 74px; }.add-line .f-host { min-width: 60px; flex: 1 1 auto; }.add-line .f-port { width: 72px; min-width: 72px; flex: 0 0 72px; }.proxy-add > .mini-btn { align-self: flex-start; margin-top: 1px; }
.verify-item { display: flex; align-items: center; gap: 7px; padding: 6px 0; }.verify-status-icon { width: 17px; height: 17px; flex: 0 0 17px; object-fit: contain; }.cf-btns { display: flex; flex-wrap: wrap; gap: 6px; }.cf-btns.wrap { gap: 6px; }.cf-btns .mini-btn { margin-top: 0; }.ck-search { width: 100%; min-height: 28px; margin-top: 7px; padding: 0 7px; font-size: 9px; }.cookie-count { margin: 5px 0; }.ck-item { padding: 5px 0; }.ck-flag { margin-left: 4px; padding: 1px 3px; border: 1px solid var(--dash-border); border-radius: 4px; color: var(--dash-text-muted); font-size: 8px; }.danger-btn { border-color: rgba(217,45,32,.35); color: #d92d20; }
.browser-panel-link { width: 100%; margin-top: 12px; padding: 8px 0; border: 0; border-radius: 6px; background: rgba(124, 92, 255, .1); color: #5b3df5; font-size: 10px; cursor: pointer; }
.browser-panel-link:hover, .browser-panel-link:focus-visible { background: rgba(124, 92, 255, .18); color: #4326d9; outline: none; }
.entry-routes-title { margin-left: 6px; } .entry-route { min-height: 42px; padding-left: 4px; }

@keyframes dashboard-browser-spin { to { transform: rotate(360deg); } }
@media (max-width: 820px) {
  .dashboard-browser-surface { padding: 12px 14px 16px; }
  .dashboard-browser-hint { display: none; }
  .dashboard-browser-store { display: none; }
  .dashboard-browser-panel { width: 244px; min-width: 244px; }
  .dashboard-browser-tab { min-width: 118px; max-width: 200px; }
}
@media (max-width: 680px) {
  .dashboard-browser-surface { gap: 8px; padding: 8px 9px 12px; }
  .dashboard-browser-tabs { min-height: 38px; gap: 4px; padding-bottom: 2px; }
  .dashboard-browser-tab { min-width: 112px; max-width: 180px; min-height: 34px; border-radius: 8px; }
  .dashboard-browser-tab-add { width: 32px; min-width: 32px; }
  .dashboard-browser-address { flex-wrap: wrap; min-height: 70px; padding: 6px; }
  .dashboard-browser-address .dashboard-browser-url { order: 2; flex-basis: 100%; }
  .dashboard-browser-body { flex-direction: column; overflow-y: auto; gap: 8px; }
  .dashboard-browser-main { min-height: min(56vh, 430px); flex: 1 1 auto; }
  .dashboard-browser-panel { width: auto; min-width: 0; min-height: 0; max-height: 42vh; flex: 0 0 auto; }
  .dashboard-browser-panel-tabs { grid-template-columns: repeat(4, minmax(0, 1fr)); position: sticky; top: 0; z-index: 2; }
  .dashboard-browser-panel-body { min-height: 0; max-height: calc(42vh - 46px); }
  .dashboard-browser-surface.picker-mode .dashboard-browser-body { width: 100%; max-width: 100%; height: auto; flex-basis: auto; }
}
@media (max-width: 420px) {
  .dashboard-browser-address { min-height: 104px; }
  .dashboard-browser-address .browser-nav-button { width: 30px; height: 30px; }
  .dashboard-browser-address .home-btn { margin-left: auto; }
  .dashboard-browser-tabs { position: relative; margin-right: -2px; }
  .dashboard-tabs-batch { position: absolute; right: 8px; top: 8px; z-index: 3; }
  .dashboard-browser-panel-tabs button { font-size: 9px; }
}


/* ============================================================================
   2026-11 统一风收敛（追加覆盖，不动任何类名与锚点）
   标签栏与地址栏是仅次于左栏的高频区域，原样式是"顶部圆角标签 + 蓝色描边"的老式浏览器皮肤，
   与新的浅色外壳不是一套语言。这里只改视觉：
     · 标签改成整块圆角药丸，选中=白底+描边+1px 上浮，未选中=透明；
     · 地址栏压到 34px，按钮 26px 见方并带 hover 底；
     · 地址输入框白底、12px 字，hint 在窄屏隐藏。
   ========================================================================== */
.dashboard-browser-tabs {
  gap: 4px;
  min-height: 38px;
  padding: 4px 6px 0;
  border-bottom: 1px solid var(--ui-border);
  background: var(--ui-surface);
}
.dashboard-browser-tab {
  min-width: 132px;
  max-width: 232px;
  height: 30px;
  align-self: center;
  padding: 0 10px;
  border: 1px solid transparent;
  border-radius: var(--r-sm);
  background: transparent;
  color: var(--ui-text-muted);
  font-size: var(--text-12);
}
.dashboard-browser-tab:hover {
  background: var(--ui-surface-sunken);
  color: var(--ui-text);
}
.dashboard-browser-tab.active {
  border-color: var(--ui-border);
  background: var(--ui-surface);
  color: var(--ui-text);
  box-shadow: var(--e1);
}
.dashboard-browser-tab.multi-selected {
  border-color: var(--brand-border);
  background: var(--brand-soft);
  color: var(--brand-text);
}
.dashboard-browser-tab.multi-selected.active {
  background: var(--ui-surface);
}
.dashboard-browser-tab-add,
.dashboard-browser-panel-toggle {
  width: 28px;
  min-width: 28px;
  height: 28px;
  border-radius: var(--r-xs);
}
.dashboard-browser-tab-add:hover,
.dashboard-browser-panel-toggle:hover {
  background: var(--ui-surface-sunken);
}
.dashboard-browser-address {
  min-height: 40px;
  gap: 4px;
  padding: 0 8px;
  border: 0;
  border-bottom: 1px solid var(--ui-border);
  border-radius: 0;
  background: var(--ui-surface);
}
.browser-nav-button {
  width: 28px;
  height: 28px;
  border-radius: var(--r-xs);
}
.browser-nav-button:hover {
  background: var(--ui-surface-sunken);
}
.dashboard-browser-url {
  height: 28px;
  margin: 0 6px;
  border-color: var(--ui-border);
  border-radius: var(--r-sm);
  background: var(--ui-surface-sunken);
}
.dashboard-browser-url:focus-within {
  border-color: var(--brand);
  background: var(--ui-surface);
  box-shadow: 0 0 0 3px var(--brand-50);
}
.dashboard-browser-url input {
  font-size: var(--text-12);
  color: var(--ui-text);
}
.dashboard-browser-hint {
  padding-right: 4px;
  font-size: var(--text-11);
}
@media (max-width: 1280px) {
  .dashboard-browser-hint {
    display: none;
  }
}

/* ================= Chrome 外壳（2026-11-29 P0） ================= */
.chrome-shell {
  padding: 0;
  gap: 0;
  background: #ffffff;
  color: #202124;
}
.chrome-tabstrip {
  flex: 0 0 auto;
  height: 40px;
  display: flex;
  align-items: flex-end;
  padding: 8px 150px 0 8px;
  background: #dee1e6;
  user-select: none;
  -webkit-app-region: drag;
}
.chrome-tabstrip button,
.chrome-tabstrip input,
.chrome-tabstrip .chrome-store-menu {
  -webkit-app-region: no-drag;
}
.chrome-store-chip-wrap { position: relative; flex: 0 0 auto; }
.chrome-store-chip {
  height: 26px;
  margin: 0 6px 3px 2px;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 0 8px;
  border: 0;
  border-radius: 7px;
  background: rgba(255, 255, 255, .55);
  color: #3c4043;
  font: inherit;
  font-size: 11px;
  cursor: pointer;
  white-space: nowrap;
}
.chrome-store-chip:hover { background: rgba(255, 255, 255, .92); }
.chrome-store-dot {
  width: 17px; height: 17px; border-radius: 5px;
  display: grid; place-items: center;
  color: #fff; font-size: 9px; font-weight: 700; flex: 0 0 auto;
}
.chrome-store-dot.sm { width: 26px; height: 26px; border-radius: 7px; font-size: 10px; }
.chrome-store-name { max-width: 150px; overflow: hidden; text-overflow: ellipsis; }
.chrome-store-plat { color: #5f6368; font-size: 10px; }
.chrome-store-menu {
  position: absolute;
  top: 30px; left: 0; z-index: 80;
  width: 296px;
  padding: 6px;
  border: 1px solid #dadce0;
  border-radius: 10px;
  background: #fff;
  box-shadow: 0 16px 40px -14px rgba(32, 38, 50, .45);
}
.chrome-menu-label { padding: 6px 9px 5px; color: #5f6368; font-size: 10px; }
.chrome-store-option {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 8px 9px;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: #202124;
  font: inherit;
  font-size: 11.5px;
  text-align: left;
  cursor: pointer;
}
.chrome-store-option:hover { background: rgba(60, 64, 67, .08); }
.chrome-store-option.on { background: rgba(109, 74, 255, .10); }
.chrome-store-option-copy { min-width: 0; flex: 1; }
.chrome-store-option-copy b { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 11.5px; font-weight: 600; }
.chrome-store-option-copy small { display: block; margin-top: 2px; color: #5f6368; font-size: 9.5px; }
.chrome-store-check { color: #6d4aff; }
.store-unread-badge {
  display: inline-flex; height: 16px; min-width: 16px; align-items: center; justify-content: center;
  margin-left: auto; padding: 0 5px; border-radius: 8px; background: #d93025; color: #fff;
  font-size: 9px; font-weight: 600; line-height: 16px;
}
.chrome-store-menu-sep { height: 1px; margin: 5px 4px; background: #e8eaed; }
.chrome-store-menu-link {
  width: 100%;
  padding: 7px 9px;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: #6d4aff;
  font: inherit;
  font-size: 10.5px;
  text-align: left;
  cursor: pointer;
}
.chrome-store-menu-link:hover { background: rgba(109, 74, 255, .08); }

.chrome-tabs {
  min-width: 0;
  flex: 1 1 auto;
  display: flex;
  align-items: flex-end;
  gap: 2px;
  overflow: visible;
}
.chrome-tab-scroll {
  min-width: 0;
  flex: 1 1 auto;
  display: flex;
  align-items: flex-end;
  overflow-x: auto;
  overflow-y: hidden;
  scrollbar-width: none;
}
.chrome-tab-scroll::-webkit-scrollbar { display: none; }
.chrome-tab-actions { position: relative; display: flex; align-items: center; flex: 0 0 auto; min-width: 0; }
.chrome-tab-list-wrap { position: relative; display: flex; align-items: center; }
.chrome-tab-list-btn { width: 26px; min-width: 26px; margin-left: 0; }
.chrome-tab-list {
  position: absolute;
  top: 32px;
  right: 0;
  z-index: 120;
  width: 310px;
  max-height: 380px;
  overflow-y: auto;
  padding: 6px;
  border: 1px solid #dadce0;
  border-radius: 10px;
  background: #ffffff;
  box-shadow: 0 16px 40px -14px rgba(32, 38, 50, .45);
}
.chrome-tab-list-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 6px 9px 4px;
  color: #202124;
  font-size: 11px;
}
.chrome-tab-list-head span { color: #5f6368; font-size: 10px; }
.chrome-tab-list-search {
  width: 100%;
  height: 30px;
  margin: 4px 0 5px;
  padding: 0 9px;
  border: 1px solid #dadce0;
  border-radius: 7px;
  background: #f8f9fa;
  color: #202124;
  font: inherit;
  font-size: 11px;
  outline: none;
}
.chrome-tab-list-search:focus { border-color: #8b5cf6; background: #fff; }
.chrome-tab-list-section { padding: 6px 9px 3px; color: #5f6368; font-size: 10px; }
.chrome-tab-list-row {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 8px;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: #202124;
  font: inherit;
  text-align: left;
  cursor: pointer;
}
.chrome-tab-list-row:hover { background: rgba(60, 64, 67, .08); }
.chrome-tab-list-row.active { background: rgba(109, 74, 255, .10); }
.chrome-tab-list-copy { min-width: 0; flex: 1; display: flex; flex-direction: column; gap: 1px; }
.chrome-tab-list-copy b { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 11.5px; font-weight: 500; }
.chrome-tab-list-copy small { overflow: hidden; color: #5f6368; font-size: 9.5px; text-overflow: ellipsis; white-space: nowrap; }
.chrome-tab-list-close { width: 20px; height: 20px; flex: 0 0 auto; display: grid; place-items: center; border-radius: 50%; color: #5f6368; opacity: 0; }
.chrome-tab-list-row:hover .chrome-tab-list-close { opacity: 1; }
.chrome-tab-list-close:hover { background: rgba(60, 64, 67, .12); color: #202124; }
.chrome-tab-list-empty { padding: 14px 10px; color: #5f6368; font-size: 11px; text-align: center; }
.chrome-tab {
  position: relative;
  height: 32px;
  min-width: 54px;
  max-width: 236px;
  flex: 0 1 210px;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 0 8px 0 11px;
  border: 0;
  border-radius: 9px 9px 0 0;
  background: transparent;
  color: #5f6368;
  font: inherit;
  font-size: 12px;
  cursor: default;
  overflow: hidden;
}
.chrome-tab::after {
  content: "";
  position: absolute;
  right: 0; top: 9px; bottom: 9px;
  width: 1px;
  background: rgba(0, 0, 0, .12);
}
.chrome-tab:hover { background: rgba(255, 255, 255, .48); }
.chrome-tab.active { background: #ffffff; color: #202124; z-index: 2; }
.chrome-tab.active::after, .chrome-tab:hover::after, .chrome-tab.active + .chrome-tab::after { display: none; }
.chrome-tab .browser-tab-title { min-width: 0; flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; text-align: left; }
.chrome-tab .browser-tab-close { width: 17px; height: 17px; flex: 0 0 auto; display: grid; place-items: center; border-radius: 50%; color: #5f6368; opacity: 0; }
.chrome-tab:hover .browser-tab-close, .chrome-tab.active .browser-tab-close { opacity: 1; }
.chrome-tab .browser-tab-close:hover { background: rgba(60, 64, 67, .12); color: #202124; }
/* 固定标签按 Chrome 的窄标签处理：只留站点图标，关闭走右键/中键，避免误关。 */
.chrome-tab.pinned {
  flex: 0 0 42px;
  width: 42px;
  min-width: 42px;
  max-width: 42px;
  padding: 0 6px;
  justify-content: center;
  gap: 4px;
}
.chrome-tab.pinned .browser-tab-title,
.chrome-tab.pinned .browser-tab-pin,
.chrome-tab.pinned .browser-tab-close { display: none; }
.chrome-tab-favicon {
  width: 16px; height: 16px; flex: 0 0 auto;
  display: grid; place-items: center;
  border-radius: 4px;
  color: #fff; font-size: 9px; font-weight: 700;
}
.chrome-tab-favicon.shopilot { background: linear-gradient(145deg, #7c5cff, #4a2bd8); font-size: 8px; }
.chrome-tab-add {
  width: 28px; height: 28px; margin: 0 4px 1px 2px; flex: 0 0 auto;
  display: grid; place-items: center;
  border: 0; border-radius: 50%;
  background: transparent; color: #3c4043; cursor: pointer;
}
.chrome-tab-add:hover { background: rgba(60, 64, 67, .10); }

.chrome-toolbar {
  flex: 0 0 auto;
  height: 48px;
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 0 8px;
  background: #ffffff;
  border-bottom: 1px solid #e8eaed;
  position: relative;
}
.chrome-icon-btn {
  position: relative;
  width: 32px; height: 32px; flex: 0 0 auto;
  display: grid; place-items: center;
  border: 0; border-radius: 50%;
  background: transparent; color: #3c4043;
  cursor: pointer;
}
.chrome-icon-btn:hover { background: rgba(60, 64, 67, .08); }
.chrome-icon-btn:disabled { color: #80868b; opacity: .45; }
.chrome-icon-btn.on { color: #6d4aff; }
.chrome-icon-btn.star.on { color: #6d4aff; }
.chrome-omnibox {
  height: 34px;
  flex: 1;
  min-width: 160px;
  margin: 0;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 0 5px 0 10px;
  border: 1px solid transparent;
  border-radius: 18px;
  background: #f1f3f4;
  color: #202124;
}
.chrome-omnibox-wrap { position: relative; flex: 1; min-width: 160px; margin: 0 6px; display: flex; }
.chrome-suggestions {
  position: absolute;
  top: 38px; left: 0; right: 0; z-index: 75;
  max-height: 380px;
  overflow: auto;
  padding: 6px;
  border: 1px solid #dadce0;
  border-radius: 10px;
  background: #fff;
  box-shadow: 0 16px 40px -14px rgba(32, 38, 50, .45);
}
.chrome-suggestion {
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
.chrome-suggestion:hover { background: rgba(60, 64, 67, .08); }
.cs-icon {
  width: 24px; height: 24px; flex: 0 0 auto;
  display: grid; place-items: center;
  border-radius: 7px;
  color: #fff; font-size: 9px; font-weight: 700;
}
.cs-copy { min-width: 0; flex: 1; display: flex; flex-direction: column; gap: 2px; }
.cs-copy b { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 12px; font-weight: 500; }
.cs-copy small { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: #5f6368; font-size: 10px; }
.cs-kind { flex: 0 0 auto; color: #80868b; font-size: 9.5px; }
.chrome-ai-panel {
  width: 380px;
  flex: 0 0 auto;
  min-height: 0;
  display: flex;
  border-left: 1px solid #dadce0;
  background: #fff;
}
.chrome-ai-panel > * { flex: 1; min-width: 0; }
@media (max-width: 1280px) { .chrome-ai-panel { width: 340px; } }
.chrome-omnibox:focus-within { background: #fff; border-color: #6d4aff; box-shadow: 0 0 0 3px rgba(109, 74, 255, .10); }
.chrome-site-chip { display: flex; align-items: center; gap: 6px; flex: 0 0 auto; padding: 0; border: 0; border-radius: 5px; background: transparent; color: #5f6368; font: inherit; cursor: pointer; }
.chrome-site-chip:hover { background: rgba(60, 64, 67, .08); }
.chrome-site-popover {
  position: absolute;
  top: 38px;
  left: 0;
  z-index: 90;
  width: 336px;
  max-height: min(74vh, 580px);
  overflow-y: auto;
  padding: 12px;
  border: 1px solid #dadce0;
  border-radius: 10px;
  background: #fff;
  box-shadow: 0 16px 40px -14px rgba(32, 38, 50, .45);
}
.csp-head { display: flex; align-items: center; gap: 9px; }
.csp-copy { min-width: 0; flex: 1; display: flex; flex-direction: column; gap: 2px; }
.csp-copy b { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: #202124; font-size: 12.5px; }
.csp-copy small { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: #5f6368; font-size: 10.5px; }
.csp-secure { display: inline-flex; align-items: center; gap: 3px; flex: 0 0 auto; white-space: nowrap; color: #188038; font-size: 10px; }
.csp-grid { margin: 10px 0; padding: 9px 0; border-top: 1px solid #e8eaed; border-bottom: 1px solid #e8eaed; display: grid; grid-template-columns: 72px minmax(0, 1fr); gap: 6px 10px; font-size: 11px; }
.csp-grid dt { color: #5f6368; }
.csp-grid dd { min-width: 0; margin: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: #202124; }
.csp-actions { display: flex; flex-wrap: wrap; gap: 6px; }
.csp-action { height: 28px; padding: 0 10px; border: 1px solid #dadce0; border-radius: 6px; background: #fff; color: #3c4043; font: inherit; font-size: 11px; cursor: pointer; }
.csp-action:hover { background: rgba(60, 64, 67, .06); }
/* 站点安全：连接协议徽标（绿=加密 / 黄=明文 / 灰=不适用） */
.csp-conn { display: flex; align-items: center; gap: 8px; margin-top: 10px; padding: 8px 9px; border-radius: 7px; background: #f1f3f4; color: #5f6368; }
.csp-conn.secure { background: #e6f4ea; color: #188038; }
.csp-conn.insecure { background: #fef7e0; color: #a8610b; }
.csp-conn-copy { min-width: 0; flex: 1; display: flex; flex-direction: column; gap: 1px; }
.csp-conn-copy b { font-size: 11.5px; font-weight: 600; }
.csp-conn-copy small { color: #5f6368; font-size: 10.5px; line-height: 1.45; }
.csp-conn-host { flex: 0 0 auto; max-width: 112px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: #5f6368; font-size: 10.5px; }
.csp-sec { margin-top: 11px; }
.csp-sec-head { display: flex; align-items: center; gap: 6px; margin-bottom: 5px; color: #202124; font-size: 11.5px; font-weight: 600; }
.csp-sec-count { color: #5f6368; font-weight: 400; font-size: 10.5px; }
.csp-sec-empty { color: #5f6368; font-size: 10.5px; line-height: 1.5; }
.csp-perm-list { margin: 0; padding: 0; list-style: none; display: flex; flex-direction: column; gap: 3px; }
.csp-perm { display: flex; align-items: center; gap: 6px; font-size: 11px; }
.csp-perm-name { min-width: 0; flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: #202124; }
.csp-perm-badge { flex: 0 0 auto; padding: 1px 6px; border-radius: 9px; font-size: 10px; }
.csp-perm-badge.allow { background: #e6f4ea; color: #188038; }
.csp-perm-badge.block { background: #fce8e6; color: #c5221f; }
.csp-perm-remove { flex: 0 0 auto; padding: 0 2px; border: 0; background: transparent; color: #5f6368; font: inherit; font-size: 10.5px; cursor: pointer; }
.csp-perm-remove:hover { color: #c5221f; text-decoration: underline; }
.csp-sec-note { margin-top: 4px; color: #5f6368; font-size: 10.5px; line-height: 1.5; }
.csp-sec-note.warn { color: #a8610b; }
.csp-sec-btns { display: flex; flex-wrap: wrap; gap: 6px; }
.csp-link { padding: 0 2px; border: 0; background: transparent; color: #1a73e8; font: inherit; font-size: 10.5px; cursor: pointer; }
.csp-link:hover { text-decoration: underline; }
.csp-action.danger { border-color: #f3b3ae; color: #c5221f; }
.csp-action.danger:hover { background: #fce8e6; }
.csp-action:disabled { opacity: .6; cursor: not-allowed; }
.chrome-count-badge {
  position: absolute;
  top: 3px;
  right: 3px;
  min-width: 13px;
  height: 13px;
  padding: 0 3px;
  display: grid;
  place-items: center;
  border-radius: 7px;
  background: #6d4aff;
  color: #fff;
  font-size: 8px;
  font-weight: 700;
  pointer-events: none;
}
.chrome-download-wrap { position: relative; display: flex; align-items: center; }
.chrome-download-bubble {
  position: absolute;
  top: 38px;
  right: -8px;
  z-index: 95;
  width: 392px;
  max-height: min(560px, calc(100vh - 140px));
  display: flex;
  flex-direction: column;
  border: 1px solid #dadce0;
  border-radius: 12px;
  background: #fff;
  box-shadow: 0 20px 48px -16px rgba(32, 38, 50, .45);
  overflow: hidden;
}
.chrome-download-bubble::before {
  content: '';
  position: absolute;
  top: -6px;
  right: 18px;
  width: 10px;
  height: 10px;
  background: #fff;
  border-left: 1px solid #dadce0;
  border-top: 1px solid #dadce0;
  transform: rotate(45deg);
}
.cdb-head { display: flex; align-items: center; justify-content: space-between; padding: 10px 14px; border-bottom: 1px solid #e8eaed; }
.cdb-head strong { color: #202124; font-size: 13px; }
.cdb-refresh { width: 26px; height: 26px; display: grid; place-items: center; border: 0; border-radius: 50%; background: transparent; color: #5f6368; cursor: pointer; }
.cdb-refresh:hover { background: rgba(60, 64, 67, .08); }
.cdb-empty { display: flex; flex-direction: column; align-items: center; gap: 6px; padding: 36px 16px; color: #5f6368; font-size: 12px; }
.cdb-empty small { color: #80868b; font-size: 10.5px; }
.cdb-list { overflow: auto; padding: 4px 0; }
.cdb-item { display: flex; align-items: center; gap: 9px; padding: 8px 10px; }
.cdb-item:hover { background: #f8f9fa; }
.cdb-file-icon { width: 30px; height: 30px; flex: 0 0 auto; display: grid; place-items: center; border-radius: 8px; background: #eef2ff; color: #5f6368; }
.cdb-main { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 5px; padding: 0; border: 0; background: transparent; color: inherit; font: inherit; text-align: left; cursor: pointer; }
.cdb-copy { min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.cdb-copy strong { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: #202124; font-size: 12px; }
.cdb-copy small { color: #5f6368; font-size: 10.5px; }
.cdb-progress { height: 3px; border-radius: 2px; background: #e8eaed; overflow: hidden; }
.cdb-progress span { display: block; height: 100%; background: #1a73e8; transition: width .18s linear; }
.cdb-progress.indeterminate span { width: 35% !important; animation: cdb-indeterminate 1.2s infinite ease-in-out; }
@keyframes cdb-indeterminate {
  0% { transform: translateX(-120%); }
  100% { transform: translateX(320%); }
}
.cdb-actions { display: flex; align-items: center; gap: 2px; flex: 0 0 auto; }
.cdb-action { height: 26px; padding: 0 7px; border: 0; border-radius: 6px; background: transparent; color: #5f6368; font: inherit; font-size: 10.5px; cursor: pointer; white-space: nowrap; }
.cdb-action:hover:not(:disabled) { background: rgba(60, 64, 67, .08); }
.cdb-action.danger:hover:not(:disabled) { background: #fce8e6; color: #d93025; }
.cdb-action:disabled { opacity: .5; cursor: default; }
.cdb-icon-action { width: 28px; height: 28px; display: grid; place-items: center; border: 0; border-radius: 50%; background: transparent; color: #5f6368; cursor: pointer; }
.cdb-icon-action:hover { background: rgba(60, 64, 67, .08); }
.cdb-foot { padding: 7px 10px; border-top: 1px solid #e8eaed; }
.cdb-foot button { width: 100%; height: 30px; display: flex; align-items: center; justify-content: center; gap: 6px; border: 0; border-radius: 7px; background: transparent; color: #1a73e8; font: inherit; font-size: 11.5px; cursor: pointer; }
.cdb-foot button:hover { background: #e8f0fe; }
.chrome-site-dot {
  width: 17px; height: 17px; border-radius: 5px;
  display: grid; place-items: center;
  color: #fff; font-size: 9px; font-weight: 700;
}
.chrome-omnibox input {
  min-width: 0; flex: 1;
  border: 0; outline: 0; background: transparent;
  color: #202124; font-size: 13px;
}
.chrome-omnibox .chrome-icon-btn { width: 26px; height: 26px; margin-left: auto; }
.chrome-toolbar-actions { display: flex; align-items: center; gap: 2px; flex: 0 0 auto; }
.chrome-bookmarks {
  flex: 0 0 auto;
  height: 30px;
  display: flex;
  align-items: center;
  gap: 1px;
  padding: 0 8px;
  border-bottom: 1px solid #e8eaed;
  background: #fff;
  /* 溢出菜单要能盖住下方页面；横向仍靠条目收缩与省略号控制 */
  overflow: visible;
}
.chrome-bookmark {
  height: 24px;
  min-width: 0;
  flex: 0 1 auto;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 0 8px;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: #3c4043;
  font: inherit;
  font-size: 12px;
  white-space: nowrap;
  cursor: pointer;
}
.chrome-bookmark:hover { background: rgba(60, 64, 67, .08); }
.chrome-bookmark > span:last-child { min-width: 0; flex: 0 1 auto; max-width: 150px; overflow: hidden; text-overflow: ellipsis; }
.chrome-bookmark-dot { width: 7px; height: 7px; border-radius: 2px; flex: 0 0 auto; }
.chrome-bookmark-spacer { flex: 1 1 auto; }
.chrome-bookmark-empty { padding: 0 8px; color: #80868b; font-size: 12px; }
.chrome-bookmark-overflow { position: relative; flex: 0 0 auto; }
.chrome-bookmark-more,
.chrome-bookmark-manage {
  height: 24px;
  padding: 0 8px;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: #5f6368;
  font: inherit;
  font-size: 12px;
  cursor: pointer;
  white-space: nowrap;
}
.chrome-bookmark-more { min-width: 26px; font-size: 14px; line-height: 1; }
.chrome-bookmark-more:hover,
.chrome-bookmark-manage:hover { background: rgba(60, 64, 67, .08); }
.chrome-bookmarks-menu {
  position: absolute;
  top: 26px;
  right: 0;
  z-index: 80;
  width: 248px;
  max-height: 320px;
  overflow: auto;
  padding: 5px;
  border: 1px solid #dadce0;
  border-radius: 9px;
  background: #fff;
  box-shadow: 0 16px 40px -14px rgba(32, 38, 50, .45);
}
.chrome-bookmark-context {
  position: fixed;
  z-index: 300;
  min-width: 168px;
  padding: 5px;
  border: 1px solid #dadce0;
  border-radius: 9px;
  background: #fff;
  box-shadow: 0 16px 40px -14px rgba(32, 38, 50, .45);
}
.chrome-bookmark-context .chrome-menu-item,
.chrome-bookmarks-menu .chrome-menu-item {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 7px 9px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: #202124;
  font: inherit;
  font-size: 11.5px;
  text-align: left;
  cursor: pointer;
}
.chrome-bookmark-context .chrome-menu-item:hover,
.chrome-bookmarks-menu .chrome-menu-item:hover { background: rgba(60, 64, 67, .08); }
.chrome-shell .dashboard-browser-body { flex: 1; gap: 0; background: #fff; }
.chrome-shell .dashboard-browser-main { position: relative; }
.chrome-shell .dashboard-browser-viewport { border: 0; border-radius: 0; box-shadow: none; }
.chrome-app-host { position: absolute; inset: 0; overflow: auto; background: #fff; }
.chrome-shell .dashboard-browser-panel { border-radius: 0; }
.chrome-shell .panel-rail { display: none; }
</style>


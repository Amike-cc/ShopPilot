# ShopPilot · Chrome 布局改版方案（2026-11-29）

> 目标：把应用外壳改成 Google Chrome 的布局语言（顶部标签栏 + 地址栏工具栏 + 书签栏 + 内容区），同时保留 ShopPilot 的核心资产：多店铺、每店独立会话、AI 工具与任务/采集能力。
> 预览：[preview.html](preview.html)（可交互）· 截图：`chrome-layout-store.png` / `chrome-layout-overview.png` / `chrome-layout-newtab.png` / `chrome-layout-panel.png` / `chrome-layout-dark.png` / `chrome-layout-with-rail.png`（可选带轨道版本）

---

## 一、定稿方案：纯 Chrome 顶栏 + 内部页签

一句话：**完全采用 Chrome 的外壳，多店铺通过「标签组 chip + 头像菜单」切换，应用页作为 `shopilot://` 内部页签。**

```
┌──────────────────────────────────────────────────────────────────────────────┐
│ [● 柚子货架·抖店 ▾] [抖店首页] [商品管理 ×] [订单管理] [售后] [SP 经营总览] [+]  ─ □ ✕ │ 40px 标签栏
├──────────────────────────────────────────────────────────────────────────────┤
│ ← → ⟳ ⌂   [抖 🔒 fxg.jinritemai.com/ffa/g/list        ☆]  ✦ ⤓ 🔔 ▦ (柚) │ 48px 工具栏
├──────────────────────────────────────────────────────────────────────────────┤
│ 📁店铺 │ 抖店首页 │ 商品管理 │ 订单管理 │ 罗盘 │ 发票中心 │ AI助手 │ 素材库     │ 30px 书签栏
├──────────────────────────────────────────────────────────────────────────────┤
│                         店铺页面（webview） / shopilot:// 内部页               │
└──────────────────────────────────────────────────────────────────────────────┘
```

### 0. 已确认的三个方向

- **店铺切换**：纯 Chrome，无左侧轨道；标签栏最左侧用 Chrome 标签组 chip 显示当前店铺，点开是店铺菜单（切换 / 管理 / 添加）。
- **应用页**：经营总览、数据分析、发票、涉税、AI 工具、商城、设置都是内部页签，地址栏显示 `shopilot://xxx`。
- **主题**：浅色默认；深色作为可切换外壳主题，第三方店铺页面保持自身配色。

### 1. 布局规格

| 区域 | 尺寸 | 说明 |
|---|---|---|
| 标签栏 | 40px | 顶部拖拽区；活动标签白色、圆角 9px；最左侧为店铺标签组 chip；右侧 138px 给原生窗口按钮（WCO overlay 高度由 38 改 40） |
| 工具栏 | 48px | 后退/前进/刷新/首页 + 地址栏 + 收藏 + AI/下载/通知/应用/头像 |
| 书签栏 | 30px | Chrome 书签栏行为；`Ctrl+Shift+B` 显隐；溢出 `»` 菜单 |
| 内容区 | 自适应 | 店铺页 = webview；内部页 = `shopilot://…` 的应用页 |
| AI 侧面板 | 380px | Chrome side panel 行为：从右推开内容；宽度 <1180 时覆盖 |

### 2. 色彩与质感

- **浅色（默认）**：标签栏 `#dee1e6`、工具栏/书签栏 `#fff`、内容 `#fff`、边框 `#dadce0`、正文 `#202124`、次要 `#5f6368`。
- **强调色沿用品牌紫 `#6d4aff`**（活动标签下划线、当前店铺、AI、焦点环），不做成蓝色 Chrome 克隆。
- **深色**：Chrome Dark 的 `#202124 / #292a2d / #35363a`；店铺页面（第三方站点）保持自身配色。
- 圆角、间距、字号（12–13px）全部按 Chrome 的密度，去掉现在大面积渐变与重阴影。

### 3. 信息架构映射

| 现在 | 改版后 | 说明 |
|---|---|---|
| 左侧栏 10 个导航项 | **内部页签** + 新标签页快捷入口 + 工具栏「应用」菜单 | 经营总览/数据/发票/涉税/商城/设置 都是 `shopilot://xxx` 页签；AI 工具也在其中 |
| 左侧栏店铺列表 | **标签组 chip + 头像菜单** | 标签栏最左显示「店铺 · 平台」chip，点开切换/管理/添加；头像菜单再给一份最近店铺入口（可选形态：62px 轨道，见 `chrome-layout-with-rail.png`） |
| 顶部 appbar（面包屑/工作区/搜索/时钟/通知） | 合并进 Chrome 工具栏 | 工作区切换（工作台/电商客服）放头像菜单；时钟移除或放头像菜单；通知=铃铛 |
| 浏览器标签栏（仅当前店铺） | 全局标签栏 | 同时承载店铺页签与应用页签；同一店铺用颜色点/分组标识 |
| 地址栏 | Chrome omnibox | 网址/搜索/店铺/功能统一入口；站点图标=平台图标 + 锁；星标收藏 |
| 右侧收藏/下载/环境面板 | 书签栏 + 下载气泡 + 头像菜单 | 环境/指纹/代理信息进「站点信息」弹层（点锁图标） |
| 通知中心 | 铃铛弹出面板 | 复用现有 `notification-center` |
| AI 抽屉/悬浮球 | 工具栏 ✦ + 右侧 AI 侧面板 | 复用 `AgentDrawer`，作为 Chrome side panel 的「AI 助手」 |
| 命令面板 Ctrl+K | omnibox 聚焦 + 建议列表 | 输入即搜索店铺/功能/历史；URL 直接导航 |

### 4. 关键交互

- **标签**：点击切换、中键关闭、拖拽排序、固定、右键菜单（关闭其他/右侧/恢复）；标题截断 + 悬浮完整标题；加载中转圈。
- **新标签页**：Chrome 风格；常用店铺、工作台快捷入口、最近关闭；地址栏可直接搜。
- **omnibox**：输入 URL → 当前标签导航；输入关键词 → 建议（店铺/功能/历史/搜索）；`Ctrl+K` 聚焦；`Esc` 还原。
- **店铺切换**：点标签栏最左的店铺 chip → 菜单切换店铺（当前店铺打勾）；切店后标签栏只显示该店铺的页签；头像菜单保留「最近店铺 / 管理店铺 / 添加店铺」。
- **应用页签**：地址栏显示 `shopilot://overview`，左侧站点图标换成 ShopPilot 标记；不显示收藏星。
- **侧面板**：✦ 打开/关闭；宽度可拖（未来）；`Esc` 关闭；AI 输入框支持现有快捷场景。
- **窗口控制**：原生 `titleBarOverlay` 保留，高度 40；颜色随浅/深主题切换；标签栏空白处 `-webkit-app-region: drag`，按钮/标签 `no-drag`。
- **快捷键**：`Ctrl+T/W/Shift+T/L/K/F`、`Alt+←/→`、`Ctrl+Shift+B`（书签栏）、`Ctrl+Shift+E`（店铺轨道）。

### 5. 技术落点（现有代码）

- `DashboardView.vue`：拆出 `ChromeTabStrip`、`ChromeToolbar`、`BookmarksBar`、`StoreRail`；`DashboardBrowserSurface.vue` 只保留 webview 宿主与查找条。
- 标签模型：统一 `BrowserTab` 与 `AppTab`（`kind: 'web' | 'app'`）；现有 `use-browser-tabs`/`ws.displayedTabs` 扩展；应用页签映射 `activePage`，不落库。
- 地址栏：复用 `browser-address.ts`；增加 suggestion provider（店铺/功能/历史）。
- Webview：DOM 顺序保持不变（移动即销毁 guest），新外壳只改布局，不改 `openWebviews` 顺序；`browser:setViewport` 由现有 ResizeObserver 自动适配新高度。
- WCO：`main/index.ts` 的 `TITLEBAR_OVERLAY_HEIGHT` 38→40；`windowChrome.setTitlebarOverlay` 的颜色改为标签栏色。
- 侧面板：复用 `AgentDrawer`，`embedded` 模式放进右栏；`Ctrl+Shift+B` 与现有右栏开关语义合并。
- 测试：保留现有 `data-test`（`nav-*`、`store-card`、`browser-tab-*`、`browser-url-input`），新增 `chrome-tab-*`、`omnibox`、`bookmarks-bar`、`side-panel`；验收脚本补布局截图与关键路径。

---

## 二、实施分期（建议）

| 阶段 | 内容 | 预估 |
|---|---|---|
| P0 | 设计令牌 + 外壳骨架（标签栏/工具栏/书签栏/店铺 chip/WCO 40px），所有页面先套新壳 | 1.5 天 |
| P1 | 标签模型：店铺页签 + 应用页签 + 固定/拖拽/关闭/恢复；地址栏与页签联动 | 2 天 |
| P2 | 新标签页 + omnibox 建议（店铺/功能/历史/搜索） | 1.5 天 |
| P3 | 书签栏 + 下载气泡 + 通知面板 + 头像菜单 + 站点信息弹层 | 1.5 天 |
| P4 | AI 侧面板（复用 AgentDrawer）+ 客服/工作区入口收敛 | 1 天 |
| P5 | 店铺 chip 菜单（切换/管理/添加）、响应式 1200/1280、深色主题 | 1.5 天 |
| P6 | 验收：现有 60+ 验收选择器兼容、关键套件回归、三档截图 | 1.5 天 |

> 总计约 10.5 个开发日。可先做 P0+P1 出可用版本，再逐步替换其余区域。

## 三、风险与对策

1. **webview 卸载/重排**：标签栏从 `DashboardBrowserSurface` 上移到 `DashboardView`，但 webview 元素必须仍按稳定顺序渲染；只移动外壳 DOM，不动 `openWebviews` 的顺序。
2. **WCO 遮挡**：标签栏右上 138px 必须留空；`titleBarOverlay` 高度与颜色要和标签栏一致，否则会出现一条色带。
3. **多店铺标签**：第一阶段只展示当前店铺的页签 + 店铺 chip 切换（与现状一致）；第二阶段再上「按店铺分组的标签组」（Chrome tab groups），避免一次性改标签数据模型。
4. **现有验收选择器**：`nav-*`、`store-card` 等别名保留一个版本，验收脚本逐步迁移，避免 60+ 套件同时红。
5. **深色下第三方页面**：只给外壳做深色，店铺页面保持站点自身配色（Chrome 的真实行为），不做全局反色。
6. **信息密度**：Chrome 的 12px 密度比现在更紧；表格/表单需要单独 review，避免「看起来像浏览器但业务页难用」。

## 四、已确认与下一步

已确认：

1. **店铺切换**：纯 Chrome，无左侧轨道；标签栏最左用店铺标签组 chip（含切换/管理/添加）。
2. **应用页**：作为 `shopilot://` 内部页签（预览中的「经营总览」）。
3. **默认主题**：浅色；深色作为可切换外壳主题。

下一步（待你点头后开始）：

- 先落 **P0 + P1**：Chrome 外壳 + 店铺页签/应用页签 + 店铺 chip 切换，保持现有 webview 与验收选择器可用；
- 每完成一阶段用真实应用截图 + 关键路径真机操作给你验收；
- P2 之后再替换新标签页、omnibox 建议、书签栏与 AI 侧面板。

---

## 五、实施进度（2026-11-29 / 2026-11-30）

**P0–P3 已落地并真机验证：**

- `DashboardBrowserSurface.vue` 现在是 Chrome 外壳：40px 标签栏（店铺 chip + 店铺页签 + 应用页签 + 新标签页）、48px 工具栏（导航/omnibox/下载/应用/AI/搜索/通知/头像/侧栏开关）、30px 书签栏。
- `DashboardView.vue` 移除左栏与旧 appbar；应用页签状态、`openNewTab`、`closeAppTab`、店铺 chip 切店、地址栏从应用页跳回浏览器均已接通。
- 新增 `NewTabPage.vue`：常用店铺 + 工作台入口 + 最近关闭。
- **omnibox 联想**：网址/搜索、店铺、收藏、应用页；`Esc` 收起，回车执行。
- **书签栏完整交互**：星标收藏、`»` 溢出菜单、右键删除/管理、`Ctrl+Shift+B` 显隐并持久化。
- **AI 侧面板**：380px、复用 `AgentDrawer`、与右侧店铺面板互斥、不新增应用页签。
- **站点信息弹层**：会话分区/登录态/代理出口，入口跳到环境、店铺管理、站点安全。
- **下载入口**：工具栏按钮 + 进行中数量角标，打开/收起下载面板。
- 设置页签未保存保护、AI 生成中禁止离开、标签保活等原有护栏保留；应用页切换不再卸载 webview（`v-show` 隐藏 viewport）。
- WCO overlay：高度 38→40，底色 `#dee1e6` 与标签栏一致。
- 旧验收选择器（`nav-*`、`settings-open-btn`、`store-card`、`store-name`）保留一个版本；关键套件通过：chrome-shell 17/17、tabs-batch-close 43/43、customer-service-switch、ai-config 25/25、ai-tool-settings 13/13、chat-image 29/29、product-main 30/30、asset-library 13/13、browser-tools 34/34、store-management 25/25、core-fixes 18/18。
- 真机截图：`live-overview.png` / `live-store.png` / `live-store-menu.png` / `live-newtab.png` / `live-apps-menu.png` / `live-bookmarks.png` / `live-omnibox-suggestions.png` / `live-site-info.png` / `live-ai-panel.png` / `live-settings.png` / `live-1200.png` / `live-1280.png`（由 `tools/design/capture-live-chrome.mjs` 生成）。
- **窄窗（1200 / 1280）已验证**：无横向溢出；工具栏按钮、书签栏 `»` 与管理入口完整；AI 面板在 ≤1280 时收窄到 340px。验收项见 `chrome-shell-cdp-verify.js` 第 12 节。

**尚未做 / 明确延后：**

- 深色外壳主题切换（当前浅色默认；第三方店铺页面始终保留自身配色）。
- 跨类型标签（店铺页 / 应用页）拖拽排序、按店铺的 Chrome tab group 颜色分组。
- 下载气泡改为工具栏内浮层（当前复用右侧下载面板）。
- 旧 `m1` / `m3` / `sec` 套件针对已移除的左侧栏/侧栏收起 UI，已从默认验收流水线归档，由 `chrome-shell-cdp-verify.js` 替代；不再作为本版证据。

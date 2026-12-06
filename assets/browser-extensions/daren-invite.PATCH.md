# daren-invite 1.7.2.8（达人邀约助手）适配说明

## 来源

- 用户提供：`达人邀约插件_源码_v1.7.2.zip`
- 原版：MV3，`permissions: ["storage", "tabs", "debugger"]`，`content/bridge.js` 使用 `world: "MAIN"`。
- 内置版版本号：`1.7.2.8`（manifest name 保持原样，便于识别为同一插件）。

## 为什么不能直接上架原版

ShopPilot 扩展安全边界会拒绝两类能力：

1. `debugger` 权限：可通过调试协议接管页面，绕过指纹/会话隔离；
2. `world: "MAIN"` 内容脚本：主世界脚本会与店铺指纹注入互相覆盖。

原版依赖这两项实现可信点击/键盘/滚轮与主世界 XHR 抓取，因此不是简单删权限即可。

## 本内置版改动

1. **移除 `debugger`**
   - `background.js` 不再调用 `chrome.debugger.*`；
   - 对旧的 `DY_TRUSTED_*` 消息返回 `debugger-disabled`；
   - `content/invite.js` 增加 DOM 兜底：
     - 点击：`elementFromPoint` + `click()`；
     - 输入：原生 value setter + `input`/`change`，回车派发 `KeyboardEvent`；
     - 滚动：在滚动容器上派发 `wheel` + `scrollBy`。

2. **替代 MAIN world**
   - 新增 `content/bridge-loader.js`（普通 content script，`document_start`）；
   - 首选 `<script src=chrome-extension://.../content/bridge.js>`；
   - 页面 CSP 拦截时，退回 `chrome.scripting.executeScript({ world: "MAIN" })`；
   - 因此 manifest 增加 `scripting` 权限，仅用于注入本扩展自己的 bridge 脚本。

3. **manifest**
   - `permissions`: `storage` / `tabs` / `scripting`；
   - 两个 content script 都是 isolated world；
   - `web_accessible_resources` 只暴露 `content/bridge.js` 给
     `https://buyin.jinritemai.com/*` 与 `https://*.kwaixiaodian.com/*`。

4. **禁止自动续跑（1.7.2.5 安全修复）**
   - 原版在页面加载时读取 `dy_running` 后直接 `engine.start()`；应用重启、多个达人页或历史遗留标记都可能在无人确认时继续批量发送真实邀约。
   - 本版改为：页面加载/刷新/跳转后如发现未完成任务，只清掉标记并把状态置为「已暂停 · 需人工确认」，必须由用户点击「继续」才会重新执行。
   - 暂停/停止/主循环退出都会清除 `dy_running`；唯一启动入口是面板「开始/继续」按钮。
   - 批量模式按「今日剩余额度」截断本批勾选数量，修复 300 上限却按 40 条整批发到 320 的超额问题。

5. **平台额度弹窗熔断（1.7.2.6）**
   - 抖店在某个等级档位达到本周邀约上限时会弹「本周向 LV0-LV1 的达人发起邀约带货次数上限为 400，当前已达到上限」+「知道啦」，遮住列表后旧版仍在死等抽屉/继续勾选。
   - 现会识别该弹窗、点击「知道啦」，并把提示中的档位直接标记为已用尽，候选筛选跳过该档位。
   - 单批勾选增加 120 秒硬超时；打开抽屉时遇到额度提示会关闭弹窗并结束本批，由上层暂停，不再无限空转。

6. **控制与安全补齐（1.7.2.8，2026-12-05/06 审查）**
   - **点「停止」后不再发出**：`doSend` 在每一次「点发送」之前（含拟人停顿之后、可信点击兜底之前）重新确认运行态；此前等待类调用在停止后照样往下走，抽屉里那一批仍会被发出去。
   - **快手取消勾选不再点掉插件自己的开关**：`uncheckAllRows` 排除面板/挂件内的勾选框；此前会把「拟人节奏」「仅邀有联系方式」甚至 IM 的「演练」一起取消并落库。
   - **「继续」可用**：人工暂停时主循环还活着，`start` 改为直接 `resume`（保留统计与勾选进度）；连点/并发启动有同步闸与主循环兜底，不会再拉起两条循环。
   - **同行逐个邀约对齐「绝不自动续跑」**：只自动处理队列里正等着的那一位，且必须是 10 分钟内刚跳过来的；中断后打开任意达人主页不再自动发送，需人工点「继续」。流程遵守每日上限（此前只计数不设限），达人主页进度徽标新增「停止流程」。
   - **快手「部分邀约发送失败」需要人工确认**：弹窗只点名失败的几位，抽屉关闭不代表其余已发送。现在会弹出确认条，用户选「已发送，记入今日」才记入已邀/今日计数；选「未确认，暂不记入」则本会话跳过这批（避免重复勾选），不再按抽屉关闭自动记成功。单发模式连续 3 轮找不到可发行即暂停，不再空转。
   - bridge 消息只认本窗口来源；接口日志的状态码转义后再渲染。

## 验证

独立临时 userData + ShopPilot 验收构建：

- 清单通过 ShopPilot `validateExtensionManifest` 与目录安装；
- 启用后无 `load_failed`；
- mock 达人广场（`Content-Security-Policy: script-src 'none'`）中：
  - `window.__DY_BRIDGE_INSTALLED__ === true`（主世界 bridge 已执行）；
  - `#dy-invite-panel` 正常挂载；
- 兼容版验证 6/6 通过。

## 已知限制

- 可信输入降级为 DOM 合成事件，不再有 `isTrusted`；平台若强校验可能需人工点一次。
- 未使用真实店铺登录态验证完整邀约链路；建议小批量试用后再放量。
- 自动化邀约/商品卡发送请遵守平台规则并控制频次。

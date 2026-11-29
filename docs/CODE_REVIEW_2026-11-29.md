# ShopPilot 代码审查报告（2026-11-29）

> 审查范围：`fe10f7a`（0.9.51）及其前 30 个提交；重点覆盖主进程 IPC/安全、数据库迁移与后台服务、渲染层新功能（AI 助手 / AI 配置 / 对话生图 / 素材库 / 商品主图）、验收与发布链路。
> 审查方式：四路并行深审（IPC 安全、数据层、渲染层、验收脚本）+ 逐项人工复核 + 真实 SQLite/真实文件系统回归 + CDP 真机验收。
> 处理口径：P0/P1 全部已修并补回归；P2 中低风险项已修可落地部分；剩余项在文末列明理由。

## 一、结论先看

| 门槛 | 结果 |
|---|---|
| `pnpm typecheck` | 0 error |
| `pnpm typecheck:tests` | **此前一直失败**（`customer-message-monitor.test.ts` mock 类型），本轮已修并**加入 `release:full`** |
| `pnpm lint:ci` | 0 error（1008 warnings，预算 1145） |
| `pnpm test` | 全绿（最终计数见「验证」） |
| 真机验收 | `ai-config-cdp-verify` **25/25**（新增 5 项草稿守卫与真实请求断言）；`ai-tool-settings-cdp-verify` **13/13**（新增 2 项浮层守卫）；`chat-image-cdp-verify` **29/29**；`product-main-image-cdp-verify` **30/30**；`asset-library-cdp-verify` **13/13** |
| `git diff --check` | 干净（并已把 4 个被编辑器写成 CRLF 的文件归一为 LF） |

**两个 P0 级数据问题都在维护循环里，一个会删掉在用店铺的浏览器分区，另一个让审计/用量/销售证据从未被清理。** 两者都已复现、修复并补了使用真实 SQLite + 真实目录的回归测试。

---

## 二、P0（数据丢失 / 安全）

### P0-1　孤儿分区清理把「在用店铺」当孤儿删掉　✅ 已修

- 位置：`apps/desktop/src/main/services/retention.ts`、`apps/desktop/src/main/browser/partition-usage.ts`
- 事实：
  - 店铺 ID 是 `store_<hex>`，分区是 `persist:store_<id>`，落盘目录因此是 `store_store_<hex>`。
  - 旧实现用 `/^store_store_(.+)$/` 只捕到 `<hex>`，与库里的 `store_<hex>` **永远不相等**。
  - 维护循环在启动后约 90 秒、之后每 6 小时执行一次：只要对应 session 没锁住文件，就会把该店 `Partitions/store_store_<hex>` 整个 `rmSync` 掉——Cookie、localStorage、IndexedDB 一起没（会话快照只恢复会话级 Cookie，本地存储无法恢复）。
- 本机证据：`%APPDATA%\shopilot\Partitions` 下实际存在 4 个 `store_store_<id>`，与库里 4 家在营店铺一一对应，按旧逻辑全部会被判为孤儿。
- 修复：新增纯函数 `storeIdFromPartitionDir()`，只剥掉一个 `store_` 前缀（`store_store_<hex>` → `store_<hex>`），且只处理店铺命名空间；清理逻辑改用它。
- 回归：`tests/unit/retention.test.ts` 用真实临时目录 + 真实 SQLite 验证「在营目录保留、孤儿目录删除、非店铺目录不动」。

### P0-2　保留策略在 `task_runs` 处必然报错，后续所有表永不清理　✅ 已修

- 位置：`apps/desktop/src/main/services/retention.ts:235`（旧行号）
- 事实：`task_runs` 只有 `started_at`，没有 `created_at`。`pruneByAge('task_runs','created_at')` 抛 `no such column`，外层 `catch` 吞掉，于是 `agent_job_events` / `agent_memory_events` / `agent_usage` / `audit_logs` / `sales_collection_runs` / `sales_metrics_raw` **全部不会被清理**（每次维护只写一条 failure 审计）。
- 修复：
  1. 改成 `started_at`；
  2. 每一步独立 `try/catch`（失败只跳过该项并记 warn），单表结构漂移不再拖累后续；
  3. 工件清理移出写事务，删除失败不再清空 `artifact_path`（否则文件永久失去回收依据）。
- 回归：新增两条用例——真实列名清理 & 「单表缺列只跳过该项，审计照常清理」。

---

## 三、P1（功能缺陷 / 数据风险）

| # | 问题 | 位置 | 处理 |
|---|---|---|---|
| P1-1 | 启动自愈提示「当前库会保留」，实际直接覆盖；且只试最新一份备份，最新损坏就放弃全部 | `main/index.ts`、`services/backup-manager.ts` | ✅ 换库前把故障库（db/-wal/-shm）另存为 `shopilot.db.failed-<时间戳>`；备份从新到旧逐份 `integrity_check`，第一份可用即恢复；提示文案同步 |
| P1-2 | 迁移前无备份；v37/v40 是删除型迁移，失败/误升级无回头路 | `db/database.ts`、`db/migrations.ts` | ✅ 仅在「确有待执行迁移」时 checkpoint 后复制到 `userData/pre-migration/shopilot-v<当前版本>.db`，保留最近 3 份 |
| P1-3 | 任务引擎与经营采集共用同一张「采集专用标签页」：采集会把任务正在读的页面导航走，结束时还会把任务页关掉 | `browser/window-browser-core.ts` | ✅ 经营采集改用**自己的** internal 标签页，用完即关，不再触碰任务引擎的长驻页 |
| P1-4 | 手动恢复备份时任务仍在跑：换库后任务继续做页面副作用，run/step 写入指向已不存在的行（ghost run） | `ipc/proxy-backup-handlers.ts` | ✅ 有活动运行时明确拒绝恢复（`BACKUP_RESTORE_BUSY`）；恢复前先停经营采集调度 |
| P1-5 | 采集硬超时只丢结果、不取消底层 Promise：Adapter 不 settle 时该店永远 `ALREADY_RUNNING`，隐藏页永不归还 | `sales-metrics/sales-metrics-collection-service.ts` | ✅ 服务层加有界看门狗（180s，或预算+30s），到点按 `COLLECTION_TIMEOUT` 结束并走 `finally` 归还页面、清 inFlight |
| P1-6 | 退出时任务调度（1s）、keep-alive 泵（1.5s）、会话快照（60s）都没停：退出窗口里仍可能拉起新 run，随后关库留下半截运行 | `main/index.ts`、`tasks/scheduler.ts`、`tasks/task-runner-control.ts`、`services/session-persistence.ts` | ✅ `before-quit` 依次 `stopScheduler` / `stopEngine` / `stopSessionPersistence`；三个定时器全部 `unref` |
| P1-7 | 设置页「未保存修改保护」只在页内关闭/切页签生效；侧栏导航、点遮罩、浮层 × 会静默丢草稿 | `UnifiedSettingsPage.vue`、`SettingsModal.vue`、`DashboardView.vue` | ✅ 组件暴露 `confirmLeave()`；整页导航、浮层遮罩/×、店铺卡片、主进程显示事件全部接入；验收新增 5 项 |
| P1-8 | 生图/商品主图「双击/连续回车」可重复通过 busy 检查，发两次付费请求 | `use-chat-image.ts`、`use-product-main-image.ts` | ✅ 在 `await reloadConfig()` **之前**占位 busy，所有失败路径复位 |
| P1-9 | 对话生图重启后「按原参数重试」静默丢掉参考图，产出与原商品无关的结果还计费 | `use-chat-image.ts` | ✅ 持久化 `referenceCount`；恢复后缺参考图时明确拒绝重试并要求重新添加 |
| P1-10 | 素材删除成功后详情弹层不关闭（`deleting` 仍为 true 挡住 `closeDetail`）；详情并发读取会张冠李戴 | `UnifiedAssetLibraryPage.vue` | ✅ `closeDetail(true)` 强制关闭；详情请求序号，迟到响应不覆盖新选择 |
| P1-11 | Agent UI 状态读取失败仍标 `uiLoaded`，下一次写操作会用默认状态覆盖磁盘上的历史会话 | `stores/agent.ts` | ✅ 读失败不标 loaded、清掉缓存的 initializePromise；瞬时失败可重试，不再覆盖历史 |
| P1-12 | 店铺显示失败不回滚 `displayedStoreId`；最后一个标签关闭后中栏空白；收藏/下载刷新失败时保留上一家店的数据 | `stores/workspace.ts`、`DashboardView.vue` | ✅ 显示失败回滚；无显示店铺时回到总览；刷新失败清空并标记当前店 |
| P1-13 | `ws.init()` / 解锁 IPC 被拒时没有兜底，界面永久停在「正在读取店铺…」/「解锁中…」 | `stores/workspace.ts`、`app/App.vue` | ✅ `init` try/catch/finally 保证 `ready`；解锁 try/finally 复位 |
| P1-14 | 发布证据引用不存在的脚本：`run-acceptance.ps1` 跑已删除的 `invite-live-log-verify.js`（全量验收永远不可能 PASS）；manifest 仍宣传已移除的邀约套件 | `tools/acceptance/run-acceptance.ps1`、`tools/release/release-manifest.js` | ✅ 移除失效项；全量流水线加入 `ai-config` / `ai-tool-settings` / `assistant`；manifest 改为当前真实套件 |
| P1-15 | 打包产物落后于 `out/` 时验收只警告，仍可拿旧包报 PASS | `tools/acceptance/app-launch.js` | ✅ 默认**阻断**（`out/` 比 `app.asar` 新即拒绝），显式 `SHOPILOT_ACCEPTANCE_ALLOW_STALE=1` 才允许 |
| P1-16 | `release:full` 不跑 `typecheck:tests` / `lint:ci`，测试类型错误与新增 warning 不阻塞发版 | `package.json` | ✅ 两者加入 `release:full`（并修好了长期失败的测试类型错误） |
| P1-17 | `will-attach-webview` 只校验店铺存在，不初始化 Session：给「从未打开过」的店铺挂 webview 会拿到默认 Session（权限默认放行、不走代理/UA/指纹/下载钩子）；`webpreferences="partition=…"` 还可能覆盖已校验的 partition | `main/index.ts` | ✅ 校验通过后同步 `getStoreSession(storeId)` 安装完整 Session 配置；并强制 `webPreferences.partition = params.partition` |
| P1-18 | 应用锁定只隐藏主窗口内视图，独立店铺窗口仍留在锁屏之上、可继续操作 | `window-browser-core.ts`、`main/index.ts` | ✅ 新增 `closeStandaloneWindows()`，锁定钩子里一并关闭 |
| P1-19 | 单页关闭/导航/后退刷新只保护 worker 页，未保护 `internal` 采集页；渲染层可把正在跑的采集/任务页关掉或导走 | `ipc/browser-handlers.ts` | ✅ 三个单页通道与 `tab:list` 统一过滤/拒绝 internal；批量关闭原本已保护 |
| P1-20 | `session:deleteCookie` 无论是否匹配都回 `removed:true`，界面会显示"已删除"而 Cookie 还在 | `ipc/session-security-handlers.ts` | ✅ 先按 url+name 查询，再按真实匹配数返回 |
| P1-21 | 图片/视频下载的 `SHOPILOT_TEST_*_SAVE_DIR` 环境变量绕过原生目录对话框，且未过验收门禁（生产环境设同名变量即可任意落盘） | `browser/session-manager.ts` | ✅ 四个测试钩子统一走 `acceptanceHooksEnabled()` |
| P1-22 | `bookmark.create` 无任何校验：`javascript:`/超长标题可入库；店铺 ID 也不校验 | `ipc/bookmark-download-handlers.ts` | ✅ strict zod + `assertNavigableUrl` + 店铺存在性校验 |
| P1-23 | 主窗口/后台页缺 `will-redirect` 拦截；主窗口关闭后后台页/独立窗口阻止 `window-all-closed`（进程无 UI 驻留）；macOS 重建窗口不重启客服监控；分区清理先写成功审计；更新通道回传原始错误串；快照 limit 可负值拉全表 | 多处 | ✅ 均已修（见「P2/P3 已修」） |
| P1-24 | 对话生图/商品主图的取消按钮偶发不出现；即使出现，极快点取消也可能赶在主进程注册请求之前，导致慢请求照跑完并计费 | `use-chat-image.ts`、`use-product-main-image.ts`、`ipc/ai-handlers.ts`、两个页面 | ✅ `activeCancelKey` 改为 `ref`（computed 能随 key 重算）；取消键仅在真正可取消时显示；主进程记录"先到的 cancelKey"，generate 注册 controller 时立即消费并 abort；回归验收 29/29、30/30 |

---

## 四、P2/P3（已修的中低风险项）

- **验收假阳性收口**
  - `ai-config`：不再只看界面文案，假端点现在必须真的收到 `POST /v1/chat/completions` 与 `GET /v1/models`；生图测试断言「只读、未调用付费 `/images/*`」。
  - `chat-image`：页面未捕获异常从「只打印」改为失败项。
  - `store-management`：恢复后状态从「不等于 archived」收紧为 `offline`。
  - 新增的 AI 验收脚本改用 `resolveApp/appArgs/childEnv`，不再写死 `D:\ShopPilot-runtime\electron.exe`；CDP 目标只认 `file://…/renderer/index.html`，避免连到店铺 guest。
- **迁移健壮性**：v29 的 `ALTER TABLE` 不再 catch 一切（磁盘满/只读/锁冲突曾被当成「列已存在」并照样记 applied）。
- **备份文件名**：时间戳加到毫秒，避免同秒两次备份落到同一路径、后一次失败清理删掉前一份文件。
- **经营计划状态**：`reconcileOrphanRuns` 同步把计划行 `last_status:RUNNING` 收敛为 `INTERRUPTED`，不再永久显示「采集中」。
- **首页过时残留**：移除 CSP 里已无任何注册/消费方的 `shopilot-media:`；商品主图恢复态不再承诺一个永远不出现的「按原参数重新生成」按钮。
- **测试环境**：`engines.node` 提升到 `>=22.13.0`（`node:sqlite` 免 flag 的最低版本），避免 DB/迁移/调度测试在允许的旧 Node 上静默跳过；`typecheck:tests` 修好后纳入发版门槛。
- **CRLF 归一**：4 个源文件被编辑器写成 CRLF（`sales-metrics-ledger.ts`、`scheduler.ts`、`customer-message-monitor.test.ts`、`run-acceptance.ps1`），已归一为 LF，`git diff` 从 1800+ 行回落到 560 行真实改动。

---

## 五、保留项（未修，明确理由）

1. **`release:full` 仍不跑 GUI 验收**：60+ 套真机/打包/CDP 套件依赖桌面登录态、真实平台页面或耗时数十分钟，不适合作为每次发版硬门槛；本轮把最新 AI 三套加入 `run-acceptance.ps1`，发版前手动跑全量。
2. **安装更新前未做数据库备份**：`quitAndInstall` 是 electron-updater 的同步收尾，异步备份需要在触发前 await；本轮先落地「迁移前快照」，更新前备份留作后续（建议在 `downloadUpdate` 完成后、`installUpdate` 前拍一份）。
3. **8 个验收脚本仍默认本机 `D:\ShopPilot-runtime`**：这是本仓库宿主环境的既定绕行（pnpm junction 下 Electron 崩），已把本轮涉及的 3 个脚本迁到 `app-launch`，其余按需迁移。
4. **部分 probe 脚本恒 exit 0**（`sales-metrics-real-probe` 等）：它们是诊断探针，不作为验收证据引用；manifest 未收录。
5. **条件 `it.skip`（node:sqlite 缺失时）**：engines 已收紧，但测试仍不会在旧 Node 上主动失败；如需强约束，可再加 setup 守卫。
6. **单测仍以源码字符串断言为主**（`settings-center`、`ai-ipc-wiring`、`invoice-*` 等）：本轮新增了行为级回归（retention、草稿守卫验收），但全面替换成本高，留档。
7. **CSV 公式注入**（店铺清单/发票导出未对 `= + - @` 前缀做中和）：桌面内部导出、Excel 现代版本默认禁用 DDE，风险低；如对外分发 CSV 建议统一加前缀。
8. **生图超时 120 秒的兼容映射**：`normalizeAiImageTimeoutMs` 会把显式 120s 也映射成 600s（与「保留用户主动设置的更短值」注释不一致）；这是为旧版默认值兜底的取舍，暂不调整。
9. **代码签名**：仍为 `INTERNAL_BUILD`，更新包只有 SHA-512、无签名校验（已知边界，见 `docs/RELEASE_SIGNING.md`）。
10. **主窗口渲染层仍可给任意「已存在店铺」挂 webview**：本轮已补 Session 初始化与 partition 收口，但未把范围收紧到 `getOpenStoreIds()`——客服工作区/后台保活存在合法的多店挂载，收紧需要先重构挂载契约。当前前提是主窗口渲染层可信（CSP + 无远程导航）；若未来引入第三方 UI 扩展，应把这条升级为强制白名单。
11. **普通 guest 在 `browser:registerWebview` 之前没有 will-navigate/弹窗守卫**：注册后由 `attachGuestWebContents` 安装；窗口期只接受 http(s) 且无 preload。已记录，未改（提前安装会与注册时策略重复且可能吞掉首屏合法弹窗）。
12. **付费生图的主进程确认只有渲染层 `confirmed:true`**：没有主进程原生确认框。当前由可信 UI 负责费用提示；若担心渲染层被注入，可在未来加主进程二次确认。
13. **退出时任务协作式取消不等待 drain**：`will-quit` 仍立即关库；已通过停调度/停泵把新 run 概率降到最低，彻底解决需要带超时的 drain。

---

## 六、验证

- `pnpm typecheck`：0 error。
- `pnpm typecheck:tests`：0 error（首次真正通过）。
- `pnpm lint:ci`：0 error。
- `pnpm test`：最终计数见发布说明（新增 `tests/unit/retention.test.ts` 5 项）。
- 真机验收：
  - `node tools/acceptance/ai-config-cdp-verify.js` → **25/25**：新增「侧栏导航离开时拒绝确认会留在设置页且草稿保留」「确认后可以离开」「重进显示已保存值」，以及「文本测试真的打到 /chat/completions」「生图测试真的发出 GET /models 且未调用付费端点」。
  - `node tools/acceptance/ai-tool-settings-cdp-verify.js` → **13/13**：新增「浮层 × 关闭时拒绝确认会留下草稿」「确认后点遮罩可关闭」。
  - `node tools/acceptance/chat-image-cdp-verify.js` → **29/29**：含取消链路、双击保护、未捕获异常检查。取消按钮曾因 `activeCancelKey` 非响应式而偶发不出现，本轮改为 `ref` 并补主进程"先到的取消"队列。
  - `node tools/acceptance/product-main-image-cdp-verify.js` → **30/30**；`asset-library-cdp-verify.js` → **13/13**。
- 数据层回归（真实 SQLite + 真实目录）：
  - 在用分区保留、孤儿分区删除、非店铺目录不动；
  - `task_runs` 按 `started_at` 清理，审计/用量同步清理；
  - 单表缺列时只跳过该项，后续表照常清理。

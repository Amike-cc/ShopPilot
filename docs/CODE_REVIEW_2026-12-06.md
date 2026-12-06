# ShopPilot 深度审查报告（2026-12-06）

> **审查对象**：当前工作区未提交改动（HEAD = `4eec1f7` v0.9.78 之上的 WIP）。
> **最终快照**：`git diff` SHA-256 = `13D44C31B520979E23A3CD8478F32E7884328BA5D79FDC5BCC0E569135016F19`，2026-12-06 01:11 采样；**63 个改动文件（+1950 / −316）** + 4 个未跟踪文件（3 个 WIP 新文件 + 本报告）。
> **审查方式**：逐 hunk 通读全部 diff → 关键调用链回读源码核对 → 门禁复跑（两次，覆盖 v3/v4 快照）→ 两路并行深审（达人邀约扩展 / 验收与数据目录隔离）+ 根审查者复核。
> **工作区是活的**：审查期间（00:38–01:06）另一实现方在并发修改本工作区，diff 从 v1（57 文件 +1765/−285）演进到 v4（63 文件 +1950/−316）；其中若干改动正好修掉了本审查早期发现的问题（见 §五）。**本报告以最终 v4 快照为准**，历史 diff 与门禁日志保存在 `artifacts/deep-review-20261206/`。
> **未做真机验收**：本机没有可用的验收构建/真实平台环境，本报告不含 CDP 真机结论；少数**必须真机确认**的项已单独标注。

---

## 一、结论先看

| 门槛 | 结果（v4 快照，01:11–01:14 复跑，快照 hash 前后一致） |
|---|---|
| `pnpm run typecheck` | 0 error（6.1s） |
| `pnpm run typecheck:tests` | 0 error（5.7s） |
| `pnpm run lint:ci` | 0 error / **1010 warnings**（预算 1145；比 11-29 基线多 2 条，均来自新增代码）（11.3s） |
| `pnpm test` | **172 文件 / 1789 用例全绿**（110.8s；比 v3 多 3 条，来自 notification-center） |
| `git diff --check` | 干净 |

- **无 P0**。
- **P1 共 7 条**：达人邀约扩展 5 条（停止后仍可能真实发出 / 刷新或重启后自动续发 / 每日上限可失效），应用侧 1 条（隔离运行会迁移并**删除真实** `%APPDATA%\ShopPilot\agent-memory`，已由子审查实测复现），工程防线 1 条（新增的验收隔离单测会静默放过“完全没写隔离”的新脚本）。
- **主应用本次改动的 4 个核心修复均成立**：① 首次导航前等待时区/document-start 就绪（五条链路正确）；② 客服未读红点改为“每次读数都同步、读不到清零、停止后保留最后读数并标注暂停”；③ 经营总览只认“当前窗口”的采集记录；④ 验收启动器强制隔离数据目录（`appArgs` 缺 userData 直接抛错，24 个生产调用点全部合规）。
- **一处重要认知纠正**：Electron 44.11.6 **已经**把 `--user-data-dir` 原生映射到 `app.getPath('userData')/sessionData/logs/crashDumps`（§六-1 实测）。`index.ts` 新增的无条件对齐块在当前 Electron 上是**兜底/空操作**，注释里“`getPath('userData')` 仍指向 `%APPDATA%`”的前提与实测不符；真正的防线是 `appArgs()` 抛错。且该块把两个边界改坏了（相对路径拒绝启动、空值静默回落真实目录，见 P2-8）。

---

## 二、P1（必须修）

### P1-1 人工补全发送完全不受“停止”约束，且会把引擎拉回运行态继续自动跑

- 位置：`assets/browser-extensions/daren-invite/content/invite.js:1985-2021`（`completeManualSend`）；入口为面板「补全联系方式后继续发送」。
- 事实：点「确认发送」前没有 `engineStopped()` 检查（:1997-1998 拟人停顿后直接 `sendBtn.click()`）；20 秒等待循环也不看停止（:1999-2023）；发送完成后无条件 `engine.state = 'running'`（:2009）、清 `pauseReason`，主循环不在时重新拉起 `engine.loop()`（:2014-2020）。
- 触发：人工补全场景 → 点「补全后继续发送」→ 在 300–900ms 停顿或 20s 等待窗口内点「停止」。
- 后果：① 停止后仍点出这次发送；② 停止状态被覆盖成 running、主循环被重新拉起，后续批次继续发——**“点停止还继续发”最直接的一条**。
- 建议：两处入口与点击前都加 `if (engineStopped()) return { reason: 'stopped' }`；恢复运行态前必须确认 `engine.state !== 'stopping'`。

### P1-2 快手「邀约提示校验 → 继续发送邀约」在停止后仍会点击

- 位置：`invite.js:1736-1764`（`handleKsPostSend`），点击在 :1756-1757。
- 事实：循环头只在 `engine.state !== 'stopping'` 时进入（:1739），但按钮出现后先 `await human.think(300, 900)`（不可中断），随后直接 `contBtn.click()`，点击前没有重新检查。
- 触发：快手发送后弹出校验弹窗，用户在这 300–900ms 内点停止。
- 后果：停止后仍替用户点「继续发送邀约」，完成一次真实发送。与 `daren-invite.PATCH.md` “每一次点发送之前都重新确认运行态”的声明矛盾。
- 建议：`human.think` 之后、`click()` 之前补 `engineStopped()`。

### P1-3 同行逐个邀约在页面刷新 / 应用重启后仍会自动续发（违背“绝不自动续跑”）

- 位置：`invite.js:2827`（`PEER_HOP_FRESH_MS = 10 分钟`）、`:2847`（非 manual 分支判定）、`:2811-2826`（`peerHop` 写 `hopAt`）、`:3068` 附近（每次页面加载自动执行 `runPeerProfileStep()`）。
- 事实：非 manual 分支只要 `uid === flow.queue[flow.index]` 且 `Date.now() - flow.hopAt <= 10 分钟`就继续发送；`flow` 与 `hopAt` 都持久化在 `chrome.storage`。于是：
  - 发送前按 F5 刷新当前达人主页 → 内容脚本重跑 → 判定“刚跳过来” → 自动发送；
  - 应用崩溃/重启后恢复该标签页（10 分钟内）→ 同样自动发送；
  - 若刷新发生在“点了发送、还没 `markInvited`”的 2–20s 窗口内，还会**重复邀约同一人**。
- 与文档承诺冲突：`daren-invite.PATCH.md:55` 明确写“中断后打开任意达人主页不再自动发送，需人工点「继续」”；扩展 README 也写“页面刷新/跳转/应用重启后不会自动续发邀约”。
- 建议：跳转时写一次性令牌（uid + startedAt + nonce，页面加载即消费并删除），或对 `performance.getEntriesByType('navigation')[0].type === 'reload'` 的页面拒绝自动步骤。

### P1-4 同行流程的“每日上限”与主循环口径不一致：0 / 空值 / 非法值会变成默认上限或完全不限

- 位置：`invite.js:2864` vs `:2065-2070`；设置写入 `content/panel.js:390`、显示 `:178`。
- 事实：同行分支 `parseInt((engine.settings && engine.settings.dailyLimit) || CFG.defaults.dailyLimit, 10)`——`0`、`''` 都走默认值；非数字字符串时 `parseInt → NaN`，`Math.max(0, NaN) <= 0` 为 `false`，等于**不设限**。主循环则是 `Math.max(0, s.dailyLimit - today) <= 0` → 暂停（`0` 立即暂停）。面板对空输入写 `''`、非空写 `parseInt(v,10) || 0`（可写 0）。
- 后果：用户把「每日上限」设为 0/清空后，主循环立刻暂停，但同行流程按默认上限（300）继续发；非法值完全不限。PATCH 声称的“口径与主循环一致”不成立。
- 建议：抽 `parseDailyLimit(value)` 统一处理，两处共用；空/0/非法一律视为“已达上限”。

### P1-5 快手停止恰好落在“发送点击之后”：已发出的批次被记成超时/失败，不写已邀与今日计数

- 位置：`invite.js:1843`（点击发送）→ `:1873-1878`（转 `handleKsPostSend`）→ `:1739`（循环头遇 stopping 退出）→ `:1764` 返回 `timeout` → 单发 `:2178-2182` / 批量 `:2344-2360` 记 error。
- 事实：`handleKsPostSend` 在 stopping 时直接退出并返回 `{ outcome: 'timeout' }`，调用方把 `send-timeout` 当失败：`stats.errors++`，不写 `markInvited/incrToday`；单发还写 `sessionFailed`（本会话内存，刷新即失效）。抖音流程的收尾轮询没有停止条件，仍能识别“弹窗关闭”并正常记账——两平台不一致。
- 后果：实际已发出的达人既不在已邀名单也不在今日计数 → 下一次任务仍是候选可重复邀约；今日上限少算。
- 建议：发送点击已发生后的结算不因 stopping 中断；无法确认时写“结果未知/待核对”，不要直接记失败。

### P1-6 隔离运行会迁移并删除真实 `%APPDATA%\ShopPilot\agent-memory`（数据丢失，已实测复现）

- 位置：`apps/desktop/src/main/services/agent-memory.ts:54-57`（旧目录来自 `process.env.APPDATA`，与 userData 无关）、`:69-98`（条件满足时 `cpSync` → 改库 → `rmSync(legacy)`，删除在 :92）；启动调用点 `apps/desktop/src/main/index.ts:668` 附近。
- 事实（子审查用“重定向 APPDATA + 伪造旧目录 + 隔离 userData 启动”的安全实验复现）：日志出现 `Agent 记忆目录已迁移：…\appdata\ShopPilot\agent-memory → …\ud\agent-memory`，旧目录被删除。
- 触发：机器上仍存在 `%APPDATA%\ShopPilot\agent-memory`（大写 P 的历史目录，可能是 2026-09-28 之前安装且之后没启动过新版），且验收脚本**没有重定向 APPDATA**（m1/m2/m3/m4/sec/settings/browser-tools/store-* 等都不重定向）。验收收尾 `rmSync(userData)` → **真实记忆文件永久丢失**。
- 现状：本机该旧目录存在但为空（风险潜伏未爆）。
- 修复建议：仅当“当前 userData 就是默认 `%APPDATA%\<app>`”时才迁移；隔离/验收实例直接跳过；任何情况下不要 `rmSync` 外部真实目录（只复制不删除）。

### P1-7（工程防线）新增的验收隔离单测会静默放过“完全没写隔离”的新脚本

- 位置：`tests/unit/acceptance-isolation.test.ts:106-107`。
- 事实：扫描规则先要求文件里出现 `user-data-dir|userData|APPDATA` 字样，否则 `continue` 跳过——于是 `spawn('ShopPilot.exe', [])` 这类**最危险的裸启动新脚本**被静默放过；且直连 spawn 的脚本只要求出现 `SHOPILOT_ACCEPTANCE: '1'` 字符串，并不校验 `--user-data-dir` 真的传入（注释里出现也算）。扫描范围只到 `tools/acceptance`（`tools/ui` 8 个、`tools/release` 2 个用同规则会命中，未被覆盖）。
- 后果：本次要防的主回归类型（新脚本忘了隔离 → 写真实用户库）正好漏检。
- 建议：按**每一次 spawn 调用**检查“命令命中 Electron/ShopPilot 时必须带非空绝对 `--user-data-dir`（或显式登记为真实数据探针并写文件头说明）”，范围扩到 `tools/**`。

---

## 三、P2

### 3.1 达人邀约扩展

| # | 问题 | 位置 | 后果 / 建议 |
|---|---|---|---|
| P2-1 | 「停止」落在抖音可信点击兜底的 `pSleep(300)` 窗口内，仍会补一次发送点击 | `invite.js:1943-1955` | 停止后仍可能补发；点击前应再查 `engineStopped()` |
| P2-2 | 「停止流程」按钮先 `await clearPeerFlow()` 再置 `stopping`；`peerStepDone`/`peerHop` 是“读-判-写”，clear 可能被写回 | `invite.js:2468-2472`、`:3040-3058`、`:2811-2826` | 低概率让已停止的流程复活并跳到下一位自动发送。建议同步置 `stopping` 后再清，并在写回后回读校验（generation/stoppedAt） |
| P2-3 | 「停止流程」按钮把 `engine.state` 永久钉在 `stopping`（达人主页无复位路径；复位只在 `loop()` 收尾与 `engine.stop()` 的 interval） | `invite.js:2468-2472`；对比 `:706-723` | 本页后续发送类调用被阻断、`pSleep` 变 60ms 快返回、UI 一直“停止中”，直到整页刷新。建议复用 `engine.stop()` 或抽 `resetStoppingToIdle()` |
| P2-4 | `window.__dyPeerStepRunning` 异常路径永不释放 | `invite.js:2855-2856` 置锁，全文无 try/finally；调用方 `:2458`、`:3068` 均 `.catch(() => {})` | 任一 await 抛错 → 本页「继续」永久失效且异常静默；建议 try/finally + 日志 |

### 3.2 主应用 / 验收

**P2-5 Worker 注入失败不完整留痕；debugger 回调内 DB 读取未保护**
- 位置：`apps/desktop/src/main/browser/fingerprint-injector.ts:740-758`
- 事实：① `Runtime.evaluate` 返回 `{ exceptionDetails }`（注入脚本自身抛错）时 Promise 仍 resolve，代码只处理 reject，异常被静默；② `reg.overrides || readOverrides(storeId)` 在 debugger `message` 回调里没有 try/catch，退出/换库后数据库已关时该回调抛错会成为主进程未捕获异常。
- 建议：检查 `exceptionDetails` 并 warn；`readOverrides` 包 try/catch 后按“无档案→放行”处理。

**P2-6 智能体「恢复备份」缺少活动任务门禁（与 IPC 路径不一致）**
- 位置：`apps/desktop/src/main/services/agent-service.ts:1871-1880`（`runWithSalesMetricsSchedulerHeld(() => BackupManager.restoreBackup(backupId))`）vs `apps/desktop/src/main/ipc/proxy-backup-handlers.ts:229-235`（先 `TaskRunner.listLiveRuns()` 拒绝 `BACKUP_RESTORE_BUSY`）。
- 后果：经 Agent 软件动作恢复备份时，若任务引擎有活动 run，换库后该 run 继续对页面做副作用、run/step 写入指向已不存在的行（ghost run）——正是 11-29 审查在 IPC 路径修掉的问题；`SALES_METRICS_BUSY` 在 Agent 侧还会以原始错误码文案返回。
- 建议：Agent 路径复用同一个“换库前置检查”函数。

**P2-7 m2 阶段 1 在“生产构建”下单独运行必红（验收工作流耦合）**
- 位置：`tools/acceptance/m2-runner.js:41-56`（stage1 用 `resolveApp`，优先 `release/win-unpacked`）+ `SHOPILOT_PROXY_ECHO_URL`；`apps/desktop/src/main/browser/proxy-manager.ts:456-457` 该变量已被 `acceptanceHooksEnabled()` 门禁；`m2-cdp-verify.js:53-88` 的本地代理是纯 HTTP server，不实现 CONNECT。
- 事实：当前 `release/win-unpacked` 是 `pnpm dist` 的生产构建（从 asar 中提取到 `isAcceptanceHookEnabled` 已编译成 `if (!isPackaged) return true; return false;`）。此时 `SHOPILOT_PROXY_ECHO_URL` 被忽略 → 体检走 `https://api.ipify.org` → 本地 HTTP 代理无法完成 TLS 隧道 → `proxy:test` 失败。全量流水线 `run-acceptance.ps1` 会先 `dist:acceptance`，所以能过；**发版之后单独跑 `node tools/acceptance/m2-runner.js stage1` 会得到假失败**。
- 建议：阶段 1 与阶段 2 一样固定 `sourceApp()`（或先断言当前是验收构建）。

**P2-8 `--user-data-dir` 解析边界：相对路径被拒启动、空值静默回落真实目录**
- 位置：`apps/desktop/src/main/index.ts:794-806`
- 事实：① `--user-data-dir=relative-dir`：`mkdirSync` 成功、`app.setPath` 因要求绝对路径抛错 → `app.exit(1)`（实测：子审用当前构建复现；旧行为本可正常启动）；② `--user-data-dir=`（空值）：`?.slice(...).trim() || ''` 视为没带参数、不报错，Chromium 对空值回落默认目录 → **静默写真实用户库**（与“出现即用、绝不回落”的承诺相反）；③ 多个同名参数：应用取第一个、Chromium 取最后一个（语义不一致，当前无调用方这样做）。
- 建议：`const cliDir = path.resolve(raw)`；空值明确 `exit(1)`；取最后一项；GUI 场景写 startup-error 文件/弹框（当前只 stderr）。

**P2-9 验收脚本的删除/进程副作用（既有隐患，与本主题直接相关）**
- `tools/acceptance/sales-metrics-cdp-verify.js:33,192`：`SHOPILOT_SM_USER_DATA` 指定目录在退出时被 `rmSync(recursive)` 且**没有** tmpdir 前缀校验（其它脚本有），误配即删真实数据。
- 多处 `freeDebugPort(port)` 会 `taskkill` 任何监听该端口的进程；`run-acceptance.ps1` 按路径/命令行结束 Electron；`m4-runner.js` 的 `uninstallExisting()` 会把机器上**任何已安装的 ShopPilot** 静默卸载。并发/误伤风险，建议按 PID/路径收敛。
- 已核对 `appArgs` 抛错**没有**导致现有 24 个生产调用点报错；直连 spawn 的脚本也都带 `--user-data-dir`（清单见子审查记录）。

**P2-10 验收隔离测试的判定方式与范围（与 P1-7 同源，补充）**
- `acceptance-isolation.test.ts:108-110`：按“文件”而非“spawn 调用”判定——文件里任意一处 `childEnv(`/`appArgs(` 就 PASS；`SHOPILOT_ACCEPTANCE: '1'` 出现在注释/别的子进程 env 也算；直接传 `--user-data-dir` 的 `tools/ui/*` 若纳入扫描反会被判 offender。只做文本断言，不覆盖空值/相对路径/重复参数/`sourceApp()` 陈旧拒绝等运行时语义。

---

## 四、P3（择要）

**主应用 / 指纹注入**
1. Worker/iframe 启动拦截对每个新目标最多暂停 1.5s（`WORKER_RESUME_GUARD_MS`）；正常注入毫秒级，但重页面大量创建 Worker/iframe 时最坏每目标卡 1.5s。建议真机观察首屏时间。
2. 跨进程 iframe（OOPIF）是否被页面会话的 `Page.addScriptToEvaluateOnNewDocument` 覆盖：代码按“已覆盖”处理并直接放行，这是本次 Worker 修复的同类风险面，**需真机验证**（验证方法见 §八 V9）。
3. `hookMisses` 在 `SHOPILOT_DISABLE_CDP_FP=1`（大量验收脚本会设）时每导航都 warn“页面脚本先于环境注入执行”，日志噪音会掩盖真问题；该开关下建议不打这条 warn。
4. `buildAppliedProbeScript` 只以核数/语言/屏幕作哨兵；档案恰好只有 UA 时探测恒真，document-start 漏注入无法发现。建议把 `userAgent` 也纳入哨兵。
5. `registerFingerprintTarget` 每次注册都会 `wc.on('dom-ready', …)` + `wc.debugger.on('detach', …)`，旧 reg 被覆盖时不做清理；当前渲染层 `webviewAttached`/`registeringKeys` 已挡住重复注册（`use-store-webviews.ts:107-147`），属防御性缺口。
6. `SHOPILOT_DISABLE_WORKER_FP` / `SHOPILOT_DISABLE_CDP_FP` / `SHOPILOT_INPUT_DIAGNOSTICS` 未走统一验收门禁（生产包设同名环境变量可削弱指纹注入/开诊断日志）。风险低（需本机环境控制权），但建议与其它钩子统一。
7. `--user-data-dir` 失败时仅 stderr 无 UI 提示（仅影响手工误传参数的场景）。

**v4 新增的客服监控状态（notification-center / monitorState）**
8. **监控状态没有“初始快照”同步**：`customer-message-monitor.start()` 在应用启动时（后台监控开启）会 `emitMonitorState(true)`，但此时渲染层尚未订阅；`workspace.ts` 的 `customerMonitorActive` 初值 false，之后也没有任何 IPC 查询。后果：启动后未进客服工作区时，工作台红点会以“监控已暂停，显示最后读数”的样式显示（实际监控在跑）。建议在 `customerService.list` 等既有 IPC 返回里带上 monitorActive，或渲染层初始化后主动拉一次。
9. 相关单测的 describe 标题仍是旧语义（“监控停了就清零”），与 v4 新行为（保留最后读数 + 广播暂停）不符，属文档性遗留。

**达人邀约扩展**
10. `start()` 在 `await engine.init()` 期间收到 stop 会被覆盖（`:647-661` 与 `:706-723`）。
11. 停止后残留：批量 `stopped` 分支只 `break`，不清 `pendingSelected`/不关抽屉；`#dyManualSend` 不随停止隐藏，可再次触发 P1-1。
12. `sentRest` 记账依赖“抽屉已自行关闭”且要求弹窗解析出失败 ID；ID 解析不到时仍整批漏记（`:2313`、`:1747-1753`，平台是否自动关抽屉**待真机确认**）。
13. `incrToday` 是“读-改-写”非原子（`content/storage.js:91-98`）；复制标签页得到第二条独立流程（`window.__dyPeerStepRunning` 是页面级），并发发送时今日计数会少算。
14. 单发模式新加的 `res.reason === 'stopped'` 分支是死代码：`:2098` 的 `if (engine.state !== 'running') break;` 先于 `:2142` 命中；对应单测按源码字符串计数属**测试假阳性**。
15. 扩展 README 中“页面跳转/刷新进度不丢失，自动续跑”“断点自动恢复”等上游文案与兼容模式“绝不自动续跑”策略矛盾，容易误导使用者。

**验收 / 工程**
16. `installer-rollback-verify.js:9-10` 硬编码 `ShopPilot-Setup-0.4.47/0.4.46.exe`，`release/` 里已无这些文件 → 脚本运行即 `installer missing`；本次给它加 `childEnv` 属给失效脚本加无效代码（建议修版本来源或删脚本）。
17. `sec-runner.js:85-87` 源码模式 userData 落在仓库根 `sourceprofile-sec-*`，`.gitignore` 未覆盖（只忽略 `.acceptance/`），污染 git 状态。
18. `run-acceptance.ps1` 只清理 `%TEMP%\shopilot-*` 中超过 1 天的目录；多个脚本不自清理，长期数 GB 级残留。
19. 文档/注释前提过时：`docs/ACCEPTANCE_HOOKS.md:29`（“脚本显式注入”）、`sales-metrics-cdp-verify.js:137-138`（“主进程才会把 userData 对齐”）、`index.ts:782-793` 与 `tests/unit/acceptance-isolation.test.ts:7-16`（“Electron 不认 --user-data-dir”）均与 Electron 44.11.6 实测矛盾，需纠正，否则错误前提会继续扩散。
20. 本次 WIP 未更新 `package.json` 版本（仍 0.9.78）与 `docs/RELEASE_NOTES.md`；若按 v0.9.79 发布需补。
21. `daren-invite.PATCH.md` 的“验证”一节声称有 mock 达人广场 harness，仓库内没有对应可复现脚本（**待确认是否在仓库外**）。

---

## 五、审查期间已被修掉 / 已核对成立的项

> v3→v4 期间并发实现方补入以下改动，本报告不再把它们计为遗留问题（均已回读核对）。

1. **document-start 安装失败不再永久降级**：新增 `ensureDocumentStart()` 去重入口（`fingerprint-injector.ts:891-902`），`did-navigate` 改为“`reg.attached && reg.scriptId` 才跳过”，失败时下次导航重试（`:816-830`）；`refreshFingerprintTargets` 先 await 在跑的安装再撤旧脚本（`:990-999`）。此前“attached 为真但 scriptId 为空 → 永不重装”的问题已不成立。
2. **验收脚本统一剥 `ELECTRON_RUN_AS_NODE`**：v4 把剩余手工拼 env 的脚本全部改用 `childEnv()`；我复核 `tools/acceptance` 下所有 spawn Electron 的脚本已无“未剥/未用 childEnv”的残留（本会话宿主正是 `ELECTRON_RUN_AS_NODE=1`，该问题真实存在过）。
3. **客服红点语义调整为“暂停 + 保留最后读数”**：`customer-message-monitor.ts:499-536` 在 start/stop/pauseForAppLock 广播新事件 `CUSTOMER_SERVICE_MONITOR_STATE_CHANGED`（`packages/shared/src/contracts/ipc.ts` 新增），渲染层 `workspace.ts:238` 订阅、`DashboardView`/`DashboardBrowserSurface`/`notification-center` 标注“监控已暂停，显示最后读数”。停止后不再把未读清零，而是保留最后读数并显式标注——比 v3 的“停止即清零”更符合“未读是平台口径”的语义。
4. **快手 sentRest 成功日志措辞**：改为“按平台‘部分失败’弹窗+抽屉关闭推断”，不再把未逐条确认写成逐条成功（`invite.js:2314-2320`）。
5. **`sourceApp()` 的 out/ 陈旧校验**：`app-launch.js:47-95` 已实现 `newestSourceMtime` 比对（m2 阶段 2 之前只有注释/测试声称，实现于审查期间补上），行为符合“不拿旧主进程产物跑出假 PASS”。

---

## 六、经核对“没有问题 / 修复成立”的项（避免误报）

1. **Electron 44.11.6 实测：`--user-data-dir=` 已被 Electron 原生映射到 `userData/sessionData/logs/crashDumps`**。我用打包 0.9.78（旧代码，只在 `SHOPILOT_ACCEPTANCE=1` 时对齐，本次未设该变量）+ 把 `APPDATA/LOCALAPPDATA` 重定向到临时目录 + `--user-data-dir=<临时目录>` 实测：`shopilot.db/-shm/-wal`、`Crashpad`、`GPUPersistentCache` 全部落在 `--user-data-dir` 内，重定向后的 APPDATA 为空。→ 不存在“DB 隔离但 Chromium 缓存写真目录”的分裂；`index.ts` 新块在当前 Electron 上是兜底/空操作（见 P2-8 的边界）。
2. **首次导航等待钩子的时序成立**：`registerWebview` 先 `attachGuestWebContents`（内部 `registerFingerprintTarget`，`window-browser-core.ts:1039`）再 `waitForFingerprintReady`（`:812-823`）；客服 guest 在 `did-attach-webview` 注册（`main/index.ts:388`）后才由渲染层 `prepare` 等（`customer-service-handlers.ts:26-31`）；后台页、独立窗口、客服监控页都在 `loadURL` 前等。五条链路均正确。
3. **验收断言对新 Worker 字段的容忍度**：`m1-cdp-verify.js:191-192`（`length>=4`）、`m2-cdp-verify.js:231-232`（`every(state in verified|unverified)`）、`extensions-cdp-verify.js:331-337`（只筛 4 个字段）都不会被新增的 6 个 Worker 项打破；UI 摘要文案已同步（`DashboardBrowserSurface`/`UnifiedStorePage`）。
4. **吐司宿主迁到 `App.vue`**：`.ui-toast-host` 样式是全局 `styles/components.css`（fixed 定位），`--z-toast:1100 < --z-lock:9999`，层级正确，无样式丢失。
5. **`runWithSalesMetricsSchedulerHeld`**：`inFlight` 检查与 `stopSalesMetricsScheduler()` 之间没有 await（无竞态窗口）；回滚未完成（`BACKUP_RESTORE_ROLLBACK_FAILED`）时不重启调度器，与“不要再写数据”的既有提示一致；恢复备份后调度器回到原状态（修复了“恢复后采集一直停摆”）。
6. **`closeTab` 的落库清理**：只按 `id + store_id` 删行，内部/采集页不落库（`saveTabToDatabase` 跳过 internal），worker 页在删行前分流，DELETE 幂等。
7. **`profile-manager` 摘要现算**：与建店查重共用同一个 `profileConfigDigest`（9 列同源），旧摘要不会再影响“指纹独立”判定；`profile-isolation-repair` 写回的摘要不参与读取路径。
8. **经营总览“当前窗口”过滤**：`overview-collected-period.ts` 与 `salesMetricsPeriodBounds` 语义一致（TODAY/YESTERDAY 精确匹配窗口结束日、滚动窗口容 1 天、DST 留 1 小时余量），跨午夜/边界用例有单测。
9. **`e.source === window` 的 bridge 校验不会误拦合法消息**：bridge 经 `bridge-loader.js` 注入主世界、CSP 兜底 `chrome.scripting.executeScript` 目标主帧、`all_frames:false`，隔离世界对同帧 `event.source === window` 成立。
10. **`appArgs()` 缺 userData 即抛错**：全仓 27 处 `appArgs(`（24 处生产 + 3 处单测）逐一核对，生产调用均传非空绝对 userData；直连 spawn 的脚本（custom-task-real-click、customer-service-switch、engine-security-fixes、store-drag、chat-image、product-main-image、store-import、m4 等）也都带 `--user-data-dir`；`sales-metrics-*` 三个真实数据探针在 `REAL_DATA_PROBES` 白名单内且有文件头说明。
11. **生产构建不会因 `childEnv()` 默认注入 `SHOPILOT_ACCEPTANCE=1` 而打开后门**：`pnpm dist` 产物里门禁已在构建期折叠为 `if (!isPackaged) return true; return false;`（asar 反查实测）。

---

## 七、最小修复清单（按优先级）

1. `invite.js`：`completeManualSend` 两处入口与点击前加停止检查，恢复 running 前确认未被停止（P1-1）。
2. `invite.js`：`handleKsPostSend` 点「继续发送邀约」前重查停止（P1-2）。
3. `invite.js`：同行流程用一次性 hop 令牌（或拒绝 reload）杜绝刷新/重启自动续发（P1-3）。
4. `invite.js`：统一 `parseDailyLimit`，0/空/非法一律视为已达上限（P1-4）。
5. `invite.js`：发送点击后的结算不因 stopping 中断；无法确认时记“结果未知”而不是失败（P1-5）。
6. `agent-memory.ts`：迁移只在默认 userData 下执行、禁止 `rmSync` 外部真实目录（P1-6）。
7. `acceptance-isolation.test.ts`：重写为“按 spawn 调用 + 真实参数”校验并覆盖 `tools/**`（P1-7/P2-10）。
8. `agent-service.ts`：恢复备份前复用 IPC 的活动任务门禁（P2-6）。
9. `fingerprint-injector.ts`：检查 Worker 注入的 `exceptionDetails`、`readOverrides` 包 try/catch（P2-5）。
10. `index.ts`：`--user-data-dir` 解析收敛（`path.resolve`、空值 fail-closed、取最后一项），并纠正“Electron 不认该开关”的注释叙事（P2-8/P3-19）。
11. 验收：m2 阶段 1 固定源码运行器或断言验收构建；`sales-metrics-cdp-verify` 的 `rmSync` 加 tmpdir 前缀校验（P2-7/P2-9）。
12. 其余 P3 按需处理；发布前补版本号与 RELEASE_NOTES。

---

## 八、验证与复现

**门禁（工作区根目录）**
```powershell
pnpm.cmd run typecheck
pnpm.cmd run typecheck:tests
pnpm.cmd run lint:ci
pnpm.cmd test
```
结果见 `artifacts/deep-review-20261206/gates3.log`（含快照 hash；`gates.log`/`gates2.log` 为 v1/v3 快照）。

**邀约扩展（不真发）**：在页面文档开头注入捕获阶段拦截器，把「确认发送 / 发送邀请 / 继续发送邀约 / 批量邀约」的点击全部 `stopImmediatePropagation()+preventDefault()` 并记录，再按 §二 的触发条件操作；全程不会真正发出邀约。
```js
document.addEventListener('click', e => {
  const b = e.target.closest && e.target.closest('button,[role="button"]')
  const t = b && (b.textContent || '').replace(/\s/g, '')
  if (b && /确认发送|发送邀请|继续发送邀约|批量邀约/.test(t)) {
    e.preventDefault(); e.stopImmediatePropagation();
    (window.__blockedSends = window.__blockedSends || []).push(t)
  }
}, true)
```
- V1（P1-1）：造出补全弹窗 → 点「补全后继续发送」→ 300ms 内 `DY.engine.stop()` → 看 `__blockedSends` 是否记录「确认发送」、`DY.engine.state` 是否变回 `running`。
- V2（P1-2）：快手弹窗出现瞬间 `DY.engine.stop()`，1s 后看 `__blockedSends`。
- V3（P1-3）：同行流程跳到某位达人主页、发送前 F5，重复 2 次；确认是否仍自动进入发送步骤。
- V4（P1-4）：`#dyDailyLimit` 设为 0 / 清空后保存，`chrome.storage.local.get` 确认落库值；对比主循环与同行分支行为。
- V5（P1-5）：mock 快手抽屉，`sendBtn.click()` 后 300ms `DY.engine.stop()`，断言 `todayCount/getInvited` 是否漏记。

**P1-6 复现（安全版）**：把 `APPDATA` 指向临时目录 → 在其中伪造 `ShopPilot\agent-memory` 文件 → 用隔离 `--user-data-dir` 启动当前构建 → 观察日志“Agent 记忆目录已迁移”并检查旧目录被删。不要对真实 APPDATA 做。

**主应用需真机的两项**
- V9（OOPIF 覆盖）：店铺页嵌入一个跨进程 iframe（不同站点），用 CDP 在 iframe 执行上下文读 `navigator.hardwareConcurrency/language`，确认是否等于档案值或宿主值。
- V10（拦截器）：真机重页面（大量 Worker/iframe）观察首屏时间，评估 1.5s 兜底暂停的影响。

**m2 阶段 1 假失败复现（P2-7）**
```powershell
# 前提：release/win-unpacked 是 pnpm dist 的生产构建（当前就是）
node tools/acceptance/m2-runner.js stage1
# 预期：proxy:test 相关断言失败（SHOPILOT_PROXY_ECHO_URL 被门禁忽略、https 走本地 HTTP 代理）
```

---

## 九、审查边界

- 未执行任何真实邀约、未连接真实平台、未跑打包态 CDP 验收；本报告不替代 `run-acceptance.ps1` 与真机复验。
- 审查期间工作区存在并发实现改动（v1→v4，最终 hash `13D44C31…`，门禁前后一致）；若 WIP 继续变化，需按 §八 命令复跑并对新 diff 增量复核。
- 达人邀约扩展是单文件 IIFE、强依赖 DOM/chrome API，现有单测只能做结构断言；P1 结论来自代码路径分析 + 拦截器复现方案，建议后续补行为级单测（jsdom + 内存 `chrome.storage`）。
- 两路并行深审的原始记录（含证据实验编号、清单）由子审查产出，本报告已逐条复核关键结论；`artifacts/deep-review-20261206/` 保存 v1/v2/v3/v4 diff 与三次门禁日志。

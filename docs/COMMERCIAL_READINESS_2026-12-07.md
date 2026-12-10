# ShopPilot 商用化评估与下一步（2026-12-07）

> **范围**：本文件只回答一个问题——按“电商指纹浏览器 + 多平台聚合”的商用标准，当前还差什么。
> 不是功能宣传页，也不替代真机验收。代码事实以当前工作区（v0.9.79）为准。
>
> **本轮前提**：原定的验收方 zcode 在 02:35 因模型账户余额不足无法执行（同一问题已在群里如实报错），
> 所以本轮由 OpenCode 完成开发 + 本地门禁自检；**独立验收仍然缺位**，下面标注“需真机”的项都还没有结论。

---

## 一、这轮实际改了什么

### 1. 已修（代码 + 单测）

| 项 | 位置 | 说明 |
|---|---|---|
| OffscreenCanvas 指纹噪声失效 | `apps/desktop/src/main/browser/fingerprint-injector.ts` | 旧实现拿 `CanvasRenderingContext2D.getImageData` 去 call `OffscreenCanvasRenderingContext2D`，WebIDL brand check 会抛 `Illegal invocation`，整条 Offscreen 噪声路径静默回落到宿主真实像素。现按接口分别保存原生方法并分别打补丁；新增 2 条行为级单测（独立接口、只扰动一次、±1 幅度）。 |
| 客服监控启动态错报 | `customer-service-handlers.ts`、`customer-message-monitor.ts`、`workspace.ts` | 监控状态事件只在变化时发；渲染层重载/重启后收不到历史事件，工作台会把“正在监控”画成“已暂停，显示最后读数”。新增 `customerService:monitorState:get` 主动对齐。 |
| 达人邀约扩展 P1（停止后仍发送 / 刷新自动续发 / 每日上限口径） | `assets/browser-extensions/daren-invite/content/invite.js` | 12-06 审查的 5 条 P1 已落地：发送点击前重查停止、人工补全发送受停止约束、同行流程一次性 hop 令牌 + 拒绝 reload/back_forward、`parseDailyLimit` 统一口径、快手停止后的结算记“结果未知”而不是失败。 |
| 隔离实例误删真实 Agent 记忆 | `agent-memory.ts` | 带 `--user-data-dir` 时跳过迁移；迁移只复制、不删除老目录。 |
| 恢复备份缺少活动任务门禁 | `agent-service.ts` | 与设置页 IPC 复用同一道 `BACKUP_RESTORE_BUSY` 门禁；换库期间停采集调度，结束后恢复。 |
| `--user-data-dir` 边界 | `index.ts` | 相对路径转绝对、空值 fail-closed、多个同名参数取最后一个；不再静默回落真实数据目录。 |
| 指纹注入 Worker/iframe 覆盖 | `fingerprint-injector.ts` | Worker 启动拦截、document-start 失败可重试、`exceptionDetails` 留痕、debugger 回调数据库读取容错。 |
| 重复注册监听泄漏 | `fingerprint-injector.ts` | 同一 `(storeId, tabId)` 重复注册时先彻底注销旧目标，摘掉 `dom-ready` / `did-navigate` / `detach` 监听，避免每次导航被多个闭包重复探测与注入；单测断言监听数量不增长。 |

### 2. 12-07 深审补充修复（独立子审查发现，均已代码修复；可行为单测的已补用例，纯主进程集成路径以源码断言覆盖）

| 项 | 位置 | 说明 |
|---|---|---|
| 代理凭据被站点 401 骗取 | `session-manager.ts`、`proxy-challenge.ts` | 以 `authInfo.isProxy` 三态为准；站点伪造 `Proxy-Authenticate` 时不再注入代理账号密码。 |
| UA-CH 高熵头全量伪造 | `session-manager.ts` | 高熵提示只在源站 `Accept-CH` 索取且 HTTPS 时发送；低熵三项保持每请求发送。 |
| Accept-CH 只收 document 响应 | `session-manager.ts` | 监听不能按 `mainFrame/subFrame` 过滤：XHR/fetch 等任意 HTTPS 响应里的 Accept-CH 真 Chrome 都会记住；空 Accept-CH 按规范清空旧记录。 |
| ChromeOS / uaFullVersion 自洽 | `fingerprint-injector.ts`、`session-manager.ts` | CrOS UA 的 UA-CH platform=Chrome OS、高熵常量 14500 与 `navigator.platform=Linux x86_64` 同源（JS 与请求头共用 `highEntropyValuesForPlatform` 一张表）；`getHighEntropyValues(['uaFullVersion'])` 与 `Sec-CH-UA-Full-Version` 头同值。 |
| 导出/导入先于代理与指纹就绪 | `session-storage.ts` | 后台页首次导航前等待 Session/代理与 document-start 钩子完成，避免平台 origin 在宿主环境下被打开。 |
| 导入的 Cookie 被旧快照覆盖 | `session-exporter.ts` | 写导入 Cookie 前先作废旧快照（localStorage 阶段会顺带触发 restore，只“先恢复”挡不住恢复失败后重试）；否则旧 Cookie 会回灌覆盖新登录态。导出方向相反：先恢复快照再读 Cookie，补上仅存于快照的会话级 Cookie。 |
| 导入的 host-only Cookie 被放宽到子域 | `session-package.ts`、`session-exporter.ts`、`session-persistence.ts` | Electron 传 `domain` 会规范化成带前导点的域 Cookie；导出/快照现在携带显式 `hostOnly`，导入与重启恢复以此为准（旧包/旧快照回退到前导点推断），host-only 一律省略 `domain`，避免登录凭据被发到子域。 |
| 会话包形状校验 | `session-package.ts` | 包是不可信输入：`cookies` 必须是数组且**每条字段类型合法**、`profile` 必须是对象，否则明确拒绝；不再让确认框 `payload.cookies.length`、导入循环或 `updateProfile` 处理非法类型。 |
| 恢复 localStorage 先校验 origin | `session-storage.ts` | `loadOrigin` 校验后页面仍可能被鉴权重定向；写入脚本现在先比对 `location.origin`，不匹配直接跳过，绝不把包里的键写进另一个站点。全部 `setItem` 都失败（配额/被禁）时按失败站点计，不再显示“已恢复”。 |
| 窗口大于档案屏幕 | `fingerprint-injector.ts` | 屏幕值以窗口外框为下限实时抬高；环境校验同口径并提示“档案屏幕小于窗口”。 |
| 视口/方向改写落在原型 | `fingerprint-injector.ts` | `visualViewport` / `screen.orientation` 的 getter 定义在原型上（避免 `hasOwnProperty` 检出注入）；方向按 `screen` 尺寸而非窗口形状判断。 |
| WebGL 像素可绕过噪声 | `fingerprint-injector.ts` | 主线程与 Worker 的 `readPixels` 增加 RGBA/UNSIGNED_BYTE、≤1M 像素的 ±1 确定性噪声。 |
| Worker 的 OffscreenCanvas 2D 漏噪声 | `fingerprint-injector.ts` | Worker 里 `getContext('2d')` 返回 `OffscreenCanvasRenderingContext2D`，旧代码只补 `CanvasRenderingContext2D`（Worker 中不可用），`getImageData` 仍读宿主真值；已单独打补丁，`convertToBlob` 用原生方法避免 ±2。 |
| IPv6 代理体检通过但开店失败 | `proxy-manager.ts`、`proxy-host.ts` | 校验主机名并统一归一化；IPv6 进 `proxyRules` 自动加方括号。旧版带方括号的 IPv6 记录只改备注时按归一化比较，不再被误判为换出口而清空凭据。 |
| 代理出口 host 比较口径 | `proxy-scope.ts`、`proxy-manager.ts` | 凭据复用与出口冲突统一去空白/方括号/大小写后比较；旧版带方括号 IPv6 记录不能再被当成另一个出口绕过隔离或漏带凭据。 |
| SOCKS5 应答拆包解析错误 | `proxy-socks5.ts`、`proxy-manager.ts` | 旧实现按 `buffer[0]` 取域名长度，长度字节未到时 `skip=NaN` 直接放行，后续请求写进未读完的应答；改为纯函数按 ATYP 计算总长，未读齐继续等待，非法 ATYP 明确报错。 |
| 代理体检缓冲无上限 | `proxy-manager.ts` | 响应体上限 256KB、CONNECT/SOCKS5 握手缓冲上限 64KB，超限立即中止；恶意代理不能用持续流绕过空闲超时耗尽内存。 |
| 代理一次失败永久卡住 Session | `session-manager.ts`、`window-browser-core.ts` | 失败配置可重试；扩展加载不被代理失败连坐；开店失败状态收口为代理错误/离线。 |
| 语言列表重复 `en-US` | `browser-language.ts` | `navigator.languages` 与 `Accept-Language` 共用同一口径，英文主语言不再重复。 |
| 主进程环境字段缺少校验 | `profile-validation.ts` | 语言/分辨率/色深/核数/WebGL 字符串在 IPC 入口校验；UA 只接受桌面 Chrome/Chromium。 |
| 改指纹打断后台任务 | `fingerprint-injector.ts` | 只 reload 活动标签；后台采集/监控/独立窗口下次导航生效。 |
| 后台批量下载阻塞主进程 | `session-manager.ts` | 无可见焦点窗口时不弹同步目录框，落默认下载目录。 |
| 验收隔离防线 | `tests/unit/acceptance-isolation.test.ts` | 改为按“启动调用 + 真实参数”扫描 `tools/**`，不再因文件里没写 userData 字样而静默放过裸启动脚本。 |

### 2. 本地门禁（2026-12-07）

| 门槛 | 结果 |
|---|---|
| `pnpm run typecheck` | 0 error |
| `pnpm run typecheck:tests` | 0 error |
| `pnpm run lint:ci` | 0 error / 1010 warnings（预算 1145） |
| `pnpm test` | 178 文件 / 1834 用例全绿（本轮新增 OffscreenCanvas / WebGL readPixels / UA-CH / 代理校验等行为用例） |
| `git diff --check` | 干净 |
| `pnpm build` | 通过（electron-vite build，2026-12-07） |
| 验收构建 + CDP | Chrome 外壳 **23/23**、店铺严格隔离 **9/9**、店铺环境配置 **8/8**、客服切换 **ALL_PASSED**（2026-12-07，`release/win-unpacked` 验收构建） |

以上只能证明**本地逻辑与构建**，不能证明真实平台风控、代理链路、打包安装与真实账号流程。

---

## 二、商用硬门槛（按阻塞程度排序）

### A. 发布与信任（不解决就不能对外卖）

1. **Windows 代码签名证书**：当前产物是 `INTERNAL_BUILD`，SmartScreen 会拦、企业客户不会装。
   配置入口已就绪（`docs/RELEASE_SIGNING.md`，凭据只走环境变量），缺的是证书本身。
2. **更新源与回滚**：自动更新已接 GitHub Releases，但需要确认发布仓库归属、私钥/令牌管理、
   stable/beta 通道的实际上线演练；商用还需要“坏版本可回滚”的演练记录。
3. **许可证/激活（产品决策）**：当前没有授权、试用期、设备绑定或离线激活。要不要做、按年/按设备/按店铺数，
   是商业决策，不应由开发擅自加。没有它，软件可以被直接复制分发。
4. **隐私与合规文本**：采集的是商家后台经营数据与客服会话摘要；需要隐私政策、数据处理说明、
   备份加密说明、卸载保留数据说明。当前只有技术实现，没有对外文本。

### B. 指纹浏览器的“可信度”（决定客户是否敢把店挂上来）

5. **真实风控站点回归**：至少用 browserleaks / CreepJS / iphey / 平台自身登录页做一轮，
   验证 UA、UA-CH、WebGL、Canvas、Audio、时区、语言、屏幕、Worker、iframe 全部自洽。
   本项目已有 `profile:verify` 逐字段实测，但没有“第三方站点体检”这一层。
6. **代理与地理一致性**：时区/语言目前是建店时的固定值，**没有和代理出口国家联动**；
   `proxy_checks.geo_country` 字段存在但一直写 `null`。用中国代理 + `Asia/Shanghai` 没问题，
   一旦客户用海外代理或跨境店，时区/语言就会和出口 IP 矛盾——这是风控最常抓的一条。
7. **WebRTC 本机 IP**：已对每个店铺页设置 `disable_non_proxied_udp`，但还没有“页面内实测
   RTCPeerConnection 是否泄漏本机/内网 IP”的体检项；商用产品通常会把这条做成开店前检查。
8. **浏览器内核多样性**：所有档案共用同一个 Electron/Chromium 内核，UA 也只报本机版本。
   竞品通常提供多内核版本；这属于架构级投入，不是一轮能补的。
9. **字体/TLS/JA3 等高级指纹**：当前未覆盖。对国内四家平台是否必要，需要真机风控数据判断，
   不建议在没有证据前堆功能。

### C. 多平台聚合的“商用完整度”

10. **真实账号全链路**：登录态检测、订单/售后、发票中心、涉税信息、经营指标、客服未读，
    每一项都需要在四家平台的**真实已登录店铺**上逐条验收；当前文档里大量条目是
    “已实测 / 未实测 / 来源未验证”混合状态，商用前必须把“未实测”清零或明确不承诺。
11. **平台改版韧性**：DOM 采集依赖锚点，平台一改版就会失败。已有失败态与“不猜选择器”原则，
    但缺少**改版告警**（例如连续 N 次 `PAGE_CHANGED` 主动提示）与采集健康度面板。
12. **多店批量操作**：批量开店、批量绑代理、批量登录检测已有；批量导入/导出、批量环境体检、
    批量任务编排还可继续补，但这属于“好用”，不是“能不能卖”。

### D. 工程与运维

13. **崩溃/错误可观测性**：本地日志与诊断包已有，但没有远程崩溃聚合；商用客服无法只靠用户截图排障。
    引入任何远程上报都要先过隐私评审。
14. **数据迁移与降级**：已有迁移前备份与完整性校验；还需要“跨大版本升级/降级”的演练矩阵。
15. **验收独立性**：本轮 zcode 缺位，所有结论都是开发自检。商用发版前必须恢复“开发/验收分离”。

---

## 三、建议的下一步（按投入产出）

| 优先级 | 事项 | 产出 | 依赖 |
|---|---|---|---|
| P0 | 代码签名证书 + 一次真实 NSIS 安装/升级/卸载演练 | 可对外分发的签名安装包 | 证书（老板提供） |
| P0 | 恢复独立验收（zcode 或人工），跑 `run-acceptance.ps1` + 四平台真实账号清单 | 验收报告 | 模型额度/真实账号 |
| P1 | 代理出口国家 → 时区/语言联动（先做“检测到矛盾就提示”，不自动改历史店） | 海外代理不再自相矛盾 | 可用的 IP 地理库/接口 |
| P1 | 开店前环境体检：指纹逐项 + WebRTC 泄漏 + 代理出口 + 登录态，一页给结论 | 客户自助排障 | 真机回归 |
| P1 | 采集健康度与改版告警（连续失败/页面结构变化主动提示） | 降低售后成本 | 现有失败态 |
| P2 | 许可证/激活与隐私文本 | 可商业化交付 | 商业决策 |
| P2 | 远程崩溃聚合（先做本地“一键导出诊断包”的可用性打磨） | 售后效率 | 隐私评审 |

---

## 四、本轮没有做的事（避免误解）

- 没有执行任何真实邀约、没有连接真实平台账号、没有跑打包态 CDP 全量验收。
- 没有改平台采集锚点、没有新增平台、没有动代理计费/账号体系。
- 没有做代码签名、没有发版上传；`package.json` 只升到 `0.9.79` 作为本轮工作区版本。
- 没有替老板做“要不要收费/怎么收费/采集哪些数据”的商业决定。
- **仍未修（已知）**：`Intl.DateTimeFormat().resolvedOptions().locale` 仍跟随宿主而非档案语言（需要更完整的 locale 注入，风险高于本轮范围）；`window.open` 一律转标签页、没有 opener，OAuth/SSO 弹窗仍可能不兼容；OOPIF 与 Service Worker 的指纹覆盖需要真机复验；浏览器内核版本仍单一；手工填写 macOS/Linux UA 时引擎仍是 Windows Chromium，字体/GPU/平台特性仍会露出矛盾（商用前应限制为 Windows UA，或补对应平台内核）。


---

## 五、复现命令

```powershell
cd D:\code\电商浏览器
pnpm.cmd run typecheck
pnpm.cmd run typecheck:tests
pnpm.cmd run lint:ci
pnpm.cmd test
pnpm.cmd build
```

OffscreenCanvas 噪声的行为级用例：

```powershell
pnpm.cmd exec vitest run tests/unit/fingerprint-inject.test.ts
```

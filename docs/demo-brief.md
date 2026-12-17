# Shake Rush v0.1.2 · 开发任务书（连点 / 摇一摇二选一 + 频率走势图）

版本：**v0.1.2** ｜ 协议唯一契约：`docs/protocol.md` ｜ 服务端已按新协议实现：`server.js`

## 本次修正与新增（用户原话要点）
1. **连点与摇一摇是两种并列、可选的加速方式**：玩家在赛前选择「连点加速」或「摇一摇加速」其中之一；**不是加成、不能叠加、不能混用**。上一版把摇一摇做成“连点之外的加成/手动蓄力”是理解错误，本次彻底移除加成与“手动蓄力”。
2. **配速匹配**：两种模式分别按满速频率归一化到同一速度曲线：`tap` 满速 8 次/秒，`shake` 满速 6 次/秒（服务端 `config.modeFullRates`），满速都对应最高 8.5 m/s；`target = clamp(rate / fullRate(mode), 0, 1)`。
3. **连点实时频率**：连点模式在手机比赛中显示自己的实时手速（次/秒）；**摇一摇模式在比赛过程中不显示频率数字/走势图**（摇的时候没法看）。
4. **结算走势图**：结果页给频率走势图——连点看手速走势，摇一摇看摇速走势（两者都有）。手机结果页显示自己的走势图 + 均值/峰值；大屏结果页展示所有玩家的频率走势（建议归一化为节奏强度 0–100%）并显示各玩家的模式与原始均值/峰值（次/秒）。
5. 其余（200m / 30s / 首名冲线后 5 秒收尾 / 冲线看时间未完赛看距离 / 体育转播赛马 / 无长按加速）保持 v0.1.1 行为。

## 协议变化摘要（详见 docs/protocol.md）
- `config`：移除 `tapRateCap/tapWindowMs/shakeBonusFactor`，新增 `rateWindowMs: 750`、`modeFullRates: { tap: 8, shake: 6 }`。
- 玩家新增 `mode: "tap" | "shake"`（加入默认 tap；大厅内可发 `{"type":"player:mode","mode":"tap"|"shake"}` 切换，开赛锁定，非 lobby 返回 `MODE_LOCKED`）。
- 控制包改为 `{"type":"player:control","events": n}`（20Hz；`events` = 距上一包新增的有效事件数：tap=按下次数，shake=有效摇动峰值次数；整数 0..12；空闲发 0）。没有 `taps`/`shake`/`button` 字段。
- `state`/`tick` 玩家字段：移除 `tapRate`/`shake`，新增 `mode`、`rate`（当前模式有效频率，次/秒，封顶为该模式满速）；`state` 的 `finished` 阶段额外带 `rateHistory: [{t, rate}]`、`avgRate`、`peakRate`（其他阶段为 `[]`、`0`、`0`）。`tick` 不带 history。
- 服务端每秒采样一次 `rate`（冲线/结束时补末次采样）；均值按时间加权，峰值为采样最大值；冲线后不再采样。详见协议 §2.3。

## 文件归属（严禁改别人的文件）
| 角色 | 文件 |
|---|---|
| Lead | `server.js`、`docs/*`、`README.md`、`CHANGELOG.md`、`package.json`、`tests/e2e.test.mjs` 由 QA 改 |
| 手机端 | `public/play.html`、`public/css/play.css`、`public/js/play.js`、`public/js/play-motion.js`（可加 `public/js/play-*.js`） |
| 大屏端 | `public/screen.html`、`public/css/screen.css`、`public/js/screen.js`、`public/js/screen-track.js`、`public/js/screen-horse.js`、`public/js/screen-audio.js`（可加 `public/js/screen-*.js`） |
| QA | `tests/**`、`docs/qa-report.md`、`test-results/**` |

测试用独立端口（避免 8080/8443，别动根目录 .cert）：PowerShell 示例 `$env:PORT='18480'; $env:HTTPS_PORT='18443'; $env:NO_HTTPS='1'; node server.js`。

## 一、手机端（`/play`）

### 必须实现的 UI / 交互
1. **赛前大厅的加速方式选择**（核心）：
   - 在 `#view-lobby` 内提供醒目的二选一控件：`#mode-switch` 内放两个按钮 `#mode-tap`（文案如“连点加速”）与 `#mode-shake`（文案如“摇一摇加速”）；当前选中态用 class/aria-pressed + 文案明确显示；旁边显示一句说明：“两种方式二选一，满速难度已匹配，开赛后不可切换”。
   - 切换模式发送 `{"type":"player:mode","mode":...}`；根据服务端 `state` 中自己的 `mode` 渲染（重连/刷新恢复模式）。开赛后（countdown/racing/finished/wait 等）不能切换；大厅中每次切换后等 state 或直接更新选中态。
   - `tap` 默认可用；`shake` 仅在体感可用时允许：
     * `isSecureContext === false` 或 `DeviceMotionEvent` 不存在 → `#mode-shake` 置灰禁用并显示提示“当前连接/浏览器不支持摇一摇，请用连点加速”（不得让用户卡在 shake 模式）。
     * iOS 等有 `requestPermission` 的浏览器：用户点击 `#mode-shake` 的**同步 click 回调**里直接调用 `engine.requestPermission()`；授权成功后再发送 `player:mode: shake`；拒绝/失败则**留在 tap 模式**并显示中文提示/重试入口。若已授权，直接切换。
     * 无 `requestPermission` 的浏览器：点击 `#mode-shake` 时调用 `engine.start()/requestPermission()` 开始监听并切到 shake（引擎无事件 2.8s 会给出提示；若之后发现不可用，提示用户切回连点；大厅内可随时切回 `#mode-tap`）。
     * 等待大厅（`#view-lobby`）可保留/调整体感状态说明与“开启体感”按钮（如保留 `#lobby-sense-btn`），用于 shake 模式授权/测试；但**移除旧 `#lobby-tap-btn` 手动点按蓄力测试/手动加能量**（不再存在手动蓄力概念）。
   - 玩家切换模式后大屏（通过 state）会看到；手机等待页/比赛页可显示当前模式小标签（如 `#race-mode` = “连点” / “摇一摇”）。
2. **比赛界面（`#view-race`）按模式切换，互斥显示**：
   - 公共 HUD 保留：`#race-name`、`#race-rank`、`#race-total`、`#race-round`、`#race-timer`、`#timer-cap`、`#race-distance`、`#race-dist-total`（200）、`#race-speed`、`#race-ring`/`#race-energy-num`（仅 shake 模式可用于非数值脉冲反馈，tap 模式不要显示能量环）、`#countdown-overlay`、`#finish-overlay`、`#closing-banner` 等。
   - **tap 模式**：
     * 保留左右两个大点击区 `#tap-left`、`#tap-right`（每次 `pointerdown` 计 1 个待发事件；长按不连续计；键盘 Space/J/F 每次非 repeat 按下计 1 个）；
     * 显示实时手速 `#race-tap-rate`（如 `8.0 次/秒`，本地最近 750ms 窗口，上限 8；这是用户要求保留的实时频率显示）；
     * 不出现摇一摇操作区/能量环/手动蓄力。
   - **shake 模式**：
     * 不显示 `#tap-left/#tap-right`（移除或隐藏，确保不可见且不响应）；用醒目的摇动操作区 `#shake-zone`（提示“握紧手机，快速左右摇动！”+ 非数值的脉冲/波纹/马匹奔跑氛围反馈）；
     * **比赛过程中不显示任何频率数字或走势图**（`#race-tap-rate` 隐藏/为空；不要写“摇速 x.x 次/秒”；不渲染 chart）；
     * 设备运动引擎每次 `onShake` 回调在 `mode==='shake' && racing && !finished && visible && focused` 时累计 `pendingEvents++`（不读取/不使用能量作为速度）；
     * 若刷新后在 shake 模式但 iOS 权限未授权：在 `#shake-zone` 内显示 `#race-sense-btn`“开启体感继续”，点击同步调用 `requestPermission()`；授权成功后恢复；拒绝则提示“请在下一轮大厅改用连点模式”（开赛后不可切模式）；
     * 键盘调试：`S` 每按一次（非 repeat）在 shake 模式模拟 1 次有效摇动；tap 模式不响应 S。
   - **彻底移除**：`#btn-charge`、手动蓄力、`#pad-accel/#pad-charge` 及所有“按住加速/长按加速/组合加成/手动蓄力”的 UI 文案、aria-label、提示。
3. **控制包与生命周期**：
   - 仅当 `joined && phase==='racing' && !自己已冲线 && connected && 页面可见 && 有焦点 && body[data-view='race']` 时 20Hz 发送 `{type:'player:control', events: pendingEvents}`，发送后清零 pendingEvents；空闲发 `events:0`。
   - 离开 racing、冲线、blur、visibilitychange(hidden)、断线、pagehide、退出时停发并清零 pendingEvents；focus/visible 恢复后继续。
   - 冲线/收尾/结果逻辑、断线重连自动 `player:join`、刷新恢复（含 mode 恢复）保持现有行为；已冲线后停发控制包。
4. **结果页走势图（两种模式都要）**：
   - 在 `#view-result` 增加“频率走势”卡片（放在官方成绩列表下方或上方，保持 360×640 不横向溢出、关键内容可见；必要时允许该页纵向滚动，但不能挤掉下一轮倒计时/返回大厅）。
   - 元素：`#rate-chart`（canvas 或 svg，建议 canvas 并在渲染后设置 `data-point-count`、`data-mode` 属性）、标题 `#rate-chart-title`（tap：“手速走势”；shake：“摇速走势”）、`#rate-avg`（如 `6.8 次/秒`）、`#rate-peak`（如 `8.0 次/秒`）、可加 `#rate-mode` 标签。也可保留 `#result-finish-time` 等现有元素。
   - 数据：用 finished state 中自己的 `rateHistory`（`[{t, rate}]`）、`avgRate`、`peakRate`、`mode`；x 轴为时间 0..30s（曲线采样止于冲线/比赛结束；可画到 `max(30000, lastT)` 或 30s），y 轴 0..`config.modeFullRates[mode]`（8 或 6 次/秒）；用玩家颜色画折线+面积/渐变，标出均值线或峰值点，网格/坐标刻度清晰。无数据/空数组时显示“暂无采样”。
   - 均值/峰值直接显示服务端 `avgRate`/`peakRate`（单位 次/秒）；比赛中的实时手速上限用 `config.modeFullRates.tap`。
   - 可在结果头部/主卡显示“连点模式/摇一摇模式”标签。
5. **视觉**：沿用 v0.1.1 体育转播/赛马风；新增模式选择器与走势图卡片风格统一；无外链；昵称/文本仍只用 textContent。

### 手机端自测建议
- 真实 Chrome（playwright-core 已装；Chrome：`C:\Program Files\Google\Chrome\Application\chrome.exe`），390×844 与 360×640。
- 用 ws 当大屏主持人：加入→大厅切 `tap`/`shake`（检查服务端 state 的 mode 更新、开赛前可切、开赛后不可切）→ 开赛。
- tap：真实点击左右 pad → 服务端收到 events 计数、tapRate→rate=8 时 speed≈1；实时 `#race-tap-rate` 显示；长按只 1 个事件。
- shake：模拟 iOS permission granted + 合成 devicemotion（或键盘 S）→ 服务端 events、rate 按 6/s 满速；比赛界面无任何频率数字/chart（断言 `#race-tap-rate` 不可见、无 canvas 在 race view 显示）；大厅/结果页走势图出现。
- 结果页：完成两轮（一轮冲线、一轮未完赛），确认 `#rate-chart` 尺寸>0、`data-point-count` 与 state rateHistory 长度一致、均值/峰值文本与 state 一致、canvas 有非空像素；截图保存 `test-results/phone-v012/`。
- 不修改 server.js/docs/tests/package.json。若发现服务端 bug 记录 docs/agent-notes-phone-v012.md 并汇报。

## 二、大屏端（`/screen`）

### 必须实现的改动
1. **模式标识与实时频率**：
   - 玩家模式来自 `state`/`tick` 的 `mode`（`tap`=连点，`shake`=摇一摇）。
   - 大厅（参赛名单/选手入场 chip）显示每位选手的 mode 标签（如“连点”/“摇一摇”）；模式切换导致 state 广播时更新。
   - 左侧赛道信息条、底部实时榜单卡片、领奖台/成绩行：显示 mode 小标签；实时频率文案按模式区分：`tap` → “手速 x.x”（次/秒），`shake` → “摇速 x.x”（次/秒）；用 `player.rate`（不再读 tapRate/shake）。已冲线选手速度/频率显示 0（按现有逻辑）。
   - 其余实时逻辑（排名、差距、closing 收尾窗口、remainingMs、elapsedMs）保持。
2. **结算频率走势图（核心新增）**：
   - 在 `#results` 官方成绩层中新增“频率走势 / RATE TELEMETRY”图表区域：`#rateChart`（canvas 或 svg）+ 图例 `#rateChartLegend` + 无数据兜底 `#rateChartEmpty`（默认 hidden）。
   - 图表数据来自 finished state：每个玩家 `rateHistory`/`avgRate`/`peakRate`/`mode`。建议把所有玩家曲线按 `rate / fullRate(mode)` 归一化为“节奏强度 0–100%”同图对比（y 轴 0–100%，x 轴 0–30s 或最晚采样时间）；每条曲线用玩家颜色，可按名次/颜色区分；末尾可标记。坐标轴/网格/刻度简单清晰，无外链库（Canvas/SVG 手绘）。
   - 图例或成绩区域展示每位玩家（至少前三/全部 8 人，视布局）的模式与原始频率：`连点 · 均值 7.8 / 峰值 8.0 次/秒` 或 `摇一摇 · 均值 4.6 / 峰值 5.6 次/秒`；可在领奖台头像下的 meta 中加 `连点/摇一摇 · 峰值 x.x 次/秒`；完整成绩列表每行加 mode 徽标/峰值。
   - 结果页布局需同时容纳：官方成绩标题、前三领奖台（保留 `#podium1/2/3`、`.po-name`）、频率走势图、完整名次 8 行（`#boardList`）、自动回大厅倒计时 `#autoNextSec`、返回大厅按钮 `#resultsResetBtn`。1920×1080 与 1280×720 下均不得溢出/滚动条/互相遮挡；若空间紧张，请压缩领奖台高度/重排（如左列上半领奖台、下半走势图；右列完整成绩），保证三者都清晰可读。
   - 结果页 DOM 钩子必须保留：`#results.is-open`、`#resultsResetBtn`、`#boardList`、`#podium1/#podium2/#podium3`（每个含 `.po-name`，缺位 `.is-ghost`）、`#autoNextSec`、`#rcDigits`；新增 `#rateChart`（渲染后设 `data-series-count` = 玩家数/曲线数，空数据时隐藏并显示 `#rateChartEmpty`）、`#rateChartLegend`。
   - 所有 `rateHistory` 可能少于 30 点（冲线早/采样补点）；空/单人/全 0 数据都要优雅显示（空数据或全 0 仍可显示平线/空态）。模式切换/新一轮时清空重置图表。
3. 保持 v0.1.1 已有：赛马动画、体育转播包装、200m 镜头/迷你赛道、closing 收尾、results 冲线/未完赛展示、所有 DOM 钩子、无外链、XSS 安全、音效/全屏/重连等。
4. 不要改 server.js/docs/tests/package.json；若怀疑服务端 bug 记录 docs/agent-notes-screen-v012.md 并汇报。

### 大屏端自测建议
- 真实 Chrome 1920×1080 与 1280×720，ws 模拟 8 名玩家（分别 mode=tap/shake，不同 events 频率），走完 lobby（确认模式标签/切换）→ countdown → racing（确认手速/摇速文案与 rate 数值）→ closing → finished（确认 `#rateChart` 非空、`data-series-count` 与 `#rateChartLegend` 数据一致、各玩家均值/峰值与 state 一致；无 console/page error、无滚动条/溢出、布局无重叠）。
- 至少覆盖：混合模式（部分 tap、部分 shake）、全 tap、全 shake、全 0 数据/未完赛（可快速构造）。截图放 `test-results/screen-v012/`。

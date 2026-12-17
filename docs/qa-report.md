# Shake Rush · 摇摇狂奔 — 集成 QA 自动化验收报告（v0.1.2）

- 执行人：集成 QA 子代理 `qa-runner`
- 执行日期：2026-12-17（Asia/Shanghai）；最终全量运行窗口约 18:05:34 – 18:09:09
- 最终验收命令：`npm test`（= `node tests/run-all.mjs`，串行运行 `protocol` → `e2e`）
- **最终结论：全部通过 — 15 / 15 个用例通过（protocol 10 / e2e 5），0 失败，总耗时 215.1 秒（约 3 分 35 秒），退出码 0**
- 版本说明：被测版本 **v0.1.2**（赛马转播 · 连点 / 摇一摇二选一 · `player:mode` 开赛锁定 · `player:control {events}` · 结算频率走势图）。v0.1.1 / v0.0.0 的验收历史见文末附录。
- 本次 QA 改动范围：仅 `tests/protocol.test.mjs`、`tests/e2e.test.mjs`、`docs/qa-report.md`、`test-results/**`；未改动 `server.js`、`public/**`、`README.md`、`package.json`、`tests/run-all.mjs`、`tests/helpers/**`；未做 git commit/push。
- **未发现需要修复的业务 Bug（protocol / screen / phone 均 0 个功能性缺陷）；未创建 `docs/agent-notes-qa-v012.md`。**

---

## 1. 测试环境

| 项目 | 值 |
|---|---|
| 操作系统 | Windows 10（Microsoft Windows NT 10.0.19045.0） |
| Shell | Windows PowerShell 5.1.19041.5607 |
| Node.js / npm | v24.19.0 / 11.17.0 |
| 浏览器 | Google Chrome 158.0.8127.109（`C:\Program Files\Google\Chrome\Application\chrome.exe`），playwright-core 1.66.0 headless |
| 测试依赖 | playwright-core 1.66.0、ws 8.23.2 |
| 被测版本 | `package.json` 0.1.2；`server.js`（v0.1.2；最终验收时 Lead 仅更新过启动横幅文案，协议逻辑未变）；`public/**` 为 phone-tap / screen-horse / screen-rate-chart 完成后的最终 UI |
| 端口隔离 | protocol 使用 18920–18988 区间动态空闲端口，e2e 使用 18990 起端口；每个套件自起自停 `server.js` 子进程；不占用 8080/8443 |
| HTTPS 用例 | protocol 用例 09：`PORT` + `HTTPS_PORT` + 临时 `CERT_DIR`（`%TEMP%\shake-rush-qa\` 下，运行后已清理），不写入根目录 `.cert` |
| 局域网 insecure 用例 | e2e 用例 04：手机页通过 `http://<本机局域网IP>:<port>/play` 访问（`window.isSecureContext=false`），验证 HTTP 下摇一摇不可用；LAN IP 由 `/api/join-info.lanAddresses` 取得 |
| E2E 浏览器参数 | `--disable-gpu`、`--autoplay-policy=no-user-gesture-required`、`--disable-background-timer-throttling`、`--disable-backgrounding-occluded-windows`、`--disable-renderer-backgrounding`、`--disable-features=CalculateNativeWinOcclusion,IntensiveWakeUpThrottling`、`--no-first-run`、`--no-default-browser-check`、`--mute-audio` |
| 手机视口 | 390×844 与 360×640，`deviceScaleFactor=2`、`isMobile=true`、`hasTouch=true`、`locale=zh-CN`；**每台手机独立 BrowserContext（localStorage 隔离）** |

隔离与清理核查（最终运行后）：18920–18999 无遗留监听端口；无 QA 遗留的测试 node 子进程或 headless Chrome；临时证书目录已清空。工作区另有一个非本 QA 启动的 `node server.js`（开发预览用，根目录 `.cert` 属其所有），未做改动。

---

## 2. 测试资产与运行命令

| 文件 | 说明 |
|---|---|
| `tests/protocol.test.mjs` | 协议/服务端自动化验收 v0.1.2，10 个用例 |
| `tests/e2e.test.mjs` | 真实 Chrome 联调验收 v0.1.2，5 个用例（本轮全面重写：连点/摇一摇二选一、走势图、模式可用性、键盘/长按/刷新恢复） |
| `tests/run-all.mjs` | 串行调度、汇总结果并写 `test-results/qa/last-summary.json`（沿用未改） |
| `tests/helpers/{harness,http,server,client,ports}.mjs` | 沿用（未改动） |
| `test-results/qa/protocol.log` `e2e.log` `npm-test.log` `last-summary.json` | 最终 `npm test` 日志与机器可读汇总（UTF-8） |
| `test-results/qa/e2e-v012-standalone.log` | 单独运行 `node tests/e2e.test.mjs` 的日志（5/5，75.9s） |
| `test-results/qa/xss-lobby-text-*.png`、`phone-insecure-lobby-390x844.png`、`phone-permission-denied-lobby-390x844.png`、`phone-finish-overlay-tap-390x844.png`、`phone-closing-shake-390x844.png`、`screen-lobby-after-return-1920x1080.png`、`phone-lobby-after-return-390x844.png` | 安全/能力/过程证据截图（按“最终截图须干净昵称”的要求，XSS 证据不进入 final） |
| `test-results/final/*.png` | 16 张最终截图（见第 7 节；v0.1.1 旧图已全部清理） |

```powershell
# 全量（推荐；约 3 分 35 秒）
npm test

# 或直接调用 run-all，可只跑其中一套
node tests/run-all.mjs            # protocol + e2e
node tests/run-all.mjs protocol   # 仅协议/服务端（约 137 秒）
node tests/run-all.mjs e2e        # 仅真实浏览器 E2E（约 78 秒）

# 单独运行某一套 / 帮助
node tests/protocol.test.mjs
node tests/e2e.test.mjs
node tests/run-all.mjs --help
```

可选环境变量：`CHROME_PATH` 指定其他 Chrome；`NO_COLOR=1` 关闭彩色输出。

**本轮运行历史**：protocol 单独最终运行 10/10（约 135.9s，17:43）；单独 E2E 5/5（75.9s，18:00–18:01，日志 `e2e-v012-standalone.log`）；最终 `npm test` 10/10 + 5/5、总耗时 215.1s（18:05–18:09）。

## 3. 通过 / 失败统计（最终 `npm test` 运行）

### 3.1 套件汇总

| 套件 | 通过 | 失败 | 总用例 | 套件耗时（RESULT） | 进程耗时（run-all） | 退出码 | 日志 |
|---|---:|---:|---:|---:|---:|---:|---|
| 协议/服务端 `tests/protocol.test.mjs` | 10 | 0 | 10 | 135,489 ms | 137.1 s | 0 | `test-results/qa/protocol.log` |
| 真实浏览器 E2E `tests/e2e.test.mjs` | 5 | 0 | 5 | 75,883 ms | 78.0 s | 0 | `test-results/qa/e2e.log` |
| **合计** | **15** | **0** | **15** | — | **215.1 s（3 分 35 秒）** | **0** | `test-results/qa/npm-test.log`、`last-summary.json`（`ok:true`） |

### 3.2 用例耗时明细

| 套件 | # | 用例（简题） | 耗时 | 结果 |
|---|---:|---|---:|---|
| protocol | 01 | HTTP：页面与静态资源、join-info、health、404/405、路径穿越防护 | 438 ms | PASS |
| protocol | 02 | WS 基础：welcome/config（v0.1.2 新字段、旧字段移除）、state 玩家字段、ping-pong、畸形消息、角色互斥、错误码、连续控制包、限流 | 691 ms | PASS |
| protocol | 03 | 大厅：8 人（新玩家字段、默认 tap）、ROOM_FULL、昵称清洗截断、退出补位、掉线移除、重连顶号 | 555 ms | PASS |
| protocol | 04 | 模式选择与锁定：默认 tap、大厅切 shake/tap 并广播、无效 mode→BAD_MESSAGE、countdown/racing→MODE_LOCKED、跨轮与 reset/顶号保留、重进默认 tap、倒计时全员退出回大厅 | 4,064 ms | PASS |
| protocol | 05 | 速度模型：tap 8/s≈1.0、tap 4/s≈0.5、shake 6/s≈1.0、shake 3/s≈0.5、配速对比、旧字段/空包=0、超限包钳制、停点窗口滑出/断流/恢复 | 10,737 ms | PASS |
| protocol | 06 | 混合结算 + 频率走势（真实一局）：tap/shake 混合、closing 收尾窗口、rateHistory/avgRate/peakRate 深校验、非 finished 历史为空、比赛中/已冲线重连保留 mode 与历史、自动回大厅 | 42,302 ms | PASS |
| protocol | 07 | 无人冲线 30 秒：closing 全程 false、全部 finished=false/finishTimeMs=null、按距离降序排名、rateHistory/avgRate/peakRate 正确（全 0 数据为 0） | 33,417 ms | PASS |
| protocol | 08 | 比赛中掉线：6 秒内重连恢复身份/mode/距离；超时（约 6 秒）被移除并广播；host:reset 只保留在线玩家 | 14,116 ms | PASS |
| protocol | 09 | HTTPS + wss：临时 CERT_DIR 自签证书、HTTPS join-info/页面、wss 握手/模式切换/广播（v0.1.2 字段）、默认校验拒绝自签 | 437 ms | PASS |
| protocol | 10 | 全员冲线提前结束：tap 与 shake 玩家均能冲线，第 2 名（shake）冲线后立即进入 finished（不等满收尾窗口），历史/统计正确 | 28,729 ms | PASS |
| e2e | 01 | 大屏 1920×1080/1280×720：加载、二维码、无溢出、无旧文案、lobby 模式标签、racing 手速/摇速、Enter/按钮开始、R/返回大厅 | 8,978 ms | PASS |
| e2e | 02 | 完整混合模式一局（2 手机 + 大屏）：小明 tap（10 次/秒）冲线、小红 shake（合成体感约 2.5 次/秒）未完赛；模式选择与锁定、手机/大屏 UI、收尾窗口、结果与走势图、返回大厅 | 41,349 ms | PASS |
| e2e | 03 | 手机 390×844 / 360×640：加入校验、加入成功、模式控件、无横向溢出、无旧文案、XSS 纯文本不执行不注入 | 5,475 ms | PASS |
| e2e | 04 | 模式可用性：HTTP 局域网（insecure）→ 摇一摇禁用+提示；权限被拒（mock denied）→ 保持 tap+提示且不发 player:mode；tap 短流程正常 | 7,857 ms | PASS |
| e2e | 05 | 键盘与刷新恢复：长按 pad 只 +1、Space/J/F 各 +1、shake 的 S 每次 +1、S/Space/J/F 跨模式无效、MODE_LOCKED、比赛中 tap/shake 各自 reload 恢复并继续输入、reset 保留 mode | 12,224 ms | PASS |

`RESULT` 行原文：

```text
RESULT {"suite":"protocol","passed":10,"failed":0,"total":10,"durationMs":135489}
RESULT {"suite":"e2e","passed":5,"failed":0,"total":5,"durationMs":75883}
```

---

## 4. 覆盖范围与关键验证结论

### 4.1 协议 / 服务端（`tests/protocol.test.mjs`，10 用例）

| # | 用例 | 关键验证点与结论 |
|---|---|---|
| 01 | HTTP | `/`、`/screen`、`/play` 返回 HTML（200/text-html，不依赖具体 UI 元素 ID）；HEAD/health；`/api/join-info` 的 `joinUrl`/`qrDataUrl`（合法 PNG）；运行时枚举 `public/` 当前实际静态文件并校验字节一致（并发重写中的文件跳过）；404/204；POST/PUT/PATCH/DELETE → 405 + `Allow: GET, HEAD`；编码路径穿越/`.cert` 私钥访问被 400/403/404 拒绝且不泄露；非法百分号编码 400 |
| 02 | WS 基础 | welcome 首包；`config` 字段集合**严格 13 键**（`rateWindowMs=750`、`modeFullRates={tap:8,shake:6}`；`tapRateCap`/`tapWindowMs`/`shakeBonusFactor` 不存在）；初始 state 精确；ping/pong（含缺 t）；9 种畸形/未知消息 → BAD_MESSAGE；角色互斥（大屏连接 player:join → BAD_MESSAGE、玩家连接 screen:hello → BAD_MESSAGE）；HOST_ONLY/NOT_JOINED（含 player:mode、player:control 新旧格式）；加入参数校验/NAME_INVALID；state 玩家严格 15 键（含 `mode/rate/rateHistory/avgRate/peakRate`，**无 `tapRate/shake/button`**），tick 玩家严格 8 键（无 rateHistory/avgRate/peakRate）；加入默认 tap；大厅控制包（events 或旧 taps/shake）忽略；退出重进；250 条新旧控制包突发不崩溃不报错；**单连接限流**：约 70 条非控制消息耗尽令牌 → RATE_LIMITED，ping 仍可用 |
| 03 | 大厅 | 8 人昵称清洗/截断（C0/C1 控制字符、空白折叠、12 码点、emoji 不拆代理对）逐字匹配；颜色/lane/默认 tap/历史空/重置字段；第 9 人 ROOM_FULL；退出移除并广播、控制/模式/退出 → NOT_JOINED；补位取最小空 lane；大厅掉线立即移除；退出后同 clientId 重进为新玩家（新 playerId、lane 2、默认 tap）；顶号恢复原玩家（含 mode 等新字段）、旧连接 4001、不产生重复玩家 |
| 04 | 模式选择与锁定 | 未加入 player:mode → NOT_JOINED；8 种无效 mode（'TAP'、'Shake'、'button'、''、'shake '、null、123、缺省）→ BAD_MESSAGE 且不广播；同 mode 请求静默无操作、不报错不广播；大厅切 shake/tap 广播 state（host 与玩家自身均收到），state 字段/历史仍为空；；countdown 重复 host:start → CANNOT_START，有效 mode 切换 → MODE_LOCKED；countdown 状态/ tick：rank=0、elapsedMs=0、rate=0、mode 已锁、phaseEndsAt 整数；倒计时加入 → ROOM_LOCKED；倒计时控制包不生效（racing 起点 rate/distance=0）；`#mode-switch` 锁定期间的 UI 行为由 E2E 覆盖；host:reset/下一轮保留 mode；顶号保留 mode；退出重进默认 tap；倒计时全员退出自动回大厅；空房间 CANNOT_START；racing 阶段 → MODE_LOCKED |
| 05 | 速度模型 | 8 名真实 20Hz events 玩家：tap 8/s 均速 0.988、rate 均值 7.83；tap 4/s 均速 0.494、rate 均值 3.92；shake 6/s 均速约 0.945（750ms 窗口量化）、rate 均值约 5.64；shake 3/s 均速 0.498、rate 均值约 2.95。**均值严格 ≈0.5（±0.06），瞬时上限放宽（tap4 ≤0.72、shake3 ≤0.76）**——4 次/秒在 750ms 窗口内偶尔含 4 个事件（raw=5.33→0.667）属正常量化。tap4 与 shake3 的均速、归一化 mean_rate/full_rate（容差 0.055，不依赖瞬时峰值）与累计距离基本一致，且均远小于满速；shake6 与 tap8 距离同档；旧 `taps`/`shake` 字段/空包 → 0；`events:99` 被安全钳制且不崩溃（rate 始终 ≤ 满速）；旧字段/空包玩家恒 0；实时名次排序校验；racing 切换 mode → MODE_LOCKED。停点（空包持续发送）：rate 在停点后约 750ms 窗口滑出归零（观测 540–1300ms），300ms 内速度仍 >0.6；完全停发：350ms 断流清空队列并归零（观测 290–850ms range）；重新发事件 0.9s 后恢复速度 >0.5、rate >4；reset 后 mode 保留 |
| 06 | 混合结算 + 频率走势（真实一局） | A tap 10/s（约 23.9s 冲线）、B shake 6/s（收尾窗口内约 25.1s 冲线）、C tap 2/s、D shake 1.5/s（比赛中掉线 0.6s 后重连）、E 空包。racing state 历史为空；中段 tick 实时 mode/rate/rank；D 掉线→宽限期内重连保留 mode/距离并继续发事件；closing state：A finished=true、tA 整数、phaseEndsAt 为**整数**且 = min(30s, 开赛+tA+5s)、closing 广播≈tA、B 仍跑；首名冲线前 tick closing=false/phaseEndsAt=30s 截止且无人 finished，remainingMs/elapsedMs 公式正确；收尾期 B 冲线（tB<tA+5000 且 < windowEnd-200）后比赛继续到窗口到期结束（serverTime 与期望到期差 −2..+300ms）；finished：A/B finished=true、finishTimeMs 递增、rank 1/2、distance=200；C/D/E finished=false、finishTimeMs=null（C/D 按距离+lane 排 3/4、E 第 5）、所有 rate=0；**rateHistory 深校验**：`{t,rate}` 整数毫秒严格递增、rate 为 2 位小数且 ≤ 模式满速、首采样 t=1000；冲线者最后采样 ≤ finishTimeMs 且 ≈（补采样时相等，否则距上一秒采样 <250ms），冲线后绝不再采样；未完赛者最后采样 ≈ 窗口结束（≤300ms）；用 rateHistory 自算时间加权均值/峰值与 avgRate/peakRate 差 ≤0.06、avg/peak 保留 2 位小数；E 全 0 → avg=peak=0 且历史全 0；C/D 距离接近、C.avgRate/8 与 D.avgRate/6 接近（配速一致）；D 历史跨重连前后连续。finished 阶段：新玩家 RACE_FINISHED、C 切 mode → MODE_LOCKED、A 顶号保留 mode/finishTime/rank/历史/均值峰值、B 掉线后保留并可重连（mode/成绩/历史/均值峰值均保留）；结果期约 10s 自动回大厅（实测 9.5–10.9s 窗口）：round/玩家 id/lane/name/mode 保留、历史与成绩清空；下一轮 countdown 与 host:reset 后 mode 保留 |
| 07 | 无人冲线 30 秒 | 4 人（W1 tap 3/s、W2 shake 2/s、W3 tap 2/s、W4 shake 空包）跑满 30 秒：全部 finished=false、finishTimeMs=null、closing 全程 false、phaseEndsAt 恒为 30s 截止；按距离降序 W1>W2>W3>W4 排名；每个玩家有真实 rateHistory（约 31 个采样点，最后 30000 补采样）、W4 全 0 且 avg/peak=0；tick remainingMs/elapsedMs 公式正确；host:reset 保留 mode；结束时刻与结果期时长符合预期 |
| 08 | 掉线重连/超时 | 两名 8 events/s 玩家；A 掉线后宽限期内保留（connected=false、rate=0、mode 保留、历史空）；收尾重连身份/mode/距离不回退、约 1.5s 后距离继续增长/速度/rate 恢复、无重复玩家；B 掉线不重连约 6 秒（5.6–7.0s 窗口）移除并广播；A 继续比赛；host:reset 只保留线上玩家且 mode 保留 |
| 09 | HTTPS + wss | 临时 CERT_DIR 自签证书（SAN 含 127.0.0.1/localhost）；HTTPS 页面/join-info（secureJoin=true、joinUrl 首选 https）；wss config 严格 v0.1.2；wss 加入默认 tap 字段；wss 上 player:mode → shake 并广播 state；无效 mode → BAD_MESSAGE；角色互斥；HTTP `ws://` 与 wss 共享房间；默认 TLS 校验拒绝自签 |
| 10 | 全员冲线提前结束 | A tap 10/s、B shake 6/s：A 先冲线触发 closing（phaseEndsAt 整数 = min(30s, tA+5s) 且早于 30s 截止）；B 在收尾窗口内冲线（tB<tA+5000，且早于 windowEnd-200）；B 为最后一名在线未完赛者 → 冲线后**立即** finished（serverTime≈tB，−5..+250ms，早于窗口到期 >200ms）；收尾期 racing tick 内 A 已 finished/rate=0，B 始终未 finished；收尾期 racing tick 数阈值 >12（B 约在 A 后 1.1–1.4s 冲线，实际约 23–40 个 tick）；最后 racing tick → finished ≤200ms；final：两人 finished、distance=200、rank 1/2、历史/均值峰值正确、rate=0；reset/下一轮保留 mode |

补充说明（测试口径）：

- 协议测试所有等待均为服务端真实时间：3s 倒计时、20–30s 实跑、5s 收尾窗口、6s 掉线宽限、10s 自动回大厅；未使用 fake timer。
- 时序容差覆盖 Windows 计时器分辨率（30Hz tick 实际可能约 21–27Hz）与事件循环抖动；速率类断言以均值为准，瞬时值只作宽松上限。
- 限流验证：`player:control` 超速被静默丢弃（不报错）；非控制消息耗尽令牌返回 RATE_LIMITED，ping 不受限流。

### 4.2 真实浏览器 E2E（`tests/e2e.test.mjs`，Chrome headless，5 用例）

| # | 用例 | 关键验证点与结论 |
|---|---|---|
| 01 | 大屏 1920×1080 / 1280×720 | 无 console/page error、无失败请求、无非本源请求；二维码 `src===join-info.qrDataUrl` 且已加载可见；`#joinUrl` 一致；空场开始按钮禁用/“开闸起跑”；HTTP 模式提示体感需 HTTPS；3 名 WS 模拟玩家（tap 8/s、shake 6/s、tap 空包）加入：大屏 lobby `.li-mode` 显示 连点/摇一摇（data-mode、空位隐藏）、`.li-freq-word` 手速/摇速、joinCount/名字/就位提示；Enter → countdown 遮罩/数字、dock 切换 → racing（`#rcLabel` 比赛用时、LIVE、收尾横幅隐藏、时钟按 mm:ss.cc 递增、3 张榜单卡片显示各模式与手速/摇速数值、空包 0、赛道条频率口径）；1280×720 适配与时钟继续递增；按 R 回大厅（玩家与 mode 保留、下一轮提示 +1、结果层未开、1.1s 内不自动开赛）；点 `#startBtn` 再次倒计时、点 `#resetBtnRace` 回大厅（下一轮再 +1）；1920/1280 均无溢出；无旧文案 |
| 02 | 完整混合模式一局（2 手机 + 大屏） | 详见下方细项；最终无页面错误、无非本源请求 |
| 03 | 加入校验 / 布局 / XSS | 390×844：空/空白 → “请输入昵称”；13 个码点 → 计数 13/12、“昵称最多 12 个字符”；期间 health players=0；填入“手机甲”(3/12) 截图后加入 → 大厅 #1 赛道、localStorage 三键、chips、模式切换控件（tap 选中、shake 可用、未锁定、`开赛后锁定` 文案）、旧控件 `#btn-charge/#lobby-tap-btn/#lobby-energy-num` 不存在、无旧文案、加入页/大厅均无横向/纵向溢出；大屏第 1 条赛道显示 手机甲/连点/01；360×640：加入页与大厅无横向/纵向溢出、加入按钮/输入框/模式切换/退出按钮在视口内、填入“小屏用户”(#2 赛道)、大屏前两条赛道对应；XSS：完整 payload（36 码点）被前端长度校验拦截（仍停在 join、`window.__xss` 未设、不上报服务端），经 WS 直发时服务端按码点截断为 `<img src=x o` 入房（lane 2）：大屏 `.li-name` 纯文本（匹配 1 个、子元素 0、无注入 img/svg/script、除 #qrImg 外无图片、`window.__xss` 未定义、赛道条文本含截断串/03/连点），手机端 chips 纯文本（子元素 0、无注入元素、`window.__xss` 未定义）；证据截图仅存 qa；XSS 连接断开后 joinCount 回到 2 |
| 04 | 模式可用性（insecure / 权限被拒） | 真实局域网 HTTP 来源：`isSecureContext=false`；`#mode-shake.disabled=true`、aria-disabled、title 提示；`#mode-tap` 仍选中可用；`#mode-hint` 错误提示含“不支持摇一摇/HTTPS”；`#sense-panel[data-status=insecure]`；两处 `[data-insecure]` 显示并说明改用 HTTPS；JS 点击禁用按钮不发 player:mode；截图存 qa。模拟 iOS 权限被拒（`DeviceMotionEvent.requestPermission → 'denied'`）：加入后 pending 状态 → 点击 `#mode-shake` → sense `denied`、保持连点、modeTag 连点加速、hint 错误提示“未获得体感权限…可再次点击重试”、toast 提示、`#lobby-sense-btn` 变“重新授权”、未发送任何 player:mode、`#mode-shake` 保持可再次授权（不标记为硬件不可用）；截图存 qa。两台受限手机以 tap 正常进入 countdown/racing：`[data-mode=tap]`、模式按钮锁定；被拒权限手机用 tap 连点泵产生 events 并让服务端 rate>2、速度上升；insecure 手机未操作 rate=0；`host:reset` 正常回大厅；无旧文案 |
| 05 | 键盘 / 长按 / 模式锁定 / 刷新恢复 | tap 手机 A：真实鼠标按住 `#tap-left` 约 780ms → 控制包 events 仅 +1（+150/+430/+780ms 三次采样及松手后均仍为 1）；按住期间服务端 rate=1.33（≤1.34）、speed≤0.2；松开后 blur；Space/J/F 各按一次 → events +3、手机 `#race-tap-rate` >0、服务端 rate>2.5、速度上升；S 连按 3 次 → events +0。shake 手机 B：Space/J/F 各按一次 → events +0；S 按 3 次（每次间隔 360ms）→ events +3、服务端 rate 0.5–6、速度开始上升；比赛视图无 `#tap-left/#tap-right`、`#race-tap-rate` 隐藏且为空、无可见 canvas、无频率数字/“手速/摇速”文本。racing 中 `#mode-switch.is-locked`、模式按钮禁用（点击不发 player:mode）；直接发 `player:mode`（A→shake、B→tap）各收到 MODE_LOCKED toast，服务端 mode 保持 tap/shake。**刷新恢复**：A reload → ≤8s 自动恢复 race 视图、race-name 键盘阿键、`[data-mode=tap]`、连点区可见、无倒计时/冲线遮罩、模式按钮锁定、`#lobby-mode-tag` 连点加速；服务端 A connected=true、mode tap、同 playerId、无重复玩家、未重发 player:mode；reload 后 Space 仍计 1 个事件、8Hz 连点泵恢复（events≥5、服务端 rate>2、speed>0.2）。B reload → race-name 摇摇阿摇、`[data-mode=shake]`、连点区隐藏、摇一摇区可见、`#race-tap-rate` 隐藏/为空、无 canvas/频率数字、服务端 B mode shake/同 playerId；reload 后 S 两次 → events +2、服务端 rate 0.5–6。最后 host:reset：两台手机回大厅且保留各自 mode（A tap / B shake）、模式切换解锁可用 |

**全流程（用例 02）细项（全部通过）：**

1. 加入：独立 context 的“小明”（lane 0）与“小红”（lane 1）先后加入；服务端默认均为 tap；两台手机大厅均无旧控件、模式切换可用（tap 选中/shake 可用/未锁定）。
2. 模式选择：小明点击已选中的 `#mode-tap` 为 no-op（无 state 广播、无 player:mode）；小红先启动合成 devicemotion 摇动泵（2 次/秒）再点击 `#mode-shake`：headless Chrome 158 暴露 `DeviceMotionEvent.requestPermission`（capability=permission）且自动授权，点击后进入摇一摇 → 服务端广播 B.mode=shake；手机 `#mode-shake[aria-pressed=true]`、`#lobby-mode-tag` 摇一摇加速、hint “已选择摇一摇…”、`#sense-panel[data-status=active]`、体感已就绪、chips 显示 连点/摇一摇；发出 `player:mode shake`。大屏 lobby 两位玩家：**.li-mode 连点/摇一摇、.li-freq-word 手速/摇速、.li-name 小明/小红**、二维码/人数正确；截图 `screen-lobby-players-1920x1080.png`、`phone-lobby-mode-390x844.png`。
3. 开始：大屏 Enter → countdown；两台手机自动进入 race 视图并显示倒计时遮罩（数字 1–3）、姓名正确、`#mode-switch.is-locked` 且模式按钮禁用；随后 racing。
4. 比赛输入：小明页面内 10Hz 连点泵（合成 PointerEvent 到 `#tap-left/#tap-right`，被测页面真实事件处理）；小红合成 devicemotion 摇动泵 2.5 次/秒（峰值 20 m/s²→回 0 重新武装，被测引擎真实 onMotion 处理）；4.2s 后：小明控制包约 20Hz、累计 events ≥30、瞬时速率约 10/s；小红 packets ≥50、累计 events ≥5、速率约 2.2–2.5/s；每包 events ≤12。服务端 tick：小明 rate>6.2（≤8.05）、speed>0.8、距离>25m；小红 rate 0.3–6.05、0.03<speed<0.8、距离 4–40m；两人 rank 1/2、均未冲线/finishTimeMs=null。
5. 小明 tap 比赛 UI：`[data-mode=tap]`、`#race-mode` 连点、`#tap-left/#tap-right` 可见（390×844 与 360×640 均在视口内）、`#shake-zone` 隐藏、手速卡显示、`#race-tap-rate` 可见且显示约 8.0 次/秒（fullRate 封顶）、无可见 canvas、无旧控件/旧文案；截图 `phone-racing-tap-390x844.png`。
6. 小红 shake 比赛 UI：`[data-mode=shake]`、`#race-mode` 摇一摇、连点区隐藏、摇一摇区可见、手速卡隐藏、体感卡/摇动区显示、`#race-tap-rate` 隐藏且为空、`#race-energy-num` 为空、无可见 canvas、比赛视图文本中**无 `次/秒`、无“手速/摇速/当前手速”**；`#shake-sub` 显示体感已开启、`#race-sense-btn` 隐藏；390×844 与 360×640 下摇摇区/体感卡在视口内；截图 `phone-racing-shake-390x844.png`、`phone-racing-shake-360x640.png`。
7. 大屏 racing：`#stage[data-phase=racing]`、`#rcLabel` 比赛用时、LIVE、收尾横幅隐藏；2 张榜单卡片按昵称找到小明（连点/手速 8.0 次/秒 等）、小红（摇一摇/摇速 x.x 次/秒）；左侧赛道条模式与频率口径正确（tap→手速、shake→摇速）；1920×1080 与 1280×720 无溢出且标签/口径保持；截图 `screen-racing-1920x1080.png`、`screen-racing-1280x720.png`。
8. 模式锁定（racing）：两台手机 `#mode-switch.is-locked`、`#mode-tap/#mode-shake` 禁用；点击禁用按钮不发 `player:mode`；A 页直发 `player:mode shake`、B 页直发 `player:mode tap` 均收到 MODE_LOCKED toast“比赛开始后不能切换加速方式”；服务端 mode 保持 tap/shake，比赛 UI 模式不变（`[data-mode]` 保持）。
9. 首名冲线（小明）：服务端 closing state：A finished、`finishTimeMs` 为整数且约 22–27s（本轮约 24s）、rank 1、distance=200、rate=0；B 未冲线/finishTimeMs=null/rank 2、distance 20–195m（本轮约 93m）、rate>0；`phaseEndsAt` 为整数且 ≈ min(30s, 开赛+tA+5s)、≤30s 截止；closing 广播时刻≈tA；racing/closing 阶段 state 历史为空/均值峰值 0。小明手机：冲线遮罩显示（`#finish-overlay`）、`#finish-time`=fmtTime(tA)、`#finish-rank`=1、`#finish-sub` 含收尾/等待、`#timer-cap` 为收尾冲刺/已冲线、点击区 `.is-locked`；截图（过程证据）存 qa。小红手机：`#timer-cap` 收尾冲刺、收尾横幅显示、`#closing-left` 0–5.2s、底部提示含“最后机会/摇动”、无冲线遮罩、点击区未锁、无频率数字；收尾期间继续摇动（events 持续增加）；截图存 qa。
10. 大屏收尾：`#stage[data-closing=true]`、`#rcLabel` 收尾冲刺、CLOSING、收尾横幅可见且秒数 0–5、`closingFirst` 含“首名：小明 · 冲线 mm:ss.cc”（与 tA 格式化一致）与未冲线选手提示；小明卡片“获胜/手速 0.0 次/秒/冲线时间”、小红卡片“收尾冲刺/距终点 xx.x m/摇速仍计数”；左侧赛道条 tag 获胜/收尾冲刺、无溢出；截图 `screen-closing-1920x1080.png`。
11. 收尾到期 → finished：结束时刻在期望窗口到期时刻 −2..+300ms；A/B 历史/统计完整（长度 ≥20、首采样 t=1000、t 严格递增、rate 2 位小数≤满速、冲线者最后采样≤finishTimeMs 且≈、B 最后采样≈窗口结束 elapsed、均值/峰值保留 2 位小数、A 均值/峰值接近 8、B 均值/峰值合理范围内）；A finished rank1 200m mode tap；B finished=false/finishTimeMs=null/rank2 mode shake、distance > closing 时且 <195m（本轮约 103.8m）；所有 rate=0；结果期约 10s（9800–10010ms）。
12. 大屏官方成绩：`#results.is-open`、aria-hidden=false、phase finished、rcLabel 官方成绩、FINAL、`#rcDigits`=fmtTime(tA)、`#resultsChip` “第 N 轮 · 2 名选手”、`#autoNextRound` ROUND N+1、`#autoNextSec` 1–10；领奖台：`#podium1` 小明（连点、`冲线 fmtTime(tA)`、`.po-rate` 均值/峰值=最终 state 的 toFixed(1)）、`#podium2` 小红（摇一摇、`未完赛 · 距离 xx.x m`、均值/峰值）、`#podium3` 虚位以待（暂无频率数据）；成绩单 8 行：前 2 行逐字段匹配（rank/name/mode/data-mode/均值峰值文案/lane/result/tag：小明冲线、小红未完赛），6 行 ghost；`#boardCount`“共 2 人 · 200M”；**`#rateChart`**：data-series-count=有采样玩家数=2、data-player-count=2、x-max=30000、data-all-zero=false、画布可见不隐藏、空态隐藏；`#rateChartNote` 含“连点 8 / 摇一摇 6 次/秒 = 100%”；图例 2 项：lane/mode/姓名/模式/`均值 x / 峰值 y 次/秒` 与最终 state 完全一致；**画布像素非空**（抽样不透明像素>500、亮色像素>80）；布局：领奖台不与走势图卡片重叠、走势图卡片不与成绩单重叠、canvas 在其卡片与 wrap 内、图例在 canvas 下方且在卡片内、各元素均在 1920×1080 视口内、无滚动条；1920×1080 截图；切 1280×720 后：无溢出、图例仍 2 项、series/player/empty 状态保持、卡片/成绩单/领奖台无重叠、截图 `screen-results-1280x720.png`；恢复 1920；无旧文案。
13. 手机小明结果：`#rate-chart[data-mode=tap][data-point-count=服务端 rateHistory.length]`、`#rate-chart-title` 手速走势、`#rate-mode` 连点模式、均值/峰值文本 = state 值（手机展示取整规则）、画布可见且像素非空（opaque>1500、bright>150）、aria-label 手速走势图；hero data-finished=true/tier=gold、kicker PHOTO FINISH、标题冲线！、rank 1、name 小明、finishTime=fmtTime(tA)、成绩卡非 is-unfinished、距离 200.0/200、total 2、副标“冲线用时 … · 共 2 位骑手”、奖牌“冠军”；官方成绩 2 行（小明 is-me+is-finished 冲线、小红 is-unfinished 未完赛距离）；`#result-next-num` 0–10；结果页无需纵向滚动、无横向溢出、图表/卡片/底部倒计时在 390×844 视口内；无旧文案；截图 `phone-result-tap-finished-390x844.png`。
14. 手机小红结果（未完赛）：`#rate-chart[data-mode=shake][data-point-count=服务端 rateHistory.length]`、标题 摇速走势、模式 摇一摇模式、均值/峰值文本匹配 state、画布可见且像素非空、aria-label 摇速走势图；hero data-finished=false/tier=none、kicker OFFICIAL RESULT、标题“第 2 名”、rank 2、name 小红、finishTime“未完赛”、成绩卡 is-unfinished、距离 = 最终 state 距离（1 位小数）、dist-total 200、total 2、副标“未完赛 · 距离 xx.x m”、无奖牌；2 行成绩（小明冲线、小红 is-me+is-unfinished）；底部倒计时 0–10、无需滚动、无横向溢出；无旧文案；截图 `phone-result-shake-unfinished-390x844.png`。
15. 360×640 结果（小红）：无横向溢出、`data-point-count` 不变、标题/均值/峰值/模式保持、图表可见且像素非空、卡片与底部倒计时在视口内；截图 `phone-result-shake-360x640.png`；恢复 390×844。
16. 返回大厅：点击前确认服务端仍 finished；点大屏 `#resultsResetBtn` → 服务端 lobby（round 保留、两位玩家 id/lane/mode 保留、历史/成绩清空）→ 两台手机回 lobby：小明 连点加速/tap 选中/切换解锁、小红 摇一摇加速/shake 选中/切换解锁（体感仍 active、hint 提示已选择摇一摇）、chips 显示连点/摇一摇、姓名/赛道保留；大屏 `#results` 关闭、joinCount 2、下轮提示 +1、赛道名前 2 与模式保留、无溢出；两台手机均无旧文案/无溢出；过程截图存 qa。

### 4.3 频率走势图专项（协议 + 大屏 + 手机）

| 层级 | 验证方式 | 结论 |
|---|---|---|
| 协议/服务端 | rateHistory 结构（{t,rate}、整数 t 严格递增、t=1000 首采样、2 位小数、rate≤modeFullRate）；冲线/结束时补采样与“冲线后不再采样”；用 rateHistory 重算加权均值/峰值与 avgRate/peakRate 差≤0.06；avg/peak 保留 2 位小数；全 0 数据为 0；非 finished 阶段历史为空/均值峰值 0；tick 无 rateHistory/avgRate/peakRate；finished state 携带真实历史；重连保留历史（比赛中 D、已冲线 A、finished 阶段 B） | 全部通过 |
| 大屏 | `#rateChart` 绘制（Canvas 手绘，无外链库）：data-series-count = 有采样玩家数（2）、data-player-count=玩家数（2）、x-max=30000、data-all-zero=false、画布可见、空态隐藏；图例条数与内容（姓名/模式/均值/峰值次每秒）与最终 state 一致；画布像素非空；canvas 位于卡片内、图例位于 canvas 下方、卡片与领奖台/成绩单无重叠；1920×1080 与 1280×720 重新布局后保持一致；领奖台 `.po-telemetry`/成绩单 `.br-mode`+`.br-tele` 展示各模式原始均值/峰值；ghost 领奖台显示“暂无频率数据” | 全部通过 |
| 手机 | 结果页 `#rate-chart` canvas：data-point-count=rateHistory 长度、data-mode 正确、aria-label/标题区分 手速走势/摇速走势、`#rate-mode` 连点模式/摇一摇模式、`#rate-avg`/`#rate-peak` 文本匹配 avgRate/peakRate、画布可见且像素非空；390×844 与 360×640 下图表/卡片/底部倒计时在视口内；tap 结果与 shake 未完赛结果均验证；shake 比赛视图无频率数字、无 canvas（tap 比赛视图也无图表）；y 轴刻度 tap=8 / shake=6 次/秒由画布绘制实现与截图校对（无 data 属性） | 全部通过 |

一致性口径：大屏 `seriesCount = 有 rateHistory 的玩家数`、`playerCount = 玩家数`、`legend.length = 玩家数`；手机 `data-point-count = 对应玩家 state.rateHistory.length`；大屏均值/峰值按 `toFixed(1)` 展示、手机按 `Math.round(x*10)/10` 后 `toFixed(1)` 展示（实现差异，测试分别按各自规则断言）；两端数据均与最终 finished state 对齐。

---

## 5. 发现的问题与处理

### 5.1 v0.1.2 最终结论

**最终全量验收未发现需要修改的业务 Bug（0 个）**：protocol、大屏、手机端在真实 Chrome 下均按 v0.1.2 契约工作。以下为本轮 QA 测试自身的误报/阈值修正与已知观察，供 Lead 核对。

### 5.2 本轮 QA 测试脚本的问题修正（非业务 Bug）

| 现象 | 根因 | 修正 |
|---|---|---|
| 首次全量 `npm test` 中 protocol-05 失败：tap 4 次/秒 速度 `max=0.667`（期望 ≤0.52） | 750ms 滑动窗口的正常量化：4 次/秒时窗口瞬时可能含 4 个事件 → raw=4/0.75=5.33 → 归一化 0.667，随后回落 3 事件→0.5；不是服务端 Bug（Lead 复核确认） | 均值判断保留并放宽至 0.5±0.06；瞬时上限放宽为 tap4 ≤0.72、shake3 ≤0.76；rate 均值容差 ±0.5；tap4 vs shake3 的配速对比全部基于均值/累计距离（不依赖瞬时峰值），归一化均差容差 0.055。复跑全量 15/15 |
| 同次全量 protocol-10 失败：“收尾期应有持续 racing tick: 30”（阈值 >30） | 本用例 B 为 shake 6 次/秒，约在 A 冲线后 1.1–1.4s 即在收尾窗口内冲线 → 收尾期 racing tick 只有约 23–40 个（取决于 tick 粒度），>30 过紧 | 阈值改为 >12 并加注释；立即结束语义仍由“finished 时刻≈tB（−5..+250ms）”与“最后 racing tick→finished ≤200ms”严格断言 |
| E2E 首轮用例 03 失败：输入 13 字后计数未到 13/12 | 测试误用了 16 个码点的昵称 | 改为精确 13 码点昵称（校验仍为 13/12 与“昵称最多 12 个字符”） |
| E2E 首轮用例 02 失败：冲线遮罩出现后 `#timer-cap` 仍为“剩余时间” | `#timer-cap` 由 rAF 渲染循环更新，测试在下一帧前读取 | 增加 waitForFunction 等待 `#timer-cap` 为“收尾冲刺/已冲线”后再断言 |
| E2E 首轮用例 03 抛 `screen.mark is not a function` | 对 Playwright `screen` 页面对象误用了 WS 客户端的 `.mark()` | 删除该行（无实际用途） |
| E2E 用例 05 长按后按 Space 可能双重计数 | 长按后焦点留在按钮上，Space 触发按钮 click（detail=0 的辅助点击）再次计数 | 按键前 `document.activeElement.blur()`，并只对真实 pointerdown/键盘事件计数断言 |
| E2E 用例 05 中 tap 键盘 rate 断言受 S 键耗时影响 | 先按 S（约 0.9s）再检查 tick，早先的 taps 已滑出 750ms 窗口 | 把服务端 rate 断言移到 S 键测试之前，再断言 S 不产生事件 |
| E2E 首版两台手机放在同一 BrowserContext | 共享 localStorage（`shakeRush.*`）导致第二台手机自动恢复/顶号上一玩家，无法进入加入页 | 每台手机独立 context（E2E 三个用例的最终实现），隔离 localStorage |
| protocol 调试首轮用例 06 抛 `lastTickSince is not defined` | 重写测试时漏定义小工具 | 补充 `lastTickSince(host, fromIdx)` |
| protocol 用例 06 调试中 pre-closing state 计数不含 `screen:hello` 快照、D 掉线/重连导致广播数变化 | state 计数规则过于严格 | 改为语义断言：首名冲线前所有 state 均为 racing/closing=false/5 人，D 掉线 state 恰 1 次且存在重连 state |
| protocol 用例 06 调试中 `screen:hello` 快照 / D 掉线重连使 `preStates` 数量变化 | 同上 | 已改用语义断言；无需固定数量 |
| protocol 用例 05/10 等运行中其他阈值抖动 | Windows 计时器分辨率（30Hz tick 实际约 21–27Hz）、事件循环抖动、20Hz 驱动事件分桶 | 速率断言以均值为准并给足容差；所有等待用真实服务端时间；协议用例总耗时约 135–137s（在 3–4 分钟目标内） |

### 5.3 已知观察 / 测试限制（非 Bug、无需改服务端/UI）

- **每包 12 个 events 的钳制不可通过公开接口观测**：`12 / 0.75 = 16` 已超过 tap=8 / shake=6 的满速封顶，与不钳制结果一致。测试改为验证超大（99）/负数/非数字 events 均被安全处理、rate 始终≤满速且服务端不崩溃；若需精确覆盖钳制常量需服务端导出内部探针（未改 server.js）。
- **非 lobby 阶段“无效 mode”的校验顺序**：服务端先校验 mode 合法再校验阶段，故非 lobby 发送无效 mode 返回 `BAD_MESSAGE`（而非 `MODE_LOCKED`）。协议未明确两条件同时成立时的优先级；测试分别单独覆盖：大厅无效 mode→BAD_MESSAGE；countdown/racing/finished 有效 mode→MODE_LOCKED。
- **同 mode 的 `player:mode`** 为静默 no-op：不报错、不广播 state；测试按此实现断言（协议“成功切换时广播 state”）。
- **手机结果页 y 轴上限**（tap=8、shake=6 次/秒）由绘制实现与截图比对确认，没有 data 属性；自动化已验证标题/模式/点数量/均值峰值文本/画布像素非空/布局。
- **启动横幅文案**：QA protocol 阶段曾发现 `server.js` HTTP 模式提示里仍有 v0.1.1 的“手动蓄力加成”文案；Lead 已在 17:54 仅更新启动横幅（移除“手动蓄力/加成”等字样），协议逻辑未变，最终全量基于该版本通过。QA 测试断言 UI 字节/可见文本中无 `手动蓄力/按住/加成` 旧文案（大屏、手机加入/大厅/比赛/结果、隐藏元素与极少量 title/aria 亦检查）；`public/**` 中无旧玩法可见文案（仅内部变量名如 `raceTapRate`、`tapRateCache`、CSS 能量环类名等实现细节保留）。
- **headless Chrome 158 的体感能力**：`DeviceMotionEvent.requestPermission` 存在且自动授权（capability=permission），与真机 iOS 弹窗不同；通过合成 `DeviceMotionEvent`（`acceleration` 峰值 20→0 重新武装）真实走被测引擎的 onMotion/onShake；权限被拒路径用 initScript mock `requestPermission → 'denied'`；HTTP/非安全上下文用真实局域网 IP 来源验证（`isSecureContext=false`）。
- **E2E 的设备摇动节奏**：合成体感 2.5 次/秒（实测约 2.2–2.5 events/s），低于 shake 满速 6 次/秒；满速 shake 6/s 在 protocol 用例 05/06 中由真实 20Hz WS 驱动验证（均速约 0.945、rate≈5.64、finish≈25s）。

---

## 6. 已知无法自动验证项（需人工/真机/现场确认）

1. **真机体感传感器与权限交互**：iOS 13+ `DeviceMotionEvent.requestPermission` 真实弹窗/拒绝后的再授权、Android 厂商浏览器传感器权限与无 HTTPS 时的行为、真实摇动阈值（8.5 m/s²）/回滞/115ms 冷却/重力低通在不同握持方式下的触发手感；自动化用合成 devicemotion + mock 权限 + 真实 LAN insecure 上下文模拟，不能替代真机。
2. **真实触屏/多点触控**：E2E 用真实鼠标点击/长按（`#tap-left` 长按 780ms）+ 页面内合成 `PointerEvent`（10Hz 连点泵）驱动真实事件处理；未验证真机双拇指同时点击、触摸延迟、pointer capture/取消、浏览器下拉刷新/手势冲突、S 键在真机软键盘/外接键盘上的表现。
3. **OS 级按键自动重复**：E2E 用真实 `keyboard.press` 单次与页面内合成 `KeyboardEvent`；协议/E2E 未依赖系统级自动重复（“长按不连发”由 pointerdown 设计保证）；真机按住屏幕的行为已由长按测试覆盖（鼠标等价），但未测某些移动浏览器的合成 click 差异。
4. **公网 HTTPS / 受信任证书 / 手机自签信任流程**：E2E 在 HTTP 运行，并在局域网 HTTP 下验证 insecure；HTTPS 页面、wss、`secureJoin`、自签拒绝仅在 protocol 临时证书下验证；未验证真实手机首次信任自签证书的交互、公网 CA、iOS 对 wss 的证书要求。
5. **真实摇动达到 shake 满速与配速体感**：5–6 次/秒的有效摇动次数、不同手机加速度计灵敏度、握持/口袋/桌面振动干扰、体力消耗与连点 8 次/秒的“体感难度相当”需现场真机彩排确认（协议已按 6 次/秒校准 shake fullRate 并验证归一化）。
6. **现场局域网与多真机并发**：8 台真机同时入闸、8 匹马 60fps 渲染性能、Wi-Fi/热点延迟丢包、AP 隔离、二维码真机扫码、锁屏/切后台/来电对 20Hz 控制与断线重连/收尾结算的影响、多轮连续比赛与长时间浸泡。
7. **大屏观感/音频/全屏/投屏**：赛马动画（screen-horse）、频率曲线在多曲线重叠时的观感、彩带、WebAudio 合成音效与开关、震动反馈、全屏按钮、不同分辨率/电视投屏下的可读性与性能；自动化只覆盖 DOM/布局/像素与 1920×1080、1280×720 截图。
8. **移动浏览器兼容性**：iOS Safari / 微信内置浏览器 / Android 各浏览器的 100vh、安全区、`touch-action`、页面可见性与焦点差异；自动化仅覆盖桌面 Chrome 的 390×844 / 360×640 视口仿真（hasTouch/isMobile）。
9. **走势图可读性/大屏 8 人重叠**：本轮 2 人曲线清晰；8 人同图（尤其多条相近节奏曲线/全 0 情况）的可读性未人工评审；空态（0 人/无采样）仅由代码路径与 ghost 文案验证，未单独构造无采样 finished 场景的浏览器用例（protocol 覆盖全 0 数据）。

---

## 7. 截图清单（`test-results/final/`，共 16 张）

全部为干净昵称（小明/小红/手机甲/小屏用户，无 XSS 测试名）；v0.1.1 的 22 张旧图已清理。手机截图为 deviceScaleFactor=2 输出（CSS 390×844 → 780×1688 px；360×640 → 720×1280 px），大屏 1×。用例 02 使用“小明”“小红”，用例 03 使用“手机甲”“小屏用户”。

| 文件 | 视口（像素） | 内容 | 用例 |
|---|---|---|---|
| `screen-lobby-players-1920x1080.png` ★ | 1920×1080 | 大厅（混合模式）：小明（连点）、小红（摇一摇加速已选/体感已就绪）入闸；二维码/加入地址；赛道条模式标签（连点/摇一摇）与手速/摇速口径 | e2e-02 |
| `screen-racing-1920x1080.png` ★ | 1920×1080 | racing：小明（连点 8.0 次/秒）领先、小红（摇一摇摇速约 2.7 次/秒）落后；左侧赛道实况与底部实时榜单均显示模式标签与频率口径；LIVE、比赛计时 | e2e-02 |
| `screen-racing-1280x720.png` ★ | 1280×720 | 1280×720 racing 缩放适配（标签/频率口径/两卡/赛道 8 行完整） | e2e-02 |
| `screen-closing-1920x1080.png` ★ | 1920×1080 | 收尾窗口：CLOSING、收尾横幅（首名小明冲线时间+剩余秒数）、小明“获胜/手速 0.0/冲线时间”、小红“收尾冲刺/摇速仍计数/距终点”、冲线印章 | e2e-02 |
| `screen-results-1920x1080.png` ★ | 1920×1080 | 官方成绩：领奖台（小明冠军、小红亚军“未完赛 · 距离 103.8 m”、季军虚位以待），各含模式标签与均值/峰值；完整榜单 2 真人 + 6 虚位；**频率走势对比图 + 图例**（连点/摇一摇、均值/峰值次每秒）；自动返回大厅倒计时/返回大厅 | e2e-02 |
| `screen-results-1280x720.png` ★ | 1280×720 | 1280×720 官方成绩：领奖台/完整榜单/走势图与图例适配、无重叠/无滚动 | e2e-02 |
| `phone-lobby-mode-390x844.png` ★ | 390×844（780×1688） | 手机大厅（模式选择）：小红选择“摇一摇加速”，体感就绪；已就位骑手列表显示模式标签（小明 连点 / 小红 摇一摇） | e2e-02 |
| `phone-racing-tap-390x844.png` ★ | 390×844（780×1688） | 小明（tap）比赛中：第 1 名、31 km/h、当前手速 8.0 次/秒、左/右连点加速区、进度 32.9/200 m | e2e-02 |
| `phone-racing-shake-390x844.png` ★ | 390×844（780×1688） | 小红（shake）比赛中：摇一摇操作区（无连点区、无手速数字/走势图）、体感已开启、速度约 13 km/h、进度 14.5/200 m | e2e-02 |
| `phone-racing-shake-360x640.png` ★ | 360×640（720×1280） | 360×640 shake 比赛中：布局无横向溢出、摇一摇区完整、无频率数字 | e2e-02 |
| `phone-result-tap-finished-390x844.png` ★ | 390×844（780×1688） | 小明结果（冲线）：冲线！冠军、00:24.06、200.0/200 米；**手速走势图**（y 上限 8 次/秒，均值 8.0/峰值 8.0）；官方成绩 2 行；下一轮倒计时 | e2e-02 |
| `phone-result-shake-unfinished-390x844.png` ★ | 390×844（780×1688） | 小红结果（shake 未完赛）：“第 2 名”、未完赛 · 距离 103.8 m、冲线成绩“未完赛”；**摇速走势图**（y 上限 6 次/秒，均值 2.6/峰值 2.7）；榜单（小明冲线 00:24.06 / 小红未完赛 103.8 m） | e2e-02 |
| `phone-result-shake-360x640.png` ★ | 360×640（720×1280） | 360×640 shake 未完赛结果：摇速走势图可见、底部倒计时在视口内、无横向溢出 | e2e-02 |
| `phone-join-390x844.png` | 390×844（780×1688） | 加入页：已填“手机甲”，计数 3/12，加入按钮 | e2e-03 |
| `phone-join-360x640.png` | 360×640（720×1280） | 360×640 加入页：已填“小屏用户” | e2e-03 |
| `phone-lobby-360x640.png` | 360×640（720×1280） | 360×640 等待大厅：手机甲（#1）/小屏用户（#2）、模式选择、体感检测、退出按钮均在视口内 | e2e-03 |

★ = Lead 交付要求中的核心截图。

**过程/证据截图（`test-results/qa/`，不进入 final）**：

- `xss-lobby-text-1920x1080.png`、`xss-lobby-text-390x844.png`：截断后的 `<img src=x o` 昵称在大屏赛道条与手机玩家列表中均以纯文本显示、无注入元素。
- `phone-insecure-lobby-390x844.png`：局域网 HTTP 来源大厅——`#mode-shake` 禁用、两处“不支持体感…改用 HTTPS 地址”提示、连点仍选中。
- `phone-permission-denied-lobby-390x844.png`：模拟权限拒绝后 toast/提示/“重新授权”按钮、保持连点。
- `phone-finish-overlay-tap-390x844.png`：小明冲线遮罩（冲线 00:24.xx、第 1 名、等待收尾）。
- `phone-closing-shake-390x844.png`：小红收尾窗口（计时区“收尾冲刺”、首名已冲线横幅、“最后机会”提示、无频率数字）。
- `screen-lobby-after-return-1920x1080.png`、`phone-lobby-after-return-390x844.png`：点击“返回大厅”后大屏/手机保留已加入与 mode（小红仍选中摇一摇）。

---

## 8. 其他说明

- 最终产物全部来自 2026-12-17 18:05–18:09 的 `npm test` 全量运行；运行前已清空 `test-results/final/` 与旧版 QA 文件；中间探针/调试日志已清理。`npm-test.log` 与 `e2e-v012-standalone.log` 已转码为 UTF-8；`protocol.log`/`e2e.log`/`last-summary.json` 由 run-all 直接输出（UTF-8）。
- 耗时：protocol ≈ 137s（主要是真实等待：3s 倒计时、3 次 24–30s 实跑、2 次 10s 结果期、6s 掉线宽限、30s 无人冲线/全员冲线等）+ e2e ≈ 78s（3s 倒计时 + 约 29s 完整混合一局 + 截图/断言）；合计 215.1s（3 分 35 秒），在 4–5 分钟预算内。
- 单机并发说明：E2E 的 5 个用例串行；每个用例结束时关闭浏览器 context（触发 lobby 移除/停止绘图）；`forceLobby()` 在每个用例开始时将房间强制归位到 lobby（清理前一用例可能残留的状态）。
- 测试侧插桩：手机页面仅注入 `WebSocket.prototype.send` 统计（记录实际发出的 player:control events 与 player:mode）、页面内连点泵（合成 PointerEvent 派发到真实 `#tap-left/#tap-right`）、合成 devicemotion 摇动泵（`acceleration` 峰值 20→0）、键盘泵/真实 Playwright 键盘；不修改应用代码与 public/**。
- 可选复核：`node tests/e2e.test.mjs`（约 76–78s）；`node tests/protocol.test.mjs`（约 135–137s）；`npm test`（约 215s）。若宿主负载极高，`tap4/s` 的瞬时量化尖峰（0.667）已放宽上限；均值判定仍代表真实配速。
- **不修改范围确认**：本轮 QA 仅改动 `tests/protocol.test.mjs`、`tests/e2e.test.mjs`、`docs/qa-report.md`、`test-results/**`；`tests/helpers/**`、`tests/run-all.mjs`、`server.js`、`public/**`、`README.md`、`package.json` 均未改动；未执行 git commit/push。

---

## 附录 A：v0.1.1 验收历史（2026-12-17 11:22–11:26）

- v0.1.1（连点加速为主 + 摇一摇/手动蓄力加成、200 米混合结算、22 张 final 截图）由同一 QA 子代理完成全量验收：`npm test` 14/14 通过（protocol 10 + e2e 4），总耗时 205.5 秒，退出码 0。
- v0.1.1 期间 QA 提出并已由 Lead 修复的两项低优先级问题：① closing `phaseEndsAt` 小数毫秒（改为 `Math.round` 整数毫秒）；② 截止 tick 内物理越界（racing 物理只推进到 `min(now, phaseEndsAt)`，截止后越线不再算冲线）。protocol 用例 06/10 增加整数毫秒断言并通过。
- v0.0.0 遗留的 OBS-01（角色互斥）/OBS-02（NAME_INVALID 文档）在 v0.1.1 回归确认修复。v0.1.1 的旧 E2E 断言（`#pad-accel/#pad-charge`、`#btn-charge` 手动蓄力、摇一摇加成）与旧截图均已在 v0.1.2 废弃并替换。v0.1.1 的 22 张 final 截图在本轮前已清理。

## 附录 B：v0.0.0 验收历史（2026-12-16 17:06–17:14）

- v0.0.0（按住加速按钮 + 摇一摇按钮模式、80 米/30 秒、18 张截图）全量验收：`npm test` 14/14 通过（protocol 10 + e2e 4，0 失败，约 167.8 秒）。
- 当时发现 OBS-01（大屏连接可同时 `player:join`）与 OBS-02（`docs/protocol.md` NAME_INVALID 描述与超长截断不一致）两项低优先级问题，均由 Lead 修复；v0.1.1 起玩法改为连点加速，v0.1.2 起彻底改为连点/摇一摇二选一与结算走势图；本报告正文为 v0.1.2 最终验收结果。

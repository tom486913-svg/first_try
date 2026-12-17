# Shake Rush · 摇摇狂奔 — 集成 QA 自动化验收报告（v0.1.1）

- 执行人：集成 QA 子代理 `qa-runner`
- 执行日期：2026-12-17（Asia/Shanghai）；最终全量运行时间窗口约 11:22:37 – 11:26:02
- 最终验收命令：`npm test`（= `node tests/run-all.mjs`，串行运行 `protocol` → `e2e`）
- **最终结论：全部通过 — 14 / 14 个用例通过（protocol 10 / e2e 4），0 失败，总耗时 205.5 秒（约 3 分 26 秒），退出码 0**
- 版本说明：被测版本 **v0.1.1**（赛马体育转播 · 连点加速为主 + 摇一摇/手动蓄力加成 · 200 米混合结算：首名冲线后 5 秒收尾窗口）。v0.0.0 的验收历史见文末附录。
- 本次 QA 改动范围：仅 `tests/protocol.test.mjs`、`tests/e2e.test.mjs`、`docs/qa-report.md`、`test-results/**`；未改动 `server.js`、`public/**`、`README.md`、`package.json`、`tests/run-all.mjs`、`tests/helpers/**`；未做 git commit/push。

---

## 1. 测试环境

| 项目 | 值 |
|---|---|
| 操作系统 | Windows 10（Microsoft Windows NT 10.0.19045.0） |
| Shell | Windows PowerShell 5.1.19041.5607 |
| Node.js / npm | v24.19.0 / 11.17.0 |
| 浏览器 | Google Chrome 158.0.8127.109（`C:\Program Files\Google\Chrome\Application\chrome.exe`），playwright-core 1.66.0 headless 模式 |
| 测试依赖 | `playwright-core` 1.66.0、`ws` 8.23.2（node_modules 已安装） |
| 被测版本 | `package.json` 0.1.1；`server.js`（v0.1.1，含 Lead 的 closing 整数毫秒与截止 tick 物理裁剪两处修复）；`public/**` 为 phone-tap / screen-horse 完成后的最终 UI |
| 端口隔离 | protocol 使用 18920–18984 区间动态空闲端口，e2e 使用 18990 起端口；每个套件自起自停 `server.js` 子进程；不占用 8080/8443 |
| HTTPS 用例 | protocol 用例 09：`PORT` + `HTTPS_PORT` + 临时 `CERT_DIR`（`%TEMP%\shake-rush-qa\` 下，运行后已清理），不写入根目录 `.cert` |
| E2E 浏览器参数 | `--disable-gpu`、`--autoplay-policy=no-user-gesture-required`、`--disable-background-timer-throttling`、`--disable-backgrounding-occluded-windows`、`--disable-renderer-backgrounding`、`--disable-features=CalculateNativeWinOcclusion,IntensiveWakeUpThrottling`、`--no-first-run`、`--no-default-browser-check`、`--mute-audio` |

隔离与清理核查（最终运行后）：18920–18999 无遗留监听端口；无遗留 headless Chrome 或测试 node 子进程；临时证书目录已清空。工作区中另有一个非本 QA 启动的 `node server.js`（监听 8080/8443，用于开发预览，根目录 `.cert` 属其所有），与本轮测试无关，未做改动。

## 2. 测试资产与运行命令

| 文件 | 说明 |
|---|---|
| `tests/protocol.test.mjs` | 协议/服务端自动化验收 v0.1.1，10 个用例（本轮全部按新协议重写） |
| `tests/e2e.test.mjs` | 真实 Chrome 浏览器联调验收 v0.1.1，4 个用例（本轮按连点 UI 与新结算规则重写，生成 22 张最终截图） |
| `tests/run-all.mjs` | 串行调度两套测试、汇总结果并写 `test-results/qa/last-summary.json`（未改动，沿用） |
| `tests/helpers/{harness,http,server,client,ports}.mjs` | 沿用上一阶段 helpers（未改动） |
| `test-results/qa/protocol.log` `e2e.log` `npm-test.log` `last-summary.json` | 最终验收日志与机器可读汇总 |
| `test-results/qa/xss-lobby-text-*.png` | XSS 纯文本渲染证据（按“最终截图须干净昵称”的要求，未放入 final） |
| `test-results/final/*.png` | 22 张最终截图（见第 7 节） |

```powershell
# 全量（推荐；约 3 分 26 秒）
npm test

# 或直接调用 run-all，可只跑其中一套
node tests/run-all.mjs            # protocol + e2e
node tests/run-all.mjs protocol   # 仅协议/服务端（约 143 秒）
node tests/run-all.mjs e2e        # 仅真实浏览器 E2E（约 63 秒）

# 单独运行某一套 / 帮助
node tests/protocol.test.mjs
node tests/e2e.test.mjs
node tests/run-all.mjs --help
```

可选环境变量：`CHROME_PATH` 指定其他 Chrome；`NO_COLOR=1` 关闭彩色输出。

## 3. 通过 / 失败统计（最终 `npm test` 运行）

### 3.1 套件汇总

| 套件 | 通过 | 失败 | 总用例 | 套件耗时（RESULT） | 进程耗时（run-all） | 退出码 | 日志 |
|---|---:|---:|---:|---:|---:|---:|---|
| 协议/服务端 `tests/protocol.test.mjs` | 10 | 0 | 10 | 140,966 ms | 142.6 s | 0 | `test-results/qa/protocol.log` |
| 真实浏览器 E2E `tests/e2e.test.mjs` | 4 | 0 | 4 | 60,834 ms | 62.9 s | 0 | `test-results/qa/e2e.log` |
| **合计** | **14** | **0** | **14** | — | **205.5 s（3 分 25.5 秒）** | **0** | `test-results/qa/npm-test.log`、`last-summary.json` |

### 3.2 用例耗时明细

| 套件 | # | 用例（简题） | 耗时 | 结果 |
|---|---:|---|---:|---|
| protocol | 01 | HTTP：页面与静态资源、join-info、health、404/405、路径穿越防护 | 450 ms | PASS |
| protocol | 02 | WS 基础：welcome/config（v0.1.1 新字段）、ping-pong、畸形与未知消息、角色互斥、错误码、连续控制包 | 673 ms | PASS |
| protocol | 03 | 大厅：8 人、第 9 人 ROOM_FULL、昵称清洗截断、退出补位、掉线移除、重连顶号（新玩家字段） | 515 ms | PASS |
| protocol | 04 | 主持人权限、CANNOT_START、倒计时锁定、host:reset 与倒计时无人自动回大厅 | 7,772 ms | PASS |
| protocol | 05 | 速度模型（真实 20Hz 连点）：8 次/秒≈1.0、4 次/秒≈0.5、6 次/秒+shake0.7≈0.846、空包/旧 button≈0；停点/断流衰减与 tapRate 归零 | 10,726 ms | PASS |
| protocol | 06 | 混合结算（真实一局）：首名冲线→closing 收尾窗口→收尾期第 2 人冲线→窗口到期结束；冲线者按 finishTimeMs / 未完赛者按距离；已冲线重连保留成绩；自动回大厅 | 42,267 ms | PASS |
| protocol | 07 | 无人冲线：4 名慢速/不操作玩家跑满 30 秒，closing 全程 false、全部 finished=false/finishTimeMs=null，按距离降序排名 | 33,351 ms | PASS |
| protocol | 08 | 比赛中掉线：6 秒内重连恢复身份与距离；超时（约 6 秒）被移除；host:reset 只保留在线玩家 | 14,100 ms | PASS |
| protocol | 09 | HTTPS + wss：临时 CERT_DIR 自签证书、HTTPS join-info/页面、wss 握手与广播、默认校验拒绝自签 | 448 ms | PASS |
| protocol | 10 | 全员冲线提前结束：2 名玩家都能冲线，第 2 名冲线后立即进入 finished（不等满 5 秒收尾窗口） | 30,664 ms | PASS |
| e2e | 01 | 大屏 1920×1080 / 1280×720：加载、二维码、无溢出、Enter/按钮开始、R/返回大厅、无错误 | 8,725 ms | PASS |
| e2e | 02 | 全流程（2 控制器 + 大屏）：加入→大厅 reload→开始→连点冲线/低频未完赛→长按不加速→手动蓄力→比赛中 reload→收尾窗口→官方成绩→返回大厅 | 39,884 ms | PASS |
| e2e | 03 | 手机 390×844 / 360×640：加入校验、加入成功、大屏名字/lane、无“按住加速”、XSS 纯文本 | 5,607 ms | PASS |
| e2e | 04 | 键盘控制：Space/J/F 各计 1 tap、按住 repeat 不连续计 tap、S 提升 shake、输入框内正常输入 | 6,617 ms | PASS |

`RESULT` 行原文：

```text
RESULT {"suite":"protocol","passed":10,"failed":0,"total":10,"durationMs":140966}
RESULT {"suite":"e2e","passed":4,"failed":0,"total":4,"durationMs":60834}
```

> 统计口径：以 harness 的 `suite.test` 用例数为单位；每个用例内部包含数十条断言，任一断言失败即该用例 FAIL。最终运行 0 失败。

---

## 4. 覆盖范围与关键验证结论

### 4.1 协议 / 服务端（`tests/protocol.test.mjs`，10 用例，v0.1.1 全部重写/新增）

| # | 用例 | 验证要点与关键结论 |
|---|---|---|
| 01 | HTTP 基础 | `/`、`/screen`、`/screen/` 返回大屏 HTML，`/play`、`/play/` 返回手机 HTML（200 + text/html + 非空，不依赖具体 UI 版本/元素 ID）；`/api/health` 字段齐全；`/api/join-info` 的 `joinUrl`/`qrDataUrl`（合法 PNG）在 HTTP 模式下正确；运行时枚举 `public/` 下当前全部静态文件并校验逐字节一致（跳过并发重写中的文件）；404/ favicon 204；POST/PUT/PATCH/DELETE 全部 405 + `Allow: GET, HEAD`；编码路径穿越（`/..%2fserver.js` 等）全部 403 且不泄露 `server.js`/`package.json`/私钥；非法百分号编码 400 |
| 02 | WS 基础 + 角色互斥 | `welcome` 首包；`config` 13 个字段（含 `finishWindowMs=5000`、`tapRateCap=8`、`tapWindowMs=750`、`shakeBonusFactor=0.55`、`raceDistanceM=200`、`maxSpeedMps=8.5`）；初始 state 精确等于 `{room,phase:'lobby',round:0,phaseEndsAt:null,elapsedMs:0,closing:false,players:[]}`；`ping/pong`；9 种畸形/未知消息 → `BAD_MESSAGE`; 非大屏 host 指令 → `HOST_ONLY`，未加入 control/leave → `NOT_JOINED`；**角色互斥**：大屏连接发 `player:join` → `BAD_MESSAGE`（且仍可重复 `screen:hello`、空房间 host:start → `CANNOT_START`），已加入玩家发 `screen:hello` → `BAD_MESSAGE`；非法 `clientId`/昵称错误码；8 位与 64 位 clientId 边界；大厅新/旧格式控制包被静默忽略且 state 玩家字段严格为 v0.1.1 集合（含 `tapRate`/`finishTimeMs`，**无 `button`**）；250 条新旧格式混合突发控制包被静默限流、连接存活、服务端无异常日志 |
| 03 | 大厅 | 8 人加入：lane 0..7、颜色、`finished=false`/`finishTimeMs=null`/`rank=0`/`tapRate=0`/`shake=0`；昵称清洗与截断（控制字符删除、空白折叠、16 中文字符截 12、emoji 不拆代理对）；第 9 人 `ROOM_FULL`；退出即广播并空出 lane；补位取最小空 lane；大厅掉线立即移除；顶号恢复原 playerId/lane/昵称（`reconnected=true`）、旧连接 4001、不产生重复玩家、旧连接关闭不误标离线 |
| 04 | 主持人 / 倒计时 / 重置 | 无人 host:start → `CANNOT_START`；手机端 host 指令 → `HOST_ONLY`；倒计时 state/tick：`elapsedMs=0`、`closing=false`、**tick `rank=0`**、`finishTimeMs=null`、`tapRate=0`；倒计时期间控制包被忽略（tick 中 tapRate/shake/speed/distance 仍 0）；倒计时加入 → `ROOM_LOCKED`；重复 host:start → `CANNOT_START`；host:reset 保留 round/玩家并重置全部新字段；倒计时自动进入 racing：**首个 racing tick 即实时名次 1..N**、`phaseEndsAt` 为 30s 截止；比赛中 8 次/秒连点 1.2s 后 speed>0.5、tapRate>3、distance 增加、实时第 1；比赛中 host:reset 重置；倒计时中全员退出 → 自动回 lobby；仅剩掉线玩家的倒计时结束后直接回 lobby 并清理掉线者 |
| 05 | 速度模型 + 停点/断流 | 驱动为真实 20Hz 定时器 + 按真实时间累积 taps（与定时器漂移无关）。采样 1.5s（≥30 tick）：**8 次/秒**平均速度 ∈ [0.94, 1.0005]（校准探针实测 0.988，区间 0.904–1.0，tapRate 均值 7.83）；**4 次/秒**平均 0.5±0.05（实测 0.494，max≤0.52）；**6 次/秒+shake 0.7** 相对理论值 `1-0.25×0.615=0.84625` 误差 ≤0.045（实测 0.845），shake 恒为 0.7；**空包 20Hz**、**旧 `{button:true}` 长按** 全程 speed/tapRate/distance=0。停点阶段：tap8 停点但继续发空包 → 不是 350ms 断流，tapRate 在停点后 540–1300ms 随 750ms 窗口滑出归零、1.5s 后 speed≤0.05、期间 300ms 内 speed 仍>0.6；tap4 完全停发 → 首个 tapRate=0 的 tick 在 290–850ms（350ms 断流）出现、1.5s 后速度≤0.05；combo 完全停发 → 断流后 shake 同时清零（<280ms 内仍为 0.7）；重新发包 0.9s 后速度恢复>0.5 |
| 06 | 混合结算（真实一局，4 人） | A=10 次/秒（目标 1.0，约 23.7s 冲线）、B=7 次/秒+shake 0.7、C=2 次/秒、D=空包。首名 A 冲线后收到 `closing=true` 的 state：`phaseEndsAt` 为**整数毫秒**（Math.round 修复后）且精确等于 `min(30s, 开赛+A.finishTimeMs+5000)`、明显短于 30s；首名冲线前所有 tick `closing=false` 且 `phaseEndsAt` 保持 30s；收尾期 tick 持续携带 `closing=true` 与新 `phaseEndsAt`；B 在收尾窗口内继续奔跑并冲线（tick 可见，因 C、D 仍在线未完赛比赛不立即结束）；收尾窗口到期时结束（`serverTime` 与期望到期时刻误差 ≤ 数百 ms）；final state：A/B `finished=true`、`finishTimeMs` 递增、rank 1/2、distance=200，C/D `finished=false`、`finishTimeMs=null`、按距离排 3/4；之后验证：收尾期 A（已冲线）掉线重连保留 finished/finishTimeMs/rank、finished 阶段再掉线重连仍保留、新玩家 `RACE_FINISHED`、约 10s 自动回大厅（round/玩家 id/lane 保留、全部字段重置）、随后可立即开下一轮 |
| 07 | 无人冲线（真实 30 秒） | 4 名慢速/不操作玩家（4 次/秒≈125m、3 次/秒≈94m、2 次/秒≈60m、空包 0m）跑满 30 秒：开赛约 30 秒进入 finished；全程所有 tick/state `closing=false`、`phaseEndsAt` 保持 30s 截止、无人 finished；final state 全部 `finished=false`、`finishTimeMs=null`，按距离降序 W2>W3>W1>W4 排名；随后 host:reset 清理（自动回大厅由用例 06 覆盖） |
| 08 | 掉线重连 / 超时移除 | 两名 8 次/秒连点玩家；A terminate 后宽限期内保留（connected=false、finished=false、tapRate/shake 清零）；约 0.9s 后同 clientId 重连：`reconnected=true`、playerId/lane/round/name 不变、距离不回退、恢复连点后 1.5s 内距离继续增长且速度/tapRate 恢复、无重复玩家；B 掉线不重连约 6 秒（实测 5.6–7.0s 窗口）后移除并广播 state；A 继续比赛；host:reset 后大厅只保留 A |
| 09 | HTTPS + wss | 临时 CERT_DIR 生成自签证书（SAN 含 127.0.0.1/localhost）；HTTPS 页面 200；HTTPS join-info（`secureJoin=true`、`joinUrl=joinUrlHttps`）；`wss://` welcome/config/state 广播、角色互斥、ping/pong；HTTP 端口普通 `ws://` 与 wss 共享房间；默认证书校验拒绝自签 |
| 10 | 全员冲线提前结束 | A=10 次/秒、B=6 次/秒+shake 0.9，两人均能在收尾窗口内冲线；A 先冲线触发 closing（`phaseEndsAt` 整数、约 A+5s）；B 冲线后**立即**进入 finished（结束时刻≈B.finishTimeMs，早于收尾窗口到期 >200ms，最后 racing tick 到 finished 间隔 ≤200ms）；final state 两人均 `finished=true`/distance=200、rank 1/2、`finishTimeMs` 递增；收尾期 tick 中 B 始终未 finished（冲线即结束，不再产生 racing tick） |

补充：用例 06/10 在 Lead 完成两项小修后增加了整数断言（`Number.isInteger(closing.phaseEndsAt)` 与收尾 tick 的 `phaseEndsAt` 整数性），最终全量运行通过。

### 4.2 真实浏览器 E2E（`tests/e2e.test.mjs`，Chrome headless，4 用例，v0.1.1 全部重写）

| # | 用例 | 验证要点与关键结论 |
|---|---|---|
| 01 | 大屏 1920×1080 / 1280×720：加载、二维码、无溢出、阶段切换 | 无 console error/page error/失败请求/外链请求；`#qrImg` 的 `src` 与 `/api/join-info.qrDataUrl` 完全一致且可见加载；`#joinUrl` 与接口一致；开始按钮初始禁用、文案“开闸起跑”；3 名 WS 模拟玩家（追风少年 8 次/秒、赤兔骑士 3 次/秒、夜场黑马空包）加入后 `#joinCount=3`、`.li-name` 前三为三名玩家、其余“待定”、8 条赛道信息、就位提示 3 位；1920×1080 大厅无滚动/溢出、舞台完整在视口内、无“按住”文案；键盘 Enter → countdown（`#countdownOverlay` 显示、数字 1–3、`#rcLabel`“倒计时”、dock 切换）→ racing（遮罩隐藏、`#rcLabel`“比赛用时”、`#liveChipText`“LIVE”、`#closingBanner` 隐藏、`#rcDigits` 按 mm:ss.cc 递增、3 张 `.lb-card` 且手速/距离出现变化）；1280×720 racing 缩放适配、计时继续递增；按 R 回大厅（玩家保留、下一轮第 02 轮、结果层未开、1280×720 适配、停留 1.2s 不自动开赛）；点击 `#startBtn` 按钮 → countdown，再点 `#resetBtnRace` 回大厅（下一轮第 03 轮） |
| 02 | 全流程（2 真实手机页面 + 大屏） | 详见下方细项；结束无 console/page error、无失败请求、无外链 |
| 03 | 手机 390×844 / 360×640：加入校验、加入成功、大屏名字/lane、无“按住加速”、XSS | 390×844：加入页/大厅无横向与纵向溢出、无“按住/长按”类旧文案；空昵称与纯空白 → “请输入昵称”，13 字符 → 计数 13/12 且“昵称最多 12 个字符”，期间服务端 players=0；填入“手机甲”→ 截图 → 加入成功、`#lobby-name`/`#lobby-lane`（#1 赛道）、localStorage 三键、大屏第 1 条赛道显示“手机甲”且 `.li-no` 为 01；360×640：加入页/大厅无溢出、按钮与关键元素在视口内、加入“小屏用户”后大屏第 2 条赛道显示“小屏用户”、`#lobby-lane` #2 赛道；XSS：完整 payload（36 码点）被界面长度校验拦截（不提交、`window.__xss` 未设置）；直接经 WS 发送完整 payload 时服务端按码点截断为 `<img src=x o` 入房，大屏 `.li-name`/左侧赛道条与手机端 `.player-chip-name` 均以纯文本显示（子元素数 0、无注入 img/svg/script/iframe、`#qrImg` 以外无图片、无 `/x` 404 请求、`window.__xss` 未定义）；关闭该连接后 joinCount 回到 2；XSS 证据截图仅存 `test-results/qa/` |
| 04 | 键盘控制 | 焦点在 `#name-input` 时输入 `A S J F` 原样保留、不产生 taps；输入框内 Enter 提交加入；大屏 Enter 开始 → racing；加入后焦点不在输入框；Space、J、F 各按一次：页面实际发出的控制包 taps 恰好 +3，服务端 tick 峰值 tapRate≈4.0（>2.5 且 ≤4.01）、峰值 speed>0.2、产生位移，手机端 `#race-tap-rate` >0；等速度回落后：按住 Space（真实 keydown + 页面内派发 10 次 `repeat=true` 的自动重复事件）全程只产生 1 个 tap、服务端 tapRate≤1.33、speed≤0.2，松开不补发；S 连按 6 次：不产生 taps，服务端峰值 shake>0.4、峰值 speed>0.35，手机端能量 0→>30；大屏 R 回大厅、手机回 lobby；无 console/page error 与外链 |

**全流程（用例 02）细项（全部通过）：**

1. 加入：真实手机页面先后加入“小明”（lane 0）、“小红”（lane 1），`#lobby-lane` 为 #1/#2 赛道；加入页与大厅无溢出、无“按住”文案、含“连点加速”玩法；大屏 `#joinCount=2` 且 `.li-name` 前两位为小明/小红；大厅 `#lobby-tap-btn` 连点 3 次后 `#lobby-energy-num` 上升（单次蓄力 +0.34 约 0.15s 衰减完，故连点后立即读取）。截图 `screen-lobby-players-1920x1080.png`、`phone-lobby-390x844.png`。
2. **等待大厅 reload**：手机 A `reload()` 后自动重新加入回到 lobby 视图并显示“小明”（≤6s）；服务端仍 2 人、lane 0/1 保留、clientId 不变；大屏 joinCount 仍 2。
3. 点击大屏 `#startBtn` → countdown：两台手机自动进入 race 视图并显示倒计时遮罩（数字 1–3）与正确姓名，左右连点区 `#tap-left`/`#tap-right` 与 `#btn-charge` 均存在；随后 racing，遮罩隐藏；比赛视图无“按住”文案。
4. **A 快速连点**：先做 3 次真实鼠标点击（左/右/左），页面发出的控制包 taps 恰好 +3；随后启动页面内连点泵（每 100ms 向 `#tap-left`/`#tap-right` 交替派发真实 `PointerEvent('pointerdown')`，走被测页面真实事件处理）。
5. **长按不持续加速**：B 用真实鼠标按住 `#tap-left` 约 760ms（期间 `is-down` 视觉态生效）→ 页面发出的控制包 taps 全程只 +1（长按 320ms 时 +1、760ms 时仍 +1，松开后不补发）；服务端 tick 中 B 的 tapRate≤1.33、speed≤0.2、位移<2m。
6. **手动蓄力**：B 快速点击 `#btn-charge` 5 次 → 服务端 tick 峰值 shake>0.6、峰值 speed>0.3，手机端 `#race-energy-num` >40%；蓄力点击不产生 taps；停手 1.7s 后 shake/speed 与手机能量均回落到 0。
7. **B 低频连点**（页面内连点泵 2.5 次/秒，仅点 `#tap-left`）1.4s 后核对服务端：A tapRate>6、speed>0.8、rank 1、距离>28m；B rank 2、tapRate 1.3–4.1、speed 0–0.5、A 领先 B>18m；A 手机端 HUD：姓名/第 1 名/共 2 人/第 N 轮/“剩余时间”/剩余秒数递减/距离>28m/速度>25 km/h/手速>6 次/秒/总里程 200/收尾横幅与冲线遮罩隐藏；截图 `phone-racing-390x844.png`。
8. 大屏 racing：`#rcLabel`“比赛用时”、`#liveChipText`“LIVE”、`#rcDigits` >3s、`#rcRemain` 递减、2 张 `.lb-card` 中按昵称找到小明卡片（含高手速/领先/速度）与小红卡片（含手速/落后）、左侧赛道条含姓名与 km/h；1920×1080 无溢出；截图 `screen-racing-1920x1080.png`。切 1280×720：无滚动/溢出、2 张卡片、计时继续递增；截图 `screen-racing-1280x720.png`；恢复 1920×1080。
9. 手机 B 切 360×640（保持低频连点）：race 视图无横向/纵向溢出，左右点击区尺寸 >100×150 且在视口内，`#btn-charge` 在视口内，控制包仍以约 20Hz 发送（300ms ≥4 包）；截图 `phone-racing-360x640.png`；恢复 390×844 后停止 B 连点泵。
10. **比赛中 reload B**：`reload()` 后 ≤6s 自动恢复 race 视图、“小红”身份、`#countdown-overlay` 隐藏；服务端仍 racing、2 人、B 的 playerId 不变、connected=true、finished=false、finishTimeMs=null、距离不回退、clientId 不变；恢复后 700ms 内继续发出 ≥8 个控制包（约 20Hz）；期间 A 仍保持 tapRate>6、speed>0.8。
11. **首名冲线 → 收尾窗口**：observer 收到 `closing=true` 的 state：A.finished=true、`finishTimeMs` 为整数且约 22–28.5s、rank 1、distance=200、tapRate=0；B finished=false、finishTimeMs=null、rank 2、distance 在 2–120m 且落后 >80m；`phaseEndsAt` 为整数毫秒且等于 `min(30s, 开赛+A.finishTimeMs+5000)`、比 30s 截止缩短 >500ms。
12. **大屏收尾**：`#stage[data-closing=true]`、`#closingBanner` 显示、`#closingBannerSec`/`#closingSec` ∈ (0,5]、`#rcLabel`“收尾冲刺”、`#liveChipText`“CLOSING”、榜单副标提示收尾窗口、收尾横幅含“首名：小明 · 冲线 00:xx.xx”、左侧小明赛道条显示“获胜/冲线时间”、小红赛道条显示“收尾冲刺”、小明卡片显示获胜/冲线时间；1920×1080 无溢出；截图 `screen-closing-1920x1080.png`。
13. **手机 A 冲线遮罩**：`#finish-overlay` 显示、`#finish-time` 等于服务端 finishTimeMs 的 mm:ss.cc 格式化、`#finish-rank`“1”、`#finish-sub` 显示等待收尾/等待其他选手、`#timer-cap` 为“收尾冲刺/已冲线”、点击区锁定；截图 `phone-finish-overlay-390x844.png`。
14. **手机 B 收尾**：`#timer-cap` 文本变为“收尾冲刺”、`#race-timer` 切换为收尾窗口剩余（≤5s）、`#closing-banner` 显示且 `#closing-left` ∈ (0,5]、`#race-foot-hint` 含“最后机会”、未显示冲线遮罩、点击区未锁定；无横向溢出；截图 `phone-closing-390x844.png`。
15. **收尾到期 → finished**：observer 收到 finished state，其 `serverTime` 在期望到期时刻的 [−2, +300]ms 内；A finished=true/finishTimeMs 不变/rank 1/distance=200；B **finished=false、finishTimeMs=null**、rank 2、distance<120 且 <200；全部 speed/tapRate/shake=0、connected=true；收尾期所有 tick 均为 closing=true、A 已冲线、B 未冲线。
16. **大屏官方成绩**：`#results.is-open`、`aria-hidden=false`、`#stage[data-phase=finished]`、`#closing=false`、`#rcLabel`“官方成绩”、`#liveChipText`“FINAL”、`#rcDigits` 等于 A 冲线用时；`#resultsChip` 含“第 N 轮”与“2”；`#podium1` 非 ghost 且 `.po-name`=小明、`.po-result`=“冲线 00:xx.xx”；`#podium2` 非 ghost 且为小红、`.po-result`=“未完赛 · 距离 xx.x m”；`#podium3` 为 ghost（虚位以待）；`#boardList` 真人行恰 2 行且逐字段等于 `[{rank:'1',name:'小明',lane:'L01',result:'冲线 00:xx.xx',tag:'冲线'}, {rank:'2',name:'小红',lane:'L02',result:'未完赛 · xx.x m',tag:'未完赛'}]`，其余 6 行为 ghost；B 行不含“冲线”；`#boardCount`“共 2 人 · 200M”；`#autoNextRound` 为当前轮+1、`#autoNextSec` ∈ [1,10]；`#resultsResetBtn` 可见；1920×1080 无溢出、无“按住”文案；截图 `screen-results-1920x1080.png`。
17. **手机 A 结果页（冲线）**：`#view-result`、`#result-hero[data-finished=true]`、`data-tier=gold`、标题“冲线！”、`#result-rank`“1”、姓名小明、`#result-finish-time` 等于 “00:xx.xx”（与服务端一致）、`#result-distance`“200.0”、`#result-total`“2”、副标含“冲线用时 00:xx.xx”、`#result-medal` 显示“冠军”、`#result-list` 两行（小明“冲线 00:xx.xx” is-finished；小红“未完赛 · xx.x m” is-unfinished）、`#result-next-num` ∈ [1,10]、无横向溢出；截图 `phone-result-finished-390x844.png`。
18. **手机 B 结果页（未完赛）**：`#result-hero[data-finished=false]`、tier=none、标题“第 2 名”、rank 2、姓名小红、`#result-finish-time`=“未完赛”、`#result-finish-card` 带 is-unfinished、`#result-distance` <200 且与服务端最终距离（1 位小数）一致、`#result-dist-total`“200”、副标“未完赛 · 距离 xx.x m”、不显示奖牌、榜单中 B 行为“未完赛 · …”、`#result-next-num` ∈ [1,10]；无横向溢出；截图 `phone-result-unfinished-390x844.png`。
19. **360×640 结果页（未完赛）**：切 360×640 后无横向溢出、主卡在视口内、`#result-finish-time` 仍为“未完赛”、底部倒计时行在视口内可见；截图 `phone-result-360x640.png`；恢复 390×844。
20. **返回大厅**：点击前确认服务端仍为 finished（未到 10s 自动回大厅）；点击大屏 `#resultsResetBtn` → `#stage[data-phase=lobby]`、`#results` 关闭；两台手机均回到 lobby 视图并保持“小明/小红”、`#lobby-lane` #1/#2 赛道；服务端 lobby、round 不变、2 名玩家 id/lane 保留、数据归零（distance=0/finished=false/finishTimeMs=null/rank=0）；大屏 `#joinCount=2`、开始按钮可用、“开闸起跑”、下一轮提示为当前轮+1；1920×1080 适配；截图 `screen-lobby-after-return-1920x1080.png`、`phone-lobby-after-return-390x844.png`。

---

## 5. 发现的问题与修复

### 5.1 v0.1.1 最终验收结论

**最终全量验收未发现新的服务端/前端功能性 Bug（0 个）**；以下为本轮周期内 QA 提出并已由 Lead 修复的两项低优先级问题，以及 v0.0.0 遗留项的回归确认。

| 编号 | 来源 / 严重性 | 问题与复现 | 处理结果 |
|---|---|---|---|
| FIX-01 | v0.1.1 protocol 阶段 QA 观察（低） | closing 阶段 `phaseEndsAt` 为小数毫秒：旧实现用 tick 内插值浮点 `firstFinishMs` 计算 `racingStartedAt + firstFinishMs + finishWindowMs`，实测 `closing.phaseEndsAt=1797476895631.1873`（整数截止为 1797476896733），而协议 §3 写明时间戳为服务端毫秒；closing tick 同样携带小数。客户端按数字倒计时不受影响 | Lead 已修复：`server.js` 中 `firstFinishAt = racingStartedAt + Math.round(firstFinishMs)`。QA 在 protocol 用例 06/10 增加 `Number.isInteger(phaseEndsAt)` 断言并最终全量通过；E2E 全流程同样断言 closing `phaseEndsAt` 为整数 |
| FIX-02 | v0.1.1 protocol 阶段 QA 疑问（低，边界） | 截止 tick 内越线是否计入：旧 `gameLoop` 对整段 `dt` 执行物理与冲线判定后才检查 `now >= phaseEndsAt`，若玩家在 30s 截止或收尾窗口到期的同一 tick 内、插值冲线时刻晚于截止仍会被记为 finished | Lead 已修复：racing 物理只推进到 `Math.min(now, room.phaseEndsAt)`（`stepEnd`/`stepDt`），截止后越线不再算冲线。QA 已复核代码并回归全量测试通过（该毫秒级边界未单独构造确定性 E2E 复现） |
| FIX-03 | v0.0.0 OBS-01（低，加固项） | 同一 WS 连接 `screen:hello` 后可再 `player:join` 同时拥有主持人权限与选手身份 | v0.1.1 `server.js` 已实现互斥；本轮 protocol 用例 02/09 回归：大屏连接 `player:join` → `BAD_MESSAGE`，玩家连接 `screen:hello` → `BAD_MESSAGE` |
| FIX-04 | v0.0.0 OBS-02（低，文档） | 协议 §4.5 原写 `NAME_INVALID：昵称为空或超长`，与“超长截断”的实现/§6 不一致 | `docs/protocol.md` 已更新为“昵称为空或清洗控制字符/空白后为空（超长昵称按 Unicode 码点截断，不报错）”；本轮 protocol 与 E2E 按该契约验证 |

### 5.2 本轮测试脚本自身的问题修正记录（非业务 Bug，供 Lead 核对）

| 现象 | 根因（测试侧） | 修正 |
|---|---|---|
| 全流程“大厅点按蓄力测试”读数为 0→0 | 单次手动蓄力 +0.34，按 2.3/s 衰减约 0.15s 即归零；测试在点击后 220ms 才读 | 改为连点 3 次并在约 25ms 后读取，断言能量上升 |
| E2E 用例 03 “手机大厅不应出现注入元素” 3≠0 | 选择器把大厅内合法的 SVG 图标计入 | 收窄为 `#view-lobby img/iframe/script` 与玩家列表内 svg，且昵称容器子元素数仍严格断言 0 |
| 用例 01 countdown 时 `#rcLabel` 仍为“等待开赛” | `#rcLabel` 在 rAF 渲染循环中更新，`waitPhase` 返回时下一帧尚未执行 | 增加 `waitForFunction(#rcLabel==='倒计时')` 后再断言 |
| 全流程“大屏榜首卡片应为小明”失败（`.lb-card` 第 1 个元素是小红） | `.lb-card` 的 DOM 顺序不是按名次实时重排的（名次反映在卡片内容/其它渲染中），按数组下标断言不成立 | 改为按昵称查找卡片并断言其内容（高手速/领先/落后/获胜等），不再依赖 DOM 下标 |
| protocol 首轮 2 个 FAIL：未加入 `player:control` 返回 `NOT_JOINED` 被期望成 `BAD_MESSAGE`；racing 首个 tick 的 rank 被期望为 0 | 均为旧测试假设错误（`player:control` 是合法类型；协议规定 racing 阶段 rank 从第一个 tick 起即为实时名次） | 已在 protocol 测试中修正；v0.1.1 重写时保持正确契约 |

以上均未修改任何业务代码；最终 `npm test` 一次通过（14/14）。

---

## 6. 已知无法自动验证项（需人工/真机/现场确认）

1. **真机体感授权与摇一摇手感**：headless Chrome 无真实加速度计与 `DeviceMotionEvent`，无法验证 iOS 13+ 权限弹窗、Android 传感器权限、HTTPS 下的摇动阈值/增益/衰减体感。自动化用协议层直接注入 `shake`（覆盖 0.55 加成公式）与手机端 `#btn-charge` / 键盘 `S` 作为降级路径；真实摇动手感需真机彩排确认。
2. **真实触屏与多点触控**：E2E 对 `#tap-left`/`#tap-right` 采用“真实鼠标点击（A 的前 3 次点击、B 的长按）+ 页面内 10Hz/2.5Hz 合成 `PointerEvent('pointerdown')` 派发到真实事件处理器”；未验证真实手机触屏的触摸延迟、双拇指同时点击、pointerId 复用、浏览器手势（双击缩放/下拉刷新）对点击区的影响。
3. **操作系统级按键自动重复**：Playwright/CDP 的 `keyboard.down` 不产生系统级自动重复，E2E 通过页面内派发 10 次 `repeat=true` 的 `KeyboardEvent('keydown')` 覆盖 `if (e.repeat) return` 分支；真实键盘按住时的 OS 重复节奏未实测（逻辑等价）。
4. **公网 HTTPS / 受信任证书 / 手机首次信任自签证书交互**：仅用临时 `CERT_DIR` 自签证书 + `rejectUnauthorized:false` 验证了 HTTPS 页面、join-info 与 wss 链路（protocol 用例 09）；E2E 在 HTTP 模式下运行（`NO_HTTPS=1`），未在浏览器里验证 HTTPS 页面与手机首次信任自签证书的界面流程，也未验证公网域名/CA 证书。
5. **现场局域网与多真机并发**：真实 Wi-Fi/热点下的延迟丢包、二维码被真机摄像头扫描、8 台真机同时加入同场竞技、AP 隔离、手机锁屏/切后台/来电对 20Hz 控制、重连与收尾结算的影响。E2E 用 2 个真实手机页面 + WS 模拟玩家；8 人满员、限时 30 秒多人名次等由 protocol 用例以 WS 客户端覆盖。
6. **赛马动画/体育转播包装的观感与性能**：`screen-horse.js` 的奔跑/冲线/庆祝动画、镜头跟随、粒子/彩带、WebAudio 合成音效与开关、震动反馈、全屏按钮、不同显示器/投屏缩放下的观感与 8 马 60fps 性能，截图与 DOM 断言不能替代人工走查。
7. **移动浏览器兼容性**：iOS Safari / 微信内置浏览器 / 各 Android 厂商浏览器的 100vh、地址栏收缩、安全区、`touch-action`、页面可见性与焦点差异；自动化仅覆盖桌面 Chrome 的 390×844 / 360×640 移动视口仿真。
8. **长时间稳定性**：多轮连续比赛（>2 轮）、数小时挂机、频繁重连/顶号/网络抖动的浸泡与压力测试；本轮覆盖关键分支与真实一整局。
9. **未单独实测的边界**：首名冲线晚于 25s 时“收尾截止被 30s 总时限封顶”的情形未单独跑一局（protocol 用例 06/10 覆盖收尾窗口缩短与全员冲线立即结束，并断言 ≤30s 公式；无人冲线跑满 30 秒由用例 07 覆盖）；E2E 未等待 10 秒自动回大厅（用 `#resultsResetBtn` 提前返回，自动回大厅由 protocol 用例 06 实测）；新 E2E 未等待 8 台真实手机。

---

## 7. 截图清单（`test-results/final/`，共 22 张）

最终 `npm test` 生成的 22 张 PNG，全部为干净昵称（小明/小红/手机甲/小屏用户及模拟玩家名，无 XSS 测试名）。★ 为交付要求的核心截图。手机截图在 `deviceScaleFactor=2` 下输出（CSS 390×844 → 780×1688 px；CSS 360×640 → 720×1280 px），桌面截图为 1×。

| 文件 | 视口（像素） | 内容 | 用例 |
|---|---|---|---|
| `screen-lobby-players-1920x1080.png` ★ | 1920×1080 | 全流程大厅：小明/小红已入闸、二维码、开闸起跑按钮 | e2e-02 |
| `screen-racing-1920x1080.png` ★ | 1920×1080 | 全流程比赛中：镜头跟随小明、左侧赛道实况（速度/手速）、底部实时榜单（小明领先/小红落后） | e2e-02 |
| `screen-closing-1920x1080.png` ★ | 1920×1080 | 全流程收尾窗口：CLOSING、顶部“收尾冲刺/收尾剩余”、收尾横幅、冲线印章（小明 00:xx.xx）、小红“收尾冲刺” | e2e-02 |
| `screen-results-1920x1080.png` ★ | 1920×1080 | 全流程官方成绩：领奖台（冠军小明“冲线 00:xx.xx”、亚军小红“未完赛 · 距离 xx.x m”、季军虚位以待）、完整榜单 2 人 + 6 虚位、自动返回大厅倒计时、返回大厅按钮 | e2e-02 |
| `screen-racing-1280x720.png` ★ | 1280×720 | 全流程比赛中 1280×720 缩放适配 | e2e-02 |
| `phone-join-390x844.png` ★ | 390×844（780×1688） | 加入页：已填“手机甲”，计数 3/12，加入按钮 | e2e-03 |
| `phone-lobby-390x844.png` ★ | 390×844（780×1688） | 等待大厅（小明、#1 赛道、体感/点按蓄力测试、连点加速玩法） | e2e-02 |
| `phone-racing-390x844.png` ★ | 390×844（780×1688） | 小明连点加速比赛中：第 1 名/共 2 人、约 30 km/h、手速约 8 次/秒、+1 连点反馈、已跑距离与 200 米进度 | e2e-02 |
| `phone-finish-overlay-390x844.png` ★ | 390×844（780×1688） | 小明冲线遮罩：“冲线！00:xx.xx / 第 1 名 / 等待收尾 · 还剩 x 秒” | e2e-02 |
| `phone-closing-390x844.png` ★ | 390×844（780×1688） | 小红收尾冲刺：计时区“收尾冲刺 3.x 秒”、收尾横幅“首名已冲线 · 最后机会”、底部“最后机会！继续连点冲线，仍按冲线时间排名” | e2e-02 |
| `phone-result-finished-390x844.png` ★ | 390×844（780×1688） | 小明结果页（冲线者）：冲线！冠军、冲线成绩 00:xx.xx、200.0/200 米、共 2 人、榜单（小红“未完赛 · xx.x m”）、下一轮倒计时 | e2e-02 |
| `phone-result-unfinished-390x844.png` ★ | 390×844（780×1688） | 小红结果页（未完赛）：“第 2 名”、“未完赛 · 距离 xx.x m”、冲线成绩“未完赛”、距离 <200、榜单 | e2e-02 |
| `phone-racing-360x640.png` ★ | 360×640（720×1280） | 360×640 比赛中（小红低频连点，左右点击区、HUD、进度均无溢出） | e2e-02 |
| `phone-result-360x640.png` ★ | 360×640（720×1280） | 360×640 未完赛结果页（主卡、数据、榜单与底部倒计时均在视口内） | e2e-02 |
| `screen-lobby-players-1920x1080-t1.png` | 1920×1080 | 用例 01：3 名 WS 模拟玩家（追风少年/赤兔骑士/夜场黑马）大厅 | e2e-01 |
| `screen-racing-1920x1080-t1.png` | 1920×1080 | 用例 01：3 名模拟玩家比赛中（Enter 开始） | e2e-01 |
| `screen-racing-1280x720-t1.png` | 1280×720 | 用例 01：1280×720 比赛中 | e2e-01 |
| `screen-lobby-1280x720.png` | 1280×720 | 用例 01：按 R 返回大厅后的 1280×720 大厅（玩家保留、下一轮第 02 轮） | e2e-01 |
| `screen-lobby-after-return-1920x1080.png` | 1920×1080 | 全流程结果页点击“返回大厅”后的大屏 | e2e-02 |
| `phone-join-360x640.png` | 360×640（720×1280） | 360×640 加入页（已填“小屏用户”） | e2e-03 |
| `phone-lobby-360x640.png` | 360×640（720×1280） | 360×640 等待大厅（小屏用户、#2 赛道） | e2e-03 |
| `phone-lobby-after-return-390x844.png` | 390×844（780×1688） | 全流程返回大厅后手机仍留在等待大厅（小明） | e2e-02 |

另行保存的证据（不在 final，避免 XSS 测试名进入最终截图）：`test-results/qa/xss-lobby-text-1920x1080.png`、`test-results/qa/xss-lobby-text-390x844.png` —— 截断后的 `<img src=x o` 昵称在大屏与手机端均以纯文本显示、无注入元素。

---

## 8. 其他说明

- 最终产物（日志、22 张截图、`last-summary.json`）全部来自 2026-12-17 的 `npm test` 全量运行；运行前已清空 `test-results/final/` 与 `test-results/qa/` 的旧版本文件，中间调试日志/探针已清理。
- 单次全量耗时 205.5 秒（protocol ≈ 143 秒 + e2e ≈ 63 秒），在 3–4 分钟目标内；耗时大头是真实等待：3 秒倒计时、A 约 24s 真实冲线、5 秒收尾窗口、10 秒取消/自动回大厅验证、6 秒掉线宽限、30 秒无人冲线/限时局、全员冲线局。
- 手机连点泵与 `__wsSent` 插桩均为测试侧仅在浏览器页面内注入的探针（不修改应用代码）：前者向真实 `#tap-left`/`#tap-right` 派发 `pointerdown`，后者包装 `WebSocket.prototype.send` 统计真实发出的 `player:control.taps`；页面主流程、渲染与 WS 通信均由被测代码真实执行。
- 若宿主负载极高或系统计时器分辨率变化，个别时序断言仍可能抖动；阈值均留有余量（速度目标 ±0.045/±0.05、收尾与结束时刻 +300ms、reload ≤6s、自动回大厅 9.5–10.9s 等）。建议复测直接执行 `npm test`。

---

## 附录：v0.0.0 验收历史（2026-12-16）

- v0.0.0（按住加速按钮 + 摇一摇按钮模式，80 米/30 秒）由同一 QA 子代理完成全量验收：`npm test` 14/14 通过（protocol 10 + e2e 4，0 失败，约 167.8 秒）；当时截图 18 张（`#pad-accel`/`#pad-charge` 操作界面）。
- 当时发现并报告：OBS-01 大屏连接可同时 `player:join`（角色未互斥，低）；OBS-02 `docs/protocol.md` §4.5 的 `NAME_INVALID` 描述与超长截断行为不一致（文档，低）。两项随后由 Lead 修复（见 FIX-03/FIX-04）。
- v0.1.1 起玩法彻底改为连点加速（`#tap-left`/`#tap-right`）+ 摇一摇/手动蓄力加成 + 200 米混合结算；旧的 `#pad-accel`/`#pad-charge`/按住加速断言与旧截图已全部废弃并替换。本报告正文为 v0.1.1 的最终验收结果。

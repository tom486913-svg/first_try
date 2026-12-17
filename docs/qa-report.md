# Shake Rush · 摇摇狂奔 — 集成 QA 自动化验收报告

- 执行人：集成 QA 子代理 `qa-runner`
- 执行日期：2026-12-16（Asia/Shanghai）；QA 首轮全量验收 17:06:37 – 17:09:25；Lead 按 5.2 修复 OBS-01/02 后复跑 17:11:33 – 17:14:20
- 最终验收命令：`npm test`（= `node tests/run-all.mjs`，串行运行 `protocol` → `e2e`）
- **最终结论：全部通过 — 14 / 14 个用例通过，0 失败，总耗时 167.4 秒（约 2 分 47 秒），退出码 0（修复后复跑结果一致）**
- 业务代码改动：QA 首轮验收期间无业务代码改动；验收后 Lead 仅按 5.2 对 `server.js`（角色互斥加固）与 `docs/protocol.md`（OBS-02 文档一致性）做了最小修改并复跑全量测试通过；未改动 `public/**`、`package.json`。

---

## 1. 测试环境

| 项目 | 值 |
|---|---|
| 操作系统 | Windows 10（Microsoft Windows NT 10.0.19045.0） |
| Shell | Windows PowerShell 5.1.19041.5607 |
| Node.js | v24.19.0 |
| npm | 11.17.0 |
| 浏览器 | Google Chrome 158.0.8127.109（`C:\Program Files\Google\Chrome\Application\chrome.exe`），Playwright headless 模式 |
| 测试依赖 | `playwright-core` 1.66.0、`ws` 8.23.2（已安装于 node_modules） |
| 被测服务端 | `server.js`（首轮验收零改动；验收后仅按 OBS-01 增加大屏/玩家角色互斥），每个测试套件用 `PORT` + `NO_HTTPS=1` 在 18920–18999 区间自选空闲端口自起自停 |
| HTTPS 用例 | `tests/protocol.test.mjs` 用例 10：`PORT` + `HTTPS_PORT` + 临时 `CERT_DIR`（位于 `%TEMP%\shake-rush-qa\`），不写入项目根目录 `.cert` |
| 浏览器启动参数 | `--disable-gpu`、`--autoplay-policy=no-user-gesture-required`、`--disable-background-timer-throttling`、`--disable-backgrounding-occluded-windows`、`--disable-renderer-backgrounding`、`--disable-features=CalculateNativeWinOcclusion,IntensiveWakeUpThrottling`、`--no-first-run`、`--no-default-browser-check`、`--mute-audio` |

隔离与清理：

- 测试不占用、不访问 8080 / 8443；端口由 `tests/helpers/ports.mjs` 在 18920–18999 内动态探测（protocol 用 18920–18984 区间，e2e 用 18990 起）。
- 每个用例 `finally` 关闭 WS 连接、浏览器上下文与 server 子进程；进程级 `installSignalCleanup` 在 Ctrl+C/终止时兜底清理。
- 最终运行后已核查：18920–18999 无遗留监听端口，无遗留的测试 node/Chrome（headless）进程。
- 注：运行期间存在另一个（非本 QA 启动的）开发服务 `node server.js` 监听 8080/8443 并持有根目录 `.cert`，与本轮测试无关，未做任何改动。

## 2. 测试资产与运行命令

| 文件 | 说明 |
|---|---|
| `tests/protocol.test.mjs` | 协议/服务端自动化验收，10 个用例 |
| `tests/e2e.test.mjs` | 真实 Chrome 浏览器联调验收，4 个用例（含 18 张截图） |
| `tests/run-all.mjs` | 串行调度两套测试、实时输出、汇总结果并写 `test-results/qa/last-summary.json`；可用参数只跑其一 |
| `tests/helpers/ports.mjs` | 新增：在指定区间查找连续空闲端口 |
| `tests/helpers/{harness,http,server,client}.mjs` | 复用上一任 QA 留下的 helpers，**未修改** |
| `test-results/qa/protocol.log` `e2e.log` `npm-test.log` `last-summary.json` | 最终验收日志与机器可读汇总 |
| `test-results/final/*.png` | 关键截图（见第 7 节） |

运行命令：

```powershell
# 全量（推荐；约 2 分 45 秒）
npm test

# 或直接调用 run-all，可只跑其中一套
node tests/run-all.mjs            # protocol + e2e
node tests/run-all.mjs protocol   # 仅协议/服务端（约 116 秒）
node tests/run-all.mjs e2e        # 仅真实浏览器 E2E（约 50 秒）

# 单独运行某一套 / 查看帮助
node tests/protocol.test.mjs
node tests/e2e.test.mjs
node tests/run-all.mjs --help
```

可选环境变量：`CHROME_PATH` 指定其他 Chrome 可执行文件；`NO_COLOR=1` 关闭彩色输出（run-all 默认对子进程关闭）。

## 3. 通过 / 失败统计（`npm test`，2026-12-16；下表为 OBS 修复后复跑数据）

### 3.1 套件汇总

| 套件 | 通过 | 失败 | 总用例 | 套件耗时（RESULT） | 进程耗时（run-all） | 退出码 | 日志 |
|---|---:|---:|---:|---:|---:|---:|---|
| 协议/服务端 `tests/protocol.test.mjs` | 10 | 0 | 10 | 115,023 ms | 116.6 s | 0 | `test-results/qa/protocol.log` |
| 真实浏览器 E2E `tests/e2e.test.mjs` | 4 | 0 | 4 | 48,606 ms | 50.8 s | 0 | `test-results/qa/e2e.log` |
| **合计** | **14** | **0** | **14** | — | **167.4 s（2 分 47 秒）** | **0** | `test-results/qa/npm-test.log`、`last-summary.json` |

> QA 首轮验收运行（17:06:37 – 17:09:25）同样是 14/14 通过（167.8 s）；上表与 `test-results/qa/` 下最新日志为 Lead 按 5.2 修复后的复跑结果（17:11:33 – 17:14:20）。3.2 节逐用例耗时为 QA 首轮实测，复跑耗时在毫秒级抖动范围内。

### 3.2 用例耗时明细

| 套件 | # | 用例（简题） | 耗时 | 结果 |
|---|---:|---|---:|---|
| protocol | 01 | HTTP：页面与静态资源、join-info、health、404/405、路径穿越防护 | 358 ms | PASS |
| protocol | 02 | WS 基础：welcome/config、ping-pong、畸形与未知消息、错误码、连续控制包 | 726 ms | PASS |
| protocol | 03 | 大厅：8 人、第 9 人 ROOM_FULL、昵称清洗截断、退出补位、掉线移除、重连顶号 | 517 ms | PASS |
| protocol | 04 | 主持人权限、CANNOT_START、倒计时锁定、host:reset、倒计时无人回大厅 | 7,538 ms | PASS |
| protocol | 05 | 输入断流 350ms：button/shake 清零、速度衰减、恢复后重新加速 | 7,138 ms | PASS |
| protocol | 06 | 完整一局：0.58 / 0.68 / 组合 clamp 1.0、冲线名次、RACE_FINISHED、自动回大厅 | 28,112 ms | PASS |
| protocol | 07 | host:reset 取消结果自动回大厅 | 22,901 ms | PASS |
| protocol | 08 | 比赛中掉线：6 秒内重连恢复、超时移除、reset 只保留在线玩家 | 14,093 ms | PASS |
| protocol | 09 | 限时 30 秒：按距离补名次并置 finished=true | 33,355 ms | PASS |
| protocol | 10 | HTTPS + wss（临时 CERT_DIR 自签证书、默认校验拒绝自签） | 448 ms | PASS |
| e2e | 01 | 大屏 1920×1080 / 1280×720：加载、二维码、无溢出、阶段切换、Enter 开始 | 9,260 ms | PASS |
| e2e | 02 | 全流程（2 控制器 + 大屏）：加入→reload→按住加速/点按蓄力→reload 恢复→结果→返回大厅 | 28,417 ms | PASS |
| e2e | 03 | 手机 390×844 / 360×640：加入校验、加入成功、大屏出现玩家、XSS 昵称 | 5,370 ms | PASS |
| e2e | 04 | 键盘控制：Space 加速、S 蓄力、大屏 Enter 开始 | 5,849 ms | PASS |


`RESULT` 行原文：

```text
RESULT {"suite":"protocol","passed":10,"failed":0,"total":10,"durationMs":115187}
RESULT {"suite":"e2e","passed":4,"failed":0,"total":4,"durationMs":48896}
```

> 统计口径：以 harness 的 `suite.test` 用例数为单位；每个用例内部包含数十条 `assert` 断言，任何一条失败即该用例 FAIL。最终运行 0 失败。

---

## 4. 覆盖范围与关键验证结论

### 4.1 协议 / 服务端（`tests/protocol.test.mjs`，10 用例）

| # | 用例 | 验证要点与关键实测（最终运行全部通过） |
|---|---|---|
| 01 | HTTP：页面/静态资源/join-info/health/404/405/路径穿越 | `/`、`/screen`、`/screen/` 返回大屏 HTML；`/play`、`/play/` 返回手机 HTML；HEAD 返回 200 空 body 且带 Content-Length；`/api/health` 字段齐全；`/api/join-info` 在 HTTP 模式下 `secureJoin=false`、`joinUrlHttps=null`、`joinUrl=joinUrlHttp=http://<preferredHost>:<port>/play`，`qrDataUrl` 为合法 PNG（签名 `89504e470d0a1a0a`）；7 个静态 CSS/JS 与磁盘文件逐字节一致；`/definitely-missing.html` 404、`/api/not-exist` 404 JSON、`/favicon.ico` 204；POST/PUT/PATCH/DELETE 全部 405 且带 `Allow: GET, HEAD`；`/..%2fserver.js` 等 4 条编码穿越全部 403、`/js/%2e%2e/...` 等返回 400/403/404，均不泄露 `server.js` / `package.json` / 私钥；非法百分号编码 400 |
| 02 | WS 基础 | 连接后首条消息为 `welcome`；`config` 的 11 个字段逐个与协议一致；初始 state 为空大厅；`ping` 的 `t` 为数字/字符串/缺省时均正确回 `pong`（缺省回 `null`）；9 种畸形/非法/未知消息均回 `BAD_MESSAGE` 且连接仍可用；未加入的 control/leave 回 `NOT_JOINED`，非大屏 host:start/host:reset 回 `HOST_ONLY`；非法 clientId/缺 clientId 回 `BAD_MESSAGE`，空/空白/纯控制字符/非字符串昵称回 `NAME_INVALID`；8 位与 64 位 clientId 边界均可加入；已加入连接再次 join 或发 `screen:hello` 均 `BAD_MESSAGE`；大厅控制包被静默忽略（button 仍 false、无 error）；250 条突发控制包被静默限流、无 error、连接存活、`/api/health` 正常、新连接可继续 ping |
| 03 | 大厅 | 8 人依次加入：lane=0..7、颜色=laneColors[lane]、id 唯一、状态按 lane 升序；昵称清洗与截断：`"  Alpha\0  Beta  "→"Alpha Beta"`、16 个中文字符截为前 12 个、13 个 emoji 截为 12 个且不拆代理对、连续空白折叠、C0/C1 控制字符删除、12 字符边界保留、13 字符截断；第 9 人 `ROOM_FULL`（满员优先于昵称校验）；退出后立即广播且空出 lane；补位者取得最小空 lane；大厅 terminate 立即移除；已退出连接 control/leave 回 `NOT_JOINED`；顶号（相同 clientId 新连接）恢复原 playerId/lane/昵称、`reconnected=true`、旧连接以 **4001 replaced** 关闭且不会被误标离线、不产生重复玩家；再次加入仍 `ROOM_FULL` |
| 04 | 主持人权限、倒计时锁定、重置与空倒计时 | 无人时 host:start → `CANNOT_START`；手机端 host:start / host:reset → `HOST_ONLY` 且状态不变；开始后 countdown、round+1、phaseEndsAt≈now+3000、tick `remainingMs`≤3000；倒计时中控制包被忽略（button=false/shake=0/无位移）；新玩家加入 → `ROOM_LOCKED`；再次 host:start → `CANNOT_START`；倒计时中 host:reset → 立刻 lobby、round 与玩家保留并重置；倒计时结束自动进入 racing（phaseEndsAt−接收时刻≈30000ms、首个 racing tick 位移 0 且 rank 1..N）；比赛中 A 按住 0.9s 后位移>2m、speed≈0.58、button=true、实时第 1 名（其余 2/3 名）；比赛中 host:reset → lobby、round 保留、3 人重置；倒计时中 3 人全部主动退出 → 自动回 lobby、round 保留；仅 1 名玩家在倒计时中掉线 → 倒计时剩余约 3 秒结束后直接回 lobby、掉线玩家被清理、round 保留（实测 2.2–4.0s 窗口内） |
| 05 | 输入断流（350ms） | 按住 1.2s 后 speed≈0.58；停止控制包后首个 button=false 的 tick 出现在停发后约 350–720ms 窗口内，同时 shake 清零、速度仍在滑行（>0.4）；约 0.75s 后速度衰减>0.25；约 1.5s 后 speed≈0、位移基本停止；重新发包 0.7s 后 speed>0.5、button=true |
| 06 | 完整一局（3 人，含自动回大厅） | 采样 1.5s 窗口（≥25 tick）：按键-only 平均速度≈0.58（≤0.581）、摇动(shake=0.8)-only 平均≈0.68（≤0.681）、组合(button+shake=0.8) 被 clamp 到 1.0；button/shake 标志逐 tick 一致；实时名次 C=1/B=2/A=3、距离 C>B>A；约 14.6s 全部真正冲线（80m）；由 tick 验证 C 先冲线（此时 B、A 未完赛且比赛继续）、随后 B 冲线（A 仍继续）；最终 state rank A=3/B=2/C=1、distance=80、speed/button/shake 归零、round=1；finished 新玩家加入 → `RACE_FINISHED`；finished 原玩家重连 `reconnected=true` 保留 playerId/lane、旧连接 4001；结果页 `phaseEndsAt−receipt≈10000ms`；自动回大厅实测在 9.3–11.0s 窗口内，round=1 与 3 名玩家 id/lane/昵称保留、数据全部重置；之后可立刻 host:start 开第 2 轮 |
| 07 | host:reset 取消自动回大厅 | 单人全速约 8.7s 冲线进入 finished（phaseEndsAt−receipt≈10s）；停留 1.2s 后仍为 finished；主持人发 host:reset 后**立即**回 lobby 且早于原自动回大厅时刻；原自动回大厅时刻+900ms 内不再出现任何重复 state 广播（证明 10 秒定时器已取消），状态保持 lobby、round=1、玩家保留并重置；随后 host:start 可正常开第 2 轮 |
| 08 | 比赛中掉线重连 / 6 秒超时移除 | 两人比赛中 A 异常断开：宽限期内保留玩家（players=2、A.connected=false、B 仍在线）；约 0.9s 后同 clientId 重连：`reconnected=true`、playerId/lane/round/昵称不变、距离不回退且无异常跳变；恢复控制后 1.5s 内距离继续增长、速度恢复>0.5、无重复玩家；B 掉线不重连：约 6 秒（实测 5.6–7.0s 窗口）后从 players 移除并广播 state，期间比赛继续；只剩 A 且未完赛时比赛不结束；host:reset 后大厅只保留在线的 A，B 不被带回 |
| 09 | 限时 30 秒按距离补名次 | A 全速（button+shake=1.0）、B 只按住前 10 秒、C 不动；A 约 8.7s 冲线后比赛继续进行（连续 20 个 tick 验证 phase 仍 racing、A finished/rank1、B 未完成/rank2、C rank3）；约 30s（实测 29.3–30.9s 窗口）进入 finished：A rank1/distance=80；B 被置 `finished=true`、rank2、distance≈56m（断言 45–64 且 <79.95，未真正冲线）；C 被置 `finished=true`、rank3、distance=0；全部速度/输入归零；结果页 `phaseEndsAt−receipt≈10s`；最后一条 racing tick 出现在 28s 之后 |
| 10 | HTTPS 启动 + wss | 临时 CERT_DIR 下生成 `dev-key.pem`/`dev-cert.pem`/`dev-meta.json`（SAN 含 127.0.0.1、localhost）；HTTPS 页面 `/screen`、`/play` 200；HTTPS `/api/join-info`：`httpsEnabled=true`、`secureJoin=true`、`joinUrl=joinUrlHttps=https://<host>:<httpsPort>/play`、`joinUrlHttp` 为 http 地址、二维码 PNG 合法，HTTP 取到的 join-info 一致；`wss://` 连接收到 welcome、screen:hello、player:join（lane 0）、state 广播、ping/pong；普通 `ws://`（HTTP 端口）与 wss 共享同一房间状态；默认证书校验（`rejectUnauthorized: true`）握手被拒绝，证明 wss 走真实 TLS |

### 4.2 真实浏览器 E2E（`tests/e2e.test.mjs`，Chrome headless，4 用例）

| # | 用例 | 验证要点与关键实测（最终运行全部通过） |
|---|---|---|
| 01 | 大屏 1920×1080 / 1280×720 加载、布局、阶段切换、Enter 开始 | 无 console error / page error / 失败请求；`#qrImg` 的 `src` 与 `/api/join-info.qrDataUrl` 完全一致且已加载可见（naturalWidth>0、fallback 隐藏）；`#joinUrl` 与 join-info 一致且带实际端口；无人时开始按钮禁用；3 名 WS 模拟玩家加入后 joinCount=3、`.li-name` 出现三名玩家、8 条赛道信息渲染、开始按钮可用；1920×1080 下 lobby/countdown/racing 均无滚动条、body 不溢出、舞台完整在视口内；键盘 Enter → countdown（遮罩显示、倒计时数字、比赛 dock 显示、大厅 dock 隐藏）→ 3 秒后 racing（时钟 20–30s 且递减、ROUND 01、3 张排行榜卡片、距离出现增长）；切 1280×720 后仍无滚动条/溢出且时钟继续递减；键盘 R 重置 → lobby、玩家保留、下一轮提示第 02 轮、停留 1.5s 不自动开赛 |
| 02 | 全流程（2 真实手机控制器 + 大屏） | 详见下方「全流程细项」；结束后无 console/page error 或失败请求 |
| 03 | 手机 390×844 / 360×640 加入校验、加入成功、大屏出现玩家、XSS | 390×844：空昵称→“请输入昵称”，纯空白→“请输入昵称”，13 字符→计数 13/12 且提示“昵称最多 12 个字符”，三次失败期间服务端 players=0；合法昵称“手机甲”加入成功、localStorage 保存 `shakeRush.{name,clientId,playerId}`、lane=#1 赛道、lobby 视图无横向溢出、大屏 joinCount=1 且出现“手机甲”；360×640：join 视图无横向溢出且加入按钮在视口内，加入“小屏用户”成功，大屏 joinCount=2，lobby 视图无横向溢出、关键元素不越界；XSS：完整 payload `<img src=x onerror="window.__xss=1">`（36 码点）被手机界面以长度校验拦截且未到达服务端（players 仍为 2）；直接经 WS 发送该 payload，服务端按码点截断为 `<img src=x o` 并入房，大屏 `.li-name` 与手机 `.player-chip-name` 均以纯文本显示（子元素数 0、无注入的 img/svg/script/iframe、`window.__xss` 未定义、无 `/x` 404 请求）；关闭该连接后大厅 joinCount 回到 2 |
| 04 | 键盘控制（控制器 Space / S + 大屏 Enter） | 焦点在 `#name-input` 时输入 `A S` 原样保留、不触发控制；输入框内 Enter 提交加入；大屏 Enter 开始→countdown→racing；加入后焦点离开输入框；按住 Space 0.9s：服务端 tick `button=true`、speed≈0.58（>0.5 且 ≤0.581）、位移增加、手机 UI `is-pressed`；松开 Space 后服务端 `button=false`、speed<0.2、UI 取消按下态；连续按 S 8 次：服务端峰值 shake>0.4、峰值 speed>0.3、手机能量显示上升、button 始终 false；大屏 R 重置后手机回到 lobby 视图 |

**全流程（用例 02）细项：**

1. 真实手机页面先后加入“小明”（lane 0）、“小红”（lane 1）；大屏 `joinCount=2` 且出现两名玩家；截图 `screen-lobby-players-1920x1080.png`。
2. **等待大厅 reload**：手机 A `reload()` 后自动重新加入回到 lobby 视图并显示“小明”，耗时 ≤6s；服务端仍为 2 人（无重复）、lane 0/1 保留、localStorage `clientId` 不变；大屏 joinCount 回到 2。
3. 点击大屏 `#startBtn` → countdown：两台手机自动进入 race 视图并显示倒计时遮罩与正确姓名；随后 racing，遮罩隐藏。
4. **控制器 A 按住 `#pad-accel` 约 2.5 秒**：服务端 `button=true`、`shake=0`、平均/末值 speed≈0.58（断言 >0.4、>0.54 且 ≤0.581）、距离明显增加；手机端显示已完成距离 >1m、速度 >0 km/h、标签“加速中！”、名次第 1、共 2 人；截图 `phone-racing-390x844.png`。
5. **松开 A**：服务端 `button=false` 且 speed<0.25，手机 UI 取消按下态。
6. **控制器 B 连续快速点按 `#pad-charge` 12 次**（每次真实 mouse down/up，间隔约 50ms）：服务端峰值 shake>0.5、峰值 speed>0.35（目标 0.85×shake）、button=false、B 位移增加 >0.3m；手机端能量显示上升且峰值 ≥50。
7. **B 停手**：约 1.8s 后服务端 shake≈0、speed≈0、button=false，手机端能量环回到 0。
8. 两人同时按住加速约 1.4s：服务端双方 button=true、speed>0.5、A 领先 B；截图 `screen-racing-1920x1080.png`；大屏切 1280×720 检查无滚动条/溢出并截图 `screen-racing-1280x720.png`，恢复 1920×1080。
9. 手机 B 在按住状态下临时切换 360×640 视口：无横向溢出、race 视图无需纵向滚动、`#pad-accel`/`#pad-charge` 均在视口内且尺寸足够；视口变化后服务端仍 button=true、speed>0.5；截图 `phone-racing-360x640.png`；恢复 390×844。
10. **比赛中 reload 手机 A**：`reload()` 后 ≤6s 自动恢复 race 视图且姓名为“小明”、倒计时遮罩隐藏；服务端仍 racing、2 人、A 的 playerId 不变、connected=true、lane=0、距离不小于 reload 前；再次按住 `#pad-accel` 1.2s 后 button=true、speed>0.5、距离继续增加 >2m（截图 `phone-racing-after-reload-390x844.png`）；此时距 racing 开始仍在 30 秒限时内。
11. 等待完赛（上限 45s）：进入 finished；A/B 的 playerId 保留、均 finished，rank 分别为 1、2，冠军真实冲线（distance≥79.95）；大屏结果层打开并出现领奖台姓名；大屏 DOM 冠军/亚军与“小明/小红”名次一致，`#boardList` 非幽灵行恰为 2 行且按名次排序，`autoNextRound` 等于「当前 round+1」（ROUND 03），自动回大厅倒计时 ≤10s；1920×1080 结果页无溢出，截图 `screen-results-1920x1080.png`。
12. 两台手机进入 result 视图，显示各自姓名/名次（与服务端一致）/距离/共 2 人/榜单 2 行/下一轮倒计时；手机结果页无横向溢出；截图 `phone-result-390x844.png`。
13. 点击大屏 `#resultsResetBtn`（返回大厅）→ lobby：结果层关闭、joinCount=2、开始按钮可用、下一轮提示为「第 03 轮」；两台手机切回 lobby 视图并保持“小明/小红”身份，round 不变（=2）、玩家 id/lane 保留、数据归零；截图 `screen-lobby-after-return-1920x1080.png`、`phone-lobby-after-return-390x844.png`。

---

## 5. Bug 列表

### 5.1 结论

**本轮自动化验收未发现需要修复的前端 / 服务端功能性 Bug（阻断、严重、一般：0 个；通过率 14/14）。**

### 5.2 低风险观察与改进建议（不计为失败，不阻塞验收）

| 编号 | 严重性 | 位置 | 现象与复现 | 影响与建议 |
|---|---|---|---|---|
| OBS-01 | 低（加固项） | `server.js` 的 `joinPlayer`（连接角色与玩家身份未互斥） | 用同一 WS 连接依次发送 `{"type":"screen:hello"}` 与 `{"type":"player:join","name":"主持兼选手","clientId":"rolecheck-0001"}`：返回 `player:joined`（lane 0）；随后同一连接发送 `{"type":"host:start"}` 仍能成功进入 countdown（实测 `host:start after join => state countdown round=1`）。`screen:hello` 仅拒绝已是玩家的连接，但 `player:join` 未拒绝已是 screen 角色的连接。 | 正常前端不会触发（`screen.js` 从不发 `player:join`，`play.js` 从不发 `screen:hello`），仅自定义/恶意客户端可同时拥有主持人权限与选手身份，可在局域网现场环境自开/自加/自重置。协议未明文禁止“同一连接身兼两职”，属于角色分离加固项；建议 `joinPlayer` 对 `client.role === 'screen'` 返回 `BAD_MESSAGE`（或 `HOST_ONLY` 类错误），并在 `docs/protocol.md` 注明。 |
| OBS-02 | 低（文档一致性） | `docs/protocol.md` §4.5 vs §6 与 `server.js`/`play.js` 实现 | §4.5 错误枚举写 `NAME_INVALID：昵称为空或超长`；但 §6 写“服务端会清洗控制字符并裁剪到 12 个字符（按 Unicode 码点）”，实际行为也是**截断**：经 WS 发送 13 个字符的昵称会成功加入并返回截断后的 12 字符，不返回 `NAME_INVALID`（`NAME_INVALID` 仅用于空/清洗后为空/非字符串）；手机端对 >12 码点则在界面层直接拦截并提示“昵称最多 12 个字符”，不会提交。 | 行为本身自洽且有测试覆盖；仅协议文档 §4.5 描述与实现/§6 不一致，易误导测试与客户端开发。建议将 §4.5 改为“昵称为空或清洗后为空”，超长统一表述为“服务端按码点截断”。 |

**验收后处置（Lead，2026-12-16）**：

- **OBS-01 已修复**：`server.js` 的 `joinPlayer` 在入口增加 `client.role === 'screen'` 检查，已声明大屏身份的连接再发 `player:join` 会收到 `BAD_MESSAGE`；`docs/protocol.md` §5.1 已注明大屏与玩家身份互斥。
- **OBS-02 已修复**：`docs/protocol.md` §4.5 的 `NAME_INVALID` 改为“昵称为空或清洗后为空”，并注明超长昵称按 Unicode 码点截断。
- **修复后复跑**：`npm test` 在 17:11:33 – 17:14:20 再次全量通过：protocol 10/10、e2e 4/4、合计 14/14，退出码 0，总耗时 167.4 秒；日志见 `test-results/qa/protocol.log`、`e2e.log`、`npm-test.log`、`last-summary.json`。

补充说明（非 Bug）：无鉴权 / 无 TLS 客户端证书 / 无公网暴露属于本地现场 Demo 设计前提；`screen:hello` 本身无口令，仅靠“先声明后发指令”的约定，公开托管前仍需主持人鉴权与 Origin 校验（见 `docs/feasibility.md` 与 `docs/tech-research.md`）。

### 5.3 本轮测试脚本自身的误报记录（非业务 Bug，均已在最终版修正，供 Lead 核对）

| 现象（曾出现在中间运行日志） | 根因（测试侧） | 修正 |
|---|---|---|
| 未加入连接发送 `{"type":"player:control"}` 返回 `NOT_JOINED`，旧测试期望 `BAD_MESSAGE` | `player:control` 是合法消息类型，未加入时按协议枚举回 `NOT_JOINED` | 将该 payload 移出畸形消息列表，单独断言 `NOT_JOINED` |
| racing 首个 tick 的 `rank` 不是 0，导致“位移与名次为 0”断言失败 | 协议规定 racing 阶段 rank 为实时名次；distance 均为 0 时按 lane 升序给 1..N | 改为断言首个 racing tick `distance===0` 且 `rank=[1,2,3]` |
| 全流程结果页 `autoNextRound` 实际为 `ROUND 03`，旧断言期望 `02` | E2E 同一服务端先跑了用例 01（消耗了第 1 轮），全流程实际是第 2 轮，结果页「下一轮」= 当前轮+1 = ROUND 03 | 改为从服务端 state 读取当前轮次，断言 `ROUND (round+1)`、重置后 round 不变等相对值 |
| E2E 用例 01 “三条赛道信息”断言失败（8 !== 3） | 大屏 DOM 始终渲染 8 条赛道（空位为“空位 0X”） | 改为断言 8 条赛道且 3 名玩家昵称包含在内 |
| 全流程 “按住 2.5 秒应收到足够 tick: 0” | 测试把消息索引 `mark` 与消息接收时间戳 `_recvAt` 直接比较 | 改为记录 `Date.now()` 后按时间戳切片 |
| E2E 中间运行因前序用例失败导致大厅非空/轮次非预期 | 用例失败后残留进行中状态；轮次为全局计数 | 每个 E2E 用例开头用 WS 主持人 `host:reset` 归位，并全部改为相对轮次断言 |

以上均为测试脚本问题，未修改任何业务代码；最终 `npm test` 一次通过（14/14）。

---

## 6. 已知无法自动验证项（需人工/真机/现场确认）

1. **真机体感授权与摇一摇手感**：headless Chrome（桌面）没有真实加速度计与 `DeviceMotionEvent`，无法自动验证 iOS 13+ `requestPermission` 授权弹窗、Android Chrome 传感器权限、HTTPS 安全上下文下的摇动检测阈值/增益/衰减体感。自动化改用协议层直接注入 `shake`（覆盖 0.68 逻辑）与手机端 `#pad-charge` / 键盘 `S` 蓄力作为兜底路径验证；真实摇动手感需真机人工确认。
2. **公网 HTTPS / 受信任证书 / 手机首次信任自签证书交互**：仅用临时 `CERT_DIR` 自签证书 + `rejectUnauthorized:false` 验证了 HTTPS 页面、join-info 与 wss 握手链路，以及默认校验会拒绝自签证书；未验证手机浏览器首次访问时“连接不安全/高级/继续访问”的真实 UI 与系统信任流程，也未验证公网域名/CA 证书。
3. **现场局域网与多真机并发**：真实 Wi-Fi/热点下的延迟与丢包、二维码被真机摄像头扫描、多台手机同时加入（8 人满员真实设备）、AP 隔离/访客网络限制、手机休眠/切后台/锁屏对 20Hz 控制包与重连的影响。E2E 用 2 个真实 Chrome 手机页面 + 3 个 WS 模拟玩家；大厅 8 人与第 9 人满员、限时 30 秒多人名次由 protocol 用例覆盖（WS 客户端）。
4. **真实媒体与观感**：合成音效（WebAudio）听感、音效开关、震动反馈（`navigator.vibrate`）、全屏按钮、动画流畅度与视觉细节（截图仅验证布局与内容，不替代人工走查）；真实显示器分辨率/缩放/投屏下的观感。
5. **移动浏览器兼容性**：iOS Safari / 微信内置浏览器 / Android 各厂商浏览器的 100vh、地址栏收缩、下拉刷新、页面隐藏与恢复、Wake Lock 等差异；自动化仅覆盖桌面版 Chrome 的移动视口仿真。
6. **长时间稳定性**：多轮连续比赛（>2 轮）、数小时挂机、频繁重连/顶号/网络抖动的浸泡与压力测试；本轮仅覆盖若干关键分支与一轮全流程。
7. **协议层未在真实浏览器里验证的分支**：`RATE_LIMITED` 显式报错、结果阶段掉线保留到回大厅、顶号时旧页面“已被其他页面接管”提示、面板隐藏自动松手等（部分有客户端自测；本轮 E2E 因时间/复杂度未全部纳入）。

---

## 7. 截图清单（`test-results/final/`）

最终 `npm test` 生成 18 张 PNG。★ 为交付要求的 8 张关键截图；手机截图在 `deviceScaleFactor=2` 下输出（CSS 390×844 → 780×1688 px；CSS 360×640 → 720×1280 px），桌面截图为 1×。

| 文件 | 视口（CSS / 像素） | 内容 | 用例 |
|---|---|---|---|
| `screen-lobby-players-1920x1080.png` ★ | 1920×1080 | 全流程大厅：真实手机“小明/小红”已加入，二维码、加入链接、开始按钮可用 | e2e-02 |
| `screen-racing-1920x1080.png` ★ | 1920×1080 | 全流程比赛中：ROUND 02、剩余约 22.6s、两条赛道奔跑、实时排行榜（小明 23.3m / 小红 13.6m，两人均为“加速”状态） | e2e-02 |
| `screen-racing-1280x720.png` ★ | 1280×720 | 全流程比赛中缩放到 1280×720 的整屏适配 | e2e-02 |
| `screen-results-1920x1080.png` ★ | 1920×1080 | 全流程结果页：领奖台（冠军小明、亚军小红，均 80.0 m）、完整名次 2 人、自动下一轮 ROUND 03、返回大厅按钮 | e2e-02 |
| `phone-join-390x844.png` ★ | 390×844（780×1688） | 手机加入页：已填“手机甲”，计数 3/12，加入按钮 | e2e-03 |
| `phone-racing-390x844.png` ★ | 390×844（780×1688） | 控制器 A（小明）按住加速中：第 1 名/共 2 人、已完成 13.9/80 米、20 km/h、加速中！、剩余 27.2 秒、能量 0% | e2e-02 |
| `phone-racing-360x640.png` ★ | 360×640（720×1280） | 控制器 B（小红）按住加速时切到 360×640 的比赛中视图（无溢出） | e2e-02 |
| `phone-result-390x844.png` ★ | 390×844（780×1688） | 控制器 A 结果页：冲线！冠军、80.0/80 米、共 2 人、榜单、7.6s 后回大厅 | e2e-02 |
| `screen-lobby-players-1920x1080-t1.png` | 1920×1080 | 用例 01：3 个 WS 模拟玩家加入后的大厅 | e2e-01 |
| `screen-racing-1920x1080-t1.png` | 1920×1080 | 用例 01：3 个模拟玩家比赛中（Enter 开始） | e2e-01 |
| `screen-lobby-1280x720.png` | 1280×720 | 用例 01：按 R 重置后 1280×720 大厅（玩家保留，下一轮第 02 轮） | e2e-01 |
| `screen-lobby-after-return-1920x1080.png` | 1920×1080 | 全流程结果页点击返回大厅后的大屏 | e2e-02 |
| `phone-join-360x640.png` | 360×640（720×1280） | 360×640 加入页（已填“小屏用户”） | e2e-03 |
| `phone-lobby-390x844.png` | 390×844（780×1688） | 390×844 等待大厅（手机甲） | e2e-03 |
| `phone-lobby-360x640.png` | 360×640（720×1280） | 360×640 等待大厅（小屏用户） | e2e-03 |
| `phone-lobby-xss-text-390x844.png` | 390×844（780×1688） | 手机端把截断后的 `<img src=x o` 昵称以纯文本显示，无 HTML 注入 | e2e-03 |
| `phone-racing-after-reload-390x844.png` | 390×844（780×1688） | 比赛中 reload 自动恢复比赛视图与身份后再次按住加速 | e2e-02 |
| `phone-lobby-after-return-390x844.png` | 390×844（780×1688） | 大屏返回大厅后手机仍留在等待大厅（小明） | e2e-02 |

---

## 8. 其他说明

- 最终产物（日志、截图、`last-summary.json`）全部来自 2026-12-16 的 `npm test` 全量运行；中间调试日志已清理，仅保留最终结果。
- 单次全量耗时约 2 分 48 秒（protocol ≈ 116 秒 + e2e ≈ 50 秒），落在 2–3 分钟目标附近；耗时大头是真实等待：3 秒倒计时、~14.6 秒完赛、10 秒结果自动回大厅、10 秒取消验证、6 秒掉线宽限、30 秒限时。
- 判定阈值均留有余量（如速度目标 ±0.012、350ms 断流 320–720ms、6 秒宽限 5.6–7.0s、30 秒限时 29.3–30.9s、自动回大厅 9.3–11.0s），以适应 Windows 定时器抖动；若宿主机器负载极高，仍建议重跑一次确认。
- E2E 默认使用 HTTP 模式（`NO_HTTPS=1`）以简化加入流程；HTTPS/wss 在 protocol 用例 10 单独验证。E2E 中 360×640 正式加入页/大厅使用独立的 360×640 移动上下文，比赛中的 360×640 截图由按住状态的 390×844 上下文临时 `setViewportSize` 获得并验证无溢出、pointer capture 未丢失。
- 复测记录：Lead 已按 OBS-01/OBS-02 修复并复跑 `npm test` 通过（14/14）；后续如修改客户端选择器或流程，需同步检查 `tests/e2e.test.mjs`。

# Shake Rush Demo · 开发任务书与分工

项目名：**Shake Rush · 摇摇狂奔**（大屏体感竞速 Demo）

## 产品一句话
大屏展示 8 条赛道的 80 米竞速；观众用手机扫码进入控制器，**摇手机**或**按住加速按钮**为自己的小人提速，先冲线者获胜。

## 视觉方向
- 风格：夜场体育场 + 霓虹街机转播感，不要普通后台管理风。深墨蓝/靛紫背景、发光赛道、暖色高亮点缀、粗细对比强烈的标题排版、大数字、动效克制但速度感强。
- 配色基准：背景 `#070B18` / `#0D1328` / `#141B36`，主高光 `#FFE45C`（荧光黄）与 `#FF6A3D`（橙红），辅助青 `#2ED9FF`；选手颜色来自服务端 `laneColors`。
- 字体：不依赖外网字体/CDN（现场可能离线）。中文用系统字体栈（`"Microsoft YaHei", "PingFang SC", "Noto Sans SC", sans-serif`），数字/英文标题可用 `Impact, "Arial Black", "Bahnschrift", sans-serif` 并配字距。
- 禁止任何外部网络资源（无 Google Fonts、无 CDN JS/CSS、无外链图片）。图形用 CSS/SVG/Canvas 自绘或内联 data URI。
- 所有文案中文为主，可配英文小标（如 `SHAKE RUSH`）。

## 文件归属（严禁修改不属于自己的文件）
| 负责人 | 文件 |
|---|---|
| Lead | `server.js`、`package.json`、`docs/*`、`README.md`、`tests/*`、启动脚本 |
| 大屏端子代理 | `public/screen.html`、`public/css/screen.css`、`public/js/screen.js`，可新增 `public/js/screen-*.js` / `public/assets/screen-*` |
| 手机端子代理 | `public/play.html`、`public/css/play.css`、`public/js/play.js`，可新增 `public/js/play-*.js` / `public/assets/play-*` |

公共契约只读：`docs/protocol.md`。服务端由 Lead 提供，可随时用 `node server.js` 启动测试（默认 HTTP 8080 / HTTPS 8443）。

## 大屏端（`/screen`，1920×1080 设计基准，兼容 1280×720 及以上）

必须实现：
1. 连接 `ws(s)://<同源>/ws`；连接后发 `screen:hello`；处理 `welcome`、`state`、`tick`；断线退避重连并重发 `screen:hello`；顶部/角落显示连接与延迟状态。
2. 加载 `/api/join-info` 获取 `qrDataUrl` 与 `joinUrl`；大厅阶段醒目展示二维码 + 链接文本 + 已加入人数。二维码必须用 `joinInfo.qrDataUrl`。若 `qrDataUrl` 为 null 显示链接文本。给出简短扫码提示（如“手机扫码 · 摇一摇或按住加速”）。若 `!secureJoin` 可提示“当前为 HTTP 模式，体感需 HTTPS”。
3. 舞台：8 条固定赛道（lane 0..7，分别使用 `config.laneColors`），空赛道显示“等待加入”/编号；有玩家时绘制选手（按 `lane` 就位）、昵称、速度表现、当前名次。比赛阶段展示 80 米全程（起点→终点），选手位置与 `distance / raceDistanceM` 成比例，至少 30fps 顺滑（推荐 Canvas 自绘 + rAF 插值；若用 DOM 需同样保证动效质量）。冲线瞬间有明确反馈。
4. 各阶段 UI：
   - `lobby`：舞台/选手休息态 + 右侧或底部“扫码加入”卡片 + 已加入玩家列表 + 主持人主按钮“开始比赛”（0 人时禁用；也可按 Enter/空格触发）。发送 `host:start`。
   - `countdown`：全屏/舞台中央巨大 3→2→1 倒计时（由 `tick.remainingMs` 驱动）+“准备起跑”；期间保持赛道可见。
   - `racing`：顶部大计时（`remainingMs` 秒数）、轮次、实时排行榜（按 `tick.players[].rank` 或排序）；赛场内选手实时移动、跑步动画、速度条/能量感。
   - `finished`：冠军/前三领奖展示（昵称、颜色、名次、距离）+ 完整名次列表；显示“X 秒后进入下一轮”；提供“返回大厅”按钮（`host:reset`）。
5. 主持人操作：开始比赛（`host:start`）、返回大厅（`host:reset`）；键盘 Enter/空格开始（在大厅且非输入框）、R 重置；按钮操作后避免重复触发（服务端会校验）。
6. 响应式：16:9 大屏优先，窗口缩放不破版、不出现滚动条；字体用 `clamp()/vw` 或等比缩放。手机端页面不需适配。
7. 性能与稳定：Canvas 根据 `devicePixelRatio` 缩放；`tick` 30Hz 更新目标值，rAF 做平滑插值；页面后台再回来不疯跑（使用时间差上限）。
8. 玩家昵称一律 `textContent` 渲染，防 XSS。
9. 音效（加分项，非必须）：用 WebAudio 合成倒计时滴答/发令/冲线音效；必须默认静音或提供清晰的声音开关，且不能因自动播放策略报错影响主流程。
10. 空态：无人时也要好看（展示赛道、规则说明、二维码），不要像坏掉。

## 手机端（`/play`，竖屏优先，360×640 至 430×932 均须好用）

必须实现：
1. 连接同源 `/ws`，处理 `welcome`、`state`、`tick`、`player:joined`、`pong`、`error`；自动重连（0.5s→4s 退避+抖动）。
2. `localStorage` 保存 `name`、`clientId`、`playerId`。`clientId` 用 `crypto.getRandomValues` 或 `Math.random` 生成（不要只用 `crypto.randomUUID`，HTTP 局域网下可能不存在）。刷新/重连后若 `playerId` 在 `state.players` 中或本地有保存，自动用原 `clientId` 发 `player:join`（大厅/比赛/结果阶段均按协议处理）。
3. 加入界面（仅当未加入且 `state.phase === 'lobby'`）：品牌标题、昵称输入（1~12 字符，去首尾空格；可用保存的昵称预填）、醒目“加入赛场”按钮。若 `state.phase` 为 `countdown`/`racing`：显示“比赛进行中，请稍候”，并自动在该轮结束后（收到 `lobby` 状态）切回加入表单；`finished` 阶段显示“本轮即将结束，马上开始下一轮”。若 `ROOM_FULL`/`ROOM_LOCKED`/`RACE_FINISHED` 等错误，展示中文 `error.message` 并可重试。
4. 等待大厅（已加入且 `phase === 'lobby'`）：显示自己颜色/昵称/赛道号、“已加入，等待主持人开始比赛”、玩法提示（摇手机 / 按住加速）、可用的小测试区（可选）；“退出”按钮发送 `player:leave` 并清理加入状态回到加入界面。
5. 体感权限：
   - 检测 `window.isSecureContext`。非安全上下文（局域网 HTTP）必须明确提示“当前连接不支持体感，可使用按住加速按钮；需体感请改用 HTTPS 地址扫码”，且不报错。
   - iOS 13+：`typeof DeviceMotionEvent !== 'undefined' && typeof DeviceMotionEvent.requestPermission === 'function'`。必须在**用户点击**“开启体感”按钮的处理函数里直接调用 `requestPermission()`；不要放在异步回调或页面加载时自动调用。已加入后（大厅/比赛均可）给一个显眼的“开启体感”入口；授权成功后监听 `devicemotion`。拒绝或不可用时提示并保留按钮模式 + 手动蓄力兜底。
   - Android/其他浏览器：安全上下文下直接尝试监听 `devicemotion`；若若干秒内没有收到事件，同样显示体感不可用提示并可重试。
   - 摇动识别算法：监听 `accelerationIncludingGravity`（无则退回 `acceleration`）；用低通估计重力，计算线性加速度模长；过阈值（建议 7~9 m/s²，需滞回避免连触）且超过冷却（约 100~130ms）记一次“摇动”，能量 `energy = min(1, energy + 0.30~0.36)`；能量按约 2.2~2.6/s 衰减；20Hz 上报 `shake`。持续快速摇动时能量应能维持在 0.5~0.9。界面提供能量条/环形反馈和摇动时的即时视觉反馈；`navigator.vibrate` 可用时轻震动（注意特性检测，避免报错）。
   - 可以在大厅中测试摇动并在界面显示能量，方便用户确认权限是否成功。
6. 控制器比赛界面（已加入且 `countdown`/`racing`）：
   - 顶部：自己的颜色/昵称、当前名次（`第 X 名 / 共 N 人`）、剩余时间/轮次。
   - 进度：80 米进度条（自己的 distance + 全部选手的简要位置更佳），显示“已完成 xx / 80 米”。
   - 速度与能量：大号速度读数（可用 `Math.round(speed * maxSpeedMps * 3.6)` km/h 或 m/s，需标注单位）+ 速度条；摇动能量的动态反馈。
   - 操作区（拇指友好，至少占屏幕下部约 1/3，同时适配小屏不溢出）：
     * 大号“按住加速”按钮：`pointerdown` → button=true，`pointerup`/`pointercancel`/`lostpointercapture`/窗口失焦/页面隐藏 → button=false；需 `touch-action:none`、禁止长按菜单/选中文本、支持多指不误触（用 `setPointerCapture`）；按下有视觉/触感反馈。
     * 体感摇一摇：物理摇动直接注入能量；若体感不可用/未授权，提供显眼的兜底“点按蓄力”操作（如按钮/摇一摇区域可点，每次点击加能量），不应让用户卡死。
     * 桌面测试键盘（加分）：空格/↑ 按住 = button，S = 模拟一次摇动（仅当焦点不在输入框时）。
   - 控制包：`joined && phase==='racing'` 时以 20Hz 定时发送 `{type:'player:control', button, shake}`，包括空闲状态（button=false, shake≈0）；离开 racing、断线、页面隐藏时释放按钮、能量清零。比赛结束/被移除后停止发送。
   - 冲刺/完赛反馈：`finished` 阶段立即释放控制，展示“冲线！第 X 名”+ 自己的距离/名次卡片；结果阶段保留等待提示，进入 `lobby` 后回到等待大厅界面（仍保持已加入）。
7. 重连与异常：断线时顶部显示“连接断开，正在重连…”，立即释放按钮并停止控制；重连成功后自动 `player:join`（带原 `clientId`）。若收到 `ROOM_LOCKED`/`RACE_FINISHED`/`ROOM_FULL` 等错误，转为非加入状态并按当前 `state.phase` 展示等待/加入界面。
8. 移动端细节：`viewport-fit=cover`、`env(safe-area-inset-*)`、`100dvh` 回退、`overscroll-behavior:none`、操作区 `user-select:none`、`-webkit-tap-highlight-color: transparent`；防止双击缩放/滚动干扰（`touch-action`）；不依赖 hover；360px 宽不横向溢出；不依赖外网资源。
9. 安全：昵称用 `textContent`/`value` 渲染，禁止拼 `innerHTML`。

## 验收自测（各端提交前）
- 用 `node server.js` 启动（若 8080/8443 被占用可设 `PORT=18080 HTTPS_PORT=18443 NO_HTTPS=1 node server.js`）。
- 大屏端：至少用无头浏览器或实际浏览器打开 `http://localhost:8080/screen` 确认无 console error、布局 1920×1080 / 1366×768 正常，并可用 `ws` 脚本模拟玩家与主持人指令走完 lobby → countdown → racing → finished → lobby。
- 手机端：用浏览器移动视口（360×640、390×844，即宽 360/390，高 640/844）打开 `/play`，确认加入、按住按钮、点按蓄力、倒计时、比赛、结果、退出/重连均正常，无 console error。
- 不要修改 `server.js`；若怀疑服务端有 bug，记录到 `docs/agent-notes-<role>.md` 并在完成汇报中说明，由 Lead 修复。

# Shake Rush Demo · 实时协议与状态机（v0.1.1 契约）

> 版本：v0.1.1（赛马 + 连点加速 + 摇一摇加成 + 混合冲线/距离结算）。所有端（大屏端、手机端、测试脚本）以本文件为准，服务端实现见 `server.js`。

## 1. 连接与心跳

- WebSocket 地址：`ws://<host>:<httpPort>/ws` 或 `wss://<host>:<httpsPort>/ws`（与页面同源时：`(location.protocol === 'https:' ? 'wss' : 'ws') + '://' + location.host + '/ws'`）。
- UTF-8 JSON 文本帧，单条消息 < 4KB。
- 连接建立后服务端**立即**推送 `welcome`，含完整 `config` 与当前 `state`；之后通过广播接收变化。
- 心跳：客户端每 5 秒发送 `{"type":"ping","t":<数字>}`，服务端回 `{"type":"pong","t":<原样回传>}`。
- 单连接消息限流约 45 条/秒（容量 70）；手机端控制包固定 20Hz 发送即可。

## 2. 配置（`welcome.config`）

```json
{
  "room": "MAIN",
  "maxPlayers": 8,
  "maxNameLength": 12,
  "laneColors": ["#FF6A3D", "#2ED9FF", "#FFD84D", "#8BFF5A", "#B38CFF", "#FF7EC8", "#FFA53D", "#5B8CFF"],
  "tickRate": 30,
  "countdownMs": 3000,
  "raceDurationMs": 30000,
  "raceDistanceM": 200,
  "finishWindowMs": 5000,
  "resultMs": 10000,
  "maxSpeedMps": 8.5,
  "tapRateCap": 8,
  "tapWindowMs": 750,
  "shakeBonusFactor": 0.55
}
```

- 8 条赛道（lane 0..7），玩家加入时占用编号最小的空 lane，颜色 = `laneColors[lane]`，颜色在轮次间保留。
- 单房间 `MAIN`，最多 8 人；物理、冲线时间、名次全部由服务端权威计算。
- **输入模型（v0.1.1，不再有长按加速）**：
  - 手机以 20Hz 上报 `{type:"player:control", taps, shake}`。`taps` 是距上一包以来新增的连点次数（整数，服务端每包最多计入 12 次），`shake` 为 0..1 的摇一摇能量。
  - 服务端维护最近 `tapWindowMs`（750ms）的点击数，换算手速 `raw = 窗口内点击总数 / 0.75`，有效手速 `tapRate = min(tapRateCap, raw)`（0..8 次/秒）。
  - `tapPart = clamp(tapRate / tapRateCap, 0, 1)`；`shakePart = clamp(shake, 0, 1) * shakeBonusFactor`；目标速度 `target = clamp(1 - (1 - tapPart) * (1 - shakePart), 0, 1)`。
  - 实际速度以 `accelRate = 3.6/s`、`decelRate = 2.0/s` 向目标平滑逼近。**按住不放不会持续提速**：只有真实连点才提高手速；停手后手速窗口滑出、速度回落。
  - 服务端 `inputTimeoutMs = 350ms` 内没有收到新控制包，会自动清空该玩家的摇一摇能量与连点窗口（大屏/手机端把输入归零时也照常发 20Hz 空包）。
  - 单次 `shake` 能量由手机端计算并衰减（参考：单次摇动 +0.34 左右，衰减约 2.3/s；持续快速摇动约 0.5–0.9）。

### 2.1 赛制与结算（混合制：冲线看时间，未完赛看距离）

- 赛道 200 米，最长 30 秒；倒计时 3 秒；结果展示 10 秒。
- **首名冲线触发收尾窗口**：`closing` 由 `false` 变为 `true`，`phaseEndsAt` 更新为 `min(原 30 秒截止时间, 首名实际冲线时刻 + finishWindowMs)`（所有时间戳均为整数毫秒），服务端立刻广播一条新的 `state`（之后 tick 也携带 `closing` 和新的 `phaseEndsAt`/`remainingMs`）。冲线时刻按 tick 内插值计算；只有插值冲线时刻不晚于当前阶段截止时刻才计为冲线。
- **比赛结束条件**（满足任一）：
  1. 所有在线玩家都已冲线（立即结束，不必等满收尾窗口）；
  2. 收尾窗口到期（首名冲线 + 5 秒，且不晚于开赛 + 30 秒）；
  3. 开赛满 30 秒仍无人冲线（或无人触发收尾窗口）。
- **最终名次**：
  - 冲线者（`finished=true`，拥有 `finishTimeMs`）排在前面，按冲线用时从短到长排名；同一 tick 内多人冲线时服务端按 tick 内插值出的实际冲线时刻排序，再按 lane。
  - 未完赛者（`finished=false`，`finishTimeMs=null`）排在所有冲线者之后，按当前距离从大到小排序（距离相同按 lane）。服务端**不会**把未完赛者改写为 `finished=true`。
  - 例：30 秒时 3 人冲线、5 人未完赛，则冲线者按各自 `finishTimeMs` 获第 1–3 名，另外 5 人按距离获第 4–8 名；结果页对前者显示“冲线 00:24.18”，对后者显示“未完赛 · 距离 176.4 m”。
  - 若无人冲线：所有人按距离排名（`finished=false`，`finishTimeMs=null`）。

## 3. 阶段（`state.phase`）与时间字段

| phase | 含义 | `phaseEndsAt` | 进入条件 |
|---|---|---|---|
| `lobby` | 大厅，可加入/退出，可发起重连 | `null` | 初始 / `host:reset` / 结果展示结束自动回大厅 |
| `countdown` | 3 秒倒计时，新玩家不可加入（已有玩家可断线重连） | 倒计时结束时间戳(ms) | `host:start` |
| `racing` | 比赛中，30Hz `tick`；首名冲线后 `closing=true`，`phaseEndsAt` 改为收尾窗口结束时间 | 当前有效的比赛结束时间戳(ms) | 倒计时结束 |
| `finished` | 官方成绩展示，10 秒后自动回大厅；可重连已有玩家，不接受新玩家 | 自动回大厅时间戳(ms) | 满足结束条件 |

所有时间戳均为服务端 `Date.now()` 毫秒。`state` 与 `tick` 还携带 `elapsedMs`（`racing` 阶段为开赛以来经过的毫秒数，其余阶段为 0）与 `closing`（仅 `racing` 且首名已冲线后为 `true`，其余阶段为 `false`）。

## 4. 服务端 → 客户端 消息

### 4.1 `welcome`（仅连接建立时，直发当前连接）
```json
{ "type": "welcome", "serverTime": 1760000000000, "config": { ... }, "state": { ... } }
```

### 4.2 `state`（阶段变化、加入/退出/掉线/重连、首名冲线开启收尾窗口等事件时全量广播）
```json
{
  "type": "state",
  "serverTime": 1760000024000,
  "state": {
    "room": "MAIN",
    "phase": "racing",
    "round": 1,
    "phaseEndsAt": 1760000028900,
    "elapsedMs": 24100,
    "closing": true,
    "players": [
      {
        "id": "p1", "name": "疾风阿杰", "color": "#FF6A3D", "lane": 0,
        "connected": true, "distance": 200, "speed": 0,
        "finished": true, "finishTimeMs": 24100, "rank": 1,
        "tapRate": 0, "shake": 0
      },
      {
        "id": "p2", "name": "稳步流星", "color": "#2ED9FF", "lane": 1,
        "connected": true, "distance": 164.3, "speed": 0.6,
        "finished": false, "finishTimeMs": null, "rank": 2,
        "tapRate": 6.2, "shake": 0.3
      }
    ]
  }
}
```

- `players` 按 `lane` 升序排列。
- `finished`：**仅表示真正跨过终点线**。`finishTimeMs`：开赛至冲线的毫秒数（整数），未完赛为 `null`。
- `rank`：`lobby`/`countdown` 为 0；`racing`/`finished` 为当前名次（冲线者按用时在前，未冲线者按距离在后；比赛结束后为最终名次）。
- `tapRate`：当前有效手速（0..`tapRateCap`，次/秒，已封顶）；`lobby`/`countdown`/`finished` 以及已冲线玩家为 0。
- `closing`：仅 `racing` 且首名冲线后为 `true`；此时 `phaseEndsAt - now` 为收尾窗口剩余时间。
- `connected=false`：倒计时/比赛中掉线，进入 6 秒宽限期（同 `clientId` 可重连）；宽限后会从 `players` 移除。`finished` 阶段掉线玩家保留到回大厅。

### 4.3 `tick`（仅 `countdown` 与 `racing` 阶段，30Hz 广播）
```json
{
  "type": "tick",
  "phase": "racing",
  "serverTime": 1760000024000,
  "phaseEndsAt": 1760000028900,
  "remainingMs": 4900,
  "elapsedMs": 24100,
  "closing": true,
  "players": [
    { "id": "p1", "distance": 200, "speed": 0, "tapRate": 0, "shake": 0, "finished": true, "finishTimeMs": 24100, "rank": 1 },
    { "id": "p2", "distance": 164.3, "speed": 0.6, "tapRate": 6.2, "shake": 0.3, "finished": false, "finishTimeMs": null, "rank": 2 }
  ]
}
```

- `remainingMs`：countdown 为距发令剩余毫秒；racing 为距当前 `phaseEndsAt` 剩余毫秒（首名冲线后即收尾窗口剩余）。
- `players[].rank`：countdown 为 0；racing 从第一个 tick 起即为实时名次 1..N（冲线者保持最终名次在前，未完赛者按距离排序）。
- 客户端应以 `serverTime` 判断新旧（丢弃旧包）；`closing` 变为 `true` 后应把界面切换为收尾/冲刺状态。

### 4.4 `player:joined`（`player:join` 成功时的直发回执）
```json
{ "type": "player:joined", "playerId": "p1", "clientId": "<原样>", "name": "疾风阿杰", "color": "#FF6A3D", "lane": 0, "round": 1, "reconnected": false }
```

### 4.5 `pong` / `error`
```json
{ "type": "pong", "t": 1760000000000 }
{ "type": "error", "code": "ROOM_LOCKED", "message": "比赛进行中，请等待下一轮开始" }
```

`error.code` 枚举：
- `ROOM_LOCKED`：新玩家在 countdown/racing 阶段尝试加入。
- `RACE_FINISHED`：新玩家在 finished 阶段尝试加入（即将回大厅）。
- `ROOM_FULL`：大厅已满 8 人。
- `NAME_INVALID`：昵称为空或清洗控制字符/空白后为空（超长昵称会被服务端按 Unicode 码点截断到 `maxNameLength`，不报错）。
- `HOST_ONLY`：非大屏身份发送主持人指令。
- `CANNOT_START`：大厅无人时启动比赛。
- `NOT_JOINED`：未加入就发送控制/退出。
- `BAD_MESSAGE`：非法 JSON、非法结构、未知消息类型、角色冲突（大屏连接发 `player:join` / 玩家连接发 `screen:hello`）。
- `RATE_LIMITED`：消息过快（控制包超速会被静默丢弃）。
- `INTERNAL`：服务端异常。

`error.message` 已为中文，可直接展示。

## 5. 客户端 → 服务端 消息

### 5.1 大屏端
- `{"type":"screen:hello"}`：连接后立即发送，声明大屏身份（重连后必须重发）。大屏与玩家身份互斥：已声明大屏的连接再发 `player:join` 会收到 `BAD_MESSAGE`；已加入玩家的连接发 `screen:hello` 同样报错。
- `{"type":"host:start"}`：仅 `lobby` 且至少 1 名玩家时有效，进入 `countdown` 并 `round+1`。
- `{"type":"host:reset"}`：任意阶段回到 `lobby`（清理断线玩家、清空距离/名次/冲线时间，保留在线玩家与赛道；取消收尾窗口与自动重置）。
- `{"type":"ping","t":...}`。

### 5.2 手机控制器
- 连接后等待 `welcome`；依据 `state.phase` 及本地存储的加入状态展示加入/等待/大厅/比赛/结果/重连视图。
- 加入：`{"type":"player:join","name":"疾风阿杰","clientId":"<8~64位字母数字下划线连字符>"}`。
  - `clientId` 首次生成并持久化在 `localStorage`（HTTP 局域网下 `crypto.randomUUID` 可能不可用，使用 `crypto.getRandomValues` 或 `Math.random` 兜底）。
  - 大厅新 `clientId` 占最小空 lane；已有 `clientId` 视为重连，恢复原玩家/赛道/比赛进度（含已冲线状态与成绩）。
- 控制：`{"type":"player:control","taps":0,"shake":0.0}`，**仅在 `joined && phase==='racing'` 时以 20Hz 发送**（空闲/已冲线也发空包，保持输入新鲜度；已冲线或非 racing 时服务端忽略）。
  - `taps`：距上一控制包以来的**新增连点次数**（0..12 的整数；单包上限 12）。点击/按下即计数；**长按不计连续点击**（按住期间没有新的 pointerdown，就不会再产生 tap）。
  - `shake`：0..1 的摇一摇能量。摇一摇功能保留，与连点按协议 §2 的公式叠加；无体感时手机端可提供“手动蓄力”按钮（每次点击增加能量）作为降级。
  - 已冲线（`finished=true`）后服务端忽略该玩家控制包，控制频率归零。
- 退出：`{"type":"player:leave"}`（大厅/比赛立即移除；结果阶段仅标记离线）。
- 心跳：`{"type":"ping","t":...}`。

## 6. 行为细节与边界

- 断线：大厅立即移除；countdown/racing 保留 6 秒（`connected=false`，速度归零、输入清空），同 `clientId` 重连恢复；超时移除。仅剩在线玩家均已冲线时立即结束比赛，离线/未完赛者按距离补名次。finished 阶段保留到自动回大厅（或 `host:reset`），允许原玩家重连，不允许新玩家加入。
- 倒计时结束若已无在线玩家，直接回 `lobby`。比赛中若玩家全部离开（被移除），自动回 `lobby`。
- 收尾窗口示例：开赛 24.10s 时 A 冲线 → `closing=true`、`phaseEndsAt = min(开赛+30s, 开赛+24.10s+5s) = 开赛+29.10s`；期间 B/C 继续跑，B 在 27.2s 冲线则按时间排第 2；到 29.10s 窗口到期，C（未冲线）按距离排在冲线者之后；若 A、B 都冲线且无其他在线未冲线者，则 B 冲线时立即结束。
- 玩家重名允许；服务端清洗控制字符并按 Unicode 码点截断到 12 字符。没有“暂停”阶段。
- 结果阶段 `phaseEndsAt - now` 为自动回大厅剩余时间（10 秒）；期间大屏 `host:reset` 提前回大厅，然后再 `host:start` 开下一轮。

## 7. HTTP 接口

- `GET /` 或 `GET /screen`：大屏页面。`GET /play`：手机控制器页面。
- `GET /api/join-info`：
```json
{
  "room": "MAIN",
  "joinUrl": "https://192.168.1.13:8443/play",
  "joinUrlHttps": "https://192.168.1.13:8443/play",
  "joinUrlHttp": "http://192.168.1.13:8080/play",
  "qrDataUrl": "data:image/png;base64,...",
  "httpsEnabled": true,
  "secureJoin": true,
  "preferredHost": "192.168.1.13",
  "httpPort": 8080,
  "httpsPort": 8443,
  "lanAddresses": ["192.168.1.13"]
}
```
  - 大屏端必须使用 `joinInfo.joinUrl` 与 `joinInfo.qrDataUrl` 展示二维码（不要用 `location.origin` 自己拼）；`qrDataUrl` 可能为 `null`，需降级显示链接。
- `GET /api/health`：`{ok, phase, round, phaseEndsAt, players, connectedPlayers, httpsEnabled, joinUrl, now, uptimeSec}`。
- 静态资源：`public/` 下文件按原路径访问（`/css/*`、`/js/*`、`/assets/*` 等）。

## 8. 客户端实现约定

- 网络层：断线后 0.5s 起步、上限 4s 的指数退避 + 随机抖动自动重连；大屏端重发 `screen:hello`；手机端有 `clientId` 时自动 `player:join`。
- 手机端本地保存 `shakeRush.name`、`shakeRush.clientId`、`shakeRush.playerId`；刷新/断线按协议恢复。
- 手机端控制：仅在 `joined && phase==='racing' && !finished && connected && 页面可见 && 窗口有焦点` 时运行 20Hz 定时器；离开 racing、个人冲线、blur、visibilitychange(hidden)、断线、退出时停止并清零输入/能量（服务端 350ms 超时兜底）。
- 手机端不得实现“长按持续加速”：点击才产生 tap；长按期间不增加 taps。
- 手机端/大屏端都必须在阶段或 `closing` 变化时正确更新：首名冲线后显示收尾窗口倒计时；完赛结果按 `finishTimeMs` 显示冲线时间，未完赛按 `distance` 显示距离。
- 所有渲染使用安全 DOM API（`textContent`），禁止把玩家昵称拼进 `innerHTML`。
- 版本：v0.1.1 · 协议契约文件；历史 v0.0.0 契约可通过 Git 标签 `v0.0.0` 查看。

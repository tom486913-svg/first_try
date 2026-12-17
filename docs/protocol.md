# Shake Rush Demo · 实时协议与状态机（唯一契约）

> 所有端（大屏端、手机端、测试脚本）都以本文件为准。服务端实现见 `server.js`。

## 1. 连接

- WebSocket 地址：`ws://<host>:<httpPort>/ws` 或 `wss://<host>:<httpsPort>/ws`（与页面同源时直接用 `location.protocol === 'https:' ? 'wss' : 'ws'` + `location.host` + `/ws`）。
- 编码：UTF-8 JSON 文本帧。单条消息必须小于 4KB。
- 服务端连接建立后会**立即**推送一条 `welcome`，其中带完整 `config` 和当前 `state`；之后所有状态变化通过广播到达。
- 心跳：客户端每 5 秒发送 `{"type":"ping","t":<数字>}`，服务端回 `{"type":"pong","t":<原样回传>}`。`t` 可以是时间戳或递增序号。
- 单个连接消息速率限制约 40 条/秒；手机端控制包按 20Hz 发送即可（空闲时也持续发，服务端用新鲜度判断断流）。

## 2. 固定配置（通过 `welcome.config` 下发）

```json
{
  "room": "MAIN",
  "maxPlayers": 8,
  "maxNameLength": 12,
  "laneColors": ["#FF6A3D", "#2ED9FF", "#FFD84D", "#8BFF5A", "#B38CFF", "#FF7EC8", "#FFA53D", "#5B8CFF"],
  "tickRate": 30,
  "countdownMs": 3000,
  "raceDurationMs": 30000,
  "raceDistanceM": 80,
  "resultMs": 10000,
  "maxSpeedMps": 9.5
}
```

- 8 条赛道，lane 为 0..7。玩家加入时占用编号最小的空 lane，颜色 = `laneColors[lane]`，整轮内保持不变（重置回大厅后仍保留）。
- 一局最多 8 人；Room 只有一个：`MAIN`。
- 物理/计分全部由服务端权威计算，客户端只做输入采集、插值渲染、倒计时展示。
- 速度反馈：`button`（是否按住加速键）+ `shake`（0..1 的摇一摇能量）共同决定目标速度：`target = clamp(button*0.58 + shake*0.85 + button*shake*0.20, 0, 1)`，实际速度向目标平滑逼近。`shake` 由手机端做衰减（推荐每秒衰减 2.4）并以 20Hz 上报；服务端在 350ms 收不到新控制包时自动清空 button 并把 shake 清零。
- 跑动距离：`distance += speed * maxSpeedMps * dt`（米），先到 `raceDistanceM` 者按冲线顺序获得名次。限时 30 秒，时间到后未完赛者按当前距离排序补名次。

## 3. 阶段（state.phase）与时间

| phase | 含义 | phaseEndsAt | 进入条件 |
|---|---|---|---|
| `lobby` | 大厅，可加入、可退出、可改名 | `null` | 初始 / 主持人 `host:reset` / 结果展示结束自动重置 |
| `countdown` | 3 秒倒计时，玩家不可新加入（已加入的可断线重连） | 倒计时结束时间戳(ms) | 主持人 `host:start` |
| `racing` | 比赛中，持续收到 30Hz `tick` | 比赛结束时间戳(ms) | 倒计时结束 |
| `finished` | 结果展示，自动在 10 秒后回到 lobby；可重连已有玩家，不接受新玩家 | 自动回大厅时间戳(ms) | 全部在线玩家冲线或计时结束 |

- 所有时间戳均为服务端 `Date.now()` 毫秒。客户端倒计时请以 `remainingMs` 为准并结合本地时钟平滑外推。
- 大厅阶段连接控制器后即可收到广播，**未加入的控制器也能收到 `welcome`、`state`、`tick`**，可用 `state.phase` 决定是否展示加入表单。
- 大屏端通过 `screen:hello` 声明身份后才能发主持人指令；手机端不要发送主持人指令。

## 4. 服务端 → 客户端 消息

### 4.1 `welcome`（仅连接建立时，直发当前连接）
```json
{ "type": "welcome", "serverTime": 1760000000000, "config": { ... }, "state": { ... } }
```

### 4.2 `state`（阶段变化、加入/退出、掉线/重连等事件时全量广播）
```json
{
  "type": "state",
  "serverTime": 1760000000000,
  "state": {
    "room": "MAIN",
    "phase": "racing",
    "round": 1,
    "phaseEndsAt": 1760000030000,
    "players": [
      {
        "id": "p1", "name": "张三", "color": "#FF6A3D", "lane": 0,
        "connected": true, "distance": 12.5, "speed": 0.58,
        "finished": false, "rank": 1, "button": true, "shake": 0.2
      }
    ]
  }
}
```

- `players` 按 `lane` 升序排列。
- `rank`：`lobby`/`countdown` 为 0；`racing` 为实时名次（已冲线者保持最终名次，未完赛者按当前距离排在已冲线者之后）；`finished` 为最终名次。
- 限时结束或全部在线玩家冲线而提前结束时，**所有未完赛玩家也会被服务端置为 `finished=true` 并按当前距离补名次**。`finished` 表示“已结算”，不保证都跨过终点；需要区分是否真正冲线时请用 `distance` 判断（如 `distance >= raceDistanceM - 0.05`）。
- `connected=false`：该玩家在倒计时/比赛中掉线，进入 6 秒宽限期，期间可凭同一 `clientId` 重连；宽限期后会从 `players` 移除。`finished` 阶段掉线玩家保留到回大厅。
- 比分/距离等全部可信数据以服务端为准；客户端展示前可做本地插值，但不应改写名次规则。

### 4.3 `tick`（仅 `countdown` 与 `racing` 阶段，30Hz 广播）
```json
{
  "type": "tick",
  "phase": "racing",
  "serverTime": 1760000012345,
  "phaseEndsAt": 1760000030000,
  "remainingMs": 17655,
  "players": [
    { "id": "p1", "distance": 12.5, "speed": 0.58, "button": true, "shake": 0.2, "finished": false, "rank": 1 }
  ]
}
```

- `remainingMs`：countdown 阶段是距离发令的毫秒数，racing 阶段是剩余比赛时间。
- `players[].rank`：countdown 阶段为 0；racing 阶段一开始即为实时名次 1..N（distance=0 时按 lane 稳定排序）；已冲线者保留其最终名次。
- 大屏和手机端都应能容忍丢包/乱序（只处理较新的 `serverTime`）。

### 4.4 `player:joined`（`player:join` 成功的直发回执）
```json
{ "type": "player:joined", "playerId": "p1", "clientId": "<原样>", "name": "张三", "color": "#FF6A3D", "lane": 0, "round": 1, "reconnected": false }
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
- `NAME_INVALID`：昵称为空或清洗控制字符/空白后为空（超长昵称不会报错，服务端按 Unicode 码点截断到 `maxNameLength`，即 12 个字符）。
- `HOST_ONLY`：非大屏身份发送主持人指令。
- `CANNOT_START`：大厅无人时启动比赛。
- `NOT_JOINED`：未加入就发送控制/退出。
- `BAD_MESSAGE`：非法 JSON 或未知消息类型。
- `RATE_LIMITED`：消息过快（控制包超速会被静默丢弃，不一定回此错误）。
- `INTERNAL`：服务端异常。

`error.message` 已为中文，可直接展示。

## 5. 客户端 → 服务端 消息

### 5.1 大屏端
- `{"type":"screen:hello"}`：连接后立即发送，声明大屏身份（重连后必须重发）。大屏连接与玩家身份互斥：已声明大屏的连接再发 `player:join` 会收到 `BAD_MESSAGE`；已加入玩家的连接发 `screen:hello` 也会收到 `BAD_MESSAGE`。
- `{"type":"host:start"}`：仅 `lobby` 且至少 1 名玩家时有效，进入 `countdown` 并 `round+1`。
- `{"type":"host:reset"}`：任意阶段回到 `lobby`（清理断线玩家、清空距离/名次，保留在线玩家和赛道；会取消自动重置）。
- `{"type":"ping","t":...}`。

### 5.2 手机控制器
- 连接后即可等待 `welcome`。若 `state.phase === 'lobby'`（或本地已有 `clientId` 且 `state.players` 中存在自己），显示加入表单/自动重连。
- 加入：`{"type":"player:join","name":"张三","clientId":"<8~64位字母数字下划线连字符>"}`
  - `clientId` 由手机端首次生成并持久化（`localStorage`）。注意：局域网 HTTP 不是安全上下文，`crypto.randomUUID()` 可能不可用，必须用 `crypto.getRandomValues` 或 `Math.random` 兜底生成。
  - 大厅内新 `clientId` 会占用最小空闲 lane；已有的 `clientId` 视为重连，恢复原玩家、赛道和比赛进度。
  - 重连时请带上本地保存的同一个 `clientId` 发送 `player:join`，无需先退出。
- 控制：`{"type":"player:control","button":true,"shake":0.45}`，建议 20Hz 定时发送（比赛阶段）。`button` 为布尔，`shake` 为 0..1。未加入/非 racing 阶段服务端忽略。
- 退出：`{"type":"player:leave"}`：主动退出当前玩家（大厅立即移除；比赛阶段立即移除；结果阶段仅标记离线）。
- 心跳：`{"type":"ping","t":...}`。

## 6. 行为细节与边界

- 断线：
  - 大厅：立即移除并空出 lane。
  - countdown/racing：保留 6 秒（`connected=false`，速度自然衰减），同 `clientId` 重连后恢复；超时移除。仅剩的在线玩家都已冲线时比赛结束，未在线者按距离补名次。
  - finished：保留到自动回大厅（或 `host:reset`）；允许原玩家重连，不允许新玩家加入。
- 倒计时结束时若已无在线玩家，服务端直接回 `lobby`。
- 比赛中若玩家全部离开，服务端自动回 `lobby`。
- 结果阶段：`phaseEndsAt - now` 为自动回大厅剩余时间（10 秒）；期间大屏可发 `host:reset` 提前结束，之后进入 `lobby`，主持人再发 `host:start` 开下一轮。
- 玩家重名允许；显示时用颜色/lane 区分。服务端会清洗控制字符并裁剪到 12 个字符（按 Unicode 码点）。
- 没有“暂停”阶段。

## 7. HTTP 接口

- `GET /` 或 `GET /screen`：大屏页面。
- `GET /play`：手机控制器页面（二维码指向的地址）。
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
  - 大屏端**必须**使用 `joinInfo.joinUrl` 和 `joinInfo.qrDataUrl` 来展示二维码（不要用 `location.origin` 自己拼，因为大屏可能开在 localhost 上，而手机必须访问局域网地址）。
  - `secureJoin` 为布尔值，等价于 `joinUrl` 以 `https://` 开头；`qrDataUrl` 可能为 `null`（QR 生成失败时降级显示链接）。
- `GET /api/health`：健康检查，返回 `{ok, phase, round, players, httpsEnabled, joinUrl, now}`。
- 静态资源：`/css/*`、`/js/*`、`/assets/*` 等位于 `public/` 下的文件按原路径访问。

## 8. 客户端实现约定（给手机端与大屏端）

- 网络层：断线后 0.5s 起步、最多 4s 的指数退避 + 随机抖动自动重连；重连成功后：
  - 大屏端：重发 `screen:hello`；用 `welcome.state` 重置本地状态。
  - 手机端：若本地有已加入的 `name`/`clientId`/`playerId`，重连后自动发送 `player:join`（带同一个 `clientId`）；若返回 `error` 则按错误类型降级展示，等待状态变回 `lobby` 后让用户重新加入。
- 手机端本地保存：`name`、`clientId`、`playerId`（localStorage 键名自定，建议加前缀 `shakeRush.`）。加入界面允许修改昵称；若想在大厅中改名，先发 `player:leave` 再重新加入即可。
- 控制包：仅在 `joined && phase==='racing'` 时发送 20Hz；离开比赛阶段、页面隐藏（`visibilitychange`）、失焦、断线时必须立刻释放按钮、清零能量并停止/重置，避免“幽灵加速”。
- 摇一摇探测在手机端完成，能量模型自定但需满足：持续快速摇动时能量大致维持在 0.5~0.9，停摇约 1 秒内明显回落；单次摇动有明显正反馈（视觉+可选震动）。
- 所有渲染使用安全的 DOM API（`textContent`），禁止把玩家昵称拼进 `innerHTML`。

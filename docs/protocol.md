# Shake Rush Demo · 实时协议与状态机（v0.1.2 契约）

> 版本：v0.1.2（赛马 · 体育转播 · 连点 / 摇一摇二选一 · 结算走势图）。所有端（大屏端、手机端、测试脚本）以本文件为准，服务端实现见 `server.js`。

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
  "rateWindowMs": 750,
  "modeFullRates": { "tap": 8, "shake": 6 }
}
```

- 8 条赛道（lane 0..7），玩家加入时占用编号最小的空 lane，颜色 = `laneColors[lane]`，颜色在轮次间保留。
- 单房间 `MAIN`，最多 8 人；物理、冲线时间、名次、频率统计全部由服务端权威计算。

### 2.1 两种并列、可选的加速方式（v0.1.2，不可叠加、无长按）

- 每位玩家有一个 `mode`：`"tap"`（连点加速）或 `"shake"`（摇一摇加速），**二选一**。
  - 加入后默认 `tap`；在大厅（`phase=lobby`）可通过 `player:mode` 切换；一旦进入 `countdown`，`mode` 锁定，再切换会收到 `MODE_LOCKED` 错误。
  - 大屏与手机都根据 `mode` 显示对应操作与统计口径，**不存在“摇一摇作为连点加成”或两种输入叠加**。
- 手机以 20Hz 上报 `{"type":"player:control","events":n}`：`events` 是距上一包以来、当前模式新增的**有效输入事件数**（整数，服务端每包最多计入 12 次）。
  - `tap` 模式：每次手指按下（`pointerdown`）或键盘 Space/J/F 单次按下计 1 次有效事件（tap）。长按不产生连续事件。
  - `shake` 模式：手机端体感引擎每检测到一次有效摇动/加速度峰值计 1 次有效事件（约 3 次左右往返/秒可产生约 5–6 次峰值）。摇一摇过程中手机上**不显示频率数字或走势图**。
  - 无体感/无权限/HTTP 的玩家应选择 `tap` 模式；v0.1.1 的 `shake` 能量字段、`taps` 字段和“手动蓄力”加成均已移除，不再发送。
- 服务端维护每位玩家最近 `rateWindowMs`（750ms）内的事件队列：
  - `raw = 窗口内事件总数 / 0.75`；`rate = min(fullRate(mode), raw)`；
  - 满速频率 `fullRate` 来自 `config.modeFullRates`：`tap = 8` 次/秒、`shake = 6` 次/秒；
  - 目标速度 `target = clamp(rate / fullRate(mode), 0, 1)`；实际速度以 `accelRate = 3.6/s`、`decelRate = 2.0/s` 向目标平滑逼近；
  - 速度上限 `maxSpeedMps = 8.5`（显示约 30–31 km/h）。两种模式都按各自的满速阈值归一化到 0..1，满速时最高速度相同；配速按体感难度大致匹配（8 次/秒连点 ≈ 6 次/秒摇动峰值），数值可调整。
  - 服务端 `inputTimeoutMs = 350ms` 内没有收到控制包，会清空该玩家的事件队列（速度自然回落）。

### 2.2 赛制与结算（混合制：冲线看时间，未完赛看距离）

- 赛道 200 米，最长 30 秒；倒计时 3 秒；结果展示 10 秒。
- **首名冲线触发收尾窗口**：`closing` 由 `false` 变为 `true`，`phaseEndsAt` 更新为 `min(原 30 秒截止时间, 首名实际冲线时刻 + finishWindowMs)`（所有时间戳均为整数毫秒），服务端立刻广播一条新的 `state`（之后 tick 也携带 `closing` 和新的 `phaseEndsAt`/`remainingMs`）。冲线时刻按 tick 内插值计算；只有插值冲线时刻不晚于当前阶段截止时刻才计为冲线。
- **比赛结束条件**（满足任一）：
  1. 所有在线玩家都已冲线（立即结束，不必等满收尾窗口）；
  2. 收尾窗口到期（首名冲线 + 5 秒，且不晚于开赛 + 30 秒）；
  3. 开赛满 30 秒仍无人冲线（或无人触发收尾窗口）。
- **最终名次**：
  - 冲线者（`finished=true`，拥有 `finishTimeMs`）排在前面，按冲线用时从短到长排名；同一 tick 内多人冲线时按插值时刻排序，再按 lane。
  - 未完赛者（`finished=false`，`finishTimeMs=null`）排在所有冲线者之后，按当前距离从大到小排序（距离相同按 lane）。
  - 若无人冲线：所有人按距离排名。

### 2.3 结算频率统计与走势图数据

- 比赛期间服务端为尚未冲线的玩家按**每 1 秒**采样一次当前有效频率，写入 `rateHistory`（数组元素 `{t, rate}`，`t` 为开赛后的毫秒数，`rate` 为该模式口径的有效频率，次/秒）；
- 玩家冲线时若距上次采样 ≥250ms，会补一条以冲线时刻为 `t` 的采样；比赛结束时（收尾窗口到期/30 秒）对未完赛者同样补一条末次采样。冲线后的时间不再采样（曲线在冲线点结束）。
- `avgRate`：按采样时间间隔加权平均的频率（次/秒）；`peakRate`：采样中的最大频率（次/秒）。二者与 `rateHistory` 仅在 `phase=finished` 的 `state` 中有效，其余阶段为 `0` / 空数组。
- 手机端结果页用自己的 `rateHistory` 绘制本模式走势图（tap：手速，摇一摇：摇速；坐标轴原始单位 次/秒，满速上限为 `modeFullRates[mode]`）；大屏结果页可把所有玩家的曲线按 `rate / fullRate(mode)` 归一化为节奏强度（0–100%）同图对比，并展示原始 `avgRate` / `peakRate`（次/秒）与模式标记。
- 手机比赛过程中：`tap` 模式显示实时手速（频率）；`shake` 模式**不显示**频率数字/走势图（摇动时无法看屏幕），只展示非数值的摇动反馈；走势图只在比赛结束后的结果页显示。

## 3. 阶段（`state.phase`）与时间字段

| phase | 含义 | `phaseEndsAt` | 进入条件 |
|---|---|---|---|
| `lobby` | 大厅，可加入/退出、可选择/切换加速方式，可发起重连 | `null` | 初始 / `host:reset` / 结果展示结束自动回大厅 |
| `countdown` | 3 秒倒计时，`mode` 锁定，新玩家不可加入（已有玩家可断线重连） | 倒计时结束时间戳(ms) | `host:start` |
| `racing` | 比赛中，30Hz `tick`；首名冲线后 `closing=true`，`phaseEndsAt` 改为收尾窗口结束时间 | 当前有效的比赛结束时间戳(ms) | 倒计时结束 |
| `finished` | 官方成绩 + 频率走势展示，10 秒后自动回大厅；可重连已有玩家，不接受新玩家 | 自动回大厅时间戳(ms) | 满足结束条件 |

`elapsedMs`：`racing` 为开赛以来经过毫秒，其余阶段为 0。`closing`：仅 `racing` 且首名已冲线后为 `true`，其余阶段为 `false`。

## 4. 服务端 → 客户端 消息

### 4.1 `welcome`（仅连接建立时，直发当前连接）
```json
{ "type": "welcome", "serverTime": 1760000000000, "config": { ... }, "state": { ... } }
```

### 4.2 `state`（阶段变化、加入/退出/掉线/重连、切换加速方式、首名冲线开启收尾窗口等事件时全量广播）
```json
{
  "type": "state",
  "serverTime": 1760000029000,
  "state": {
    "room": "MAIN",
    "phase": "finished",
    "round": 1,
    "phaseEndsAt": 1760000039000,
    "elapsedMs": 0,
    "closing": false,
    "players": [
      {
        "id": "p1", "name": "疾风阿杰", "color": "#FF6A3D", "lane": 0,
        "connected": true, "distance": 200, "speed": 0,
        "mode": "tap", "rate": 0,
        "finished": true, "finishTimeMs": 23940, "rank": 1,
        "rateHistory": [{ "t": 1000, "rate": 7.6 }, { "t": 2000, "rate": 8 }, { "t": 23940, "rate": 8 }],
        "avgRate": 7.9, "peakRate": 8
      },
      {
        "id": "p2", "name": "稳步流星", "color": "#2ED9FF", "lane": 1,
        "connected": true, "distance": 164.3, "speed": 0,
        "mode": "shake", "rate": 0,
        "finished": false, "finishTimeMs": null, "rank": 4,
        "rateHistory": [{ "t": 1000, "rate": 4.5 }, { "t": 2000, "rate": 5.2 }],
        "avgRate": 4.8, "peakRate": 5.4
      }
    ]
  }
}
```

- `players` 按 `lane` 升序排列，始终包含 `id/name/color/lane/connected/distance/speed/mode/rate/finished/finishTimeMs/rank/rateHistory/avgRate/peakRate`。
- `mode`：`tap` 或 `shake`；`rate`：当前模式有效频率（次/秒，封顶为该模式 fullRate）；`lobby`/`countdown`/`finished` 以及已冲线玩家为 0。
- `rateHistory`、`avgRate`、`peakRate`：仅 `finished` 阶段带真实数据；其他阶段 `[]`、`0`、`0`。
- `finished`：**仅表示真正跨过终点线**；`finishTimeMs`：开赛至冲线的毫秒数（整数），未完赛为 `null`。
- `rank`：`lobby`/`countdown` 为 0；`racing`/`finished` 为当前/最终名次。
- `connected=false`：倒计时/比赛中掉线，6 秒宽限内同 `clientId` 可重连恢复（含 mode、位置、已冲线成绩与历史采样）；宽限后移除。`finished` 阶段掉线玩家保留到回大厅。

### 4.3 `tick`（仅 `countdown` 与 `racing` 阶段，30Hz 广播）
```json
{
  "type": "tick",
  "phase": "racing",
  "serverTime": 1760000024000,
  "phaseEndsAt": 1760000028900,
  "remainingMs": 4900,
  "elapsedMs": 24000,
  "closing": true,
  "players": [
    { "id": "p1", "distance": 200, "speed": 0, "mode": "tap", "rate": 0, "finished": true, "finishTimeMs": 23940, "rank": 1 },
    { "id": "p2", "distance": 164.3, "speed": 0.6, "mode": "shake", "rate": 4.4, "finished": false, "finishTimeMs": null, "rank": 2 }
  ]
}
```

- `remainingMs`：countdown 为距发令剩余毫秒；racing 为距当前 `phaseEndsAt` 剩余毫秒（首名冲线后即收尾窗口剩余）。
- `players[].rank`：countdown 为 0；racing 从第一个 tick 起即为实时名次 1..N。
- 客户端按 `serverTime` 丢弃旧包；`closing=true` 后切换为收尾/冲刺状态。

### 4.4 `player:joined`（`player:join` 成功时的直发回执）
```json
{ "type": "player:joined", "playerId": "p1", "clientId": "<原样>", "name": "疾风阿杰", "color": "#FF6A3D", "lane": 0, "round": 1, "reconnected": false }
```

### 4.5 `pong` / `error`
```json
{ "type": "pong", "t": 1760000000000 }
{ "type": "error", "code": "MODE_LOCKED", "message": "比赛开始后不能切换加速方式" }
```

`error.code` 枚举：`ROOM_LOCKED`、`RACE_FINISHED`、`ROOM_FULL`、`NAME_INVALID`（空或清洗后为空；超长按码点截断）、`HOST_ONLY`、`CANNOT_START`、`NOT_JOINED`、`MODE_LOCKED`（非 lobby 阶段切换加速方式）、`BAD_MESSAGE`（非法 JSON/结构、未知类型、无效 mode、角色冲突）、`RATE_LIMITED`、`INTERNAL`。`error.message` 为中文可直接展示。

## 5. 客户端 → 服务端 消息

### 5.1 大屏端
- `{"type":"screen:hello"}`：声明大屏身份（重连后重发）；大屏与玩家身份互斥。
- `{"type":"host:start"}`：仅 `lobby` 且至少 1 人时有效，进入 `countdown` 并 `round+1`。
- `{"type":"host:reset"}`：任意阶段回 `lobby`（清理断线玩家，清空比赛/频率数据，保留在线玩家、赛道与各自 mode；取消收尾窗口与自动重置）。
- `{"type":"ping","t":...}`。

### 5.2 手机控制器
- 加入：`{"type":"player:join","name":"疾风阿杰","clientId":"<8~64位字母数字下划线连字符>"}`（默认 `mode="tap"`）。
- 选择加速方式：`{"type":"player:mode","mode":"tap"|"shake"}`，仅 `lobby` 阶段有效；成功时服务端广播新的 `state`；非 lobby 返回 `MODE_LOCKED`；无效 mode 返回 `BAD_MESSAGE`。
  - 手机端切换为 `shake` 前应确保体感可用（安全上下文 + 权限允许）；不可用时应禁用/提示并保持在 `tap`，避免比赛中无法操作。
- 控制：`{"type":"player:control","events":0}`，仅 `joined && phase==='racing' && !自己已冲线 && 已连接 && 可见 && 有焦点` 时以 20Hz 发送；`events` 为距上一包新增的有效事件数（0..12 整数；空闲发 0）。离开 racing、冲线、blur、`visibilitychange(hidden)`、断线、退出时停发并清零未发送事件。
  - `tap` 模式：`pointerdown` 一次计 1 个事件（左/右点击区或 Space/J/F 单次按下）；长按不额外产生事件。
  - `shake` 模式：`devicemotion` 检测到一次有效摇动峰值计 1 个事件（引擎 `onShake` 回调；权限失败/无事件时不可进入 shake 模式或提示切换 tap）。
- 退出：`{"type":"player:leave"}`；心跳：`{"type":"ping","t":...}`。

## 6. 行为细节与边界

- 断线：大厅立即移除；countdown/racing 保留 6 秒（`connected=false`，速度归零、输入清空），同 `clientId` 重连恢复 mode、身份、位置、已冲线成绩与历史采样；超时移除。仅剩在线玩家均已冲线时立即结束，离线/未完赛者按距离补名次。finished 阶段保留到自动回大厅，允许原玩家重连，不允许新玩家加入。
- 倒计时结束若已无在线玩家，直接回 `lobby`；比赛中玩家全部离开（被移除），自动回 `lobby`。
- 收尾窗口示例：开赛 24.10s 时 A 冲线 → `closing=true`、`phaseEndsAt = min(开赛+30s, 开赛+24.10s+5s) = 开赛+29.10s`；期间 B 在 27.2s 冲线（排第 2，有成绩）；窗口到期后未冲线者 C/D 按距离排第 3/4 名并标“未完赛”。若所有在线玩家都在窗口内冲线，则最后一人冲线时立即结束。
- 玩家重名允许；服务端清洗控制字符并按 Unicode 码点截断到 12 字符。没有“暂停”阶段。

## 7. HTTP 接口

- `GET /` 或 `GET /screen`：大屏页面。`GET /play`：手机控制器页面。
- `GET /api/join-info`：`{room, joinUrl, joinUrlHttps, joinUrlHttp, qrDataUrl, httpsEnabled, secureJoin, preferredHost, httpPort, httpsPort, lanAddresses}`（同 v0.1.1；大屏必须使用 `joinInfo.joinUrl` 与 `joinInfo.qrDataUrl` 展示二维码）。
- `GET /api/health`：`{ok, phase, round, phaseEndsAt, players, connectedPlayers, httpsEnabled, joinUrl, now, uptimeSec}`。
- 静态资源：`public/` 下文件按原路径访问（`/css/*`、`/js/*`、`/assets/*` 等）。

## 8. 客户端实现约定（v0.1.2）

- 两种模式**互斥且并列**：手机 UI 在赛前大厅提供“连点加速 / 摇一摇加速”模式切换；开赛后展示当前模式专属操作界面，不能再切换或混用。
  - `tap`：左右两个大点击区 `#tap-left`、`#tap-right`（每次 `pointerdown` 计 1 次），比赛 HUD 显示当前手速（次/秒）；无摇一摇能量/手动蓄力按钮。
  - `shake`：显示摇一摇操作区（非数值反馈/提示）；需先开启体感；比赛中不显示频率数字或走势图；无连点区。
- 结果页：两种模式都展示本模式频率走势图（canvas/svg）：x 轴为比赛时间（0..30s，曲线止于冲线时刻或比赛结束），y 轴为频率（次/秒，上限 `modeFullRates[mode]`）；同时展示 `avgRate`（均值）与 `peakRate`（峰值）。
- 大屏：大厅/赛道信息条/榜单/结果页显示每位玩家 mode 标识（连点/摇一摇）；比赛中的速率按模式口径显示（手速/摇速 次/秒）；结果页展示频率走势对比图（按各模式 fullRate 归一化为节奏强度 0–100% 或分别展示）与各玩家的原始均值/峰值频率。
- 所有渲染使用安全 DOM API（`textContent`），禁止把玩家昵称拼进 `innerHTML`。
- 版本：v0.1.2 契约；v0.1.1 契约可通过 Git 标签 `v0.1.1` 查看。

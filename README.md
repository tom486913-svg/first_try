# Shake Rush · 摇摇狂奔

> **当前版本：v0.0.0**（初始可运行基线） · [更新日志](CHANGELOG.md) · [MIT License](LICENSE)
>
> 一个用来验证“手机摇一摇 / 按住按钮控制大屏人物奔跑速度”的现场互动竞速 Demo。
> 观众扫码即用（无需安装 App），大屏 8 条赛道、80 米竞速；手机摇动蓄能或按住加速为自己的选手提速，先冲线者获胜。

![大屏大厅](docs/screenshots/bigscreen-lobby.png)

| 大屏 · 比赛中 | 手机 · 比赛中 | 大屏 · 结果 |
|---|---|---|
| ![大屏比赛中](docs/screenshots/bigscreen-racing.png) | ![手机比赛中](docs/screenshots/phone-racing.png) | ![大屏结果](docs/screenshots/bigscreen-results.png) |

| 手机 · 扫码加入 | 手机 · 等待大厅 | 手机 · 完赛结果 |
|---|---|---|
| ![手机加入](docs/screenshots/phone-join.png) | ![手机等待大厅](docs/screenshots/phone-lobby.png) | ![手机结果](docs/screenshots/phone-result.png) |

## 功能一览

- **大屏端 `/screen`**：夜场街机风格转播画面、8 条固定赛道、Canvas 自绘选手（跑步动画、速度线、尘土、冲线反馈）、二维码入场、3-2-1 倒计时、实时排行榜、领奖台结果页、10 秒自动回大厅；支持音效开关与全屏按钮。
- **手机端 `/play`**：扫码打开即用；昵称加入 / 等待大厅 / 倒计时 / 比赛 / 完赛 / 结果全流程；**按住加速** + **摇一摇** 双操作；无体感（HTTP、拒绝授权、无传感器）时自动降级为“点按蓄力”+“按住加速”；断线自动重连并保留身份。
- **服务端 `server.js`**：Node.js 权威计算（30Hz 物理与广播，手机 20Hz 上报），完整状态机、6 秒断线宽限与重连、350ms 输入断流保护、房间最多 8 人、昵称清洗、消息限流；内置自签 HTTPS 证书生成、二维码生成、HTTP/HTTPS 双端口、`PUBLIC_URL` 公网地址支持。
- **零外网资源依赖**：页面不加载任何 CDN / 外链字体 / 外链图片，现场断外网也可运行（大屏 + 局域网按钮模式）。

## 一分钟启动

环境：Node.js 20+（实测 Node 24.19）、npm；Windows / macOS / Linux 均可。Windows 可直接双击 `start-demo.cmd`。

```powershell
npm install
npm start
```

启动后控制台会打印：

- **大屏地址（本机）**：`http://localhost:8080/screen`（或 `https://localhost:8443/screen`）
- **手机扫码地址**：`https://<本机局域网IP>:8443/play`（服务端自动选择物理网卡，并在大屏上生成二维码）
- **HTTP 备用地址**：`http://<本机局域网IP>:8080/play`（无证书警告，但只能按钮/点按蓄力，不能体感）

操作流程：

1. 用电脑浏览器打开 `http://localhost:8080/screen`，把大屏页面放到 LED / 投影 / 电视上。
2. 手机与电脑连同一个 Wi-Fi/局域网，扫描大屏二维码，首次打开自签 HTTPS 需按浏览器提示选择“高级/显示详细信息 → 继续访问”（iOS Safari：显示详细信息 → 访问此网站；Android Chrome：高级 → 继续前往）。
3. 手机输入昵称加入；可先在等待大厅点“开启体感”并允许权限。
4. 大屏点击“开始比赛”（或按 `Enter` / 空格）；倒计时后，手机按住大按钮或摇动手机，让选手冲过 80 米终点。
5. 结果页展示 10 秒后自动回大厅，可继续下一轮；大屏按 `R` 或点“返回大厅”可立即重置。

> 手机打不开大屏二维码里的地址？请确认：① 手机和电脑在同一局域网；② Windows 防火墙允许 Node.js 在专用网络入站（首次启动若弹出防火墙提示请勾选“专用网络”并允许）；③ 大屏显示的是当前电脑的局域网 IP。也可以在启动时用环境变量 `PUBLIC_HOST=<电脑局域网IP>` 手动指定。

### 大屏端快捷操作

| 操作 | 说明 |
|---|---|
| 点击“开始比赛” / `Enter` / 空格 | 大厅阶段且至少有 1 名玩家时开始倒计时 |
| `R` / “返回大厅” | 倒计时/比赛/结果阶段可立即回到大厅（结果阶段可提前结束自动展示；大厅阶段忽略） |
| “音效 关/开”按钮 | WebAudio 合成音效，默认关闭，点击开启（同时解锁音频自动播放限制） |
| “全屏”按钮 | 进入/退出浏览器全屏 |

### 手机端操作

| 操作 | 说明 |
|---|---|
| “开启体感”（等待大厅 / 比赛界面） | iOS 会在点击时弹出动作与方向权限；允许后摇动手机即可蓄能 |
| 摇一摇手机 | 每次有效摇动注入能量，能量随停摇衰减；能量环与速度条实时反馈 |
| 按住“按住加速” | 手指按住期间持续提速，松开立即回落；支持多指与指针捕获，不会卡住 |
| 点按“点按蓄力” | 体感不可用/未授权时的兜底（也可作为策略组合使用）；每次点击注入能量 |
| 桌面调试 | 焦点不在输入框时：按住 `Space` / `↑` = 按住加速；`S` = 模拟一次摇动 |
| “退出赛场” | 仅在等待大厅显示；退出后回到加入界面 |

## 玩法与计分规则

- 每局 8 条赛道，先加入的玩家占用编号最小的空 lane（0..7），颜色由服务端 `laneColors` 分配并在后续轮次保留。
- 80 米赛跑，单局限时 30 秒，3 秒倒计时；先到 80 米者按冲线顺序获得名次，限时到后未完赛者按已跑距离补名次。
- 速度由服务端根据手机上报的输入计算（全部为归一化速度 0..1，再乘 `maxSpeedMps = 9.5`）：

  `target = clamp(button × 0.58 + shake × 0.85 + button × shake × 0.20, 0, 1)`

  实际速度以 3.2/s 加速、1.5/s 减速向目标逼近；其中 `shake` 为手机端计算并衰减的能量（0..1）。
- 纯按住加速（系数 0.58 ≈ 5.5 m/s）约 14–15 秒完赛；纯摇一摇/点按蓄力也能完赛；组合可冲到 1.0（9.5 m/s ≈ 34 km/h 显示值），约 9 秒完赛。
- 手机在比赛阶段以 20Hz 上报 `{button, shake}`；服务端 350ms 收不到新控制包即清空输入，防止锁屏/断网造成“幽灵加速”。
- 掉线保护：大厅掉线立即移除；倒计时/比赛中保留 6 秒，期间同一浏览器自动重连可恢复赛道与进度；结果阶段保留到自动回大厅。

## 手机真机访问与 HTTPS（重要）

浏览器的 **DeviceMotion（摇一摇）只在安全上下文可用**（HTTPS 或 localhost）。在 `http://192.168.x.x` 上按钮/点按蓄力完全可用，但摇一摇 API 不可用。

### 方式 A：局域网 + 自签 HTTPS（默认，适合内部自测）

- `npm start` 默认同时启动 HTTP `:8080` 与 HTTPS `:8443`；首次启动会在 `.cert/` 下为 localhost、127.0.0.1、::1 和当前所有局域网 IPv4 生成带 SAN 的自签证书（之后复用；IP 变化会自动重签）。
- 大屏二维码指向 `https://<局域网IP>:8443/play`。手机首次访问会遇到证书不受信任提示，需要逐机手动继续访问。
- **这不是给真实观众用的方案**：不同 iOS/Android 版本/微信内置浏览器对自签证书的处理差异很大；部分设备需要安装描述文件并开启“完全信任”。只建议用于自己的测试机、内部彩排和开发验证。

### 方式 B：公网可信 HTTPS（正式活动推荐）

使用已备案域名 + 云服务器 + 正式/自动续期证书，把 Node 服务放在反向代理（Nginx / Caddy 等）之后，让页面与 WebSocket（`/ws`）都通过同一个公网 HTTPS 域名访问：

```bash
# 反向代理负责 TLS；本机 Node 只跑 HTTP，并让二维码/接口使用公网地址
NO_HTTPS=1 PORT=8080 PUBLIC_URL=https://game.example.com node server.js
```

- `PUBLIC_URL` 会覆盖二维码和 `/api/join-info` 中的 `joinUrl`（自动补 `/play`）。
- 反向代理必须转发 WebSocket Upgrade（`/ws`）并保留同源；Caddy 通常自动处理。
- 开发联调也可用 ngrok / Cloudflare Tunnel 等临时 HTTPS 隧道（二维码同样用 `PUBLIC_URL` 指定），但免费隧道无 SLA、URL 可能变化，不建议依赖它们做正式活动。
- **公网托管前必须补充**：当前 Demo 的主持人指令（`screen:hello` → `host:start` / `host:reset`）**没有鉴权**，任何能连上 WS 的人都可以发；暴露到公网前请至少加主持人令牌/口令、Origin 校验与房间口令（见 `docs/feasibility.md` 与 `docs/tech-research.md` 的“上线补齐”清单）。

### 环境变量

| 变量 | 默认 | 说明 |
|---|---|---|
| `PORT` | `8080` | HTTP 端口（传 `0` 由系统分配，测试用） |
| `HTTPS_PORT` | `8443` | HTTPS 端口（`NO_HTTPS=1` 时忽略） |
| `NO_HTTPS` | 未设置 | 设为 `1`/`true` 时只启动 HTTP；反向代理终结 TLS 时使用 |
| `PUBLIC_URL` | 未设置 | 公网 origin（如 `https://game.example.com`），用于二维码与 `join-url` |
| `PUBLIC_HOST` | 自动选择 | 手动指定局域网/公网主机名或 IP（同时写入自签证书 SAN） |
| `CERT_DIR` | `.cert` | 自签证书与元数据目录 |

## 项目结构

```
shake-rush-demo/
├─ server.js                  # 实时服务：HTTP/HTTPS、WS、状态机、物理、二维码、证书
├─ package.json               # 项目元数据、脚本与依赖（当前版本 0.0.0）
├─ package-lock.json          # 依赖锁定文件
├─ start-demo.cmd             # Windows 双击启动脚本（优先使用便携包 runtime）
├─ allow-phone-firewall.cmd   # Windows 防火墙放行辅助脚本（可选，管理员运行）
├─ README.md / CHANGELOG.md / LICENSE
├─ .gitignore / .gitattributes / .editorconfig
├─ public/
│  ├─ screen.html             # 大屏端页面
│  ├─ css/screen.css
│  ├─ js/screen.js            # 大屏网络层、状态渲染、主持人操作
│  ├─ js/screen-track.js      # 大屏 Canvas 舞台/选手/动效
│  ├─ js/screen-audio.js      # WebAudio 合成音效
│  ├─ play.html               # 手机控制器页面
│  ├─ css/play.css
│  ├─ js/play.js              # 手机网络层、状态机、按钮/蓄力交互
│  └─ js/play-motion.js       # 摇一摇检测与能量模型（DeviceMotion）
├─ docs/
│  ├─ feasibility.md          # 可行性方案（含风险、成本、路线）
│  ├─ tech-research.md        # 体感权限/HTTPS/网络/成本调研（含来源链接）
│  ├─ protocol.md             # 实时协议与状态机契约
│  ├─ demo-brief.md           # 开发任务书（可供后续迭代参考）
│  ├─ qa-report.md            # 验收测试报告
│  └─ screenshots/            # 精选验收截图
├─ tests/                     # 协议测试 + 浏览器 E2E + 一键运行
└─ archive/                   # 归档的仓库早期练习文件（非项目代码）
   └─ README.md               # 归档说明
```

## 测试

```powershell
npm test
```

`tests/run-all.mjs` 会依次运行：

- **协议/服务端测试**（`tests/protocol.test.mjs`）：HTTP 接口、房间/加入/容量、完整四阶段、输入断流、断线重连与宽限、结果自动回大厅、超时补名次、限流/坏消息、HTTPS/WSS 等。
- **真实浏览器 E2E**（`tests/e2e.test.mjs`，使用本机 Chrome + playwright-core）：大屏 1920×1080 / 1280×720 与手机 390×844 / 360×640 的完整联调、按住与点按蓄力、结果与返回大厅、刷新重连、XSS 文本转义、键盘快捷键、无 console 报错、无溢出。

最近一次全量验收（OBS 加固修复后复跑）：**14 / 14 通过**（协议 10/10、真实浏览器 E2E 4/4），耗时约 2 分 47 秒，退出码 0。测试报告与最终截图见 `docs/qa-report.md` 和 `test-results/final/`。

> 说明：无头浏览器没有真实加速度计，`DeviceMotion` 的真实手感、iOS 授权弹窗与微信内置浏览器行为无法自动化覆盖，需按 `docs/feasibility.md` 第 3.2 节用真机 + 真实现场网络验收。

## 已知限制（Demo 边界）

- 单房间、最多 8 人、内存状态（进程重启即清空），无数据库/账号体系；无排队与多房间。
- 无管理后台、无主持人鉴权、无昵称敏感词过滤；仅适合内部/受控网络演示，公网使用前请按上文补齐。
- 局域网 HTTPS 使用自签证书，仅适合开发自测；真实观众入口请使用公网可信 HTTPS。
- 摇动灵敏度/阈值目前是统一默认值，未做分机型自适应；需真机彩排后按需微调（`public/js/play-motion.js`）。
- 页面不依赖外网；屏幕录制/推流、数据统计、多语言、音效素材库等不在本次范围。

## 版本管理与回退

仓库使用 Git 管理，当前基线版本为 `v0.0.0`（同时记录在 `package.json` 的 `version` 与 Git tag 中）：

```bash
git log --oneline --decorate      # 查看提交历史与当前所在版本
git tag -n                        # 查看版本标签
git switch --detach v0.0.0        # 临时查看 / 运行旧版本（看完用 git switch main 回来）
git switch -c hotfix/xxx v0.0.0   # 从旧版本拉出修复分支
git revert <commit>               # 撤销某次提交（保留历史，适合已推送的分支）
git reset --hard <commit>         # 本地强制回退（会改写当前分支，谨慎使用）
```

发布新版本时：更新 `package.json` 的 `version` 与 `CHANGELOG.md`，提交后打附注标签并推送：

```bash
git tag -a v0.0.1 -m "Shake Rush v0.0.1"
git push origin main --tags
```

## 进一步阅读

- [可行性方案](docs/feasibility.md)：产品形态、技术方案、风险、成本估算、推进路线、待确认问题。
- [技术调研](docs/tech-research.md)：iOS/Android/微信体感权限与 HTTPS、自签证书、隧道/云部署、时延构成、成本锚点与来源。
- [实时协议](docs/protocol.md)：所有 WS 消息与状态机，可用于替换任意一端（例如未来做小程序控制器）。
- [更新日志](CHANGELOG.md) 与 [MIT License](LICENSE)。

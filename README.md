# Shake Rush · 摇摇狂奔

> **当前版本：v0.1.1**（赛马体育转播版） · [更新日志](CHANGELOG.md) · [MIT License](LICENSE)
>
> 夜场赛马体育转播互动竞速 Demo：8 位玩家扫码加入，各自拥有专属颜色的骑手与赛马；手机**快速连点**（主操作）并可用**摇一摇**加成，在 200 米赛道上冲刺。首名冲线后开启 5 秒收尾窗口：能冲线的按时间排名，跑不完的按距离排名。

![大屏大厅](docs/screenshots/bigscreen-lobby.png)

| 大屏 · 比赛中 | 手机 · 连点加速 | 大屏 · 官方成绩 |
|---|---|---|
| ![大屏比赛中](docs/screenshots/bigscreen-racing.png) | ![手机比赛中](docs/screenshots/phone-racing.png) | ![大屏结果](docs/screenshots/bigscreen-results.png) |

| 手机 · 扫码加入 | 手机 · 赛前大厅 | 手机 · 完赛结果 |
|---|---|---|
| ![手机加入](docs/screenshots/phone-join.png) | ![手机等待大厅](docs/screenshots/phone-lobby.png) | ![手机结果](docs/screenshots/phone-result.png) |

| 大屏 · 收尾冲刺窗口 | 手机 · 收尾倒计时 | 手机 · 未完赛结果 |
|---|---|---|
| ![大屏收尾冲刺](docs/screenshots/bigscreen-closing.png) | ![手机收尾](docs/screenshots/phone-closing.png) | ![手机未完赛结果](docs/screenshots/phone-result-unfinished.png) |

## 功能一览

- **大屏端 `/screen`**：体育转播包装（赛事顶栏、LIVE 标识、计时/收尾状态、数据条、官方成绩单）；8 条 200 米草地赛道 + 跟随镜头 + 全程迷你赛道；Canvas 程序化赛马（8 种毛色、骑手服/号码布取玩家颜色，四拍袭步、身体起伏、鬃毛尾巴、扬尘与速度线）；首名冲线后的 5 秒收尾状态；冲线者显示成绩、未完赛者显示距离。
- **手机端 `/play`**：扫码即用；**左右两个大点击区连点加速**（点一下算一次，长按不持续加速）；**摇一摇保留**为加速加成（iOS 权限、无体感/HTTP/拒绝授权时使用“手动蓄力”降级）；实时手速/速度/名次/进度；首名冲线后的收尾倒计时；冲线与未完赛两套结果展示；断线自动重连并保留身份与比赛进度。
- **服务端 `server.js`**：Node.js 权威计算（30Hz 物理与广播，手机 20Hz 上报）；手速滑动窗口（750ms、封顶 8 次/秒）+ 摇一摇能量合成；200 米混合结算（首名冲线触发 5 秒收尾窗口）；6 秒断线宽限、350ms 输入断流保护、限流与校验；自签 HTTPS、二维码生成、`PUBLIC_URL` 公网地址支持。
- **体育转播风与离线资源**：页面不加载 CDN / 外链字体 / 外链图片；全部离线可运行。`public/assets/` 下的赛马/球场背景图由本机 ComfyUI 生成（原创素材，仅作装饰，不影响核心 Canvas 动画）。

## 一分钟启动

环境：Node.js 20+（实测 Node 24.19）、npm；Windows / macOS / Linux 均可。Windows 可直接双击 `start-demo.cmd`。

```powershell
npm install
npm start
```

启动后控制台会打印：

- **大屏地址（本机）**：`http://localhost:8080/screen`（或 `https://localhost:8443/screen`）
- **手机扫码地址**：`https://<本机局域网IP>:8443/play`（服务端自动选择物理网卡，并在大屏上生成二维码）
- **HTTP 备用地址**：`http://<本机局域网IP>:8080/play`（无证书警告；连点加速完全可用，但不能用浏览器体感摇一摇，可用“手动蓄力”）

操作流程：

1. 用电脑浏览器打开 `http://localhost:8080/screen`，把大屏页面放到 LED / 投影 / 电视上。
2. 手机与电脑连同一个 Wi-Fi/局域网，扫描大屏二维码，首次打开自签 HTTPS 需按提示选择“高级/显示详细信息 → 继续访问”（iOS Safari：显示详细信息 → 访问此网站；Android Chrome：高级 → 继续前往）。
3. 手机输入昵称加入；可先在赛前大厅点“开启体感”并允许权限。
4. 大屏点击“开始比赛/开闸起跑”（或按 `Enter` / 空格）；倒计时后，**快速连点手机上的左/右点击区**（也可摇一摇或点“手动蓄力”加成），让自己的赛马冲过 200 米终点。
5. 首名冲线后进入 5 秒收尾窗口；结束后展示官方成绩，10 秒后自动回大厅，可继续下一轮。大屏按 `R` 或点“返回大厅”可立即重置。

> 手机打不开大屏二维码里的地址？请确认：① 手机和电脑在同一局域网；② Windows 防火墙允许 Node.js 在专用网络入站（首次启动若弹出防火墙提示请勾选“专用网络”并允许，或运行 `allow-phone-firewall.cmd`）；③ 大屏显示的是当前电脑的局域网 IP。

## 玩法与规则（v0.1.1）

### 操作

| 端 | 操作 | 说明 |
|---|---|---|
| 手机 | 连点 `#tap-left` / `#tap-right` | 每按一次算 1 次点击（`pointerdown`）；左右交替或双拇指同时点都可以；**长按按住不会持续加速** |
| 手机 | 摇一摇（需 HTTPS + 允许体感） | 快速摇动手机积累 0..1 能量；作为连点之外的加速加成，停摇后衰减 |
| 手机 | 手动蓄力（`#btn-charge`） | 体感不可用/未开启时的降级：每次点击给摇一摇能量 +0.34 左右 |
| 手机 | 桌面键盘调试 | 焦点不在输入框时：`Space` / `J` / `F` 每按一次（忽略长按重复）= 1 次连点；`S` = 模拟一次摇动 |
| 手机 | “退出赛场” | 仅在赛前大厅显示；退出后回到加入界面 |
| 大屏 | 开始按钮 / `Enter` / 空格 | 大厅阶段且至少有 1 名玩家时进入 3 秒倒计时 |
| 大屏 | `R` / “返回大厅” | 倒计时/比赛/结果阶段可立即回大厅（大厅阶段忽略） |
| 大屏 | 音效 / 全屏按钮 | WebAudio 合成音效默认关闭、用户手势内开启；全屏便于投屏 |

### 速度公式（服务端权威）

```
tapRate   = min(8, 最近 750ms 的连点总数 / 0.75)        # 有效手速，单位：次/秒
tapPart   = clamp(tapRate / 8, 0, 1)                    # 连点贡献
shakePart = clamp(shake, 0, 1) × 0.55                   # 摇一摇/手动蓄力能量贡献
target    = 1 - (1 - tapPart) × (1 - shakePart)         # 目标速度（归一化 0..1）
```

- 实际速度以 3.6/s 加速、2.0/s 减速向目标逼近，再乘以最高速度 8.5 m/s（显示约 30–31 km/h）。
- 手机在比赛阶段以 20Hz 上报 `{type:'player:control', taps, shake}`；`taps` 是距上一包的新增连点数。服务端 350ms 收不到控制包会自动清空输入，避免锁屏/断网造成“幽灵加速”。
- 体感摇一摇只是加速加成：不摇/不能摇时靠连点也能跑到最高速度；6 次/秒连点 + 持续摇动（约 0.7 能量）约等于 85% 速度；纯连点 8 次/秒即满速。

### 混合赛制：冲线看时间，未完赛看距离

- 赛道 200 米，最长 30 秒，倒计时 3 秒，结果展示 10 秒；8 条赛道（lane 0..7），颜色随选手保留。
- **首名冲线触发 5 秒收尾窗口**：收尾结束时刻 = `min(开赛 + 30 秒, 首名冲线时刻 + 5 秒)`。大屏/手机会在首名冲线后立刻切换为“收尾冲刺”状态。
- **比赛结束**（满足任一即可）：① 所有在线玩家都冲线 → 立即结束；② 收尾窗口到期（首名冲线后 5 秒，且不晚于 30 秒）；③ 开赛满 30 秒仍无人冲线。
- **排名**：
  - 冲线者（`finished=true`，有 `finishTimeMs`）：按冲线用时从短到长排在前列；结果页显示 `冲线 mm:ss.cc`。
  - 未完赛者（`finished=false`，`finishTimeMs=null`）：排在所有冲线者之后，按结束时的已跑距离从大到小排序；结果页显示 `未完赛 · 距离 xxx.x m`。
  - 若无人冲线：所有人按距离排名；若所有人都在收尾窗口内冲线：第一个人冲线后开启窗口，最后一人冲线时立即结束。
- 示例：A 在 24.10 秒冲线 → 收尾窗口到 29.10 秒；B 在 27.2 秒冲线（第 2 名，有成绩）；29.10 秒到时 C/D 未冲线，按距离排第 3、4 名并标“未完赛”。

![大屏收尾冲刺窗口](docs/screenshots/bigscreen-closing.png)

- 掉线保护：赛前大厅掉线立即移除；倒计时/比赛中保留 6 秒，同一浏览器自动重连可恢复身份、位置与成绩；结果阶段保留到自动回大厅。

## 手机真机访问与 HTTPS

浏览器的 **DeviceMotion（摇一摇）只在安全上下文可用**（HTTPS 或 localhost）。在 `http://192.168.x.x` 上连点加速与手动蓄力完全可用，但摇一摇 API 不可用。

### 方式 A：局域网 + 自签 HTTPS（默认，适合内部自测）

- `npm start` 默认同时启动 HTTP `:8080` 与 HTTPS `:8443`；首次启动会在 `.cert/` 下为 localhost、127.0.0.1、::1 和当前所有局域网 IPv4 生成带 SAN 的自签证书（之后复用；IP 变化自动重签）。
- 大屏二维码指向 `https://<局域网IP>:8443/play`。手机首次访问会遇到证书不受信任提示，需要逐机手动继续访问。
- **这不是给真实观众用的方案**：不同 iOS/Android/微信内置浏览器对自签证书处理差异大；只建议测试机/内部彩排。若只是连点玩法、不需要摇一摇，可直接用 HTTP 备用地址。

### 方式 B：公网可信 HTTPS（正式活动推荐）

使用已备案域名 + 云服务器 + 正式/自动续期证书，把 Node 服务放在反向代理（Nginx / Caddy 等）之后：

```bash
NO_HTTPS=1 PORT=8080 PUBLIC_URL=https://game.example.com node server.js
```

- `PUBLIC_URL` 会覆盖二维码和 `/api/join-info` 中的 `joinUrl`（自动补 `/play`）。
- 反向代理必须转发 WebSocket Upgrade（`/ws`）并保留同源；Caddy 通常自动处理。
- **公网托管前必须补充**：主持人指令（`screen:hello` → `host:start`/`host:reset`）目前**没有鉴权**，暴露到公网前请至少加主持人令牌/口令、Origin 校验与房间口令；多人规模还需要排队、候场不推全量 tick、压缩/CDN 等（详见 `docs/scale-research.md`）。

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
├─ server.js                  # 实时服务：HTTP/HTTPS、WS、状态机、连点/摇一摇物理、混合结算、二维码、证书
├─ package.json               # 项目元数据、脚本与依赖（当前版本 0.1.1）
├─ package-lock.json          # 依赖锁定文件
├─ start-demo.cmd             # Windows 双击启动脚本（优先使用便携包 runtime）
├─ allow-phone-firewall.cmd   # Windows 防火墙放行辅助脚本（可选，管理员运行）
├─ README.md / CHANGELOG.md / LICENSE
├─ .gitignore / .gitattributes / .editorconfig
├─ public/
│  ├─ screen.html             # 大屏页面（体育转播包装）
│  ├─ css/screen.css
│  ├─ js/screen.js            # 大屏网络层、阶段/数据渲染、主持人操作
│  ├─ js/screen-track.js      # 大屏 Canvas 赛场：200m 滚动赛道、镜头、迷你赛道
│  ├─ js/screen-horse.js      # 程序化赛马与骑手绘制、奔跑/待命/庆祝动画
│  ├─ js/screen-audio.js      # WebAudio 合成音效（开闸/马蹄/冲线/结果）
│  ├─ play.html               # 手机控制器页面
│  ├─ css/play.css
│  ├─ js/play.js              # 手机网络层、状态机、连点/手动蓄力、UI
│  ├─ js/play-motion.js       # 摇一摇检测与能量模型（DeviceMotion）
│  └─ assets/                 # 本地原创装饰素材（ComfyUI 生成，可选背景）
├─ docs/
│  ├─ feasibility.md          # 可行性方案（含风险、成本、路线）
│  ├─ tech-research.md        # 体感权限/HTTPS/网络/成本调研（含来源链接）
│  ├─ scale-research.md       # 多人规模与网络需求分析
│  ├─ protocol.md             # 实时协议与状态机契约（v0.1.1）
│  ├─ demo-brief.md           # v0.1.1 开发任务书（赛马/连点/体育转播）
│  ├─ qa-report.md            # 验收测试报告
│  └─ screenshots/            # 验收截图
├─ tests/                     # 协议测试 + 浏览器 E2E + 一键运行
└─ archive/                   # 归档的仓库早期练习文件（非项目代码）
   └─ README.md               # 归档说明
```

## 测试

```powershell
npm test
```

`tests/run-all.mjs` 会依次运行：

- **协议/服务端测试**（`tests/protocol.test.mjs`）：HTTP/静态、welcome 新字段、大厅/满员/补位/昵称、手速模型（8 次/秒≈1.0、4 次/秒≈0.5、6 次/秒+shake≈0.846、无连点=0、停点/断流衰减）、混合结算（首名冲线→5 秒收尾窗口→冲线时间/未完赛距离）、无人冲线 30 秒、全员冲线提前结束、断线重连、HTTPS/WSS 等。
- **真实浏览器 E2E**（`tests/e2e.test.mjs`，使用本机 Chrome + playwright-core）：大屏 1920×1080 / 1280×720 与手机 390×844 / 360×640 的完整联调、连点 pad/键盘连点、手动蓄力、收尾状态、冲线/未完赛结果、刷新重连、XSS 文本转义、无 console 报错、无溢出。

最近一次全量验收（2026-12-17，v0.1.1）：**14 / 14 通过**（协议 10/10、真实浏览器 E2E 4/4），耗时约 3 分 26 秒，退出码 0。逐用例说明、已知限制与真实环境待验证项见 `docs/qa-report.md` 和 `test-results/qa/`；无法自动验证的包括真机体感授权/手感、真实自签证书交互与现场网络，详见 `docs/feasibility.md` 第 3.2 节。

## 已知限制（Demo 边界）

- 单房间、最多 8 人、内存状态（进程重启即清空），无数据库/账号体系；无排队与多房间。
- 无管理后台、无主持人鉴权、无昵称敏感词过滤；仅适合内部/受控网络演示，公网使用前请按上文补齐。
- 局域网 HTTPS 使用自签证书，仅适合开发自测；真实观众入口请使用公网可信 HTTPS。
- 摇动灵敏度/阈值目前是统一默认值，未做分机型自适应；需真机彩排后按需微调（`public/js/play-motion.js`）。
- 页面不依赖外网；屏幕录制/推流、数据统计、多语言、音效素材库等不在本次范围。

## 版本管理与回退

仓库使用 Git 管理，当前版本为 `v0.1.1`（同时记录在 `package.json` 的 `version` 与 Git tag 中）。版本号约定：**末位用于小修/bug 修复（如 v0.1.2），中间位用于较大功能改动（如 v0.2.0），首位用于重大改版/不兼容（如 v1.0.0）**。

```bash
git log --oneline --decorate      # 查看提交历史与当前所在版本
git tag -n                        # 查看版本标签
git switch --detach v0.0.0        # 临时查看旧版本（看完用 git switch main 回来）
git switch -c hotfix/xxx v0.1.1   # 从某个版本拉修复分支
git revert <commit>               # 撤销某次提交（保留历史，适合已推送的分支）
git reset --hard <commit>         # 本地强制回退（会改写当前分支，谨慎使用）
```

发布新版本时：更新 `package.json` 的 `version` 与 `CHANGELOG.md`，提交后打附注标签并推送：

```bash
git tag -a v0.1.2 -m "Shake Rush v0.1.2"
git push origin main --tags
```

## 进一步阅读

- [实时协议](docs/protocol.md)：v0.1.1 全部 WS 消息、速度公式、收尾窗口与排名规则。
- [可行性方案](docs/feasibility.md)：产品形态、技术方案、风险、成本估算、推进路线、待确认问题。
- [技术调研](docs/tech-research.md)：iOS/Android/微信体感权限与 HTTPS、自签证书、隧道/云部署、时延构成、成本锚点与来源。
- [规模与网络分析](docs/scale-research.md)：100–10,000 人不同模式的架构、带宽与成本清单。
- [验收报告](docs/qa-report.md)、[更新日志](CHANGELOG.md) 与 [MIT License](LICENSE)。

# Changelog

本项目的版本记录遵循 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/) 的结构，版本号采用语义化版本（SemVer）思路。

## [0.1.2] - 2026-12-17

小修补：修正连点/摇一摇关系为二选一并列模式，补齐配速匹配与结算频率走势图。

### Added

- **连点 / 摇一摇二选一**：赛前大厅可选「连点加速」或「摇一摇加速」，开赛后锁定（`player:mode`，非大厅切换返回 `MODE_LOCKED`）；两种方式并列、各自独立提速，不再叠加、不再有“手动蓄力”。
- **配速匹配**：`config.modeFullRates = { tap: 8, shake: 6 }`——连点 8 次/秒与摇动 6 个有效峰值/秒都对应满速 8.5 m/s，并按各自阈值归一化到同一条速度曲线（tap 4 次/秒 ≈ shake 3 次/秒）。
- **结算频率走势图**：服务端每秒采样 `rateHistory`（含冲线/结束末次采样并计算 `avgRate`/`peakRate`）；手机结果页绘制本模式走势图（手速/摇速，次/秒）；大屏结果页展示所有玩家按节奏强度归一化的对比走势图及原始均值/峰值。
- 连点模式手机比赛界面继续显示实时手速（次/秒）；摇一摇模式比赛过程中不显示频率数字/走势图，仅在结果页展示。
- 大屏/手机新增模式标识（连点 / 摇一摇）与对应口径的实时频率（手速 / 摇速）。

### Changed

- **协议（不兼容 v0.1.1）**：`player:control` 改为 `{"events": n}`（当前模式新增有效事件数，20Hz）；新增 `player:mode`；`config` 移除 `tapRateCap/tapWindowMs/shakeBonusFactor`，新增 `rateWindowMs: 750`、`modeFullRates: {tap: 8, shake: 6}`。
- `state`/`tick` 玩家字段移除 `tapRate`/`shake`，新增 `mode`、`rate`；`finished` 阶段 `state` 新增 `rateHistory`（`[{t, rate}]`）、`avgRate`、`peakRate`；新增错误码 `MODE_LOCKED`。
- 手机端移除 `#btn-charge` 手动蓄力与摇一摇/连点叠加逻辑；控制包只上报当前模式的事件数。

### Removed

- 移除 v0.1.1 中“摇一摇作为连点加成”的速度模型、`shake` 能量字段与手动蓄力入口。

### Fixed

- 修正对摇一摇与连点关系的错误建模：两者是并列可选的操作方式，而不是叠加增益。
## [0.1.1] - 2026-12-17

赛马主题 + 体育转播改版：连点加速替代长按加速，摇一摇保留为加成，200 米赛道与混合冲线/距离结算。

### Added

- **赛马主题与体育转播视觉**：大屏改为赛事转播包装，8 位玩家各配专属颜色的骑手与赛马；程序化赛马奔跑动画（步频、四肢相位、身体起伏、鬃毛尾巴、骑手动作、扬尘与速度线）。
- **连点加速**：手机端两个大点击区（左/右）连续点按加速；长按不再产生持续加速。手速（次/秒）实时显示，并在手机端与大屏同步。
- **混合赛制**：200 米赛道、30 秒上限；首名冲线开启 5 秒收尾窗口——冲线者按 `finishTimeMs` 排名并显示成绩，未冲线者按距离排名并显示“未完赛 · 距离”；全部在线玩家冲线则立即结束。
- **滚动镜头与全程迷你赛道**：镜头跟随领先者，展示领先差距、速度、手速与收尾窗口倒计时；结果页改为“官方成绩”样式。
- 新增 `config.finishWindowMs`、`tapRateCap`、`tapWindowMs`、`shakeBonusFactor`，以及消息字段 `closing`、`elapsedMs`、`finishTimeMs`、`tapRate`。
- 新增规模与网络分析文档 `docs/scale-research.md`。

### Changed

- **协议（不兼容 v0.0.0）**：`player:control` 从 `{button, shake}` 改为 `{taps, shake}`（20Hz；`taps` 为新增连点次数）；删除 `button` 相关逻辑。目标速度公式改为 `1 - (1 - tapPart) × (1 - shakePart)`，其中 `tapPart` 由最近 750ms 的手速换算（封顶 8 次/秒），`shakePart = shake × 0.55`。
- 比赛参数：赛道 80m → 200m；最高速度 9.5 m/s → 8.5 m/s；加/减速平滑参数调整为 3.6/s 与 2.0/s；倒计时 3 秒、结果展示 10 秒不变。
- 结算语义：`finished=true` 现在仅表示真正跨过终点线；旧版在限时结束时把未完赛者也置为 `finished=true`，现改为保留 `finished=false`、`finishTimeMs=null` 并按距离排名。
- 手机端与说明文档全面移除“按住加速/长按加速”玩法，改为连点加速；摇一摇（含手动蓄力降级）继续保留。
- 版本号定为 `v0.1.1`，发布标签为 `v0.1.1`。

### Fixed

- 修复结果页仅凭 `finished` 无法区分“真正冲线”与“限时结束被结算”的问题；现分别以 `finishTimeMs` 与 `distance` 展示时间或距离。
- 修正文档中指向本机绝对路径的链接，统一改为仓库相对链接。
## [0.0.0] - 2026-12-17

首个可运行基线版本（本次仅规范仓库结构与元数据，不改变软件功能）。

### Added

- 大屏端 `/screen`：8 赛道 Canvas 竞速舞台、二维码入场、倒计时、实时排行榜、领奖台结果页与自动回大厅。
- 手机控制器端 `/play`：扫码即用的按住加速、摇一摇、点按蓄力兜底，以及自动重连与身份恢复。
- Node.js 实时服务端：30Hz 权威物理与广播、房间状态机、断线宽限、输入断流保护、自签 HTTPS 与二维码生成。
- 项目文档：`README.md`、可行性方案、技术调研、实时协议、QA 验收报告与界面截图。
- 自动化测试：协议/服务端测试 10 项 + 真实浏览器 E2E 4 项（`npm test`）。
- Windows 辅助脚本：`start-demo.cmd`、`allow-phone-firewall.cmd`。
- 仓库规范化文件：`LICENSE`、`.gitignore`、`.gitattributes`、`.editorconfig`、`CHANGELOG.md`。

### Changed

- 版本号定为 `0.0.0`，作为首个版本基线，并在 Git 中标记为 `v0.0.0`。
- 早期 `first_try` 仓库的练习文件归档到 `archive/first-try-legacy/`，项目文件整理到仓库根目录。

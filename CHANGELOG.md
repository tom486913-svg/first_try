# Changelog

本项目的版本记录遵循 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/) 的结构，版本号采用语义化版本（SemVer）思路。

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

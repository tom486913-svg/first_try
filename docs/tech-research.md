# 技术可行性与风险调研：Shake Rush · 大屏体感互动

> 调研日期：2026-12-16（Asia/Shanghai）｜调研人：tech-research 子代理｜服务对象：Shake Rush Demo 及后续现场活动
> 标注约定：**【事实】**＝有规范、浏览器/平台官方文档或可核验记录支撑；**【估算】**＝按公开价格与项目经验的数量级推断，不是报价；**【建议】**＝面向本项目的工程/活动决策建议。金额均为人民币，口径不统一，仅供量级参考。
> 一句话结论：**“按住加速／点按蓄力”在局域网 HTTP 上即可稳定可玩；摇一摇依赖 HTTPS + 传感器授权，是体验加分项而非可靠性基础。正式活动优先“公网 HTTPS（备案域名 + 正式证书）”，把现场局域网 HTTP 作为断网兜底。**

## 0. 核心发现（先看）

- 【事实】`DeviceMotionEvent` / `devicemotion` 只在**安全上下文**可用：HTTPS 或 loopback（localhost/127.0.0.1）；`http://192.168.x.x` 不属于安全上下文。HTTPS 页面里连接 `ws://` 会被当作混合内容拦截，必须用 `wss://`（[MDN Secure Contexts](https://developer.mozilla.org/en-US/docs/Web/Security/Secure_Contexts)、[MDN DeviceMotionEvent](https://developer.mozilla.org/en-US/docs/Web/API/DeviceMotionEvent)、[W3C Mixed Content](https://www.w3.org/TR/mixed-content/)）。
- 【事实】iOS Safari 13+ 需要 `DeviceMotionEvent.requestPermission()`，且必须在用户点击等手势的调用栈里同步发起；用户拒绝后 Safari 会记住该站点的选择，再次申请通常直接返回 denied，典型恢复路径是清除该站点数据或换浏览器（[MDN requestPermission](https://developer.mozilla.org/en-US/docs/Web/API/DeviceMotionEvent/requestPermission_static)、[Stack Overflow](https://stackoverflow.com/questions/58084703/ios-13-deviceorientationevent-requestpermission-how-to-force-device-to-ask-agai)）。
- 【事实】Android Chrome 一般不需要 `requestPermission()`，但 Chrome 已有“运动传感器（Motion sensors）”站点权限，Chromium 亦在调整传感器在页面失焦时的暂停行为；“Android 一定能直接摇”不成立，需要真机测试与降级（[Chrome 帮助](https://support.google.com/chrome/answer/114662)、[Chromium issue 568009418](https://issues.chromium.org/issues/568009418)）。
- 【事实】要让 iOS 持久信任自签 HTTPS 证书，需要安装描述文件并到“证书信任设置”开启完全信任，Android 需要安装用户 CA；让陌生观众在活动现场完成这些步骤不现实，且证书警告、证书规范、混合内容、Android 用户 CA 信任等会带来逐机差异（[Apple 102390](https://support.apple.com/zh-cn/102390)、[Apple 103769](https://support.apple.com/zh-cn/103769)）。
- 【事实】Cloudflare Quick Tunnel 官方定位为测试/开发：无 SLA、URL 每次变化、200 个在途请求上限、不支持 SSE；ngrok 免费版对浏览器流量有插页警告。国内网络上的连通性社区反馈普遍不稳定，需实测（[Cloudflare 文档](https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/)、[ngrok 文档](https://ngrok.com/docs/faq/browser-warning)）。
- 【估算】本项目负载极小：一场 8 人 + 1 块大屏，约 9 条 WebSocket、手机 20Hz 控制包、服务端 30Hz tick，服务器成本每月几十元即可覆盖。**真正的时间和成本大头是：域名/备案/证书周期、真机兼容测试、现场网络与人员保障。**
- 【建议】公开托管后任何人连上 WS 并发送 `screen:hello` 就会被服务端视为大屏、可发 `host:start`/`host:reset`（见 [server.js](../server.js) 的 `screen:hello` 处理逻辑，无 Origin/令牌校验）。正式上线前需加主持人鉴权与访问控制，这是 Demo → 可上线 MVP 的必要项。

## 1. 手机浏览器体感（DeviceMotion）现状

### 1.1 规范与安全上下文

- 【事实】`devicemotion` 是 `[SecureContext]` 能力；安全上下文的一阶判定是资源经 HTTPS 或 loopback 地址加载，framed 文档还要求父文档也安全（[MDN Secure Contexts](https://developer.mozilla.org/en-US/docs/Web/Security/Secure_Contexts)、[MDN Device orientation events](https://developer.mozilla.org/en-US/docs/Web/API/Device_orientation_events)）。
- 【事实】`accelerationIncludingGravity` 是含重力的原始加速度（静置时约 9.8 m/s²），`acceleration` 是去重力后的线性加速度；没有陀螺仪的设备可能只提供前者（[MDN accelerationIncludingGravity](https://developer.mozilla.org/en-US/docs/Web/API/DeviceMotionEvent/accelerationIncludingGravity)）。摇动识别应基于模长/差分，不能假设某轴方向恒定。
- 【事实】规范将 accelerometer/gyroscope/magnetometer 定义为受 Permissions Policy 控制的 powerful feature（默认 allowlist 为 `'self'`）；跨域 iframe 未声明 allow 时不会获得数据。当前玩法应在顶层页面运行，避免嵌在第三方 iframe 或平台 WebView 里（[W3C Device Orientation and Motion](https://w3c.github.io/deviceorientation/)）。
- 【事实】规范自己注明权限集成部分“at risk（相关测试通过率低）”，意味着各浏览器行为会继续分化；实现必须做特性检测，不能依赖单一浏览器经验（[W3C 规范](https://w3c.github.io/deviceorientation/)）。

### 1.2 iOS Safari 13+ 规则

- 【事实】iOS 13 起 Safari 为 DeviceMotionEvent / DeviceOrientationEvent 增加了权限 API，`requestPermission()` 返回 Promise，结果为 `"granted"` 或 `"denied"`（[Safari 13 Release Notes](https://developer.apple.com/documentation/safari-release-notes/safari-13-release-notes)、[MDN requestPermission](https://developer.mozilla.org/en-US/docs/Web/API/DeviceMotionEvent/requestPermission_static)）。
- 【事实】调用需要 **transient activation**（点击/触摸等用户手势）；若权限状态为 prompt 且无用户激活，Promise 会以 `NotAllowedError` 拒绝（[MDN requestPermission](https://developer.mozilla.org/en-US/docs/Web/API/DeviceMotionEvent/requestPermission_static)）。**工程要求：点击处理函数里先调用 `requestPermission()`，不要先 `await fetch(...)`、等 WS 回调或页面加载时自动调用。**
- 【事实】必须 HTTPS；`localhost` 是开发豁免，但手机通过局域网 IP 访问时不是（[MDN Secure Contexts](https://developer.mozilla.org/en-US/docs/Web/Security/Secure_Contexts)）。iOS 的 WKWebView 同样走该权限，宿主 App 需实现相应 WKUIDelegate 才会弹窗（[WebKit bug 203287](https://bugs.webkit.org/show_bug.cgi?id=203287)、[Apple 开发者论坛](https://developer.apple.com/forums/thread/125490)）；因此微信、企业微信、各类 App 内置浏览器都应作为独立兼容项测试。
- 【事实】用户一旦拒绝，Safari 缓存该站点的决定，后续调用通常直接返回 denied，不会再次弹窗；社区验证的恢复办法是清除该站点的网站数据或更换浏览器/设备（[Stack Overflow](https://stackoverflow.com/questions/58084703/ios-13-deviceorientationevent-requestpermission-how-to-force-device-to-ask-agai)、[WebKit 提交说明](https://webkit.googlesource.com/WebKit/+/bb49382d20f3db1c024be04716e3037ee01e9fa3)）。Safari 未提供可靠的“查询/重置摇动权限”接口；部分 iOS 版本的“设置 > Safari”有全局“运动与方向访问”开关，但入口随版本变化，不应写入用户指引（【建议】现场 FAQ 统一写“清除该网站数据后重新扫码”，并告知会丢失比赛身份）。
- 【建议】产品流程：加入后显示显眼“开启体感”按钮 → 点击 → 成功后才监听并展示实时能量；被拒绝时明确提示“按钮模式仍可玩”，并保留重试/重新扫码入口。**清除网站数据会同时清掉 localStorage 里的 `clientId`/`playerId`，比赛中途操作会让该玩家无法在当前轮恢复**，只能等下一轮，这一点要在工作人员话术中说明。

### 1.3 Android Chrome 与其他浏览器

- 【事实】MDN 把 `requestPermission` 标为 Limited availability（并非所有主流浏览器实现）；应写成 `typeof DeviceMotionEvent.requestPermission === 'function'` 的条件分支，不存在时直接尝试监听（[MDN requestPermission](https://developer.mozilla.org/en-US/docs/Web/API/DeviceMotionEvent/requestPermission_static)、[MDN Detecting device orientation](https://developer.mozilla.org/en-US/docs/Web/API/Device_orientation_events/Detecting_device_orientation)）。
- 【事实】Chrome Android 的站点设置里有“Motion sensors（运动传感器）：网站可请求访问设备的运动传感器”，支持全局/按站点允许或阻止；企业策略 `DefaultSensorsSetting` 提供允许/拒绝/询问三态（[Chrome 帮助](https://support.google.com/chrome/answer/114662)、[Chrome Enterprise](https://chromeenterprise.google/intl/en_au/policies/default-sensors-setting/)、[Chromium 提交：motion sensors 的 ASK 状态](https://chromium.googlesource.com/chromium/src/+/e080aba369ede5a0785668516522a6d77303d8bf)）。不同版本/机型/ROM 是否弹窗、默认值如何并不统一。
- 【事实】Chromium 记录了一个 Android 行为：权限弹窗关闭后页面没有恢复焦点时，传感器事件停止，直到用户再轻点页面（[Chromium issue 568009418](https://issues.chromium.org/issues/568009418)）。这说明“授权完成”与“事件真的到达”之间还受焦点/生命周期影响。
- 【事实】iOS 上所有浏览器都受 WebKit 引擎限制，但 Chrome/Edge/Firefox 等与 Safari 的存储、弹窗、隐私设置相互独立；华为浏览器、小米浏览器、UC/夸克、微信内置浏览器更是独立变量。易企秀帮助页称 iOS 设备会主动提示授权、Android 通常默认开启（[易企秀帮助](http://hc.eqxiu.cn/doc/3657/)），但这只是平台侧经验，不能替代真机验证。
- 【建议】Android 端不要只等 `requestPermission()`：安全上下文下直接注册 `devicemotion` 监听，**2–3 秒无事件**即提示“体感不可用/到浏览器设置中开启运动传感器”，同时保留按钮与点按蓄力。不要依赖 `navigator.permissions.query({name:'accelerometer'})` 作为跨浏览器安全判定（支持度不一致）。

### 1.4 局域网 HTTP、自签 HTTPS 与公网 HTTPS 的实际差异

| 访问方式 | 安全上下文 | 摇一摇 | 观众首次体验 | 结论 |
|---|---|---|---|---|
| `http://<局域网IP>:8080` | 否 | 不可用（无事件，API 可能不存在） | 直接打开，无警告 | 【建议】断网兜底：按钮 + 点按蓄力；不要宣传摇一摇 |
| `https://<局域网IP>:8443`（自签） | 取决于是否点过“继续访问”，行为因浏览器/版本而异，**不可依赖** | 仅 HTTPS 下可用性不稳定；WS 还要过证书校验 | 每台手机证书警告 + 手动继续，入口流失高 | 【建议】只用于开发自测，不作为观众入口 |
| 公网域名 HTTPS + 正式证书 | 是 | 可用（iOS 需点击授权） | 无警告 | 【建议】正式活动默认路线 |

- 【事实】证书链不被信任时，iOS Safari 提供“显示详细信息 → 访问此网站 → 确认”的临时绕过路径，但这只是逐次临时例外，不会变成系统信任（[Apple 社区讨论](https://discussions.apple.com/thread/256235137)、[Apple 102390](https://support.apple.com/zh-cn/102390)）；Chrome 的对应路径是“高级 → 继续前往（不安全）”。
- 【事实】Android 7.0 起普通 App 默认不再信任用户添加的 CA（需网络安全配置显式开启）；Chrome 等浏览器会读取用户 CA 存储，但 WebView/内置浏览器不保证（[Android 网络安全配置](https://developer.android.com/privacy-and-security/security-config)、[Android 7.0 变更](https://developer.android.com/about/versions/nougat/android-7.0)）。
- 【建议】`https://局域网IP` 与“同一 Wi-Fi 下手机访问现场服务器”的组合在演示中很诱人，但它同时叠加了证书信任、手机品牌差异、微信内置浏览器限制三重风险。**Demo 的桌面自测可用自签；给真实观众扫码时，要么用公网 HTTPS，要么只承诺按钮模式。**

## 2. 自签 HTTPS 在现场活动中的现实问题

### 2.1 警告、信任与证书规范的坑

- 【事实】iOS 手动安装的证书描述文件默认不受 SSL/TLS 信任，必须到“设置 > 通用 > 关于本机 > 证书信任设置”打开“完全信任”（[Apple 支持 102390](https://support.apple.com/zh-cn/102390)）。mkcert 可以为局域网生成证书，但手机端必须额外安装它的 `rootCA.pem`；这意味着“只给自己的测试机用”可行，“给观众用”不可行（[mkcert](https://github.com/FiloSottile/mkcert)）。
- 【事实】iOS 13+ 对 TLS 服务器证书的硬性要求包括：SAN 中要有访问用的 DNS 名（仅 CN 不再受信）、有效期 ≤825 天、RSA 密钥 ≥2048 位、使用 SHA-2 签名（[Apple 103769](https://support.apple.com/zh-cn/103769)）。用 `selfsigned` 生成只含 IP 的证书，容易在 iOS/Android 上出现主机名不匹配或信任失败；IP 地址还会随场地 DHCP 变化。
- 【事实】HTTPS 页面中的 `ws://` 会被按混合内容拦截；需要 `wss://` 且证书受信任（[W3C Mixed Content §WebSockets](https://www.w3.org/TR/mixed-content/)、[MDN Mixed Content](https://developer.mozilla.org/en-US/docs/Web/Security/Mixed_Content)）。因此只把页面改成 HTTPS 而 WS 仍走 `ws://` 会直接连不上。
- 【事实】免费/测试证书有生命周期风险：阿里云个人测试证书（免费版）有效期 90 天，并注明不保证 OCSP 稳定性、正式业务建议购买正式证书（pro 版 34 元/张、6 个月）（[阿里云 SSL 证书](https://help.aliyun.com/zh/ssl-certificate/purchase-an-individual-test-certificate)）。Let's Encrypt 虽已支持 IP 证书（2025-07 起），但仅公开 IP、且要求 6 天短周期证书，无法解决内网私有 IP（[Let's Encrypt](https://letsencrypt.org/2025/07/01/issuing-our-first-ip-address-certificate.html)）。
- 【估算】100–500 人规模活动，如果每人都要先点过证书警告/授权弹窗，哪怕只有 10% 的人失败，现场也会出现几十人同时求助——1–2 名工作人员会被立刻占满，而且失败者往往直接放弃。**自签方案省下的几百元证书费，远小于现场人力与口碑损失。**

### 2.2 替代方案对比

| 方案 | 观众首次体验 | 体感 | 依赖与限制 | 成本/周期 | 适用性 |
|---|---|---|---|---|---|
| 局域网 HTTP（现状） | 无警告，秒开 | 不可用 | 需与服务器同一可达局域网；受 AP 隔离影响 | 0 元、即时 | 【建议】断网兜底，只提供按钮 |
| 局域网自签 HTTPS（现状） | 证书警告，逐机点继续 | 不稳定 | 证书需匹配 IP/域名；wss 独立校验证书；每台设备不同 | 0 元、即时 | 仅开发自测，**不建议观众使用** |
| 局域网 + mkcert 本地 CA | 需每台手机安装并信任 CA | 可用 | 安装成本极高；Android/iOS 信任路径不同 | 证书 0 元、人力极高 | 自己的测试机队 |
| 公网隧道（Cloudflare Quick Tunnel / ngrok） | 无警告；ngrok 免费版有插页 | 可用 | 无 SLA、URL 变化、并发限制、Cloudflare Quick Tunnel 不支持 SSE；国内链路稳定性需实测 | 0–低，分钟级 | 【建议】Demo/远程联调临时用 |
| 云服务器 + 已备案域名 + 正式证书 | 无警告 | 可用 | 境内需 ICP 备案；证书续期；域名解析；需主持人鉴权 | 入门云主机约 35–100 元/月；备案 3–22 个工作日 | 【建议】正式活动首选 |
| 微信小程序 | 微信扫码即开，无浏览器证书警告 | 原生加速度 API，路径统一 | 需企业/组织主体；微信认证 300 元/次（部分主体必须）；服务器域名限 HTTPS/WSS 且需 ICP 备案；隐私声明；代码审核 1–7 个工作日 | 开发/合规成本高，周期以周计 | 适合长期产品化；Demo 不必 |
| 公众号 / 微信内 H5 | 取决于域名与内网可达性 | 仍是 H5 的 HTTPS + 手势授权 | 未解决局域网/证书问题；微信 WebView 权限与私有 IP 可达性需逐版本实测 | 低 | 不建议作为摇一摇主入口 |

- 【事实】Cloudflare Quick Tunnel 的官方限制包括：无 uptime 保证、无账号无域名可用、每次重建 URL 变化、单隧道最多 200 个在途请求、不支持 SSE，官方明确“仅用于测试和开发”（[Cloudflare 文档](https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/)）。
- 【事实】ngrok 免费端点会给使用浏览器 User-Agent 的 GET 请求展示警告插页（可升级付费或加特定请求头跳过，但观众浏览器无法加头）（[ngrok 文档](https://ngrok.com/docs/faq/browser-warning)）。
- 【事实】微信小程序网络要求：`wx.request` 等只支持 HTTPS、`wx.connectSocket` 只支持 WSS，且服务器域名需在小程序后台配置并完成 ICP 备案（[微信官方：网络](https://developers.weixin.qq.com/miniprogram/dev/framework/ability/network.html)）。小程序加速度能力为 `wx.startAccelerometer` / `wx.onAccelerometerChange`，属于需在《用户隐私保护指引》中声明的隐私接口（[微信官方 API](https://developers.weixin.qq.com/miniprogram/dev/api/device/accelerometer/wx.startAccelerometer.html)、[隐私指引](https://developers.weixin.qq.com/miniprogram/dev/framework/user-privacy/miniprogram-intro.html)）。
- 【事实】微信认证：企业主体选择微信认证方式需支付 300 元认证费（[微信官方](https://developers.weixin.qq.com/miniprogram/introduction/)）；小程序代码审核 1–7 个工作日（[微信社区答复](https://fuwu.weixin.qq.com/community/minihome/doc/000ea8a82dcb381961334f6da6b400)）。

### 2.3 【建议】两条可落地路线

- **路线 A（推荐，可摇一摇）：公网 HTTPS。** 已备案域名 + 境内云服务器 + 正式证书（或自动续期的证书）；手机连场 Wi-Fi 或用蜂窝网络均可；大屏也从同一公网地址加载，WS 走 `wss://`。大屏端与服务器建议用现场有线网络，另备 4G/5G CPE 做回程备份。**注意两点：**① 若用境内云服务器，未备案域名不能对外提供 Web 服务；管局审核最长 20 个工作日，平台口径通常 3–22 个工作日（[工信部备案办法](https://www.miit.gov.cn/gyhxxhb/jgsj/cyzcyfgs/bmgz/xxtxl/art/2024/art_84a0cfa0ebd049bbbe751dca9a008e56.html)、[阿里云备案](https://help.aliyun.com/zh/icp-filing/basic-icp-service/getting-started/quick-start-for-icp-filing-for-personal-websites)、[腾讯云备案审核](https://cloud.tencent.cn/document/product/243/19650)）；② `PUBLIC_URL` 环境变量已能让二维码使用公网地址（见 [server.js](../server.js) 的 `PUBLIC_URL` 处理），但主持人身份认证需另行补上。
  - 成本锚点【事实】：腾讯云轻量应用服务器入门型（中国内地）2 核 2G、40GB SSD、2Mbps 峰值带宽、100GB/月流量，35 元/月（[腾讯云文档](https://cloud.tencent.com/document/product/1207/118332)）。本项目延迟敏感但吞吐极小，入门型即可。
- **路线 B（保底，不承诺摇一摇）：现场自建 Wi-Fi + 局域网 HTTP。** 自带路由器/AP（用场馆访客 Wi-Fi 风险高），服务器与大屏用有线连接，手机连自建 SSID；页面只提供“按住加速 + 点按蓄力”。零外网依赖、零证书问题，代价是失去体感、需要自备网络硬件（【建议】现场至少准备一台可切换 4G/5G 的路由与一只热点作为备份）。
- 【事实】访客网络常启用的客户端隔离（Client Isolation / AP Isolation）会阻止同一 SSID 下设备互访，访客网络还可能禁止访问内网，直接切断“手机→现场服务器”；不同厂商实现和名称不同（[Cisco Meraki 文档](https://documentation.meraki.com/Wireless/Operate_and_Maintain/How_Tos/Firewall_and_Traffic_Shaping/Wireless_Client_Isolation)、[UniFi 文档](https://help.ui.com/hc/en-us/articles/18965560820247-Implementing-Network-and-Client-Isolation-in-UniFi)）。
- 【建议】活动前必须向场地方确认：能否自带 AP/路由器、访客网络是否开启客户端隔离/能否关闭、AP 间漫游、是否有 Portal 认证、是否有可用有线网口、是否可给现场服务器分配固定 IP、2.4G/5G 信道占用、场馆内手机蜂窝信号强弱、是否有人数/带宽限制。

## 3. 实时链路：延迟构成与方案取舍

### 3.1 手机→本地 Wi-Fi→服务器→大屏的延迟构成（【估算】量级）

| 环节 | 典型量级 | 说明 / 放大因素 |
|---|---|---|
| 传感器采样 → `devicemotion` 回调 | 约 16–33 ms/次（30–60Hz） | 机型与浏览器调度差异；低端 Android 可能掉频、省电模式更明显 |
| 手机端处理 + 20Hz 打包发送 | 0–50 ms，平均约 25 ms | 固定节拍带来平均 25ms 的等待；是手机端最大的可优化项，但不必为 Demo 改 |
| 手机 → 服务器（同一 Wi-Fi 局域网） | 单程约 2–15 ms；RTT 个位数到十几 ms | 空载/近 AP；拥塞、弱信号、2.4G 干扰下 p95 可到几十至数百 ms；TCP 重传放大抖动 |
| 手机 → 服务器（4G/5G） | 单程约 15–60 ms；RTT 约 30–120 ms，尾部更长 | 一篇 5G NSA 测量论文显示 4G 上行端到端均值约 35ms、p95 约 53ms，5G 中位时延约为 4G 一半（[ACM 论文](https://doi.org/10.1145/3676151.3719381)）；场馆人群拥塞时更差 |
| 服务端逻辑 + 30Hz tick 广播 | 0–33 ms，平均约 17 ms | 协议 `tickRate=30`；控制包要等下一次广播节拍 |
| 大屏渲染插值 + 显示 | 16–33 ms + 电视/投影处理延迟 | 电视“图像处理”模式可能再加 30–100ms；切游戏模式可降低（【估算】，需现场实测） |
| **合计（健康网络）** | **约 80–200 ms** | 局域网路径优于蜂窝；该量级对“摇一摇/按住加速”主观上可接受，但会有轻微跟手差 |

- 【事实】`ping`/`pong` 的 RTT 只能反映网络与服务端回包，不能包含采样与显示延迟；评估时应把 RTT 与“目视大屏响应”分开记录。
- 【建议】Demo 中用现有 5 秒心跳做基线，另在彩排时做 1 秒间隔的临时 RTT 测量并记录 p50/p95/p99（不一定要进产品）；大屏端对 `tick` 做 100–200ms 的外推/插值，让速度变化平滑，掩盖 30Hz 的离散感。协议已有 350ms 无控制包自动清零和断线 6 秒宽限，这两点是弱网体验的关键保险。

### 3.2 WebSocket / SSE / 轮询 / WebRTC DataChannel 取舍

| 方案 | 方向 | 适配本场景的点 | 主要问题 | 结论 |
|---|---|---|---|---|
| **WebSocket** | 双向 | 一条连接同时承载上行控制与下行 state/tick；协议已定；小包高频成熟；`wss://` 穿透常规 HTTPS 环境 | 基于 TCP，丢包时队头阻塞；需自己维护心跳、重连、限流 | 【建议】坚持使用 |
| SSE | 服务器→客户端单向 | 下行 tick 实现简单、自动重连 | 上行仍要 POST；HTTP/1.1 下同域（按浏览器计）最多约 6 条 SSE 连接，HTTP/2 默认约 100 条并发流才缓解；Cloudflare Quick Tunnel 不支持 SSE（[MDN](https://developer.mozilla.org/en-US/docs/Web/API/Server-sent_events/Using_server-sent_events)） | 不合适 |
| HTTP 轮询 | 双向（语义上） | 实现最简单、对代理最友好 | 20Hz 轮询 = 每台手机 20 次/秒、8 人 160 次/秒；握手与头部开销大，延迟和耗电都更高 | 仅适合低频状态兜底 |
| WebRTC DataChannel | 双向（UDP/DTLS/SCTP） | 可配置无序/不可靠模式，理论延迟最低；有拥塞控制 | 需要信令、ICE/STUN/TURN 与服务端端点，工程与排障复杂度陡增；本项目数据量极小，收益有限（[MDN RTCDataChannel](https://developer.mozilla.org/en-US/docs/Web/API/RTCDataChannel)、[web.dev](https://web.dev/articles/webrtc-datachannels)） | 不建议 Demo/MVP 引入 |

- 【事实】DataChannel 支持 `ordered: false`、`maxPacketLifeTime`/`maxRetransmits`，可在丢包时牺牲可靠性换取更低延迟（[web.dev](https://web.dev/articles/webrtc-datachannels)）。但本项目是“多人输入汇聚到单个权威服务器”的星型拓扑，WebRTC 的点对点优势用不上。
- 【建议】继续用 WebSocket；优化重点放在连接建立时间、断线重连、控制包新鲜度与主持人鉴权，而不是替换传输层。

### 3.3 现场 Wi-Fi、锁屏/切后台与扫码入口

- 【事实】页面进入隐藏/后台后，浏览器会限制 `setTimeout` 定时器、停止 `requestAnimationFrame`，移动端在锁屏/切换 App 时会暂停页面；Chrome 还有 frozen/discarded 生命周期状态（[MDN Page Visibility API](https://developer.mozilla.org/en-US/docs/Web/API/Page_Visibility_API)、[Chrome Page Lifecycle API](https://developer.chrome.com/docs/web-platform/page-lifecycle-api)）。依赖 `setInterval` 的 20Hz 控制包在后台不可靠。
- 【估算/经验】页面从后台恢复后需要重新发控制包并重置能量；若用户锁屏后直接切回，传感器监听是否仍然有效取决于浏览器/系统，iOS 上重新加载页面会再次走手势授权（【建议】按“可能断开”设计，用 `visibilitychange` 释放按钮并提示恢复）。
- 【建议】比赛开始时尝试 `navigator.wakeLock.request('screen')` 防止自动锁屏：Safari 16.4+ 支持（iOS 18.4 起完整，部分版本行为受限），可用 `if ('wakeLock' in navigator)` 特性检测，失败不影响主流程（[caniuse WakeLock](https://caniuse.com/mdn-api_wakelock)、[MDN Screen Wake Lock](https://developer.mozilla.org/en-US/docs/Web/API/Screen_Wake_Lock_API)）。仍要提示“比赛期间不要切走/锁屏”。
- 【事实】高密 Wi-Fi 需要做容量规划（AP 数量、单射频并发终端数、信道、限速），2.4GHz 比 5GHz/6GHz 更容易拥塞；厂商文档给出的单 AP 并发能力远低于“来多少人就连多少人”（[华为酒店场景容量设计](https://support.huawei.com/enterprise/zh/doc/EDOC1100418907)、[华为 Wi-Fi 7 高密白皮书](https://e.huawei.com/cn/documents/products/enterprise-network/77eda357340f43fa99f7a71d185e7725)）。本项目**单局**只有 8 人 + 1 大屏，持续带宽不是问题；风险在上百人同时扫码加载静态资源造成瞬时 HTTP/DNS 峰值。
- 【事实】微信生态对私有 IP/局域网的支持有额外边界：微信开放社区有答复称小程序“只能请求局域网内的接口”、无法在无外网 Wi-Fi 下打开局域网页面（[微信开放社区](https://fuwu.weixin.qq.com/community/develop/doc/00026c62374ff0f68992f1ddb6bc00)）；微信内置浏览器打开 `http://192.168.x.x` 的兼容性在社区中也有失败反馈。**本次未找到微信官方对普通 H5 私有 IP 的完整规则，必须用目标微信版本实测。**
- 【建议】二维码旁写明“建议用系统相机或浏览器扫码；微信内打不开时，复制链接到系统浏览器”。现场准备 2–3 台测试手机、备用热点、离线版大屏素材（字体/图片全本地化已满足）；主持人有降级话术：体感不可用→按钮模式，网络异常→切备用链路或展示静态结果。

## 4. 生产化成本项与粗略估算

> 本章除标注【事实】的价格锚点外，均为【估算】。人天单价只用于校准数量级，不代表任何供应商报价；不同城市、团队资历、活动规模差异很大。

### 4.1 可引用的价格/周期锚点

- 【事实】工信部电子五所 2025-11 人力外协招标最高限价（广州）：前端/后端工程师初级 900、中级 1100、高级 1300 元/人天；UI 设计 800/1000/1200；测试工程师 800/1000/1200（[中国政府采购网](https://www.ccgp.gov.cn/cggg/zygg/gkzb/202511/t20251120_25736150.htm)）。
- 【事实】2026 年某职业技能大赛服务采购清单：技术工程师驻场 800 元/人天（含劳务、差旅、住宿）、高级工程师 1500 元/人天、现场设备安装调试 800 元/人天（[采购公告](https://www.beiec.com/cms/default/webfile/3ywgg3/20260913/1283889551667888128.html)）；2026 年某平台开发服务中标公示：工程师 945、UI 830、架构师 1090 元/人天（[中标公示](https://www.anfangzhaobiao.com/news-ee1640e392f6dcda292b142131314180/)）。
- 【事实/仅作样本】猪八戒问答页转述的市场报价：摇一摇单功能约 166 元/天、年会套餐约 688 元/天、现场技术支持约 2000 元/天（[来源](https://kf.zx.zbj.com/wenda/53778.html)）。这是低可信度的聚合营销信息，只用于说明“标准 SaaS 比定制开发便宜，但玩法/视觉/数据可控性弱”，不作预算依据。
- 【事实】云资源：腾讯云轻量入门型（内地）2 核 2G/2Mbps/100GB 流量 35 元/月（[腾讯云](https://cloud.tencent.com/document/product/1207/118332)）；阿里云个人测试证书免费版 90 天、pro 34 元/6 个月（[阿里云](https://help.aliyun.com/zh/ssl-certificate/purchase-an-individual-test-certificate)）；域名注册与续费按注册商（通常几十元/年级别，【估算】）；ICP 备案本身不收费，但周期最长 20 个工作日（[工信部](https://www.miit.gov.cn/gyhxxhb/jgsj/cyzcyfgs/bmgz/xxtxl/art/2024/art_84a0cfa0ebd049bbbe751dca9a008e56.html)）。

### 4.2 成本项清单

| 类别 | 具体项 | 说明 |
|---|---|---|
| 人力 | 前端（大屏 Canvas 动效 + 手机 H5 兼容）、后端（WS/状态机/部署）、视觉/动效、测试、PM/主持流程、现场执行 | 开发参考 900–1300 元/人天；UI/测试 800–1200 元/人天 |
| 上线补齐 | 主持人鉴权、Origin 校验、房间/管理后台（如需要）、域名与 HTTPS 部署、监控告警、隐私与数据说明 | 当前 `screen:hello` 无鉴权，公开托管前必须补 |
| 基础设施 | 域名、云服务器、SSL 证书、对象存储/CDN（可选）、日志 | 单场 8 人规模下服务器约 35–100 元/月；估算首年 500–1500 元 |
| 合规与周期 | ICP 备案、微信认证（如走小程序）、隐私声明、代码审核 | 备案 3–22 个工作日；小程序认证 300 元/次 + 代码审核 1–7 个工作日 |
| 现场网络 | 自建 AP/4G CPE、路由/交换机、备用 SIM、UPS、备用笔记本/手机、线材 | 【估算】数百至数千元/场，取决于是否租用与场地条件 |
| 内容与视觉 | 品牌化视觉、舞台素材、音效、文案、二维码海报、主持提词 | 【估算】1–8 人天；外部设计/版权素材另计 |
| 测试与彩排 | iOS/Android/微信多机型矩阵、场馆网络压测、2–3 轮全流程彩排 | 【估算】2–6 人天 + 场地档期 |
| 风险准备金 | 备用链路、备用服务器/离线包、现场加时、不可预见 | 【估算】总预算的 10%–20% |

### 4.3 三阶段估算（【估算】，保守区间）

| 阶段 | 范围 | 人力（人天） | 现金成本（元） | 关键前提/交付 |
|---|---|---|---|---|
| Demo（当前） | 8 赛道大屏 + 手机控制器；局域网 HTTP/自签 HTTPS；按钮 + 摇一摇 | 约 3–8（含并行开发） | ≈0（用现有电脑/网络） | 流程能跑通；**不能**视为可直接上活动现场 |
| 可上线 MVP（单场/内部试点） | 修复真机授权/重连/后台行为；公网 HTTPS 部署；主持人鉴权；多机型真机测试；基础运维文档；1 次彩排 | 6–14 | 约 800–3000（服务器/域名/证书/4G 备份设备，不含人力）；内部人力按 900–1300 元/人天折合约 0.5–1.8 万元 | 有已备案域名可直接用；否则先留 3–22 个工作日备案。验收指标见第 5 节 |
| 正式活动保障（对外商业活动） | MVP 基础上：多场次/多房间（如需要）、主持端管理、监控告警、品牌视觉/音效定制、现场 2–3 人驻场 1–3 天、双链路与备份机 | 12–25（开发/测试/设计）+ 现场 2–8 | 约 3–10 万（含人力、现场、设备与基础设施；不含 LED 大屏/舞台/灯光/奖品/差旅） | 建议至少提前 4 周启动；涉及 ICP、微信小程序认证与审核时再提前 2–4 周 |

- 【估算】上表是“自研/小团队”口径的规划区间。若现成 SaaS 的玩法与视觉可接受，单场几百到几千元即可（见 4.1 样本），差别在定制能力、数据归属与现场可控性。
- 【建议】控制成本的关键不是省服务器，而是：① 提前锁定域名/备案/证书（时间风险最大）；② 明确只支持 2–4 类浏览器（iOS Safari、Android Chrome、微信 + 1 个国产内置浏览器）并提供按钮兜底；③ 非必要不做微信小程序；④ 现场自备网络与蜂窝备份，不赌场馆 Wi-Fi。

## 5. 结论：决定难度与成本的风险 + Demo 阶段优先验证项

### 5.1 风险清单（按对“难度/成本可控性”的影响排序）

| 风险 | 可能性 | 影响 | 为什么会决定成本 | 应对 |
|---|---|---|---|---|
| iOS 授权被拒/不弹窗（尤其是各类 App 内置 WebView） | 高 | 摇一摇失效 | 核心玩法是否成立的先决条件；恢复要清站点数据（丢 `clientId`） | 显眼授权入口 + 按钮/点按蓄力主兜底；把拒绝恢复写进现场 FAQ；真机演练 |
| 场馆网络（AP 隔离、Portal、拥塞、不可用） | 高 | 连不上/延迟飙升 | 决定是“局域网即可”还是“必须公网+备案+现场自建网络” | 提前踏勘并书面确认；自带 AP 与 4G/5G 备份；局域网只作为兜底 |
| 域名/ICP/证书周期与续期 | 中高 | 无法按期上线或活动中证书过期 | 备案 3–22 个工作日；免费证书 90 天，易在活动当天过期 | 至少提前 3–4 周启动；自动续期 + 到期监控；优先正式证书 |
| 自签证书/证书警告造成的入口流失 | 高（若作为观众入口） | 大量用户进不来 | 现场人力与服务口碑成本远高于证书费 | 观众入口不用自签/私网 URL；用系统相机扫码；实测微信 |
| 主持人接口无鉴权（公开部署时） | 中 | 任何人可重置/开始比赛、扰乱现场 | 上线后可能被扫到或被恶意利用；修复成本低但漏做代价高 | 上线前增加主持人令牌/管理端鉴权、WS Origin 校验、速率限制 |
| 锁屏/切后台/网络切换产生幽灵加速或掉线 | 中 | 体验与公平性投诉 | 需要生命周期处理 + 真机验证，常被 Demo 忽略 | `visibilitychange` 即释放；依赖服务端 350ms 清零与 6 秒宽限；可选 Wake Lock；彩排覆盖 |
| Android 机型/浏览器碎片化与传感器权限差异 | 中 | 部分用户摇不动 | 兼容测试与提示 UI 成本，但可用按钮兜底 | 特性检测 + 无事件超时提示；覆盖华为/小米等；不迷信 `requestPermission` |
| 大屏/投影显示延迟与现场 AV | 中 | 操作“不跟手” | 属于场地设备，软件无法消除 | 提前接大屏实测、切游戏模式；玩法上避免依赖精确时机 |
| 摇动识别误触发/不同手机灵敏度差异 | 中 | 公平性争议、刷能量 | 需要真机调参与长时间试玩 | 阈值/滞回/冷却可调；记录样本回放；用按钮模式作为基线 |

### 5.2 【建议】Demo 阶段最值得先验证的 5 个假设

1. **H1 授权假设**：公网 HTTPS 下，目标人群点击“开启体感”后授权成功率 ≥90%，且 3 秒内收到 `devicemotion`。验证：≥10 台真机（iPhone + 华为/小米/OPPO/vivo 等），分别测系统相机打开 Safari/Chrome、微信内打开；记录授权结果、首事件时延、拒绝后的恢复步骤。不达标则摇一摇只能算加分彩蛋。
2. **H2 网络假设**：目标网络下 8 人 + 1 大屏持续 20Hz 上行/30Hz 下行，控制包到服务器的 p95 ≤200ms，WebSocket 重连 <2 秒且 6 秒宽限内不掉赛道。验证：现场或模拟拥塞的 Wi-Fi + 4G/5G 热点各测一轮；若用 Quick Tunnel/自签则同时测其稳定性与警告流程。
3. **H3 手感与公平假设**：正常快速摇动时能量能稳定在约 0.5–0.9、停摇约 1 秒明显回落；纯按钮、纯点按蓄力都能完赛；不存在“不会摇就完全没法玩”或明显的误触发刷能量。验证：8 人真机打 30 秒 80 米赛制至少 3 轮，记录三种操作的名次与能量曲线，再调阈值/增益/衰减。
4. **H4 生命周期假设**：比赛中锁屏、切后台、切换 App、接听电话、Wi-Fi/蜂窝切换后，不出现持续幽灵加速；回到前台能按现有协议在宽限内恢复，超时后能正常重新加入下一轮。验证：iOS 与 Android 各 3 台，比赛中主动锁屏 2–8 秒、切后台 5–15 秒、开飞行模式 5 秒后恢复，检查服务端状态和大屏显示。
5. **H5 入口转化假设**：从扫码到“加入赛场”≤3 次点击、≤10 秒完成，且无证书警告；系统相机与微信扫一扫两种入口都能打开（或微信内能明确引导到浏览器）。验证：5–10 名未接触过项目的同事做无引导测试（把公网测试地址做成二维码），观察卡点并计时。

- 【优先级】H1 + H5 决定“用户能不能玩到”，H2 决定“现场稳不稳”，H3 + H4 决定“投诉多不多”。如果排期只够先做一件事：先用**公网 HTTPS + 真机**把 H1/H5 跑通，同时产品上保留按钮与点按蓄力兜底。
- 【不建议现在做】微信小程序化（周期与认证成本高，且仍绕不开备案/HTTPS）、WebRTC、自研 CA 下发方案。等单场活动的留存与需求被验证后再评估。

## 附：本笔记引用的主要来源

- MDN：[Secure Contexts](https://developer.mozilla.org/en-US/docs/Web/Security/Secure_Contexts)、[DeviceMotionEvent](https://developer.mozilla.org/en-US/docs/Web/API/DeviceMotionEvent)、[requestPermission()](https://developer.mozilla.org/en-US/docs/Web/API/DeviceMotionEvent/requestPermission_static)、[Detecting device orientation](https://developer.mozilla.org/en-US/docs/Web/API/Device_orientation_events/Detecting_device_orientation)、[Page Visibility API](https://developer.mozilla.org/en-US/docs/Web/API/Page_Visibility_API)、[Mixed Content](https://developer.mozilla.org/en-US/docs/Web/Security/Mixed_Content)、[Using server-sent events](https://developer.mozilla.org/en-US/docs/Web/API/Server-sent_events/Using_server-sent_events)、[RTCDataChannel](https://developer.mozilla.org/en-US/docs/Web/API/RTCDataChannel)。
- 规范：[W3C Device Orientation and Motion](https://w3c.github.io/deviceorientation/)、[W3C Mixed Content](https://www.w3.org/TR/mixed-content/)。
- Apple / WebKit：[Safari 13 Release Notes](https://developer.apple.com/documentation/safari-release-notes/safari-13-release-notes)、[信任手动安装的证书描述文件（102390）](https://support.apple.com/zh-cn/102390)、[iOS 13 受信任证书要求（103769）](https://support.apple.com/zh-cn/103769)、[WebKit bug 203287](https://bugs.webkit.org/show_bug.cgi?id=203287)、[Apple 开发者论坛 Device Motion in WKWebView](https://developer.apple.com/forums/thread/125490)、[栈溢出：拒绝后重新请求权限](https://stackoverflow.com/questions/58084703/ios-13-deviceorientationevent-requestpermission-how-to-force-device-to-ask-agai)。
- Google/Chromium：[Chrome 站点权限（Android）](https://support.google.com/chrome/answer/114662)、[DefaultSensorsSetting](https://chromeenterprise.google/intl/en_au/policies/default-sensors-setting/)、[Chromium issue 568009418](https://issues.chromium.org/issues/568009418)、[Page Lifecycle API](https://developer.chrome.com/docs/web-platform/page-lifecycle-api)、[Android 网络安全配置](https://developer.android.com/privacy-and-security/security-config)、[Android 7.0 信任 CA 变更](https://developer.android.com/about/versions/nougat/android-7.0)。
- 网络与证书：[Cloudflare Quick Tunnels](https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/)、[ngrok Browser Warning](https://ngrok.com/docs/faq/browser-warning)、[mkcert](https://github.com/FiloSottile/mkcert)、[Let's Encrypt IP 证书](https://letsencrypt.org/2025/07/01/issuing-our-first-ip-address-certificate.html)、[Meraki Wireless Client Isolation](https://documentation.meraki.com/Wireless/Operate_and_Maintain/How_Tos/Firewall_and_Traffic_Shaping/Wireless_Client_Isolation)、[UniFi 客户端隔离](https://help.ui.com/hc/en-us/articles/18965560820247-Implementing-Network-and-Client-Isolation-in-UniFi)、[华为酒店场景容量设计](https://support.huawei.com/enterprise/zh/doc/EDOC1100418907)、[caniuse WakeLock](https://caniuse.com/mdn-api_wakelock)。
- 微信：[小程序网络要求](https://developers.weixin.qq.com/miniprogram/dev/framework/ability/network.html)、[小程序接入指南（认证费）](https://developers.weixin.qq.com/miniprogram/introduction/)、[wx.startAccelerometer](https://developers.weixin.qq.com/miniprogram/dev/api/device/accelerometer/wx.startAccelerometer.html)、[隐私保护指引](https://developers.weixin.qq.com/miniprogram/dev/framework/user-privacy/miniprogram-intro.html)、[代码审核时长社区答复](https://fuwu.weixin.qq.com/community/minihome/doc/000ea8a82dcb381961334f6da6b400)、[局域网页面社区讨论](https://fuwu.weixin.qq.com/community/develop/doc/00026c62374ff0f68992f1ddb6bc00)。
- 合规与成本：[工信部《非经营性互联网信息服务备案管理办法》](https://www.miit.gov.cn/gyhxxhb/jgsj/cyzcyfgs/bmgz/xxtxl/art/2024/art_84a0cfa0ebd049bbbe751dca9a008e56.html)、[阿里云备案耗时](https://help.aliyun.com/zh/icp-filing/basic-icp-service/getting-started/quick-start-for-icp-filing-for-personal-websites)、[腾讯云备案审核](https://cloud.tencent.cn/document/product/243/19650)、[腾讯云轻量入门型价格](https://cloud.tencent.com/document/product/1207/118332)、[阿里云 SSL 个人测试证书](https://help.aliyun.com/zh/ssl-certificate/purchase-an-individual-test-certificate)、[工信部电子五所人力外协招标](https://www.ccgp.gov.cn/cggg/zygg/gkzb/202511/t20251120_25736150.htm)、[2026 技能大赛服务采购](https://www.beiec.com/cms/default/webfile/3ywgg3/20260913/1283889551667888128.html)、[2026 开发服务中标公示](https://www.anfangzhaobiao.com/news-ee1640e392f6dcda292b142131314180/)、[猪八戒摇一摇报价问答（低可信样本）](https://kf.zx.zbj.com/wenda/53778.html)。
- 延迟测量参考：[Uplink End-to-End Latency Characterization of a 5G NSA Access Network (ACM)](https://doi.org/10.1145/3676151.3719381)。
- 项目内代码核对：[server.js](../server.js)（`screen:hello` → `client.role = 'screen'`，随后可直接处理 `host:start`/`host:reset`；`PUBLIC_URL` 可覆盖二维码地址）、[docs/protocol.md](protocol.md)。

---
name: mobile-miniapp-audit
description: APK/IPA/小程序解包、密钥与内网API提取、组件与WebView审计、证书固定抓包路线
---

# 移动端与小程序静态审计（APK / IPA / wxapkg）

## 适用边界
- 适用：拿到 APK、IPA、微信小程序 wxapkg（或 PC 端缓存包），需要做静态审计、硬编码密钥与内网 API 提取、导出组件 / WebView / DeepLink 审计，并给出证书固定与动态抓包路线。
- 不适用：纯 H5/JS 前端接口挖掘 → 交 `web-js-api-mining`；原生 so/JNI 深层逆向、加壳脱壳 → 交 `re-android-apk-jni`；只有运行时内存 dump 才成立的结论，单独立项，不混入静态结论。
- 前提：样本在授权测试范围内；开工先记录 `sha256sum`、包名、版本号、签名证书指纹。

## 核心原理
- 三条解包路径：APK = zip → dex → jadx/apktool；IPA = zip → `Payload/*.app` → Mach-O → class-dump/otool；wxapkg = 自定义二进制头 → 解密（如加密）→ JS 工程。
- 证据链：入口（Manifest / Info.plist / app.json）→ 可达组件 → 数据流 → 后端 API → 用真实请求验证。静态命中只是线索，服务端接受才算数。
- 组件暴露判据：`exported=true` 且无 signature 级权限、且组件内有敏感操作（读文件、发 Intent、写数据）才是风险点。

## 判据表：样本识别与解包

| 目标 | 命令 | 产出 / 判据 |
| --- | --- | --- |
| 指纹 | `sha256sum app.apk`；`apksigner verify --print-certs app.apk` | 哈希、签名证书、v1/v2/v3 方案 |
| APK 元信息 | `aapt2 dump badging app.apk` | 包名、versionCode、sdk 范围、权限清单 |
| APK 反编译 | `apktool d -f app.apk -o out`；`jadx -d jadx_out app.apk` | 资源、smali、可读 Java 伪码 |
| Manifest | `aapt2 dump xmltree app.apk --file AndroidManifest.xml` | 合并后的真实 exported / intent-filter |
| IPA | `unzip -o app.ipa -d ipa`；`plutil -p ipa/Payload/*.app/Info.plist` | URL Scheme、ATS、扩展点 |
| IPA 权限 | `codesign -d --entitlements :- ipa/Payload/*.app` | associated-domains、keychain-access-groups |
| wxapkg | `unveilr app.wxapkg -o wx_out` 或 `node wuWxapkg.js app.wxapkg` | app.json、pages、app.js、分包 |
| 加壳判定 | `jadx` 只见壳类、`strings` 见加固 SDK 名 | 标记 `open_proof_gap`，转 `re-android-apk-jni` |

## 判据表：密钥与内网 API 提取

| 面 | 检索式 | 命中后判定 |
| --- | --- | --- |
| 通用密钥 | `grep -RInE '(api[_-]?key\|secret\|token\|password\|passwd)\s*[:=]' out jadx_out` | 看赋值是否为真实常量，是否被服务端接受 |
| 云厂商/第三方 | `grep -RInE 'AKIA[0-9A-Z]{16}\|AIza[0-9A-Za-z_-]{35}\|sk-[A-Za-z0-9]{20,}' .` | 区分公开客户端配置与真正凭证 |
| 私钥/证书 | `grep -RIl 'BEGIN .*PRIVATE KEY' .` | 私钥可用性用 `openssl rsa -check` 验证 |
| 数据库串 | `grep -RInE 'jdbc:\|mysql://\|postgres://\|mongodb(\+srv)?://' .` | 记录主机、库名、口令是否可用 |
| 内网地址 | `grep -RInE '(10\|172\.(1[6-9]\|2[0-9]\|3[01])\|192\.168)\.[0-9]+\.[0-9]+' out jadx_out` | 需 DNS/网络可达性验证，不直接定性 |
| 原生库字符串 | `strings lib/arm64-v8a/*.so \| grep -E 'https?://\|/api/'` | 去重后并入 API 清单 |
| 小程序接口 | `grep -RInE 'wx\.request\|https?://' wx_out` | 核对 request 合法域名白名单与云环境 ID |

API 清单字段：`method`、`host`、`path`、`auth 头/签名算法`、`来源文件:行`、`验证状态`。

## 判据表：导出组件 / WebView / DeepLink

| 端 | 检查项 | 命令 / 判据 |
| --- | --- | --- |
| Android Activity | exported、intent-filter、是否校验调用方 | `adb shell am start -n pkg/.Act --es k v` |
| Android Service | exported、bind 权限 | `adb shell am startservice -n pkg/.Svc` |
| Receiver | exported、广播是否可伪造 | `adb shell am broadcast -a <action> --es k v` |
| Provider | exported、`grantUriPermissions`、路径校验 | `adb shell content query --uri content://<auth>/<path>` |
| DeepLink | scheme/host/path 匹配、参数是否被信任 | `adb shell am start -a android.intent.action.VIEW -d "scheme://host/path?x=1"` |
| WebView | `addJavascriptInterface`、`setJavaScriptEnabled`、`shouldOverrideUrlLoading`、`loadUrl` 入参来源 | 远程页面能否触达 bridge；仅本地加载不构成风险 |
| iOS Scheme | `CFBundleURLSchemes`、参数是否驱动状态变更 | `xcrun simctl openurl booted scheme://host/path` |
| Universal Link | associated-domains、AASA 内容、路径授权 | 缺失或过宽才记为待验证 |
| 小程序 | 页面参数、`web-view` 组件域名、`getStorageSync` 敏感数据 | 参数是否直接拼进请求或跳转 |

## 证书固定与动态抓包路线
1. 基线：`mitmproxy -p 8080`，设备代理指向测试机；Android 模拟器可 `adb reverse tcp:8080 tcp:8080` 后设 `http_proxy=127.0.0.1:8080`。
2. 装 CA：Android 7+ 用户证书不被应用信任，需系统证书目录或 Magisk 模块；iOS 安装描述文件后在「证书信任设置」启用。
3. 握手失败 → 定位固定类型：`network_security_config` 的 pin-set、OkHttp `CertificatePinner`、自定义 `TrustManager`、iOS `SecTrustEvaluate`/TrustKit。
4. 动态绕过：`objection -g <pkg> explore` → `android sslpinning disable`；或 `frida -U -f <pkg> -l pinning.js`。
5. 仍失败 → 重打包路线：改 `network_security_config`/smali 后 `apksigner sign --ks <keystore>`；iOS 需重签并安装。
6. 记录：代理日志、TLS 握手错误原文、最终是否拿到明文请求；只拿到加密流量记 `open_proof_gap`。

## 标准作业顺序
1. 保全：复制样本到隔离目录，`sha256sum` 入库，原件只读。
2. 解包：APK 走 apktool+jadx，IPA 走 unzip+plutil，小程序走 unveilr；失败先判是否加壳/加密。
3. 入口：读合并后的 Manifest / Info.plist / app.json，列组件、权限、域名白名单。
4. 扫描：密钥正则、内网地址、URL、`sourceMappingURL`，产出候选清单。
5. 审计：组件暴露、WebView bridge、DeepLink 参数流，逐项标风险与判据。
6. 验证：adb/模拟器拉起组件，真实请求验证密钥与 API，抓包补齐动态证据。
7. 归档：每条结论三态标注，证据文件按 `sha256/命令/输出` 命名。

## 判据表：APK 组件深度检查

| 检查项 | 代码/配置特征 | 风险判据 |
| --- | --- | --- |
| exported 显式 | `android:exported="true"` | 有敏感动作且无 permission 才成立 |
| intent-filter 隐式 | 含 `<intent-filter>` 且未设 exported | targetSdk 31+ 必须显式声明 |
| Provider 路径 | `android:grantUriPermissions`、`openFile` 未校验路径 | 可读任意文件或目录穿越 |
| Receiver 动态注册 | `registerReceiver(..., RECEIVER_EXPORTED)` | 任意应用可发送伪造广播 |
| 别名 Activity | `activity-alias` 指向内部页面 | 别名的 exported 独立生效 |
| 权限保护 | `android:permission` 为 normal/dangerous 级 | 任意应用可申请，等同未保护 |
| 任务亲和 | `taskAffinity` + `singleTask` | 可被外部应用劫持任务栈 |
| 输入校验 | extras 直接进 `Intent`/`loadUrl`/文件路径 | 外部可控参数导致越权 |

## 判据表：iOS 专项

| 检查项 | 位置 | 判据 |
| --- | --- | --- |
| ATS 例外 | Info.plist `NSAppTransportSecurity` | `NSAllowsArbitraryLoads=true` 仅说明可走明文，需可达内容 |
| URL Scheme | `CFBundleURLTypes` | 参数驱动状态变更且无来源校验 |
| Universal Links | `com.apple.developer.associated-domains` | 域名归属与 AASA 路径覆盖范围 |
| Keychain 组 | entitlements `keychain-access-groups` | 共享组过宽，其他应用可读 |
| 剪贴板/备份 | `UIPasteboard`、`NSUserDefaults`、备份排除标记 | 敏感数据跨账号/恢复残留 |
| 第三方 SDK | `otool -L`、`strings` 中的 SDK 名 | 采集范围与初始化参数是否超预期 |
| 越狱检测 | `fileExists("/Applications/Cydia.app")` 类判断 | 仅说明存在检测逻辑，不算漏洞 |

## 判据表：小程序专项

| 检查项 | 位置 | 判据 |
| --- | --- | --- |
| 页面路由 | `app.json` 的 `pages`、`subpackages` | 未授权页面是否仅靠前端隐藏 |
| 请求封装 | `app.js` / `utils/request.js` 的 baseURL 与签名 | 签名密钥硬编码在端上即可伪造 |
| 域名白名单 | `request` 合法域名配置 | 与真实后端不一致时提示测试环境泄露 |
| 云开发 | `wx.cloud.init` 的 `env`、云函数名 | 云函数未鉴权可直接调用 |
| 本地存储 | `getStorageSync`/`setStorageSync` 的 key | 令牌、手机号等敏感字段明文落盘 |
| web-view | `<web-view src>` 与业务域名 | 外链可控且能调用 JSSDK |
| 源码映射 | `.js.map` 与 `sourceMappingURL` | 可还原源码，属信息泄露加固项 |
| 反编译失败 | 包体加密、`--openssl-legacy-provider` 报错 | 换工具或降级 Node 版本再试，仍失败记缺口 |

## 判据表：加固与反调试

| 现象 | 判定 | 处置 |
| --- | --- | --- |
| jadx 只见壳类、Application 被替换 | 整体加壳 | 标记缺口，转 `re-android-apk-jni` |
| `lib/` 下多个陌生 so 且体积异常 | 原生壳/安全 SDK | strings 提取后再判断 |
| ptrace/`TracerPid` 检查、frida 端口探测 | 反调试 | 动态阶段再处理，静态只记录 |
| 模拟器检测、root 检测 | 环境对抗 | 真机或改机测试，记录检测点 |
| 证书固定 + 完整性校验 | 动态抓包受阻 | 按固定路线逐级尝试并留证 |

## 密钥有效性验证表

| 类型 | 验证命令 | 有效判据 |
| --- | --- | --- |
| 云 AK/SK | `aws sts get-caller-identity --endpoint-url <endpoint>` | 返回身份且权限可读非公开资源 |
| 对象存储凭据 | `aws s3api list-buckets` 或 list-objects | 列出真实桶/对象 |
| 数据库口令 | `mysql -h <host> -u <user> -p` 或 `psql` | 登录成功并可读库表 |
| 第三方 API Key | 用该 Key 调一次只读接口 | 返回业务数据而非 401 |
| 私钥 | `openssl rsa -in key.pem -check`；`ssh-keygen -y -f key` | 可导出公钥并登录目标 |
| 签名密钥 | 按端上算法重算签名，服务端接受 | 可伪造合法请求 |

## 工具与 KB 查表时机
- 开工前：`kb_search("android exported component content provider")`、`kb_search("wxapkg unpack")`、`kb_search("ssl pinning bypass frida")`。
- 命中条目后 `kb_show(id)` 取完整命令模板与版本注意事项。
- 路由：遇 so/JNI/加壳 → `load_skill("re-android-apk-jni")`；拿到小程序 JS 或 H5 资源 → `load_skill("web-js-api-mining")`；动态抓包/SSL pinning 受阻 → `load_skill("re-patch-hook-bypass")` 并配合 `kb_search("frida ssl pinning bypass")`。
- 已有明确命令时直接执行，不为查表而查表。

## 领域自然分裂点
- `subagent_spawn(board_scope="new", ...)`：解包后出现两个以上互不依赖的子系统（原生 so 加固、独立小程序包/分包、独立 WebView H5 域），或静态审计与长时间动态抓包需并行推进。绑定 `skills=["mobile-miniapp-audit", "web-js-api-mining", "re-android-apk-jni"]`。
- `subagent_fork`：同一端点密钥「有效」与「已失效」两条互斥假设；同一固定点「frida 绕过」与「重打包绕过」两条路线；同一导出组件「可越权」与「仅内部调用」两种解读。绑定 `skills=["mobile-miniapp-audit"]`。
- 分裂后父节点只汇总：样本哈希、解包产物路径、每条结论的三态与证据文件。

## 三态验收标准
- `confirmed`：硬编码密钥用真实请求验证有效并展示权限范围；导出组件用 adb 命令实测拉起并产生越权读写；WebView bridge 在可控页面实测可调用；提取的 API 用两账号差异响应证明越权或未授权数据。
- `ruled_out`：写明具体阻断点——合并后 Manifest 中 `exported=false` 或有 signature 权限、服务端 401/403 响应原文、固定生效导致握手失败且无可行绕过路径（附证书链错误）。
- `open_proof_gap`：缺设备/root/真实账号、加壳无法脱、服务端 WAF 拦截、代理被封 → 保留复现步骤、已执行命令与缺口说明，不静默丢弃。

## 常见误报排除
- grep 到 `password` 只是字段名或占位符 → 看赋值与是否被服务端接受。
- 客户端公共配置（如 client key）本就公开 → 需验证其可访问的后端资源，不能直接当密钥泄露。
- `exported=true` 但组件无敏感操作、无权限提升 → 非漏洞。
- debug 签名证书只说明构建配置问题 → 需结合其他利用面。
- 小程序 `appid` 公开不是密钥；云开发环境 ID 单独出现也不构成泄露。
- strings 中的内网域名不等于外部可达 → 需 DNS 与网络实测。

## 验证与完成清单
- [ ] 记录样本 sha256、包名、版本、证书指纹与解包命令
- [ ] 密钥表：位置、类型、权限范围、真实请求验证结果
- [ ] API 清单去重，标注鉴权方式与来源行
- [ ] 导出组件逐项 adb/模拟器实测，附命令与返回
- [ ] WebView / DeepLink 验证远程可达性
- [ ] 抓包结果或 pinning 缺口记录（握手错误原文）
- [ ] 每条结论三态标注，证据文件归档

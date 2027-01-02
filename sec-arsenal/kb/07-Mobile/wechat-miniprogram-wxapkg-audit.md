---
id: wechat-miniprogram-wxapkg-audit
title: "微信小程序 wxapkg 解包与审计：WeChat miniprogram, AppID/AppSecret, uni-app/Taro"
category: 07-Mobile
subcategory: miniprogram-audit
granularity: checklist
summary: "微信/支付宝/uni-app/Taro 小程序包位置、wxapkg 明文与 PC/Mac 加密特征、解包文件地图、AppID/AppSecret/签名算法/敏感 API 提取与 PC/移动端抓包边界"
prerequisites:
  - "持有授权测试的本地 .wxapkg 或可只读提取的测试 PC/设备缓存，先记录 SHA-256 与来源版本"
  - "PC 加密包需要合法 18 位 AppID；AppID 可用于该格式解密，AppSecret 不参与 wxapkg 解密"
  - "移动端抓包使用自有测试机与代理 CA；遇到证书固定时先验证是否可解密，再决定是否在授权测试进程内 hook"
reliability: medium
tags: [wxapkg, wechat, miniprogram, appid, appsecret, signing, uni-app, taro, cloud-function, alipay, ssl-pinning, traffic-capture]
sources:
  - "hack-skills/skills/android-pentesting-tricks/SKILL.md"
  - "hack-skills/skills/mobile-ssl-pinning-bypass/SKILL.md"
  - "strix/strix/skills/vulnerabilities/information_disclosure.md"
  - "cloudflare-security-audit/skills/security-audit/CLIENT-SIDE.md"
---

## 精确特征 / 触发判据（版本差异矩阵、结构体偏移表、常量魔数、识别特征或前提条件）

小程序审计的主线是：**产物来源 → 包格式/加密 → 解包文件地图 → 前端敏感信息 → 运行时接口**。`.wxapkg` 是二进制编译包，不是原始工程；版本不同，包位置、文件组织和加密方式都会变化。

**1. 微信/支付宝/uni-app/Taro 的包位置与构建产物**

| 来源 | 位置 / 产物 | 精确判据与备注 |
|---|---|---|
| 微信 PC（3.x 常见） | `%USERPROFILE%\Documents\WeChat Files\Applet\<AppID>\<version>\*.wxapkg` | 路径通常含 `wx` 开头的 AppID；小程序主包与分包可能分散在同版本目录；`WeChat Files` 也可能被用户改到其他盘 |
| 微信 PC 运行时 | `%APPDATA%\Tencent\WeChat\XPlugin\Plugins\WMPFRuntime\<version>\` | 这里常见框架/运行时资源，文件可能以 `WA` 开头（框架包）；不要把它当业务主包全部来源 |
| 微信 PC（4.x 候选） | `%USERPROFILE%\Documents\xwechat_files\` 等迁移后的数据目录 | 4.x 起数据根目录可能迁移；以递归枚举 `*.wxapkg` 的实测路径为准，不把候选目录当保证存在 |
| 微信 Android | `/data/data/com.tencent.mm/MicroMsg/<user-hash>/appbrand/pkg/*.wxapkg` | 需要 root/测试模拟器；`<user-hash>` 为账号目录，路径在 `/data/user/0/com.tencent.mm/...` 可能等价；先 `find` 再取包 |
| 微信 iOS | 应用沙盒内 `.../Documents/.../appbrand/pkg/*.wxapkg` 或对应 `appbrand/pkg` 目录 | 普通设备不可直接读；越狱、备份或调试环境提取；沙盒 UUID/账号 hash 随安装变化，不能硬编码 |
| 支付宝原生小程序 | 源码/构建目录：`mini.project.json`、`app.json`、`pages/**/*.axml`、`*.acss`、`*.js` | 不使用 `.wxapkg`；不要把微信解包器套在支付宝 `.axml` 工程上；设备缓存路径随支付宝版本/加固变化，先枚举再判断 |
| uni-app | `unpackage/dist/dev/mp-weixin/`、`unpackage/dist/build/mp-weixin/`；支付宝等平台对应 `mp-alipay/` | HBuilderX/CLI 构建产物；源工程在 `src/`，`src/manifest.json` 的 `mp-weixin.appid` 可核对 AppID；各平台目录名按目标平台变化 |
| Taro | `dist/weapp/`、`dist/alipay/`、`dist/tt/` 等（由 `outputRoot`/平台配置决定） | 源配置看 `config/index.js`，页面/应用配置看 `src/app.config.ts`；产物同样经过编译，源码字符串可能被改写 |
| 云函数（微信/支付宝等） | 源工程 `cloudfunctions/<function>/index.js`、`package.json`、`config.json`（或平台对应目录） | 云函数通常不随客户端 `.wxapkg` 下发；客户端仅见 `callFunction` 名称、环境 ID、请求参数；没有云函数源码时标为 `open_proof_gap` |

**2. `.wxapkg` 明文头部（14 字节头 + 文件索引）**

| 偏移 | 长度 | 字段 | 取值 / 结构 |
|---|---|---|---|
| 0x00 | 1 | 魔数 | 明文包为 `0xBE`；加密 PC 包为 `56 31 4D 4D 57 58`（ASCII `V1MMWX`） |
| 0x01 | 4 | 未知/保留信息 | `uint32 BE`，常见为 0；工具会读出并告警但不影响解包 |
| 0x05 | 4 | `infoLength` | `uint32 BE`，索引区长度；索引从 0x0E 开始 |
| 0x09 | 4 | `dataLength` | `uint32 BE`，数据区长度；文件偏移按包内绝对偏移解释 |
| 0x0D | 1 | 结束标记 | 明文包为 `0xED`；与 `0xBE` 共同构成有效性检查 |
| 0x0E | infoLength | 文件索引 | 前 4 字节为 `fileCount`（uint32 BE）；每条记录：`nameLen`(uint32 BE)+`name`+`start`(uint32 BE)+`size`(uint32 BE)；文件内容取 `buf[start:start+size]` |

- 明文包可用 `0xBE`/`0xED` 双点校验；只有 `0xBE` 而 0x0D 不是 `0xED`，优先判断损坏、变体或仍为加密/加固，不要直接按正常包解析。
- 包类型可由关键文件组合快速判断：出现 `page-frame.html` 通常为 APP_V1（带 `common.app.js` 时为 APP_V4）；`common.app.js`+`app-wxss.js` 指向 APP_V3；`page-frame.js`+`app-wxss.js` 指向 APP_V2；仅有 `common.app.js` 或 `page-frame.js` 的变体可能是分包；`plugin.json`+`appservice.js` 是插件；`game.js`/`game.json` 是游戏包。

**3. 加密特征与处理边界（以 unveilr 2.0.x 实现为参考，属版本相关）**

| 形态 | 指纹 / 算法 | 解密前提与步骤 | 不能做/如何标记 |
|---|---|---|---|
| Windows PC 加密包 | 文件前 6 字节 `56 31 4D 4D 57 58` = `V1MMWX`；从 0x406 起为 XOR 数据 | 取 0x06..0x405 共 0x400 字节做 AES-256-CBC 解密：密钥 `PBKDF2-HMAC-SHA1(AppID, "salttiest", 1000 次, 32 字节)`，IV 为 ASCII `the iv: 16 bytes`，无填充；再从 0x406 起逐字节 XOR `AppID.charCodeAt(AppID.length - 2)`；拼接 `明文头[0:0x3FF] + 解密后内容` 并校验 `0xBE`/`0xED` | 需要合法 `wx[a-z0-9]{16}` 格式的 AppID；AppSecret 不参与该算法；解密失败先核对 AppID 与包版本，不要暴力尝试密钥 |
| macOS 加密包 | 文件尾部附加 ASCII `WAPkgEncryptedTagForMac` | 使用支持该 Mac 封装的专用解密流程/工具；不能假定与 Windows 的 `V1MMWX` 相同 | 若工具报“加密 for Mac”，标为 `open_proof_gap`；先确认尾部标记，再换链路 |
| 明文移动包/旧包 | 首字节 `0xBE` 且 0x0D 为 `0xED` | 直接按头部/索引解包；先保留原始包，不要把输出写回原目录 | 分包需分别取包；只分析主包会漏页面和后端接口 |
| 新变体/厂商加固 | 非 `0xBE` 且非 `V1MMWX`，或校验/索引解析失败 | 用当前版本 `unveilr` 或对应版本对照测试；记录包大小、首 32 字节、尾 64 字节与哈希 | 不能仅凭扩展名判定支持；加密/混淆/反调试可能使静态解包止步，结论应为 `open_proof_gap` |

**4. 解包后的关键文件地图**

| 文件 / 目录 | 内容与作用 | 审计要点 |
|---|---|---|
| `app-config.json` | 编译汇总配置；常见 `page`（页面窗口配置）、`pages`、`entryPagePath`、`global`，以及 `subpackages`/`plugins` 等 | 先拿完整路由、入口页、分包根和权限配置；旧格式里页面 key 可能带 `.html` 后缀 |
| `app-service.js` | 编译后的 JS 汇总；可见 `define("模块路径", function(require,module,exports,...){...})`、`__wxRoute`、`require("app.js")` | 业务逻辑、接口地址、签名与密钥线索的主战场；minify/混淆后先按 API 与 URL 聚类，再回到调用链 |
| `page-frame.html` | 旧版 APP_V1 的 WXML/WXSS 页面框架汇总 | 不要因只 grep JS 而漏页面模板、隐藏文案、组件属性和资源路径 |
| `app-wxss.js` / `common.app.js` / `page-frame.js` | 版本相关的样式/公共模块/页面框架运行时产物 | 用于判断包类型和补全模板/样式；其中可能含 base64 资源或页面结构 |
| `project.config.json` / `project.private.config.json` | 工程与私有配置：`appid`、`compileType`、`setting`、`miniprogramRoot`、`libVersion` 等 | 解包器可能在缺少私有配置时生成一份默认文件（如 `es6:false`）；不要把合成的默认值当作目标泄露 |
| `app.json` / `app.js` / `app.wxss` / `pages/**` / `components/**` | 应用配置、入口、全局样式与页面/组件模块（旧格式或兼容包中可见） | 对照 `app-config.json` 找出未列入主包的分包页面；页面 `.json` 常含导航与权限设置 |
| 分包 `.wxapkg` / `subpackages` | 独立包或分包目录；路由由 `subpackages[].root` 与页面路径决定 | 必须把主包与所有分包一起解包并合并路由；只看主包会误判接口/页面不存在 |
| 插件/游戏/Worker | `plugin.json`+`appservice.js`、`game.js`+`game.json`、`workers.js`、`subContext.js` | 单独识别包类型；插件可能拥有独立权限与网络请求；游戏包入口不同 |
| 云函数 / `wx.cloud` | 客户端常见 `wx.cloud.init({env})`、`wx.cloud.callFunction({name, data})`；源码不在客户端包内 | 提取环境 ID、函数名、入参与权限，但不要伪称从 `.wxapkg` 提取了云函数源码；有源码时单独审计 `cloudfunctions/` |

**5. AppID、AppSecret、签名与敏感 API 提取清单**

| 目标 | 匹配/位置 | 判据与三态 |
|---|---|---|
| AppID | `project.config.json` 的 `appid`；`app-config.json`/路径；正则 `wx[a-z0-9]{16}` | 公开标识，不是凭据；`confirmed` 仅表示标识确认，不能据此断言越权；可用于 PC 包解密 |
| AppSecret | 搜索 `appSecret`、`app_secret`、`AppSecret`、`secretKey`、`secret`，看邻近是否有 32 位小写十六进制 `[0-9a-f]{32}` | 客户端出现“字段名+32 hex 值”是高危线索；单独 32 hex 可能是哈希/随机数，判 `open_proof_gap`；只做离线配置比对，不在客户端调用换取会话接口 |
| 登录/会话材料 | `wx.login`、`checkSession`、`code`、`session_key`、`encryptedData`、`iv`、`rawData`、`signature` | `session_key` 不应下发；找到硬编码/日志打印的会话材料要确认来源与有效期；不要把登录 code 当长期凭据 |
| 签名材料与算法 | `sign(`、`signature`、`signType`、`nonceStr`、`timestamp`、`MD5`、`HmacSHA256`、`RSA`、`SHA256withRSA`、`paySign`、`key`/`secret` | 客户端内置对称密钥或可推导签名密钥 = 可复现签名；仅看到签名调用不证明可绕过，需用服务端代码/配置验证覆盖字段与重放窗口 |
| 敏感 API | `wx.requestPayment`、`wx.login`、`wx.getUserProfile`（历史/版本相关）、`getPhoneNumber`、`wx.getLocation`、`wx.chooseLocation`、`wx.scanCode`、`wx.chooseImage`、`wx.getClipboardData`、`wx.setClipboardData`、`wx.getWeRunData` | 把权限声明（`app.json` `permission`）与实际调用点、服务端接口三者对齐；有 API 调用不自动等于越权，需测试自有账号与返回数据 |
| 网络/文件/云 API | `wx.request`、`wx.uploadFile`、`wx.downloadFile`、`wx.connectSocket`、`wx.saveFile`、`wx.openDocument`、`wx.cloud.init`、`wx.cloud.callFunction`、`wx.navigateToMiniProgram` | 提取 URL/域名、环境 ID、函数名、参数名和鉴权头；注意 `navigateToMiniProgram` 的目标 AppID 和路径，以及 `openDocument` 的文件来源 |
| 存储与鉴权字段 | `wx.setStorageSync`、`wx.getStorageSync`、`Authorization`、`Bearer`、`token`、`Cookie`、`x-sign`、`uid`、`role` | 客户端本地存储可被测试设备读取；硬编码 token/长期密钥是高危，普通用户 token 是运行时状态，二者要分开 |

## 核心原理与关键约束（只写决定成败的硬约束与绕过条件）

- **AppID 与 AppSecret 是两种东西。** AppID 是公开的小程序标识，出现在路径、工程配置和请求参数中；AppSecret 是服务端凭据，只应存在服务端密钥管理系统。PC `.wxapkg` 的 `V1MMWX` 解密参数使用 AppID，不是 AppSecret；因此“没有 AppSecret 就解不开包”是错误前提。客户端出现 AppSecret 时按凭据泄露处理，但应离线比对配置/哈希确认，避免把 32 位哈希误报为 secret。
- **解包得到的是编译产物，不是原始源码。** `app-service.js` 可能被压缩、合并、变量改名；`page-frame.html` 只是 WXML/WXSS 的编译/聚合形态。能从字符串里提取接口和 API，不等于能还原完整业务逻辑；缺少原始工程、source map 或符号时，复杂条件分支应标为 `open_proof_gap`。
- **PC 加密是“AppID+固定盐/IV+头部 AES+XOR 内容”的格式相关方案。** 它需要底层 `V1MMWX` 指纹、正确的 0x400 字节头长度、0x406 起始的 XOR 与合法 AppID；改坏任一项都会在 `0xBE/0xED` 校验失败。不同客户端版本可能出现不同封装，Mac 尾部 `WAPkgEncryptedTagForMac` 明确不是同一流程，未验证前不要写“通用解密”。
- **小程序运行在宿主进程中。** 微信/支付宝小程序并不是独立 APK/IPA 的 TLS 栈；抓包看到的是宿主 `WeChat`/`WeChatAppEx` 或支付宝进程的网络行为。Android 7+ 默认不信任用户 CA，需在测试设备导入系统 CA 或修改测试 APK/宿主配置；若宿主或小程序运行时做了证书固定/自定义网络栈，Java 层 `TrustManager` hook 可能完全无效，需 native/BoringSSL 层或专用运行时 hook，无法绕过时就只能做被动元数据与业务侧验证。
- **签名必须看“服务端是否真正校验”。** 客户端 HmacSHA256/MD5 签名若把密钥或盐写在前端，复制算法即可重放；但只有通过自有账号构造最小请求、确认服务端拒绝篡改/过期请求，或从服务端代码证明缺少校验，才能判漏洞。微信支付/登录的官方协议私钥和服务端凭据不得出现在客户端；`paySign`、`prepay_id` 等支付参数单独泄露不等于可直接扣款。
- **云函数与分包是覆盖边界。** 主包不包含所有页面；`subpackages` 配置指向的独立 `.wxapkg` 必须一并获取，否则“未发现接口”只是覆盖不足。云函数源码通常在云端或源工程 `cloudfunctions/`，客户端包只有调用名和环境 ID；缺少源码/云端权限时不能推断其鉴权逻辑。
- **抓包边界与三态：** `confirmed`＝包完整解包且文件索引成功、源码中出现明确字段/API 上下文，或代理/TSHARK 中看到明文 HTTP 请求并校验签名/鉴权；`ruled_out`＝所需主包/分包/云函数源码齐全且目标模式不存在，或抓包链路已验证可解密且目标域名无请求；`open_proof_gap`＝`V1MMWX` 缺 AppID、Mac 加密、索引损坏、证书固定导致 MSE 无明文、云函数源码不在客户端、或仅命中孤立的 32 位十六进制串。

## 可直接改参的检测 / 复核命令与结构片段（可立即复用的无害检测命令、请求骨架或分析片段）

```powershell
# Windows：在候选目录递归找 .wxapkg；只读列路径、大小、时间，不自动执行/解包
$roots = @(
  "$env:USERPROFILE\Documents\WeChat Files",
  "$env:USERPROFILE\Documents\xwechat_files",
  "$env:APPDATA\Tencent\WeChat"
)
Get-ChildItem -Path $roots -Recurse -File -Filter *.wxapkg -ErrorAction SilentlyContinue |
  Select-Object FullName, Length, LastWriteTime
```

```bash
# 根目录 Android 测试机：枚举应用私有目录中的包；普通未 root 设备会 Permission denied
adb shell su -c 'find /data/data/com.tencent.mm/MicroMsg -path "*/appbrand/pkg/*.wxapkg" -type f 2>/dev/null'
# 先拷贝到隔离目录，再验哈希与头 16 字节
sha256sum pkg.wxapkg
xxd -l 16 pkg.wxapkg
```

```python
# 明文 .wxapkg 头部与索引校验；先确认 head[0]==0xBE 且 head[13]==0xED
import struct, sys
b = open(sys.argv[1], "rb").read()
assert b[0] == 0xBE and b[13] == 0xED, "not a plain wxapkg (or still encrypted)"
info_len, data_len = struct.unpack(">II", b[5:13])
p = 14
count = struct.unpack(">I", b[p:p + 4])[0]
p += 4
print("info_len", info_len, "data_len", data_len, "files", count)
for _ in range(count):
    n = struct.unpack(">I", b[p:p + 4])[0]; p += 4
    name = b[p:p + n].decode("utf-8", "replace"); p += n
    start, size = struct.unpack(">II", b[p:p + 8]); p += 8
    print(name, start, size)
```

```bash
# 解包：unveilr 2.0.x 的 CLI 路径以实际构建产物为准；-i 仅对 Windows 加密包手动指定 AppID
node dist/index.js wx -i wx0123456789abcdef -o ./unpacked -f ./pkgdir
# 旧版明文包的 PHP 解包器示例（仅替换为已核对帮助信息的工具版本）
php unpack-wxapkg.php ./sample.wxapkg
```

```bash
# 解包目录：路由、分包、敏感 API、签名与 URL 的静态检索；结果写入文件便于逐条复核
find ./unpacked -maxdepth 4 -type f | sort > ./file_list.txt
rg -n 'wx[a-z0-9]{16}|appSecret|app_secret|AppSecret|secretKey|session_key' ./unpacked > ./cred_hits.txt
rg -n 'wx\.(login|checkSession|request|uploadFile|downloadFile|connectSocket|requestPayment|getLocation|chooseLocation|scanCode|chooseImage|getClipboardData|setClipboardData|getWeRunData|getUserProfile|navigateToMiniProgram|openDocument|cloud\.)' ./unpacked > ./api_hits.txt
rg -n -o 'https?://[^"'"'"' )]+' ./unpacked | sort -u > ./urls.txt
rg -n 'Authorization|Bearer|signType|paySign|prepay_id|nonceStr|timestamp|HmacSHA256|SHA256withRSA' ./unpacked > ./signing_hits.txt
```

```bash
# 自有测试机的抓包前置：设置代理；结束后恢复为 :0，CA 安装与信任另按测试机策略执行
adb shell settings put global http_proxy PROXY_IP:8080
adb shell settings put global http_proxy :0
# 仅授权测试宿主：Java 层快速验证是否只是常规 TrustManager 固定
objection -g com.tencent.mm explore --startup-command "android sslpinning disable"
```

```powershell
# Windows 系统代理（WinINET 路径）；先记录原值，测试完恢复；必要时再用 Proxifier 强制 WeChatAppEx.exe
$k = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Internet Settings'
Get-ItemProperty $k ProxyEnable, ProxyServer
Set-ItemProperty $k ProxyEnable 1
Set-ItemProperty $k ProxyServer '127.0.0.1:8080'
# 结束测试后：Set-ItemProperty $k ProxyEnable 0；重新打开客户端并核对是否命中代理
```

- **复核顺序：** 先看 `file_list.txt` 中 `app-config.json` 的 `pages`/`subpackages`，确认主包与分包都已覆盖；再按 `api_hits.txt` 的调用点回到 `app-service.js` 上下文，核对参数、域名与鉴权；最后用自有账号请求验证服务端校验，不要把“前端有 `requestPayment` 字符串”直接写成支付漏洞。抓包若只有 TLS `Application Data`，先对照代理 CA 是否被宿主信任、是否启用 pinning，再决定是否采用授权测试设备的 hook；仍无明文就保留 `open_proof_gap`。

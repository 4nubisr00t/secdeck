---
name: web-js-api-mining
description: 从 SPA 与小程序前端产物挖掘接口、源码、密钥和隐藏高权操作
---

# Web JS 接口与前端产物挖掘（web-js-api-mining）

## 适用边界

- 适用：现代 SPA、Webpack/Vite/Rollup/esbuild 打包站、Next.js/Nuxt 等注水应用、React/Vue/Angular 管理台、uni-app/Taro/原生小程序。目标是拿到完整 API 清单、参数结构、鉴权方式、隐藏高权操作、前端配置与密钥。
- 不适用：纯服务端模板且无客户端产物（转 `web-source-audit`）；已经拿到完整源码（本 skill 只负责交接，转白盒）；纯服务端注入与 DOM/XSS 深度验证（转 `web-injection-rce` / `web-source-audit`）；只测认证协议（转 `web-auth-session`）。
- 原则：前端产物是“编译后的服务端契约镜像”，不是权威文档。字符串存在只算线索，运行时可达且产生越权数据或状态变化才升级结论。

## 核心原理

1. 打包器把路由表、API client、状态管理、i18n、权限常量、功能开关全部编进 chunk；路由级懒加载让“页面名 → chunk → 接口”可建立映射。
2. SourceMap 保存原始文件树、源码与 `sourcesContent`；`.map` 可读且 `sourcesContent` 非空时，黑盒就转成白盒，后续应直接做代码审计而非继续猜接口。
3. 客户端路由守卫只改善体验。看到 `requiresAuth`、`roles`、`beforeEach` 时，真正的问题是服务端是否对同一接口重复执行了该检查。
4. 密钥分三类：设计上公开的（publishable key、站点验证码 key、分析 ID）、短期凭据（JWT、临时 STS）、长期秘密（云 AccessKey、私钥、带写权限的 API token）。只有第三类或可换取第三类的凭据值得升级。
5. 未在 UI 出现的操作往往仍有接口：导出、批量、审批、代登录、权限切换、内部调试、版本回滚、功能开关。

## 0. 起手判据表

| 现场信号 | 首选动作 | 产出/判据 |
| --- | --- | --- |
| 首页只有 `<div id="root">` 与 hash 文件名 JS | 抓 HTML 全部 script/modulepreload/link | `js_urls.txt`：URL、状态码、大小、Content-Type |
| Webpack runtime 含 `__webpack_require__.u` | 提取 chunkId→hash 映射并补全懒加载 chunk | 完整 chunk 清单，而非只抓首页引用的 1~2 个 |
| `/_next/static/<buildId>/_buildManifest.js` 存在 | 读 buildId、取 build manifest 与 pages manifest | 页面路由全集 |
| 出现 `/assets/index-<hash>.js`、动态 `import()` | 记录入口与预加载依赖，遍历 `import()` 目标 | Vite 入口图 |
| 小程序 `.wxapkg` / `dist/build/mp-weixin` | 解包，读 `app.json`、`app-service.js`、`page-frame.js` | 页面、分包、插件、云函数配置 |
| JS 末尾有 `sourceMappingURL` | 请求同路径 `.map`，校验 JSON 结构 | 完整源码树或“仅文件名”的弱暴露 |
| `.map` 返回 200 但正文是 HTML | 以 Content-Type 与 JSON 字段判定 | 假阳性，记入误报排除 |
| 恢复出完整 `sourcesContent` | 立即触发黑盒→白盒分支 | 交接 `strat-whitebox-audit` + `web-source-audit` |
| 接口返回 401 与 403 混杂 | 分别建“未登录/低权/高权”矩阵 | 401 是认证，403 才进入授权验证 |

## 1. 资产采集与 chunk 清单

```bash
mkdir -p recon/js && cd recon
curl -sS -D root.hdr https://app.example.local/ -o root.html
grep -oE '(src|href)="[^"]+\.(js|mjs)(\?[^"]*)?"' root.html | cut -d'"' -f2 | sort -u > js_urls.txt
# 整站爬取：katana 支持从 HTML/JS 提取新 URL，-jc 解析 JS
katana -u https://app.example.local -jc -d 3 -o crawled.txt
grep -Ei '\.(js|mjs)(\?|$)' crawled.txt | anew js_urls.txt
while read -r u; do curl -sS -o /dev/null -w '%{http_code} %{size_download} %{content_type} ' "$u"; echo "$u"; done < js_urls.txt > js_inventory.txt
```

- Webpack：在入口 chunk 搜 `__webpack_require__.u`、`chunkId`、`.js"` 拼接表达式，取 `publicPath` 拼回完整 URL；懒加载 chunk 常常藏着管理页。
- Vite：读入口的 `__vitePreload` 依赖数组与 `import("./xxx-<hash>.js")`；`assets/` 下按页面名命名的 chunk 优先下。
- Next.js：从 `__NEXT_DATA__` 或 `/_next/static/<buildId>/_buildManifest.js` 取 buildId，再拉 `_buildManifest.js`、`_ssgManifest.js` 与 `app-build-manifest.json`（如存在）；RSC 应用还要抓 `/_next/static/chunks/app/` 下 flight 引用。
- 小程序：用 `unveilr` 等解包工具把 `<file>.wxapkg` 还原到 `mp_out/`；先读 `app.json` 的 `pages`、`subpackages`、`tabBar`，再读 `project.config.json`（appid、云环境、编译设置）。
- 每个 JS 记录 URL、SHA-256、大小、状态码；同一 URL 带不同 query 时去重参数后各存一份，防止 CDN 回退到旧版本。
- runtime 里只有 chunk 名没有 hash 时，用浏览器 Network 面板或 `performance.getEntriesByType('resource')` 抓实际请求 URL；路由切换才会触发的懒加载 chunk 要在点击每个菜单后补抓。
- 别漏 service worker：`importScripts`、Workbox precache manifest、`self.__WB_MANIFEST` 往往列出全部静态资源；`/sw.js`、`/service-worker.js`、`/workbox-*.js` 都要取。

## 2. SourceMap 探测与源码恢复

| 暴露形态 | 检测 | 判定 |
| --- | --- | --- |
| 行尾注释 `//# sourceMappingURL=app.js.map` | `tail -c 300 app.js` | 相对路径按 JS 所在目录解析，不按站点根 |
| 块注释 `/*# sourceMappingURL=... */` | `grep -oE 'sourceMappingURL=[^ */]+'` | 与行注释同等处理 |
| 响应头 `X-SourceMap` | `curl -sI` | 部分构建只给头不给注释 |
| 内联 `data:application/json;base64,...` | `grep -oE 'data:application/json[^"]+'` | base64 解码后校验 version=3 |
| 无注释但同目录存在 `.map` | 主动探测 `URL.map`、去掉 query 后 `.map` | 200 + JSON 才算命中 |

```bash
while read -r u; do
  base="${u%%\?*}"; code=$(curl -sS -o /tmp/map.bin -w '%{http_code}' "$base.map")
  head -c 1 /tmp/map.bin | grep -q '{' && echo "$code $base.map $(wc -c </tmp/map.bin)"
done < js_urls.txt
# 恢复：sourcemapper 直接按 sources 路径还原目录
sourcemapper -url https://app.example.local/assets/index-abc123.js -output src/
# Webpack 专用：unwebpack-sourcemap 从带 sourcesContent 的 map 还原原始工程
unwebpack-sourcemap -i app.js.map -o src_webpack/
# 混淆较重时先还原可读性，再分析
webcrack app.js -o src_cracked/
```

- 有效判据：`{"version":3,"sources":[...],"sourcesContent":[...],"mappings":"..."}`，且 `sourcesContent` 中非 null 项能落盘为 `.ts/.tsx/.vue/.js` 源文件。
- 只有 `sources` 文件名、`sourcesContent` 全为 null：只能证明目录结构泄露，标为加固项，不称“源码泄露”。
- 恢复后先 `find src -type f | wc -l`、`grep -rnE '<pattern>' src/`（若还原出仓库结构可用 `git grep -nE '<pattern>'`）建立文件清单，再触发白盒交接；交接包必须含 `src/` 路径、map URL、buildId/hash、已恢复的路由表与接口清单、当前可用的测试账号角色。

## 3. 路由守卫与隐藏后台接口

```bash
# 路由与权限常量：先定位文件，再逐文件读上下文
grep -rnE 'path:\s*["'\'']/|component:\s*\(\)\s*=>|beforeEach|canActivate|requiresAuth|roles?\s*:|permissions?\s*:|meta:\s*\{' src/ | head -80
# 接口字符串：路径、模板拼接、GraphQL operation
grep -rhoE '["'\'']/(api|admin|manage|internal|debug|console|ops|export|import|batch|audit|impersonat|feature|flag)[A-Za-z0-9_/{}$.:-]*' src/ | sort -u > endpoints.txt
grep -rhoE '(query|mutation)\s+[A-Z][A-Za-z0-9_]+' src/ | sort -u > gql_ops.txt
```

- 路由表：React Router 找 `createBrowserRouter`/`routes`；Vue Router 找 `createRouter`/`addRoute`；Next.js 找 `pages/` 或 `app/` 目录与 middleware matcher；Angular 找 `Routes` 与 `canActivate`。
- 守卫只说明“前端认为需要某权限”。把每个被守卫的 `path` 与它所在 chunk 中出现的 API 调用配对，得到“页面 → 权限 → 接口”三元组。
- 隐藏接口来源：路由中带 `admin|manage|internal|ops|debug` 的页面；未挂到导航菜单但被 `addRoute`/动态 import 的 chunk；错误处理与埋点里的上报接口；feature flag 分支；被注释或 `if (DEV)` 包裹的调用。
- 高风险操作枚举（UI 未暴露也要测）：用户/角色/权限增删改、租户切换、导出与下载、批量删除/审批、订单退款、代登录（impersonate）、令牌/密钥生成、Webhook 配置、文件上传、SQL/脚本执行、缓存清理、版本回滚。
- 参数结构反推：定位 `axios.create`、`request` 拦截器、统一 API 封装；从调用点看 path 参数、query 拼接、body 字段；从 TS 接口/类型别名（SourceMap 恢复后仍在）取字段名、可选性、枚举值；GraphQL 从 operation 变量定义取类型；对未知字段用 A/B 值差分（缺省、null、空串、数组、对象）确认服务端是否消费。
- 枚举纪律：先低权/未登录；只读 GET 优先；写操作只在 B 账号自建测试对象上验证。禁止用高权 token 证明“接口存在”后就宣称越权。

```bash
grep -rnE 'axios\.(create|get|post|put|patch|delete)|fetch\(|request\(' src/ | head -80
grep -rnE 'Content-Type|application/json|application/x-www-form-urlencoded|multipart/form-data' src/ | head -40
grep -rnE '(Authorization|X-Access-Token|X-Api-Key|withCredentials|credentials:)' src/ | head -40
grep -rnE '(params|data|body|query)\s*[:=]\s*\{' src/ | head -80
```

## 4. 密钥、测试地址与对象存储桶

```bash
# 高召回规则：先定位，再人工判定类型与权限
grep -rnE 'AKIA[0-9A-Z]{16}|ASIA[0-9A-Z]{16}|sk_(live|test)_[0-9A-Za-z]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|xox[baprs]-[0-9A-Za-z-]{10,}|-----BEGIN [A-Z ]*PRIVATE KEY-----|eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}' src/
grep -rnE '(secret|token|api[_-]?key|access[_-]?key|private[_-]?key|client[_-]?secret|password)\s*[:=]\s*["'\''][^"'\'']{8,}' src/
grep -rnE 'https?://[A-Za-z0-9.-]+\.(internal|local|test|staging|dev|uat|preprod)(:[0-9]+)?' src/ | sort -u
grep -rnE '(bucket|bucketName|Bucket|endpoint|region|oss|s3|cdn|uploadHost)\s*[:=]' src/ | head -60
```

| 线索 | 只读验证 | 何时 confirmed |
| --- | --- | --- |
| 云 AccessKey（AKIA/ASIA 前缀） | 用该凭据调只读身份接口（如 `aws sts get-caller-identity`） | 返回真实账号/角色且能列出目标资源 |
| 私钥文件 | `openssl pkey -in key.pem -noout -text` 仅本地解析；对目标 SSH 用 `ssh -i key.pem -o BatchMode=yes user@target.example` | 成功登录或解出服务端密文 |
| 第三方 API token | 用最小只读端点（如 `GET /v1/me`）并带 `Authorization` | 200 且返回该组织数据，而非 401/403 |
| JWT | base64url 解码看 `iss/aud/exp/scope/role`，再离线验签或测试重放 | 可伪造/越权/过期仍被服务端接受（转 `web-auth-session`） |
| 测试/内网地址 | 从测试环境出口请求，比较 DNS、证书、响应 | 可达且暴露非公开数据或更弱鉴权；仅“字符串存在”不算 |
| 对象存储桶名 | `curl -sI https://<bucket>.oss.<region>.example.com/`；列桶 `?list-type=2&max-keys=5`；匿名 PUT 用唯一探针键并立即 DELETE | 匿名可列对象/可读私有对象/可写；返回 403 AccessDenied 则排除 |
| 前端公开 key | 查其设计用途与可调用范围 | publishable/站点验证码/分析 ID 默认不是漏洞 |

- 测试地址要记录“从哪条网络路径可达”：公网可达、仅内网可达、需特定 Host 头、需代理。用 `curl -sk --resolve app.example.local:443:<IP>` 固定解析，避免 DNS 漂移。
- 桶名可能属于第三方共享资源：先核对页面引用与上传返回的 Host；只有目标业务数据可读/可写才归因给目标。

## 5. 黑盒→白盒分支

触发条件（满足任一）：`sourcesContent` 恢复出完整前端工程；拿到小程序反编译后的完整逻辑层；通过 SourceMap/备份/仓库泄露拿到服务端代码；chunk 中泄露了后端模板或接口 schema 源码。

- 立即停止“猜接口”式扩展，调用 `subagent_spawn(board_scope="new", skills=["strat-whitebox-audit","web-source-audit"], task="...")` 开新房间。`task` 写清：源码目录、恢复方式（map URL/buildId）、目标运行时基址、已确认与待验证接口、账号矩阵位置、禁止重复采集的范围。
- 白盒房间先做入口点与中间件清单，再验证前端看到的每条高风险路由是否有服务端鉴权；黑盒房间保留原 token 与证据，不重复跑扫描。
- 部分恢复（只有页面组件、没有 API 封装/服务端代码）不触发整站白盒，只在原房间继续；把恢复出的类型与路由交给接口枚举。
- 交接包落成 `handoff.md` + `src/` + `api_inventory.json` + `evidence/` 四项；`api_inventory.json` 每条至少含 `method`、`path`、`params`、`auth`、`sourceFile`、`runtimeVerified` 六个字段，避免白盒房间重复从压缩代码里抠接口。
- 交接后由白盒房间负责“源码中每个入口是否有服务端鉴权”的结论，黑盒房间只补运行时证据；两边用同一 `api_inventory.json` 对齐，防止同一接口得出相反结论。

## 6. 工具与 KB 查表时机

- 统一入口：用 `kb_search(query)` 检索、用 `kb_show(id)` 取条目全文。起手识别出框架/打包器但不确定还原路径时：`kb_search("webpack sourcemap restore")`、`kb_search("nextjs build manifest chunks")`；命中后用 `kb_show(id)` 取该条目的完整命令与已知坑，再执行。
- 出现具体组件版本、密钥格式、云厂商签名算法时：先 `kb_search("密钥前缀 权限验证")` 或 `kb_search("对象存储 匿名列桶")`，用 `kb_show(id)` 对齐只读验证命令，避免用错端点误判失效。
- 需要把线索路由到协作技能时按需 `load_skill(name)` 或派单绑定：`web-auth-session`（对象级 BOLA / 功能级 BFLA / JWT / OAuth / 登录会话）、`web-business-logic`（状态机与数值/竞态）、`web-injection-rce`（服务端注入与危险解析）、`web-ssrf-xxe-deser`（SSRF/XXE/反序列化）、`web-source-audit`（拿到 SourceMap 后的源码审计）。路由表只负责选技能，不替代本 skill 的证据标准。
- KB 未命中时记录查询词与缺口，用通用命令继续；命中多条冲突时以目标实际响应为准，并把冲突写进证据备注。

## 领域自然分裂点

- `subagent_spawn(board_scope="new", ...)`：出现以下任一即开新房间——恢复出完整源码工程（`skills=["strat-whitebox-audit","web-source-audit"]`）；发现独立管理台/运营后台域名或独立小程序包（`skills=["web-js-api-mining"]`）；云凭据可访问独立云账号/桶且需另一套证据链（`skills=["web-js-api-mining","web-auth-session"]`）；站点有多个互不共享登录态的租户/品牌站点（每站一房间，`skills=["web-js-api-mining"]`）。新房间继承同一账号矩阵与证据目录约定。
- `subagent_fork`：同一房间内并行验证互斥假设时使用——某个高权接口是“服务端真缺鉴权”还是“前端隐藏但后端拒绝”；某段密钥是“线上有效”还是“测试残留”；多个 SourceMap 还原工具结果不一致；同一 chunk 里多条可疑调用需分别追到运行时。绑定 `skills=["web-js-api-mining","web-auth-session"]`（涉及越权验证时）或 `skills=["web-js-api-mining","web-business-logic"]`。fork 共享证据目录，各自只写自己的 `hypothesis-*.md`。
- 不分裂：单个小 bundle、单一接口、一个待验证假设，直接在当前节点做完，避免把一次 curl 拆成多个房间。

## 三态验收标准

- `confirmed`：必须有独立可复现的真实影响证据。SourceMap：匿名或低权 HTTP 200 + 合法 v3 JSON + 非空 `sourcesContent` 还原出非公开源码，且源码内含至少一项敏感内容（有效凭据、未授权即可调用的内部接口、服务端密钥/逻辑）；仅 map 可读但只有公开前端代码 → 加固项。密钥：用该密钥完成只读验证并返回目标身份/资源，或成功访问目标数据。隐藏接口：低权/未登录请求实际返回他人数据或完成越权状态变化，且与高权/本人响应形成 A/B 差分；客户端守卫被绕过但服务端仍拒绝 → 不成立。每条 confirmed 保存原始请求、响应、状态码、时间戳与复现命令。
- `ruled_out`：必须点名精确阻断位置——服务端返回 401/403 的具体错误码与响应体；`.map` 返回 404 或 HTML 回退；密钥验证接口明确返回 `InvalidClientTokenId`/`SignatureDoesNotMatch`/`expired`；桶返回 `AccessDenied`；源码中该路由未注册或仅在死代码分支。写清“哪条请求、哪个响应字段”排除，不能只写“看起来不行”。
- `open_proof_gap`：遇到 403/WAF 拦截、缺低权或 B 账号、需登录/短信/邮件、chunk 加密或需设备指纹时，保留完整复现步骤、请求模板、已拿到的部分响应与缺口说明，继续可做的只读验证；不得静默丢弃，也不得把“可能”写成 confirmed。

### 常见误报排除

| 现象 | 为什么不是漏洞 | 正确处置 |
| --- | --- | --- |
| `.map` 返回 200 | 可能是 SPA fallback 返回 `index.html` | 校验 `Content-Type: application/json` 与 `version:3` |
| `sourcesContent` 全为 null | 只泄露文件名与目录结构 | 记信息暴露/加固，不称源码泄露 |
| 前端出现 `secret`/`token` 字段 | 可能是公开 key、字段名或已过期 JWT | 解码/调用验证权限与有效期 |
| 路由表有 `/admin` | 页面存在不等于接口可越权 | 找对应 API，用低权 token 实测 |
| 前端守卫被绕过 | 只是 UI 路由变化，服务端可能仍拦截 | 以服务端响应为准 |
| 接口返回 200 | 可能返回空数组、登录页或统一错误包装 | 看业务码、响应体与真实数据 |
| 测试地址可达 | 可能只是公开预发页或 CDN 缓存 | 验证是否返回非公开数据/弱鉴权 |
| 桶名出现在代码里 | 可能是公共静态资源桶或第三方桶 | 核对引用关系与可读写内容 |

## 验证与收尾清单

- [ ] `js_inventory.txt` 覆盖入口、懒加载 chunk、worker/service-worker、小程序分包；每个文件有 hash 与状态码。
- [ ] 对每个 JS 探测过 `.map`、响应头、内联 map，并按 JSON 结构判真伪。
- [ ] 恢复出的源码树已落盘、统计文件数、建立路由/接口/参数/密钥四张表。
- [ ] 隐藏接口已按“未登录/低权/高权”三列实测，写操作只在自建测试对象上完成。
- [ ] 每个密钥/测试地址/桶都有只读验证结果；失效项写明响应错误码。
- [ ] 完整源码已按第 5 节发起白盒交接；未完整恢复则写明缺口与已覆盖范围。
- [ ] 所有结论按 `confirmed` / `ruled_out` / `open_proof_gap` 标注，附原始请求响应路径与复现命令。
- [ ] 报告中 token、Cookie、私钥、完整密钥已脱敏为 `<REDACTED>`，证据目录与报告引用一致。

---
id: spa-webpack-sourcemap-and-miniprogram-api
title: "SPA 前端资源挖掘：Webpack/Vite/Next.js 运行时、SourceMap v3 还原、Workbox 清单、凭据分级与小程序 API 提取"
category: 01-Web
subcategory: spa-recon
granularity: checklist
summary: "从 HTML/JS 包提取 API 与凭据：Webpack __webpack_require__.u、Vite __vitePreload、Next.js __NEXT_DATA__/_buildManifest.js/App Router RSC、Workbox Service Worker 清单、SourceMap v3 真伪校验与 reverse-sourcemap 还原、前端凭据分级只读验证、微信/uni-app/Taro 小程序请求入口提取。"
prerequisites:
  - "已获授权目标及其前端资源范围；只读抓取公开 JS/Map/SW 文件，不绕过登录/不下载用户数据"
  - "对发现的第三方 Key 只做归属/格式判定与授权范围内的只读身份核验，绝不用于访问非授权资源"
  - "用本地浏览器/curl 保存原始响应与哈希，结论必须能对应到具体 URL 与行号"
reliability: medium
tags: [spa, webpack, vite, nextjs, __next_data__, react-server-components, sourcemap, sourcemap-v3, sourcemapurl, reverse-sourcemap, workbox, service-worker, precache-manifest, api-extraction, js-mining, frontend-credentials, firebase, stripe, miniprogram, wx-request, uni-app, taro]
sources:
  - "hack-skills/skills/api-recon-and-docs/SKILL.md"
  - "hack-skills/skills/recon-and-methodology/SKILL.md"
  - "strix/strix/skills/vulnerabilities/information_disclosure.md"
  - "strix/strix/skills/reconnaissance/asset_discovery.md"
  - "cloudflare-security-audit/skills/security-audit/FRAMEWORK-DEFAULTS.md"
  - "cloudflare-security-audit/skills/security-audit/WEB-PROTOCOL-AND-AUTH.md"
---

## 精确特征 / 触发判据（版本差异矩阵、结构体偏移表、常量魔数、识别特征或前提条件）

### 1. 构建器 / 框架运行时特征表

| 构建器 / 框架 | 页面 HTML 特征 | JS 运行时关键标识 | 资源/清单路径 | 提取要点 |
|---|---|---|---|---|
| Webpack 4/5 | `<script src="/static/js/main.<hash>.js">`、`<link rel="preload" as="script">` | `webpackChunk<name>`（window 上的 chunk 数组）、`__webpack_require__.u`（chunk 文件名函数）、`__webpack_require__.p`（publicPath）、`__webpack_require__.m`/`__webpack_modules__` | `runtime~main.<hash>.js`、`main.<hash>.js`、`vendors~*.js`、`*.chunk.js`、`/* webpackChunkName: "x" */` | 搜 `__webpack_require__.u` 得到 chunk 命名规则；搜索 `webpackChunk` 拿已加载模块；devtool `eval-source-map` 会在 bundle 内嵌 `//# sourceURL=webpack://...` |
| Vite 4/5 | `<script type="module" src="/assets/index-<hash>.js">`、`<link rel="modulepreload">` | `__vitePreload`、`__vite__mapDeps`、`import.meta.url`、`import.meta.env` | `/assets/*.js`、`/assets/*.css`、`/.vite/manifest.json`（build manifest，部署时可能缺失）、`/vite.svg` | `__vite__mapDeps` 列出所有动态 import 的 chunk；dev 模式有 `/@vite/client`、`/@fs/`、`import.meta.env` 源码；生产环境变量仅 `VITE_` 前缀会进客户端 |
| Next.js Pages Router | `id="__next"`、页面含 `__NEXT_DATA__` JSON | `window.__NEXT_DATA__`（`props`、`page`、`query`、`buildId`、`runtimeConfig`、`assetPrefix`） | `/_next/static/<buildId>/_buildManifest.js`、`/_next/static/<buildId>/_ssgManifest.js`、`/_next/static/chunks/*.js`、`/_next/static/<buildId>/_buildManifest.js` 内 `self.__BUILD_MANIFEST` | `buildId` 来自 `__NEXT_DATA__.buildId`；`_buildManifest.js` 给出 page→chunk 映射；`runtimeConfig` 常含公开 API baseURL |
| Next.js App Router / RSC | HTML 流式 `self.__next_f.push([1,"..."])` | `self.__next_f`、RSC flight 数据（`0:...`、`1:...`）、Server Action ID（`Next-Action` 头） | `/_next/static/chunks/app/...`、`/_next/static/chunks/webpack-*.js`、`/_next/server/app-paths-manifest.json`（通常不可访问） | 解析 `__next_f.push` 里的 JSON 可见服务端 props；注意 React Server Components 反序列化风险（见 CVE 矩阵） |
| Workbox Service Worker | `navigator.serviceWorker.register('/sw.js')` | `workbox-*.js`、`self.__WB_MANIFEST`、`precacheAndRoute([...])`、`importScripts('workbox-*.js')` | `/sw.js`、`/service-worker.js`、`/workbox-<hash>.js`、`/sw.js.map` | 预缓存清单列出全部静态资源 URL 与 revision；`navigateFallback` 透露 SPA 兜底；可离线缓存 API 响应时注意敏感数据 |
| 小程序（微信 / uni-app / Taro） | 包内 `app.json`/`app-config.json`、`app-service.js`、`page-frame.html` | `wx.request`/`wx.cloud.callFunction`（原生）、`uni.request`（uni-app）、`Taro.request`（Taro）、`__wxConfig` | 微信 `.wxapkg`（PC 目录常见 `%APPDATA%\微信\...\Applet\<appid>\<version>\__APP__.wxapkg`）；uni-app 编译产物 `app-service.js`；Taro `app.js` + `base.wxml` | 搜 `request(`、`baseURL`、`/api/`、云函数名、`appid`、`env`；见 `wechat-miniprogram-wxapkg-audit` |

### 2. SourceMap v3 结构 / 真伪校验表

| 字段 / 形态 | 含义 | 判据 / 工具 |
|---|---|---|
| `//# sourceMappingURL=app.js.map` | JS 末尾注释指向 map | 直接 `curl "$JS_URL.map"`；注意相对路径按 JS 所在目录解析 |
| `SourceMap: app.js.map` / `X-SourceMap` | 响应头声明 | 已废弃但老站常见；以实际响应头为准 |
| `data:application/json;base64,...` | 内联 map | 从 bundle 末尾提取 base64 解码即可，无需网络请求 |
| `{ "version": 3, "file": "...", "sources": [...], "sourcesContent": [...], "names": [...], "mappings": "..." }` | SourceMap v3 必需/常见字段 | `version===3` 且 `sources` 与 `mappings` 存在；`sourcesContent` 有值可直接还原源码 |
| `sources` 为 `webpack:///./src/...` / `webpack://<app>/...` | Webpack 源路径 | `reverse-sourcemap`/`source-map` 可还原目录树；`sourcesContent` 缺失时只能还原路径与映射，不保证内容 |
| `sources` 为 `/src/...` + `sourceRoot` | 普通源路径 | `sourceRoot + sources[i]` 拼接；注意前导 `/` 覆盖 |
| `mappings` VLQ | 行列映射 | 用 `source-map` 库 `SourceMapConsumer` 的 `originalPositionFor` 验证；空 mappings 视为无效/假 map |
| map 200 但 body 为 HTML/登录页/404 页 | 软 404/反代兜底 | 先校验 `content-type` 与 JSON 解析；`version:3` 不成立则 `ruled_out` |
| `sourcesContent` 与现网 JS 不一致 | 历史构建/他人 map | 用哈希或抽样函数名比对；只能标 `open_proof_gap`，不能当现网源码 |

### 3. 前端凭据分级与只读归属验证表

| 级别 | 典型形态 / 前缀 | 示例归属 | 只读验证（授权范围内） | 上报口径 |
|---|---|---|---|---|
| 公开可嵌入 Key | Stripe `pk_live_`/`pk_test_`、Google Maps `AIza...`、Firebase `apiKey` + `projectId`、Algolia `appId`+search-only key、reCAPTCHA site key、Sentry DSN | 前端配置、`__NEXT_DATA__.runtimeConfig`、`firebaseConfig` | 核对格式与绑定域名/项目；Firebase 仅查 `identitytoolkit` 配置；不调用计费接口 | 通常为"公开信息"；若权限过宽（如 Firebase 规则开放、Algolia admin key、Maps 无限制）才升级 |
| 短期/受限 Token | OAuth access token（短期）、signed URL（带 `X-Amz-Signature`/`Expires`）、STS 临时凭证（`ASIA...` + `X-Amz-Security-Token`）、CSRF token | Cookie、URL、localStorage | 解码 JWT `exp`/`scope`；用 STS `GetCallerIdentity` 仅确认身份；检查过期时间 | 记录有效期与权限范围；短期且最小权限按低危/信息泄露处理 |
| 长期高危凭据 | AWS `AKIA...`、阿里云 `LTAI...`、腾讯云 `AKID...`、Stripe `sk_live_`、OpenAI/LLM `sk-...`、GitHub `ghp_`/`github_pat_`、Slack `xoxb-`/`xoxp-`、私钥 `-----BEGIN ... PRIVATE KEY-----`、数据库 URI（含口令）、JWT 签名密钥 | 误打包进 bundle/`.env`/config.js/小程序包 | **先停手**：只做格式识别与来源记录；仅在明确授权下用最小只读身份接口（如 STS GetCallerIdentity）验证归属，绝不列资源/写数据 | 立即按高危凭据上报；建议轮换；截图/报告脱敏但不抹掉前缀证据 |
| 敏感业务配置 | 内部 API 域名/网关地址、内网 IP、测试账号、`NEXT_PUBLIC_`/`VITE_` 变量、云函数 env/region、第三方后台地址 | JS 常量、`runtimeConfig`、`env.js`、sourcemap 的 `sourcesContent` | 只做只读访问与归属判断；内网地址不主动扫 | 结合能否未授权访问定级；纯内部域名可能只是信息泄露 |

## 核心原理与关键约束（只写决定成败的硬约束与绕过条件）

- **先列出所有入口再谈利用**：从首页 HTML 抓 `<script src>`、`<link rel=modulepreload>`、内联脚本，再下载全部 JS/CSS/Map/SW；用 `grep -oE` 抽 URL、路径、API base、`wss://`、`/graphql`、`/api/v[0-9]`。只盯主 bundle 会漏掉异步 chunk（Webpack 的 `__webpack_require__.u` / Vite 的 `__vite__mapDeps` 正是拿 chunk 清单的钥匙）。
- **SourceMap 是"构建产物"而非"必然泄露"**：`.map` 存在只说明 sourcemap 被部署；有没有 `sourcesContent` 决定能否还原原始源码。`version:3`、`sources`、`mappings` 三项缺一不可；反代把 404 兜底成 200 HTML 时，先做 JSON 解析再判定。`reverse-sourcemap` 等工具在 `sourcesContent` 为空时只能还原路径/结构，不能凭空生成源码。
- **Webpack devtool 差异**：生产常用 `hidden-source-map`（生成 .map 但不写 `sourceMappingURL`，靠 Sentry 上报）或 `nosources-source-map`（有映射无源码）；`eval-source-map` 则把源码以 `eval("...//# sourceURL=webpack://...")` 嵌进 bundle，直接 grep `webpack://` 就能拿源码，无需外部 map。看到 `//# sourceURL=webpack://` 就说明开发态配置进了生产。
- **Next.js 两代路由的数据位置不同**：Pages Router 的 `__NEXT_DATA__` 是完整 JSON（含 `buildId`、`runtimeConfig`、`props`、`query`），可直接拿 `buildId` 拼 `_buildManifest.js`；App Router 的 RSC flight 数据是流式 `self.__next_f.push([1,"..."])`，需把每段字符串拼接再解析，且页面 chunk 路径在 `/_next/static/chunks/app/...`。不要把 Pages 的 `_buildManifest.js` 当成 App Router 的清单。
- **Workbox 预缓存清单可能暴露未链接资源**：`sw.js` 的 `precacheAndRoute([{url:'/admin/...',revision:'...'},...])` 会列出所有被缓存的路由；`navigateFallback: '/index.html'` 说明离线兜底。若 SW 缓存了带用户数据的 API 响应（`runtimeCaching` 匹配 `/api/`），需评估共享设备/注销后数据残留。
- **凭据分级是核心纪律**：前端一定会暴露公开 Key（Firebase apiKey、Stripe pk、Maps key、reCAPTCHA site key），它们本身不是漏洞；只有权限过宽/未限制来源/配合后端规则缺陷才升级。真正的高危是服务端密钥被误打包：`sk_live_`、`AKIA`、私钥、数据库 URI、JWT secret。发现后停止使用并只做格式识别，避免"验证一下"造成越权访问或计费。
- **小程序 API 提取与 Web 的差异**：小程序没有传统 DOM/Cookie，凭据常在 `wx.setStorageSync('token', ...)`、请求拦截器与 `app.js` globalData；请求域名受 `request` 合法域名限制但可在包内 `app-config.json`/`project.config.json` 看到；云开发环境 ID（`env: 'prod-xxx'`）与云函数名可导致越权调用，需按云函数权限模型单独审计（详见 `wechat-miniprogram-wxapkg-audit`）。

## 可直接改参的检测 / 复核命令与结构片段（可立即复用的无害检测命令、请求骨架或分析片段）

### S1. 首页 → 资源清单 → 关键词提取（只读）

```bash
TARGET="https://target.example.com"; WORK="frontend-$(date +%Y%m%d%H%M%S)"; mkdir -p "$WORK"
curl -sS -m 15 "$TARGET/" -o "$WORK/index.html"
# 提取 script/link 资源与内联入口
grep -oE '(src|href)="[^"]+\.(js|css|map)(\?[^"]*)?"' "$WORK/index.html" | sed -E 's/^(src|href)="//; s/"$//' | sort -u > "$WORK/assets.txt"
cat "$WORK/assets.txt"
# 逐个下载（相对路径可按需补全 BaseURL）
while read -r a; do case "$a" in http*) u="$a";; //*) u="https:$a";; *) u="$TARGET/${a#/}";; esac
  f="$WORK/$(basename "${u%%\?*}")"; curl -sS -m 20 "$u" -o "$f" || true; done < "$WORK/assets.txt"
# 关键词：API/GraphQL/WS/上传/云配置
grep -rhoE 'https?://[A-Za-z0-9._/-]+|wss?://[A-Za-z0-9._/-]+|/api/v[0-9][A-Za-z0-9._/?=&-]*|/graphql|/rest/[A-Za-z0-9._/-]+' "$WORK"/ --include='*.js' | sort -u | head -80
grep -rhoE '(__NEXT_DATA__|__webpack_require__\.u|__vitePreload|__vite__mapDeps|__WB_MANIFEST|webpackChunk[A-Za-z0-9_]*|firebaseConfig|apiKey|clientSecret|secretKey|accessKey)' "$WORK"/ --include='*.js' | sort | uniq -c | sort -rn | head -30
```

### S2. SourceMap 获取、校验与还原

```bash
JS="https://target.example.com/static/js/main.abc123.js"; WORK="sm-$(date +%Y%m%d%H%M%S)"; mkdir -p "$WORK"
curl -sS -m 20 "$JS" -o "$WORK/main.js"
# 1) 找 sourceMappingURL（注释或内联 data URI）
grep -oE 'sourceMappingURL=[^[:space:]*]+' "$WORK/main.js" | tail -3
# 2) 下载外部 map
curl -sS -m 20 -w 'map=%{http_code} type=%{content_type} size=%{size_download}\n' "${JS}.map" -o "$WORK/main.js.map"
# 3) 校验 v3 结构（不依赖第三方库）
node -e 'const fs=require("fs");const m=JSON.parse(fs.readFileSync(process.argv[1],"utf8"));console.log(JSON.stringify({version:m.version,hasSources:Array.isArray(m.sources),sources:m.sources&&m.sources.length,hasContent:Array.isArray(m.sourcesContent),contentLen:m.sourcesContent&&m.sourcesContent.filter(Boolean).length,hasMappings:typeof m.mappings==="string"&&m.mappings.length>0,file:m.file},null,2))' "$WORK/main.js.map"
# 4) 还原源码树（reverse-sourcemap，仅当 sourcesContent 存在）
npx --yes reverse-sourcemap --output-dir "$WORK/restored" "$WORK/main.js.map" 2>/dev/null || true
find "$WORK/restored" -type f | head -30
# 5) 用 source-map 库查一个 token 的原始位置（可改 token）
node -e 'const {SourceMapConsumer}=require("source-map");const fs=require("fs");const m=JSON.parse(fs.readFileSync(process.argv[1],"utf8"));SourceMapConsumer.with(m,null,c=>{console.log(c.originalPositionFor({line:1,column:0}));});' "$WORK/main.js.map" 2>/dev/null || true
```

### S3. Next.js / Workbox / Vite 专项

```bash
TARGET="https://target.example.com"
# Next.js Pages Router：取 __NEXT_DATA__ 的 buildId 与 runtimeConfig
curl -sS -m 10 "$TARGET/" | grep -oE '<script id="__NEXT_DATA__"[^>]*>[^<]+' | sed -E 's/^[^>]*>//' | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{const j=JSON.parse(s);console.log(JSON.stringify({buildId:j.buildId,page:j.page,runtimeConfig:j.runtimeConfig,keys:Object.keys(j.props||{})},null,2));}catch(e){console.log("not pages-router __NEXT_DATA__:",e.message)}})'
# App Router：数一下 RSC flight 片段并看前 200 字符
curl -sS -m 10 "$TARGET/" | grep -oE 'self\.__next_f\.push\([^\n]+' | head -3 | cut -c1-220
# Workbox：取 sw.js 并抽 precache URL
curl -sS -m 10 "$TARGET/sw.js" -o /tmp/sw.js; grep -oE '"url":"[^"]+"|url:"[^"]+"|__WB_MANIFEST|precacheAndRoute|workbox-[a-z0-9.-]+' /tmp/sw.js | sort -u | head -40
# Vite：抽 __vite__mapDeps 列的 chunk
grep -rhoE '__vite__mapDeps[^;]{0,400}' "$WORK"/ --include='*.js' 2>/dev/null | head -3
```

### S4. 凭据分级扫描（只识别，不调用）

```bash
# 只打印命中类型与位置，不把完整密钥写入日志
grep -rhoE 'AKIA[0-9A-Z]{16}|ASIA[0-9A-Z]{16}|LTAI[A-Za-z0-9]{12,20}|AKID[A-Za-z0-9]{13,20}|sk_live_[0-9A-Za-z]{16,}|sk-[A-Za-z0-9_-]{20,}|ghp_[A-Za-z0-9]{30,}|xox[bp]-[A-Za-z0-9-]{10,}|-----BEGIN [A-Z ]*PRIVATE KEY-----|pk_live_[A-Za-z0-9]{20,}|AIza[0-9A-Za-z_-]{30,}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}' "$WORK"/ --include='*.js' --include='*.map' --include='*.json' 2>/dev/null | sed -E 's/(.{8}).*/\1…<truncated>/' | sort -u
# 只读身份验证（需明确授权且仅用于确认归属）：
# aws sts get-caller-identity --no-cli-pager   # 仅在授权范围内用临时凭据执行，不列桶/不写对象
```

### S5. 微信小程序请求入口提取（解包后目录）

```bash
# 假设已解包到 ./wxapp（详见 wechat-miniprogram-wxapkg-audit）
grep -rhoE 'https?://[A-Za-z0-9._/-]+|/api/[A-Za-z0-9._/-]+|wx\.request|wx\.cloud\.callFunction|uni\.request|Taro\.request|appid[^,;]{0,60}|env[^,;]{0,60}' ./wxapp --include='*.js' --include='*.json' | sort -u | head -80
# 页面路由与分包
cat ./wxapp/app.json 2>/dev/null | head -60 || cat ./wxapp/app-config.json 2>/dev/null | head -60
```

### T1. 三态判定

| 状态 | 条件 |
|---|---|
| `confirmed` | 拿到可解析的 v3 map 且 `sourcesContent` 还原出源码（含内部接口/凭据）；或 bundle 中出现长期高危凭据且能对应到服务端权限；或 Workbox 清单暴露未授权敏感路由并可只读访问 |
| `ruled_out` | `.map` 返回 HTML/404 兜底、`version!=3`、`sourcesContent` 为空且无源码；凭据仅为公开嵌入 Key 且权限受限 |
| `open_proof_gap` | 只拿到 chunk 名称/API 路径、只看到 Key 前缀无法确认归属或过期时间、map 是历史构建 |

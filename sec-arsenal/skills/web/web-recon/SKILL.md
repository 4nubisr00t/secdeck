---
name: web-recon
description: 侦察子Root：被动/主动资产测绘、指纹栈与代理链识别、接口文档与隐藏路径发现，输出攻击面清单
---

# 资产侦察与攻击面测绘（web-recon）

## 适用边界

- **适用**：进入一个目标的第一步——把分散的 URL / 域名 / 页面 / JS / 响应头收拢成**标准化攻击面清单**；需要指纹栈（框架、中间件、WAF、CDN、反向代理）判断"这是什么";需要发现 API 文档与隐藏管理路径。
- **不适用**：已经拿到清单并在做漏洞验证 → `strat-blackbox-hunt`；只看某一类漏洞的精细测试 → 对应验证技能（`web-auth-session` / `web-business-logic` / `web-injection-rce` / `web-ssrf-xxe-deser`）；大范围根域/品牌种子测绘 → `fofa-lite-asset-recon` + `web-search-recon`。
- **本节点只做"测绘"，不做"打点"**：不发送漏洞 payload，不尝试绕过；把可疑面标注出来交给下游验证节点。

## 核心原理

侦察的产出不是"一堆 URL"，而是**可被下游直接消费的清单**：每条资产带"存活状态、指纹、可达性、暴露面类别、风险提示"。原则：**先被动后主动、先轻后重、先看响应头再加 path**；同一资产不重复探测；每一步留下 `tool + 输入 + 时间 + 结果文件` 以便回溯。

```
口令：scope → subdomains(被动) → alive(httpx) → fingerprint(tech/waf/cdn) → paths/docs(ffuf/JS) → inventory.json
                                              ↘ 命中组件版本 → kb_search → 交给下游验证
```

## 1. 被动枚举（不接触目标）

| 来源 | 命令 | 说明 |
|---|---|---|
| 子域（证书透明） | `curl -s "https://<ct-source>/?q=%25.target.example&output=json" \| jq -r '.[].name_value' \| sort -u` | 最稳的被动源，合并到 `subs.txt` |
| 子域（聚合） | `subfinder -d target.example -o subs.txt` | 多源聚合 |
| 历史 URL | `gau target.example \| anew urls.txt` | 历史归档 URL |
| 被动 DNS | amass 被动模式 / 被动 DNS 源查询域名解析记录 | 只读 |
| 公开资产索引 | 域名/证书/ASN 关联查询（FOFA 式免费源或自带测绘库） | 用于补全 IP↔域名关系 |
| 路径（历史） | `waybackurls target.example \| anew urls.txt` | 老 URL 往往藏着旧接口 |

被动结果先落 `passive.txt`，再与主动结果合并去重（统一小写、去默认端口、去重复斜杠）。

## 2. 主动探测（轻量、可回放）

```bash
# 存活探测（先确认可达，再谈指纹）
cat subs.txt | dnsx -a -resp -o resolved.txt
cat resolved.txt | httpx -sc -title -tech-detect -cdn -server -json -o alive.jsonl

# 端口面（仅清单骨架，不深扫）
nmap -sV --top-ports 200 -T3 -iL targets.txt -oG ports.gnmap

# URL 收集
gau target.example | anew urls.txt
cat alive.jsonl | jq -r '.url' | xargs -I{} sh -c 'curl -s -D - -o /dev/null {}' | head
```

判定：`alive.jsonl` 中 200/301/302/403/401 均算存活（403 往往是被保护的管理面，必须列入清单而非丢弃）。**不扫全端口**，只取常用端口与已出现的端口。

## 3. 指纹栈：技术栈 / WAF / CDN / 反向代理

| 指纹面 | 看什么 | 命令/位置 |
|---|---|---|
| 框架/服务端 | `Server`、`X-Powered-By`、`X-AspNet-Version`、`Via`、Set-Cookie 名（`JSESSIONID`→Java、`PHPSESSID`→PHP、`SESSIONID`→Flask/Django 变体） | `curl -sI https://target.example` |
| 前端框架 | 页面骨架 `__NEXT_DATA__`/`window.__NUXT__`、`data-reactroot`、`ng-app`、打包文件名 | 抓 HTML + JS 文件名 |
| CMS/组件版本 | `<meta name="generator">`、`/wp-json/`、`/vendor/`、`/static/` 文件名与版本号 | 人工看响应 |
| WAF | 拦截页文案/拦截状态码（403 带二维码、`Request blocked`）、`cf-ray` 等边界头、`X-WAF-*` | 看 403 响应体，非 payload 探测 |
| CDN | `CF-RAY`、`x-cache`、`via`、`X-Served-By`、`X-CDN`、DNS CNAME 指向 | `curl -sI` + `dig` |
| 反向代理/网关 | `Server: nginx`、`X-Proxy-*`、`X-Forwarded-For` 回显、路由前缀 | 对比响应头 |
| 规则库 | nuclei-template 的分类器（`http/technologies/*`、`http/misconfiguration/*`）仅取**分类目录**作为指纹关键词与版本对照 | 见下 |

工具：`whatweb https://target.example --color=never`、`httpx -tech-detect -cdn -server`、`nuclei -l targets.txt -tags tech --severity info`（只用 info 级指纹模板）。

**识别后**：
- 确切的组件名+版本 → 立即 `kb_search(query)` 查该版本的暴露面/已知缺陷/默认配置；`kb_show(id)` 取全文后摘判据。
- 只有模糊指纹（如 "nginx 无版本号"）→ 记为 `unknown`，不得据此下结论。
- 命中 CDN/WAF → 记下"边界产品 + 可能被拦截的路径前缀"，供下游选择可达入口，不在本节点做绕过尝试。

## 4. API 文档与隐藏管理路径

```bash
# API 文档/元数据路径（按框架名追加后缀）
for p in openapi.json swagger.json swagger/v1/swagger.json api-docs v2/api-docs v3/api-docs api/swagger.json \
         swagger-ui.html swagger-ui/ docs api/docs .well-known/openid-configuration \
         graphql gql playground api/graphql; do
  curl -s -o /dev/null -w "%{http_code} $p\n" "https://target.example/$p"
done
# 运行时端点（Java 生态常见）
for p in actuator actuator/env actuator/heapdump actuator/mappings actuator/health; do
  curl -s -o /dev/null -w "%{http_code} $p\n" "https://target.example/$p"
done
```

| 信号 | 含义 | 下一步 |
|---|---|---|
| `openapi.json`/`swagger.json` 200 | 拿到完整接口与参数 | 解析进 `inventory.json` 的 `apis[]`，交 `strat-blackbox-hunt` |
| `/v2/api-docs`、`/swagger-ui.html` | Springfox/Swagger UI | 抓映射表，标注版本 |
| `/actuator`、`/actuator/mappings` 200 | Spring Boot 运行时暴露 | 记"敏感端点未授权候选"，交验证 |
| `graphql` 200 且 `{"data":{...}}` | GraphQL 存在 | 交 `web-injection-rce` / `web-auth-session`（并 `kb_search("graphql")`） |
| 401/403 于 `/swagger-ui.html` | 存在但受保护 | 记 `open_proof_gap` 供下游，不当"不存在" |
| `/graphql/playground` 200 | IDE 暴露 | 记入清单 |

**隐藏管理路径**：
```bash
ffuf -u https://target.example/FUZZ -w admin_paths.txt -t 20 -rate 100 \
  -mc 200,204,301,302,401,403 -fs 0 -o hidden.json -of json
```
词表要点（只列骨架）：`admin, manage, manager, console, dashboard, backend, internal, ops, /admin/login, /manage/index, /api/admin, /admin/api, /internal/health, /actuator, /debug, /.git/HEAD, /.env, /backup.zip, /server-status`。
同时从 JS 里扫路由：
```bash
grep -oE '"(/[a-zA-Z0-9_\-./]+)"' *.js | sort -u | grep -iE 'admin|manage|internal|api|console' 
```

**隐藏路径的判定**：200/302 且**非统一 404 页面**才算命中；403/401 记"存在但受保护"；统一 404 的软响应要按"长度/标题/内容相似度"过滤（`-fs`/`-fl`）。

## 5. 输出：标准化攻击面清单

```json
{
  "target": "https://target.example",
  "collected_at": "2026-01-01T00:00:00Z",
  "assets": [
    {"url": "https://target.example", "status": 200, "title": "...", "tech": ["java", "spring-boot", "tomcat"], "cdn": "unknown", "waf": "unknown"}
  ],
  "apis": [{"method": "GET", "path": "/api/orders/{id}", "source": "openapi.json", "auth": "bearer", "params": ["id"]}],
  "docs": [{"path": "/openapi.json", "status": 200, "type": "openapi"}],
  "hidden": [{"path": "/admin/", "status": 403, "protected": true}],
  "exposure_notes": [
    {"item": "/actuator/env", "basis": "HTTP 200 + JSON 字段", "hint": "未授权信息暴露候选"},
    {"item": "spring-boot 2.6.3", "basis": "X-Powered-By", "hint": "查 KB 版本默认端点"}
  ],
  "coverage": {"subdomains": 34, "alive": 21, "urls": 512, "ffuf_tested": 1200, "ffuf_hit": 28, "not_tested": ["..."]}
}
```

## 工具与 KB 查表时机

- `kb_search(query)`：指纹**出现确切版本**时立刻查（例：`kb_search("spring boot 2.6.3 actuator 暴露")`、`kb_search("nginx alias 路径穿越 配置")`、`kb_search("jwt 算法 none 校验")`、`kb_search("graphql introspection 开启")`）；WAF/CDN 命中时查该产品的行为特征以解释响应头。
- `kb_show(id)`：对要写进 `exposure_notes` 的条目取全文，摘出"判据"；避免凭记忆写 CVE。
- `load_skill(name)`：自身如需展开 JS 路由或深度打点，可按需 `load_skill("web-js-api-mining")`；派发下游验证节点时直接通过 `subagent_spawn(..., skills=[...])` 绑定 `web-auth-session` / `web-business-logic` / `web-injection-rce` / `web-ssrf-xxe-deser`，不必预加载下游技能。
- 时机汇总：①被动结果合完后查"目标域名历史特征"；②指纹确版后查组件；③文档/actuator 命中后查"敏感端点未授权"；④输出清单前查一次"该框架默认路径清单"补缺。

## 领域自然分裂点

**新开房间**（`subagent_spawn(board_scope="new", skills=[...])`）——触发：①域名/子域数量 ≥50，需按资产分组并行；②需要独立探测面：管理端口、内部网段、移动端 API 前缀各自成一个面；③API 文档解析量大（>200 接口）；④路径爆破与 JS 提取可并行且互不依赖；⑤需要长时运行的字典扫描。
绑定建议：`web-recon`（指纹/目录分片面，配合 `kb_search` 查组件 CVE）；`web-js-api-mining`（JS 与隐藏接口面）；`strat-blackbox-hunt`（多模块综合打点）。

**同房间分叉**（`subagent_fork`）——触发：①同一响应头有两种解释（CDN 还是自建反代）；②怀疑站点 A 与站点 B 是同一套后端（需要并行取证）；③WAF 拦截 vs 应用 403 的判定需要复核。
分叉只带各自假设与同一目标上下文，交回结论由本节点合并。

## 三态验收标准

| 状态 | 判定要求 | 必须给出 |
|---|---|---|
| `confirmed` | 可复现的实测证据：该 URL/接口/文档端点返回 200 且内容符合预期（JSON/HTML 结构），或指纹由确切版本字符串证实 | 请求命令、响应片段（脱敏）、判定依据 |
| `ruled_out` | 观测到**确切**否定：DNS 无解析、连接被拒、明确 404 且无软响应、WAF 拦截页而非应用响应 | 响应/状态码、为什么不是目标 |
| `open_proof_gap` | 被 403/WAF 拦截、需登录态、需等待、外网不可达等导致未判定 | 保留探测命令 + 缺口说明 + 下一步 |

**禁止静默丢弃**：403/401 不得写成"不存在"，只能写 `open_proof_gap` 或列入 `hidden.protected=true`。

**常见误报排除**：
- 通配 404（任意路径都回 200 或同样页面）→ 用 `-fs` 或内容相似度过滤后仍算命中才记；
- 缓存/CDN 边缘页、默认 Nginx 欢迎页 → 读到"nginx"不等于目标框架是 nginx（可能是前置代理）；
- 仅 `Server` 头无版本、或版本字符串可被伪造 → 记 `unknown`，不据此下结论；
- 历史 URL 返回 200 但内容是前端 SPA 兜底页 → 记"SPA 路由"，不当真实接口；
- 证书透明里有子域但 DNS 已不解析 → 记 `ruled_out`（无解析）。

## 验证与完成检查清单

- [ ] `passive.txt` 与 `alive.jsonl` 已合并去重，每条资产有 status 与 tech。
- [ ] 指纹：服务端头、前端框架、CMS 版本、WAF、CDN、反代六项都有结论或 `unknown`。
- [ ] 文档面：openapi/swagger/api-docs/graphql/actuator 全测过，200/401/403 都有记录。
- [ ] 隐藏路径：ffuf 结果以"非软 404"为准，403 记"存在但受保护"。
- [ ] `inventory.json` 已生成，`coverage` 写明测了哪些、没测哪些。
- [ ] 每条 `exposure_notes` 附判据（响应片段或头部）与 KB 引用。
- [ ] 下游交接已带上：清单路径、未决缺口、建议验证技能名。

## 下游交接（交到哪个验证节点）

| 清单里的信号 | 交给 | 交接内容 |
|---|---|---|
| 含 `id`/`userId`/`orgId` 的对象接口、两账号可各建对象 | `web-auth-session` | 接口行 + 参数 + 两账号 |
| 状态机、金额、库存、审批、优惠券 | `web-business-logic` | 流程步骤 + 相关接口 |
| 带 `url`/`callback`/`webhook`/`imageUrl` 的接口 | `web-ssrf-xxe-deser` | 参数名 + 端点 + 回显方式 |
| 反射/存储点、SQL/SSTI/命令/上传/导出报表 | `web-injection-rce` | 参数 + 上下文 |
| JWT/OAuth/会话 Cookie/登录接口 | `web-auth-session` | Token 样例（脱敏）+ 流程 |
| GraphQL 端点 | `web-injection-rce` / `web-auth-session` | 端点 + introspection 结果 |
| 版本命中已知缺陷的组件 | `strat-blackbox-hunt` + `kb_search` | 版本字符串 + KB 引用 |
| 受保护的管理面（401/403） | `strat-blackbox-hunt` | 路径 + 响应 + 缺口说明 |

每条交接都必须是**三态已判定**的条目；未判定的走 `open_proof_gap` 并附探测命令，不得只甩一份原始扫描输出。

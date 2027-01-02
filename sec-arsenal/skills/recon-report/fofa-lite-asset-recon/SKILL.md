---
name: fofa-lite-asset-recon
description: 0 元版 FOFA 式资产测绘：从种子域名出发，用免费 CT/被动 DNS 数据源扩子域，DNS 解析，HTTP 存活/标题/Server/favicon 指纹，ASN/地理位置归一化，输出 assets.csv
whenToUse: 已有一批域名种子（来自 web-search-recon 或用户提供），需要展开成资产台账时；没有 FOFA/Shodan/Quake API Key 时使用
role: recon
enabled: true
---

# FOFA-Lite 资产测绘（0 元版）

输入一个或多个根域名，输出接近 FOFA 字段的资产表：`host / ip / status / http_status / title / server / final_url / favicon_mmh3 / asn / org / country / city / sources`。

不依赖付费 API Key。

## 数据源（全部免费）

| 阶段 | 来源 | 说明 |
|---|---|---|
| 子域发现 | crt.sh | 证书透明日志，`%25.<domain>` 查询 |
| 子域发现 | certspotter | 免费 CT 接口，展开 `dns_names` |
| 子域发现 | subdomain.center | 免费子域 API |
| 子域发现 | hackertarget hostsearch | 免费 passive DNS |
| 子域发现 | rapiddns | 免费子域页面，HTML 正则提取 |
| DNS | 本机 `socket.getaddrinfo` | A/AAAA 解析，记录全部 IP |
| 存活 + 指纹 | HTTP/HTTPS 直连 | 状态码、标题、Server、最终 URL、favicon mmh3 |
| ASN/归属 | ip-api.com batch | 免费，每批 ≤100 IP |
| 历史 URL | Wayback CDX（可选，手工调用） | `https://web.archive.org/cdx/search/cdx?url=<domain>&output=json` |

失败是常态：crt.sh 会 502、certspotter 会 503、公共 API 会限流；脚本已对多个 provider 并发采集并自动重试。

## 用法

```powershell
# 单个根域名
python "<BaseDir>/scripts/fofa_lite.py" --domain example.com --max-subs 120 --threads 16

# 种子清单（一行一个根域名，来自 web-search-recon 的 seeds.txt）
python "<BaseDir>/scripts/fofa_lite.py" --input seeds.txt --out "<工作区>/recon-out"

# 可选参数
--max-subs 300      # 子域上限，防止大域爆炸
--no-asn            # 跳过 ip-api 归属查询
--out <dir>         # 输出根目录；实际结果在 <out>/<domain>/
```

输出：

- `<out>/<domain>/assets.csv` — 资产台账
- `<out>/<domain>/subdomains.txt` — 合并去重后的主机名
- `<out>/<domain>/summary.md` — 统计与 provider 状态

## 指纹 / 同站 pivot（新增）

三个附加脚本把“资产表”升级成“技术栈同站发现”：

```powershell
# 1) 对 assets.csv 或域名清单做技术栈/框架指纹
python "<BaseDir>/scripts/fingerprint.py" --input domains.txt --out fingerprints.csv

# 2) 聚类：favicon_mmh3 / template_hash 高置信；framework / cms 中置信；stack 低置信
python "<BaseDir>/scripts/cluster.py" fingerprints.csv --out clusters.csv --min-size 2

# 3) 生成同站搜索 query（并可选执行，走免费搜索）
python "<BaseDir>/scripts/pivot.py" fingerprints.csv --keyword "示例行业词" --dry-run
python "<BaseDir>/scripts/pivot.py" fingerprints.csv --keyword "示例行业词" --run --max-queries 20
```

`pivot.py` 生成的搜索式来自：

- `related:<host>`（相似站点）
- `intitle:"<title>" -site:<host>`（同标题模板，排除自身）
- `intitle:"<keyword>" "<framework|cms|distinctive lib>"`（框架/技术栈 + 行业词）
- `intitle:"<keyword>" "<meta generator>"`（CMS/生成器）
- `inurl:"<app-specific path>"`（同一套程序的静态路径/入口）
- `"<keyword>" intext:"<title>"`（标题 + 行业词）

这些 query 由 `scripts/free_search.py` 执行（DDG → Startpage → Google → Brave → Yahoo），结果写入 `*_pivot_candidates.csv`，需人工复核 `flag=bad` 之外的候选，再喂回 `fofa_lite.py` 继续扩展。

## 与 web-search-recon 串联

```text
web-search-recon：笼统目标 → 多语言搜索 → 种子域名 seeds.txt
        │
        ▼
fofa-lite-asset-recon：seeds.txt → 子域/CT → DNS → HTTP 指纹 → assets.csv
        │
        ▼
fingerprint.py → 技术栈/框架/CMS/favicon → cluster.py（同指纹/同模板聚类）
        │
        ▼
pivot.py → 同框架/同模板搜索式 → free_search.py → 候选兄弟站 → 再跑 fofa_lite.py
```

## FOFA 字段近似度

| FOFA 字段 | 本工具 | 备注 |
|---|---|---|
| domain / host | `host` | 来自 CT + passive DNS + apex |
| ip | `ip` / `ips` | DNS 全部 IP |
| port | 默认 80/443 隐式 | 未做端口扫描；需要时接 `web-recon` / `nmap` |
| protocol | `final_url` 的 scheme | https/http |
| title | `title` | HTTP 标题 |
| server | `server` | HTTP Server 头 |
| icon_hash | `favicon_mmh3` | mmh3(base64(favicon))；可做同图标聚类 |
| icp / cert | 未内置 | 用 crt.sh 或 ICP 数据库另行补 |
| asn / org | `asn` / `org` | ip-api |
| country / city | `country` / `city` | ip-api |
| 存活/状态 | `status` / `http_status` | alive / alive_cf / dns_fail / timeout / server_error |

## 已知限制

- 这是**种子驱动**的测绘，不是全球索引：输入根域名决定覆盖范围。
- 未做全端口扫描、服务 banner、TLS 证书解析（可接 `web-recon`）。
- 公共数据源会限流；provider 报错时结果可能不完整，summary 里会列明。
- favicon 只取 `/favicon.ico`，未解析 HTML `<link rel="icon">`；可用 `favicon_mmh3` 做初步聚类。
- 所有主动探测只做低影响 GET，不做登录、绕过或漏洞验证。

## 下一步升级

- 需要端口/服务识别：接 `web-recon`（`nmap` / `naabu` + `httpx`）。
- 有外部测绘 Key / MCP 时：通过 `list_mcps` 挂载外部测绘 MCP（FOFA/Shodan/Hunter/ZoomEye/Quake）补全端口/服务/证书字段。
- 需要证书 SAN 反查：直接查 crt.sh；需要历史 URL：调 Wayback CDX。

## 领域自然分裂点

- **当需要多个种子域并行测绘时**：可按根域 `subagent_spawn(board_scope="new", label="recon-<根域>", skills=["fofa-lite-asset-recon"])` 各开一个资产测绘子房，每个子房只吃 `seeds.txt` 里属于自己的根域，避免单节点把十几套 CT/DNS 输出全吞进上下文。
- **当 `assets.csv` 产出并聚类后（`clusters.csv` 已生成）**：按集群（同 favicon_mmh3 / 同 framework / 同 CMS）拆成阶段 1 评估节点，让每个子房认领 1 个集群做「存活复核 + 技术栈确认 → 交给 `web-recon` / `web-js-api-mining`」，不要在测绘房内直接开始漏洞验证。
- **当 `pivot.py --run` 产出候选兄弟站**：先由父房做一次「资产归属 / 授权范围」复核再回喂 `fofa_lite.py`，产物落在新目录，不与首轮 `assets.csv` 混写。
- **同房平行分叉**：对同一根域同时想验证「CT 覆盖是否完整」与「passive DNS 覆盖是否完整」，用 `subagent_fork` 同房分叉，各自只跑一个 provider 子集再合并去重。

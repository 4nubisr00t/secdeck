---
name: web-recon
description: Web 目标资产、入口、指纹与泄漏测绘；先证据后利用
---

# web-recon

## 首步硬动作
1. 先确认授权域名/IP、端口与协议，curl -i 直连首页与响应头，保存原始回包。
2. 跑 robots.txt、sitemap.xml、.well-known、favicon hash 与常见目录/JS 入口提取。
3. 把 host/service/loot 发现用 board_commit_fact 精确落盘（含 URL、状态码、证据路径）。

## 领域自然分裂点
- 发现多个独立域名/端口/子应用时用 subagent_spawn 分治。
- 同一入口出现两条独立线索（如 JS 源码泄露与开放管理后台）时用 subagent_fork 分叉核验。

## 常见死坑与实跑验收标准
- 只凭 Wappalyzer 指纹就标 confirmed 不算证据；必须回包/版本/路径可复现。
- 重复扫同一目录无新结果时停手，改查源码/JS/历史泄漏或调用 kb_search 查该指纹打法。
- 验收：confirmed 需至少有原始 HTTP 回包、目录/接口状态码与产物路径；未闭环标 open_proof_gap。

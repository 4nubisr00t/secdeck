---
name: web-source-audit
description: Web 源码/接口与依赖漏洞审计，从污点源到危险 sink
---

# web-source-audit

## 首步硬动作
1. 先列路由、鉴权中间件、序列化与危险 sink（exec/eval/query/模板/文件读写）。
2. 从用户可控输入反向追踪到 sink，记录文件路径、行号和可控性证据。
3. 将源码证据与动态复现结果同时写入 board_commit_fact(doc 保存行号与调用链)。

## 领域自然分裂点
- 多个独立模块/依赖漏洞面用 subagent_spawn 分工审计。
- 同一 sink 存在配置绕过与代码注入两个假设时用 subagent_fork 分叉复核。

## 常见死坑与实跑验收标准
- 静态看到的 sink 未必可达，必须确认路由/鉴权/输入过滤链；无动态证据标 open_proof_gap。
- 依赖版本命中 CVE 仍需核实调用方式，先 kb_search 查该 CVE 的前置条件。
- 验收：confirmed 需源码行号 + 可达调用链 + 动态最小复现或明确配置证据。

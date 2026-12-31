---
name: web-injection-rce
description: SQLi/NoSQLi/命令注入/SSTI/模板与文件包含等注入到 RCE 验证
---

# web-injection-rce

## 首步硬动作
1. 先做基线请求并记录参数、响应差异与数据库/模板报错。
2. 用最小无害探针（布尔/时间/带外回连）确认注入点，再逐步到读取或命令执行。
3. 每一步 payload、回包与产物写入 board_commit_fact，真实 RCE 需记录命令输出。

## 领域自然分裂点
- 多个独立参数/协议（GET/POST/Header）各自可疑时用 subagent_spawn 分点验证。
- 同一参数存在布尔盲注与 SSTI 两条路径时用 subagent_fork 分叉避免混淆证据。

## 常见死坑与实跑验收标准
- 撞到 WAF 就重复同一 payload 无效，改用编码/分块/注释混淆前先 kb_search 查中间件绕过。
- 禁止无授权地破坏数据或落地持久后门；验证执行只做只读命令（id/whoami）。
- 验收：confirmed 需可重复的命令回显/带外回连或数据库内容证据；只有报错无利用证明只能标 hypothesis/open_proof_gap。

---
title: SQL 注入三门控差分验证法
category: 01-Web
tags: [sqli, web, bypass, three-gate]
verified: true
---

# SQL 注入三门控差分验证法

- **观察信号**：单引号触发 500 报错、布尔 `AND 1=1` vs `AND 1=2` 长度/状态码差异、或延时 `SLEEP(3)` 稳定增加 3000ms。
- **适用条件**：任意存在参数拼接的 SQL 查询入口（GET/POST/JSON/Header）。
- **方法要点**：
  1. **Baseline**：记录正常响应状态码、字节长度、正则特征与 RTT。
  2. **True/False Probe**：注入等价真/假条件比较 HTTP Diff。
  3. **Confirmed 归档**：保存完整请求与响应差异至 `artifacts/`，严禁仅凭报错关键字未复核即下 Confirmed 结论。

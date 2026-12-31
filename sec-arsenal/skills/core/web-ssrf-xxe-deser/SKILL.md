---
name: web-ssrf-xxe-deser
description: SSRF、XXE、反序列化与 URL/文件解析类漏洞验证
---

# web-ssrf-xxe-deser

## 首步硬动作
1. 标记所有接收 URL、XML、对象流或回调地址的入口，先做本机回连/无害 DNS 探测。
2. 验证云元数据、内网端口与协议 gopher/file/expect 的可达边界，记录响应差异。
3. 把目标内部资产或可控回连证据落盘为 vuln/loot。

## 领域自然分裂点
- SSRF 内网多个服务/端口各自独立时用 subagent_spawn 并行探测。
- 同一参数同时怀疑 XXE 与反序列化时用 subagent_fork 分叉构造最小 PoC。

## 常见死坑与实跑验收标准
- 只收到 DNS 回连不等于拿到内部数据，要区分盲 SSRF 与可读 SSRF。
- 反序列化链反复失败先停手，调用 kb_search 查目标库/版本已知 gadget，勿机械重放同一 payload。
- 验收：confirmed 需内部服务回包、外带数据、OOB 唯一 token 或可复现 PoC；盲探测只能标 open_proof_gap。

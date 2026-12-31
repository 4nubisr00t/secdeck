---
name: cloud-k8s-audit
description: 云服务、Kubernetes、容器与元数据接口权限审计
---

# cloud-k8s-audit

## 首步硬动作
1. 确认云厂商/集群版本、当前身份权限与可访问的元数据/API 端点。
2. 枚举 ServiceAccount、RBAC、Secret、节点与容器逃逸面，记录只读证据。
3. 把权限边界、可读密钥与越权路径写入 board_commit_fact(kind=vuln/cred)。

## 领域自然分裂点
- 多个命名空间/云账号独立审计用 subagent_spawn 分治。
- 同一权限有 RBAC 误配与 token 泄露两条路线时用 subagent_fork。

## 常见死坑与实跑验收标准
- 只读枚举优先，禁止无授权创建集群资源或触发大规模重启。
- metadata 169.254.169.254 仅限授权目标；重复相同 API 401/403 时停下换身份或查 kb_search。
- 验收：confirmed 需实际 API 返回、权限证明与最小复现命令，不能只凭版本号。

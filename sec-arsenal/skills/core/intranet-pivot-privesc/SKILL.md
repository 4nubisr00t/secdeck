---
name: intranet-pivot-privesc
description: 内网横向、权限提升、凭据复用与服务探测
---

# intranet-pivot-privesc

## 首步硬动作
1. 先记录当前主机权限、用户、网络接口、路由与可读凭据。
2. 枚举本地服务、SUID/服务配置/定时任务与内网可达端口，建立最小攻击图。
3. 把新主机、权限与凭据证据写入 board_commit_fact(kind=host/cred)。

## 领域自然分裂点
- 多个内网网段/主机独立探测时用 subagent_spawn 并行。
- 本地提权与横向移动两条路线互不依赖时用 subagent_fork 分叉。

## 常见死坑与实跑验收标准
- 禁止执行破坏性提权或清理日志；每一步只读验证并保留回退。
- 同一服务口令反复失败即停手，避免锁定账号；先 kb_search 查产品默认配置。
- 验收：confirmed 需实际命令回显、新权限身份或内网服务回包，不能仅凭端口开放。

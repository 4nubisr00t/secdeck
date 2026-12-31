---
name: forensics-disk-mem
description: 磁盘镜像、内存转储、日志与时间线取证
---

# forensics-disk-mem

## 首步硬动作
1. 记录镜像哈希并只读挂载/复制，先看分区、文件系统类型与关键日志。
2. 用 volatility/strings/grep 针对进程、网络、注册表/历史记录提取 IOC。
3. 把时间线与关键证据路径写入 board_commit_fact(doc)。

## 领域自然分裂点
- 内存、磁盘、网络日志三条独立取证线用 subagent_spawn 分治。
- 同一 IOC 存在多个可能进程/文件来源时用 subagent_fork 分叉印证。

## 常见死坑与实跑验收标准
- 先保全证据，禁止直接挂载写入或随意删除临时文件。
- 大转储不要整文件读入上下文，使用 offset/limit 与落盘 spill；两次扫描无命中改换插件。
- 验收：confirmed 需哈希、可复现命令、明确文件/内存偏移或时间线闭环证据。

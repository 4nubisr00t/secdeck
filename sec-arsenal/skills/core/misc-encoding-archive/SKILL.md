---
name: misc-encoding-archive
description: 编码、压缩包、协议数据与杂项 CTF 线索解码
---

# misc-encoding-archive

## 首步硬动作
1. 先识别文件魔数与编码特征，记录基线 bytes/base64/hex。
2. 逐层解码/解包并保留每一步中间产物与命令。
3. 将解码链与最终明文写入 board_commit_fact(kind=loot/flag)。

## 领域自然分裂点
- 多个独立压缩包/编码层互不依赖时用 subagent_spawn 并行。
- 同一密文有古典密码与现代加密两种假设时用 subagent_fork 分叉。

## 常见死坑与实跑验收标准
- 不要反复运行同一无输出解码命令；先确认编码方向与字节序。
- 压缩包密码爆破需控制速率并记录字典来源；无进展查 kb_search。
- 验收：confirmed 需解码链每步可复现并得到明确明文/flag；仅有可疑编码标 open_proof_gap。

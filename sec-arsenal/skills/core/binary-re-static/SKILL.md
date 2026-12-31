---
name: binary-re-static
description: 二进制/固件静态逆向、反编译、去混淆与符号恢复
---

# binary-re-static

## 首步硬动作
1. 先 file/checksec/strings/readelf 识别架构、保护与关键字符串。
2. 优先用反编译 MCP/工具定位 main、校验函数与交叉引用，记录地址/偏移。
3. 把偏移、函数名、伪代码与结论写入 board_commit_fact(doc)。

## 领域自然分裂点
- 多模块/多阶段解密链互相独立时用 subagent_spawn 分头分析。
- 同一校验存在算法逆向与 patch 绕过两种假设时用 subagent_fork 分叉。

## 常见死坑与实跑验收标准
- 不要长时间裸读大段汇编，先找字符串/XREF 再局部反编译。
- 静态结论需动态验证（gdb/模拟器/复现脚本）；重复同一工具无进展改路径。
- 验收：confirmed 需地址/函数/偏移与动态复现或算法推演闭环证据。

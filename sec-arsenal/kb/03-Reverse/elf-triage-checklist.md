---
title: ELF 二进制快速分诊清单
category: 03-Reverse
tags: [reverse, elf, checksec, triage]
verified: true
---

# ELF 二进制快速分诊清单

1. `file <bin>` 与 `checksec --file=<bin>` 确认架构、PIE/Canary/NX/RELRO。
2. `strings -n 6` 与 `readelf -s` 快速定位 `flag` / `strcmp` / `ptrace` 反调试。
3. 对去符号二进制优先追踪 `main`（`__libc_start_main` 第一参数）及虚表交叉引用。

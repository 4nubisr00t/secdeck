---
title: Glibc 2.31-2.39 Tcache Poisoning 速查
category: 02-Pwn
tags: [pwn, heap, tcache, safe-linking, glibc]
verified: true
---

# Glibc 2.31-2.39 Tcache Poisoning 速查

- **Glibc <= 2.31**：无 Safe-Linking，UAF/Double Free 可直接改写 `tcache->next`。
- **Glibc >= 2.32**：引入指针异或加密 `protect_ptr(pos, ptr) = (pos >> 12) ^ ptr`，需先泄露堆地址。
- **Glibc >= 2.35**：`__free_hook` / `__malloc_hook` 移除，改打 `_IO_2_1_stdout_` FSOP（House of Apple2）或栈返回地址。

---
title: RSA 共模攻击与 Wiener 低解密指数攻击
category: 04-Crypto
tags: [crypto, rsa, math, sagemath]
verified: true
---

# RSA 共模攻击与 Wiener 低解密指数攻击

- **共模攻击条件**：同一明文 `m` 在相同模数 `N` 下被两个互质公钥指数 `(e1, e2)` 加密。
- **解法**：扩展欧几里得求 `s1 * e1 + s2 * e2 = 1`，则 `m = (c1^s1 * c2^s2) mod N`（负指数用 `pow(c, -1, N)` 求逆）。

---
id: block-stream-hash-and-prng-matrix
title: "分组/流/哈希与 PRNG 攻击矩阵：ECB 重排、CBC bit-flipping/Padding Oracle、CTR/GCM nonce 复用、长度扩展、MT19937/LCG/时间种子/ECDSA k 复用"
category: 04-Crypto
subcategory: symmetric-hash-prng
granularity: matrix
summary: "ECB 块重排与字节枚举、CBC bit-flipping 与 Padding Oracle 预算估算、CTR/GCM nonce 复用恢复密钥流/认证密钥 H、Merkle-Damgård（MD5/SHA1/SHA256）长度扩展前提、Python MT19937（624 状态）/Java 48-bit LCG/时间戳种子/ECDSA 重复 k 恢复私钥公式与复核片段。"
prerequisites:
  - "已获授权 CTF/靶场或自有样本；只对本地或隔离服务做密码学验证，不攻击真实生产加密服务"
  - "先明确算法、模式、块大小、IV/nonce 生成方式、填充方案与是否有 MAC（Encrypt-then-MAC 与 MAC-then-Encrypt 结论不同）"
  - "准备 Python + pycryptodome/gmpy2、sage（可选）、hashpump/hlextend、randcrack 或自写恢复脚本"
reliability: high
tags: [crypto, aes, ecb, cbc, bit-flipping, padding-oracle, ctr, gcm, nonce-reuse, keystream, ghash, merkle-damgard, length-extension, md5, sha1, sha256, mt19937, java-random, lcg, timestamp-seed, ecdsa, nonce-reuse-k, prng]
sources:
  - "hack-skills/skills/symmetric-cipher-attacks/SKILL.md"
  - "hack-skills/skills/hash-attack-techniques/SKILL.md"
  - "hack-skills/skills/rsa-attack-techniques/SKILL.md"
  - "hack-skills/skills/classical-cipher-analysis/SKILL.md"
  - "PayloadsAllTheThings/Crypto/README.md"
  - "PayloadsAllTheThings/Insecure Randomness/README.md"
---

## 精确特征 / 触发判据（版本差异矩阵、结构体偏移表、常量魔数、识别特征或前提条件）

### 1. 分组密码模式与判据矩阵

| 模式 / 缺陷 | 输入形态特征 | 定量前提 | 判据 / 利用步骤 | 误报边界 |
|---|---|---|---|---|
| ECB 模式 | 密文为块大小倍数；相同明文块产生相同密文块；常见 16 字节（AES）/8 字节（DES/3DES、Blowfish） | 攻击者可控明文前缀，且能与未知明文拼接在同一加密请求中 | 发送 32+ 个相同字节，观察密文是否出现重复块；重排/删除/复制块；逐字节枚举（每字节最多 256 次查询） | 有随机 IV/CBC/CTR 时相同块不再重复；仅一次样本无法判断；块大小需先推断 |
| CBC bit-flipping | `C_i = E(P_i xor C_{i-1})`，IV 作为 `C_0` | 已知明文位置与目标比特；能修改密文/IV；解密端不校验 MAC 或 MAC 在解密之后 | 翻转 `C_{i-1}` 的某比特 → `P_i` 对应比特翻转；`P_{i-1}` 变成随机垃圾（可放在可忽略字段） | 有完整 MAC 且先验 MAC（Encrypt-then-MAC）则不成立；只影响同一块的固定偏移，不能任意改长度 |
| CBC Padding Oracle | 解密接口对"padding 是否正确"给出可区分响应（状态码/错误文案/耗时/后续行为） | 构造任意密文块（可控 IV/C_0）、同一密钥与填充方式（PKCS#7 1..16 字节） | 逐字节猜测中间值 `I = D(C_i)`：修改 `C_{i-1}` 最后字节使 `P_last = 0x01`，枚举 0..255 找有效 padding；再逐字节扩大填充；每块约 `128 × block_size` 量级查询（最后一字节平均 128 次，其余每字节约 256 次，含误判重试） | 错误统一化/限速/超时会让预算不可行；AEAD（GCM）无 CBC padding；Encrypt-then-MAC 先验 MAC 则不暴露 padding |
| CBC IV 可预测/复用 | 同一密钥下 IV 固定或可预测 | 已知一条明文-密文对 | 可伪造首块：`P'_1 = P_1 xor IV xor IV'`；常用于登录态/cookie 首块篡改 | 服务端每次随机 IV 且绑定会话则不成立 |
| CTR 密钥流复用 | `C_i = P_i xor KS_i`，KS 由 `(key, nonce/counter)` 决定 | 同一 key+nonce 加密两条不同明文 | `C1 xor C2 = P1 xor P2`；已知/可猜其中一条明文即可恢复另一条；可篡改任意位 | nonce 递增/随机唯一时不复用；仅同明文重放看不出 |
| GCM nonce 复用 | 同一 key+nonce（96-bit nonce 时 `J0=nonce||0^31||1`）加密两条消息 | 至少两条同 nonce 密文+tag，块长与附加数据可解析 | 先由 `C1 xor C2 = P1 xor P2` 恢复明文；再解 GHASH 方程求认证密钥 `H = E_K(0^128)`（两消息 tag 差是 H 的多项式，可在 GF(2^128) 求根）；得到 H 后可伪造任意消息 tag | 随机 96-bit nonce 且实现正确不复用；nonce 长度非 96 时 `J0` 由 GHASH 派生，需按规范计算 |
| 填充方案错误 | PKCS#7 填充值 = 填充字节数；部分实现接受 0 或多余全零 | 解密端暴露填充校验差异 | 1 字节 `0x01` 到 16 字节 `0x10` 的合法长度不同；padding oracle 的最后一字节枚举依赖 | 有些库把 padding 错误与 MAC 错误统一处理；`PKCS#5` 只针对 8 字节块（DES），AES 用 PKCS#7 |

### 2. 哈希长度扩展（Merkle-Damgård）判据

| 项目 | MD5 | SHA-1 | SHA-256 | SHA-3/BLAKE2/HMAC |
|---|---|---|---|---|
| 是否 Merkle-Damgård | 是 | 是 | 是 | SHA-3（Keccak 海绵）不是；BLAKE2 不是；HMAC 不是 |
| 块大小（字节） | 64 | 64 | 64 | — |
| 输出长度（字节） | 16 | 20 | 32 | — |
| 长度字段编码 | 64-bit little-endian（bit 数） | 64-bit little-endian | 64-bit big-endian | — |
| 典型 MAC 记法 | `mac = MD5(secret ‖ message)` | `SHA1(secret ‖ message)` | `SHA256(secret ‖ message)` | `HMAC(key, msg)` 或 `SHA3(secret‖msg)` 不适用 |
| 前置条件 | 已知原消息与 MAC；secret 长度已知或可枚举（通常 1..64）；MAC 直接是 `H(secret‖msg)` 而非 HMAC/加密包装 | 同左 | 同左 | 不满足则 `ruled_out` |
| 结果 | 可计算 `H(secret‖msg‖glue_padding‖suffix)` 的 MAC，服务端若把该值当 `H(secret‖new_msg)` 校验即可伪造 | 同左 | 同左 | — |
| 工具 | `hashpump`、`hlextend`（Python）或手工实现压缩函数续算 | 同左 | 同左（注意大端长度字段） | — |

### 3. PRNG / 随机数恢复判据

| 目标 | 内部状态 / 算法 | 需要输出 | 恢复公式 / 方法 | 边界 |
|---|---|---|---|---|
| Python `random`（MT19937） | 624 个 32-bit 状态字；tempering 可逆；`getrandbits(32)` 直接给 32-bit 输出；`random()` 由两个 32-bit 拼成 53-bit（高 27 位来自一个、低 26 位来自下一个） | 624 个连续 `getrandbits(32)`（或 312 个 `getrandbits(64)`；`random()` 需按位还原） | 反 tempering 每个输出 → 填回 624 状态 → 后续输出可预测；`randcrack` 可直接喂 624 个 32-bit；`randint(1,n)`/`choice` 只泄露部分位，可用 z3/状态机约束求解 | 调用间隔其他随机消耗需对齐；`getrandbits(k)` k 非 32 时按整块截断，需重建位流；Python 3.11+ 仍为 MT19937 |
| Java `java.util.Random` | 48-bit LCG：`state = (seed ^ 0x5DEECE66D) & ((1<<48)-1)`；`next(bits)=state_after >> (48-bits)`；`nextInt(bound)` 用拒绝采样 | 2 个连续 `nextInt()`（或 `nextDouble` 的高位） | 由两个 32-bit 输出高位爆破低 16 位（2^16）求内部状态，或对 `nextInt(bound)` 用格/枚举；恢复后正向/反向预测（LCG 可逆） | `SecureRandom` 不是该 LCG；`ThreadLocalRandom` 状态算法不同；`new Random()` 若种子为时间戳可直接爆破 |
| Java `Random` 时间种子 | 默认种子来自 `System.nanoTime()` 与唯一化器（现代 JDK），旧实现/显式 `new Random(seed)` 可能是毫秒时间戳 | 一个输出 + 大致时间窗口 | 在 `[t0-Δ, t0+Δ]` 毫秒范围枚举 seed 验证输出；云环境/容器时间可缩小窗口 | 现代 JDK 默认种子熵更高，需已知使用了时间种子（如 `new Random(System.currentTimeMillis())`） |
| PHP `mt_rand`/`mt_srand` | MT19937，PHP 7.1+ 修复实现偏差；`mt_srand(time())` 常见 | 2 个 `mt_rand()` 输出 + 时间窗口 | `php_mt_seed` 爆破种子（时间戳秒级）；获得状态后预测后续 | PHP 8.2 起 `mt_srand` 默认随机种子（不传参时不使用时间）；旧代码常显式 `time()` |
| 通用 LCG（`state = a*state+c mod m`） | m 常为 2^31/2^32/2^48 或素数 | 3~4 个连续输出 | `a = (x3-x2)/(x2-x1) mod m`（m 素数或除以 gcd）；`c = x2 - a*x1`；或解格 | 输出可能被截断高位（只看到 `x >> k`），需格或枚举低位 |
| 时间戳种子/低熵 | `srand(time())`、`Date.now()`、进程启动时间、弱 UUID/验证码 | 一个输出或可验证 token | 枚举秒/毫秒窗口与可能 pid 组合 | 服务器时间未知时先把窗口放宽到数天（秒级种子空间 8.6e4/天，毫秒级需更多线索） |
| ECDSA 重复 nonce k | `s = k^{-1}(z + r*d) mod n`，`r = (kG)_x mod n` | 两条同私钥、同 k 的签名（`r` 相同） | `k = (z1 - z2) * inv(s1 - s2) mod n`；`d = (s1*k - z1) * inv(r) mod n`；验证 `d*G` 公钥 | 只有 `r` 相同才直接成立；k 有偏（高位为 0/短 k）需格（HNP）而非公式；`z` 是消息哈希截断到 n 位 |
| ECDSA nonce 线性相关 | `k2 = a*k1 + b` | 两条签名 | 代入方程解 k1/d（需解线性同余） | 需要已知线性关系 |
| 复用随机数派生密钥/IV | `k = MD5(seed)` 等 | 多个密文/令牌 | 若 seed 可爆破则直接离线验证 | 高熵 seed 不可行 |

### 4. 模式/格式识别线索

| 线索 | 可能结论 |
|---|---|
| Base64 解码后长度为 16 的倍数，重复明文块→重复密文块 | ECB 或确定性加密（SIV/固定 IV） |
| 密文长度随明文变化且为 16 的倍数，首块不同但后续稳定 | CBC/CTR/GCM；看是否有 tag（GCM 末尾 16 字节）、IV 是否前置（16 字节） |
| 错误信息出现 `padding`、`BadPaddingException`、`invalid padding` | 可能 CBC/PKCS#7；若错误可区分则 Padding Oracle 候选 |
| 同一明文每次密文不同、长度相同 | 随机 IV/CTR nonce；确定性 ECB 可排除 |
| Cookie/Token 是 `Base64(IV‖C‖tag)`、`hex` 或 `base64url` | 需按长度拆分：GCM 常见 `12-byte nonce + C + 16-byte tag` 或 `16 IV` |
| 哈希值长度 16/20/32/64 hex 字符 | MD5/SHA1/SHA256/SHA512；结合 MAC 构造判断长度扩展 |

## 核心原理与关键约束（只写决定成败的硬约束与绕过条件）

- **模式决定攻击面**：ECB 泄露的是"块相等"信息，不泄露块内位置；CBC 的 bit-flipping 依赖前一块做异或且会破坏前一块明文；CTR/OFB/CFB 将分组密码变成流密码，nonce 复用等价于密钥流复用；GCM 在 CTR 加密之外还有 GHASH 认证，nonce 复用同时泄露密钥流与认证密钥 H。先把密文按算法块大小/IV/tag 拆清楚再选攻击。
- **Padding Oracle 的核心是"可区分的解密反馈"与"可控密文"**：攻击者不需要密钥，只要能把修改后的 `C_i` 与 `C_{i-1}` 发给解密端点并知道 padding 是否有效。查询预算按块估算：最后一字节平均约 128 次（最坏 256），其余每字节平均约 256 次，一块 16 字节约数千次查询；限速/统一错误/Encrypt-then-MAC 会直接扼杀。不要把"服务端对错误密文返回 500"直接当成 oracle，必须确认同一合法密文返回 200 的对照与错误差异稳定。
- **GCM nonce 复用的恢复路径**：两条同 nonce 消息的密文异或得明文异或；标签差 `T1 xor T2` 是 GHASH 关于 H 的多项式（长度/块数决定次数），在 `GF(2^128)` 上求根得到 H；有了 H 与任意 nonce 的 `J0` 即可为伪造密文计算 tag。若只有一条密文，nonce 复用本身不能直接恢复内容（只能结合已知明文/结构）。
- **长度扩展只针对"秘密前缀 + 确定哈希"**：`H(secret‖msg)` 可续算是因为 Merkle-Damgård 压缩函数以链值（内部状态）为输入，攻击者拿到最终摘要即拿到状态，补上 `msg` 的 glue padding 后继续压缩 suffix。HMAC 有外层密钥哈希、SHA-3 海绵结构、加盐/加密包装都不适用。必须知道或枚举 secret 长度，否则 glue padding 长度不对会导致服务端校验失败。
- **MT19937 是确定性状态机**：624 个 32-bit 输出经反 tempering 就能完全克隆；`random()` 输出 53 位（27+26），`randint`/`choice` 只暴露部分位但有偏约束可用 z3。Python 3.11+ 对 `seed()` 做了更多处理，但 `random` 模块仍用 MT19937；`secrets`/`os.urandom` 才是 CSPRNG。Java `Random` 是 48-bit LCG，`nextInt(bound)` 有拒绝采样，恢复时可先爆破低 16 位或用格；`SecureRandom` 不适用。
- **ECDSA 的致命点是 k 复用/可预测**：同一私钥两条签名若 `r` 相同，`k` 与 `d` 可直接用两条方程解出；若 k 只在部分高位/低位可预测（biased nonce），需格方法（Hidden Number Problem），不是简单公式。验证时用恢复出的 d 计算公钥比对；`z` 记得按曲线阶 n 截断（如 P-256 取哈希左 256 位）。
- **先做参数体检再写利用**：同一段 Base64 可能是 gzip 后的 JSON、带 HMAC 的 cookie、或 AES-GCM 的 `nonce||ct||tag`；先按长度/头/错误行为拆分，再决定是 ECB/CBC/CTR/GCM。把"密文长度是 16 的倍数"当作 ECB 是常见误报。

## 可直接改参的检测 / 复核命令与结构片段（可立即复用的无害检测命令、请求骨架或分析片段）

### B1. ECB 识别与 CBC bit-flip / CTR XOR（Python，本地样本）

```python
from collections import Counter
import base64

def ecb_oracle_detect(encrypt, block=16):
    """encrypt: bytes -> bytes；发送 48 个相同字节，找重复块"""
    ct = encrypt(b"A" * 48)
    blocks = [ct[i:i+block] for i in range(0, len(ct), block)]
    dup = [b for b, n in Counter(blocks).items() if n > 1]
    return {"block": block, "n_blocks": len(blocks), "duplicated_blocks": len(dup)}

def cbc_bitflip(ct: bytes, iv: bytes, offset: int, known_byte: int, want_byte: int, block: int = 16):
    """把 P[offset] 从 known_byte 改成 want_byte；offset 应为 >= block 且只改前一块对应字节"""
    i = offset // block
    j = offset % block
    if i == 0:
        new_iv = bytearray(iv); new_iv[j] ^= known_byte ^ want_byte
        return ct, bytes(new_iv)
    prev = bytearray(ct[(i-1)*block:i*block])
    prev[j] ^= known_byte ^ want_byte
    return ct[:(i-1)*block] + bytes(prev) + ct[i*block:], iv

def ctr_reuse(c1: bytes, c2: bytes, known_p1: bytes | None = None):
    x = bytes(a ^ b for a, b in zip(c1, c2))
    if known_p1 is not None:
        p2 = bytes(a ^ b for a, b in zip(x, known_p1))
        return {"xor": x.hex(), "recovered_p2": p2}
    return {"xor": x.hex()}
```

### O1. CBC Padding Oracle 骨架（仅隔离靶场；带速率限制）

```python
import time, requests
URL = "http://127.0.0.1:8080/decrypt"   # 仅本地靶场端点
BLOCK = 16
S = requests.Session()

def oracle(ct: bytes, iv: bytes) -> bool:
    r = S.post(URL, data={"ct": (iv + ct).hex()}, timeout=5)
    return r.status_code == 200 and "padding" not in r.text.lower()   # 需按真实响应校准
# 说明：仅演示单块最后字节判定逻辑，完整逐字节恢复需按标准算法扩展
# 预算：每块约 128×BLOCK 量级查询；请自觉限速（time.sleep），不要在非授权服务运行
```

### H1. 哈希长度扩展（Python，hlextend 或手工）

```python
# pip install hlextend
import hlextend
for algo, out_len, block in [("md5", 16, 64), ("sha1", 20, 64), ("sha256", 32, 64)]:
    h = hlextend.new(algo)
    secret_len = 8          # 已知或枚举：1..64
    msg = b"user=guest&role=user"
    mac = bytes.fromhex("00" * out_len)  # 换成真实的 H(secret||msg) 十六进制
    # append 想在末尾追加的数据；返回 glue padding 与伪造消息、伪造 MAC
    forged_msg, forged_mac = h.extend(b"&role=admin", mac.hex(), secret_len, raw=msg)
    print(algo, "forged_mac=", forged_mac, "len=", len(forged_msg))
# 注意：需要真实原 MAC；不同算法的长度字段端序由 hlextend 处理；secret 长度未知时逐一枚举验证
```

### P1. MT19937 / Java LCG / ECDSA k 复用

```python
# MT19937：randcrack 需要 624 个 32-bit 输出（如 [random.getrandbits(32) for _ in range(624)]）
# pip install randcrack
from randcrack import RandCrack
import random
rc = RandCrack()
rng = random.Random(12345)
for _ in range(624): rc.submit(rng.getrandbits(32))
print("predict next:", rc.predict_getrandbits(32), "actual:", rng.getrandbits(32))

# Java Random 48-bit LCG：爆破两个 next(32) 输出的低 16 位
A, C, M = 0x5DEECE66D, 0xB, 1 << 48
def java_next(s): return (s * A + C) & (M - 1)
def recover_java(y1, y2):
    for low in range(1 << 16):
        s1 = (y1 << 16) | low
        s2 = java_next(s1)
        if (s2 >> 16) == y2: return s1
    return None

# ECDSA 重复 nonce
def ecdsa_reuse(n, r, s1, s2, z1, z2):
    k = ((z1 - z2) * pow((s1 - s2) % n, -1, n)) % n
    d = ((s1 * k - z1) * pow(r, -1, n)) % n
    return k, d
```

### T1. 三态判定

| 状态 | 条件 |
|---|---|
| `confirmed` | ECB：同一明文块重复出现且重排/枚举可控明文成功；CBC：篡改后目标字段生效或有稳定 padding oracle 恢复明文；CTR/GCM：nonce 复用恢复出可验证的明文/tag；长度扩展：服务端接受伪造 MAC；PRNG：预测值命中后续输出或恢复私钥验证公钥匹配 |
| `ruled_out` | 模式有随机 IV/nonce 且 MAC 先验；错误统一/限速使 oracle 不可用；HMAC/SHA-3；`SecureRandom`/CSPRNG；签名 r 无重复 |
| `open_proof_gap` | 只看到密文长度为块倍数/只推测 ECB、只有单条样本无法验证 nonce 复用、只有哈希格式未确认是 `H(secret‖msg)` |

---
name: crypto-math-oracle
description: CTF密码学：分组模式缺陷、RSA参数攻击、哈希长度扩展、弱随机与oracle交互求解
---

# 密码学与交互 Oracle 解题

## 适用边界
- 适用：CTF 或授权评估中的密码学题目与 oracle 交互——分组密码模式缺陷、RSA 参数弱点、哈希长度扩展、弱随机数、padding/签名/奇偶 oracle；需要把题目条件转成可自动化求解的脚本。
- 不适用：纯编码/古典替换（凯撒、栅栏）等无需数学建模的题；真实生产系统的密钥窃取或侧信道攻击不在本技能范围。
- 前置：先记录题目给的参数（n、e、c、模数长度、分组大小、oracle 交互次数上限），再选攻击路径。

## 核心原理
- 先识别原语与参数，再匹配已知弱点；不要看到 RSA 就上 Wiener，先看 e、d、明文规模与是否有多个模数。
- Oracle 题先建模三件事：能问什么（加密/解密/校验/签名）、返回什么（明文/布尔/错误类型/长度）、限制什么（次数、速率、超时）；交互次数决定攻击能否在限内完成。
- 求解必须可验证：解出的明文重新加密应等于密文，恢复的私钥应能通过签名验证。

## 判据表：分组密码模式

| 模式 | 题目特征 | 攻击与判据 |
| --- | --- | --- |
| ECB | 相同明文块产生相同密文块；密文长度整除 16 | 字节翻转、块重排、cut-and-paste；构造 `P = P1 \|\| P2` 观察重复块 |
| CBC | 有 IV、每块与前一块异或 | bit-flipping 改前一块使下一块明文按已知差值变化 |
| CBC padding oracle | 解密接口对 padding 错误与 MAC 错误响应不同 | Vaudenay 逐字节恢复，平均约 128 次/字节（块 16） |
| CTR/OFB | 需要 nonce/counter，密文长度等于明文 | nonce 复用 → `P1 xor P2 = C1 xor C2`；已知明文直接得 keystream |
| CFB | 密文反馈，解密可逐块 | 与 CBC 类似的翻转攻击 |
| GCM | 有 tag、nonce | nonce 复用可恢复认证密钥 H，进而伪造 tag |
| 流密码复用 | 两段密文同长度、异或后呈文本特征 | crib-drag 已知明文片段逐位推出另一段 |

CBC 字节翻转示意（修改 `C[i-1]` 使 `P[i]` 变为目标值）：

```python
# P[i] = D(C[i]) xor C[i-1]; 要让 P[i][j] = want, 令 C'[i-1][j] = C[i-1][j] xor P[i][j] xor want
from pwn import xor
c = bytearray(ct)
c[(i - 1) * 16 + j] ^= plain[i * 16 + j] ^ want
```

Padding oracle 流程：对每个块从最后一字节向前，枚举 0x00–0xFF 修改前一块对应字节，使解密结果末字节等于当前填充长度；命中后继续扩展填充，最后去掉填充得到明文。脚本用 `pwn.remote(host, port)` 封装 `query(data)`，本地 mock 先验证，再打远程并计数。

## 判据表：RSA 参数攻击

| 条件 | 攻击 | 工具 / 判据 |
| --- | --- | --- |
| e 小（3、5、17）且 `m^e < n` | 直接开 e 次方 | `gmpy2.iroot(c, e)`，`exact` 为真 |
| e 小 + 多组 `(n_i, c_i)` 同明文 | Hastad 广播 | CRT 合并后开 e 次方 |
| 多个 n 共享素因子 | 共模攻击 | `gcd(n1, n2) > 1` 即分解 |
| 同一 n、不同 e 加密同一 m | 共模不同指数 | `gcd(e1, e2)=1`，用扩展欧几里得组合 `c1^a * c2^b mod n` |
| e 很大、d 很小（`d < n^0.25`） | Wiener | 连分数展开 `e/n`，收敛项分母即 d 候选，验证 `pow(pow(2,e,n),d,n)==2` |
| d 稍大 | Boneh-Durfee | 格基，需要 Sage + LLL，范围约 `d < n^0.292` |
| p、q 接近 | 费马分解 | `gmpy2.isqrt(n)` 起步，检查 `a^2 - n` 是否平方 |
| p-1 光滑 | Pollard p-1 | `gmpy2` 或 Sage，分步增大 B |
| 已知 p 或 q 的高位/低位 | Coppersmith | Sage `small_roots`，构造 `f(x)=p0+x` 模 n |
| 已知 d | 由 d 分解 n | 用 `k=ed-1`，随机 g 反复取平方根求因子 |
| 短填充/相关消息 | Franklin-Reiter | Sage 中多项式 gcd 求 m |
| 多个小 nonce 的 ECDSA | 隐藏数问题 | 格攻击，LLL 恢复私钥 |

常用命令：`RsaCtfTool.py --publickey pub.pem --attack all`；`sage -python solve.sage`；`fpylll` 用于自定义格。

## 判据表：哈希与弱随机

| 面 | 条件 | 方法 |
| --- | --- | --- |
| 长度扩展 | `MAC = H(secret \|\| data)`，MD5/SHA1/SHA256，已知 secret 长度 | `hashpump -s <hash> -k <len> -d <data> -a <append>`；输出新 hash 与 `data\|\|padding\|\|append` |
| 长度扩展不适用 | HMAC、`H(data \|\| secret)`、SHA-3/BLAKE2 | 换攻击方向，不硬套 |
| 哈希碰撞 | 服务端按摘要相等判定 | fastcoll 生成 MD5 碰撞对；SHA1 用 shatttered 类工具 |
| 口令 | 已知哈希与算法 | `hashcat -m <mode> -a 0 hash.txt wordlist.txt` |
| 时间种子 | `seed(time())`、时间戳可猜 | 在 ±N 秒窗口内枚举种子重建随机数 |
| Python MT19937 | 已知 624 个 32 位输出 | `randcrack` 恢复状态并预测后续 |
| Java Random | 48 位 LCG，已知两个输出 | 逆推种子或状态；同种子实例结果一致 |
| ECDSA nonce 复用 | 两条签名同一 r | `k=(z1-z2)/(s1-s2) mod n`，再求私钥 |
| 固定/可预测 UUID | v1 时间戳可推算 | 枚举时间窗口验证 |

## 判据表：交互 Oracle 决策

| Oracle 类型 | 可观测差异 | 利用方式 |
| --- | --- | --- |
| Padding oracle | padding 错 vs MAC 错/明文返回 | 逐字节解密，或伪造合法填充 |
| RSA 奇偶 oracle | 解密结果最低位 | 二分逼近明文：`m*2^e` 的解密奇偶 |
| RSA 签名 oracle | 对任意数据签名但拒绝目标数据 | 乘性伪造：签 `m * r^e` 后乘 `r^-1` |
| PKCS#1 v1.5 解密 oracle | 填充校验错误类型不同 | Bleichenbacher 自适应选择密文 |
| 长度/压缩 oracle | 响应长度或耗时差异 | 逐字节猜测，构造压缩前缀 |
| 校验和 oracle | 只返回对/错 | 缩小候选空间，配合已知明文格式 |

脚本结构：`query(data)` 单点封装 → 本地 mock 验证逻辑 → 远程计数与重试 → 异常（超时、连接断开）时保留已完成字节。限制次数时先算查询预算：块长 16 的 padding oracle 约 `16 * 块数 * 128` 次量级，超过上限换攻击面。

## 工具与 KB 查表时机
- 开工前：`kb_search("rsa common modulus attack")`、`kb_search("cbc padding oracle")`、`kb_search("hash length extension")`。
- 命中后 `kb_show(id)` 取完整脚本模板与参数说明。
- 细化查表与协同：RSA / 格基 / Coppersmith / 哈希扩展细分模板统一通过 `kb_search(query)` + `kb_show(id)` 查 `04-Crypto` 与 `entries`；题目属于二进制内置魔改加密算法时协同 `load_skill("re-crypto-algo-recovery")`。
- 环境确认：`sage -v`、`python3 -c "import gmpy2, pwn"`，缺库先装或换等价实现。

## 领域自然分裂点
- `subagent_spawn(board_scope="new", ...)`：同一题含多组独立参数（多组 n/e/c、多段密文）且各攻击假设计算量大、互不依赖；或 RSA 与分组密码两部分完全独立。绑定 `skills=["crypto-math-oracle"]`，按房间追加细分技能。
- `subagent_fork`：同一 RSA 题「小 e 直接开方」与「Hastad CRT」两条假设；同一分组密码「padding oracle」与「CBC 字节翻转」；同一随机数「时间种子」与「MT 状态恢复」。绑定 `skills=["crypto-math-oracle"]`。
- 分裂后父节点汇总参数、假设、已用查询数与结论。

## 三态验收标准
- `confirmed`：解出明文或 flag 并用原加密算法重新加密等于密文；恢复的私钥能对测试消息签名并通过公钥验证；oracle 恢复的明文含可识别结构且与已知格式一致。
- `ruled_out`：写明数学或观测阻断——`gcd(n1,n2)==1`、`iroot` 不精确、Wiener 连分数无有效收敛项、oracle 对任意错误返回同一响应、查询上限内无法完成。
- `open_proof_gap`：缺 Sage/算力、oracle 连接超时、被限速、需要超出预算的查询 → 保留脚本、已用查询数与缺口说明。

## 常见误报排除
- 把 base64/hex 当加密算法 → 先解码确认数据结构。
- 密文长度不是分组整数倍 → 不是 ECB/CBC，先看是否流密码或带 IV 前缀。
- `e=65537` 不是小指数，不适用直接开方。
- Wiener 条件不满足时硬套会得到错误 d → 必须用 `pow(pow(2,e,n),d,n)==2` 验证。
- 长度扩展只对 `H(secret || data)` 有效，对 HMAC 或 `H(data || secret)` 无效。
- oracle 返回统一错误可能是 WAF 或服务端限流，不等于漏洞存在。
- 碰撞攻击需要服务端按摘要相等判定，单纯题目给出两个文件不算漏洞。

## 验证与完成清单
- [ ] 题目参数表：原语、模数/分组长度、e/d、oracle 类型与限制
- [ ] 攻击假设与排除理由逐条记录
- [ ] 脚本可在本地 mock 复现，输出解出的明文或私钥
- [ ] 验证：重加密比对、签名验证或已知格式核对
- [ ] 远程交互记录查询次数、耗时与异常
- [ ] 每条结论三态标注，脚本与输出归档

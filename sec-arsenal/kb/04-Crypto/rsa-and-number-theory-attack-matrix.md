---
id: rsa-and-number-theory-attack-matrix
title: "RSA 与数论攻击定量判据矩阵：小 e、Hastad、共模/共因子、Wiener、Boneh-Durfee、Fermat、Pollard、Coppersmith、Franklin-Reiter、Bleichenbacher"
category: 04-Crypto
subcategory: rsa
granularity: matrix
summary: "RSA 参数定量判据总表与 gmpy2/Sage 最小核验模板：小 e 开方、Hastad CRT 广播、共模/共因子、Wiener d<N^0.25、Boneh-Durfee d<N^0.292、Fermat 分解、Pollard p-1 / Williams p+1、Coppersmith 已知高低位、Franklin-Reiter 相关消息、Bleichenbacher 奇偶/PKCS#1 v1.5 Oracle 与查询预算估算。"
prerequisites:
  - "已获授权 CTF/靶场或自有样本；只对本地给出的 n/e/c 与参数运算，不攻击真实 TLS/证书服务"
  - "明确是否存在填充（PKCS#1 v1.5/OAEP）与私钥使用方式；无填充教科书 RSA 与带填充 RSA 的攻击面完全不同"
  - "准备好 Python gmpy2、sage（可选）、pycryptodome；先做参数体检再选攻击路线"
reliability: high
tags: [crypto, rsa, number-theory, small-e, hastad, broadcast, common-modulus, common-factor, wiener, boneh-durfee, fermat, pollard-p-1, williams-p+1, coppersmith, franklin-reiter, bleichenbacher, padding-oracle, gmpy2, sage, continued-fractions, lattice]
sources:
  - "hack-skills/skills/rsa-attack-techniques/SKILL.md"
  - "hack-skills/skills/lattice-crypto-attacks/SKILL.md"
  - "hack-skills/skills/classical-cipher-analysis/SKILL.md"
  - "hack-skills/skills/hash-attack-techniques/SKILL.md"
  - "PayloadsAllTheThings/Crypto/README.md"
---

## 精确特征 / 触发判据（版本差异矩阵、结构体偏移表、常量魔数、识别特征或前提条件）

### 1. 参数体检：拿到 (n, e, c) 或公钥后先填这张表

| 检查项 | 计算 / 观察 | 命中条件 | 说明 |
|---|---|---|---|
| n 位数与分解 | `n.bit_length()`；`sympy.factorint`/CTF 工具小因子 | n < 512 bit 或含小素因子 | 小 n 可直接分解；过小密钥本身是缺陷 |
| e 的取值 | `e in (3,5,17,257,65537)` 等 | e=3 且无填充/同明文多收件人 | 小 e 是 Hastad/开方/Franklin-Reiter 的前提 |
| 密文大小 | `c < n`；`gmpy2.iroot(c, e)` | `c` 恰为完全 e 次方 | 无填充且 `m^e < n` 时直接整数开方 |
| 模数重复 | 多份公钥两两 `gcd(n_i, n_j)` | gcd > 1 | 共因子可直接分解双方 n；同一 n 多 e 为共模 |
| d 是否过小 | 由 Wiener/Boneh-Durfee 连分数/格检测 | Wiener: `d < N^0.25/3` 量级；BD: `d < N^0.292` | 需有 `e` 与 `n`，无需密文 |
| p、q 是否接近 | `isqrt(n)` 附近搜索 | `|p-q|` 较小（例如 < n^0.25 或 < 2^64） | Fermat 分解，迭代次数约 `(p-q)^2/(4n)` |
| p-1 / p+1 光滑 | Pollard p-1 / Williams p+1 | p-1 的素因子都 ≤ B（B 可调） | 光滑程度决定成功；不光滑时换 ECM/GNFS |
| 已知明文位 | 已知 m 高/低位、p 低位 | 未知部分小于 Coppersmith 界（见下） | 需要格基约化（Sage `small_roots`） |
| 同模 e=3 且相关消息 | 两条密文对应 `m` 与 `m+r`（线性关系已知） | `c1 = m^3`, `c2 = (m+r)^3` | Franklin-Reiter 多项式 gcd 直接恢复 |
| PKCS#1 v1.5 解密 Oracle | 服务端对不同密文的响应/耗时/错误差异 | 存在“明文是否为 00 02 开头”的谓词 | Bleichenbacher 自适应选择密文，预算见下 |

### 2. 攻击路线与定量判据总表

| 攻击 | 前置条件（定量） | 核心公式 / 步骤 | 复现判据 | 常见误报/边界 |
|---|---|---|---|---|
| 小 e 直接开方 | `e` 小（常 3），无填充，`m^e < n` | `m = iroot(c, e)`；检查 `m^e == c` | 得到整数 m 且其字节为 flag/明文结构 | `m^e >= n` 时 `iroot(c,e)` 不是明文（需模逆/其他路线） |
| Hastad 广播 | 同一明文 m、同一小 e（常 3）、至少 e 个两两互素模数 n_i，且 `m^e < ∏n_i` | 对 `(c_i, n_i)` 做 CRT 得 C mod N=∏n_i，再 `iroot(C, e)` | CRT 结果恰好是 e 次方整数 | 模数不互素（走共因子）；密文来自不同填充/不同 m 不成立 |
| 共模攻击 | 同一 n、两个 `e1,e2` 互素、同一明文 m（无填充或同编码） | `a e1 + b e2 = 1`；`m = c1^a * c2^b mod n`（负指数用模逆） | 还原 m 并验证 `m^e_i mod n == c_i` | e1/e2 不互素则 gcd(e1,e2) 可能给出根；带随机填充不成立 |
| 共因子分解 | 两个模数 `n1≠n2` 且 `gcd(n1,n2)>1` | `p = gcd(n1,n2)`，`q_i = n_i // p`，算 d | 分解成功且 p*q==n | 同一密钥重复收集不产生新 gcd；gcd=1 时无结果 |
| Wiener 连分数 | `d < (1/3) N^(1/4)`（经典充分条件，常见目标 `d < N^0.25`） | 展开 `e/n` 为连分数，遍历收敛 `k/d`；由 `e*d - k*φ(n) = 1` 与 `φ=(p-1)(q-1)` 解二次方程判别式平方 | 得到整数 p,q 且 `p*q==n`，`pow(m,e,n)` 验证 | d 接近/超过界时失败；e 很小（e=3）时 Wiener 条件不适用（d 通常很大） |
| Boneh-Durfee | `d < N^0.292`（理论上界） | 二元多项式小根（格基约化，Sage 实现），参数 m/t 调优 | 解出 d 或 p/q，验证加解密 | 实际成功率受格参数与内存限制；介于 0.25~0.292 之间需足够格格尺寸 |
| Fermat 分解 | p、q 接近：`|p−q|` 小（经验 < N^0.25，实际 CTF 常 < 2^64） | 从 `a=ceil(sqrt(n))` 递增，`b2=a^2−n` 为平方则 `p=a−b,q=a+b` | b2 为完全平方且 p*q==n | 迭代次数约 `(p−q)^2/(4n)`；p、q 差距大时不可行 |
| Pollard p−1 | p−1 为 B-smooth（B 可逐步增大） | 取 `M=lcm(1..B)`，`a=2^M mod n`，`g=gcd(a−1,n)` | `1<g<n` 即得因子 | p−1 含大素因子时失败；需换 B 或 Williams p+1/ECM |
| Williams p+1 | p+1 为 B-smooth | Lucas 序列（V_k）模拟 `a^(p+1)`，gcd 检出因子 | 得到非平凡因子 | 需要 p+1 光滑；实现细节多，先用现成库/sage |
| Coppersmith 已知高位（小 e） | 已知 m 的高位，未知低位 `|x| < N^(1/e)`（e=3 约 N^(1/3)，需已知 >2/3 位） | 构造 `f(x)=(prefix*2^k + x)^e − c mod n`，`small_roots(X=2^k)` | 解出 x，拼回 m 并验证 `m^e mod n==c` | 未知位超过界时需更复杂多元/多多项式；必须知道确切已知前缀长度 |
| Coppersmith 因子低位 | 已知 p 的低位（未知高位），未知部分 `< N^(1/4)`（p≈N^0.5 时） | 构造 `f(x)=p_low + x*2^k` 模 n 的小根（对 n 的因子），用 `small_roots` | 得到 p（或 q）且整除 n | 边界依赖 p 的大小与格参数；不是任意位数都行 |
| Franklin-Reiter | 同一 n、同 e（常 3）、两消息线性相关 `m2 = m1 + r`（r 已知），无填充 | `gcd(x^e − c1, (x+r)^e − c2) mod n`，取线性因子 | 得到 m1，验证两条密文 | 关系非线性/有随机大填充不成立；e=65537 时代数次数过高不可行 |
| Coppersmith 短填充（扩展） | e=3 且两条消息的随机 pad 较短（经典界 pad < N^(1/9)） | 二元 Coppersmith / 格方法求小根 | 恢复 m 或 pad | 属于研究/高难场景；边界以具体格实现为准 |
| Bleichenbacher PKCS#1 v1.5 Oracle | 服务端对 PKCS#1 v1.5 密文解密结果暴露布尔谓词（是否 `00 02` 开头）或错误差异 | 自适应选择密文：乘 `s^e`，按区间逐步缩窄并查询 | Oracle 差分 + 恢复出的明文块可验证 | 需实际 Oracle 与足够查询；原论文约 2^20 量级查询（百万级），现代常受限速/超时约束 |
| Manger OAEP Oracle（补充） | OAEP 解密 Oracle 暴露首字节是否 < `0x80` 等 | 二分/区间自适应，约数千到数万查询 | 恢复明文 | 需明确 OAEP 且存在错误/耗时谓词 |

### 3. 典型参数形态与优先路线

| 样本形态 | 首选 | 备选 |
|---|---|---|
| `e=3`，单条密文，m 短 | 小 e 开方 | 若 `m^e>n` 且有多条同明文→Hastad |
| 多组 `(n_i, e=3, c_i)` | hastad（先检查两两 gcd） | 共因子；若 m 相同但 e 不同→共模/CRT+根 |
| 同一 n，`e1=3,e2=65537`（或任意互素） | 共模攻击 | 若两次明文不同但相关→Franklin-Reiter |
| `e=65537` 很大，n 也大，有 e 和 n | Wiener / Boneh-Durfee 检查小 d | 已知位/Coppersmith、Fermat |
| n 由近素数生成 | Fermat | Pollard p-1 / ECM |
| 有解密接口且返回可区分错误/耗时 | Bleichenbacher/OAEP Oracle 评估 | 先查是否开启了 `PKCS1v15` 且无统一错误 |
| 有明文高位/低位泄露 | Coppersmith（Sage `small_roots`） | 多变量/多多项式扩展 |

## 核心原理与关键约束（只写决定成败的硬约束与绕过条件）

- **先判断有没有填充**：教科书 RSA（`c = m^e mod n`）与 PKCS#1 v1.5/OAEP 是两套世界。小 e 开方、Hastad、共模、Franklin-Reiter 都要求同一明文按无填充/确定性编码处理；带随机填充时这些攻击不成立，反而可能走向 Bleichenbacher/OAEP Oracle（依赖解密错误差异）。
- **小 e 的条件是"模数大于明文幂"**：`m^e < n` 才可直接 `iroot(c,e)`；若 `m^e > n`，`c` 只是模 n 的余数，整数开方通常得不到明文（除非再用 Coppersmith/Hastad 等）。Hastad 用 CRT 把多个小于 `∏n_i` 的 `m^e` 合成，条件是收齐至少 e 个互素模数且 `m^e < ∏n_i`；模数不互素时先用 gcd 拆共因子。
- **Wiener 与 Boneh-Durfee 的界**：Wiener 经典充分条件为 `d < (1/3)N^(1/4)`（工程上常表述为 `d < N^0.25`），算法是 `e/n` 连分数收敛子中找满足 `e*d - k*φ ≡ 0` 的 `(k,d)`，再解 `x^2 - (n-φ+1)x + n = 0` 验证判别式平方；Boneh-Durfee 把界推到 `d < N^0.292`，代价是格基约化与参数调优。两者都只要 `(n,e)`，无需密文；`d` 不够小就是失败而不是误报。
- **Fermat 与 Pollard 的定量感**：Fermat 迭代次数约 `(p−q)^2/(4n)`，p、q 相差越大越慢；Pollard p−1 的成功率取决于 p−1 的最大素因子是否 ≤ B（B 越大越慢但越易成功），Williams p+1 同理针对 p+1 光滑。遇到强素数/大素因子时这些简单分解都应判 `ruled_out` 并转向 ECM/已知位/格方法。
- **Coppersmith 的"已知位"必须精确**：一元方法对首一多项式 `f(x) mod n` 可找 `|x| < N^(1/d)`（d 为次数）的小根；小 e 已知高位时 `d=e`，所以 e=3 时未知低位需小于约 `N^(1/3)`（即已知 >2/3 位）；因子低位场景常以 `N^(1/4)` 为经验界。实际能否解出还取决于格维数、参数 `beta/epsilon` 与 `small_roots` 配置；不知道具体泄漏位数时不要硬套。
- **Franklin-Reiter 是"相关消息"而非"广播"**：同一模数与指数、`m2 = a*m1 + b`（a≠0）已知线性关系时，用 `gcd(x^e - c1, (a x + b)^e - c2) mod n` 得到一次因子；e=3 时可手算/用 Sage，e 很大时次数爆炸不可行。两条消息来自不同模数时应走 Hastad；同一模数但 `e` 不同走共模。
- **Bleichenbacher 的预算是"Oracle 查询次数"不是算力**：PKCS#1 v1.5 适配攻击原论文在约百万级（2^20 量级）查询；实际受服务端限速、连接超时、错误统一化影响。Oracle 必须能区分"解密后是否符合 00 02 前缀"（状态码/错误文案/耗时/后续行为）；如果所有错误统一或使用 OAEP，则判 `ruled_out`。仅在授权靶场复现，不对真实 TLS/证书服务做选择密文攻击。

## 可直接改参的检测 / 复核命令与结构片段（可立即复用的无害检测命令、请求骨架或分析片段）

### R1. 本地参数体检 + 基础攻击（Python + gmpy2）

```python
# 用法：python rsa_check.py n e c1 [c2 ...]   （只做本地数论运算）
import sys, math, gmpy2
from fractions import Fraction

def is_square(x):
    r = gmpy2.isqrt(x); return r * r == x, int(r)

def wiener(n, e):
    # 连分数展开 e/n，检查收敛子 k/d；满足 e*d - k*phi == 1 且判别式为平方则成功
    num, den = e, n
    cf = []
    while den:
        q, r = divmod(num, den); cf.append(q); num, den = den, r
    h = [0, 1]; k = [1, 0]
    for a in cf:
        h.append(a * h[-1] + h[-2]); k.append(a * k[-1] + k[-2])
        kk, dd = k[-1], h[-1]          # k/d = h/k
        if kk == 0: continue
        if (e * dd - 1) % kk: continue
        phi = (e * dd - 1) // kk
        s = n - phi + 1
        disc = s * s - 4 * n
        if disc < 0: continue
        ok, t = is_square(disc)
        if ok and (s + t) % 2 == 0:
            p, q = (s + t) // 2, (s - t) // 2
            if p * q == n: return int(dd), int(p), int(q)
    return None

def fermat(n, limit=100000):
    a = gmpy2.isqrt(n)
    if a * a < n: a += 1
    for i in range(limit):
        b2 = a * a - n; ok, b = is_square(b2)
        if ok: return int(a - b), int(a + b)
        a += 1
    return None

def pollard_pm1(n, B=10000):
    a = 2
    for j in range(2, B + 1):
        a = pow(a, j, n)
        g = math.gcd(a - 1, n)
        if 1 < g < n: return g
    return None

if __name__ == "__main__":
    n, e = int(sys.argv[1]), int(sys.argv[2])
    cs = [int(x) for x in sys.argv[3:]]
    print("bits:", n.bit_length(), "e:", e)
    for c in cs:
        ok, r = gmpy2.iroot(c, e)
        if ok: print("small_e_root:", hex(int(r)))
    if e <= 5:
        print("hastad_hint: need >=%d ciphertexts with pairwise-coprime moduli" % e)
    w = wiener(n, e); print("wiener:", w)
    print("fermat:", fermat(n))
    print("pollard_pm1:", pollard_pm1(n))
```

### R2. 共模 / 共因子 / Hastad（Python）

```python
import math, gmpy2
from functools import reduce

def egcd(a, b):
    if b == 0: return (a, 1, 0)
    g, x, y = egcd(b, a % b); return (g, y, x - (a // b) * y)

def common_modulus(n, e1, c1, e2, c2):
    g, a, b = egcd(e1, e2)
    assert g == 1, "e1,e2 not coprime -> root/gcd route"
    m = 1
    for c, exp in ((c1, a), (c2, b)):
        m = (m * (pow(c, exp, n) if exp >= 0 else pow(gmpy2.invert(c, n), -exp, n))) % n
    return m

def common_factor(n1, n2):
    g = math.gcd(n1, n2)
    return (g, n1 // g, n2 // g) if 1 < g < min(n1, n2) else None

def crt(pairs):  # pairs: [(residue, modulus)]
    N = reduce(lambda a, b: a * b, [m for _, m in pairs], 1)
    x = 0
    for r, m in pairs:
        Ni = N // m; x = (x + r * Ni * pow(Ni, -1, m)) % N
    return x, N

# Hastad: same m, e=3, >=3 pairwise coprime moduli; then integer cube root
def hastad_e3(ciphers):
    x, N = crt(ciphers)
    ok, m = gmpy2.iroot(x, 3)
    return int(m) if ok else None
```

### R3. Sage Coppersmith / Franklin-Reiter（可选，仅自建靶场）

```python
# 小 e 已知高位：m = prefix*2^k + x, c = m^e mod n
# R.<x> = PolynomialRing(Zmod(n)); f = (prefix*2^k + x)^e - c
# roots = f.monic().small_roots(X=2^k, beta=1.0)   # 取整数根再验证 m^e % n == c
# Franklin-Reiter：m2 = m1 + r, e=3
# R.<x> = PolynomialRing(Zmod(n))
# g1 = x^e - c1; g2 = (x + r)^e - c2
# g = g1.gcd(g2)   # 期望为一次多项式，根即 m1
```

### T1. 三态判定

| 状态 | 条件 |
|---|---|
| `confirmed` | 用上述公式成功恢复 m/d/p/q，且用原密文/模数/指数验算成立（如 `pow(m,e,n)==c`、`p*q==n`）；Oracle 类需用恢复的明文验证且仅在授权靶场 |
| `ruled_out` | 参数不满足定量界（如 d 明显 > N^0.292、|p-q| 大、p-1 非光滑、带随机填充导致关系式不成立），或验算失败 |
| `open_proof_gap` | 只看到 e=3/多密文/疑似泄露位但未收齐条件（如仅 2 条密文、未知高位长度不确定、只有错误文案无稳定 Oracle 差分） |

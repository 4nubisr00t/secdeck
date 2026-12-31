---
name: crypto-math-oracle
description: 密码学题目、RSA/格/分组密码与 oracle 攻击验证
---

# crypto-math-oracle

## 首步硬动作
1. 明确算法参数、密钥长度、已知明文/密文与可交互 oracle 的输入输出。
2. 先用小脚本验证数学关系与边界，再构造最小恢复/伪造实验。
3. 把公式、脚本路径、输出明文写入 board_commit_fact(kind=flag/loot)。

## 领域自然分裂点
- RSA、对称、哈希长度扩展等独立模块用 subagent_spawn 分治。
- 同一密文存在数学分解与 padding oracle 两种假设时用 subagent_fork。

## 常见死坑与实跑验收标准
- 不要盲目暴力大空间；先检查参数复用、弱随机、小指数与 oracle 次数限制。
- 脚本失败先核对字节序/填充；连续重复同一脚本无新输出时调用 kb_search。
- 验收：confirmed 需数学推导或可复现脚本产出正确明文/签名/flag。

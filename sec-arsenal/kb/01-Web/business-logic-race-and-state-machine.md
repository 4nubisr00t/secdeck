---
id: business-logic-race-and-state-machine
title: "业务逻辑竞态与状态机：跳步/回退/重放、Last-Byte Sync / HTTP2 单包窗口、隔离级别与数值边界检测"
category: 01-Web
subcategory: business-logic
granularity: checklist
summary: "状态机跳步/回退/重放判据、HTTP/1.1 Last-Byte Sync 与 HTTP/2 单包并发窗口、READ COMMITTED / REPEATABLE READ / 乐观锁 / 唯一索引的竞态成因表、数值边界与精度舍入、币种单位、幂等键失效检测模板。"
prerequisites:
  - "已获授权并准备自建测试账号与被测对象（优惠券/订单/余额/库存/邀请码），不在真实用户资产上并发"
  - "明确单次请求的合法副作用与预期状态机；每条结论都要有最终状态/计数/余额差异作为证据"
  - "并发测试控制强度（20~30 个请求、短窗口、可回滚对象），测试后清理自建数据"
reliability: medium
tags: [business-logic, race-condition, state-machine, replay, idempotency, last-byte-sync, http2, single-packet, read-committed, repeatable-read, optimistic-lock, unique-index, lost-update, toctou, rounding, currency, precision, mass-assignment-adjacent]
sources:
  - "strix/strix/skills/vulnerabilities/business_logic.md"
  - "strix/strix/skills/vulnerabilities/race_conditions.md"
  - "cloudflare-security-audit/skills/security-audit/ATTACK-CLASSES.md"
  - "cloudflare-security-audit/skills/security-audit/DATA-ISOLATION-AND-LIFECYCLE.md"
  - "hack-skills/skills/business-logic-vuln/SKILL.md"
  - "hack-skills/skills/race-condition/SKILL.md"
  - "hack-skills/skills/http2-specific-attacks/SKILL.md"
---

## 精确特征 / 触发判据（版本差异矩阵、结构体偏移表、常量魔数、识别特征或前提条件）

### 1. 状态机跳步 / 回退 / 重放判据矩阵

| 缺陷类型 | 具体测试动作（在自建对象上） | 命中判据 | 常见误报/边界 |
|---|---|---|---|
| 跳步 | 直接调用终态接口：未支付订单调"确认收货"、未审批提现调"到账"、未验证邮箱调"绑定手机" | 接口接受并推进状态（状态值变化/发权益），跳过前置 | 接口返回 200 但状态未变→no-op，不算；要回读订单/资源状态 |
| 回退 | 已发货/已完成订单调"取消"、已核销优惠券再调"退款/退券"、已禁用账号调"激活" | 状态回退且产生额外权益（二次退款/退货/复活） | 只有状态回退无资金/权益变化时按业务影响降级；注意"取消"可能只改展示 |
| 重放 | 同一支付回调/短信验证码/优惠券核销请求重复发送 | 第二次仍成功/重复发放权益/重复计数 | 幂等返回 200 但只有一次副作用→安全；要对比余额/次数/流水条数 |
| 并行双花 | 同一优惠券/余额在并发窗口内同时提交两次核销 | 两次都成功，余额/库存扣成负数或券被用两次 | 串行重放成功才是重放；并发第一次成功第二次失败且无副作用→有锁 |
| 顺序颠倒 | 先"退款"后"支付"、先"领券"后"完成新手任务"、先"邀请"后"注册" | 后置动作依赖已发生的状态但可被提前执行 | 业务允许的预提交不算；看最终资产变化 |
| 跨对象状态迁移 | 用 A 的订单号+B 的支付单、或替换 `order_id`/`item_id` 指向他人 | 状态被迁移到他人对象/权益发给自己 | 属于 IDOR 与逻辑组合，需记录两个账号的对象归属 |
| 金额/数量篡改 | 数量 `-1`、`0`、`1e9`、小数 `0.01`、折扣叠加、优惠后负价 | 总价变负/变 0/变成异常小数但订单成立 | 前端校验可绕过；服务端必须重算；响应 400/校验失败不算 |

### 2. 并发窗口与传输层手法

| 手法 | 原理 | 适用与操作要点 | 限制/反例 |
|---|---|---|---|
| 串行重放 | 依次重发同一请求 | 先确认重放漏洞；最快 | 服务端有幂等键/唯一索引时无效 |
| 并发线程组 | 多线程同一时刻发请求 | 粗略放大竞态窗口，易受网络抖动影响 | 每个请求独立 TCP/TLS 握手，窗口不一致，成功率低 |
| HTTP/1.1 Last-Byte Sync | 预先发送请求的除最后 1 字节外的全部内容，让服务器等待；随后同时发最后 1 字节（通常为 `}` 或 `\r\n`） | 让多个连接在服务端几乎同时解除阻塞；适用于 HTTP/1.1 单连接一请求；Burp Turbo Intruder 的 `gate`/`last-byte sync` | 需保持连接、关闭 Nagle；代理/负载均衡可能缓冲整包；HTTP/2 下不适用（改用单包攻击） |
| HTTP/2 单包攻击（single-packet） | 在同一 TCP/TLS 记录内把多个 HEADERS/DATA 帧聚合（多路复用）发出，服务端几乎同时收到 | 需要 HTTP/2 端点；Burp Turbo Intruder `engine=Engine.HTTP2`；Python 可用 h2 库预构造帧 | 服务端可能按流调度/流控；需先做版本/协议协商；大请求可能分片 |
| 预热连接 | 先发一个无害请求完成 TLS/会话/限流计数，再用同一连接发攻击请求 | 避免握手延迟掩盖窗口；减少缓存/连接池干扰 | 服务端连接复用/长连接策略不同 |
| 延迟差探测 | 同一接口发 1 次与 20 次，观察状态码分布、耗时 | 判断是否存在数据库锁/串行化 | 不能仅凭偶发 500 断言竞态成功，要看资产/计数变化 |

### 3. 数据库隔离级别 / 锁 与竞态成因

| 机制 | 默认/典型 | 并发读-改-写时的行为 | 对应缺陷 | 检测要点 |
|---|---|---|---|---|
| READ COMMITTED | PostgreSQL 默认、多数云 RDS 可选 | 每条语句读最新已提交；`SELECT` 后 `UPDATE` 之间可被插入/修改 | check-then-act、TOCTOU、丢失更新 | 两请求同时读到"未使用"再各自 UPDATE；看是否双成功 |
| REPEATABLE READ | MySQL InnoDB 默认 | 同一事务内快照一致；普通 `SELECT` 不加锁；`UPDATE` 走当前读 | 快照读判断余额/库存后写入；`INSERT` 唯一冲突处理 | 同一事务先 `SELECT` 再 `UPDATE` 且无 `FOR UPDATE`；看双花 |
| SERIALIZABLE | 强隔离 | 事务串行/冲突回滚 | 一般安全，但可能存在应用层重试导致重复 | 看 400/409 冲突与重试逻辑 |
| `SELECT ... FOR UPDATE` | 悲观锁 | 行锁串行化 | 若无索引/锁范围过大可能死锁/性能问题 | 并发命中时第二次等待后读新值→安全 |
| 乐观锁 `version` | 应用层 | `UPDATE ... WHERE version=?` 影响行数为 0 则失败 | 未检查影响行数或版本没随更新递增 | 并发两请求同一 version，若都成功则失效 |
| 唯一索引 / 幂等表 | 数据库约束 | 第二次插入抛唯一冲突 | 幂等键未建唯一约束、仅内存判重 | 重放/并发核销看是否只有一条记录 |
| 应用层锁（Redis/SETNX） | 分布式锁 | 若锁粒度过粗/过期时间短仍可能泄漏 | 锁 key 未含用户/对象、TTL 太短、释放不校验 owner | 观察多实例/多 key 下是否仍双成功 |
| 队列/异步补偿 | 最终一致 | 同步接口返回成功但异步重复消费 | 消息重复消费未幂等 | 重放回调/消息，检查流水条数 |

### 4. 数值边界 / 精度 / 币种 / 幂等键 检测点

| 维度 | 高价值测试值 | 判据 |
|---|---|---|
| 正负与零 | `-1`、`0`、`-0`、`0.001` | 订单/提现/转账金额为负或 0 仍成立→资金方向反转或白拿 |
| 超大数/溢出 | `2147483648`、`9007199254740993`（>2^53）、`1e21`、`1e308` | 整型溢出/浮点丢精度导致金额/库存异常 |
| 小数与舍入 | `0.1+0.2`、`0.005`、`0.015`、`2.675`、`1/3` | 银行家舍入 vs 四舍五入差 1 分；循环/批量累计放大 |
| 币种/单位 | 元→分、USD cents、汇率 6 位小数、`currency=JPY`（0 位小数） | 单位换算错误导致 100 倍/0.01 倍；JPY 出现小数 |
| 数量与库存 | 并发买最后 1 件、`quantity=999999`、购物车重复行 | 库存负数/超卖；库存与订单数不一致 |
| NaN/Infinity/字符串数 | `"amount":"NaN"`、`"1e3"`、`" 1 "`、全角数字 | 类型弱校验导致绕过限价/变成 0 |
| 折扣叠加 | 多券叠加、满减+折扣+积分、退款后保留优惠 | 实付为负/低于成本；退款金额>实付 |
| 幂等键 | 同 key 不同 payload、缺 key、key 放 header/body 不同位置、跨用户复用 key、过期后重放 | 同 key 第二次覆盖/双发；不同 payload 共用 key 应报冲突；key 未绑定用户可被复用 |

## 核心原理与关键约束（只写决定成败的硬约束与绕过条件）

- **状态机测试先画合法迁移图**：枚举每个实体的状态与允许的动作，再找"没有前置校验的边"（跳步）、"已终态仍可回退的边"（回退）、"无幂等保护的重复边"（重放）。判据是最终资产/状态变化，不是 HTTP 200；接口可能幂等返回成功但只产生一次副作用。
- **竞态发生在"读-判断-写"不在同一原子操作内**：应用先 `SELECT` 判断券未用/余额充足/库存>0，再 `UPDATE` 扣减，若没有行锁、唯一索引或条件更新（`UPDATE ... WHERE used=0` 且检查影响行数），并发请求会同时通过判断。数据库隔离级别只解决其中一部分：MySQL REPEATABLE READ 的快照读仍可能让两个事务都看到旧值；PostgreSQL READ COMMITTED 每条语句看到最新已提交，但应用层跨语句判断仍有窗口。
- **锁必须覆盖"检查+写入"**：悲观 `SELECT ... FOR UPDATE`、原子条件更新（`UPDATE ... SET stock=stock-1 WHERE id=? AND stock>=1`）、唯一索引/幂等表三者之一才可靠。应用层 `if (redis.get(key))` 后再 `set`、内存 Map 判重、`version` 乐观锁但未检查 `rowCount` 都是常见假锁。
- **HTTP 层并发窗口**：HTTP/1.1 Last-Byte Sync 通过把请求除最后一个字节外全部提前发送，让多个连接在服务端排队等待最后字节，然后同时释放；HTTP/2 则把多个完整请求的多路复用帧放进同一个 TCP/TLS 包，实现"几乎同时到达"。两者都要求请求大小/连接复用/代理行为可控；CDN/网关缓冲、TLS 终止在后端、连接池会把窗口重新拉开，所以"并发 20 次只成功 0 次"不代表无竞态，需看单次/串行重放与锁行为。
- **幂等键的四个必测点**：① 同一 key 重复提交只生效一次，第二次返回相同结果而非报错；② 同 key 不同 payload 必须 409/拒绝，不能覆盖原结果；③ key 必须绑定用户/租户，跨账号复用不能读取/覆盖他人结果；④ key 的存储有原子唯一约束（数据库唯一索引/Redis SET NX），只在应用内存判重无效。常见失效：key 放在 body 但服务端从不读、TTL 过短、只对同步重试生效、退款/回调等异步入口不复用同一幂等逻辑。
- **数值问题要看服务端重算**：前端计算的合计/折扣/运费可被篡改，服务端必须用服务端价格表重算并校验边界；浮点金额应转整数最小单位（分）并用 `Decimal`/整型；超过 JS 安全整数（2^53-1）的 JSON 数字会在前后端丢精度，测试 `9007199254740993` 是否被舍入。负数量/负金额常导致"下单反给钱"或"退款多于实付"，但需在自建订单上验证并立即取消。
- **误报边界**：状态返回 200 但实际是缓存页/前端假状态；并发出现 500/死锁不代表双花；只有一份流水/余额未变就是安全。退款/取消类接口即使成功也可能有后台风控异步回滚，需等结算/对账周期或查多张表确认最终态。

## 可直接改参的检测 / 复核命令与结构片段（可立即复用的无害检测命令、请求骨架或分析片段）

### B1. 顺序状态机探针（跳步/回退/重放，自建对象）

```bash
API="https://target.example.com"; A="Cookie: session=ROLE_A_SESSION"
# 记录初始状态与资产基线
curl -sS -m 10 -H "$A" "$API/api/wallet" -o /tmp/wallet_before.json
# 例：未支付订单直接确认收货 / 已取消订单重复退款 / 已核销券再核销（换成实际接口）
for step in \
  'POST /api/orders/OWN_ORDER_ID/confirm-receipt' \
  'POST /api/coupons/OWN_COUPON_ID/redeem' \
  'POST /api/coupons/OWN_COUPON_ID/redeem' \
  'POST /api/refunds/OWN_REFUND_ID/retry'; do
  M=${step%% *}; P=${step#* }
  printf '%-48s ' "$M $P"
  curl -sS -m 10 -X "$M" -H "$A" -H 'Content-Type: application/json' -d '{}' "$API$P" -o /tmp/step.json -w '%{http_code}\n'
  head -c 240 /tmp/step.json; echo
done
curl -sS -m 10 -H "$A" "$API/api/wallet" -o /tmp/wallet_after.json
diff -u /tmp/wallet_before.json /tmp/wallet_after.json | head -40
```

### R1. 并发竞态骨架（ThreadPool + Barrier，仅自建资源）

```python
# 用法：API=... COOKIE=... ENDPOINT=/api/coupons/ID/redeem BODY='{}' python race_probe.py
import os, json, threading, urllib.request
api = os.environ["API"]; cookie = os.environ["COOKIE"]
endpoint = os.environ["ENDPOINT"]; body = os.environ.get("BODY", "{}").encode()
N = int(os.environ.get("N", "20"))
barrier = threading.Barrier(N); results = [None] * N

def worker(i):
    req = urllib.request.Request(api + endpoint, data=body, method="POST",
        headers={"Cookie": cookie, "Content-Type": "application/json"})
    try:
        barrier.wait(timeout=10)          # 所有线程就绪后同时放行
        with urllib.request.urlopen(req, timeout=15) as r:
            results[i] = (r.status, r.read(200).decode("utf-8", "replace"))
    except Exception as e:
        results[i] = ("ERR", str(e)[:160])

threads = [threading.Thread(target=worker, args=(i,)) for i in range(N)]
[t.start() for t in threads]; [t.join() for t in threads]
ok = [r for r in results if r and r[0] in (200, 201)]
print(json.dumps({"sent": N, "success": len(ok), "sample": results[:3]}, ensure_ascii=False, indent=2))
# 随后立刻用只读接口核对余额/库存/券状态/流水条数，判断是否真正双花
```

### R2. HTTP/1.1 Last-Byte Sync 最小示意（Python socket，单连接一把）

```python
import socket, ssl, threading, time
host, port, path = "target.example.com", 443, "/api/coupons/ID/redeem"
body = b'{"code":"ONCE"}'
req = (f"POST {path} HTTP/1.1\r\nHost: {host}\r\nCookie: session=ROLE_A_SESSION\r\n"
       f"Content-Type: application/json\r\nContent-Length: {len(body)}\r\nConnection: keep-alive\r\n\r\n").encode() + body
# 前 len(req)-1 字节先发，留最后一个字节；N 个连接就绪后同一时刻 send 最后 1 字节
N = 20; socks = []
for _ in range(N):
    s = ssl.create_default_context().wrap_socket(socket.create_connection((host, port)), server_hostname=host)
    s.sendall(req[:-1]); socks.append(s)
barrier = threading.Barrier(N)
def fire(s):
    barrier.wait(); s.sendall(req[-1:]); print(s.recv(200).split(b"\r\n")[0])
ts = [threading.Thread(target=fire, args=(s,)) for s in socks]
[t.start() for t in ts]; [t.join() for t in ts]
for s in socks: s.close()
```

### R3. 幂等键 / 数值边界探针

```bash
API="https://target.example.com"; A="Cookie: session=ROLE_A_SESSION"; KEY="probe-$(uuidgen)"
# 同 key 两次同 payload；同 key 改 payload；跨用户复用同 key（B 用同一 KEY）
for body in '{"idempotency_key":"'$KEY'","amount":1}' '{"idempotency_key":"'$KEY'","amount":1}' '{"idempotency_key":"'$KEY'","amount":2}'; do
  curl -sS -m 10 -X POST "$API/api/pay" -H "$A" -H 'Content-Type: application/json' -d "$body" \
    -o /tmp/idem.json -w '%{http_code} ' ; head -c 160 /tmp/idem.json; echo
done
# 负/零/超界数量（只对自建订单，不实际支付）
for q in -1 0 0.001 2147483648 9007199254740993; do
  curl -sS -m 10 -X POST "$API/api/orders" -H "$A" -H 'Content-Type: application/json' \
    -d '{"item_id":"OWN_ITEM","quantity":'$q'}' -o /tmp/q.json -w "q=$q %{http_code} "
  grep -oE '"total"[^,}]*|"amount"[^,}]*|"price"[^,}]*' /tmp/q.json | head -2
done
```

### T1. 三态判定与证据清单

| 状态 | 判据 | 必须保留的证据 |
|---|---|---|
| `confirmed` | 最终状态/余额/库存/流水与预期不符（双花、负库存、重复权益、跳步成功、幂等键复用） | 请求原文（N 次）、响应、操作前后钱包/订单/券/流水快照、时间戳、账号与对象归属 |
| `ruled_out` | 仅一次成功且其余 409/400、最终资产一致；或每次都是幂等返回且无重复副作用 | 并发结果统计、最终对账快照、锁/唯一约束线索 |
| `open_proof_gap` | 只看到偶发 500/延迟，未观察到资产变化；或仅凭前端状态/单次 200 | 记录测试强度与未命中原因，不改写为"存在竞态" |

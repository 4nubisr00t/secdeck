---
id: api-graphql-websocket-bola-checklist
title: "REST / GraphQL / WebSocket BOLA 与 Mass Assignment 双账号对比验证清单"
category: 01-Web
subcategory: api-authz
granularity: checklist
summary: "REST、GraphQL（Introspection、Field Suggestion、Alias/Batching、嵌套对象授权、Relay Cursor/ID 枚举）与 WebSocket（Origin/CSWSH、仅握手鉴权、消息级越权）双账号对比验证矩阵，以及 Mass Assignment 高危字段清单。"
prerequisites:
  - "已获授权测试两个同级普通账号（ROLE_A / ROLE_B），以及可选的只读/受限角色用于 BFLA 对照"
  - "每个对象由 A 创建并记录其 ID/URL/GraphQL global ID；用 B 的同名接口重放，保留完整请求与响应差异"
  - "不做破坏性删除/转账/提现；状态变更类接口只在自建测试对象上验证并在结束后清理"
reliability: high
tags: [api, rest, graphql, websocket, bola, idor, bfla, mass-assignment, introspection, field-suggestion, alias-batching, relay-cursor, cswsh, origin, handshake-auth, dual-account, access-control, authorization]
sources:
  - "strix/strix/skills/vulnerabilities/idor.md"
  - "strix/strix/skills/vulnerabilities/broken_function_level_authorization.md"
  - "strix/strix/skills/vulnerabilities/mass_assignment.md"
  - "strix/strix/skills/protocols/graphql.md"
  - "cloudflare-security-audit/skills/security-audit/ATTACK-CLASSES.md"
  - "cloudflare-security-audit/skills/security-audit/WEB-PROTOCOL-AND-AUTH.md"
  - "cloudflare-security-audit/skills/security-audit/DATA-ISOLATION-AND-LIFECYCLE.md"
  - "hack-skills/skills/api-authorization-and-bola/SKILL.md"
  - "hack-skills/skills/graphql-and-hidden-parameters/SKILL.md"
  - "hack-skills/skills/websocket-security/SKILL.md"
  - "hack-skills/skills/api-sec/SKILL.md"
---

## 精确特征 / 触发判据（版本差异矩阵、结构体偏移表、常量魔数、识别特征或前提条件）

### 1. REST BOLA / BFLA 双账号对比矩阵

| 测试面 | 请求构造（A 创建，B 重放） | 漏洞判据 | 常见误报/边界 |
|---|---|---|---|
| 单对象读取 | A：`POST /api/items` 得 `id=101`；B：`GET /api/items/101` | B 返回 200 且 body 含 A 的对象字段 | B 返回 200 但仅空壳/脱敏摘要→降级；404 与 403 要区分是否存在对象 |
| 单对象写/删 | B：`PUT/PATCH/DELETE /api/items/101`（仅自建对象） | B 的写操作改变 A 可见状态（版本号/更新时间/内容） | 只返回 200 但服务端 no-op 不算；DELETE 前备份 |
| 子资源/嵌套对象 | `GET /api/orders/101/items/202`、`/api/users/101/settings` | B 能读/改 A 的嵌套资源，即使顶层已做校验 | 有些接口只校验顶层归属、子资源按 ID 直查（典型 BOLA 缺口） |
| 批量/列表/导出 | `POST /api/items/batch-read {"ids":[101,102]}`；`GET /api/export?uid=101` | 批量接口未逐一鉴权，返回他人对象；导出文件含他人数据 | 列表接口仅返回公开字段→按敏感字段判断；导出链接需带鉴权才可下载 |
| ID 形态 | 数字自增、UUIDv1（时间可推）、短哈希、`base64(Type:id)` Relay ID | 连续/可预测枚举成功；把 B 的 ID 改成 A 的 ID 仍 200 | UUIDv4 不可枚举但可从响应/日志/分享链接泄露；不要盲扫全量 |
| 跨租户/跨组织 | B 在 header/body 带 `X-Tenant: A`、`org_id=A`、`tenant_id=A` | 服务端信任客户端传入的租户标识 | 无租户模型时不适用；注意缓存键/二级存储（ES/Redis）隔离漂移 |
| 方法级差异（BFLA） | B 用 `DELETE /api/admin/users/1`、`PATCH /api/admin/settings` | 普通用户可调管理功能（功能级越权，常伴随前端隐藏菜单） | 403 说明有校验；只靠隐藏按钮不算漏洞 |
| 参数/字段级越权 | B 在合法接口加 `?user_id=101`、`{"owner_id":101}` | 额外参数改变查询范围/归属 | 服务端忽略未知字段则不算；需要响应差异证明 |
| 版本漂移 | `/api/v1/items/101` vs `/api/v2/items/101`、`/api/internal/...` | 旧版本缺少新版本加上的归属校验 | 只测有证据存在的版本；从 JS/文档/响应头发现版本 |

### 2. GraphQL 审计面与判据

| 审计面 | 请求结构 | 判据 / 影响 | 边界 |
|---|---|---|---|
| Introspection | `POST /graphql {"query":"{__schema{types{name fields{name args{name type{name kind ofType{name}}}}}}}"}` | 返回完整 schema（含未公开 mutation/字段） | 生产关闭 Introspection 时不报错但仍是常见配置缺陷；仅此不等于越权 |
| Field Suggestion | 故意拼错字段 `{ user { passwrd } }` | 返回 `"Did you mean \"password\"?"` 泄露隐藏字段名 | 依赖 graphql-js 默认 suggestion；新版/禁用后无回显 |
| Alias / Batching | 同一请求多个 alias：`{ a:login(user:"x",pass:"1") b:login(user:"x",pass:"2") }` 或 JSON 数组批量 | 单请求绕过限流/尝试次数；2FA 码/优惠券可被枚举 | 服务端有 per-operation 限流/计数时无效；注意不是 DoS 泛洪 |
| 嵌套对象 AuthZ | 从 viewer 旁路进入他人对象：`query{ user(id:101){ orders { items { payment { cardLast4 } } } } }` | 顶层 `user` 有权限，嵌套解析器按 ID 直查未校验归属 | 只返回自己的数据时不算；需与 B 账号对照 |
| Relay Cursor / ID | `node(id:"VXNlcjoxMDE=")`、`user(id:101)`、`edges{cursor node{...}}` | base64 解码得到 `User:101`；cursor 可伪造/枚举他人节点 | 不透传任意 ID 时看 cursor 是否可预测；cursor 常是 base64 的 offset/id |
| 持久化查询/GET | `GET /graphql?query={...}`、`?queryId=...` | GET 可被缓存/CSRF；queryId 可遍历到未公开查询 | 需要确认服务端支持 GET 且无 CSRF 防护；纯 GraphQL POST 不适用 |
| Mutation 越权 | 用 B 的 token 调 A 可用的 mutation（改邮箱/角色/地址） | 操作成功或状态变化 | 需要实体级/字段级鉴权证据；只读查询不算 |
| 复杂度/深度限制 | 嵌套循环/多 alias 递归 | 缺失成本限制可被 DoS，但属于可用性风险 | 只有在授权范围明确包含资源耗尽测试时才验证，且不压测 |

### 3. WebSocket 审计面与判据

| 审计面 | 检查点 | 判据 | 边界 |
|---|---|---|---|
| 握手鉴权 | `GET /ws` 带 `Upgrade: websocket`、`Connection: Upgrade`、`Sec-WebSocket-Key`、`Sec-WebSocket-Version: 13` | 401/403 拒绝未带 Cookie/Token 的连接；仅握手时校验 | 需要真实 101 响应才算升级成功；仅 HTTP 200 可能不是 WS |
| Origin / CSWSH | 带 `Origin: https://attacker.example` 的握手，自动附浏览器 Cookie（跨站场景） | 服务端回 101 且后续消息被接受→跨站 WebSocket 劫持 | 若鉴权只靠 `Authorization` 头（浏览器跨站不能带）则不构成 CSWSH；必须验证服务器是否校验 Origin |
| 握手后消息级 AuthZ | 连接后发 `{"action":"get","id":101}`（A 的会话，B 的对象） | 服务端按消息逐条校验；若只看握手身份，可读/改他人数据 | 需要对比 A 自己的 id 与 B 的 id 响应差异 |
| Token 位置 | `?token=`、`Sec-WebSocket-Protocol: bearer.<token>`、`Cookie` | query token 会进代理/日志；子协议 token 需服务端解析 | 泄露位置要结合日志/Referer/缓存判断；仅格式存在不算漏洞 |
| 房间/频道订阅 | `{"subscribe":"room:101"}`、`socket.join(room)` | 订阅他人房间收到消息 | 只收到公开广播不算；需有敏感消息内容 |
| 重连/恢复 | reconnect token、lastEventId、session resume | 旧 token 未失效、可接续他人会话 | 需证明令牌跨用户可复用 |
| 消息注入 | 在聊天/通知字段塞 XSS/模板/命令语法 | 渲染端/下游是否二次求值 | 仅回显不执行不算；需要前端/下游证据 |

### 4. Mass Assignment 高危字段清单（按业务语义）

| 类别 | 高危字段（JSON/表单） | 常见后果 |
|---|---|---|
| 身份/权限 | `role`、`roles`、`is_admin`、`admin`、`is_staff`、`superuser`、`permissions`、`scopes`、`user_type`、`account_type` | 提权为管理员/获取额外 scope |
| 归属/租户 | `owner_id`、`user_id`、`created_by`、`tenant_id`、`org_id`、`organization_id`、`team_id`、`account_id` | 把对象划给他人/跨租户访问 |
| 状态/审批 | `status`、`state`、`verified`、`email_verified`、`phone_verified`、`approved`、`reviewed`、`is_active`、`banned`、`deleted_at`、`published` | 跳过审批流、解封、复活已删对象 |
| 金额/配额 | `balance`、`credits`、`points`、`amount`、`price`、`discount`、`currency`、`plan`、`tier`、`quota`、`limits`、`trial_ends_at` | 免费升级、篡改订单金额、刷余额 |
| 安全/凭据 | `password`、`password_hash`、`api_key`、`reset_token`、`two_factor_enabled`、`mfa_required`、`secret`、`access_token` | 绕过 2FA、接管账号、固定凭据 |
| 标志/配置 | `feature_flags`、`is_public`、`visibility`、`allow_guest`、`webhook_url`、`callback_url`、`redirect_uri` | 暴露私有内容、SSRF/开放重定向 |

- 判定要点：服务端把请求体整体反序列化到模型/实体并自动绑定，且没有 allowlist 或 `@JsonIgnore`/`$fillable`/`permit` 限制；响应/后续查询里出现被改字段即 `confirmed`。只返回 200 但字段仍为旧值→`ruled_out`。

## 核心原理与关键约束（只写决定成败的硬约束与绕过条件）

- **BOLA 的本质是"对象级鉴权缺失"**：接口通常验证了"已登录"，但用客户端提供的 ID 直接 `find(id)` 而没有 `AND owner_id = current_user.id`（或租户条件）。验证必须用两个同级账号对同一对象做 A/B 对照，并保留对象创建者、请求者、响应体三要素；只用一个账号测 401/403 看不出 BOLA。
- **ID 形态决定枚举策略**：自增数字/UUIDv1/短哈希可预测或可排序；UUIDv4 不可枚举但会出现在分享链接、导出文件、GraphQL 响应、日志中。Relay global ID 常是 `base64("Type:id")`，先解码再判断是否可伪造；GraphQL 的 `node(id:)` 与 REST 的 `/items/:id` 往往共用同一解析器，可能一个校验一个没校验。
- **GraphQL 不改变授权模型**：每个 resolver 都要独立做对象/字段/租户校验；顶层 viewer 有权限不代表嵌套 resolver 会复用该约束。Alias/Batching 把多个操作合并到一个 HTTP 请求，若限流按请求计数而不是按操作/字段计数，就能绕过登录/2FA/优惠券尝试次数限制；这是"授权/业务逻辑"问题，不要写成"GraphQL 注入"。
- **GraphQL 错误信息是信息泄露面**：Field Suggestion（`Did you mean`）与 verbose error 会暴露隐藏字段/mutation 名；Introspection 是官方特性而非漏洞本身，只有结合"未公开字段可被访问/可越权"才升级。生产关闭 Introspection 后仍可尝试猜测常见字段名。
- **CSWSH 的前提是浏览器自动附带凭据**：跨站页面发起 `new WebSocket("wss://target/ws")` 时会带目标站 Cookie（SameSite 规则对 WS 握手的限制因浏览器/版本而异），但无法自定义 `Authorization`。若服务端只校验 Cookie 且不检查 Origin/不要求额外令牌，才能读跨站消息。验证时同时测"带恶意 Origin"与"带无 Origin/正常 Origin"的对照，并检查浏览器对 Cookie 的实际附带条件。
- **仅握手鉴权是 WebSocket 最常见的越权根因**：连接建立后所有消息走同一长连接，服务端若把 `socket.user` 当作全部授权依据、消息里的对象 ID 不做归属校验，就会出现"拿着 A 的连接读 B 的数据"。必须对比同连接下 A/B 对象的响应差异，并检查订阅/房间加入是否有服务端归属校验。
- **Mass Assignment 的框架差异**：Rails strong parameters（`permit` 白名单）与 Laravel `$fillable/$guarded` 是显式防护；Django `ModelForm` 的 `fields='__all__'`、Spring `@ModelAttribute`/Jackson 默认绑定、Express `Object.assign(model, req.body)` 常导致批量绑定。嵌套对象（`user.profile.role`）与数组（`roles[]`）也要测；GraphQL input 类型同样可能接受未暴露的字段。
- **不要仅凭 200 判成功**：B 访问 A 对象可能返回 200 但空对象/脱敏摘要/错误 JSON；必须检查响应体字段、数量、时间戳等与 A 自己访问时的差异。反之，404 也可能是"存在但无权"（防枚举），要配合 A 的正常访问与 ID 变体判断。

## 可直接改参的检测 / 复核命令与结构片段（可立即复用的无害检测命令、请求骨架或分析片段）

### A1. 双账号 REST 对照骨架（只读 GET，写操作仅自建对象）

```bash
API="https://api.example.com"
A="Cookie: session=ROLE_A_SESSION"
B="Cookie: session=ROLE_B_SESSION"
# 1) A 创建对象并记录 id（示例接口，按实际替换）
OBJ=$(curl -sS -m 10 -X POST "$API/api/items" -H "$A" -H 'Content-Type: application/json' -d '{"name":"bola-probe-a"}')
ID=$(printf '%s' "$OBJ" | sed -nE 's/.*"id"[[:space:]]*:[[:space:]]*"?([^",}]+).*/\1/p')
echo "created id=$ID"
# 2) A 自己读 vs B 读同一对象：状态码/长度/关键字段对比
for who in A B; do
  H=$([ "$who" = A ] && echo "$A" || echo "$B")
  curl -sS -m 10 -o "/tmp/resp_$who.json" -w "$who status=%{http_code} size=%{size_download}\n" -H "$H" "$API/api/items/$ID"
done
diff -u /tmp/resp_A.json /tmp/resp_B.json | head -40
# 3) B 尝试常见参数级越权（只读）
curl -sS -m 10 -o /dev/null -w 'param-user_id=%{http_code}\n' -H "$B" "$API/api/items/$ID?user_id=A_USER_ID"
curl -sS -m 10 -o /dev/null -w 'header-tenant=%{http_code}\n' -H "$B" -H 'X-Tenant-Id: A_TENANT_ID' "$API/api/items/$ID"
# 4) 清理自建对象（A 删除）
curl -sS -m 10 -X DELETE -H "$A" "$API/api/items/$ID" -o /dev/null -w 'cleanup=%{http_code}\n'
```

### G1. GraphQL Introspection / Field Suggestion / Alias / Relay ID 探针

```bash
GQL="https://target.example.com/graphql"
A="Authorization: Bearer ROLE_A_TOKEN"
B="Authorization: Bearer ROLE_B_TOKEN"
# Introspection（只看 schema 标题与类型数量，保存到本地）
curl -sS -m 10 "$GQL" -H "$A" -H 'Content-Type: application/json' \
  -d '{"query":"{__schema{queryType{name} mutationType{name} types{name kind fields{name}}}}"}' -o /tmp/gql_schema.json
head -c 500 /tmp/gql_schema.json; echo
# Field Suggestion：故意拼错字段名，观察 errors[].message 是否含 Did you mean
curl -sS -m 10 "$GQL" -H "$A" -H 'Content-Type: application/json' \
  -d '{"query":"{__typename viewer { usernme }}"}'
# Alias 批量（仅 2 个无害探测值，验证是否单请求返回多个结果；不要用于爆破）
curl -sS -m 10 "$GQL" -H "$A" -H 'Content-Type: application/json' \
  -d '{"query":"{ a:__typename b:__typename }"}'
# Relay global ID 解码：VXNlcjoxMDE= 即 User:101（示例）
printf '%s' 'VXNlcjoxMDE=' | base64 -d; echo
# 用 B 的 token 通过 node(id:) 读取 A 的对象（换成 schema 中真实类型与 A 的 id）
curl -sS -m 10 "$GQL" -H "$B" -H 'Content-Type: application/json' \
  -d '{"query":"query($id:ID!){ node(id:$id){ __typename ... on User { id email } } }","variables":{"id":"VXNlcjoxMDE="}}'
```

### W1. WebSocket 握手 / Origin / 消息级越权验证（Node ws）

```js
// 用法：TARGET_WS=wss://target.example.com/ws COOKIE_A='...' COOKIE_B='...' node ws-probe.mjs
import WebSocket from "ws";
const url = process.env.TARGET_WS;
const cookie = process.env.COOKIE_A || "";
function probe(label, headers, messages) {
  return new Promise((resolve) => {
    const ws = new WebSocket(url, { headers });
    const t = setTimeout(() => { ws.terminate(); resolve({ label, timeout: true }); }, 6000);
    const out = [];
    ws.on("open", () => { for (const m of messages) ws.send(typeof m === "string" ? m : JSON.stringify(m)); });
    ws.on("message", (d) => out.push(String(d).slice(0, 200)));
    ws.on("unexpected-response", (_req, res) => { clearTimeout(t); resolve({ label, status: res.statusCode }); });
    ws.on("error", (e) => { clearTimeout(t); resolve({ label, error: String(e.message).slice(0, 160) }); });
    ws.on("close", (code) => { clearTimeout(t); resolve({ label, code, out }); });
  });
}
const msgs = [{ action: "get", id: "A_OBJECT_ID" }, { action: "get", id: "B_OBJECT_ID" }];
console.log(await probe("normal-origin", { Cookie: cookie, Origin: "https://target.example.com" }, msgs));
console.log(await probe("evil-origin", { Cookie: cookie, Origin: "https://attacker.example" }, msgs));
console.log(await probe("no-cookie", { Origin: "https://target.example.com" }, msgs));
```

### M1. Mass Assignment 字段注入探针（只改自建对象，逐字段验证）

```bash
API="https://api.example.com"; A="Cookie: session=ROLE_A_SESSION"; ID="A_OWN_ITEM_ID"
# 先读原始对象，记录 role/status/owner_id/balance 等基线
curl -sS -m 10 -H "$A" "$API/api/users/me" -o /tmp/me_before.json
# 逐个字段单独试（不要一次全塞，便于定位哪个字段可绑定）
for body in '{"role":"admin"}' '{"is_admin":true}' '{"status":"approved"}' '{"owner_id":"ROLE_B_ID"}' '{"balance":99999}' '{"plan":"enterprise"}'; do
  printf '%-32s ' "$body"
  curl -sS -m 10 -X PATCH "$API/api/users/me" -H "$A" -H 'Content-Type: application/json' -d "$body" -o /tmp/me_after.json -w '%{http_code}\n'
  # 回读 me 并 diff，确认字段是否真被改（200 不算数）
  curl -sS -m 10 -H "$A" "$API/api/users/me" -o /tmp/me_check.json
  diff -q /tmp/me_before.json /tmp/me_check.json >/dev/null && echo "  unchanged" || echo "  CHANGED -> inspect diff"
done
```

### T1. 三态判定

| 状态 | 条件 |
|---|---|
| `confirmed` | B 对 A 对象返回与 A 自身相同的敏感数据/成功写入；或 GraphQL 嵌套/Relay 直查返回他人字段；或 WebSocket 恶意 Origin 101 且收到他人数据；或注入字段在回读中真实变化 |
| `ruled_out` | B 得到 401/403（对象级/功能级校验生效）；GraphQL 返回空/错误且无数据；WS 握手 401/403；注入字段回读不变 |
| `open_proof_gap` | 只有 Introspection/Field Suggestion/版本线索、单个 200 空壳、对象 ID 可预测但未拿到他人数据、WS 仅握手 101 未验证消息级数据 |

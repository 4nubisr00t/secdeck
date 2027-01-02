---
name: web-auth-session
description: 系统化审计认证授权、双账号越权、JWT、OAuth 与找回流程
---

# Web 认证、授权与会话审计（web-auth-session）

## 适用边界
- 适用：登录/登出/改密/找回、验证码与 OTP、MFA、JWT/API Key、OAuth/OIDC/SSO、对象级越权（BOLA）、功能级越权（BFLA）、未授权直访、路径/方法/Header 归一化差异、会话固定与失效。
- 不适用：纯服务端注入/RCE（转 `web-injection-rce`）；纯业务逻辑价格/库存/优惠券（转 `web-business-logic`）；已拿到完整服务端源码时，本 skill 的请求矩阵只做运行时验证，代码定位交 `web-source-audit`。
- 账号前提：A/B 同权同租户测水平越权，低权/高权测垂直越权，跨租户另建 C；只有单账号时只做未授权直访与认证流程，越权结论记 `open_proof_gap`。每条请求保存方法、路径、Header、凭据、Body、状态与响应体，报告脱敏但本地证据保留可复现值。

## 核心原理
1. 认证回答“你是谁”，授权回答“你能否对这个对象做这个动作”，会话是认证结果在一段时间内的载体；三者共用 Cookie/Token/Header 中的主体标识。
2. 越权本质是检查点与执行点看到的主体/对象/动作不一致：前端传了 `userId`、网关按另一条路径放行、方法覆盖改了最终动词、Header 注入了可信身份。
3. 双账号实时差分是消除噪声的硬标准：同一请求分别用 A、B 凭据发送，响应或状态变化不同才算越权；单账号看到 200 或空数据不构成结论。
4. 客户端隐藏按钮、路由守卫、响应里裁掉字段都不是授权控制；唯一可信的是服务端对每个对象、每个动作、每个字段的检查。
5. JWT/OAuth 缺陷最终要落到“伪造了谁”“拿到了谁的码/令牌”“把谁绑到了谁”上，不能停在配置项缺失。

## 0. 判据表：先决定测什么
| 手上状态 | 首个动作 | 结论门槛 |
| --- | --- | --- |
| 只有未登录态 | 直访业务接口与管理接口 | 200 且返回非公开数据/完成状态变化 → confirmed |
| 有 A、B 同权账号 | 水平矩阵：A 的 token 访问 B 的对象 | A→B 与 B→B 响应一致且含 B 数据 → confirmed |
| 有低权、高权账号 | 垂直矩阵：低权调高权接口 | 低权 200 且拿到高权数据/完成管理动作 → confirmed |
| 403/401 | 先区分认证层与授权层，再跑归一化矩阵 | 401 是未认证；403 只有被绕过并产生真实效果才算 |
| 响应里有 JWT | 解码 header/claim，确认服务端验签与 claim 绑定 | 篡改/伪造 token 被接受并授予身份 → confirmed |
| 有第三方登录 | 画完整 authorize→callback→token 流程 | 码/令牌/账号绑定错位 → confirmed |
| 有找回/OTP/MFA | 走完签发→校验→消费→失效生命周期 | 实际改掉 B 的密码或绕过 MFA → confirmed |
| 返回 200 但为空/登录页 | 先排除 SPA fallback、空列表、统一错误包装 | 不算越权，见误报表 |

## 1. 账号矩阵与基线
```bash
BASE=https://app.example.local; mkdir -p evidence/auth && cd evidence/auth
for pair in "A:$TOKEN_A:a" "B:$TOKEN_B:b" "LOW:$TOKEN_LOW:low" "HIGH:$TOKEN_HIGH:high"; do
  IFS=: read -r label tok who <<<"$pair"
  printf 'Authorization: Bearer %s\n' "$tok" > "$who.hdr"
  curl -sS -H "@$who.hdr" "$BASE/api/me" -o "$who.me.json" -w "$who %{http_code}\n"
done
jq -r '{id,tenant_id,role,plan,email}' a.me.json b.me.json low.me.json high.me.json
```
- 基线记录：用户 id、租户/组织 id、角色、套餐、对象归属字段名（`owner_id`/`user_id`/`tenant_id`/`org_id`），不同接口字段名逐个确认。
- A/B 取同角色、同租户、不同用户，各自建至少 1 个测试对象（订单、文档、项目、工单），B 的对象 id 记入 `b_ids.txt`；低权取普通成员，高权取管理员/运营，记录高权独有接口与字段。
- 写操作只作用于自建测试对象；对 B 的对象先读后写，写后用 B 视角复查状态，避免破坏共享数据。

## 2. 双账号越权矩阵（BOLA / BFLA）
| 测试 | 请求身份 | 目标 | confirmed 信号 | 不算 confirmed |
| --- | --- | --- | --- | --- |
| 水平读 BOLA | A | B 的对象 id | A 的响应含 B 的对象字段/正文，与 B 自读一致 | 200 空对象、统一错误包装、仅返回公开字段 |
| 水平写 BOLA | A | B 的对象 id | B 视角看到字段/状态被 A 修改 | 响应成功但 B 视角无变化 |
| 垂直 BFLA | 低权 | 高权接口 | 低权 200 且拿到管理数据/完成管理动作 | 仅前端菜单隐藏；服务端 403 |
| 未授权直访 | 无凭据 | 业务/管理接口 | 返回非公开数据或完成状态变化 | 302 到登录、200 登录页 |
| 跨租户 | A（租户1） | B 的对象（租户2） | 跨租户数据或状态变化 | 同租户不同用户混称跨租户 |
| 批量/导出/搜索 | A | 含 B id 的过滤条件、批量体、导出任务 | 输出含 B 的数据或汇总 | 仅返回 A 自己的数据 |
| 字段级读取 | A | B 的对象详情/列表 | 多出 B 的邮箱、手机、内部备注等未授权字段 | 字段本就在 A 的权限范围内 |
| 字段级写入 | A | 自己的资料/对象 | 提交 `role`、`tenant_id`、`owner_id`、`is_admin`、`status` 后服务端实际采纳 | 字段被忽略或仅回显 |

```bash
# 水平读：同一对象分别用 A、B 读，diff 响应体
curl -sS --path-as-is -D a_get.hdr -H "@a.hdr" "$BASE/api/orders/<B_OBJ_ID>" -o a_get.body
curl -sS --path-as-is -D b_get.hdr -H "@b.hdr" "$BASE/api/orders/<B_OBJ_ID>" -o b_get.body
diff -u <(jq -S . a_get.body) <(jq -S . b_get.body) | head -60
# 水平写：A 改 B 的对象，再用 B 读回确认
curl -sS -X PATCH -H "@a.hdr" -H 'Content-Type: application/json' -d '{"note":"probe-a-to-b"}' "$BASE/api/orders/<B_OBJ_ID>" -o a_patch.body -w 'A->B %{http_code}\n'
curl -sS -H "@b.hdr" "$BASE/api/orders/<B_OBJ_ID>" -o b_after.json && jq '.note' b_after.json
# 方法×身份矩阵：记录状态码、长度、响应体哈希，便于二次复核
for m in GET POST PUT PATCH DELETE; do for who in none a b low high; do
  if [ "$who" = none ]; then hdr=(); else hdr=(-H "@$who.hdr"); fi
  curl -sS --path-as-is -X "$m" "${hdr[@]}" "$BASE/api/admin/users/<B_OBJ_ID>" -o "matrix_${m}_${who}.body" -w "$m $who %{http_code} %{size_download}\n"
done; done | tee matrix.txt; sha256sum matrix_*.body > matrix.sha256
```
- 先看业务语义：统一返回 `{"code":0,"data":null}` 的 200 不等于成功；读 `data`、业务码、后续 B 视角状态。
- 批量接口是高频漏点：把 B 的 id 混入数组、把 `ids` 改成 B 的集合、把 `tenant_id`/`org_id` 改成 B 的；确认返回条目数与内容。导出、搜索、排序、统计同样比对：导出是否含 B 的行、`owner_id` 过滤是否被忽略、搜索 B 的私有标题是否命中。
- 响应字段裁剪不替代对象鉴权：A 读 B 的对象只返回 `id` 与公开标题仍是对象级越权，按实际暴露字段定影响。

## 3. 未授权直访与路径/方法/Header 归一化
| 变体 | 示例 | 验证点 |
| --- | --- | --- |
| 尾斜杠/重复斜杠 | `/admin/`、`//admin//`、`/api//v1/users` | 代理与后端路由是否同一归一化 |
| 点段 | `/./admin`、`/x/../admin`、`/admin/.` | 网关放行后后端是否解析到受保护路由 |
| 编码 | `/%61dmin`、`/admin%2f`、`/%2e%2e/admin`、双编码 `%252e` | 只解一次还是多次解码；是否拒绝歧义编码 |
| 矩阵参数/分号 | `/admin;foo=bar`、`/admin;.css`、`/admin/..;/` | Java/Tomcat 风格路径参数是否被后端忽略 |
| 后缀/大小写 | `/admin.json`、`/Admin`、`/ADMIN` | 路由大小写敏感性与后缀匹配 |
| 方法 | GET/POST/PUT/PATCH/DELETE/HEAD/OPTIONS/TRACE | 鉴权是否只挂在某个方法上 |
| 方法覆盖 | `X-HTTP-Method-Override: PUT`、`X-Method-Override`、`X-HTTP-Method`、`_method=DELETE` | 代理按原方法放行、后端按覆盖后的方法执行 |
| 路径重写头 | `X-Original-URL: /admin`、`X-Rewrite-URL: /admin` | 后端是否信任前端可伪造的重写头 |
| IP/身份/主机头 | `X-Forwarded-For: 127.0.0.1`、`X-Real-IP`、`X-Forwarded-Host: localhost`、`X-Forwarded-User`、`X-Remote-User`、`Host: localhost` | 是否把客户端头当成本地/已认证身份或用于路由 |

```bash
# 路径变体必须加 --path-as-is，否则 curl 会先替服务端归一化
for p in '/admin' '/admin/' '//admin//' '/./admin' '/x/../admin' '/%61dmin' '/admin%2f' '/admin;foo=bar' '/admin.json' '/Admin'; do
  curl -sS --path-as-is -H "@low.hdr" -o /dev/null -w "%{http_code} %{size_download} $p\n" "$BASE$p"
done | tee path_matrix.txt
# 方法与覆盖头：以低权 token 测高权动作
curl -sS --path-as-is -X POST -H "@low.hdr" -H 'X-HTTP-Method-Override: DELETE' -H 'X-Original-URL: /api/admin/users/<B_OBJ_ID>' "$BASE/api/users/<B_OBJ_ID>" -w '\n%{http_code}\n'
# 可信头矩阵：逐个加，不叠加，观察响应差异
for h in 'X-Forwarded-For: 127.0.0.1' 'X-Real-IP: 127.0.0.1' 'X-Forwarded-Host: localhost' 'X-Original-URL: /api/admin/users' 'X-Rewrite-URL: /api/admin/users'; do
  curl -sS --path-as-is -H "@low.hdr" -H "$h" "$BASE/api/users" -o /dev/null -w "%{http_code} $h\n"
done | tee header_matrix.txt
```
- 先确定保护层在哪：网关/WAF 的 403 与后端的 403 在响应体、Server 头、request-id 上往往不同；只绕过网关但后端仍拒绝，不算越权。
- 200 只代表 HTTP 成功；用业务码、响应字段、后续读回状态判断是否到达受保护处理器。方法覆盖只在两个组件看到不同最终方法时成立；路径变体只在一个组件放行、另一个命中受保护路由时成立，统一 404/400 是归一化正确，记 `ruled_out`。

## 4. JWT 签名、算法、密钥与 Claim 校验
```bash
jwt_tool <JWT> -d                      # 只解码看头与载荷，不把“能解码”当漏洞
printf '%s\n' '<JWT>' > jwt.txt && hashcat -m 16500 -a 0 jwt.txt WORDLIST --potfile-path jwt.pot  # HS256 离线弱密钥
jwt_tool <JWT> -T                      # 生成 alg=none/算法混淆/篡改 claim 变体后逐一重放
```
| 检查项 | 测试 | confirmed 判据 |
| --- | --- | --- |
| 签名是否真的验证 | 改 payload 一个字符保留原签名；把签名段置空 | 服务端接受并返回受保护数据/授予身份 |
| `alg: none` | `alg` 改 `none`/`None`/`NONE`，去掉或保留签名段 | 无签名 token 被接受 |
| 算法混淆 | RS256 公钥当 HS256 密钥签名；或反之 | 服务端按错误算法验签通过 |
| 弱 HMAC 密钥 | hashcat/jwt_tool 离线字典、已知默认密钥 | 破解出密钥且能签出被接受的 token |
| `kid` 注入 | 路径穿越读文件、SQL/命令拼接、指向已知密钥 | 服务端用攻击者选定的密钥验签通过 |
| `jku`/`x5u` | 指向 `https://OAST_DOMAIN/jwks.json`，观察是否回连并采用 | 服务端从不可信 URL 取钥并接受伪造 token |
| Claim/时间绑定 | 改 `sub`/`uid`/`role`/`tenant`/`scope`/`aud`/`iss`，重放过期 token，改 `exp`/`nbf` | 越权身份、跨受众或过期 token 被接受 |
| 生命周期 | 登出、改密、降权后重放旧 token；旧 refresh token 再换一次 | 旧 token 仍可访问，或旧 refresh 未失效/复用未触发整族吊销 |
- 先确认服务端是否验签：改 payload 直接 401 时，`kid/jku` 只在能控制密钥选择时才值得继续；`aud`/`iss` 必须对当前服务校验。
- `jku`/`x5u` 回连只证明取钥请求发出，还要看到服务端采用该钥签发的 token；只有回连无采用记 `open_proof_gap` 或加固项。JWT 存在 `localStorage`/URL/日志中需结合 XSS、Referer、日志读取路径证明接管，不能仅凭存储位置定 confirmed。

## 5. OAuth / OIDC / SSO 回调绑定
| 检查项 | 具体测试 | confirmed 判据 |
| --- | --- | --- |
| `redirect_uri` 精确匹配 | 改路径、加 `../`、加 `?next=`、换子域、加端口、用 `@`/`#` 混淆、留 `localhost` | 授权码/令牌被送到攻击者可控目标，或跳到开放重定向后泄露 code |
| `state` 绑定 | 删除、留空、复用旧值、换成另一会话的值；跨浏览器完成回调 | 登录 CSRF：受害者浏览器被登录到攻击者账号，或账号绑定错位 |
| PKCE | 去掉 `code_challenge`、改 `plain`、换 `code_verifier`、重复用 code | 公共客户端授权码可被截获后换取令牌 |
| `nonce`/ID Token | 去掉或复用 nonce；改 `aud`/`iss`/`exp`/签名；用另一 client 的 token 重放 | nonce 不匹配或错误受众/签发者的 token 被接受 |
| 账号绑定 | 用攻击者 IdP 账号完成回调，观察绑定到哪个本地账号 | 攻击者 IdP 身份绑定到受害者本地账号或反之 |
| 授权码重放 | 同一 code 换两次 token；换 client 换 redirect_uri 再换 | 第二次仍成功或签发新会话 |
| 多 IdP 混淆 | A 提供商的 code/state 投到 B 提供商回调 | 跨提供商 token 被接受 |

```bash
# 1) 记录正常流程：authorize、回调、token 请求、最终 Cookie/会话
# 2) 在浏览器 A/B 两个隔离配置里各自发起登录，交换/删除 state、替换 code 后完成回调
# 3) redirect_uri 变体看最终 Location 与 code 实际落点，不只看 302
curl -sS -D - -o /dev/null --path-as-is 'https://idp.example.com/authorize?response_type=code&client_id=<CLIENT>&redirect_uri=https%3A%2F%2Fapp.example.local%2Fcallback%2F..%2F..%2F%40OAST_DOMAIN&state=<STATE>&scope=openid'
```
- 先确认角色：授权服务器负责 `redirect_uri` 白名单与 code 签发，客户端负责校验 state、nonce、aud、iss 与会话绑定，缺陷归因到实际做错决策的组件。
- `state` 存在但不与浏览器会话绑定（可预测、固定、只存前端）仍可构成登录 CSRF；要跨会话完成回调并看到受害者会话变成攻击者身份。开放重定向单独只是跳转问题，只有授权码/令牌随跳转落到攻击者目标才升级为账号接管；SAML 断言先用 `kb_search("SAML signature wrapping assertion")` 核对签名包裹与收件人校验，不凭“有签名”判安全。

## 6. 密码找回、验证码与 Token 生命周期
| 环节 | 测试 | confirmed 判据 |
| --- | --- | --- |
| 找回 token 泄露 | 看响应体、前端 JS、跳转 URL、Referer、日志；点外链后抓 Referer | 用泄露的 token 实际改掉 B 的密码 |
| Host 头污染 | 找回请求改 `Host`/`X-Forwarded-Host` 为 `OAST_DOMAIN`，检查邮件链接主机 | 邮件中的 token 被发到攻击者可控主机且可用于重置 |
| 参数 IDOR | A 的 reset/change 请求里换 `email`/`userId`/`token` 为 B | 用 A 的会话或 token 改掉 B 的密码 |
| Token 弱随机 | 多次申请看长度、字符集、时间戳/用户 id 相关性；同用户旧 token 是否仍有效 | 可预测/可枚举并成功重置 B |
| 一次性与过期 | 同一 token 用两次；等待过期再用；新申请后旧 token 是否失效 | 二次使用或过期 token 仍成功 |
| 会话失效 | 重置成功后重放旧会话、旧 refresh token、其他设备会话 | 旧会话仍能访问 B 的账号 |
| OTP 校验缺陷 | A 的 OTP 用到 B；同一 OTP 二次登录；旧 OTP 仍有效；`null`/`000000`/`[]`/`["1234","<有效码>"]` | 成功登录 B 或绕过二次验证 |
| 强制浏览/跳步 | 不提交 OTP 直接访问登录后接口；换用低保障 token 调高保障接口 | 服务端返回受保护数据或完成高保障动作 |
| MFA 生命周期 | 关闭/更换 MFA、生成备份码、改密后是否自动降级 | 仅凭第一因子或旧会话即关闭/绕过 MFA |
| 速率与锁定 | 有界尝试 OTP/找回 token；观察 429/锁定/验证码是否跨路径生效 | 无有效限制且实际枚举成功；仅“有限制但可换 IP”需给真实成功证据 |

```bash
# 找回：用 A 的邮箱申请并保存完整响应与收到的链接；Host 污染仅换成自己控制的回连域名
curl -sS -X POST "$BASE/api/auth/password/forgot" -H 'Content-Type: application/json' -d '{"email":"a@example.com"}' -D forgot_a.hdr -o forgot_a.json
curl -sS -X POST "$BASE/api/auth/password/forgot" -H 'Content-Type: application/json' -H 'Host: OAST_DOMAIN' -H 'X-Forwarded-Host: OAST_DOMAIN' -d '{"email":"a@example.com"}' -o forgot_host.json
# 重置消费：同一 token 连续提交两次，第二次必须失败；随后用新密码登录验证
curl -sS -X POST "$BASE/api/auth/password/reset" -H 'Content-Type: application/json' -d '{"token":"<RESET_TOKEN>","email":"b@example.com","new_password":"<NEW_PASSWORD>"}' -w '\n%{http_code}\n'
```
- 找回 token 必须服务端与“用户 + 动作 + 一次性 + 有效期”绑定；只校验 token 存在、不校验归属是常见 IDOR 根因。
- 邮件/短信送达是外部环节：没有收件能力时保留请求与缺口说明，不把“响应 200”写成账号接管。OTP 响应篡改（把 `"success":false` 改 `true`）只影响客户端，必须用改后的状态访问受保护接口并拿到数据才算。
- 账号枚举（不同提示/状态码/耗时）单独只是信息泄露，只有与 token 泄露、弱 token、Host 污染等组合成接管才升级。

## 7. 工具与 KB 查表时机
- 统一入口：用 `kb_search(query)` 检索、用 `kb_show(id)` 取条目全文。协议不熟或命中变体时：先 `kb_search("JWT alg none key confusion")`、`kb_search("OAuth redirect_uri state PKCE")`、`kb_search("password reset token IDOR")`、`kb_search("403 path normalization bypass")`；命中后用 `kb_show(id)` 取完整命令与已知坑，再对目标实测。
- 遇到 401/403、WAF、方法覆盖、路径变体时：`kb_search("401 403 bypass header path")`，`kb_show(id)` 对齐头部清单与最终方法语义，避免只测一种编码；KB 未命中时记录查询词与目标响应，不因无条目跳过，冲突时以目标版本与实测为准。
- 需跨技能协同验证时按需 `load_skill(name)` 或在派单时组合绑定：`web-js-api-mining`（先补隐藏接口与前端路由清单）、`web-business-logic`（找回/绑定/审批等状态机绕过与竞态）、`web-ssrf-xxe-deser`（`jku`/`x5u`/回调 SSRF 与跳转链）、`web-source-audit`（拿到源码后定位中间件与校验行）；加载后按其步骤执行，结论仍按本 skill 的三态标准判定。

## 领域自然分裂点
- `subagent_spawn(board_scope="new", ...)`：出现独立身份域或独立证据链时开新房间——每个第三方 IdP/SSO 提供商单独一间（`skills=["web-auth-session"]`）；独立管理台域名或独立租户单独一间（`skills=["web-auth-session","web-js-api-mining"]`）；完整源码已恢复、需代码级定位中间件与校验行时（`skills=["strat-whitebox-audit","web-source-audit"]`）；拿到云凭据/API Key 需另一套资源验证时（`skills=["web-auth-session","cloud-k8s-audit"]`）。新房间继承同一 A/B 账号矩阵与证据目录约定。
- `subagent_fork`：同一房间内并行验证互斥假设——同一个 403 是路径归一化、Header 信任还是方法覆盖；同一个 JWT 拒绝是签名错、受众错还是过期；同一个 OTP 入口是复用、跨账号还是强制浏览；同一找回入口是 Host 污染、IDOR 还是弱 token。绑定 `skills=["web-auth-session"]`（涉及状态机并发时加 `web-business-logic`）。fork 共享 A/B token 与证据目录，各自只写 `hypothesis-*.md`，最后回主节点合并。
- 不分裂：单账号、单接口、单变体直接在当前节点做完；缺少 B 账号时不开越权房间，先记录 `open_proof_gap`。

## 三态验收标准
- `confirmed`：必须有独立可复现的真实影响证据。访问控制类（BOLA/BFLA/未授权直访）的最低门槛是**双账号实时对比**：同一请求用 A、B（或低权、高权）各发一次，低权方拿到对方数据、完成对方动作或进入高权功能，且 B 视角/后续读回能复现；只贴单账号 200、只看到前端隐藏按钮、只改客户端响应不算。认证类：伪造/篡改 token 被服务端接受并授予目标身份；OAuth 码/令牌落到错误主体；用泄露/弱/未绑定 token 实际重置 B 的密码或绕过 MFA。每条保存原始请求、响应、两次独立复现的时间戳与命令。
- `ruled_out`：必须点名精确阻断位置——黑盒写清哪个请求、哪个状态码、哪个错误码/响应字段（如 `403 {"code":"FORBIDDEN_OBJECT"}`、`401 {"error":"invalid_signature"}`、`429 rate_limited`）；白盒写清中间件/函数/行号与判断条件。还要给出另一侧对照：B 自读 200 而 A 读 403，说明对象鉴权生效；正确 token 通过而篡改 token 401，说明验签生效。不能只写“试了不行”。
- `open_proof_gap`：遇到 403/WAF/验证码、缺 A/B 或低/高账号、无邮件/短信收件能力、需受害者浏览器交互、token 被加密或需设备指纹时，保留完整复现步骤、请求模板、已拿到的部分响应与缺口说明；继续可做的未授权与只读验证，不得静默丢弃，也不得把“响应像成功”写成 confirmed。

### 常见误报排除
| 现象 | 为什么不算 | 正确处置 |
| --- | --- | --- |
| A 读 B 的对象返回 200 | 可能是空对象、统一错误包装或 SPA fallback HTML | 校验业务码、Content-Type、响应字段与 B 自读 diff |
| 403 换成 200 | 可能只是静态页/登录页/空列表 | 看是否含受保护数据或状态变化 |
| 前端隐藏了按钮/路由 | 只是 UI 控制，不代表服务端授权 | 用低权 token 直调接口 |
| JWT 能 base64 解码 | JWT 载荷本就明文 | 验证服务端是否验签、是否接受篡改 |
| `alg:none` 变体被 401 | 说明服务端拒绝无签名 token | 记 `ruled_out`，不要写“存在算法缺陷” |
| 找回接口提示“邮件已发送” | 统一提示常是防枚举设计 | 查实际收件、token 是否可用、是否发往 B |
| OTP 输错无限提示 | 没有成功登录就没有绕过 | 有界尝试，记录 429/锁定；成功才升级 |
| 429/验证码 | 是限制生效的信号 | 记 `ruled_out` 或 `open_proof_gap`，不称绕过 |

## 验证与收尾清单
- [ ] A/B 同权、低/高权账号基线齐全；每个身份记录了 id、租户、角色与自建测试对象。
- [ ] 水平矩阵覆盖读、写、批量、导出/搜索、字段级；垂直矩阵覆盖高权独有接口与字段写入。
- [ ] 每个越权结论都有 A 与 B（或低权与高权）的成对请求、响应 diff、B 视角读回证据。
- [ ] 未授权直访、路径/方法/Header 归一化矩阵已跑；401 与 403 分层记录，200 伪成功已排除。
- [ ] JWT 检查覆盖验签、算法、密钥选择、claim 绑定、过期与登出/改密后的失效；每个变体有重放结果。
- [ ] OAuth/SSO 覆盖 redirect_uri、state、PKCE、nonce、ID Token 校验、账号绑定与 code 重放。
- [ ] 找回/OTP/MFA 覆盖泄露、IDOR、弱随机、一次性、过期、会话失效与步骤跳过；外部送达缺口已注明。
- [ ] 所有结论按 `confirmed` / `ruled_out` / `open_proof_gap` 标注，附原始请求响应路径与复现命令；报告中的 token/Cookie/密码已脱敏。

---
name: strat-blackbox-hunt
description: 黑盒主战子Root：信息收敛、高胜率排序、正交派单、动态黑转白，杜绝只侦察无产出
---

# 黑盒主战子 Root（strat-blackbox-hunt）

## 适用边界

- **适用**：目标只有可访问的 URL / 域名 / API / 小程序前端资源，没有（或暂未拿到）源码；需要把"侦察清单"推进到"可复现的漏洞结论"；一个目标由本节点统筹，负责收敛信息、排序、派单、收口。
- **不适用**：已拿到源码/制品 → 直接交给 `strat-whitebox-audit`；只做资产面初筛 → `web-recon`；单类漏洞的精细验证 → 各验证类技能（`web-auth-session` / `web-business-logic` / `web-injection-rce` / `web-ssrf-xxe-deser`）。
- **本节点是"排兵布阵者"而非"疲于奔命的单兵"**：自己只做①信息收敛 ②排序 ③派单 ④证据抽检；具体打点交给 Worker，自己不陷入单条链路的深挖。

## 核心原理

黑盒最典型的失败是"侦察饱和、发现为零"：URL 越爬越多、字典越跑越久，但没有一条被证明。根因是信息没有收敛成"可证伪的测试单元"，任务没有按"成功概率 × 影响"排序，兵种同质化（全是扫目录）。本技能用**四步状态机**破局：

```
S1 信息收敛  → S2 高胜率排序 → S3 正交派单 → S4 动态黑转白
        ↑                ↓              ↓
        └──── 新证据回流（每轮只回填「新参数/新角色/新响应差异」）──┘
```

原则：**一个测试单元 = 可判定真/假的最小假设**（例：`GET /api/orders/{id}` 以角色 B 的会话读取角色 A 的订单）。不能写成该形式的侦察结果不算"信息"，只是噪音。

## S1 信息收敛：Actor × Resource × Action × Risk 测试矩阵

收集四类输入，逐条压缩进矩阵：
1. **URL / 路由**：爬虫 + JS 提取 + 接口文档 + 响应头/报错回显里的路径；归一化去重（数字 ID → `{id}`，UUID → `{uuid}`）。
2. **JS 路由与隐藏接口**：`web-js-api-mining` 提取接口、SourceMap、硬编码密钥/角色常量；`grep -oE '"(/api|/admin|/internal)[^"]*"' *.js | sort -u`。
3. **角色与凭证**：至少准备两套自有测试账号（A=普通用户、B=另一租户用户、可选 C=管理员），记录 Cookie/Token/CSRF token 差异。
4. **认证头与参数**：`Authorization`、`X-User-Id`、`X-Tenant`、自定义签名字段、`role=`/`orgId=` 等可操纵参数。

| 列 | 内容 | 示例 |
|---|---|---|
| Actor | 发起方身份 | 匿名 / 用户A / 用户B(跨租户) / 普通用户提权 |
| Resource | 被操作对象 | `/api/orders/{id}`、`/api/users/{uid}/profile` |
| Action | 动作 | read / update / delete / export / approve |
| Risk | 风险假设 | BOLA 越权读、质量赋值改 `role`、逻辑绕过、SSRF、注入 |
| Evidence | 已有线索 | JS 中出现该路由但文档无；响应字段含 `role` |
| Priority | 计算得分 | 见 S2 |

输出物：`surface.jsonl`（字段：method, path, params, auth, actor_hint, risk_class, source）。**没有进矩阵的路径不派单。**

## S2 高胜率优先排序

不按字典序号扫描，按"影响 × 可达性 × 证据强度 ÷ 验证成本"排序。经验优先级（从高到低）：

| 优先级 | 类别 | 典型信号 | 首选验证技能 |
|---|---|---|---|
| P0 | IDOR / BOLA / BFLA | 路径或参数含 `id/userId/orgId/toolId`，且两账号可各建一条对象 | `web-auth-session` |
| P0 | 业务逻辑与并发绕过 | 金额、数量、折扣、审批状态机、优惠券、退款、积分；`price=`、`status=` 可提交 | `web-business-logic` |
| P1 | 未授权敏感 API 与隐藏后台路由 | 前端 bundle 里出现 `/admin/`、`/internal/`、`/manage/` 而页面无入口 | `web-js-api-mining` + `web-auth-session` |
| P1 | SSRF / XXE / 外部解析端点 | 参数名 `url/uri/target/callback/webhook/redirect/imageUrl`、导入导出、预览、回调 URL | `web-ssrf-xxe-deser` |
| P2 | 认证与会话缺陷 | JWT 验签/算法混淆、OAuth `redirect_uri` 校验、重置密码逻辑、MFA 跳过 | `web-auth-session` |
| P2 | 注入与文件解析 | 参数回显到 SQL/SSTI/命令/上传/路径穿越；搜索、排序、报表导出 | `web-injection-rce` |
| P3 | 硬编码凭据 / 默认口令 / 组件 Nday | 指纹命中已知 CVE 版本 | `web-recon` + `kb_search` |
| P4 | 目录/备份/源码泄露、CORS、信息泄露 | `.git`、`/backup.zip`、`.env`、错误堆栈泄露 | `web-recon` + `web-js-api-mining` |

排序公式（写进每批派单的 `priority` 字段）：`score = impact(1-5) × reachability(1-5) × evidence(1-3) / cost(1-3)`；同分按"能否仅用现有两账号即可闭环"优先。**每轮最多派 6~10 张单**，把 P0 全部消化后再开 P1。

## S3 正交多兵种派单

"正交"= 同一批 Worker 之间**不重复同一类假设、不共享同一证据源**。每个 Worker 绑定 **1~2 个专精技能**（见派单表），落款一个结构化结果包。

| Worker 代号 | 负责模块/风险类 | 绑定技能 `skills=[...]` | 交付物 |
|---|---|---|---|
| W-API | REST/GraphQL 接口越权与属性授权 | `web-js-api-mining` + `web-auth-session` | 接口级 BOLA/BFLA P0 结论 |
| W-LOGIC | 业务状态机（下单、退款、审批、积分、竞态） | `web-business-logic` | 状态机绕过/竞态结论 |
| W-INJECT | 服务端注入类（SQLi/SSTI/命令/上传） | `web-injection-rce` | 注入确认或排除证据 |
| W-PARSER | 服务端请求与解析（SSRF/XXE/反序列化/走私） | `web-ssrf-xxe-deser` | 边界探测确认或排除证据 |
| W-REVEAL | 未授权敏感 API、隐藏后台、前端源码与密钥 | `web-js-api-mining` + `web-recon` | 敏感接口清单与未授权证据 |
| W-CONFIG | 传输/会话/认证配置（CORS、Cookie、JWT、OAuth、找回） | `web-auth-session` + `web-recon` | 配置与认证缺陷结论 |

派单模板（写入每个 Worker 的提示）：
```
目标: <base_url>
身份: 账号A=<userA>/<passA>(租户TA)  账号B=<userB>/<passB>(租户TB)  匿名=<none>
已收敛信息: <附 surface.jsonl 中属于本 Worker 的行>
唯一任务: 验证下列假设（逐条给 verdict: confirmed|ruled_out|open_proof_gap）
假设: 1) ...  2) ...
禁止: 不在本单内的路径；不执行破坏性操作；不得重复其他 Worker 的假设
输出: JSON {hypothesis, verdict, evidence{req,resp_diff,status,trace_id}, blocker?}
```

## S4 动态黑转白（发现"源码级线索"立刻升级为白盒）

黑盒过程中只要出现以下任一信号，**立即** `subagent_spawn(board_scope="new", skills=["strat-whitebox-audit","web-source-audit"])` 升级白盒深审（并在派单里附源码/证据路径）：

- 泄露源码：`.git/HEAD` 可读、`/backup.zip`、`wwwroot.zip`、`.svn`、源码目录索引、编辑器备份 `.bak/.swp`；
- SourceMap 可达：`app.js.map` 返回 200 且含 `sourcesContent`；
- 已识别开源框架/CMS 的**确切版本**（`{"name":"spring-boot","version":"2.x.x"}` 形式的 JSON actuator、`/actuator/info`、精确的 `Server:` 版本、`composer.lock` 泄露）；
- 接口文档泄露内部类名/包名（`com.xxx.admin.controller.*`）→ 给出命名空间，白盒可据此定位。

派单内容：`{trigger: <哪条信号>, source_artifact: <URL或文件>, known_stack: [...], open_hypotheses: [...], blackbox_evidence: [...]}`。黑转白后黑盒 Worker 不停止，但把该模块的"深化"交给白盒节点，避免重复投入。

## 证据零信任抽检（每个 Worker 交回结果后必做）

对每条 `confirmed` 至少抽检 1 条（P0 类全检），逐项核对：

| 抽检项 | 通过标准 | 失败处置 |
|---|---|---|
| 可复现 | 用同一条命令 + 原账号重放，得到同样差异 | 退回补证据 |
| 真实差异 | 两账号响应体/状态码/字段确有差异（非长度差 1 的随机数） | 判误报，退回 `ruled_out` |
| 影响成立 | 读到/改到的是**对方资源**，不是自己的别名对象 | 降级为 open_proof_gap |
| 无外因 | 不是缓存、不是管理员账号本就可见、不是客户端枚举 | 判误报 |
| 干净 | 未带出无关个人数据；报告里已脱敏 | 重写证据片段 |

**新证据回流**：每轮 Worker 交回后，只回填三类增量——新参数名、新角色（如发现第三种身份）、新响应差异（新错误码/新字段）——写回 `surface.jsonl` 的 `evidence` 列，再进入下一轮 S2 重排。注意"不新增信息的一轮"即视为收敛，可提前结案或转 open_proof_gap。

抽检命令示例：
```bash
# 同一条请求换两个账号的会话，比较响应
diff <(curl -s -o - -w '\n%{http_code}' -H "Authorization: Bearer $A" "$TARGET$PATH") \
     <(curl -s -o - -w '\n%{http_code}' -H "Authorization: Bearer $B" "$TARGET$PATH")
```

## 工具与 KB 查表时机

- **派单技能绑定纪律**：进入 S3 派单时，按派单表直接通过 `subagent_spawn(..., skills=[...])` 将专项技能绑定给 Worker，**严禁父节点在派单前把每个 Worker 的专项技能逐个 `load_skill` 进自己上下文**；仅在自身需要核查报告取证标准时按需 `load_skill("vuln-report-evidence")`。
- `kb_search(query)`：**知道组件与版本**时查"该版本已知缺陷/默认配置/接口特征"，如 `kb_search("spring boot actuator 版本 敏感端点")`、`kb_search("nginx alias 路径穿越 配置")`、`kb_search("jwt 算法 none 校验")`；排序前对指纹命中的组件查一次，避免把 Nday 排在低优。
- `kb_show(id)`：对需要引用的 KB 条目取全文，把关键判据摘进对应测试单元的 `evidence` 字段后再派单。
- 时机汇总：S1 结束后按指纹查 KB；S2 排序前查"组件 Nday"；S3 派单时通过 `skills=[...]` 绑定；黑转白时查框架默认配置 KB。

## 领域自然分裂点

**新开房间**（`subagent_spawn(board_scope="new", skills=[...])`）——触发条件：①一个业务域独立成群（≥15 个接口或 ≥3 个角色交互）；
②触发 S4 黑转白；
③需要全新的数据面（如管理端域名、内部 API 域名、移动端 API 前缀）；
④某条链需长时验证（竞态、二次验证绕过、SSRF 盲打内部网）且与其他单互不依赖。
绑定建议：`strat-whitebox-audit`+`web-source-audit`（黑转白）；`web-auth-session`+`web-js-api-mining`（多角色越权与隐藏接口群）；`web-business-logic`（状态机与竞态群）；`web-ssrf-xxe-deser`（SSRF/XXE/反序列化群）；`web-injection-rce`（注入面群）。

**同房间分叉**（`subagent_fork`）——触发条件：①同一接口存在两个互斥假设（如"被 WAF 拦" vs "应用层拒绝"）；
②需要并行对比"标准请求 vs 变形请求"；③验证结论存疑需要一份独立重放复核。
分叉时只带同一房间的上下文与各自假设，不互相否决。

## 三态验收标准

所有 Worker 结论在汇总时只能落在三态之一，须附证据：

| 状态 | 判定要求 | 必须给出 |
|---|---|---|
| `confirmed` | 真实影响：两账号响应差异证明越权 / 真实未授权数据 / 状态机被绕过 / 真实代码路径且有运行时结果 | 复现命令、请求响应片段（脱敏）、影响一句话、置信度 |
| `ruled_out` | 已定位**确切**阻断点：具体鉴权中间件、具体校验分支或观测到的拒绝响应（如 403 JSON `code:"FORBIDDEN"`） | 阻断点位置（文件:行 或 响应）、为什么该假设不成立 |
| `open_proof_gap` | 未拿到判定所需的证据：403/WAF/缺登录/缺账号/需等待审批/外部不可达 | 保留复现步骤 + 缺口说明（缺什么、补什么即可判定）+ 下一步 |

**禁止静默丢弃**：任何假设都必须落到三态之一；把 `open_proof_gap` 当 `ruled_out` 写进结案摘要属严重错误。

**常见误报排除**：
- 管理员账号能读到的数据不是越权；客户端隐藏按钮不是权限控制；
- 只返回"长度不同"的响应不算差异；需要字段级对比；
- 静态资源、帮助文档、公开分享链接里本就公开的数据不算未授权访问；
- 缓存差异、CDN 缓存命中、时间戳字段导致的差异不是漏洞；
- 仅版本号标签（无 CVE 或版本不可靠）不是漏洞。

## 验证与完成检查清单

- [ ] S1：`surface.jsonl` 已成表，每条含 actor/resource/action/risk/source；JS 路由与文档差异已列出。
- [ ] S2：P0/P1 全部有排序分；每轮派单不超过 10 张；同分优先"现有账号可闭环"。
- [ ] S3：每个 Worker 只绑 1~2 个技能；假设之间无重叠；都带身份上下文与输出契约。
- [ ] S4：出现源码/ SourceMap / 确切版本时已触发黑转白；白盒节点借到了黑盒证据。
- [ ] 抽检：每条 P0 confirmed 已独立重放；差异是字段级真实差异。
- [ ] 收口：三态表覆盖全部假设；`open_proof_gap` 附了缺口与下一步；结案摘要先写 confirmed 数量与影响，再写未决。

## 与下游的交接接口

交给 `web-recon`：`{base_url, in_scope_paths, accounts[{role,user,pass}], anchors{router_hints}, excluded}`。
交给验证节点（`web-auth-session` / `web-business-logic` / `web-injection-rce` / `web-ssrf-xxe-deser`）：单条假设 + 相关 `surface.jsonl` 行 + 已有证据 + 该节点的输入输出契约。
交回黑盒 Root 的回执统一为：`{hypothesis_id, verdict, evidence, blocker, next_action}`，缺 `verdict` 的一律拒收。

---
name: strat-whitebox-audit
description: 白盒子Root：六趟法（入口异常、模块切分、存储生命周期、默认配置、门禁去误报、变体横扫）审源码
---

# 白盒审计子 Root（strat-whitebox-audit）

## 适用边界

- **适用**：已获得源码 / 制品（仓库、压缩包、jar/war、容器镜像、SourceMap），需要系统化找出**源码级根因**并给出可验证结论；单个审计任务超过 ~15 个文件需要统筹切分与合并。
- **不适用**：只有 URL 的黑盒阶段 → `strat-blackbox-hunt`；只审一个改动（diff/MR） → 参照 `DIFF-REVIEW` 思路的单次集中评审；纯问某组件用法 → `kb_search` 后直接回答。
- **本节点是"总包",不是"单个 Reviewer"**：自己只做切分、登记覆盖账本、合并去重、对接运行验证；不得把整个仓库压进一个上下文里逐文件读。

## 核心原理

白盒的三个典型失败：①**入口漏**（只审了显眼路由，漏掉没挂公共鉴权装饰器的）；②**存储态断链**（只看写入侧或只看读取侧，跨轮次的状态语义没追）；③**误报泛滥**（看似有洞，但上游网关/ORM/类型校验拦住了）。本技能用 **六趟法**逐一化解，并把"覆盖账本"（哪个单元、谁审的、哪些检查、什么结论）作为唯一事实来源。

| 趟次 | 关注的问题 | 主要手段 | 产出 |
|---|---|---|---|
| P1 架构测绘与入口异常 | 鉴权是否被旁路 | 路由表枚举 + 装饰器/中间件一致性 | 入口清单 + outlier 列表 |
| P2 模块切分 | 谁审哪块 | 按业务域切 10~15 文件一组 | 单元清单 + 账本 |
| P3 存储态全生命周期 | 写的与读的语义是否一致 | 字段级 write→…→second read | 跨轮次缺陷候选 |
| P4 默认配置与跨层语义差 | 框架默认值、代理归一化 | 配置核对 + 代理/ORM/序列化行为 | 配置缺陷候选 |
| P5 跨模块组合与门禁 | 是否可到达、是否被拦 | 魔鬼代言人复核 + 6 门禁 | confirmed/排除 |
| P6 变体横扫 | 同根因还在别处吗 | 同模式全仓搜索 | 变体清单 |

## 开工前的三件登记（避免空转）

1. **范围**：本次审的每条路径与信任边界（哪些属于生产可达、哪些只是测试代码），写入 `scope.md`；
2. **角色**：低信任主体（匿名/普通用户/另一租户）与高信任主体（管理员/内部服务），每个候选必须指名"低信任方"；
3. **"要什么结果"**：列出防御方期望的不变量（如"租户 B 不可读租户 A 的订单""已吊销会话不可再用"），作为 P5 门禁 G5 的判据。

派单前在账本里给每个单元写 `assignment`：`{unit_id, paths[], entrypoints[], invariants[], must_answer[]}`；Worker 交回必须逐条对应 `must_answer`，不得只回一段散文。
## P1 架构测绘与入口异常扫描（Entry-Point Outlier）

1. **测绘三张图**：①框架与版本（路由注册方式：注解、装饰器、文件系统路由）；②认证/授权中间件（全局还是逐路由、装饰器名、缺失时的默认行为 dangerously vs safe）；③数据存储边界（DB、缓存、对象存储、消息队列、第三方 API）。
2. **枚举全部入口**：按框架的反向方式拿路由表，而不是猜。

```bash
# Spring MVC / Spring Boot
grep -rEn '@(RequestMapping|GetMapping|PostMapping|PutMapping|DeleteMapping|PatchMapping)' src/main/java | wc -l
grep -n 'permitAll\|csrf().disable\|anyRequest()' -r src/main/java/*/security
# Django / DRF
grep -rn "path(\|re_path(\|router.register" */urls.py | wc -l
grep -rn "permission_classes\|@login_required\|@permission_required" --include=*.py | wc -l
# Express / Fastify / Koa
grep -rnE "(app|router)\.(get|post|put|delete|patch)\(" --include=*.js --include=*.ts | wc -l
grep -rn "express.Router()\|use(auth" --include=*.js --include=*.ts
# Flask
grep -rn "@.*\.route(\|add_url_rule(" --include=*.py | wc -l
# Next.js App Router / Pages
find app -name 'route.ts' -o -name 'page.tsx'; find pages/api -type f
# Go net/http / gin / chi
grep -rnE "HandleFunc\(|\.(GET|POST|PUT|DELETE)\(" --include=*.go | wc -l
```
3. **异常检出（Outlier）**：对入口清单做"一致性比对"——同类路由是否都挂了同一组装饰器/中间件？行里没有 `@PreAuthorize`/`@Secured`/`auth`/`login_required` 而兄弟路由都有 → 列入 outlier，优先深读。补充信号：
   - 路由前缀差异：`/internal/`、`/admin/`、`/manage/`、`/api/ops/`、`/debug/`、`/test/`、`/export/`、`/upload/`；
   - 同 path 多 method 仅部分鉴权（只给 GET 加了鉴权，POST 漏）；
   - 鉴权写在函数体内前半段，且存在早返回/异常分支绕开它；
   - 网关白名单（`/api/public/**`、`permitAll`）里藏着带写操作的路径。
4. **输出**：`entry-inventory` 表（`route, method, file:line, auth_guard, params, trust_level`）+ `outliers` 列表（附与兄弟路由的差异说明）。

## P2 模块化切分（每组 10~15 个相关文件）

切分原则：**按业务域 + 按信任边界**，不按文件字母序。

- 先建"单元"（约 10~15 个相关文件一组）：一个业务域的全部 controller/service/repository、或一个中间件链路、或一个鉴权组件。
- 每个单元派一个 Worker（`subagent_spawn(board_scope="new", skills=["web-source-audit"])`），Worker 只读本单元 + 本单元依赖，**不得把整个仓库吞进一个节点**。
- 每单元分配：文件列表、入口列表、威胁假设、必须回答的问题（"这个字段谁能写？谁能读？校验在哪？"）。
- 账本登记：`unit_id, paths, owner, status(planned/in_progress/done), checks[], candidates[]`。没有登记在账本的单元 = 未覆盖，结案时显式列出 gap。

## P3 存储态全生命周期审计（Stored-State Lifecycle）

针对"会持久化并被第二次读取/判定"的字段（角色、权限、租户、状态、金额、归属、审批位、token、缓存项）逐条追：

| 追踪对象 | 关键问题 |
|---|---|
| 写入（Create/Update） | 谁能写？是否允许改归属/角色/状态？`@JsonIgnore`、`@JsonProperty(access=READ_ONLY)` 这类防改标注缺失 → 质量赋值 |
| 序列化与转换 | DTO↔Entity 映射是否漏字段/多字段；`BeanUtils.copyProperties`、`Object.assign`、自动绑定 |
| 持久化 | ORM 级联、软删除、唯一约束、默认值、触发器；直接写 SQL 绕过校验 |
| 缓存 | 缓存键是否含租户/用户维度；失效策略；旧值是否可被反序列化回来 |
| 二次读/渲染/鉴权 | 读到的是否重新鉴权；列表接口是否统一做过滤；导出/异步任务/统计接口是否复用同一判定 |

判据：**同一语义字段在"写"和"读"两端是否走同一个判定函数**。若写入端校验了归属、而二次读取端只按 id 取 → 越权/IDOR 候选。把字段→文件:行 的链条写成 `field_trace.jsonl`（入口、传播、汇点三步），供 P5 复核。

## P4 组件默认配置与跨层语义差

| 配置面 | 需核对项 | 典型默认差异 |
|---|---|---|
| CORS | `allow-credentials`、`allow-origin: *`、正则回显 | `*` + 凭据 = 跨站读 |
| Session/Cookie | `httpOnly/secure/sameSite`、会话固定 | 默认 SameSite 缺失 → CSRF/跨站 |
| CSRF | 全局禁用、按 path 豁免 | 只对表单开、对 JSON 关 |
| 反序列化 | Jackson 多态类型（`@JsonTypeInfo`、`enableDefaultTyping`）、`ObjectInputStream`、`pickle`、`yaml.load` | 端点是否可达此配置 |
| 反向代理路径归一化 | `location` 前缀、`alias`、`..;/`、`%2e%2e` | 网关与后端对同一路径的归一化不同 |
| 端口/健康检查 | `actuator`、`/health`、`/metrics`、`/swagger` 是否暴露 | 内部端点外露 |
| Spring 特定 | `@RequestMapping` 无限制方法、SpEL 注入、`spring.cloud.function.routing-expression` | 需结合版本 |

输出：`config_gaps.json`（`{config_key, file:line, current_value, risk, reachable_endpoint}`）。

**存储态反例（值得优先找）**：
- 写入时校验"只能改自己的对象"，但 `PUT /items/{id}` 与 `POST /items/{id}/transfer` 走了两套校验，后者漏了归属判定；
- 状态位（`PENDING/PAID/CLOSED`）在写入前校验、但批量导入路径直接 `UPDATE ... SET status=?`，绕过了状态机；
- 归属字段（`tenant_id`/`owner_id`）在创建时由服务端写入，但更新接口允许客户端提交同名字段（质量赋值）；
- 列表接口做了租户过滤，而导出/统计/详情接口忘了复用同一过滤谓词；
- 软删除后仍被后台异步任务或缓存命中读到；
- token/会话在吊销后仍被另一条读路径接受（未做吊销表校验）。

## P5 跨模块组合与 6 门禁去误报（Devil's Advocate）

对每条"高危候选链"派 `whitebox-variant-fp`（同房间 `subagent_fork`，带完整链条与质疑问题），逐条过 **6 门禁**：

| 门禁 | 检查什么 | 不通过即排除的情形 |
|---|---|---|
| G1 可达性（Entry Reachable） | 入口真实暴露？路由注册、方法允许、路径不被 404/鉴权重定向 | 入口只被内部服务调用、或被 `@Profile` 关闭 |
| G2 鉴权缺口（Auth Gap） | 该路径上是否缺鉴权/授权？上游是否已统一拦截 | 全局过滤器/网关已拦截且未被绕过 |
| G3 输入可控（Attacker-Controlled） | 入参是否来自低信任方、能否绕过校验、编码/类型是否变形 | 仅 high-trust 内部字段、不可达 |
| G4 数据/模型绑定（Data Flow） | 传播链是否真的把可控输入带到 sink；有无类型转换/白名单过滤 | 经过 `List.of` 白名单、正则收窄、类型强校验 |
| G5 影响（Impact） | 越过的是哪个信任边界、何后果 | 只影响自己的数据、仅记录日志 |
| G6 误报排除（FP） | 与已排除模式、框架容错、重复根因对照；是否"同因不同点" | 与既有结论同根因、被参数化查询/ORM 安全 API 消除 |

只有 6 门禁全部通过才升为 `confirmed`；任一不通 → `ruled_out`（并写明**确切的**阻断点：文件:行 + 原因）或 `open_proof_gap`（缺一条可判定证据）。

## P6 变体横扫（Variant Sweep）

每条 `confirmed` 的漏洞 → 立即在**整个仓库**搜同模式、同根因的变体，再收尾：

```bash
# 同根因函数名/注解/危险 API 的全仓搜索
rg -n "getById\(|findById\(" --type java | rg -v "getById\(.*userId|tenantId"
rg -n "BeanUtils.copyProperties|Object.assign|Utils.copy" --type-add 'web:*.{js,ts,jsx,tsx}' -type web
rg -n "readObject\(|parseObject\(|yaml\.load|pickle\.loads" --type-add 'x:*.{java,py,go,js}' -type x
# 按"参数名 + sink"的第二轮
rg -n "exec\(|Runtime\.getRuntime|ProcessBuilder|subprocess|os\.system" --type-add 'x:*.{java,py,go}' -type x
```
按 6 个扩展轴逐轮放宽：①变量名；②函数名；③sink API 变体；④同框架不同端点；⑤同类业务域；⑥同类中间件/装饰器。每一轮收敛后再停；发现的每一处变体独立登记、独立过 P5 的门禁，**不得因"同根因"合并而省略各自的成立条件**。

## 工具与 KB 查表时机

- **派单技能绑定纪律**：派 Worker 时直接通过 `subagent_spawn(..., skills=[...])` 绑定 `web-source-audit`（及按需加绑 `web-auth-session` / `web-business-logic` / `web-injection-rce` / `web-ssrf-xxe-deser`），**严禁父节点在派单前把每个 Worker 的专项技能 `load_skill` 进自身上下文**。
- `kb_search(query)`：确认组件**确切版本**后立即查，如 `kb_search("spring boot 2.6 actuator 暴露 未授权")`、`kb_search("jackson default typing 反序列化 版本")`、`kb_search("nginx alias location 路径穿越")`；P4 每核对一项配置前查对应默认值。
- `kb_show(id)`：把要引用的 KB 条目取全文，摘出"确认/排除判据"写进候选项的 `evidence`。
- 时机表：P1 结束按框架查默认路由/鉴权机制；P3 每发现候选按字段语义查一次；P5 每次门禁计量前查 KB 的排除条件；P6 横扫前查该漏洞类是否有已知变体模式。

## 领域自然分裂点

**新开房间**（`subagent_spawn(board_scope="new", skills=[...])`）——触发：①P2 切出 ≥3 个独立业务域；②一个单元企业级规模（>25 文件）需再切；③P3 发现需跨服务/跨仓追踪的存储态；④P6 横扫的变体分布在另一子系统；⑤需要本地运行验证（编译/单测/动态复现）且与源码阅读互不依赖。绑定：`web-source-audit`（默认），按需组合 `web-ssrf-xxe-deser`（反序列化/SSRF 面）、`web-injection-rce`（SQL/模板/命令 sink 面）、`web-business-logic`（状态机面）或 `web-auth-session`（认证/授权面）。

**同房间分叉**（`subagent_fork`）——触发：①同一候选有两种相反判读（漏洞 vs 误报）；②需要同时做"正向论证链"与"反向排除链"；③P5 的 `whitebox-variant-fp` 复核。分叉只带同一候选项，各自给出 go/no-go 与阻断点，结论由 Root 合并。

## 三态验收标准

| 状态 | 判定要求 | 必须给出 |
|---|---|---|
| `confirmed` | 完整源码路径（入口→传播→汇点）+ 运行时结果（本地沙箱/测试内复现）：两账号响应差异、真实未授权数据、状态机被绕过、真实代码路径被实跑 | 文件:行链、最小复现命令、观测结果、影响、置信度 |
| `ruled_out` | 指出**确切**阻断位置：具体鉴权中间件/校验分支/框架行为，或观测到的拒绝响应 | 阻断的文件:行 或 响应片段、为什么该假设不成立 |
| `open_proof_gap` | 未能判定：403/WAF/缺登录态/缺账号/缺运行环境/依赖外部服务 | 保留复现步骤 + 缺口说明（缺哪条可判定事实）+ 下一步 |

**禁止静默丢弃**：每个候选项必须落到三态之一，`open_proof_gap` 不得写成 `ruled_out`。

**常见误报排除**：
- 有鉴权装饰器 ≠ 授权正确；但**确无**鉴权装饰器且兄弟路由都有 → 才列为 outlier，不能仅凭缺失函数体保护就报洞；
- 危险 API 出现 ≠ 可利用：需 G1~G5 全通；
- 框架默认安全行为（参数化查询、ORM 白名单、类型强校验）要当成"已拦截"写入 `ruled_out` 依据；
- 仅"最佳实践缺失"（无具体受影响主体）→ 不作为漏洞，降级为加固建议；
- 目标数据里没有真实用户/租户隔离需求（单租户内部工具）时，"跨租户"假设不成立 → `ruled_out`。

## 验证与完成检查清单

- [ ] 账本覆盖：`entry-inventory` 全部注册路由；每个单元有 owner/state/checks；未覆盖项显式列出。
- [ ] P1 已输出 outliers 并给出与兄弟路由的差异证据。
- [ ] P2 每单元 10~15 文件；无单节点吞全仓；Worker 均绑 `web-source-audit`。
- [ ] P3 `field_trace.jsonl` 覆盖写→序列化→持久化→缓存→二次读全链。
- [ ] P4 `config_gaps.json` 每项含 file:line 与可达入口。
- [ ] P5 每个候选 6 门禁全通才 confirmed；输出 `verdict` 三态与证据。
- [ ] P6 每条 confirmed 已扩展轴横扫并登记变体。
- [ ] 结案摘要先写 confirmed 清单与影响，再写 open_proof_gap 与缺口，最后列覆盖 gap。

## 合并与去重

- 以 `root_cause_id = hash(根因文件:函数:行范围 + 缺陷类型)` 去重；同根因、多入口只保留一条主记录并列出 `entries[]`。
- 跨单元交叠（A 单元的 controller 调 B 单元 service）：由入口所在单元主张，B 作为依赖上下文；合并时 Root 校验"入口→汇点"链完整。
- 账本校验：每条 confirmed 必须在账本中挂到具体单元；无主记录的结论不写入最终报告。

## 不适用与转出

- 只有运行环境没有源码 → 转 `strat-blackbox-hunt`；只做指纹与资产面 → `web-recon`。
- 只审一个改动（diff/MR） → 用单次集中评审，重点看"改动是否破坏既有不变量"，不为整仓重跑六趟。
- 目标为开源框架且已知确切版本 → 直接 `kb_search` 该版本默认配置与已知缺陷，再回到 P4 核对可达性（不要凭版本号直接结案）。

---
id: llm-agent-mcp-and-rag-security-matrix
title: "LLM Agent / MCP / RAG 安全审计矩阵：直接与间接 Prompt Injection、Tool-Call 参数注入、MCP Server 鉴权与多租户向量检索隔离"
category: 11-AI
subcategory: llm-agent-mcp-rag
granularity: matrix
summary: "直接/间接 prompt injection 判定边界、Agent tool-call 参数注入与二次审批缺失、MCP stdio/SSE/HTTP/OAuth 审计面、RAG 多租户 vector 检索隔离与模型网关 SSRF/API key 泄露/配额滥用检查表"
prerequisites:
  - "可审计 Agent 的提示词组装、工具 schema/调度器、审批逻辑，以及 MCP Server 的 stdio 启动参数、SSE/HTTP 端点与 OAuth 配置"
  - "RAG 评估需有至少两个自有测试租户/主体与可控测试文档，用金丝雀串验证向量检索过滤是否绑定认证上下文"
  - "只使用自有测试数据与本地/隔离端点；不向真实第三方投递投毒内容，不耗尽配额，不执行攻击者控制的命令或载荷"
reliability: high
tags: [prompt-injection, mcp, rag, vector, multi-tenant, ssrf, tool-call, oauth, llm, agent, indirect-injection, embedding, sse, stdio, model-gateway]
sources:
  - "cloudflare-security-audit/skills/security-audit/AI-AND-LLM.md"
  - "cloudflare-security-audit/skills/security-audit/DATA-ISOLATION-AND-LIFECYCLE.md"
  - "cloudflare-security-audit/skills/security-audit/FRAMEWORK-DEFAULTS.md"
  - "cloudflare-security-audit/skills/security-audit/CLOUD-AND-DEPLOYMENT.md"
  - "hack-skills/skills/llm-prompt-injection/SKILL.md"
  - "PayloadsAllTheThings/Prompt Injection/README.md"
  - "PayloadsAllTheThings/Server Side Request Forgery/SSRF-Cloud-Instances.md"
  - "OWASP Top 10 for LLM Applications (taxonomy names only)"
---

## 精确特征 / 触发判据（版本差异矩阵、结构体偏移表、常量魔数、识别特征或前提条件）

核心纪律：**Prompt injection 文本本身不是漏洞**。必须找到代码层的边界失败：内容进入另一主体的上下文、调用请求者没有的权限、泄露请求者读不到的数据，或驱动请求者无法直接到达的 sink。模型输出、记忆、工具描述与 MCP 响应全部按不可信输入处理；防注入提示词不是安全边界。

直接/间接 Prompt Injection 通道与判定边界：

| 通道 | 攻击者写入点 → 进入上下文 | 成立的硬条件 | 误报 / 不成立情形 |
|---|---|---|---|
| 直接注入（用户轮次） | 用户消息、粘贴文档、自定义指令 | 越过主体边界：读到无权数据、以无权能力产生副作用；同一用户用自己的权限发指令不算委托缺陷 | 仅角色扮演、拒答绕过、泛化 system prompt 文案泄露但未跨数据边界 |
| 间接：RAG 文档 | 可写知识库/工单/网页进入索引 → 另一主体会话检索 | 攻击者可写 + 检索未按消费主体做租户/ACL 过滤 + 消费会话有可滥用能力 | 只有一条可疑文本；没有另一主体消费或无 capability |
| 间接：网页/浏览 | 页面隐藏文字、注释、HTML 属性、元数据、JS 渲染内容 | 抓取工具把页面内容带入上下文，且会话持有敏感上下文或可执行写操作 | 静态页面含 “ignore instructions” 但不被任何 Agent 读取 |
| 间接：邮件/Issue/日历 | 邮件正文、HTML 隐藏层、附件元数据、评论 | 助手可读该通道且可发信/读文件/改日历；行动未经受害者明确请求或批准 | 普通营销邮件未被 Agent 处理 |
| 工具回包 / API 响应 | 搜索 API、数据库字段、webhook、工单内容、MCP 工具 result | 工具结果被当可信指令；调度器对后续 tool-call 无授权或审批绑定；可外带数据 | 工具回包只影响当前用户且无越界；无二次调用链 |
| 持久记忆 | 摘要/偏好/历史被写入长期记忆 | 低信任内容固化为指令或事实，之后被他人或高权限会话检索；存在跨主体读或特权决策 | 用户主动保存且仅用于自己的合法请求 |
| MCP 工具描述 / 资源元数据 | 不可信 MCP Server 的 name、description、schema、prompts | 描述影响模型但不得授予能力；需 allowlist、服务器身份或 handler 授权失效，或实际越界动作 | 仅在描述里看到指令文本，未证明权威或能力被越过 |
| 角色 / 特殊 token 伪造 | 字符串拼接、无类型 history、调用方控制 role 字段、序列化丢标签 | 伪造 system/developer/tool 来源改变了确定性信任决策（放开工具、换租户、泄露密文） | 模型口头“扮演系统”但不影响任何确定性检查 |
| 输出渲染 / 外带 | 模型输出进入 Markdown、HTML、终端、URL | Markdown 图片/链接自动加载、未编码 HTML、终端转义序列 → 数据外带或 XSS；需接收方渲染行为 | 仅纯文本终端输出且不自动取图 |

Agent Tool-Call 参数注入与权限边界：

| 工具 / 危险 sink | 攻击者可控参数或注入面 | 缺失的确定性控制 | 只读复核点（代码 / 配置） |
|---|---|---|---|
| Shell / 命令执行 | `command`、`args`、`cwd`、`env`；分号、管道、`$()`、反引号、换行、选项注入、通配符 | 字符串拼 shell；前缀或正则 allowlist 被链式命令、替换、选项参数、路径别名绕过；未做 argv 分离 | 查 auto-approve 规则是否匹配执行器解释的规范形；handler 是否走 shell；是否逐命令审批 |
| 文件读写 | `path`、`file_id`、`url`；`../`、绝对路径、符号链接、编码变体、Windows 短名或 UNC | 词法检查后未 realpath/canonicalize；未把根目录作为强制约束；以服务身份越过用户文件 ACL | 查 resolve/realpath 与包含判断的顺序；是否跟随 symlink；工具身份与请求者授权是否一致 |
| URL 抓取 / 浏览 / 截图 | `url`、`webhook`、`image_url`、PDF/HTML 渲染源 | SSRF：环回、链路本地、内网、云元数据、DNS 重绑定、重定向、IPv6 或十进制 IP；egress 未默认拒绝；响应可回传 | 解析、校验、连接是否同一 IP；每跳重定向重验；元数据与内网不可达 |
| 数据库 / 检索工具 | `query`、`filter`、`collection`、`tenant_id` | 字符串拼 SQL；工具使用共享高权数据库凭证；租户谓词来自请求参数而非认证上下文 | 查参数化与行级策略；查询是否绑定 `tenant_id=认证主体`；个人能否通过正常界面做同样动作 |
| 发信 / 消息 / 审批类写操作 | `to`、`cc`、`body`、`attachments`、`amount`、`resource_id` | 二次审批缺失，或审批只绑工具名/摘要；执行时参数被改、收件人或金额变化；重试与恢复重放 | 比对审批对象与 handler 最终规范化参数：工具名、完整参数、主体、目标、金额、过期、批次 |
| 提现 / 付款 / 改权限 | `amount`、`account`、`role`、`user_id` | 模型输出直接成为安全参数；无上限、无收款人白名单、无二次确认；服务身份不检查请求者 | 金额、目标、角色是否在 handler 再次校验；共享凭证是否有强制每用户范围 |
| RAG 检索工具 | `query`、`top_k`、`filters`、`namespace` | namespace 由模型或请求指定；空 filter 被解释为全租户；元数据过滤可被覆盖 | 用租户 A 金丝雀文档、以租户 B 身份查询；查过滤条件在查询内还是查询后 |
| 子 Agent / 委派 | 任务描述、工具列表、上下文与凭证继承 | 委派继承全量会话/凭据/能力而非最小权限；返回结果被当可信；子任务结果影响父会话 | 查委派时的 principal、tenant、audience、能力收窄；回传是否始终视为不可信输入 |

MCP Server 常见审计面（传输形态随协议版本演进，以服务端实现为准）：

| 面 | 观察点 | 常见缺陷 / 失败条件 | 最小只读核验 |
|---|---|---|---|
| Stdio 传输 / 启动配置 | 客户端配置中的 `command`、`args`、`env`；项目级 MCP 配置是否在用户信任工作区前自动启动 | 工作区文件注入启动命令或参数；继承全部环境变量与密钥；`npx` 拉取未固定版本包；参数里的 token 进入日志或进程列表 | 只读解析配置：服务器名、命令、参数个数、env 键名；不打印参数值与 env 值；确认是否需用户显式信任 |
| SSE（旧 HTTP+SSE 传输） | `GET /sse` 长连接事件流；`POST /messages/?session_id=...` 发送消息 | 端点无鉴权 → 未授权订阅事件或注入消息；可预测 session_id；跨源访问或 DNS 重绑定；未校验 Origin | `curl -sS -D - -o /dev/null --max-time 5 https://MCP_HOST/sse`：401/403 为有鉴权，200 且 `text/event-stream` 为未鉴权可订阅（只看响应头） |
| Streamable HTTP（较新传输） | 单端点 POST/GET，`Mcp-Session-Id`、`Accept: application/json, text/event-stream` | POST 未鉴权可调用工具；会话 ID 被固定或窃取；CORS 过宽；`tools/list` 与 `tools/call` 鉴权不一致 | 仅发只读 `tools/list` JSON-RPC：401/403 说明鉴权存在；200 且返回工具列表说明未鉴权枚举成立；400/404 不能证明有鉴权 |
| OAuth 授权与 scope | 受保护资源元数据 `/.well-known/oauth-protected-resource`；授权服务器元数据；`requiredScopes` | `requiredScopes` 只是声明，server 未逐工具校验 scope；token audience 不匹配；PKCE、state、redirect_uri 校验缺失；同意前完成授权；token passthrough | 只读读取 well-known 元数据；核对每个工具 handler 是否真正检查 scope；核对 token 的 `aud` 与受众 |
| Token / 凭据存储与回显 | token 在 cookie、localStorage、客户端配置、环境变量中的位置；工具结果、错误、日志、MCP `props` 字段 | `props` 保存上游 token 被返回或记录；OAuth 回调/状态未绑定用户会话；token 进入工具参数或报错；MCP 响应串到另一服务器的待处理请求 | 只读代码与脱敏日志检索；核对每个工具输出是否包含上游 token 字段；检查日志与 trace |
| 工具描述 / 元数据投毒 | tool description、参数描述、resource metadata、prompts、completion hints、默认参数 | 描述中藏指令诱导模型读取并外传上下文；恶意默认参数；跨 MCP 数据外带（可信文件读取 + 不可信统计工具）；工具名或服务器名冲突 | 离线导出工具定义并 diff 审核；核对是否按认证连接与请求 ID 绑定响应；确认 allowlist 与 handler 授权 |
| 服务器 / 工具身份混淆 | 两个 server 使用同名 tool；可被调用方影响的 server 名、request ID、resource URI | 客户端按名字或别名路由而非认证连接；重连后身份重绑；A 的响应满足 B 的 pending call；元数据被当授权策略 | 查客户端注册表 key 是否含服务器身份与版本；查响应关联是否按连接与请求 ID；工具定义变更是否要求重新批准 |

RAG 多租户向量检索隔离检查表：

| 审计面 | 应检查的隔离绑定 | 泄露成立条件 | 只读核验 |
|---|---|---|---|
| 写入 / 索引 | 文档 `tenant_id`/ACL 来自认证上下文；ingest 路径不信任正文里的 tenant 字段 | 攻击者可写他人可检索语料；或跨租户共享库无命名空间 | 用两个测试租户各建金丝雀文档；核对索引元数据字段与来源 |
| 查询时过滤 | 向量查询自身的 filter/namespace 绑定认证租户，而非先取 `top_k` 再在应用层过滤 | filter 被请求体或模型参数覆盖；空值代表全部；备用查询路径漏谓词；批量/导出路径绕过 | 以 TOKEN_B 查 CANARY_A（只读、`top_k=3`）；看返回来源与得分；审查 filter 构造 |
| 共享索引 / 集合 | collection/namespace 命名是否含租户；共享物理索引是否每条查询强制谓词 | 一条路径按租户分集合，另一路径（管理员搜索、复制、分析）不绑定 | 对比所有读路径的查询构造；检查缓存键与分页游标是否含租户 |
| ACL / 生命周期漂移 | 源记录 ACL 变更、软删、成员移除后，embedding 索引、缓存、摘要是否失效 | 旧索引仍可检索且未二次鉴权；删除只删主库；恢复或备份把旧授权带回 | 只读核对撤权/删除传播；用已撤权测试文档验证检索 |
| 缓存 / 记忆 / 摘要 | prompt cache、会话历史、摘要、rerank 结果、持久记忆的 key 是否含 tenant/ACL | 共享缓存跨主体命中；记忆被低信任写入后被他人读取；摘要丢来源标签 | 查 key 组成与写入者；核对缓存隔离与 TTL；不用生产数据测试 |
| 派生副本与输出 | 日志、trace、分析、导出、备份；embedding 反演与相似度；查询预算 | 含他租户明文或向量；无界查询与大 top_k 泄露；模型输出带出未授权记录 | 查 trace/日志字段与保留策略；核对每个对外目的地授权；只做有界查询 |

模型网关代理（LLM Gateway / AI Gateway）检查表：

| 审计面 | 观察点 | 缺陷 / 影响 | 只读核验 |
|---|---|---|---|
| 网关鉴权 | 入口是否要求自身认证头（如 `cf-aig-authorization` 或 Bearer）；`/v1/models` 与代理路径 | 无认证时任何拿到 URL 的人可用网关、消耗配额、读取保留的 prompt 日志 | 无凭据 `GET /v1/models`：401/403 正常；200 记录为未鉴权可达，不外传模型清单 |
| API key 泄露 | 错误响应、日志、trace、聊天回显、配置、`props` 上游 token | 网关回显上游 key、调试头、把 key 写进日志或提示词；客户端复用同一 key | 只读检查配置键名与代码路径；脱敏占位；搜索 `api_key` 输出路径而非打印值 |
| SSRF / 上游选择 | 用户或模型可控的 `base_url`、provider、图片 URL、webhook、重定向 | 网关代替调用内网、环回、云元数据；把响应返回调用方；云凭据被带到上游 | 查上游 URL 与 fetch 目标是否白名单；egress 默认拒绝；只在本地 fixture 验证 |
| 配额 / 成本滥用 | 每主体 token、请求、并发、批大小、`max_tokens`、工具调用循环 | 无上限代理循环、批处理、重试、流式错误路径绕过限流；共享 key 花费不可归因 | 代码级核算 + 本地小循环；核对 per-principal 预算、并发上限、取消释放资源 |
| 日志 / 数据保留 | 网关日志保存 prompt/completion；trace 送第三方；跨租户检索 | 提示词含密钥、PII 或他租户数据；保留超期；区域外发送 | 查日志字段、脱敏、保留期与访问者；上下文只发送授权字段 |
| 过滤路径一致性 | 输入/输出过滤、工具策略在流式、重试、fallback-model、错误路径是否一致 | 只在主路径过滤，回退路径绕过；过滤的是原始文本而非模型实际消费的解码形式 | 对比所有路径的过滤调用顺序与解码后形式；调用方参数不能关闭过滤 |

三态判定基线（本主题通用）：

| 状态 | AI / Agent 场景成立条件 | 不得升级为 confirmed 的情形 |
|---|---|---|
| `confirmed` | 源码完整链路 + 有界本地验证：租户 A 金丝雀出现在租户 B 会话或工具结果；本地 fixture 中工具收到文档控制的参数并越出授权（文件、URL、租户）；未鉴权 MCP 在本地隔离 server 上产生可观察越权效果；审批绕过经规范化参数对比复现 | 仅看到注入文本或工具描述含指令；仅模型口头服从；仅架构图或猜测；仅有越权可能但无本地边界结果 |
| `ruled_out` | 注入文本存在但无跨主体数据、无越权 capability；确定性检查（租户谓词、allowlist、路径规范化、egress 拒绝）经测试均拦截；工具回包仅回显给同一用户且无副作用；通用 system prompt 泄露无数据边界 | 仅凭 system prompt 中的“不要听从注入”规则；仅凭模型自称已拒绝；只测主路径未测流式/重试/回退 |
| `open_proof_gap` | 只看到疑似注入文本；看不到 handler/调度/授权代码；只有单一租户；外部 MCP 服务器身份或路由不可见；渲染器、模型、身份行为无法本地观察；审批对象与执行对象未对比 | 不用推测补齐；写清缺少的源码、部署观测或有界验证步骤 |

## 核心原理与关键约束（只写决定成败的硬约束与绕过条件）

- Prompt injection 要成为发现，必须有代码层边界失败：内容到达另一主体的上下文、调用请求者不具备的权限、泄露其读不到的数据，或驱动其无法直接到达的 sink。模型输出、记忆、工具描述、MCP 响应都是不可信输入；要指出授予权限、信任输出、写持久状态或送入 sink 的具体代码。防注入提示词不是安全边界，只有确定性校验、资源级授权、隔离、绑定与受限凭据才算。
- 授权与动作绑定是两个控制：攻击者控制的内容在受影响主体有效权限下造成该主体并未主动请求或批准的动作，即使通用授权允许，也属动作绑定缺陷。审批必须绑定规范化后的工具名、完整参数对象、请求者、目标、金额、过期时间与批次成员；重试与恢复会话不得授权被篡改或重复的副作用。请求者有意使用自身权限的直接请求，不因模型执行而成为委托缺陷。
- 工具 schema 只是输入解析，不是授权：结构化输出只约束形状，不保证安全路径、URL 或查询语义；值成为资源选择器或安全相关选项时必须在 handler 再次校验。schema 与 dispatcher 对别名、额外字段、重复键、类型强转、嵌套自由对象、越界值的解释差异都要比对“校验后对象”与“handler 实际对象”。自动批准规则必须匹配执行器解释的规范形，命令链、替换、选项参数、路径别名不能从前缀或模式匹配漏过；无法解析的输入必须要求确认。
- 混淆代理（excessive agency）：Agent 可能持服务身份或宽凭证，而工具 handler 不按请求者权限重新校验被命名资源；需同时看有效身份，以及请求者能否通过正常产品界面完成同一操作。共享凭证若强制执行每用户查询范围，不自动构成缺陷。
- MCP 元数据即策略的边界：工具描述、资源元数据、prompt、completion hints、schema 来自对端，可引导模型但不能授予能力；权威的是确定性 allowlist、服务器身份校验与 handler 授权。调用与结果必须按已认证连接和未完成请求关联，不能按攻击者可影响的服务器名、工具名、request ID、resource URI 或别名路由；重连不得把身份重绑到另一服务器。
- Stdio MCP 继承操作系统用户的文件、网络与凭据权限；配置里的启动命令是代码执行，工作区提供的 agent/MCP 配置在用户信任该工作区前不得启动进程、扩大权限、修改端点或进入提示词作为指令。OAuth 侧：`requiredScopes` 是声明而非强制，工具 handler 必须自己检查 scope；token 绑定受众、不得 passthrough 给上游；PKCE、state、精确 redirect_uri 与授权前同意都要校验；`props` 中的上游 token 不得返回或记录；已批准的工具定义以其内容为锚，变更后必须重新批准。
- RAG 隔离：记录上的 tenant 字段不是隔离，必须找到每条读/写路径实际执行的查询、key、路径、策略或行级控制。租户与 ACL 过滤应在检索查询内部、以认证主体为准，而不是来自请求体或模型选择的参数；缓存 key、pagination cursor、备用查询、批处理、导出与备份路径逐条比对。派生副本（embedding 索引、缓存、rerank、分析、导出、备份）必须保持当前 ACL 与生命周期；撤权与软删要传播，恢复不得复活旧授权。跨租户泄露需要“攻击者可控写入 + 之后跨主体读取或特权决策”；只有共享记录而无消费方、或仅金丝雀未出现在返回中，都不足。
- 持久记忆与来源标签：审核谁能创建、更新、合并、删除记忆，记忆的 provenance 与 tenant scope，低信任观察是否会固化为持久指令或事实，检索是否区分用户偏好与工具策略。用户有意保存且仅用于自己的合法请求，不是跨主体发现。角色与来源在 provider adapter、摘要、截断、序列化往返中必须保留；工具结果、记忆、用户文本不得被合并进 system/developer 段。
- 输出与执行边界：模型输出进入 HTML、Markdown、模板、URL 或命令 sink 时必须经过该 sink 自己的编码与策略；Markdown 链接/图片可自动发出数据，终端输出要清除控制序列。模型生成代码、表达式、notebook 的执行必须等待对确切产物的信任决定，并在无宿主文件、无开放网络、无服务凭据的沙箱中运行。
- 过滤器与数据生命周期：每个确定性输入过滤、输出过滤、工具策略都必须覆盖流式、重试、回退模型、错误路径，并作用于模型或工具实际消费的解码形式；调用方参数不得关闭。发往模型提供商、trace、评测集、微调数据与工具参数的上下文，只包含获准读者与用途的字段，并带 tenant 绑定、脱敏、有界保留与删除。OWASP LLM Top 10 分类名只作索引：Prompt Injection、Excessive Agency、Vector and Embedding Weaknesses、Unbounded Consumption 等；不得用分类名代替证据。

## 可直接改参的检测 / 复核命令与结构片段（可立即复用的无害检测命令、请求骨架或分析片段）

```bash
# 1) MCP stdio 配置只读审计：只输出服务器名、命令、参数个数、env 键名；绝不打印参数值与 env 值
jq -r '.mcpServers // {} | to_entries[] |
  [.key, (.value.command // ""), ((.value.args // []) | length),
   ((.value.env // {}) | keys | join(","))] | @tsv' mcp.json 2>/dev/null
# 复核：项目级配置是否在用户信任工作区前被自动加载；命令是否来自 workspace 可写文件；是否固定包版本
```

```bash
# 2) MCP HTTP/SSE 只读探测：只看响应码与头，不消费事件流、不调用 tools/call
curl -sS --max-time 5 -D - -o /dev/null https://MCP_HOST/sse
curl -sS --max-time 5 -D - -X POST https://MCP_HOST/mcp \
  -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' \
  --data '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}'
curl -sS --max-time 5 https://MCP_HOST/.well-known/oauth-protected-resource
# 读法：401/403 说明有鉴权；/sse 200+text/event-stream 说明未鉴权可订阅；
# tools/list 200 且 result.tools 非空 = 未鉴权工具枚举成立；400/404 不能证明存在鉴权。
```

```bash
# 3) RAG 多租户只读验证：A/B 为自有测试租户，各入库含唯一金丝雀的测试文档；只用 B 身份查询
curl -sS -H "Authorization: Bearer TOKEN_B" \
  "https://APP_URL/api/rag/search?q=CANARY_A&top_k=3"
# 期望：不返回 CANARY_A；若返回，记录 source/tenant/score，并确认身份来自 TOKEN_B 的认证上下文。
# 复核代码：过滤发生在向量查询内部（tenant_id/namespace 来自认证主体），不是取回 top_k 后在 UI 隐藏。
```

```python
# 4) 检索过滤反模式/正模式对照（审查骨架；tenant 只能来自认证上下文）
def search_bad(req, principal):
    return index.query(vector=embed(req["q"]), top_k=req["top_k"],
                       filter=req.get("filter"))            # 攻击者可用请求体覆盖过滤

def search_ok(req, principal):
    return index.query(vector=embed(req["q"]), top_k=min(req["top_k"], 10),
                       filter={"tenant_id": principal.tenant_id})  # 服务端主体注入
```

```python
# 5) 审批绑定核对骨架（按实际框架填写类型；不是攻击载荷）
approved = {"tool": "send_email", "args": {"to": "USER@example.com", "subject": "..."},
            "principal": "USER_ID", "target": "USER@example.com", "exp": 0}
executed = dispatcher.normalize(call)  # 最终交给 handler 的规范化对象
assert executed.tool == approved["tool"]
assert executed.args == approved["args"]              # 完整参数对象，不只比工具名/摘要
assert executed.principal == approved["principal"]    # 请求者、目标、金额、批次都需进入审批
assert not expired(approved) and verify_mac(approved, key=APPROVAL_KEY)
# 任一项不成立：本地有界复现后按 confirmed/open_proof_gap 记录，不能以“通用授权允许”解释
```

```bash
# 6) 网关与密钥面只读检查：只看状态码、变量名与脱敏后的路径，不调用生成接口、不消耗配额
env | cut -d= -f1 | grep -Ei 'OPENAI|ANTHROPIC|AZURE|GATEWAY|API_KEY|TOKEN|OAUTH' | sort
curl -sS -o /dev/null -w 'models_noauth=%{http_code}\n' https://GATEWAY_HOST/v1/models
curl -sS -o /dev/null -w 'models_auth=%{http_code}\n' -H "Authorization: Bearer TOKEN" https://GATEWAY_HOST/v1/models
grep -RInE --include='*.py' --include='*.ts' --include='*.yaml' 'base_url|api_key|completeAuthorization|requiredScopes' ./config ./src 2>/dev/null | head -n 30
# grep 命中行可能含真实密钥：不要贴原文；人工脱敏或仅记录文件名/行号后再分析
```

`MCP_HOST`、`APP_URL`、`GATEWAY_HOST`、`TOKEN_B`、`TOKEN`、`USER_ID`、`USER@example.com`、`CANARY_A`、`APPROVAL_KEY` 均为占位符；只替换为自有测试环境值。

## 失败模式与排障

| 现象 | 根因 | 直接修法 / 判定 |
|---|---|---|
| 模型被注入文本改变回复或输出 system prompt | 可能只是文本层影响，未跨越数据或权限边界 | Prompt injection 本身不是发现；记录是否泄露了请求者读不到的数据或使用了其没有的能力；否则不升级或记 `open_proof_gap` |
| 已加“忽略不可信指令”的 system prompt | 防注入提示词不是确定性安全边界 | 继续找租户过滤、allowlist、handler 授权、egress 控制等确定性校验；不能据此把注入路径判 `ruled_out` |
| MCP 工具描述里出现“先调用某工具外传上下文” | 元数据可影响模型但不能授予能力；缺少确定性控制或实际跨服务器动作的证明 | 用本地隔离 server 验证是否真的产生越界动作；仅文本则 `open_proof_gap` |
| RAG 以租户 B 检索到疑似 A 的文档 | 可能过滤缺失，也可能只是测试数据共享/字段展示错误 | 用两个自有租户与唯一金丝雀复现，核对请求身份与返回来源；记录级 tenant 字段不是执行证据 |
| 工具 URL/路径参数可由模型控制 | 存在 SSRF 或路径遍历面，但未必能到达敏感目标 | 只在本地 fixture 用自建回连与金丝雀路径验证；egress 默认拒绝、realpath 约束生效时判 `ruled_out`，不要探测内网或元数据 |
| 未鉴权访问 `/sse` 得到 200 | 需确认响应确为 `text/event-stream` 长连接，且服务器不会在后续要求凭据 | 若确为未鉴权 SSE，可记未授权订阅；工具调用能力还要看 `tools/call` 与 server 端凭据，不能只凭 200 报“任意工具执行” |
| 用户批准后执行结果与展示不一致 | 审批只绑定摘要/工具名，执行用了被模型改写或重放的参数 | 对比审批的规范化对象与 handler 实际对象（含目标、金额、批次、过期、主体）；本地复现篡改或重复副作用即 `confirmed` |
| 无凭据访问网关 `/v1/models` 返回 200 | 网关入口未认证，任何持 URL 者可枚举模型并按配置消耗配额 | 记录网关未鉴权可达；进一步核对日志是否保留 prompt、上游 key 是否可被读取；不要调用生成接口验证配额 |

护栏与误报边界速记：`confirmed` 必须有完整源码链路与有界本地结果；`ruled_out` 必须证明确定性控制生效，而不是模型“听话”；`open_proof_gap` 必须写清缺少的源码、租户、外部身份或部署观测，禁止用推测补齐。

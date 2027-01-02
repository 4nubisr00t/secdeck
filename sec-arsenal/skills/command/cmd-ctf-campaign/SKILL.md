---
name: cmd-ctf-campaign
description: CTF竞赛总控：按题/类型开独立房、低成本快题优先、单容器Web串行排队、Flag提交收口
---

# CTF 竞赛总控调度（cmd-ctf-campaign）

## 适用边界

- **适用**：用户给出多道 CTF/靶场题目（题面、附件、URL、分值、通过率），需要 Root 统一排兵：分类 → 排优先级 → 开房 → 巡视 → Flag 提交 → 收口。
- **不适用**：单道题 → 直接开一个独立房派单题叶子，不需要战役调度；SRC/企业授权渗透 → `cmd-src-pentest`；纯知识问答 → `kb_search`。
- **仅 Root 加载**：本技能是 `depth=0` Root 的调度手册。Root 只做①读题分类 ②排序开房 ③卡槽位派单 ④抽检 Flag ⑤清账收口，不亲自写 EXP、不直接碰题目文件。

## 核心原理

主线：**读题面 → 指纹分类 → 成本/分值排序 → 开独立房 → 巡视抽检 → Flag 提交回写 → 全局清账**；新题或新线索回流时重排队列。

三条铁律：
1. **每题一个独立房间**：`subagent_spawn(board_scope="new", scope_title="...")`，让每个叶子短上下文满血运行，不把多题揉进一个代理。
2. **低成本快题先打**：签到、Misc、Crypto 套路题、Web 信息泄露类先拿分，再攻高难题；按"分值 ÷ 预计耗时 × 通过率"排序。
3. **单容器 Web 串行**：题目只给一个容器/一个共享靶机时，`child_max_concurrency=1` 强制该战区串行排队，不并发打爆或互相污染状态。

## 开局：读题面与指纹分类

收集每题：题名、类型标签、附件、URL、分值、通过率/解出人数、Flag 格式与提交方式。用真实命令做指纹，不靠文件名猜：

```bash
file ./chall                 # ELF / PE / zip / pcap / wasm ...
checksec --file=./chall      # 保护机制 → pwn 方向
strings -n 6 ./chall | head  # 语言/框架/flag 格式线索
binwalk ./firmware.bin       # 固件/嵌套镜像
exiftool ./misc_file         # 隐写/元数据
unzip -l ./app.zip           # jar/apk/docx/pyc 容器
```

| 指纹信号 | 类别 | 路由技能（`skills=[...]`） |
|---|---|---|
| ELF 头 `\x7fELF`、checksec 可读、有栈/堆交互 | pwn | `pwn-stack-rop-ret2libc` / `pwn-fmtstr-exploitation` / `pwn-heap-tcache-fastbin` / `pwn-heap-unsorted-largebin` / `pwn-heap-fsop-iofile` / `pwn-srop-dlresolve-advanced` / `pwn-shellcode-seccomp-orw` / `pwn-cross-arch-mips-arm` / `pwn-vm-jit-interpreter` / `pwn-kernel-lpe-basics` |
| 保护未知、需要打补丁/调环境/稳定化 | pwn | `pwn-env-triage-patch`、`pwn-exploit-stabilize-debug` |
| PE `MZ`、.NET/Unity、Go/Rust/WASM、APK/DEX、pyc、加壳/反调试、VM 字节码 | reverse | `re-dotnet-unity-game`、`re-go-rust-wasm`、`re-android-apk-jni`、`re-python-pyc-packer`、`re-unpack-antidebug`、`re-vm-bytecode`、`re-obfuscation-mba`、`re-emulation-sidechannel`、`re-triage-static-dynamic` |
| 算法/密钥恢复后可转利用 | reverse→pwn | `re-crypto-algo-recovery`、`re-to-pwn-handoff`、`re-patch-hook-bypass` |
| HTTP URL、浏览器、PHP/JSP/JS 源码、API、上传/注入点 | web | `web-recon`、`web-js-api-mining`、`web-auth-session`（+ 按信号绑 `web-injection-rce`/`web-ssrf-xxe-deser`/`web-business-logic`） |
| 容器/K8s/云/内网/跳板/提权、数学/密码学 oracle | ctf-infra | `intranet-pivot-privesc`、`crypto-math-oracle`（按需 `cloud-k8s-audit`） |
| 源码包/白盒题 | whitebox | `web-source-audit`、`strat-whitebox-audit` |
| 未知/杂项（隐写、取证、编码） | misc | 先 `re-triage-static-dynamic` 或 `kb_search` 判型，再绑定对应技能 |

路由以**文件头 + 服务指纹 + 题面行为**为准，不按题目标签硬套：标签写 web 但附件是 ELF → 按 ELF 走；URL 是 pwn 服务的远程实例（`nc` 端口）→ 走 pwn 远程。

## 优先级与波次（全局 `todo_write`）

开局第一件事：`todo_write` 建全局题目队列，字段固定：

```text
{id, 名称, 类别, 分值, 通过率, 状态: todo|doing|done|stuck, owner, flag_status: none|submitted|rejected}
```

排序规则（高分值不等于高优先）：
- `score = 分值 × 通过率权重 ÷ 预计耗时`；通过率越高、套路越熟、耗时越短 → 越先打。
- P0：签到题、Misc/Crypto 套路题、Web 信息泄露/弱口令、低分快题（先拿保底分）。
- P1：有明确线索的中等题（已定位版本/已知 CVE/有源码）。
- P2：高难多解、长链、需要新工具或复杂利用的题（放到后面，留足槽位）。
- 卡壳题不硬耗：超时无新证据 → 标 `stuck`，换 P1/P2 里的下一题进场。

并发：中小盘面 2~4 并发波次；超大盘面（>10 题或跨多类别）按类别开 2~4 个战区房，每房 1 个 `depth=1` 战区 Sub-Root，再按本战区上限逐题开子房。每次 `subagent_spawn` 前读动态尾部配额块 `<orchestration_quota>`，并发数 = `min(战区上限, 剩余槽位)`；满槽时等待收尾/巡视后用 `send_message` 派下一题。

## 单容器 Web 战区串行规则

判据（满足任一即串行）：

| 观测 | 判据 | 并发设置 |
|---|---|---|
| 题目只给一个 URL/一个端口/一个容器 | 共享环境，状态互相污染 | `child_max_concurrency=1` |
| 靶机有全局状态（上传目录、数据库、会话） | 并发写会互相覆盖 | `child_max_concurrency=1` |
| 题面提示"每队一个实例/单实例"，或只有单容器；反之多容器/多独立实例/可自建环境 | 单环境 / 环境隔离 | 单环境 `child_max_concurrency=1`；隔离环境可按槽位并发 |

派单示例：

```python
subagent_spawn(board_scope="new", scope_title="WEB-战区",
    skills=["web-recon", "web-js-api-mining", "web-auth-session"],
    child_max_concurrency=1,
    task="单容器Web题: <url>; 题目清单: <todo 队列>; 串行执行, 一次一题; 先侦察后验证; 每解出一题回写 flag_status")
```

- `child_max_concurrency=1` 沿子树 `Math.min` 继承，且不得突破会话总上限；战区 Sub-Root 用 `todo_write` 维护本战区串行队列，前题收尾后再派下一题。
- 串行只约束"不同题之间"；单题内部可 `subagent_fork` 做只读/不互斥的假设并行，写操作仍串行。

## 开房派单模板

```python
subagent_spawn(
    board_scope="new",
    scope_title="PWN-<题名>",
    skills=["pwn-stack-rop-ret2libc", "pwn-env-triage-patch"],
    task="""题目: <题名> | 分值: <score> | 附件: <path> | 远程: <host:port 或 none>
Flag 格式: <flag{...}> | 提交方式: <平台/命令>
已知线索: <题面/提示/通过率>
要求: 先 load_skill 绑定技能; 本地验证后打远程; 给出完整复现步骤与 flag 原文
输出: {flag, 复现步骤, 关键证据(命令/偏移/脚本路径)}
边界: 只做本题; 不碰其他题; 不读工作台源码""",
)
```

- 一题一房，房间标题带类别前缀；Sub-Root 派子房用同样模板，`scope_title` 带题号避免重名。
- 子房内：先 `load_skill` 绑定主战技能，再 `todo_write` 管本房步骤；仅在 fork/spawn 锚点、死胡同、卡壳求助、作结时调 `board_commit_fact`。
- 补派同题子房前必须 `list_agents`/`peek_agent` 确认原节点已终止或卡死；仍在推进则 `send_message` 纠偏，不重复派。

## 巡视与 Flag 提交闭环

1. 子房报 Flag → Root 用 `board_recall(scope_id)` / `board_doc` / `peek_agent` 看原件：flag 原文、提交回执/平台响应、复现步骤是否齐全。
2. 核对格式与大小写；提交平台；成功 → 同一张 Flag 卡回写 `flag_status="submitted"`；被拒 → 写 `rejected` 并让子房复核。
3. 每次提交/拒绝后更新全局 `todo_write`（状态、owner、flag_status）；收尾前逐题核清，不漏交、不重复提交。
4. 卡壳：`send_message` 给方向或换兵种；确认死路 → `board_commit_fact(dead_end)`；有独立新线索 → 重排优先级。
5. 只认平台接受或可独立复现的 Flag；子房口头"应该对了"不算。

## 工具与 KB 查表时机

- **Root 自身加载纪律**：Root 仅加载 `cmd-ctf-campaign`，派发单题子房时通过 `subagent_spawn(..., skills=[...])` 将对应领域技能直接绑定给子节点，严禁 Root 替子节点预加载领域专项技能进自身上下文；若派单未绑定，子房开工再按需 `load_skill`。
- `kb_search(query)`：①读题后按指纹/版本/题型查套路（如 `kb_search("house of force glibc 2.27")`、`kb_search("wasm 逆向 恢复")`）；②子房卡壳且无新证据时查已知解法模式；③确认版本后查对应偏移/绕过。命中后用 `kb_show(id)` 取全文，把关键偏移/步骤摘给子房。如需查公开组件文档或协议规范可按需检索，但**严禁对正在打的实时新题反复搜题名/Writeup/Flag**（新题网上不可能有题解，只会灌入垃圾网页加速上下文腐烂）。
- `todo_write`：开局建全局队列；每次派单、提交、卡壳、收口更新。
- `board_recall`/`board_doc`/`peek_agent`：仅在子房回报 Flag / 卡顿 / 异常唤醒时抽检原件；`send_message`：调度与纠偏。
- 时机：分类前查指纹特征；开房时在 `skills=[...]` 绑定；子房遇到确切版本时 `kb_search` + `kb_show`；Flag 回报时抽检原件。

## 领域自然分裂点

**新开房间**（`subagent_spawn(board_scope="new", scope_title="...", skills=[...], task=...)`）——触发：
① 新题进场（一题一房，按指纹表绑定 `skills`）；
② 大盘面按类别开战区房（WEB/PWN/REVERSE/CTF-INFRA 各一房），派 `depth=1` Sub-Root 再开子房；
③ 打穿后发现独立新主机/新服务/新子目标（如 pwn 题泄漏内网另一服务）→ 开新子房，不塞回当前上下文；
④ 某题需长时间离线爆破/调试/反编译且与其他题互不依赖 → 独立房。

**同房间分叉**（`subagent_fork`）——触发：同一题两个独立重假设（如 pwn 两条利用链、reverse 两种算法、web 两个入口）；需要并行对比 payload 变体；需要独立复核 flag 来源。分叉共享同题上下文与各自假设，不互相否决。

**绑定速查**：pwn→`pwn-*`；reverse→`re-*`；web→`web-*`；infra/内网/密码 oracle→`ctf-infra` 下 `intranet-pivot-privesc`/`crypto-math-oracle`；白盒→`web-source-audit`/`strat-whitebox-audit`。

## 三态验收标准

| 状态 | 判定要求 | 必须给出 |
|---|---|---|
| `confirmed` | Flag 被平台接受（`accepted`/得分到账），或本地可独立复现的真实解 | flag 原文、提交回执或复现步骤、关键证据 |
| `ruled_out` | 方向被证伪且指出**确切**阻断点：保护机制/校验分支/观测到的拒绝（如 `checksec` 显示 Canary+Full RELRO 且无泄漏点） | 阻断点证据（命令输出/偏移/代码位置）与排除理由 |
| `open_proof_gap` | 缺环境/缺附件/远程不可达/提交受限/缺关键信息，未拿到判定证据 | 保留复现步骤 + 缺口说明（缺什么、补什么可判定）+ 下一步 |

**常见误报排除**：
- 本地自造的 flag、猜测的 flag、子房口头"应该对了"都不算 `confirmed`；
- 平台拒绝的 flag 记 `rejected`，不算解出；提交超时/重复提交先查平台状态；只跑通本地 exploit 没打远程（或没验证远程同版本）→ 不算 confirmed，至多 open_proof_gap；
- 看错附件/看错题号得出的结论不算；flag 格式不符先复核题面；
- 未验证的"应该能过"不写成结论；禁止静默丢弃任何一题。

## 验证与完成检查清单

- [ ] 开局已读全题面并 `todo_write` 建全局队列（id/名称/类别/分值/通过率/状态/owner/flag_status）。
- [ ] 每道题按文件头/服务指纹精确分类，`skills` 绑定正确（web/*、pwn/*、reverse/*、ctf-infra/* 不串类）。
- [ ] 一题一房；低成本快题已先打；超大盘面已按类别开战区房派 Sub-Root。
- [ ] 单容器 Web 战区 `child_max_concurrency=1` 串行；其余并发不超 `<orchestration_quota>` 剩余槽位。
- [ ] Flag 回报均经 `board_recall`/`board_doc`/`peek_agent` 抽检原件；提交成功已回写 `flag_status="submitted"`。
- [ ] 被拒/卡壳/死路有记录；无重复派发；`list_agents`/`peek_agent` 确认后才补派。
- [ ] 收口：全局 `todo_write` 全部终态；已交/未交/未解清单清楚；不重复汇报。

# sec-arsenal

SecDeck 解耦安全兵器库（纯文本资产与声明式能力包，**不包含外部二进制工具本体**）。通过环境变量 `SEC_ARSENAL_DIR` 可指向任意外部目录；未设置时默认加载仓库内置 `./sec-arsenal`。

## 目录结构

```text
sec-arsenal/
├── prompts/                         # 可热改双纪律提示词（支持工作区 .secdeck/prompts/ 覆盖）
│   ├── root-commander.md            # depth === 0 Root 纯总控调度纪律
│   └── tree-node.md                 # depth >= 1 Worker × Sub-Root 节点树纪律
├── skills/
│   ├── core/                        # 16 个清洗后的核心主战 Skill（含 postmortem-distill）
│   ├── pwn-re/                      # 专项脚本辅助 Skill（elf-triage）
│   ├── recon/                       # 侦察脚本辅助 Skill（kali-fast-enum）
│   ├── web/                         # Web 专项 Skill（sqli-three-gate, jwt-crypto-attack）
│   └── registry.json                # 技能元数据索引
├── kb/                              # 只读检索知识库（由 kb_search / kb_show / kb_add 访问）
│   ├── 01-Web/                      # Web 渗透笔记（12 篇）
│   ├── 02-Pwn/                      # Pwn / 堆 / 内核利用笔记（25 篇）
│   ├── 03-Reverse/                  # 二进制逆向 / 混淆 / VM 笔记（17 篇）
│   ├── 04-Crypto/                   # 密码学笔记（1 篇）
│   ├── 07-Mobile/                   # 移动端逆向笔记（6 篇）
│   ├── 11-AI/                       # AI 安全笔记（1 篇）
│   ├── entries/                     # 结构化经验沉淀 JSON 条目（postmortem-distill 写入）
│   └── legacy-skills/               # 288 篇历史细粒度 Skill 归档（零首轮上下文占用，按需检索）
├── packs/                           # 6 个声明式垂直能力包（CLI 探针 + MCP 模板，不含工具本体）
│   ├── schema.json                  # pack.json 统一 JSON Schema (draft-2020-12)
│   ├── web-pentest-pack/pack.json   # Web / API 渗透
│   ├── re-binary-pack/pack.json     # 二进制逆向
│   ├── pwn-pack/pack.json           # Pwn 利用
│   ├── mobile-mini-pack/pack.json   # 移动端逆向
│   ├── crypto-ai-pack/pack.json     # 密码学与 AI 安全
│   └── codec-pack/pack.json         # 编码与取证
└── manifest.json                    # 能力包汇总元数据
```

## 生态位分工

| 层级 | 路径 | 加载策略 | 职责 |
| --- | --- | --- | --- |
| **双纪律 Prompt** | `prompts/*.md` | 静态分层注入（保护 KV-Cache） | 约定 Root 总控边界与 `depth >= 1` 节点裂变/作结规范 |
| **核心 Skill** | `skills/core/*/SKILL.md` | 节点按需单主 Skill 加载（`load_skill`） | 垂直领域打法框架与领域自然分裂点 |
| **结构化 KB** | `kb/{01..11,entries,legacy-skills}` | 零首轮注入，按需 `kb_search` / `kb_show` | 详细偏移表、Payload、历史细粒度手册与复盘沉淀（`kb_add`） |
| **能力包声明** | `packs/*/pack.json` | 工作区按需绑定与探针检测 | 声明本机 CLI 依赖探针与 MCP 服务模板（零密钥） |

## 能力包一览

| Pack | 分类 | 默认启用 | KB 分类 | 关联 MCP 模板 |
| --- | --- | --- | --- | --- |
| `web-pentest-pack` | `web` | 是 | `01-Web` / `03-Reverse` | `kali-mcp`、`osint-mcp-server`、`cyberchef-mcp`、`playwright-mcp`、`yakit-mcp` |
| `re-binary-pack` | `binary-re` | 是 | `03-Reverse` / `02-Pwn` / `04-Crypto` / `07-Mobile` | `re-mcp`、`ghidra-reva-mcp`、`x64dbg-mcp`、`kali-mcp` |
| `pwn-pack` | `pwn` | 是 | `02-Pwn` / `03-Reverse` | `pwndbg-mcp`、`kali-mcp`、`re-mcp`、`ghidra-reva-mcp`、`x64dbg-mcp` |
| `mobile-mini-pack` | `mobile` | 否 | `07-Mobile` / `03-Reverse` | `jadx-mcp`、`kali-mcp`、`re-mcp`、`ghidra-reva-mcp` |
| `crypto-ai-pack` | `crypto-ai` | 是 | `04-Crypto` / `11-AI` / `03-Reverse` | `aig-mcp-scan`、`cyberchef-mcp`、`kali-mcp`、`re-mcp`、`ghidra-reva-mcp`、`x64dbg-mcp` |
| `codec-pack` | `codec` | 是 | `04-Crypto` / `03-Reverse` / `01-Web` | `cyberchef-mcp`、`kali-mcp` |

## 外部依赖补全

- 外部 Python 渗透/CTF 库清单见仓库根目录 [`requirements-sec.txt`](../requirements-sec.txt)。
- 本机 CLI 工具（`gdb`/`pwndbg`/`checksec`/`nmap`/`nuclei`/`frida`/`jadx` 等）与外部 MCP 服务均按需自行安装；`pack.json` 中标为 `optional: true` 的探针缺失时不阻塞主流程。
- 本仓库不保存任何 API Key、Token 或本机绝对用户路径。

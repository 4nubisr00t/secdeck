# sec-arsenal

Handler 安全资产能力包仓库。本目录汇总本地 Skills 与知识库，并用统一的 `pack.json` 描述 6 个可按需启用的能力包：逆向、Pwn、Web 渗透、移动端 Mini、密码学与 AI 安全、编码与取证。

## 目录结构

```text
sec-arsenal/
├── packs/
│   ├── schema.json                  # pack.json 统一 JSON Schema (draft-2020-12)
│   ├── re-binary-pack/pack.json     # 二进制逆向
│   ├── pwn-pack/pack.json           # Pwn 利用
│   ├── web-pentest-pack/pack.json   # Web / API 渗透
│   ├── mobile-mini-pack/pack.json   # 移动端 Mini
│   ├── crypto-ai-pack/pack.json     # 密码学与 AI 安全
│   └── codec-pack/pack.json         # 编码与取证
├── manifest.json                    # 汇总统计与 6 个能力包元数据
├── skills/                          # 本地 Skills 资产（只读来源）
├── kb/                              # 本地知识库（只读来源）
├── inventory/                       # 本机探测结果（只读来源）
├── README.md
└── .gitignore
```

## 真实统计

- Skills：`296` 个文件（含 `registry.json`），`76` 个技能目录，`registry.json` 收录 `72` 条。
- 知识库：`65` 个文件（`62` 篇 Markdown + 3 个元数据/入口文件），`6` 个分类目录。
- 知识库分类文件数：`01-Web` 12、`02-Pwn` 25、`03-Reverse` 17、`04-Crypto` 1、`07-Mobile` 6、`11-AI` 1。
- 能力包：`6` 个；技能引用 `78` 次，覆盖 `64` 个唯一技能目录，剩余 `12` 个内部/云原生/取证/编排类技能暂未归入这 6 个包。

## 能力包一览

| Pack | 分类 | 默认启用 | 技能目录 | KB 分类 | MCP 服务 |
| --- | --- | --- | --- | --- | --- |
| `re-binary-pack` | `binary-re` | 是 | 18 | 03-Reverse / 02-Pwn / 04-Crypto / 07-Mobile | `re-mcp`、`ghidra-reva-mcp`、`x64dbg-mcp`、`kali-mcp` |
| `pwn-pack` | `pwn` | 是 | 17 | 02-Pwn / 03-Reverse | `pwndbg-mcp`、`kali-mcp`、`re-mcp`、`ghidra-reva-mcp`、`x64dbg-mcp` |
| `web-pentest-pack` | `web` | 是 | 26 | 01-Web / 03-Reverse | `kali-mcp`、`osint-mcp-server`、`cyberchef-mcp`、`playwright-mcp`、`yakit-mcp` |
| `mobile-mini-pack` | `mobile` | 否 | 3 | 07-Mobile / 03-Reverse | `jadx-mcp`、`kali-mcp`、`re-mcp`、`ghidra-reva-mcp` |
| `crypto-ai-pack` | `crypto-ai` | 是 | 8 | 04-Crypto / 11-AI / 03-Reverse | `aig-mcp-scan`、`cyberchef-mcp`、`kali-mcp`、`re-mcp`、`ghidra-reva-mcp`、`x64dbg-mcp` |
| `codec-pack` | `codec` | 是 | 6 | 04-Crypto / 03-Reverse / 01-Web | `cyberchef-mcp`、`kali-mcp` |

## `pack.json` 字段

- `id` / `version` / `name` / `description`：能力包标识、语义化版本与说明。
- `category`：`binary-re` | `pwn` | `web` | `mobile` | `crypto-ai` | `codec` | `recon`。
- `defaultEnabled`：宿主默认是否启用。
- `roleProfileId`：对应角色配置 ID。
- `nodeViewHint`：`binary-re` | `pwn` | `web` | `mobile` | `whitebox` | `generic`。
- `skills`：`dirs` 为相对 `skills/` 的真实目录名，`tags` 为检索标签。
- `kbCategories`：对应 `kb/` 下真实分类目录名。
- `probes`：本机探测项，支持 `cli` / `path` / `tcp` / `http`；`optional` 表示缺失时不阻塞使用。
- `mcpServers`：MCP 连接模板，`transport` 为 `stdio` 或 `http`；不含任何密钥或令牌。
- `builtinTools`：建议暴露的宿主内置工具（含 `canvas_upsert_node`、`canvas_group_nodes`、`canvas_record_capability`）。
- `promptAddon`：精简、软约束风格的操作指引与画布沉淀提示。

## 探测与 MCP 说明

- 已安装工具的 `path` 探测优先填写本机真实路径，来源为 `inventory/raw-probe.json`。
- `probes` 中未安装或未确认的工具标记为 `optional: true`，通过 `cli` 名称探测；`tcp` / `http` 探测用于本地 MCP、ADB、Frida、代理或 AI 服务端点。
- MCP 模板参考 `Handler` 的 `mcp_bus.rs`：`re-mcp`、`ghidra-reva-mcp`、`x64dbg-mcp`、`pwndbg-mcp`、`jadx-mcp`、`kali-mcp`，并补充 `osint-mcp-server`、`cyberchef-mcp`、`aig-mcp-scan`、`playwright-mcp`、`yakit-mcp` 等本地/内置服务。
- `x64dbg-mcp` 的认证令牌由宿主在运行时从同目录 `mcp_config.json` 读取，本仓库不保存任何 API Key、AuthToken 或密码。

## 使用建议

1. 宿主按 `manifest.json` 发现能力包，并用 `packs/schema.json` 校验各 `pack.json`。
2. 先根据任务选择能力包，再通过 `probes` 检查本机工具与本地服务可用性；不可用的 `optional` 项可跳过。
3. 需要环境或 `promptAddon` 时，优先按 `skills.dirs` 加载对应 SKILL.md，按 `kbCategories` 检索知识库。
4. 分析过程用 `canvas_upsert_node` 沉淀高信号节点、用 `canvas_group_nodes` 收敛宏节点、用 `canvas_record_capability` 记录可复用能力或工具缺口。

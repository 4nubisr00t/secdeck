# SecDeck

**Local-first AI security & penetration testing workbench built with Pi SDK, Hono, `node:sqlite`, and React.**

面向授权渗透测试、CTF 训练、二进制逆向与白盒代码审计的本地优先安全智能体工作台。围绕 Canvas-First 双轨作战图谱（OpsGraph）、分支绑定子代理与节点级教练注入、解耦兵器库（`sec-arsenal` 6 大垂直安全包）、真实握手 MCP 探测与 5 步诊断引擎、作用域围栏（`scope.json` + Docker `iptables`）以及可插拔执行后端（Host / WSL2 / Docker）构建。

---

## Core Capabilities

- **Canvas-First OpsGraph & Branch-Bound Subagents (`双轨作战图谱与分支子代理`)**
  - Three-mode workbench shell (`Chat` / `Split` / `Canvas`, `Ctrl+1/2/3`, `Ctrl+K` Command Palette).
  - Interactive ReactFlow + Dagre topology covering `scope` -> `asset` -> `intent` -> `step` -> `finding` -> `report` plus 5-phase campaign orchestration (`recon` -> `attack_surface` -> `exploitation` -> `verification` -> `reporting`).
  - Branch-bound subagent orchestration with ancestor context projection (`graph-projection.ts`), hot/cold cluster folding, interactive node sub-sessions with mid-flight human `Hint` / `Steer`, Capability Ledger & Coverage Frontier tracking, and one-click export to Markdown, HTML, and SARIF.
- **Decoupled `sec-arsenal` & 6 Vertical Security Packs (`解耦兵器库与能力包`)**
  - Portable external arsenal (`SEC_ARSENAL_DIR`, default `./sec-arsenal`) bundling curated skills, read-only KBs, and 6 vertical packs (`web-pentest-pack`, `re-binary-pack`, `pwn-pack`, `mobile-mini-pack`, `crypto-ai-pack`, `codec-pack`) with zero hardcoded user paths (`~` / `%ENV%` portable expansion).
  - Built-in scope-checked `http_inspect` (redirect scope verification, full `Set-Cookie` capture) and local zero-dependency codec/hash/JWT/regex tools.
- **Real-Handshake MCP Probing, Diagnostics & Per-Tool Filtering (`MCP 真实探测与诊断`)**
  - Connect stdio and Streamable HTTP MCP servers per workspace with per-tool enable/disable filtering (`disabled_tools_json`), dynamic `tool_search` / `tool_invoke` partitioning, and one-click recommended MCP binding from toolpacks.
  - Real protocol handshake probing (`POST /api/mcp/:id/probe`, concurrent `/api/mcp/probe-all`), latency/tool discovery snapshots, and 5-step diagnostics (`command_path`, `wsl_bridge`, `host_port`, `runtime_deps`, `protocol_handshake`) with actionable `fixHint` output.
- **Unified Role Assistants & Multi-Provider Model Routing (`统一助手与多供应商管理`)**
  - Workspaces bind any local project folder cleanly (`.secdeck/` isolates `scope.json`, session JSONL, browser profile, and state without polluting project files).
  - Unified Role Assistants (`general`, `web-audit`, `whitebox`, `miniprogram`, `mobile-re`, `binary-re`, `pwn-exploit`, `verifier`) share system prompts, curated skill loadouts, and `reasoning` / `fast` model tier routing across main sessions and subagents.
  - Full provider catalog (Coding Plan + API + Custom providers), custom HTTP headers, connection probing, and live remote model discovery.
- **Read-Only Target Source Mount & Pluggable Execution Backends (`白盒源码挂载与执行后端`)**
  - Mount target source or decompiled directories read-only per workspace (`source_list`, `source_read`, `source_grep`) paired with dynamic verification.
  - Switch per workspace between **Host Shell**, **WSL2 Linux (`wsl`)**, and managed **Docker Sandbox Containers (`docker`)** with `/target-src:ro` mounts, resource caps, and optional `scope.json`-driven `iptables` egress firewall.

---

## Requirements

- **Node.js** `>= 22.5` (uses built-in `node:sqlite`)
- **npm** `>= 10`
- Optional external tooling depending on enabled packs:
  - WSL2 / Docker for isolated Linux execution backends
  - `adb`, `jadx`, `apktool`, `frida`, `pwndbg`, `ida-pro-mcp`, `yakit` MCP, or `playwright-mcp`

---

## Quick Start

```bash
git clone https://github.com/4nubisr00t/secdeck.git
cd secdeck
npm install
cp .env.example .env
npm run build
npm start
```

Open `http://127.0.0.1:4100` in your browser, configure at least one model provider under **Settings -> Model Providers**, and define your authorized target boundaries in `scope.json`.

### Windows PowerShell Launch

```powershell
.\start.ps1 -Port 4100
```

### Development & Testing

```bash
npm run dev:server   # Hono API + WS backend on 127.0.0.1:4100
npm run dev:client   # Vite dev server on 127.0.0.1:5173
npm run typecheck    # Full Hanako + Server + Client TypeScript check
npm test             # Node native test runner (tests/*.test.ts)
```

---

## Configuration (`.env` & `data/local-presets.json`)

SecDeck reads `.env` from the repository root at startup (see [`.env.example`](.env.example)):

| Variable | Description | Default |
| --- | --- | --- |
| `HOST` | Server bind address | `127.0.0.1` |
| `PORT` | Server HTTP/WebSocket port | `4100` |
| `WORKBENCH_DATA_DIR` | Workspace root, SQLite DB, and state directory | `./data` |
| `PI_CODING_AGENT_DIR` | Pi SDK provider auth & model registry directory | `./data/pi-agent` |
| `SEC_ARSENAL_DIR` | Decoupled security arsenal root (packs, skills, KB) | `./sec-arsenal` |
| `PI_PENTEST_SKILLS_DIR` | Optional extra external skills directory | unset |
| `WORKBENCH_EXTRA_SKILLS_DIRS` | Additional skill directories (delimiter separated) | unset |
| `IDAPRO_MCP_PATH` | Optional local IDA Pro MCP server entrypoint | unset |
| `WORKBENCH_LOCAL_PRESETS_FILE` | Optional KB/skill seed JSON manifest | `./data/local-presets.json` |

---

## Project Structure

```text
secdeck/
  client/          React + Zustand + XTerm + ReactFlow 3-mode frontend
  server/          Hono REST/WS API, Pi SDK runtime, SQLite store, MCP diagnostics, Toolpacks & OpsGraph
  hanako/          Adapted OpenHanako runtime guards, stream guard, MCP clients & skill bundle store
  sec-arsenal/     Decoupled vertical packs, curated skills & knowledge bases
  tests/           Automated unit & route integration tests + MCP fixtures
  docs/            Interface & architecture contracts
```

---

## Security & Legal Notice

SecDeck is intended solely for authorized security assessments, research, CTF challenges, and self-hosted lab environments. See [SECURITY.md](SECURITY.md) for built-in scope enforcement and responsible use.

## License & Acknowledgments

- Licensed under the **Apache License 2.0** ([LICENSE](LICENSE)).
- Built on top of `@mariozechner/pi-coding-agent` and incorporates adapted runtime guard, MCP client, and skill bundle modules from **OpenHanako** ([NOTICE](NOTICE)).

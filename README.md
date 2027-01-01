# SecDeck

**Local-first AI security & CTF workbench built with Pi SDK, Hono, `node:sqlite`, and React.**

面向授权渗透测试、CTF 实战、二进制逆向与白盒代码审计的本地优先安全智能体工作台。核心围绕**递归节点树多代理编排**、**作用域隔离因果活画布（`● Agent` / `■ Fact` / `📁 Scope`）**、**19 核心直连 + 4 步懒加载 MCP**、**可热改双纪律提示词与 4 档树配额**、**人机共用浏览器视图（FoxProfile）**以及 **Host / WSL2 / Docker 可插拔执行后端**构建。

---

## Core Architecture

- **Recursive Agent Tree & Zero-Token Suspend (`递归节点树编排`)**
  - Unified 6 tree primitives (`subagent_spawn`, `subagent_fork`, `send_message`, `interrupt_agent`, `list_agents`, `peek_agent`) supporting arbitrary depth splitting (`Root → Sub-Root → Leaf`) with KV-Cache-preserving balanced prefix snapshots on `fork`.
  - Parent nodes with active children enter `waiting_children` (0-token suspend) and resume on the **same `runId`** via coalesced direct-parent cold-wake; Root uses event-driven War Board waking with 30s non-urgent coalescing cooldown and `turnsSinceMeaningful` stall detection.
  - Pre-session & live **4-tier Tree Quotas** (`不限` + 3 customizable depth/concurrency presets in Settings) plus per-room `child_max_concurrency` narrowing (e.g., `1` for single-container Web/Pwn queues).
  - **Whole-Tree Session Model Sync**: switching models in the composer or editing provider endpoints/models hot-refreshes Root and live subagents cleanly without jumping to unrelated providers.
- **Scoped Causal Live Canvas (`作用域隔离因果活画布`)**
  - Four-mode workbench shell (`Chat` / `Split` / `Canvas` / `Browser`, `Ctrl+K` Command Palette) with strict per-session canvas isolation and optional workspace-wide view.
  - Bipartite visual language: `● Agent` circles with 0-token live execution pulses, `■ Fact` conclusion/flag cards, and `📁 Scope` warzone folders with inline flat expand/collapse, breadcrumb drill-down, adaptive `TB` (split) ↔ `LR` (fullscreen) Dagre layout, and a one-click **Hide Failed Warzones** filter.
  - Dual-persisted blackboard (`SQLite ops_nodes/ops_edges` + `.secdeck/board/scopes/<scopeId>/` Markdown mirror) with strict 3-kind edges (`causal`, `intel`, `message`) and explicit cross-room `board_transfer_intel`.
- **Lean Tool Surface, Lazy MCP & Armor (`精简工具面与稳态护甲`)**
  - **19 direct core tools** + 2 dynamic search tools + **4 lazy MCP primitives** (`list_mcps`, `search_mcp_tools`, `get_mcp_tool_schema`, `call_mcp`), keeping **0 preloaded MCP schemas** on Turn 0.
  - Real-handshake MCP probing, 5-step diagnostics, Streamable HTTP + stdio transports, and OAuth 2.1 (DCR + PKCE + single-flight no-retry token refresh with replay/revocation terminal cleanup).
  - Built-in **SpillPolicy** (large outputs spill to disk with head/tail preview), **LoopDetector**, instant stream-guard abort (`<30ms`), and provider key-pool watchdog.
- **Hot-Editable Discipline Prompts & `sec-arsenal` (`兵器库与双纪律提示词`)**
  - External editable `sec-arsenal/prompts/root-commander.md` (`depth === 0`) and `tree-node.md` (`depth >= 1`), overridable per workspace via `.secdeck/prompts/`.
  - Bundled `sec-arsenal/` text arsenal: **16 curated core skills** (single primary skill per node + `postmortem-distill`), **62 categorized security KB notes** + **288 searchable legacy skill references** (`kb_search` / `kb_show` / `kb_add`), and **6 declarative vertical packs** (`web-pentest`, `re-binary`, `pwn`, `mobile-mini`, `crypto-ai`, `codec`).
- **Shared Human-AI Browser & Pluggable Backends (`人机共用浏览器与执行后端`)**
  - Dedicated **Browser** view backed by optional external **FoxProfile** sidecar: accessibility-tree snapshots, interactive viewport clicks, and a **Human Takeover Lock** (human handles logins/CAPTCHAs, then hands control back to the agent).
  - Per-workspace **Host Shell**, **WSL2 Linux (`wsl`)**, or managed **Docker Sandbox (`docker`)** execution with read-only target source mounts (`source_list` / `source_read` / `source_grep`) and `scope.json` enforcement.

---

## Requirements & Optional Tooling

SecDeck **does not bundle external binary security tools** into this repository. Only pure-text prompts, skills, KB notes, and declarative pack manifests live under `sec-arsenal/`. Install external tooling on demand according to your target domain:

### 1. Minimal Required (Core Workbench — Runs Out of the Box)

- **Node.js** `>= 22.5` (uses built-in `node:sqlite`)
- **npm** `>= 10`
- At least one LLM API key (DeepSeek, OpenAI-compatible, Anthropic-compatible, etc., configured in **Settings -> 模型供应商**)

### 2. Optional Python Security Libraries (`requirements-sec.txt`)

Install inside your Linux / WSL2 / Docker execution environment (or host Python venv):

```bash
python3 -m pip install -r requirements-sec.txt
```

Includes `httpx`, `requests`, `beautifulsoup4`, `PyJWT`, `cryptography`, `pycryptodome`, `z3-solver`, `sympy`, `pwntools` (Linux/WSL2), `capstone`, `keystone-engine`, `pillow`, and `pyyaml`.

### 3. Optional Domain CLI Tools & MCP Servers (Install by Track)

| Track | Recommended CLI Tools (Host / WSL2 Kali / Docker) | Optional MCP / Sidecar |
| --- | --- | --- |
| **Web / API** | `curl`, `nmap`, `ffuf`, `nuclei`, `sqlmap`, `mitmproxy` | **FoxProfile** (shared browser), `yakit-mcp`, `playwright-mcp` |
| **Reverse / Binary** | `file`, `strings`, `readelf`, `objdump`, `radare2`, `gdb`, `upx` | `ida-pro-mcp`, `ghidra-reva-mcp`, `x64dbg-mcp` |
| **Pwn** | `checksec`, `gdb` + `pwndbg`, `ROPgadget`, `one_gadget`, `patchelf`, `qemu-user`, `gdb-multiarch` | `pwndbg-mcp` |
| **Mobile** | `adb`, `jadx`, `apktool`, `frida-tools`, `objection`, `keytool` | `jadx-mcp` |
| **Crypto / Forensics** | `openssl`, `tshark`, `binwalk`, `exiftool`, `hashcat`, `john` | `cyberchef-mcp` |

> **Shared Browser (Optional)**: To enable the built-in **浏览器** view, run a local **FoxProfile** service (default `http://127.0.0.1:8000`, or configure any port such as `http://127.0.0.1:8010` via **Settings -> 浏览器** or `FOXPROFILE_URL` in `.env`).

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

Open `http://127.0.0.1:4100` in your browser, configure at least one provider under **Settings -> 模型供应商**, bind a workspace folder, and set authorized target boundaries in `scope.json`.

### Windows PowerShell Launch

```powershell
.\start.ps1 -Port 4100
```

### Development & Testing

```bash
npm run dev:server   # Hono API + WS backend on 127.0.0.1:4100
npm run dev:client   # Vite dev server on 127.0.0.1:5173
npm run typecheck    # Full Hanako + Server + Client TypeScript check
npm test             # Node native test runner (185 tests, isolated temp DBs)
```

---

## Configuration (`.env`)

SecDeck loads `.env` from the repository root at startup (see [`.env.example`](.env.example)):

| Variable | Description | Default |
| --- | --- | --- |
| `HOST` | Server bind address | `127.0.0.1` |
| `PORT` | Server HTTP/WebSocket port | `4100` |
| `WORKBENCH_DATA_DIR` | Workspace root, SQLite DB (`workbench.db`), and state directory | `./data` |
| `PI_CODING_AGENT_DIR` | Pi SDK provider auth & model registry directory | `./data/pi-agent` |
| `SEC_ARSENAL_DIR` | Decoupled security arsenal root (`prompts`, `skills`, `kb`, `packs`) | `./sec-arsenal` |
| `FOXPROFILE_URL` | Optional FoxProfile sidecar base URL for shared browser view | `http://127.0.0.1:8000` |
| `FOXPROFILE_API_TOKEN` | Optional Bearer token for FoxProfile API | unset |
| `FOXPROFILE_DIR` | Optional local FoxProfile directory for auto-launch | `../foxprofile` |
| `FOXPROFILE_AUTO_LAUNCH` | Set `1` to let SecDeck auto-start FoxProfile when needed | `0` |
| `PI_PENTEST_SKILLS_DIR` | Optional extra external skills directory | unset |
| `WORKBENCH_EXTRA_SKILLS_DIRS` | Additional skill directories (comma/OS delimiter separated) | unset |
| `IDAPRO_MCP_PATH` | Optional local IDA Pro MCP server entrypoint | unset |
| `WORKBENCH_LOCAL_PRESETS_FILE` | Optional KB/skill seed JSON manifest | `./data/local-presets.json` |

---

## Project Structure

```text
secdeck/
  client/              React + Zustand + XTerm + ReactFlow 4-mode frontend
  server/              Hono REST/WS API, Pi SDK runtime, agent-tree kernel, blackboard, MCP & FoxProfile
  hanako/              Adapted OpenHanako stream guard, MCP HTTP/OAuth clients & skill bundle loader
  sec-arsenal/         Editable discipline prompts, 16 core skills, categorized KB & 6 declarative packs
  scripts/             Headless mission runner (run-mission.ts) & Hanako module sync helper
  tests/               Automated unit, architecture guard & integration tests (isolated temp data)
  requirements-sec.txt Optional Python security/CTF dependencies for WSL2/Linux/Docker sandboxes
```

---

## Security & Legal Notice

SecDeck is intended solely for authorized security assessments, research, CTF challenges, and self-hosted lab environments. See [SECURITY.md](SECURITY.md) for built-in scope enforcement and responsible use.

## License & Acknowledgments

- Licensed under the **Apache License 2.0** ([LICENSE](LICENSE)).
- Built on top of `@mariozechner/pi-coding-agent` and incorporates adapted stream-guard, MCP client, and skill bundle modules from **OpenHanako** ([NOTICE](NOTICE)).

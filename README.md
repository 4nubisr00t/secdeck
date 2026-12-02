# SecDeck

**Local-first AI security & penetration testing workbench built with Pi SDK, Hono, `node:sqlite`, and React.**

面向授权渗透测试、CTF 训练与白盒代码审计的本地优先安全智能体工作台。围绕可交互作战推进图（OpsGraph）、作用域网关（`scope.json`）、模块化能力包、只读目标源码挂载、按工具粒度过滤的 MCP 服务以及可组合角色分层模型路由构建。

---

## Core Capabilities

- **Dedicated OpsGraph Topology Panel (`作战图谱`)**
  - Interactive ReactFlow + Dagre directed topology covering `scope` -> `asset` -> `intent` -> `step` -> `finding` -> `report`.
  - Synchronized bidirectional editing between operator manual controls, `scope.json`, and autonomous agent tools (`ops_scope_get`, `ops_asset_upsert`, `ops_intent_manage`, `ops_step_log`, `ops_finding_upsert`, `ops_phase_report`).
  - One-click phase report export to Markdown, HTML, and SARIF.
- **Modular Capability Toolpacks (`能力包中心`)**
  - Workspace-persisted capability packs with non-blocking environment/port probes and instant hot-reload:
    - `codec-pack`: Zero-dependency local encoding/decoding (`codec_transform`), cryptographic hashing/HMAC (`codec_hash`), JWT inspection (`codec_jwt_decode`), and regex extraction (`codec_regex_extract`).
    - `wmpf-pack`: Probes local WMPF Mini-Program HTTP MCP endpoint and provides one-click workspace HTTP MCP binding.
    - `mobile-re-pack`: Probes `adb`, `jadx`, `apktool`, and optional IDA Pro MCP server path (`mobile_env_check`).
    - `http-pack`: Scope-checked `http_inspect` tool supporting direct requests or local proxy routing (e.g., Yakit / Burp).
- **Unified Role Assistants & Curated Skill Loadouts (`统一助手预设与按角色装配`)**
  - Workspaces bind any local project folder cleanly (`scope.json`, session JSONL, and state converge under `.secdeck/` without modifying project files); Sessions carry conversation memory while Role Assistants (`general`, `web-audit`, `whitebox`, `miniprogram`, `mobile-re`, `verifier`) share the same system prompt, curated skill set (`curated` / `custom` / `workspace` / `none`), and model tier routing across both main sessions and `spawn_subagent`.
  - Pre-session Launcher (`+`) lets operators pick the target workspace and opening assistant with optional one-click activation of recommended toolpacks, paired with an interactive onboarding dashboard and Quick-Start Guide (`/help`).
- **Read-Only Target Source Mount (`目标源码只读挂载`)**
  - Attach a local source directory or decompiled output folder per workspace; inspect cleanly via `source_list`, `source_read`, `source_grep`, and a read-only editor lock in the UI without risking accidental modification.
- **Granular MCP Tool Filtering & Dynamic Extensions**
  - Connect stdio/HTTP MCP servers per workspace with per-tool disable filtering (`disabled_tools_json`), toggleable Skill bundles, isolated local Knowledge Bases (`kb_list`, `kb_search`, `kb_read`), checkpoints & rollback, persistent memory, embedded Chromium browser (`playwright-core`), and embedded PTY terminal (`node-pty`).
- **Pluggable Execution Backends (`执行后端抽象`)**
  - Switch per workspace between **Host Shell**, **WSL2 Linux (`wsl`)**, and persistent **Docker Sandbox Containers (`docker`)**.
  - Main agent sessions, non-read-only subagents, and the embedded PTY terminal automatically inherit the active backend while keeping `scope.json` target boundaries enforced.
  - Managed Docker containers support read-only `/target-src:ro` source mounts, memory/PID limits, start/stop/remove lifecycle controls, and connectivity smoke testing.

---

## Requirements

- **Node.js** `>= 22.5` (uses built-in `node:sqlite`)
- **npm** `>= 10`
- Optional external tooling depending on the toolpacks you enable:
  - `adb`, `jadx`, `apktool` for Android static/dynamic workflows
  - Local IDA Pro MCP server (`IDAPRO_MCP_PATH`) for binary reverse engineering
  - WMPF Workbench HTTP MCP service (`http://127.0.0.1:18767/mcp`) for mini-program analysis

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

Open `http://127.0.0.1:4100` in your browser, configure at least one model provider under **Settings -> Model Providers**, and set your authorized target boundaries in the workspace `scope.json`.

### Windows PowerShell Launch

```powershell
.\start.ps1 -Port 4100
```

### Development Mode

Run the TypeScript backend watcher and Vite dev server in separate terminals:

```bash
npm run dev:server
npm run dev:client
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
| `PI_PENTEST_SKILLS_DIR` | Optional primary external skills directory | unset |
| `WORKBENCH_EXTRA_SKILLS_DIRS` | Additional skill directories (comma/delimiter separated) | unset |
| `IDAPRO_MCP_PATH` | Path to local `mcp-server-idapro/dist/index.js` | unset |
| `WORKBENCH_LOCAL_PRESETS_FILE` | Path to optional KB/skill seed JSON manifest | `./data/local-presets.json` |

To auto-populate local Knowledge Base presets or curated Skill seed bundles without modifying source code, create gitignored `./data/local-presets.json`:

```json
{
  "kbPresets": [
    { "name": "Local Security KB", "rootPath": "/path/to/kb", "kind": "markdown" }
  ],
  "skillSeeds": [
    {
      "bundleId": "custom-core",
      "name": "Custom Skills",
      "rootPath": "/path/to/skills",
      "defaultEnabled": true
    }
  ]
}
```

---

## Project Structure

```text
secdeck/
  client/          React + Zustand + XTerm + ReactFlow frontend
  server/          Hono REST/WS API, Pi SDK runtime, SQLite store, Toolpacks & OpsGraph
  hanako/          Adapted OpenHanako runtime guards, stream guard & skill bundle store
  scripts/         Local verification helpers
  .env.example     Environment variable template
```

---

## Security & Legal Notice

SecDeck is intended solely for authorized security assessments, research, CTF challenges, and self-hosted lab environments. See [SECURITY.md](SECURITY.md) for details on built-in scope enforcement and responsible use.

## License & Acknowledgments

- Licensed under the **Apache License 2.0** ([LICENSE](LICENSE)).
- Built on top of `@mariozechner/pi-coding-agent` and incorporates adapted runtime guard and skill bundle modules from **OpenHanako** ([NOTICE](NOTICE)).

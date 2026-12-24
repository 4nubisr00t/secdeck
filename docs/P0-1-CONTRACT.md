# P0-1 接口与类型契约（主工头锁定 · 9775fcf 基线）

> 本文件是 Wave 2 / Wave 3 的唯一契约来源。子代理不得更改下列字段名与路由签名。
> 仅供仓内查阅；不得写入任何本机绝对路径或用户名。

## 1. 共享类型（server/types-mcp.ts，前端于 client/src/types.ts 镜像同名类型）

```ts
export type McpProbeStatus = "unverified" | "connected" | "degraded" | "error";

export type McpErrorCategory =
	| "spawn_failed"      // 命令无法启动 / 不存在
	| "protocol_error"    // 握手或 tools/list 返回错误 / stdout 被非 JSON-RPC 污染
	| "timeout"           // 真实握手或 tools/list 超时
	| "auth_failed"       // HTTP 401/403
	| "network_error"     // TCP/HTTP 不可达、连接被拒
	| "process_exited"    // 子进程提前退出（非 0 或 0）
	| "invalid_config"    // 配置缺 command/url
	| "unknown";

export interface McpToolPreview {
	name: string;
	description?: string;
	inputSchemaSummary?: string; // "必填: a, b" 或 "无必填参数"
}

export interface McpErrorInfo {
	category: McpErrorCategory;
	message: string;
	rawDetail?: string;
}

export interface McpProbeSnapshot {
	probeStatus: McpProbeStatus;
	lastProbedAt: string | null;      // ISO 时间
	latencyMs: number | null;         // 真实握手耗时（0 为未探测）
	discoveredTools: McpToolPreview[];
	toolCount: number;
	lastError: McpErrorInfo | null;
}

export type McpDiagnosticStatus = "pass" | "warn" | "fail";

export interface McpDiagnosticCheck {
	step: string;
	status: McpDiagnosticStatus;
	detail: string;
	fixHint?: string;      // 可直接复制的排查命令或修复步骤
}

export interface McpDiagnosticReport {
	serverId: string;
	serverName: string;
	transport: "stdio" | "http";
	checkedAt: string;     // ISO
	ok: boolean;           // 无 fail
	summary: string;
	checks: McpDiagnosticCheck[];
}

export interface McpProbeAllFailure {
	serverId: string;
	name: string;
	error: McpErrorInfo;
}

export interface McpProbeAllResult {
	items: McpServerState[];         // 与当前工作区全部 MCP 的状态快照
	probed: number;
	okCount: number;
	failCount: number;
	skipped: number;                 // 停用未探测
	failures: McpProbeAllFailure[];
	concurrency: number;
	durationMs: number;
}

export interface McpPresetBinding {
	serverId: string;
	name: string;
	packId: string;
	transport: "stdio" | "http";
	created: boolean;                // false 表示已绑定（幂等）
	pending: string[];               // 待补项（依赖未就绪 / 需手动配置）
	notes: string[];
}
```

### McpServerState 扩展（mock 无关的真实快照字段）

```ts
export interface McpServerState {
	server: McpServerRow;
	connected: boolean;
	tools: McpToolSchema[];
	disabledTools: string[];
	error: string | null;
	// P0-1 新增
	probeStatus: McpProbeStatus;
	lastProbedAt: string | null;
	latencyMs: number | null;
	discoveredTools: McpToolPreview[];
	toolCount: number;
	lastError: McpErrorInfo | null;
}
```

规则：
- 持久化字段落在 SQLite `mcp_servers` 新列：`probe_status TEXT NOT NULL DEFAULT 'unverified'`、`last_probed_at TEXT`、`latency_ms INTEGER`、`discovered_tools_json TEXT NOT NULL DEFAULT '[]'`、`last_error_json TEXT NOT NULL DEFAULT '{}'`。`db.ts` 由 Wave 2-B 独占（B 新增列与 `updateMcpServerProbe` 等 accessor）。**db.ts 列入 B 的文件范围**。
- `connected` 仅当 `probeStatus === "connected"` 且服务启用时为 true；`unverified` 永不显示绿点。
- 探测中的临时连接不得写入 `McpManager.active`（防泄漏）；连接状态的 `active` 仍由原 connectServer 管理。
- `probeStatus === "degraded"` 预留：部分初始化成功但 tools/list 失败等场景，前端须有展示分支。

## 2. HTTP API（server/index.ts，Wave 3 挂载）

| 方法 | 路径 | 请求体 | 200 响应 | 错误 |
|---|---|---|---|---|
| POST | `/api/mcp/:id/probe` | `{}`（可空） | `{ server: McpServerState }` | 404 `{error}`（未知 id）；探测失败仍 200 并给出 `server.probeStatus = "error"` |
| POST | `/api/mcp/probe-all` | `{ workspaceId?: string }`（可省略；默认会话首个工作区） | `{ result: McpProbeAllResult }` | 404 工作区不存在 |
| POST | `/api/mcp/:id/diagnose` | `{}` | `{ report: McpDiagnosticReport }`（即使有 fail 也 200） | 404 未知 id |
| POST | `/api/toolpacks/:id/bind-mcp` | `{ workspaceId?: string, serverName?: string }`（serverName 可选：指定推荐清单里某个 MCP 名；省略=绑定首个推荐） | `{ binding: McpPresetBinding, toolpacks: ToolpackView[], servers: McpServerState[] }` | 404 未知能力包或工作区；400 能力包无推荐 MCP |

## 3. 模块所有权（严格互斥）

- **B**：`server/mcp-manager.ts`、`server/mcp-diagnostics.ts`(新)、`server/db.ts`（仅加列/accessor）。
- **C**：`server/toolpack-manager.ts`、`server/mcp-presets.ts`(新)、`server/mcp-portable.ts`(新，路径展开/命令解析工具，供 B 与 C 共用但由 C 落盘)、`sec-arsenal/packs/*/pack.json`（脱敏：本机绝对盘符/用户名 → 可移植占位，见 §4）。
- **D**：`client/src/types.ts`、`client/src/api.ts`、`client/src/stores/useWorkbenchStore.ts`、`client/src/components/settings/McpSettingsTab.tsx`、`client/src/components/settings/PacksRolesSettingsTab.tsx`、`client/src/components/panels/FloatingPanelHost.tsx`（仅若需展示新状态徽标，可改）、`client/src/styles/settings.css`（追加样式，块尾）。
- **E**：`server/index.ts`、`tests/mcp-probe-diagnostics.test.ts`、`tests/fixtures/mcp-fixture-server.mjs`、`tests/fixtures/http-mcp-fixture.mjs`（如需）。
- 主工头：`server/types-mcp.ts`（已由本契约单独冻结，不再由子代理改）。

## 4. 脱敏 / 可移植规则（C 专用，B 展开时共用）

`mcp-portable.ts` 导出：
- `expandPortablePath(value: string, env?: NodeJS.ProcessEnv): string` — `~` → `os.homedir()`；`$HOME`、(POSIX) → homedir；`%USERPROFILE%` → homedir；`%ENV_VAR%` / `$ENV_VAR` / `${ENV_VAR}` 读取环境变量；其余原样。
- `resolvePortableCommand(command: string, env?): { command: string; kind: "builtin" | "resolved" | "unresolved" }` — 识别 `builtin://`；在 PATH（Win 下补 PATHEXT）中 `where`/`which` 探测；未找到则标记 unresolved。
- `toPortablePackPath(rawAbsolute: string, packId: string): string` — 仅脱敏脚本一次性使用（不入包内逻辑）。

sec-arsenal 六个 pack 的脱敏映射（只替换本机绝对路径，保留可正常运行的 127.0.0.1 端点与 builtin:// 命令；下列源路径均为示意占位，不含真实盘符）：
- `%USERPROFILE%\.local\bin\<tool>.exe` → `~/.local/bin/<tool>.exe`（ida-pro-mcp / idalib-mcp / mcp-reva）
- `%SystemRoot%\system32\wsl.exe` → `wsl.exe`；`%SystemRoot%\system32\curl.EXE` → `curl`
- `%LOCALAPPDATA%\Programs\Python\Python311\python.EXE` → `python`；同目录 `Scripts\<tool>.EXE`（frida / frida-ps / httpx / checksec）→ 同名小写命令
- `%LOCALAPPDATA%\Programs\Python\Python313\Scripts\mitmproxy.EXE` → `mitmproxy`
- `%LOCALAPPDATA%\Microsoft\WinGet\Packages\...LLVM-MinGW...\bin\readelf.EXE|strings.EXE` → `readelf` / `strings`
- `<nodejs 安装目录>\node.EXE` → `node`；`<Wireshark 安装目录>\tshark.exe` → `tshark`；`...\Wireshark.exe` → `wireshark`
- `<JDK 安装目录>\bin\java.EXE` → `java`；`<Docker 安装目录>\resources\bin\docker.EXE` → `docker`
- `<IDA 安装目录>\ida.exe` → `ida`；`<Ghidra 安装目录>\ghidraRun.bat` → `ghidraRun`；`<x64dbg 目录>\x64dbg.exe` → `x64dbg`
- `<CyberChef 目录>\CyberChef_v11.0.0.html` → `%SEC_CODEC_DIR%/CyberChef_v11.0.0.html`；`<编码工具目录>\[随波逐流]CTF编码工具 V6.0 20240708.exe` → `%SEC_CODEC_DIR%/ctfcodec.exe`
- 环境变量 `GHIDRA_INSTALL_DIR` 的原绝对路径 → `%SEC_GHIDRA_HOME%`
- 其它盘符绝对路径一律按同原则适配为命令名或 `%SEC_*%` 占位符。

> 注意：`tests/arsenal-loader.test.ts` 构筑的是自带的 mock arsenal 目录（not 本仓 sec-arsenal），本次改动不影响其通过；其断言含 `mcpBindSuggestion.name === "re-mcp"` 等仅针对 mock 数据。

## 5. 探测引擎行为（B）

`McpManager.probeServer(server, opts?: { cwd?: string; timeoutMs?: number }): Promise<McpProbeSnapshot>`：
- stdio：`expandPortablePath` 展开 command；`builtin://` 前缀直接归类 `invalid_config`（本机无 Handler 运行时）；用 `McpStdioClient` 或自建等价的 spawn+JSON-RPC，**必须自己管理子进程生命周期**：无论成功、错误、超时，`finally` 中 `stdin.end()` + 超时 2s 后 `kill("SIGTERM")`，再 2s 后 `SIGKILL`（Windows 用 `taskkill /PID /T /F` 或 `child.kill()`），并 `removeAllListeners`；探测沿用 `resolveMcpStdioSpawnSpec` 以兼容 .cmd/.bat 与注册表 shim（可复用 `McpStdioClient`，但其 stop() 已有优雅退出；需另包硬超时 Promise+强制清理，确保超时也不留孤儿）。
- 握手：`initialize`(protocolVersion 2025-11-25) → `notifications/initialized` → `tools/list`，超时默认 10_000ms（可用 `opts.timeoutMs` 覆盖，测试用短值）。
- http：先 TCP 探测 host:port（timeout 由参数控制，默认 1500ms），失败 → `network_error`；可达则 `McpAutoHttpClient.start()` → `listTools()`；超时默认 8_000ms。结束时 `stop()`。
- 错误分类 `classifyProbeError(err, detail)`：
  - 超时错误消息（含 timed out / timeout / ETIMEDOUT）→ `timeout`
  - ENOENT / spawn 失败 → `spawn_failed`
  - 进程退出（exited / exit code / killed）→ `process_exited`
  - HTTP 401/403 → `auth_failed`
  - ECONNREFUSED / EHOSTUNREACH / fetch failed / socket → `network_error`
  - JSON 解析失败 / 无有效 JSON-RPC 响应 / -32601 等 → `protocol_error`
  - 缺 command/url → `invalid_config`
- stdout 污染检测：若 stdout 出现非 JSON 行且其后握手未成功，归 `protocol_error`，`rawDetail` 截取 stderr 前 20 行 + stdout 前 20 行非 JSON 噪声（每行截断 300 字符）。
- 成功后写 `discoveredTools`（最多存 200 个工具，name/description 截断 300 字符/inputSchemaSummary 由 schema.required 生成 `必填: a, b`）、`toolCount`、`latencyMs`（真实 Date.now 差值）、`probeStatus: "connected"`（toolCount===0 也可是 connected 但若 tools/list 抛出 → error），`lastProbedAt`。
- 探测结果通过 `updateMcpServerProbe(id, snapshot)` 持久化；注意被探测的 row 为 `enabled=0` 时仍允许探测（手动点击），快照保存；`connected` 布尔在 state 中仅 `enabled && probeStatus==="connected"`。
- `listWorkspaceServerStates` 读取持久化快照填充新字段（不发起进程）。
- `ensureWorkspaceServers`/`connectServer` 仍保留原“会话实际连接”逻辑，并在成功/失败后同步写入探测快照（真实握手结果）；但不得编造耗时。
- `probeAll(workspaceId, opts?: { concurrency?: number; timeoutMs?: number })`：并发上限默认 3，最小 1，最大 4；用信号量或分片池实现；返回 §1 `McpProbeAllResult`；停用（enabled=0）跳过并计数 skipped。
- 诊断 `diagnoseServer(server, opts?): Promise<McpDiagnosticReport>` 放 `server/mcp-diagnostics.ts`（可接受 `McpManager` 注入以便复用探测/或独立导出），检查项 ≥5：
  1. `command_path` 命令/路径存在性；
  2. `wsl_bridge`（仅 wsl 命令时检查；非 wsl 给 pass 且 detail "非 WSL 命令，跳过"）；
  3. `host_port`（http 传输或 args 中含 host:port 时检查监听；非网络型给 pass 跳过说明）；
  4. `runtime_deps`（uvx/npx/python/node 是否存在，捕获运行失败的 stderr 前 20 行）；
  5. `protocol_handshake`（实际跑一次 probe，汇总 category 与 stderr/stdout 摘要；信息来自 probe）。
  另附 `port_hint`：从 args/url 提取端口，127.0.0.1:11432 → “请先启动 Yakit 客户端并启用 MCP 服务端口 11432”；9094/9095 → x64dbg（9095 为 32 位）；8000/其他 → 通用提示。
  checks 每项含 step/status/detail/fixHint（fail 时必有 fixHint，且 fixHint 含可复制命令或操作步骤；不含本机绝对路径硬编码，用 `~`/命令名）。

## 6. 一键绑定（C）

`server/mcp-presets.ts`：为 6 个垂直能力包定义脱敏推荐 MCP 模板映射（packId → placeholders）：
- re-binary-pack: `re-mcp`(~/.local/bin/ida-pro-mcp.exe 不存在时回退命令 `ida-pro-mcp`)、`idalib-mcp`、`ghidra-reva-mcp`(~/.local/bin/mcp-reva.exe，env GHIDRA_INSTALL_DIR → `%SEC_GHIDRA_HOME%` 展开; 若未设环境变量但 `%USERPROFILE%/.local/bin/mcp-reva.exe` 存在则保留占位 `~/.local/bin/mcp-reva.exe`)、`x64dbg-mcp`(http://127.0.0.1:9094/sse)。
- pwn-pack: `pwndbg-mcp`(wsl.exe -d kali-linux -- /usr/local/bin/pwndbg-mcp；Windows 用 `wsl.exe`，非 Win 用 `wsl`)。
- web-pentest-pack: `playwright-mcp`(`npx -y @playwright/mcp@latest`，运行时探测 node/npx)、`yakit-mcp`(http://127.0.0.1:11432/sse)。
- mobile-mini-pack: `jadx-mcp`（打包为 stdio 时 jadx 通过 `npx -y`？——按现网若 jadx 二进制 PATH 不可得则条目待补；推荐至少 `jadx-mcp` 以 PATH `jadx`/`%WSL`/待补，以及回退 `re-mcp`）。**具体命令以 runtime probe 结果为准，未就绪则 pending**。
- crypto-ai-pack: `mcp-triage-server`（stdlib python 脚本，路径从 `%HANDLER_WEAPONS_DIR%` 或 `~/.handler/weapons`，不存在则 pending 提示用户填写）、`cyberchef-mcp`（builtin:// 需 Handler 运行时 → pending）。
- codec-pack: `cyberchef-mcp`（同上 builtin → pending）或按模板选择。
实现约束：
- 模板**不得**写入任何盘符绝对路径或用户名；只允许 `~/`、`%ENV%`、`$ENV`、命令名、`127.0.0.1` 回环 URL、`builtin://` 仅作说明不入库。
- `bindPackMcp(workspaceId, packId, opts?: { serverName?: string }): Promise<McpPresetBinding>`：
  - 解析模板；`expandPortablePath` 展开；
  - 若已存在同名/同 URL 的 server（`listMcpServersByWorkspace`）→ 幂等返回 created=false；
  - 否则 `insertMcpServer` 创建 enabled=1 条目，暂不判 connected（probeStatus 初始 unverified，除非运行时探测到明确不可用 → 仍 unverified 但 pending 列出原因）；
  - 运行时探测函数 `detectRuntimeAvailability()` 用 fs.existsSync + `where/which`（无副作用）判断：路径型模板可执行文件是否存在、npx/node/python/wsl 是否存在、WSL 发行版是否含目标、TCP 端口是否监听（1s 超时）。端口未开 → pending 提示“请先启动 xx 并启用端口”。
  - 返回 `binding.pending` 列出所有待补项（中文）。
- `resolvePackMcpTemplate(packId)` 与 `listAllPackMcpTemplates()` 导出供路由与测试。
- `ToolpackManager` 补 `bindRecommendedMcp(workspaceId, packId, serverName?)` 复用上面，路由只调 manager。

## 7. 前端（D）
- 徽标：`probeStatus==="connected"` 绿点 + `已连通 · {latencyMs}ms · {toolCount} 工具`；`unverified` 灰点 `待验证`；`error` 红点 `连接失败`；`degraded` 琥珀 `部分可用`。启停/重连/探测后统一刷新 store。
- 每个 MCP 行按钮：`探测`(POST probe，busy 时 LoaderCircle) 、`诊断`(POST diagnose，展开检查面板：每项 step 状态图标 CircleCheck/CircleX/CircleAlert + detail + fixHint 可复制 code block)、`工具预览`（当 discoveredTools>0 或 tools.length>0 展开抽屉/手风琴 + 搜索框 + 逐工具开关）。
- 顶栏「全部探测」（POST probe-all，展示结果计数）。
- 能力包卡片「一键绑定推荐 MCP」→ POST `/api/toolpacks/:id/bind-mcp`，成功后 toast 显示 pending 列表（若有）。
- 所有新增 lucide 图标先用 grep 校验 d.ts：已确认可用：`Wrench Stethoscope Search FolderOpen Clock CircleCheck CircleX CircleAlert TriangleAlert LoaderCircle Terminal Copy ChevronDown ChevronUp Activity Unplug ShieldCheck Bug Radar Play Zap Plug PlugZap PlugZap RefreshCw Plus Trash X Check ChevronRight ChevronUp Sparkles Server Braces Upload Boxes FolderTree Save UserRound Users`。
- 样式追加到 `client/src/styles/settings.css` 尾部，只用 token 变量（`--green --amber --danger --text-muted --border --bg-subtle` 等），保证双主题对比度。

## 8. Wave 3 集成
- `server/index.ts` 挂载 §2 四条路由，调用对应 manager 方法，返回结构严格一致。
- `tests/mcp-probe-diagnostics.test.ts`：用 `node:test`，临时目录设置 `WORKBENCH_DATA_DIR` + `SEC_ARSENAL_DIR`，动态 import server 模块（参考 tests/runtime-harness.test.ts）。fixture MCP server 为 `tests/fixtures/mcp-fixture-server.mjs`（真实 stdio JSON-RPC：normal / slow / noise / crash 四种模式由 argv 或 env 控制）。
- 新增用例 ≥ 12 条覆盖：真实 stdio 握手+工具列表+耗时+进程回收（normal 后进程退出）、timeout 分类与进程被杀、stdout 污染 protocol_error、进程崩溃 process_exited、http network_error（未监听端口）、诊断 5 类根因各自判定（至少 command_path fail / wsl skip pass / host_port fail / runtime_deps / protocol）、bind Pack MCP（portable 展开 ~ 与 %VAR% 无绝对盘符、幂等、pending）、probe-all 并发上限与 skipped。

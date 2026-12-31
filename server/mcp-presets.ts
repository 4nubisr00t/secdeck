// Recommended MCP preset templates per vertical toolpack (P0-1 §6).
//
// Templates are deliberately portable: only `~/`, `%ENV%` / `$ENV` placeholders,
// bare PATH command names, `127.0.0.1` loopback URLs and `builtin://` markers are
// allowed. No drive letters, no user names, no tokens — the host expands them at
// bind time (see server/mcp-portable.ts).

export interface McpPresetFallback {
	/** Fallback command tried when the primary command cannot be resolved. */
	command?: string;
	args?: string[];
	env?: Record<string, string>;
	/** Why the fallback exists, surfaced by the manager when it is used. */
	description?: string;
}

export interface McpPresetTemplate {
	name: string;
	transport: "stdio" | "http";
	command?: string;
	args?: string[];
	env?: Record<string, string>;
	url?: string;
	description: string;
	/** Runtime dependencies checked before the entry is considered ready. */
	requires?: string[];
	/** Loopback port the HTTP transport expects to be listening. */
	portHint?: number;
	optional?: boolean;
	/** Human readable component name used in pending hints ("请先启动 <serviceName>"). */
	serviceName?: string;
	/** Ordered alternatives used when the primary command is unresolvable. */
	fallbacks?: McpPresetFallback[];
}

const WSL_COMMAND = process.platform === "win32" ? "wsl.exe" : "wsl";

/** Ghidra install root placeholder + safe 2-core / 2GB JVM ceiling so decompile.exe never exhausts host RAM. */
const GHIDRA_ENV: Record<string, string> = {
	GHIDRA_INSTALL_DIR: "%SEC_GHIDRA_HOME%",
	JAVA_TOOL_OPTIONS: "-XX:ActiveProcessorCount=2 -Dcpu.core.override=2 -Xmx2g",
};

const RE_MCP: McpPresetTemplate = {
	name: "re-mcp",
	transport: "stdio",
	command: "~/.local/bin/ida-pro-mcp.exe",
	args: [],
	description: "mrexodia/ida-pro-mcp：桥接本地 IDA Pro，提供反编译、交叉引用、符号/类型重命名与调试控制。",
	requires: ["ida-pro-mcp"],
	fallbacks: [
		{ command: "ida-pro-mcp", description: "`~/.local/bin/ida-pro-mcp.exe` 不存在时回退到 PATH 中的 ida-pro-mcp" },
	],
};

const IDALIB_MCP: McpPresetTemplate = {
	name: "idalib-mcp",
	transport: "stdio",
	command: "~/.local/bin/idalib-mcp.exe",
	args: [],
	description: "idalib 无头分析 MCP：无需启动 IDA GUI 即可批量反编译与结构抽取。",
	requires: ["idalib-mcp"],
	optional: true,
	fallbacks: [{ command: "idalib-mcp", description: "回退到 PATH 中的 idalib-mcp" }],
};

const GHIDRA_REVA_MCP: McpPresetTemplate = {
	name: "ghidra-reva-mcp",
	transport: "stdio",
	command: "~/.local/bin/mcp-reva.exe",
	args: [],
	env: GHIDRA_ENV,
	description: "CyberKaida ReVa 无头 Ghidra MCP：反编译、XREF、调用链与脚本分析，需注入 GHIDRA_INSTALL_DIR。",
	requires: ["mcp-reva"],
	optional: true,
	fallbacks: [{ command: "mcp-reva", description: "回退到 PATH 中的 mcp-reva" }],
};

const X64DBG_MCP: McpPresetTemplate = {
	name: "x64dbg-mcp",
	transport: "http",
	url: "http://127.0.0.1:9094/sse",
	description: "duty1g/x64dbg-mcp-server 原生插件（127.0.0.1:9094 SSE，x32 为 9095）；令牌由宿主运行时读取，模板不保存。",
	portHint: 9094,
	serviceName: "x64dbg",
	optional: true,
};

const CYBERCHEF_BUILTIN: McpPresetTemplate = {
	name: "cyberchef-mcp",
	transport: "stdio",
	command: "builtin://cyberchef",
	args: [],
	description: "Handler 原生 Rust CyberChef 引擎（Magic/Bake/JWT/Hash），依赖 Handler 内置运行时，宿主无法独立启动。",
	optional: true,
};

/**
 * packId → ordered recommended templates.
 * The first entry of each list is the default target of "一键绑定推荐 MCP".
 */
export const PACK_MCP_PRESETS: Record<string, McpPresetTemplate[]> = {
	"re-binary-pack": [RE_MCP, IDALIB_MCP, GHIDRA_REVA_MCP, X64DBG_MCP],
	"pwn-pack": [
		{
			name: "pwndbg-mcp",
			transport: "stdio",
			command: WSL_COMMAND,
			args: ["-d", "kali-linux", "--", "/usr/local/bin/pwndbg-mcp", "--gdb", "gdb-multiarch"],
			description:
				"luantq0/pwndbg-mcp：PTY 驱动 WSL2 Kali 中的 gdb-multiarch+pwndbg（支持 x86/x64/ARM64/MIPS），提供 breakpoint、telescope、vmmap、heap、canary 与 cyclic 偏移实测。",
			serviceName: "WSL 发行版 kali-linux（含 pwndbg-mcp 与 gdb-multiarch）",
		},
	],
	"web-pentest-pack": [
		{
			name: "playwright-mcp",
			transport: "stdio",
			command: "npx",
			args: ["-y", "@playwright/mcp@latest"],
			description: "Microsoft Playwright MCP：无头浏览器动态渲染与 DOM/SPA 审计，运行时需要 node/npx。",
			requires: ["node", "npx"],
		},
		{
			name: "yakit-mcp",
			transport: "http",
			url: "http://127.0.0.1:11432/sse",
			description: "本地 Yakit 抓包历史、Web Fuzzer 与 Yak 脚本引擎（127.0.0.1:11432 SSE，需客户端运行）。",
			portHint: 11432,
			serviceName: "Yakit",
			optional: true,
		},
	],
	"mobile-mini-pack": [
		{
			name: "jadx-mcp",
			transport: "stdio",
			command: "jadx-mcp",
			args: [],
			description: "JADX 无头反编译 MCP：APK/DEX 反编译、AndroidManifest.xml 解析与源码检索，依赖 PATH 中的 jadx。",
			requires: ["jadx"],
			fallbacks: [{ command: "npx", args: ["-y", "jadx-mcp"], description: "PATH 中无 jadx-mcp 时改用 npx 分发" }],
		},
		{ ...RE_MCP, description: "ida-pro-mcp：对 APK 内 native .so 与 JNI 库做反编译、交叉引用与符号分析。" },
		{ ...GHIDRA_REVA_MCP, description: "ReVa 无头 Ghidra MCP：作为 native .so/JNI 反编译的备选通道。" },
	],
	"crypto-ai-pack": [
		{
			name: "mcp-triage-server",
			transport: "stdio",
			command: "python",
			args: ["%HANDLER_WEAPONS_DIR%/mcp_triage_server.py"],
			description: "密码学/AI 分诊脚本 MCP：从 %HANDLER_WEAPONS_DIR% 加载 mcp_triage_server.py，需自备脚本目录与 python。",
			requires: ["python"],
		},
		CYBERCHEF_BUILTIN,
	],
	"codec-pack": [CYBERCHEF_BUILTIN],
};

/** Recommended templates for a pack (empty array when the pack has none). */
export function getPackMcpTemplates(packId: string): McpPresetTemplate[] {
	const key = typeof packId === "string" ? packId.trim() : "";
	if (!key) return [];
	return PACK_MCP_PRESETS[key] ?? [];
}

/** One template by name; omitting the name yields the first recommendation. */
export function getPackMcpTemplate(packId: string, serverName?: string): McpPresetTemplate | undefined {
	const templates = getPackMcpTemplates(packId);
	if (templates.length === 0) return undefined;
	const wanted = typeof serverName === "string" ? serverName.trim() : "";
	if (!wanted) return templates[0];
	return templates.find((template) => template.name === wanted);
}

export function listPackMcpPresetIds(): string[] {
	return Object.keys(PACK_MCP_PRESETS);
}

export function listAllPackMcpTemplates(): Array<{ packId: string; templates: McpPresetTemplate[] }> {
	return listPackMcpPresetIds().map((packId) => ({ packId, templates: PACK_MCP_PRESETS[packId] }));
}
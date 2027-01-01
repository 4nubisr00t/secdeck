import { ignoreExpectedError } from "./ignore-expected-error.js";
// P0-1 MCP 诊断：逐层真实检查命令、WSL 桥、端口监听、运行时依赖与协议握手。
// 所有 detail 均来自运行时真实探测；源码内不得出现本机绝对盘符路径、用户名或密钥。

import {
	execFile,
	type ExecFileException,
	type ExecFileOptionsWithBufferEncoding,
} from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { type McpServerRow, updateMcpServerProbe } from "./db.js";
import type { McpManager } from "./mcp-manager.js";
import { expandPortablePath } from "./mcp-portable.js";
import type {
	McpDiagnosticCheck,
	McpDiagnosticReport,
	McpErrorCategory,
	McpErrorInfo,
	McpProbeSnapshot,
} from "./types-mcp.js";

const CHECK_TIMEOUT_MS = 5_000;
const TCP_TIMEOUT_MS = 1_500;
const MAX_DETAIL_LINES = 20;

/** 运行时依赖候选命令（命令本体即运行时）。 */
const RUNTIME_COMMANDS = new Set([
	"uvx",
	"uv",
	"npx",
	"npm",
	"node",
	"nodejs",
	"bun",
	"bunx",
	"deno",
	"python",
	"python3",
	"py",
	"java",
	"javaw",
	"dotnet",
	"ruby",
	"perl",
	"php",
	"go",
	"docker",
	"wsl",
	"powershell",
	"pwsh",
	"ghidra",
	"ghidrarun",
]);

const PROTOCOL_FIX_HINTS: Record<McpErrorCategory, string> = {
	spawn_failed: "确认命令已安装并在 PATH 中（Windows: where <命令>；POSIX: which <命令>），必要时用绝对路径或先手动执行一次。",
	protocol_error: "该进程 stdout 被日志污染或并非 MCP 服务；检查启动参数后手动运行一次，观察 stderr 输出。",
	timeout: "握手超时（默认 10s）；服务可能尚未就绪，请查看诊断详情中的 stderr 片段，或稍后重试。",
	auth_failed: "HTTP 401/403：若该服务支持 MCP OAuth 2.1，请直接点击「OAuth 授权」完成浏览器登录；或检查 headers_json 中的 Authorization/API Key。",
	network_error: "检查 host:port 是否监听（Windows: netstat -ano | findstr :<PORT>）以及防火墙设置后重试。",
	process_exited: "服务启动即退出；按诊断详情里的 stderr 前 20 行定位（依赖缺失、参数错误或端口占用）。",
	invalid_config: "配置缺少 command/url；请在 MCP 设置中补全后重试。",
	unknown: "查看诊断详情中的 stderr/stdout 摘要，并结合服务端日志进一步定位。",
};

interface CommandResult {
	ok: boolean;
	stdout: string;
	stderr: string;
	code: number | string | null;
}

function firstLines(text: string, limit = MAX_DETAIL_LINES): string[] {
	return String(text || "")
		.replace(/\u0000/g, "")
		.split(/\r?\n/)
		.map((line) => line.trim())
		.filter(Boolean)
		.slice(0, limit);
}

function decodeNativeOutput(buffer: Buffer): string {
	if (!buffer || buffer.length === 0) return "";
	let zeros = 0;
	for (let i = 0; i < buffer.length; i += 1) {
		if (buffer[i] === 0) zeros += 1;
	}
	// wsl.exe 等原生工具输出 UTF-16LE，在 utf8 下会夹带大量 NUL
	if (zeros > buffer.length / 4) return buffer.toString("utf16le");
	return buffer.toString("utf8");
}

function runCommandRaw(file: string, args: string[], timeoutMs = CHECK_TIMEOUT_MS): Promise<CommandResult> {
	return new Promise<CommandResult>((resolve) => {
		const options: ExecFileOptionsWithBufferEncoding = {
			timeout: timeoutMs,
			windowsHide: true,
			maxBuffer: 4 * 1024 * 1024,
			encoding: "buffer",
		};
		execFile(
			file,
			args,
			options,
			(err: ExecFileException | null, stdout, stderr) => {
				const outText = decodeNativeOutput(Buffer.isBuffer(stdout) ? stdout : Buffer.from(String(stdout ?? "")));
				const errText = decodeNativeOutput(Buffer.isBuffer(stderr) ? stderr : Buffer.from(String(stderr ?? "")));
				resolve({
					ok: !err,
					stdout: outText,
					stderr: errText,
					code: err ? ((err.code as number | string | undefined) ?? null) : 0,
				});
			},
		);
	});
}

interface WhichResult {
	found: boolean;
	resolved: string | null;
	stderrLines: string[];
}

async function whichCommand(name: string): Promise<WhichResult> {
	const isWin = process.platform === "win32";
	const result = await runCommandRaw(isWin ? "where.exe" : "which", [name], CHECK_TIMEOUT_MS);
	const resolved = result.ok ? (firstLines(result.stdout, 1)[0] ?? null) : null;
	// where.exe 在中文 Windows 上按 OEM 代码页输出 stderr，utf8 解码会出现替换符：此时不展示原文
	const stderrLines = result.ok
		? []
		: firstLines(`${result.stderr}\n${result.stdout}`).filter((line) => !line.includes("\uFFFD"));
	return {
		found: result.ok && Boolean(resolved),
		resolved,
		stderrLines,
	};
}

/** 命令名归一化：去目录与常见脚本后缀。 */
function commandBaseName(command: string): string {
	const raw = String(command || "").trim();
	const name = raw.split(/[\\/]/).pop() || raw;
	return name.replace(/\.(exe|cmd|bat|com|sh|ps1)$/i, "").toLowerCase();
}

function looksLikePath(value: string): boolean {
	const text = String(value || "").trim();
	return /[\\/]/.test(text) || /^[A-Za-z]:/.test(text) || text.startsWith("~");
}

/** 参数里的“本机文件路径”判定：排除包名（@scope/pkg）、选项与 POSIX 绝对路径（可能属于 WSL/容器内部）。 */
function looksLikeHostFilePathArg(value: string): boolean {
	const text = String(value || "").trim();
	if (!text || text.startsWith("-") || text.startsWith("@")) return false;
	if (/^[A-Za-z]:[\\/]/.test(text)) return true;
	if (text.startsWith("\\\\")) return true;
	if (text === "~" || text.startsWith("~/") || text.startsWith("~\\")) return true;
	if (/^\.\.?[\\/]/.test(text)) return true;
	if (text.startsWith("/")) return false;
	return text.includes("\\");
}

/** 找出未展开的环境变量占位（%VAR% / $VAR / ${VAR}）。 */
function findUnresolvedPlaceholder(value: string): string | null {
	const text = String(value || "");
	const percent = /%([A-Za-z_][A-Za-z0-9_]*)%/.exec(text);
	if (percent) return percent[0];
	const brace = /\$\{([A-Za-z_][A-Za-z0-9_]*)\}/.exec(text);
	if (brace) return brace[0];
	const dollar = /\$([A-Za-z_][A-Za-z0-9_]*)/.exec(text);
	if (dollar) return dollar[0];
	return null;
}

function commandFixHint(name: string): string {
	const lower = name.toLowerCase();
	if (lower === "npx" || lower === "npm") {
		return "安装 Node.js（含 npm/npx），例如 winget install OpenJS.NodeJS.LTS；确认 npm 全局 bin 目录在 PATH 中。";
	}
	if (lower === "uvx" || lower === "uv") {
		return "安装 uv 工具链：pip install uv 或 winget install astral-sh.uv；确认 uv/uvx 在 PATH 中。";
	}
	if (lower === "python" || lower === "python3" || lower === "py") {
		return "安装 Python 3 并勾选 Add to PATH，或用启动器 py -3 对应的 python.exe 所在目录加入 PATH。";
	}
	if (lower === "node" || lower === "nodejs") return "安装 Node.js LTS 并加入 PATH（node --version 应可用）。";
	if (lower === "java" || lower === "javaw") {
		return "安装 JDK（例如 winget install EclipseAdoptium.Temurin.21.JDK），并把其 bin 目录加入 PATH。";
	}
	if (lower === "wsl") return "以管理员身份运行 wsl --install 安装 WSL 与发行版，然后执行 wsl --list --verbose 确认。";
	if (lower === "docker") return "启动 Docker Desktop，确认 docker 命令在 PATH 中可用。";
	if (lower === "bun" || lower === "bunx") return "安装 Bun（winget install Oven-sh.Bun）并加入 PATH。";
	return `安装 ${name} 并将其所在目录加入 PATH（Windows: set PATH=%PATH%;<安装目录>；PowerShell: $env:PATH = "$env:PATH;<安装目录>"）。`;
}

async function safeCheck(step: string, fn: () => Promise<McpDiagnosticCheck>): Promise<McpDiagnosticCheck> {
	try {
		return await fn();
	} catch (err) {
		return {
			step,
			status: "fail",
			detail: `检查执行异常：${err instanceof Error ? err.message : String(err)}`,
			fixHint: "查看服务端日志后重试该诊断。",
		};
	}
}

function tcpReachable(host: string, port: number, timeoutMs = TCP_TIMEOUT_MS): Promise<boolean> {
	return new Promise<boolean>((resolve) => {
		let settled = false;
		let socket: net.Socket;
		const finish = (reachable: boolean) => {
			if (settled) return;
			settled = true;
			try {
				socket.destroy();
			} catch (err) {
				ignoreExpectedError("mcp-diagnostics: destroying settled probe socket", err);
			}
			resolve(reachable);
		};
		try {
			socket = net.connect({ host, port });
		} catch {
			resolve(false);
			return;
		}
		socket.setTimeout(Math.max(200, timeoutMs), () => finish(false));
		socket.once("connect", () => finish(true));
		socket.once("error", () => finish(false));
		socket.once("close", () => finish(false));
	});
}

function portHint(port: number): string {
	if (port === 11432) return "请先启动 Yakit 客户端并启用 MCP 服务端口 11432。";
	if (port === 9094) return "请先启动 x64dbg 并启用 MCP 插件（端口 9094，32 位为 9095）。";
	if (port === 9095) return "请先启动 x64dbg（32 位）并启用 MCP 插件（端口 9095，64 位为 9094）。";
	if (port === 8080) return "请先启动本地代理（端口 8080）。";
	return `请先启动该端口（${port}）对应的本地服务。`;
}

function extractHostPort(parts: string[]): { host: string | null; port: number | null } {
	const text = parts.join(" ");
	const hostPort = /((?:\[[0-9a-fA-F:]+\])|localhost|127\.0\.0\.1|0\.0\.0\.0|(?:\d{1,3}\.){3}\d{1,3}):(\d{1,5})/.exec(
		text,
	);
	if (hostPort) {
		return { host: hostPort[1].replace(/^\[|\]$/g, ""), port: Number(hostPort[2]) };
	}
	const flag = /(?:^|\s)(?:-p|--port|-P)[\s=]+(\d{1,5})(?=\s|$)/.exec(text);
	if (flag) return { host: null, port: Number(flag[1]) };
	return { host: null, port: null };
}

function parseArgs(raw: string | undefined): string[] {
	try {
		const parsed = JSON.parse(raw || "[]");
		return Array.isArray(parsed) ? parsed.map((item) => String(item)) : [];
	} catch {
		return [];
	}
}

function quoteSh(value: string): string {
	return `'${String(value).replace(/'/g, "'\\''")}'`;
}

// ── 检查 1：command_path ──

async function checkCommandPath(server: McpServerRow): Promise<McpDiagnosticCheck> {
	if (server.transport === "http") {
		return { step: "command_path", status: "pass", detail: "HTTP 传输无需命令。" };
	}
	const raw = String(server.command ?? "").trim();
	if (!raw) {
		return {
			step: "command_path",
			status: "fail",
			detail: "stdio 服务未配置 command。",
			fixHint: "在 MCP 设置中填写 command，例如 npx 或已安装的二进制命令名。",
		};
	}
	if (/^builtin:\/\//i.test(raw)) {
		return {
			step: "command_path",
			status: "fail",
			detail: `command 为内置命令 ${raw}，宿主进程无法启动。`,
			fixHint: "内置运行时由 SecDeck Handler 提供，宿主无法拉起；请在设置中改为真实可执行命令（例如 npx <包名> 或已安装的二进制），或改由 Handler 运行该 MCP。",
		};
	}

	const expanded = expandPortablePath(raw, process.env);
	const base = commandBaseName(expanded);

	if (looksLikePath(expanded)) {
		const unresolved = findUnresolvedPlaceholder(expanded);
		if (!fs.existsSync(expanded)) {
			return {
				step: "command_path",
				status: "fail",
				detail: `命令路径不存在：${expanded}`,
				fixHint: unresolved
					? `环境变量 ${unresolved} 未设置：请先设置该环境变量指向实际目录，或把 command 改为 PATH 中的命令名。`
					: "确认该文件确实存在；也可把 command 改为 PATH 中的命令名，避免写死安装位置。",
			};
		}
		try {
			if (fs.statSync(expanded).isDirectory()) {
				return {
					step: "command_path",
					status: "fail",
					detail: `命令路径指向目录：${expanded}`,
					fixHint: "command 需要指向可执行文件本身，而不是其所在目录。",
				};
			}
		} catch (err) {
			ignoreExpectedError("mcp-diagnostics: stat failed, treat command as missing", err);
		}
		if (process.platform !== "win32") {
			try {
				fs.accessSync(expanded, fs.constants.X_OK);
			} catch {
				return {
					step: "command_path",
					status: "fail",
					detail: `文件存在但不可执行：${expanded}`,
					fixHint: "为脚本添加可执行权限：chmod +x <脚本路径>。",
				};
			}
		}
		return { step: "command_path", status: "pass", detail: `命令路径存在：${expanded}` };
	}

	const which = await whichCommand(base || expanded);
	if (!which.found) {
		return {
			step: "command_path",
			status: "fail",
			detail: `命令 ${base || expanded} 不在 PATH 中${which.stderrLines.length > 0 ? `：${which.stderrLines[0]}` : ""}`,
			fixHint: commandFixHint(base || expanded),
		};
	}
	return {
		step: "command_path",
		status: "pass",
		detail: `命令已解析：${which.resolved ?? base}`,
	};
}

// ── 检查 2：wsl_bridge ──

function parseWslDistros(text: string): string[] {
	const names: string[] = [];
	for (const rawLine of String(text || "").replace(/\u0000/g, "").split(/\r?\n/)) {
		const line = rawLine.replace(/\*/g, " ").trim();
		if (!line) continue;
		if (/^name\s+state/i.test(line)) continue;
		const name = line.split(/\s+/)[0];
		if (!name || /^name$/i.test(name)) continue;
		names.push(name);
	}
	return names;
}

async function listWslDistros(wslExe: string): Promise<{ distros: string[]; stderrLines: string[] }> {
	const quiet = await runCommandRaw(wslExe, ["-l", "-q"], CHECK_TIMEOUT_MS);
	let distros = quiet.ok ? parseWslDistros(quiet.stdout) : [];
	if (distros.length > 0) return { distros, stderrLines: [] };
	const verbose = await runCommandRaw(wslExe, ["-l", "-v"], CHECK_TIMEOUT_MS);
	distros = verbose.ok ? parseWslDistros(verbose.stdout) : [];
	const stderrLines = firstLines(`${quiet.stderr}\n${verbose.stderr}\n${quiet.stdout}`);
	return { distros, stderrLines };
}

async function checkWslBridge(server: McpServerRow, expanded: string): Promise<McpDiagnosticCheck> {
	if (server.transport === "http") {
		return { step: "wsl_bridge", status: "pass", detail: "HTTP 传输非 WSL 命令，跳过。" };
	}
	const base = commandBaseName(expanded);
	if (base !== "wsl") {
		return { step: "wsl_bridge", status: "pass", detail: "非 WSL 命令，跳过。" };
	}

	const wslExe = process.platform === "win32" ? "wsl.exe" : "wsl";
	const args = parseArgs(server.args_json);

	let distro = "";
	const distroIndex = args.findIndex((item) => item === "-d" || item === "--distribution");
	if (distroIndex >= 0 && args[distroIndex + 1]) distro = args[distroIndex + 1].trim();
	if (!distro) {
		const inline = args.find((item) => /^(?:-d|--distribution)=/i.test(item));
		if (inline) distro = inline.split("=").slice(1).join("=").trim();
	}

	const listing = await listWslDistros(wslExe);
	if (listing.distros.length === 0) {
		return {
			step: "wsl_bridge",
			status: "fail",
			detail: `无法列出 WSL 发行版${listing.stderrLines.length > 0 ? `：${listing.stderrLines[0]}` : "（wsl 未安装或未启用）"}`,
			fixHint: "以管理员身份运行 wsl --install 安装 WSL，然后用 wsl --list --verbose 确认发行版存在。",
		};
	}

	const distroName = distro || listing.distros[0];
	const listed = listing.distros.some((name) => name.toLowerCase() === distroName.toLowerCase());
	if (!listed) {
		return {
			step: "wsl_bridge",
			status: "fail",
			detail: `发行版 ${distroName} 不在 WSL 列表中（已安装：${listing.distros.join(", ")}）。`,
			fixHint: `安装该发行版：wsl --install -d ${distroName}；随后 wsl --list --verbose 复核。`,
		};
	}

	const bridgeIndex = args.findIndex((item) => item === "--");
	const inner = bridgeIndex >= 0 ? (args[bridgeIndex + 1] ?? "").trim() : "";
	if (!inner) {
		return {
			step: "wsl_bridge",
			status: "pass",
			detail: `WSL 发行版 ${distroName} 已就绪（未在 -- 之后指定内部命令，跳过内部可达性检查）。`,
		};
	}

	const probe = await runCommandRaw(wslExe, ["-d", distroName, "--", "sh", "-lc", `command -v ${quoteSh(inner)}`], CHECK_TIMEOUT_MS);
	if (probe.ok && firstLines(probe.stdout, 1).length > 0) {
		return {
			step: "wsl_bridge",
			status: "pass",
			detail: `WSL 发行版 ${distroName} 内可解析 ${inner}：${firstLines(probe.stdout, 1)[0]}`,
		};
	}
	const errLine = firstLines(`${probe.stderr}\n${probe.stdout}`, 1)[0] ?? "命令不存在";
	const innerBase = path.posix.basename(inner) || inner;
	return {
		step: "wsl_bridge",
		status: "fail",
		detail: `WSL 发行版 ${distroName} 内无法解析 ${inner}：${errLine}`,
		fixHint: `在 ${distroName} 内安装该命令，例如 wsl -d ${distroName} -- sudo apt-get install -y ${innerBase}；或改用已安装路径。`,
	};
}

// ── 检查 3：host_port ──

async function checkHostPort(server: McpServerRow): Promise<McpDiagnosticCheck> {
	if (server.transport === "http") {
		const rawUrl = String(server.url ?? "").trim();
		if (!rawUrl) {
			return {
				step: "host_port",
				status: "fail",
				detail: "HTTP 服务未配置 url。",
				fixHint: "在 MCP 设置中填写 url，例如 http://127.0.0.1:PORT/sse。",
			};
		}
		let parsed: URL;
		try {
			parsed = new URL(rawUrl);
		} catch {
			return {
				step: "host_port",
				status: "fail",
				detail: `url 无法解析：${rawUrl}`,
				fixHint: "url 需要绝对地址，例如 http://127.0.0.1:PORT/sse。",
			};
		}
		const port = parsed.port ? Number(parsed.port) : parsed.protocol === "https:" ? 443 : 80;
		const host = parsed.hostname;
		const reachable = await tcpReachable(host, port);
		if (!reachable) {
			return {
				step: "host_port",
				status: "fail",
				detail: `${host}:${port} 未监听（TCP 连接失败）。`,
				fixHint: portHint(port),
			};
		}
		return { step: "host_port", status: "pass", detail: `${host}:${port} 已监听。` };
	}

	const args = parseArgs(server.args_json);
	const target = extractHostPort(args);
	const port = target.port;
	if (!port) {
		return { step: "host_port", status: "pass", detail: "stdio 传输无需端口监听。" };
	}

	const host = target.host ?? "127.0.0.1";
	const reachable = await tcpReachable(host, port);
	if (reachable) {
		return {
			step: "host_port",
			status: "pass",
			detail: `stdio 服务的依赖端口 ${host}:${port} 已监听。`,
		};
	}
	if (!target.host) {
		return {
			step: "host_port",
			status: "warn",
			detail: `从参数中解析到端口 ${port}，但未能确定主机，按 127.0.0.1 探测未监听。`,
			fixHint: `${portHint(port)}若该端口由其他主机提供，请忽略本条提示。`,
		};
	}
	return {
		step: "host_port",
		status: "fail",
		detail: `stdio 服务依赖的 ${host}:${port} 未监听。`,
		fixHint: portHint(port),
	};
}

// ── 检查 4：runtime_deps ──

interface RuntimeCandidate {
	name: string;
	role: string;
}

function collectRuntimeCandidates(command: string, args: string[]): RuntimeCandidate[] {
	const out: RuntimeCandidate[] = [];
	const push = (name: string, role: string) => {
		const trimmed = String(name || "").trim();
		if (!trimmed) return;
		if (out.some((item) => item.name.toLowerCase() === trimmed.toLowerCase())) return;
		out.push({ name: trimmed, role });
	};

	const base = commandBaseName(command);
	if (RUNTIME_COMMANDS.has(base)) push(base, "命令本体");
	if (base === "npx" || base === "bunx") push("node", "npx/bunx 的 Node.js 运行时");
	if (base === "uvx") push("uv", "uvx 所属的 uv 工具链");

	for (const arg of args) {
		const text = String(arg ?? "").trim();
		if (!text || text.startsWith("-")) continue;
		const lower = text.toLowerCase();
		if (lower.endsWith(".py") && base !== "python" && base !== "python3" && base !== "py") {
			push(base === "py" ? "py" : "python", "Python 脚本运行时");
		}
		if (/\.(mjs|cjs|js|mts|ts)$/.test(lower) && base !== "node") push("node", "Node.js 脚本运行时");
		if (lower.endsWith(".jar") && base !== "java") push("java", "Java 运行时");
		if (lower.endsWith(".ps1") && base !== "powershell" && base !== "pwsh") {
			push(process.platform === "win32" ? "powershell" : "pwsh", "PowerShell 运行时");
		}
	}
	return out;
}

async function checkRuntimeDeps(server: McpServerRow, expanded: string): Promise<McpDiagnosticCheck> {
	if (server.transport === "http") {
		return { step: "runtime_deps", status: "pass", detail: "HTTP 传输无本地运行时依赖。" };
	}

	const args = parseArgs(server.args_json);
	const base = commandBaseName(expanded);
	const candidates = collectRuntimeCandidates(expanded, args);
	const resolved: string[] = [];
	const missing: RuntimeCandidate[] = [];

	for (const candidate of candidates) {
		const which = await whichCommand(candidate.name);
		if (which.found) resolved.push(`${candidate.name} → ${which.resolved ?? "PATH 中"}`);
		else missing.push(candidate);
	}

	// 参数里的本机路径（WSL 内部路径无法从宿主检查，交由 wsl_bridge）
	const missingPaths: string[] = [];
	if (base !== "wsl") {
		for (const arg of args) {
			const text = String(arg ?? "").trim();
			if (!looksLikeHostFilePathArg(text)) continue;
			const target = expandPortablePath(text, process.env);
			if (!fs.existsSync(target)) missingPaths.push(target);
		}
	}

	if (missing.length === 0 && missingPaths.length === 0) {
		return {
			step: "runtime_deps",
			status: "pass",
			detail:
				resolved.length > 0
					? `运行时依赖均已解析：${resolved.join("；")}`
					: "未检测到额外的本地运行时依赖。",
		};
	}

	const parts: string[] = [];
	const hints: string[] = [];
	if (missing.length > 0) {
		parts.push(`缺少运行时：${missing.map((item) => `${item.name}（${item.role}）`).join("、")}`);
		for (const item of missing) hints.push(commandFixHint(item.name));
	}
	if (missingPaths.length > 0) {
		parts.push(`参数引用的脚本/可执行文件不存在：${missingPaths.join("、")}`);
		hints.push("确认脚本路径正确；环境变量未设置时先设置对应环境变量，避免写死本机安装位置。");
	}
	if (resolved.length > 0) parts.push(`已解析：${resolved.join("；")}`);

	return {
		step: "runtime_deps",
		status: "fail",
		detail: parts.join("；"),
		fixHint: [...new Set(hints)].join(" "),
	};
}

// ── 检查 5：protocol_handshake ──

function summarizeError(error: McpErrorInfo): string {
	const rawLines = firstLines(error.rawDetail ?? "", 5);
	const head = `[${error.category}] ${error.message}`;
	return rawLines.length > 0 ? `${head}\n${rawLines.join("\n")}` : head;
}

function checkProtocolHandshake(snapshot: McpProbeSnapshot | null, failure: string | null): McpDiagnosticCheck {
	if (!snapshot) {
		return {
			step: "protocol_handshake",
			status: "fail",
			detail: failure ?? "未能取得探测结果。",
			fixHint: "检查服务配置后重试诊断；如仍失败，查看服务端日志。",
		};
	}
	if (snapshot.probeStatus === "connected" && !snapshot.lastError) {
		return {
			step: "protocol_handshake",
			status: "pass",
			detail: `真实握手成功：${snapshot.toolCount} 个工具，耗时 ${snapshot.latencyMs ?? 0}ms。`,
		};
	}
	const error = snapshot.lastError;
	if (!error) {
		return {
			step: "protocol_handshake",
			status: "warn",
			detail: `探测状态为 ${snapshot.probeStatus}，但未记录错误信息。`,
			fixHint: "重新执行一次探测以刷新诊断信息。",
		};
	}
	return {
		step: "protocol_handshake",
		status: "fail",
		detail: summarizeError(error),
		fixHint: PROTOCOL_FIX_HINTS[error.category] ?? PROTOCOL_FIX_HINTS.unknown,
	};
}

/** 把诊断期间的探测快照写回 db（失败静默，不影响诊断结果）。 */
function persistProbeSnapshot(serverId: string, snapshot: McpProbeSnapshot): void {
	try {
		updateMcpServerProbe(serverId, {
			probeStatus: snapshot.probeStatus,
			lastProbedAt: snapshot.lastProbedAt,
			latencyMs: snapshot.latencyMs,
			discoveredToolsJson: JSON.stringify(snapshot.discoveredTools ?? []),
			lastErrorJson: snapshot.lastError ? JSON.stringify(snapshot.lastError) : "{}",
		});
	} catch (err) {
		console.warn("[mcp-diagnostics] failed to persist probe snapshot", err instanceof Error ? err.message : String(err));
	}
}

export interface DiagnoseOptions {
	cwd?: string;
	/** 复用调用方已有的探测快照，避免重复拉起进程 */
	probe?: McpProbeSnapshot | null;
	timeoutMs?: number;
	/** 默认 true：诊断会刷新持久化快照 */
	persist?: boolean;
	/** 复用调用方的 McpManager（无则内部实例化） */
	manager?: McpManager;
}

export async function diagnoseMcpManager(
	manager: McpManager,
	server: McpServerRow,
	opts: DiagnoseOptions = {},
): Promise<McpDiagnosticReport> {
	const expanded =
		server.transport === "stdio" && server.command ? expandPortablePath(String(server.command).trim(), process.env) : "";

	const checks: McpDiagnosticCheck[] = [];
	checks.push(await safeCheck("command_path", () => checkCommandPath(server)));
	checks.push(await safeCheck("wsl_bridge", () => checkWslBridge(server, expanded || String(server.command ?? ""))));
	checks.push(await safeCheck("host_port", () => checkHostPort(server)));
	checks.push(await safeCheck("runtime_deps", () => checkRuntimeDeps(server, expanded || String(server.command ?? ""))));

	let snapshot: McpProbeSnapshot | null = opts.probe ?? null;
	let probeFailure: string | null = null;
	if (!snapshot) {
		try {
			const defaultTimeout = server.transport === "stdio" ? 30_000 : 15_000;
			const result = await manager.probeServer(server, {
				cwd: opts.cwd,
				timeoutMs: opts.timeoutMs ?? defaultTimeout,
			});
			snapshot = result.snapshot;
		} catch (err) {
			probeFailure = `探测执行异常：${err instanceof Error ? err.message : String(err)}`;
		}
	}
	if (snapshot && opts.persist !== false) persistProbeSnapshot(server.id, snapshot);
	checks.push(checkProtocolHandshake(snapshot, probeFailure));

	const failCount = checks.filter((check) => check.status === "fail").length;
	const warnCount = checks.filter((check) => check.status === "warn").length;
	const ok = failCount === 0;
	const summary = ok
		? warnCount > 0
			? `全部通过（${warnCount} 项提示）`
			: "全部通过"
		: `${failCount} 项失败${warnCount > 0 ? `、${warnCount} 项提示` : ""}`;

	return {
		serverId: server.id,
		serverName: server.name,
		transport: server.transport,
		checkedAt: new Date().toISOString(),
		summary,
		ok,
		checks,
	};
}

export async function diagnoseServer(
	server: McpServerRow,
	opts: DiagnoseOptions = {},
): Promise<McpDiagnosticReport> {
	let manager = opts.manager;
	if (!manager) {
		const module = await import("./mcp-manager.js");
		manager = new module.McpManager();
	}
	return diagnoseMcpManager(manager, server, opts);
}

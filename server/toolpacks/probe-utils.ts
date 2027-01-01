// Probe helpers for toolpack readiness: binary lookup, TCP/HTTP reachability,
// loopback target parsing and real WSL bridge checks. Leaf module: it only
// depends on config + mcp-portable and never on toolpack-manager.ts.
import { execFile } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { getArsenalPaths } from "../config.js";
import { expandPortablePath } from "../mcp-portable.js";

export interface ToolpackProbeItem {
	label: string;
	available: boolean;
	detail: string;
}

export interface ToolpackProbeSpec {
	label?: string;
	type: string;
	target?: string;
	args?: string[];
	host?: string;
	port?: number;
	url?: string;
	path?: string;
	timeoutMs?: number;
}

const cliProbeCache = new Map<string, { checkedAt: number; available: boolean; detail: string }>();
const CLI_CACHE_TTL_MS = 15_000;

export function asTrimmedString(value: unknown): string | undefined {
	if (typeof value !== "string") return undefined;
	const trimmed = value.trim();
	return trimmed || undefined;
}

export function asRecord(value: unknown): Record<string, unknown> | undefined {
	if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
	return value as Record<string, unknown>;
}

function interpolateConfigString(value: string, cfg: Record<string, unknown>): string {
	return value.replace(/(?:\{\{|\$\{)\s*config\.([A-Za-z0-9_.-]+)\s*(?:\}\}|\})/g, (_match, key: string) => {
		let cur: unknown = cfg;
		for (const part of key.split(".")) {
			const rec = asRecord(cur);
			if (!rec) return "";
			cur = rec[part];
		}
		if (cur === undefined || cur === null) return "";
		return String(cur);
	});
}

export function expandHomePath(value: string): string {
	// Delegates to the shared portable expander so `~`, `%VAR%`, `$VAR`, `${VAR}`
	// (e.g. `%SEC_CODEC_DIR%` in pack manifests) resolve consistently with the
	// MCP preset binding path.
	return expandPortablePath(value);
}

export async function executeProbeSpec(
	spec: ToolpackProbeSpec,
	packDir: string | undefined,
	cfg: Record<string, unknown>,
): Promise<ToolpackProbeItem> {
	const baseDir = packDir || getArsenalPaths().root;
	if (spec.type === "cli") {
		const rawCommand = spec.target ? expandHomePath(interpolateConfigString(spec.target, cfg).trim()) : "";
		if (!rawCommand) {
			return { label: spec.label || "CLI 探针", available: false, detail: "未声明命令" };
		}
		let cmd = rawCommand;
		let args = (spec.args ?? []).map((a) => expandHomePath(interpolateConfigString(a, cfg)));
		if (args.length === 0 && /\s/.test(rawCommand)) {
			const parts = rawCommand.split(/\s+/);
			cmd = parts[0];
			args = parts.slice(1);
		}
		const result = await probeBinary(cmd, args);
		return { label: spec.label || cmd, available: result.available, detail: result.detail };
	}
	if (spec.type === "path") {
		const rawPath = spec.path ? expandHomePath(interpolateConfigString(spec.path, cfg).trim()) : "";
		const label = spec.label || (rawPath ? path.basename(rawPath) : "路径探针");
		if (!rawPath) {
			return { label, available: false, detail: "未声明路径" };
		}
		let resolved = path.isAbsolute(rawPath) ? path.resolve(rawPath) : path.resolve(baseDir, rawPath);
		if (!fs.existsSync(resolved) && !path.isAbsolute(rawPath)) {
			const fromRoot = path.resolve(getArsenalPaths().root, rawPath);
			if (fs.existsSync(fromRoot)) resolved = fromRoot;
		}
		const exists = fs.existsSync(resolved);
		return { label, available: exists, detail: exists ? resolved : `未找到路径: ${resolved}` };
	}
	if (spec.type === "tcp") {
		const host = spec.host ? interpolateConfigString(spec.host, cfg).trim() : "127.0.0.1";
		const port = spec.port;
		const label = spec.label || (port !== undefined ? `${host}:${port}` : host);
		if (port === undefined || !Number.isFinite(port) || port <= 0) {
			return { label, available: false, detail: "未声明有效 TCP 端口" };
		}
		const ok = await probeTcpHostPort(host, port, spec.timeoutMs ?? 350);
		return {
			label,
			available: ok,
			detail: ok ? `${host}:${port} 端口可达` : `${host}:${port} 未监听`,
		};
	}
	if (spec.type === "http") {
		const url = spec.url ? interpolateConfigString(spec.url, cfg).trim() : "";
		const label = spec.label || url || "HTTP 探针";
		if (!url) {
			return { label, available: false, detail: "未声明 URL" };
		}
		const result = await probeHttpEndpoint(url, spec.timeoutMs ?? 400);
		return { label, available: result.reachable, detail: result.detail };
	}
	return {
		label: spec.label || spec.type || "探针",
		available: false,
		detail: `不支持的探针类型: ${spec.type}`,
	};
}

export async function probeBinary(cmd: string, args: string[]): Promise<{ available: boolean; detail: string }> {
	const key = `${cmd}:${args.join(" ")}`;
	const cached = cliProbeCache.get(key);
	if (cached && Date.now() - cached.checkedAt < CLI_CACHE_TTL_MS) {
		return { available: cached.available, detail: cached.detail };
	}

	const result = await new Promise<{ available: boolean; detail: string }>((resolve) => {
		const finder = process.platform === "win32" ? "where.exe" : "which";
		execFile(finder, [cmd], { timeout: 450, windowsHide: true }, (err, stdout) => {
			if (err || !stdout.trim()) {
				resolve({ available: false, detail: `未在 PATH 中找到 ${cmd}` });
				return;
			}
			const firstLine = stdout.trim().split(/\r?\n/)[0]?.trim() || cmd;
			resolve({ available: true, detail: firstLine });
		});
	});
	cliProbeCache.set(key, { checkedAt: Date.now(), ...result });
	return result;
}

/** Destroying an already-closed probe socket is an expected, idempotent race. */
function ignoreExpectedError(_error: unknown): void {
	// Intentionally silent: probe teardown must never reject the readiness result.
}

export async function probeTcpHostPort(host: string, port: number, timeoutMs = 350): Promise<boolean> {
	return new Promise((resolve) => {
		const socket = new net.Socket();
		let settled = false;
		const finish = (ok: boolean) => {
			if (settled) return;
			settled = true;
			try {
				socket.destroy();
			} catch (err) {
				ignoreExpectedError(err);
			}
			resolve(ok);
		};
		socket.setTimeout(timeoutMs);
		socket.once("connect", () => finish(true));
		socket.once("timeout", () => finish(false));
		socket.once("error", () => finish(false));
		try {
			socket.connect(port, host);
		} catch {
			finish(false);
		}
	});
}

export async function probeHttpEndpoint(endpointUrl: string, timeoutMs = 400): Promise<{ reachable: boolean; detail: string }> {
	let parsed: URL;
	try {
		parsed = new URL(endpointUrl);
	} catch {
		return { reachable: false, detail: "无效 URL" };
	}
	const port = parsed.port ? Number(parsed.port) : parsed.protocol === "https:" ? 443 : 80;
	const tcpOk = await probeTcpHostPort(parsed.hostname, port, timeoutMs);
	if (!tcpOk) {
		return { reachable: false, detail: `${parsed.hostname}:${port} 未监听` };
	}
	return { reachable: true, detail: `${parsed.hostname}:${port} 端口可达` };
}

interface CommandCaptureResult {
	ok: boolean;
	stdout: string;
	stderr: string;
}

/** Runs a real command and captures output; never throws. */
function runCommandCapture(file: string, args: string[], timeoutMs: number): Promise<CommandCaptureResult> {
	return new Promise((resolve) => {
		execFile(file, args, { timeout: timeoutMs, windowsHide: true }, (err, stdout, stderr) => {
			const out = typeof stdout === "string" ? stdout : String(stdout ?? "");
			const errOut = typeof stderr === "string" ? stderr : String(stderr ?? "");
			resolve({ ok: !err, stdout: out, stderr: errOut });
		});
	});
}

function firstNonEmptyLine(raw: string): string {
	for (const line of raw.split(/\r?\n/)) {
		const clean = line.replace(/\uFEFF/g, "").replace(/\0/g, "").trim();
		if (clean) return clean;
	}
	return "";
}

export function commandBasename(command: string): string {
	const normalized = command.replace(/\\/g, "/").trim().toLowerCase();
	const base = normalized.slice(normalized.lastIndexOf("/") + 1);
	return base.replace(/\.(exe|cmd|bat|com)$/i, "");
}

export function isWslCommand(command: string): boolean {
	return commandBasename(command) === "wsl";
}

function wslArgsDistro(args: string[] | undefined): string | undefined {
	if (!args) return undefined;
	for (let i = 0; i < args.length; i += 1) {
		const arg = args[i];
		if (arg === "-d" || arg === "--distribution") {
			const value = args[i + 1];
			if (typeof value === "string" && value.trim()) return value.trim();
			continue;
		}
		const inline = arg.match(/^--distribution=(.+)$/);
		if (inline?.[1]?.trim()) return inline[1].trim();
	}
	return undefined;
}

function wslInnerCommand(args: string[] | undefined): string | undefined {
	if (!args) return undefined;
	const sep = args.indexOf("--");
	if (sep < 0 || sep + 1 >= args.length) return undefined;
	const inner = args[sep + 1];
	return typeof inner === "string" && inner.trim() ? inner.trim() : undefined;
}

/** Real WSL bridge checks: distro list plus presence of the inner command. */
export async function checkWslBridge(wslExecutable: string, args: string[] | undefined): Promise<string[]> {
	const pending: string[] = [];
	const distro = wslArgsDistro(args);
	const inner = wslInnerCommand(args);
	const distroName = distro ?? "kali-linux";

	const listed = await runCommandCapture(wslExecutable, ["-l", "-q"], 4000);
	if (!listed.ok) {
		const detail = firstNonEmptyLine(listed.stderr) || "wsl -l -q 执行失败";
		pending.push(`WSL 不可用（${detail}）；请安装 WSL2 与发行版后重试`);
		return pending;
	}
	const distros = new Set(
		listed.stdout
			.split(/\r?\n/)
			.map((line) => line.replace(/\uFEFF/g, "").replace(/\0/g, "").trim())
			.filter(Boolean)
			.map((line) => line.toLowerCase()),
	);
	if (!distros.has(distroName.toLowerCase())) {
		const installed = distros.size > 0 ? Array.from(distros).join(", ") : "无";
		pending.push(`WSL 发行版 ${distroName} 不可用（已安装: ${installed}）；请执行 wsl --install -d ${distroName}`);
		return pending;
	}
	if (inner) {
		const probe = await runCommandCapture(
			wslExecutable,
			["-d", distroName, "--", "sh", "-lc", `command -v ${inner}`],
			4000,
		);
		const found = probe.ok && probe.stdout.replace(/\0/g, "").trim().length > 0;
		if (!found) {
			pending.push(`WSL 发行版 ${distroName} 内未找到 ${inner}；请在该发行版中安装对应服务后重试`);
		}
	}
	return pending;
}

/** Human readable component name for a loopback MCP port. */
export function serviceLabelForPort(port: number, fallback?: string): string {
	if (fallback) return fallback;
	if (port === 11432) return "Yakit";
	if (port === 9094 || port === 9095) return "x64dbg";
	return "本地 MCP 服务";
}

export function parseLoopbackTarget(url: string | undefined): { host: string; port: number } | undefined {
	if (!url) return undefined;
	try {
		const parsed = new URL(url);
		if (!parsed.port) return undefined;
		const port = Number(parsed.port);
		if (!Number.isFinite(port) || port <= 0) return undefined;
		return { host: parsed.hostname || "127.0.0.1", port };
	} catch {
		return undefined;
	}
}

/** Detects a template value whose placeholders survived expansion. */
export function hasUnresolvedPlaceholder(value: string): boolean {
	return /%[A-Za-z_][A-Za-z0-9_]*%/.test(value) || /\$\{?[A-Za-z_][A-Za-z0-9_]*\}?/.test(value);
}

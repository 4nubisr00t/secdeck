import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import type { ExtensionFactory } from "@mariozechner/pi-coding-agent";
import { assertSafeWin32BashCommand } from "../hanako/lib/sandbox/win32-bash-guard.js";
import { canonicalFilesystemPathSync } from "../hanako/shared/link-aware-fs.js";
import { captureCheckpoint } from "./checkpoint-store.js";
import {
	type AuditDecision,
	type WorkspaceRow,
	getWorkspaceById,
	insertAuditLog,
	updateAuditOutcomeByCallId,
} from "./db.js";
import { redactSecrets } from "./redactor.js";
import { getWorkspaceScopePath } from "./workspace-manager.js";

export interface ScopeConfig {
	enabled?: boolean;
	strictMode?: boolean;
	allowedDomains?: string[];
	allowedIPs?: string[];
	blockedTargets?: string[];
	ignoredHostTokens?: string[];
}

export interface ApprovalRequestPayload {
	approvalId: string;
	workspaceId: string;
	sessionId: string;
	subagentRunId: string | null;
	toolCallId: string;
	toolName: string;
	argsPreview: string;
	createdAt: number;
}

interface PendingApproval {
	payload: ApprovalRequestPayload;
	resolve: (approved: boolean) => void;
	timer: ReturnType<typeof setTimeout>;
}

const READ_ONLY_TOOLS = new Set([
	"read",
	"ls",
	"find",
	"grep",
	"list_agents",
	"peek_agent",
	"tool_search",
	"skill_search",
	"skill_read",
	"browser_snapshot",
	"browser_screenshot",
	"browser_network",
	"browser_get_cookies",
	"web_search",
	"web_fetch",
	"todo_write",
	"kb_search",
	"kb_show",
	"load_skill",
	"list_mcps",
	"search_mcp_tools",
	"get_mcp_tool_schema",
	"source_list",
	"source_read",
	"source_grep",
	"ops_scope_get",
	"ops_asset_upsert",
	"ops_intent_manage",
	"ops_step_log",
	"ops_finding_upsert",
	"ops_phase_report",
	"ops_phase_advance",
	"codec_transform",
	"codec_hash",
	"codec_jwt_decode",
	"codec_regex_extract",
	"mobile_env_check",
]);

const NON_HOST_EXTENSIONS = new Set([
	"ts", "tsx", "js", "jsx", "mjs", "cjs", "json", "md", "txt", "log", "sh", "bash", "py", "rb", "go",
	"yaml", "yml", "toml", "ini", "conf", "cfg", "xml", "html", "htm", "css", "csv",
	"nmap", "gnmap", "lst", "list", "wordlists", "db", "sqlite", "tar", "gz", "zip",
	"png", "jpg", "jpeg", "svg", "pdf", "ps1", "bat", "cmd", "exe", "dll", "so", "elf", "bin", "o", "a",
	"c", "h", "cpp", "hpp", "rs", "java", "class", "jar", "pyc", "asm", "s",
	"lock", "env", "pid", "out", "err", "tmp", "bak", "pcap", "cap",
]);

// Common network TLDs & local suffixes used when scanning bare non-URL tokens in shell commands.
// URLs (http/https) and IPv4 addresses are always extracted unconditionally.
const KNOWN_NETWORK_TLDS = new Set([
	"com", "org", "net", "edu", "gov", "mil", "int", "io", "co", "ai", "dev", "app", "cloud",
	"tech", "xyz", "me", "info", "biz", "top", "vip", "site", "online", "store", "shop", "pro",
	"cc", "tv", "gg", "sh", "to", "uk", "us", "cn", "jp", "de", "fr", "ru", "kr", "hk", "tw", "sg",
	"eu", "au", "ca", "in", "br", "nl", "se", "ch", "it", "es", "pl", "ua",
	"local", "localhost", "lan", "internal", "corp", "home", "arpa", "test", "example", "invalid", "onion",
]);

const DESTRUCTIVE_PATTERNS: Array<{ pattern: RegExp; label: string }> = [
	{ pattern: /\brm\s+(?:-[a-zA-Z]*r[a-zA-Z]*f|-[a-zA-Z]*f[a-zA-Z]*r|--recursive\s+--force)\s+\/(?:\*|\s|['";&|]|$)/i, label: "rm -rf /" },
	{ pattern: /\brm\s+-rf\s+\/(?:etc|usr|bin|sbin|lib|boot|dev|proc|sys|var|home|root)(?:\s|['";&|]|$|\/\*)/i, label: "rm -rf system directory" },
	{ pattern: /\bmkfs(?:\.[a-z0-9]+)?\b/i, label: "mkfs filesystem format" },
	{ pattern: /\bdd\b[^\n]*\bof=\/dev\/(?:sd|nvme|vd|hd|xvd)/i, label: "dd overwrite block device" },
	{ pattern: /:\(\)\s*\{\s*:\|\s*:&\s*\}\s*;\s*:/, label: "fork bomb" },
	{ pattern: /\b(?:shutdown|poweroff|halt|reboot)\b/i, label: "system power/reboot command" },
	{ pattern: /\bRemove-Item\b[^\n]*-Recurse[^\n]*C:\\(?:Windows|Users)?(?:\s|$)/i, label: "PowerShell recursive delete on C:\\" },
	{ pattern: /\bformat\s+[a-z]:/i, label: "Windows disk format" },
];

const MNT_WRITE_PATTERNS: RegExp[] = [
	/(?:>>?|tee\s+(?:-a\s+)?|--output(?:=|\s+)|-o[NXGSA]?\s+|-w\s+|--log(?:=|\s+))\s*['"]?(\/mnt\/[a-z]\/[^\s'"|;&)]*)/gi,
	/\b(?:cp|mv|curl\s+[^|]*-o|wget\s+[^|]*-O)\b[^\n]*['"]?(\/mnt\/[a-z]\/[^\s'"|;&)]*)/gi,
];

function windowsDirToWslPrefix(winDir: string): string | null {
	const m = /^([a-zA-Z]):[\\/](.*)$/.exec(winDir.trim());
	if (!m) return null;
	const drive = m[1].toLowerCase();
	const rest = m[2].replace(/\\/g, "/").replace(/\/+$/, "");
	return `/mnt/${drive}/${rest}`.toLowerCase();
}

function hasForbiddenMntWrite(command: string, workspaceRootDir?: string): boolean {
	const allowedPrefix = workspaceRootDir ? windowsDirToWslPrefix(workspaceRootDir) : null;
	for (const pattern of MNT_WRITE_PATTERNS) {
		pattern.lastIndex = 0;
		let match: RegExpExecArray | null;
		while ((match = pattern.exec(command)) !== null) {
			const targetPath = (match[1] || "").toLowerCase().replace(/\/+$/, "");
			if (!targetPath) continue;
			if (allowedPrefix && (targetPath === allowedPrefix || targetPath.startsWith(`${allowedPrefix}/`))) {
				continue;
			}
			return true;
		}
	}
	return false;
}

function ipv4ToUint32(ip: string): number | null {
	const parts = ip.split(".");
	if (parts.length !== 4) return null;
	let value = 0;
	for (const part of parts) {
		if (!/^\d{1,3}$/.test(part)) return null;
		const octet = Number(part);
		if (octet < 0 || octet > 255) return null;
		value = ((value << 8) | octet) >>> 0;
	}
	return value;
}

function ipInCidr(ip: string, rule: string): boolean {
	if (!rule.includes("/")) return ip === rule;
	const [network, prefixStr] = rule.split("/");
	const prefix = Number(prefixStr);
	if (!Number.isInteger(prefix) || prefix < 0 || prefix > 32) return false;
	const ipNum = ipv4ToUint32(ip);
	const netNum = ipv4ToUint32(network);
	if (ipNum === null || netNum === null) return false;
	if (prefix === 0) return true;
	const mask = (0xffffffff << (32 - prefix)) >>> 0;
	return (ipNum & mask) === (netNum & mask);
}

function matchDomainRule(host: string, rule: string): boolean {
	const h = host.toLowerCase().replace(/\.$/, "");
	const r = rule.toLowerCase().replace(/\.$/, "");
	if (r.startsWith("*.")) {
		const suffix = r.slice(1);
		const bare = r.slice(2);
		return h === bare || h.endsWith(suffix);
	}
	return h === r;
}

function extractNetworkTargets(command: string, ignoredTokens: Set<string>): { ips: string[]; domains: string[] } {
	const ips = new Set<string>();
	const domains = new Set<string>();

	const urlRegex = /\bhttps?:\/\/([a-zA-Z0-9.-]+)(?::\d+)?/gi;
	let match: RegExpExecArray | null;
	while ((match = urlRegex.exec(command)) !== null) {
		const host = match[1].toLowerCase();
		if (ipv4ToUint32(host) !== null) ips.add(host);
		else if (!ignoredTokens.has(host)) domains.add(host);
	}

	const ipRegex = /(?<![a-zA-Z0-9.])(\d{1,3}(?:\.\d{1,3}){3})(?![.\d])/g;
	while ((match = ipRegex.exec(command)) !== null) {
		const candidate = match[1];
		if (ipv4ToUint32(candidate) !== null && !candidate.startsWith("255.")) {
			ips.add(candidate);
		}
	}

	const cleaned = command
		.replace(/https?:\/\/[^\s'"]+/gi, " ")
		.replace(/(?:\/[a-zA-Z0-9._-]+)+/g, " ");
	const domainRegex = /(?<![a-zA-Z0-9_.\/-])([a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)+)(?::\d{1,5})?(?![a-zA-Z0-9_.-])/g;
	while ((match = domainRegex.exec(cleaned)) !== null) {
		const host = match[1].toLowerCase();
		const afterIdx = match.index + match[0].length;
		const trailing = cleaned.slice(afterIdx, afterIdx + 4);
		// Skip code method calls / indexing / member assignment like bytes.fromhex(...), elf.got[...]
		if (/^\s*[(\[=]/.test(trailing)) continue;
		if (ipv4ToUint32(host) !== null || ignoredTokens.has(host)) continue;
		const lastLabel = host.split(".").pop() ?? "";
		if (NON_HOST_EXTENSIONS.has(lastLabel) || /^\d+(?:\.\d+)+$/.test(host)) continue;
		if (!KNOWN_NETWORK_TLDS.has(lastLabel)) continue;
		domains.add(host);
	}

	return { ips: Array.from(ips), domains: Array.from(domains) };
}

function loadWorkspaceScope(ws: WorkspaceRow): { config: ScopeConfig | null; error?: string } {
	const scopePath = getWorkspaceScopePath(ws);
	if (!fs.existsSync(scopePath)) return { config: null };
	try {
		return { config: JSON.parse(fs.readFileSync(scopePath, "utf8")) as ScopeConfig };
	} catch (err) {
		return {
			config: null,
			error: `Invalid scope.json: ${err instanceof Error ? err.message : String(err)}`,
		};
	}
}

export function checkCommandBoundary(command: string, ws: WorkspaceRow): { ok: boolean; reason?: string } {
	const backend = ws.exec_backend || "host";
	if (process.platform === "win32" && backend === "host") {
		try {
			assertSafeWin32BashCommand(command);
		} catch (err) {
			return { ok: false, reason: err instanceof Error ? err.message : String(err) };
		}
	}

	for (const { pattern, label } of DESTRUCTIVE_PATTERNS) {
		if (pattern.test(command)) {
			return { ok: false, reason: `Destructive command blocked (${label}).` };
		}
	}

	if (backend !== "docker" && hasForbiddenMntWrite(command, ws.root_dir)) {
		return {
			ok: false,
			reason: "Writing WSL2 outputs outside the workspace onto /mnt/<drive>/ is forbidden. Write inside the workspace or under /tmp / ~/pentest-workspace/output/.",
		};
	}

	const { config, error } = loadWorkspaceScope(ws);
	if (error) return { ok: false, reason: error };
	if (!config || config.enabled === false) return { ok: true };

	const allowedIPs = config.allowedIPs ?? ["127.0.0.1", "::1"];
	const allowedDomains = config.allowedDomains ?? ["localhost"];
	const blockedTargets = config.blockedTargets ?? [];
	const ignored = new Set((config.ignoredHostTokens ?? []).map((t) => t.toLowerCase()));
	const { ips, domains } = extractNetworkTargets(command, ignored);

	for (const ip of ips) {
		if (blockedTargets.some((rule) => ipInCidr(ip, rule))) {
			return { ok: false, reason: `Target IP "${ip}" is in scope.json blockedTargets.` };
		}
		if (config.strictMode !== false && !allowedIPs.some((rule) => ipInCidr(ip, rule))) {
			return { ok: false, reason: `Out-of-scope IP "${ip}" blocked by workspace scope.json.` };
		}
	}

	for (const domain of domains) {
		if (blockedTargets.some((rule) => matchDomainRule(domain, rule))) {
			return { ok: false, reason: `Target domain "${domain}" is in scope.json blockedTargets.` };
		}
		if (config.strictMode !== false && !allowedDomains.some((rule) => matchDomainRule(domain, rule))) {
			return { ok: false, reason: `Out-of-scope domain "${domain}" blocked by workspace scope.json.` };
		}
	}

	return { ok: true };
}

export function checkUrlAgainstWorkspaceScope(ws: WorkspaceRow, targetUrl: string): { ok: boolean; reason?: string } {
	let parsed: URL;
	try {
		parsed = new URL(targetUrl);
	} catch {
		return { ok: false, reason: `Invalid URL: "${targetUrl}"` };
	}
	if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
		return { ok: false, reason: `Unsupported protocol "${parsed.protocol}"; only http/https allowed.` };
	}
	const { config, error } = loadWorkspaceScope(ws);
	if (error) return { ok: false, reason: error };
	if (!config || config.enabled === false) return { ok: true };

	const hostname = parsed.hostname.toLowerCase();
	const allowedIPs = config.allowedIPs ?? ["127.0.0.1", "::1"];
	const allowedDomains = config.allowedDomains ?? ["localhost"];
	const blockedTargets = config.blockedTargets ?? [];

	if (ipv4ToUint32(hostname) !== null) {
		if (blockedTargets.some((rule) => ipInCidr(hostname, rule))) {
			return { ok: false, reason: `Target IP "${hostname}" is in scope.json blockedTargets.` };
		}
		if (config.strictMode !== false && !allowedIPs.some((rule) => ipInCidr(hostname, rule))) {
			return { ok: false, reason: `Out-of-scope IP "${hostname}" blocked by workspace scope.json.` };
		}
		return { ok: true };
	}

	if (hostname === "::1" || hostname === "[::1]") {
		const normalized = "::1";
		if (blockedTargets.some((rule) => rule === normalized)) {
			return { ok: false, reason: `Target "${normalized}" is in scope.json blockedTargets.` };
		}
		if (config.strictMode !== false && !allowedIPs.includes(normalized) && !allowedDomains.includes("localhost")) {
			return { ok: false, reason: `Out-of-scope IP "${normalized}" blocked by workspace scope.json.` };
		}
		return { ok: true };
	}

	if (blockedTargets.some((rule) => matchDomainRule(hostname, rule))) {
		return { ok: false, reason: `Target domain "${hostname}" is in scope.json blockedTargets.` };
	}
	if (config.strictMode !== false && !allowedDomains.some((rule) => matchDomainRule(hostname, rule))) {
		return { ok: false, reason: `Out-of-scope domain "${hostname}" blocked by workspace scope.json.` };
	}
	return { ok: true };
}

/**
 * Translates WSL `/mnt/<drive>/...` paths into Windows `<DRIVE>:\...` paths when running
 * on a Windows host so built-in host tools (`read`, `write`, `edit`, `grep`, `find`, `ls`)
 * and `checkFileWriteBoundary` seamlessly accept Linux paths produced during WSL2 workflows.
 */
export function normalizeWslHostPath(rawTarget: string, platform: NodeJS.Platform = process.platform): string {
	const trimmed = String(rawTarget || "").trim();
	if (!trimmed || platform !== "win32") return trimmed;
	const m = /^\/mnt\/([a-zA-Z])(?:\/(.*))?$/.exec(trimmed);
	if (!m) return trimmed;
	const drive = m[1].toUpperCase();
	const rest = (m[2] || "").replace(/\//g, "\\");
	return rest ? `${drive}:\\${rest}` : `${drive}:\\`;
}

export function checkFileWriteBoundary(
	rawTarget: string,
	ws: WorkspaceRow,
): { ok: boolean; canonicalTarget?: string; reason?: string } {
	const normalizedInput = normalizeWslHostPath(rawTarget);
	if (!normalizedInput) return { ok: true };
	const resolvedRaw = path.isAbsolute(normalizedInput)
		? normalizedInput
		: path.resolve(ws.root_dir, normalizedInput);
	const canonicalTarget = canonicalFilesystemPathSync(resolvedRaw);
	const canonicalRoot = canonicalFilesystemPathSync(ws.root_dir);

	if (ws.target_source_dir) {
		const canonicalSource = canonicalFilesystemPathSync(ws.target_source_dir);
		if (
			canonicalTarget === canonicalSource ||
			canonicalTarget.startsWith(canonicalSource + path.sep)
		) {
			return {
				ok: false,
				canonicalTarget,
				reason: "Target source directory is read-only; modifying files under target_source_dir is forbidden.",
			};
		}
	}

	if (
		canonicalTarget !== canonicalRoot &&
		!canonicalTarget.startsWith(canonicalRoot + path.sep)
	) {
		return {
			ok: false,
			canonicalTarget,
			reason: `File write/edit outside workspace root (${ws.root_dir}) is blocked.`,
		};
	}

	return { ok: true, canonicalTarget };
}

export function formatArgsPreview(input: unknown): string {
	try {
		const raw = typeof input === "string" ? input : JSON.stringify(input ?? {});
		const clean = redactSecrets(raw);
		return clean.length > 360 ? clean.slice(0, 360) + "..." : clean;
	} catch {
		return redactSecrets(String(input));
	}
}

export class ApprovalGateway {
	private pending = new Map<string, PendingApproval>();
	private activeCallStarts = new Map<string, number>();
	private sessionAllowedTools = new Map<string, Set<string>>();

	isToolAllowedForSession(sessionId: string, toolName: string): boolean {
		return Boolean(this.sessionAllowedTools.get(sessionId)?.has(toolName));
	}

	allowToolForSession(sessionId: string, toolName: string): void {
		let set = this.sessionAllowedTools.get(sessionId);
		if (!set) {
			set = new Set<string>();
			this.sessionAllowedTools.set(sessionId, set);
		}
		set.add(toolName);
	}

	clearSessionAllowlist(sessionId: string): void {
		this.sessionAllowedTools.delete(sessionId);
	}

	listPendingForSession(sessionId: string): ApprovalRequestPayload[] {
		const out: ApprovalRequestPayload[] = [];
		for (const item of this.pending.values()) {
			if (item.payload.sessionId === sessionId) out.push(item.payload);
		}
		return out;
	}

	resolveApproval(
		approvalId: string,
		approved: boolean,
		options?: { rememberForSession?: boolean },
	): boolean {
		const entry = this.pending.get(approvalId);
		if (!entry) return false;
		if (approved && options?.rememberForSession) {
			this.allowToolForSession(entry.payload.sessionId, entry.payload.toolName);
		}
		clearTimeout(entry.timer);
		this.pending.delete(approvalId);
		entry.resolve(approved);
		return true;
	}

	denyAllForSession(sessionId: string): void {
		this.sessionAllowedTools.delete(sessionId);
		for (const [id, entry] of this.pending.entries()) {
			if (entry.payload.sessionId === sessionId) {
				clearTimeout(entry.timer);
				this.pending.delete(id);
				entry.resolve(false);
			}
		}
	}

	createExtensionFactory(opts: {
		workspaceId: string;
		sessionId: string;
		subagentRunId: string | null;
		emit: (event: unknown) => void;
	}): ExtensionFactory {
		return (pi) => {
			pi.on("tool_call", async (event) => {
				const ws = getWorkspaceById(opts.workspaceId);
				if (!ws) {
					return { block: true, reason: "Workspace no longer exists." };
				}

				const inputObj = (event.input ?? {}) as Record<string, unknown>;
				// Normalize WSL `/mnt/<drive>/...` paths in-place for host-side filesystem tools
				if (
					(event.toolName === "read" ||
						event.toolName === "write" ||
						event.toolName === "edit" ||
						event.toolName === "grep" ||
						event.toolName === "find" ||
						event.toolName === "ls") &&
					typeof inputObj.path === "string"
				) {
					const converted = normalizeWslHostPath(inputObj.path);
					if (converted && converted !== inputObj.path) {
						inputObj.path = converted;
					}
				}
				const argsPreview = formatArgsPreview(inputObj);
				const command = typeof inputObj.command === "string" ? inputObj.command : undefined;

				// 1. Deterministic boundary check on command-like tools
				if (command) {
					const check = checkCommandBoundary(command, ws);
					if (!check.ok) {
						const row = insertAuditLog({
							workspace_id: ws.id,
							session_id: opts.sessionId,
							subagent_run_id: opts.subagentRunId,
							tool_call_id: event.toolCallId,
							tool_name: event.toolName,
							args_preview: argsPreview,
							decision: "blocked",
							reason: check.reason ?? "Blocked by boundary policy",
							is_error: true,
						});
						opts.emit({ type: "audit_log", log: row });
						return { block: true, reason: `[boundary] ${check.reason}` };
					}
				}

				// 1b. Deterministic filesystem boundary check on write/edit tools
				if (event.toolName === "write" || event.toolName === "edit") {
					const rawTarget = typeof inputObj.path === "string" ? inputObj.path : "";
					const fsCheck = checkFileWriteBoundary(rawTarget, ws);
					if (!fsCheck.ok) {
						const row = insertAuditLog({
							workspace_id: ws.id,
							session_id: opts.sessionId,
							subagent_run_id: opts.subagentRunId,
							tool_call_id: event.toolCallId,
							tool_name: event.toolName,
							args_preview: argsPreview,
							decision: "blocked",
							reason: fsCheck.reason ?? "Blocked by filesystem boundary policy",
							is_error: true,
						});
						opts.emit({ type: "audit_log", log: row });
						return { block: true, reason: `[boundary] ${fsCheck.reason}` };
					}
				}

				// 2. Read-only tools & auto mode pass immediately
				if (READ_ONLY_TOOLS.has(event.toolName) || ws.approval_mode === "auto" || this.isToolAllowedForSession(opts.sessionId, event.toolName)) {
					const row = insertAuditLog({
						workspace_id: ws.id,
						session_id: opts.sessionId,
						subagent_run_id: opts.subagentRunId,
						tool_call_id: event.toolCallId,
						tool_name: event.toolName,
						args_preview: argsPreview,
						decision: "allow",
					});
					opts.emit({ type: "audit_log", log: row });
					if (event.toolName === "write" || event.toolName === "edit") {
						const rawTarget = typeof inputObj.path === "string" ? inputObj.path : "";
						const resolvedRaw = rawTarget
							? path.isAbsolute(rawTarget)
								? rawTarget
								: path.resolve(ws.root_dir, rawTarget)
							: "";
						const canonicalTarget = resolvedRaw ? canonicalFilesystemPathSync(resolvedRaw) : "";
						const chk = canonicalTarget
							? await captureCheckpoint({
									workspace: ws,
									sessionId: opts.sessionId,
									toolName: event.toolName,
									targetPath: canonicalTarget,
								})
							: null;
						if (chk) opts.emit({ type: "checkpoint_created", checkpoint: chk });
					}
					return undefined;
				}

				// 3. Supervised mode: request interactive approval
				const approvalId = `apr_${crypto.randomUUID().slice(0, 10)}`;
				const payload: ApprovalRequestPayload = {
					approvalId,
					workspaceId: ws.id,
					sessionId: opts.sessionId,
					subagentRunId: opts.subagentRunId,
					toolCallId: event.toolCallId,
					toolName: event.toolName,
					argsPreview,
					createdAt: Date.now(),
				};

				const approved = await new Promise<boolean>((resolve) => {
					const timer = setTimeout(() => {
						this.pending.delete(approvalId);
						resolve(false);
					}, 120_000);
					this.pending.set(approvalId, { payload, resolve, timer });
					opts.emit({ type: "approval_request", approval: payload });
				});

				const decision: AuditDecision = approved ? "approved" : "denied";
				const row = insertAuditLog({
					workspace_id: ws.id,
					session_id: opts.sessionId,
					subagent_run_id: opts.subagentRunId,
					tool_call_id: event.toolCallId,
					tool_name: event.toolName,
					args_preview: argsPreview,
					decision,
					reason: approved ? "Approved by operator" : "Denied or timed out in supervised mode",
					is_error: !approved,
				});
				opts.emit({ type: "approval_resolved", approvalId, approved });
				opts.emit({ type: "audit_log", log: row });

				if (!approved) {
					return { block: true, reason: `Tool "${event.toolName}" was denied by operator in supervised mode.` };
				}
				if (event.toolName === "write" || event.toolName === "edit") {
					const rawTarget = typeof inputObj.path === "string" ? inputObj.path : "";
					const resolvedRaw = rawTarget
						? path.isAbsolute(rawTarget)
							? rawTarget
							: path.resolve(ws.root_dir, rawTarget)
						: "";
					const canonicalTarget = resolvedRaw ? canonicalFilesystemPathSync(resolvedRaw) : "";
					const chk = canonicalTarget
						? await captureCheckpoint({
								workspace: ws,
								sessionId: opts.sessionId,
								toolName: event.toolName,
								targetPath: canonicalTarget,
							})
						: null;
					if (chk) opts.emit({ type: "checkpoint_created", checkpoint: chk });
				}
				return undefined;
			});

			pi.on("tool_execution_start", async (event) => {
				this.activeCallStarts.set(event.toolCallId, Date.now());
			});

			pi.on("tool_execution_end", async (event) => {
				const started = this.activeCallStarts.get(event.toolCallId);
				this.activeCallStarts.delete(event.toolCallId);
				const durationMs = started ? Math.max(0, Date.now() - started) : null;
				updateAuditOutcomeByCallId(event.toolCallId, Boolean(event.isError), durationMs);
			});
		};
	}
}

import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import zlib from "node:zlib";
import { type ToolDefinition, defineTool } from "@mariozechner/pi-coding-agent";
import { Type } from "typebox";
import { Agent, ProxyAgent, fetch as undiciFetch, type Dispatcher } from "undici";
import { checkUrlAgainstWorkspaceScope } from "./approval-gateway.js";
import { getArsenalPaths, IDAPRO_MCP_PATH } from "./config.js";
import {
	getWorkspaceById,
	insertMcpServer,
	listMcpServersByWorkspace,
	listWorkspaceToolpacks,
	upsertWorkspaceToolpack,
} from "./db.js";
import { getPackMcpTemplate, getPackMcpTemplates, type McpPresetTemplate } from "./mcp-presets.js";
import { expandPortablePath, resolvePortableCommand, type PortableCommandKind } from "./mcp-portable.js";
import type { McpPresetBinding } from "./types-mcp.js";

// Builtin literal ids are kept as autocomplete hints while allowing any
// declaratively loaded external pack id at runtime.
export type BuiltinToolpackId = "codec-pack" | "wmpf-pack" | "mobile-re-pack" | "http-pack";
export type ToolpackId = BuiltinToolpackId | (string & {});

export interface ToolpackProbeItem {
	label: string;
	available: boolean;
	detail: string;
}

export interface ToolpackMcpSuggestion {
	name: string;
	transport: "http" | "stdio";
	url?: string;
	command?: string;
	args?: string[];
	headers?: Record<string, string>;
	alreadyBound: boolean;
}

export interface ToolpackView {
	id: ToolpackId;
	name: string;
	description: string;
	category: "codec" | "miniprogram" | "mobile" | "http" | (string & {});
	enabled: boolean;
	defaultEnabled: boolean;
	config: Record<string, unknown>;
	probes: ToolpackProbeItem[];
	ready: boolean;
	statusText: string;
	tools: string[];
	mcpBindSuggestion?: ToolpackMcpSuggestion;
	source?: "builtin" | "external";
	packPath?: string;
	roleProfileId?: string;
	nodeViewHint?: string;
	skillDirs?: string[];
	skillTags?: string[];
	kbCategories?: string[];
	promptAddon?: string;
	mcpSuggestions?: ToolpackMcpSuggestion[];
}

interface ToolpackDefinition {
	id: ToolpackId;
	name: string;
	description: string;
	category: ToolpackView["category"];
	defaultEnabled: boolean;
	defaultConfig: Record<string, unknown>;
	tools: string[];
}

interface ToolpackProbeSpec {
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

interface ToolpackMcpSpec {
	name: string;
	transport?: "http" | "stdio";
	url?: string;
	command?: string;
	args?: string[];
	headers?: Record<string, string>;
	primary?: boolean;
}

interface ResolvedToolpackDefinition extends ToolpackDefinition {
	source: "builtin" | "external";
	packDir?: string;
	packPath?: string;
	roleProfileId?: string;
	nodeViewHint?: string;
	skillDirs?: string[];
	skillTags?: string[];
	kbCategories?: string[];
	promptAddon?: string;
	probeSpecs: ToolpackProbeSpec[];
	mcpSpecs: ToolpackMcpSpec[];
}

const TOOLPACK_DEFS: ToolpackDefinition[] = [
	{
		id: "codec-pack",
		name: "编解码与数据转换工具包",
		description: "内置零依赖编解码、哈希摘要、JWT 解析与正则提取工具，用于载荷分析与凭证结构解码。",
		category: "codec",
		defaultEnabled: true,
		defaultConfig: {},
		tools: ["codec_transform", "codec_hash", "codec_jwt_decode", "codec_regex_extract"],
	},
	{
		id: "wmpf-pack",
		name: "WMPF 小程序工作台能力包",
		description: "对接本地 WMPFWorkbench-go HTTP MCP 服务，用于微信小程序解包、反编译分析与动态探测。",
		category: "miniprogram",
		defaultEnabled: false,
		defaultConfig: {
			endpoint: "http://127.0.0.1:18767/mcp",
			authToken: "",
			bindMcpName: "wmpf-workbench",
		},
		tools: [],
	},
	{
		id: "mobile-re-pack",
		name: "移动与二进制分析工具包",
		description: "探测本机 adb、jadx、apktool 与 IDA Pro MCP 环境，提供移动/二进制分析前置检查工具。",
		category: "mobile",
		defaultEnabled: false,
		defaultConfig: {
			idaMcpPath: IDAPRO_MCP_PATH,
			adbHost: "127.0.0.1:5555",
			bindMcpName: "idapro-mcp",
		},
		tools: ["mobile_env_check"],
	},
	{
		id: "http-pack",
		name: "HTTP 调试与代理能力包",
		description: "提供受 scope.json 严格校验的 HTTP 探测工具，支持按需路由至 Yakit / Burp 本地代理。",
		category: "http",
		defaultEnabled: false,
		defaultConfig: {
			proxyUrl: "http://127.0.0.1:8080",
			useProxy: false,
			insecureTls: true,
		},
		tools: ["http_inspect"],
	},
];

const cliProbeCache = new Map<string, { checkedAt: number; available: boolean; detail: string }>();
const CLI_CACHE_TTL_MS = 15_000;

function asTrimmedString(value: unknown): string | undefined {
	if (typeof value !== "string") return undefined;
	const trimmed = value.trim();
	return trimmed || undefined;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
	if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
	return value as Record<string, unknown>;
}

function asStringList(value: unknown): string[] {
	if (Array.isArray(value)) {
		return value
			.map((item) => {
				if (typeof item === "string") return item.trim();
				const rec = asRecord(item);
				return rec ? asTrimmedString(rec.name) || asTrimmedString(rec.id) || "" : String(item ?? "").trim();
			})
			.filter(Boolean);
	}
	if (typeof value === "string" && value.trim()) return [value.trim()];
	return [];
}

function asHeaderRecord(value: unknown): Record<string, string> | undefined {
	const rec = asRecord(value);
	if (!rec) return undefined;
	const out: Record<string, string> = {};
	for (const [k, v] of Object.entries(rec)) {
		if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") {
			out[k] = String(v);
		}
	}
	return Object.keys(out).length > 0 ? out : undefined;
}

function normalizeProbeSpec(raw: unknown): ToolpackProbeSpec | null {
	const o = asRecord(raw);
	if (!o) return null;
	const rawType = asTrimmedString(o.type) || asTrimmedString(o.kind) || asTrimmedString(o.probe) || asTrimmedString(o.mode) || "cli";
	const type = rawType.toLowerCase();
	const label = asTrimmedString(o.label) || asTrimmedString(o.name);
	const timeoutRaw = o.timeoutMs ?? o.timeout;
	const timeoutMs = typeof timeoutRaw === "number" && Number.isFinite(timeoutRaw) && timeoutRaw > 0 ? timeoutRaw : undefined;

	const spec: ToolpackProbeSpec = { type };
	if (label) spec.label = label;
	if (timeoutMs !== undefined) spec.timeoutMs = timeoutMs;

	if (type === "cli" || type === "binary" || type === "command" || type === "which" || type === "bin") {
		spec.type = "cli";
		spec.target =
			asTrimmedString(o.command) ||
			asTrimmedString(o.binary) ||
			asTrimmedString(o.cmd) ||
			asTrimmedString(o.target) ||
			asTrimmedString(o.bin) ||
			asTrimmedString(o.executable) ||
			asTrimmedString(o.name);
		const rawArgs = o.args ?? o.arguments ?? o.probeArgs;
		if (Array.isArray(rawArgs)) spec.args = rawArgs.map((a) => String(a));
		else if (typeof rawArgs === "string" && rawArgs.trim()) spec.args = rawArgs.trim().split(/\s+/);
		return spec;
	}
	if (type === "path" || type === "file" || type === "exists" || type === "fs") {
		spec.type = "path";
		spec.path =
			asTrimmedString(o.path) ||
			asTrimmedString(o.target) ||
			asTrimmedString(o.file) ||
			asTrimmedString(o.value) ||
			asTrimmedString(o.dir) ||
			asTrimmedString(o.location);
		return spec;
	}
	if (type === "tcp" || type === "port" || type === "socket") {
		spec.type = "tcp";
		const target = asTrimmedString(o.target) || asTrimmedString(o.address) || asTrimmedString(o.addr);
		let host = asTrimmedString(o.host) || asTrimmedString(o.hostname) || asTrimmedString(o.targetHost);
		let port: number | undefined;
		const rawPort = o.port ?? o.portNumber;
		if (typeof rawPort === "number" && Number.isFinite(rawPort)) port = rawPort;
		else if (typeof rawPort === "string" && /^\d+$/.test(rawPort.trim())) port = Number(rawPort.trim());
		if ((!host || port === undefined) && target) {
			const match = target.match(/^\[?([^\]]+?)\]?:(\d+)$/);
			if (match) {
				if (!host) host = match[1];
				if (port === undefined) port = Number(match[2]);
			} else if (!host) {
				host = target;
			}
		}
		if (host) spec.host = host;
		if (port !== undefined && Number.isFinite(port)) spec.port = port;
		return spec;
	}
	if (type === "http" || type === "https" || type === "url" || type === "endpoint") {
		spec.type = "http";
		spec.url =
			asTrimmedString(o.url) ||
			asTrimmedString(o.endpoint) ||
			asTrimmedString(o.target) ||
			asTrimmedString(o.address);
		return spec;
	}
	return spec;
}

function normalizeMcpSpec(raw: unknown): ToolpackMcpSpec | null {
	const o = asRecord(raw);
	if (!o) return null;
	const name = asTrimmedString(o.name) || asTrimmedString(o.id);
	if (!name) return null;
	const url = asTrimmedString(o.url) || asTrimmedString(o.endpoint) || asTrimmedString(o.httpUrl) || asTrimmedString(o.baseUrl);
	const command = asTrimmedString(o.command) || asTrimmedString(o.cmd);
	const transportRaw = (asTrimmedString(o.transport) || "").toLowerCase();
	const transport: "http" | "stdio" =
		transportRaw === "http" || transportRaw === "sse" || transportRaw === "streamable-http"
			? "http"
			: transportRaw === "stdio"
				? "stdio"
				: url
					? "http"
					: "stdio";
	const args = asStringList(o.args);
	const headers = asHeaderRecord(o.headers);
	const spec: ToolpackMcpSpec = { name, transport };
	if (url) spec.url = url;
	if (command) spec.command = command;
	if (args.length > 0) spec.args = args;
	if (headers) spec.headers = headers;
	if (o.primary === true || o.isPrimary === true || o.main === true) spec.primary = true;
	return spec;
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

function resolveSkillDirs(rawDirs: string[], packDir: string): string[] {
	const { root } = getArsenalPaths();
	const out: string[] = [];
	for (const raw of rawDirs) {
		const clean = raw.trim();
		if (!clean) continue;
		let resolved: string;
		if (path.isAbsolute(clean)) {
			resolved = path.resolve(clean);
		} else {
			const fromPack = path.resolve(packDir, clean);
			const fromRoot = path.resolve(root, clean);
			if (fs.existsSync(fromPack)) resolved = fromPack;
			else if (fs.existsSync(fromRoot)) resolved = fromRoot;
			else resolved = fromPack;
		}
		if (!out.includes(resolved)) out.push(resolved);
	}
	return out;
}

interface ParsedExternalPack {
	id: string;
	dir: string;
	manifestPath: string;
	name?: string;
	description?: string;
	category?: string;
	defaultEnabled?: boolean;
	defaultConfig: Record<string, unknown>;
	tools: string[];
	roleProfileId?: string;
	nodeViewHint?: string;
	skillDirs: string[];
	skillTags: string[];
	kbCategories: string[];
	promptAddon?: string;
	probeSpecs: ToolpackProbeSpec[];
	mcpSpecs: ToolpackMcpSpec[];
}

function scanExternalPackManifests(): ParsedExternalPack[] {
	const { packsDir } = getArsenalPaths();
	let entries: fs.Dirent[];
	try {
		entries = fs.readdirSync(packsDir, { withFileTypes: true });
	} catch {
		return [];
	}
	const out: ParsedExternalPack[] = [];
	for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
		if (!entry.isDirectory()) continue;
		const dir = path.join(packsDir, entry.name);
		const manifestPath = path.join(dir, "pack.json");
		if (!fs.existsSync(manifestPath)) continue;
		let parsed: unknown;
		try {
			parsed = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
		} catch {
			// Tolerate a single corrupted pack.json without breaking other packs.
			continue;
		}
		const o = asRecord(parsed);
		if (!o) continue;
		const id = asTrimmedString(o.id) || entry.name;
		const defaultEnabled =
			typeof o.defaultEnabled === "boolean"
				? o.defaultEnabled
				: typeof o.enabledByDefault === "boolean"
					? o.enabledByDefault
					: typeof o.default_enabled === "boolean"
						? o.default_enabled
						: false;
		const rawConfig = asRecord(o.defaultConfig) || asRecord(o.config) || {};
		const defaultConfig: Record<string, unknown> = { ...rawConfig };
		const rawSkills = o.skillDirs ?? o.skills;
		const skillDirs = resolveSkillDirs(asStringList(rawSkills), dir);
		const rawMcpSuggestions = o.mcpSuggestions ?? o.mcp_suggestions ?? o.mcps ?? o.mcpServers ?? o.mcp;
		const mcpRawList: unknown[] = [];
		if (Array.isArray(rawMcpSuggestions)) {
			mcpRawList.push(...rawMcpSuggestions);
		} else if (rawMcpSuggestions && typeof rawMcpSuggestions === "object") {
			const mcpObj = asRecord(rawMcpSuggestions);
			const looksLikeSingle = Boolean(
				mcpObj &&
					(asTrimmedString(mcpObj.name) ||
						asTrimmedString(mcpObj.id) ||
						asTrimmedString(mcpObj.url) ||
						asTrimmedString(mcpObj.endpoint) ||
						asTrimmedString(mcpObj.command) ||
						asTrimmedString(mcpObj.transport)),
			);
			if (looksLikeSingle) {
				mcpRawList.push(rawMcpSuggestions);
			} else if (mcpObj) {
				for (const [key, value] of Object.entries(mcpObj)) {
					const rec = asRecord(value);
					if (!rec) continue;
					mcpRawList.push({ name: key, ...rec });
				}
			}
		}
		for (const singular of [o.mcpBindSuggestion, o.mcpSuggestion]) {
			if (singular && typeof singular === "object") mcpRawList.push(singular);
		}
		const mcpSpecs: ToolpackMcpSpec[] = [];
		for (const raw of mcpRawList) {
			const spec = normalizeMcpSpec(raw);
			if (spec && !mcpSpecs.some((s) => s.name === spec.name && (s.url || "") === (spec.url || ""))) {
				mcpSpecs.push(spec);
			}
		}
		const rawProbes = o.probes ?? o.probe;
		const probeSpecs: ToolpackProbeSpec[] = [];
		if (Array.isArray(rawProbes)) {
			for (const raw of rawProbes) {
				const normalizedRaw = typeof raw === "string" ? { type: "cli", command: raw } : raw;
				const spec = normalizeProbeSpec(normalizedRaw);
				if (spec) probeSpecs.push(spec);
			}
		} else if (rawProbes && typeof rawProbes === "object") {
			const probeObj = asRecord(rawProbes);
			const looksLikeSingle = Boolean(
				probeObj &&
					(asTrimmedString(probeObj.type) ||
						asTrimmedString(probeObj.kind) ||
						asTrimmedString(probeObj.probe) ||
						asTrimmedString(probeObj.command) ||
						asTrimmedString(probeObj.binary) ||
						asTrimmedString(probeObj.path) ||
						asTrimmedString(probeObj.url) ||
						asTrimmedString(probeObj.host)),
			);
			if (looksLikeSingle) {
				const spec = normalizeProbeSpec(rawProbes);
				if (spec) probeSpecs.push(spec);
			} else if (probeObj) {
				for (const [key, value] of Object.entries(probeObj)) {
					let normalizedRaw: unknown = null;
					if (typeof value === "string") {
						normalizedRaw = { type: "cli", command: value, label: key };
					} else {
						const rec = asRecord(value);
						if (rec) normalizedRaw = { label: key, ...rec };
					}
					const spec = normalizeProbeSpec(normalizedRaw);
					if (spec) probeSpecs.push(spec);
				}
			}
		}
		out.push({
			id,
			dir,
			manifestPath,
			name: asTrimmedString(o.name),
			description: asTrimmedString(o.description) || asTrimmedString(o.summary),
			category: asTrimmedString(o.category) || asTrimmedString(o.type),
			defaultEnabled,
			defaultConfig,
			tools: asStringList(o.tools),
			roleProfileId: asTrimmedString(o.roleProfileId) || asTrimmedString(o.roleProfile),
			nodeViewHint: asTrimmedString(o.nodeViewHint) || asTrimmedString(o.nodeView) || asTrimmedString(o.canvasHint),
			skillDirs,
			skillTags: asStringList(o.skillTags ?? o.tags),
			kbCategories: asStringList(o.kbCategories ?? o.kbCategory),
			promptAddon: asTrimmedString(o.promptAddon) || asTrimmedString(o.prompt),
			probeSpecs,
			mcpSpecs,
		});
	}
	return out;
}

function uniqueStringsMerge(base: string[] | undefined, extra: string[] | undefined): string[] | undefined {
	const out = Array.from(new Set([...(base ?? []), ...(extra ?? [])].filter(Boolean)));
	return out.length > 0 ? out : undefined;
}

function resolveToolpackDefinitions(): ResolvedToolpackDefinition[] {
	const defs: ResolvedToolpackDefinition[] = TOOLPACK_DEFS.map((def) => ({
		...def,
		source: "builtin",
		probeSpecs: [],
		mcpSpecs: [],
	}));
	const byId = new Map<string, ResolvedToolpackDefinition>(defs.map((d) => [d.id, d]));

	for (const pack of scanExternalPackManifests()) {
		const existing = byId.get(pack.id);
		if (existing) {
			// Builtin ids merge declarative metadata while keeping native tool implementations.
			existing.packDir = pack.dir;
			existing.packPath = pack.dir;
			if (pack.roleProfileId) existing.roleProfileId = pack.roleProfileId;
			if (pack.nodeViewHint) existing.nodeViewHint = pack.nodeViewHint;
			existing.skillDirs = uniqueStringsMerge(existing.skillDirs, pack.skillDirs);
			existing.skillTags = uniqueStringsMerge(existing.skillTags, pack.skillTags);
			existing.kbCategories = uniqueStringsMerge(existing.kbCategories, pack.kbCategories);
			if (pack.promptAddon) {
				existing.promptAddon = existing.promptAddon
					? `${existing.promptAddon.trim()}\n${pack.promptAddon}`
					: pack.promptAddon;
			}
			if (pack.probeSpecs.length > 0) existing.probeSpecs.push(...pack.probeSpecs);
			if (pack.mcpSpecs.length > 0) existing.mcpSpecs.push(...pack.mcpSpecs);
			continue;
		}
		const external: ResolvedToolpackDefinition = {
			id: pack.id,
			name: pack.name || pack.id,
			description: pack.description || "",
			category: pack.category || "external",
			defaultEnabled: pack.defaultEnabled ?? false,
			defaultConfig: pack.defaultConfig,
			tools: pack.tools,
			source: "external",
			packDir: pack.dir,
			packPath: pack.dir,
			roleProfileId: pack.roleProfileId,
			nodeViewHint: pack.nodeViewHint,
			skillDirs: pack.skillDirs.length > 0 ? pack.skillDirs : undefined,
			skillTags: pack.skillTags.length > 0 ? pack.skillTags : undefined,
			kbCategories: pack.kbCategories.length > 0 ? pack.kbCategories : undefined,
			promptAddon: pack.promptAddon,
			probeSpecs: pack.probeSpecs,
			mcpSpecs: pack.mcpSpecs,
		};
		defs.push(external);
		byId.set(external.id, external);
	}
	return defs;
}

function expandHomePath(value: string): string {
	// Delegates to the shared portable expander so `~`, `%VAR%`, `$VAR`, `${VAR}`
	// (e.g. `%SEC_CODEC_DIR%` in pack manifests) resolve consistently with the
	// MCP preset binding path.
	return expandPortablePath(value);
}

async function executeProbeSpec(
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

function toMcpSuggestion(
	spec: ToolpackMcpSpec,
	mcpServers: Array<{ name: string; transport: string; url: string | null }>,
): ToolpackMcpSuggestion {
	const transport = spec.transport ?? (spec.url ? "http" : "stdio");
	const alreadyBound = mcpServers.some(
		(server) =>
			server.name === spec.name ||
			Boolean(transport === "http" && spec.url && server.transport === "http" && server.url === spec.url),
	);
	const suggestion: ToolpackMcpSuggestion = {
		name: spec.name,
		transport,
		alreadyBound,
	};
	if (spec.url) suggestion.url = spec.url;
	if (spec.command) suggestion.command = expandHomePath(spec.command);
	if (spec.args) suggestion.args = spec.args.map((a) => expandHomePath(a));
	if (spec.headers) suggestion.headers = spec.headers;
	return suggestion;
}

function mergeMcpSuggestions(base: ToolpackMcpSuggestion[], extra: ToolpackMcpSuggestion[]): ToolpackMcpSuggestion[] {
	const out = [...base];
	for (const item of extra) {
		if (out.some((x) => x.name === item.name && (x.url || "") === (item.url || ""))) continue;
		out.push(item);
	}
	return out;
}

function pickBindSuggestion(
	specs: ToolpackMcpSpec[],
	suggestions: ToolpackMcpSuggestion[],
): ToolpackMcpSuggestion | undefined {
	const primaryIdx = specs.findIndex((s) => s.primary);
	if (primaryIdx >= 0 && suggestions[primaryIdx]) return suggestions[primaryIdx];
	return suggestions.find((s) => !s.alreadyBound) ?? suggestions[0];
}

function parseJsonSafe(raw: string | undefined): Record<string, unknown> {
	if (!raw) return {};
	try {
		const parsed = JSON.parse(raw);
		return parsed && typeof parsed === "object" && !Array.isArray(parsed)
			? (parsed as Record<string, unknown>)
			: {};
	} catch {
		return {};
	}
}

async function probeBinary(cmd: string, args: string[]): Promise<{ available: boolean; detail: string }> {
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

async function probeTcpHostPort(host: string, port: number, timeoutMs = 350): Promise<boolean> {
	return new Promise((resolve) => {
		const socket = new net.Socket();
		let settled = false;
		const finish = (ok: boolean) => {
			if (settled) return;
			settled = true;
			try {
				socket.destroy();
			} catch {
				// ignore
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

async function probeHttpEndpoint(endpointUrl: string, timeoutMs = 400): Promise<{ reachable: boolean; detail: string }> {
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

function createCodecTools() {
	const codecTransform = defineTool({
		name: "codec_transform",
		label: "Codec Transform",
		description:
			"Encode, decode, or format payloads locally without shell commands. Supports base64, base64url, url, hex, html, unicode, gzip_base64, json_pretty, json_minify.",
		parameters: Type.Object({
			op: Type.String({
				description:
					"Operation: base64_encode, base64_decode, base64url_encode, base64url_decode, url_encode, url_decode, hex_encode, hex_decode, html_encode, html_decode, unicode_escape, unicode_unescape, gzip_base64, ungzip_base64, json_pretty, json_minify",
			}),
			input: Type.String({ description: "Input text to transform." }),
		}),
		async execute(_toolCallId, params) {
			try {
				let output = "";
				switch (params.op) {
					case "base64_encode":
						output = Buffer.from(params.input, "utf8").toString("base64");
						break;
					case "base64_decode":
						output = Buffer.from(params.input.trim(), "base64").toString("utf8");
						break;
					case "base64url_encode":
						output = Buffer.from(params.input, "utf8").toString("base64url");
						break;
					case "base64url_decode":
						output = Buffer.from(params.input.trim(), "base64url").toString("utf8");
						break;
					case "url_encode":
						output = encodeURIComponent(params.input);
						break;
					case "url_decode":
						output = decodeURIComponent(params.input);
						break;
					case "hex_encode":
						output = Buffer.from(params.input, "utf8").toString("hex");
						break;
					case "hex_decode": {
						const cleaned = params.input.replace(/^0x/i, "").replace(/\s+/g, "");
						output = Buffer.from(cleaned, "hex").toString("utf8");
						break;
					}
					case "html_encode":
						output = params.input
							.replace(/&/g, "&amp;")
							.replace(/</g, "&lt;")
							.replace(/>/g, "&gt;")
							.replace(/"/g, "&quot;")
							.replace(/'/g, "&#39;");
						break;
					case "html_decode":
						output = params.input
							.replace(/&lt;/g, "<")
							.replace(/&gt;/g, ">")
							.replace(/&quot;/g, "\"")
							.replace(/&#39;/g, "'")
							.replace(/&amp;/g, "&");
						break;
					case "unicode_escape":
						output = Array.from(params.input)
							.map((ch) => {
								const code = ch.charCodeAt(0);
								return code > 127 ? `\\u${code.toString(16).padStart(4, "0")}` : ch;
							})
							.join("");
						break;
					case "unicode_unescape":
						output = params.input.replace(/\\u([0-9a-fA-F]{4})/g, (_m, hex) =>
							String.fromCharCode(parseInt(hex, 16)),
						);
						break;
					case "gzip_base64":
						output = zlib.gzipSync(Buffer.from(params.input, "utf8")).toString("base64");
						break;
					case "ungzip_base64":
						output = zlib.gunzipSync(Buffer.from(params.input.trim(), "base64")).toString("utf8");
						break;
					case "json_pretty":
						output = JSON.stringify(JSON.parse(params.input), null, 2);
						break;
					case "json_minify":
						output = JSON.stringify(JSON.parse(params.input));
						break;
					default:
						return {
							content: [{ type: "text", text: `Unsupported codec op: ${params.op}` }],
							details: { ok: false, op: params.op } as Record<string, unknown>,
							isError: true,
						};
				}
				return {
					content: [{ type: "text", text: output }],
					details: { ok: true, op: params.op, length: output.length } as Record<string, unknown>,
				};
			} catch (err) {
				return {
					content: [{ type: "text", text: `Codec transform error: ${err instanceof Error ? err.message : String(err)}` }],
					details: { ok: false, op: params.op } as Record<string, unknown>,
					isError: true,
				};
			}
		},
	});

	const codecHash = defineTool({
		name: "codec_hash",
		label: "Codec Hash",
		description: "Compute cryptographic hash or HMAC locally (md5, sha1, sha256, sha512, hmac_sha256).",
		parameters: Type.Object({
			algorithm: Type.String({ description: "md5, sha1, sha256, sha512, or hmac_sha256." }),
			input: Type.String({ description: "Input text to hash." }),
			key: Type.Optional(Type.String({ description: "Secret key when algorithm is hmac_sha256." })),
		}),
		async execute(_toolCallId, params) {
			try {
				let digest = "";
				const alg = params.algorithm.toLowerCase();
				if (alg === "hmac_sha256") {
					digest = crypto.createHmac("sha256", params.key ?? "").update(params.input, "utf8").digest("hex");
				} else if (alg === "md5" || alg === "sha1" || alg === "sha256" || alg === "sha512") {
					digest = crypto.createHash(alg).update(params.input, "utf8").digest("hex");
				} else {
					return {
						content: [{ type: "text", text: `Unsupported algorithm: ${params.algorithm}` }],
						details: { ok: false, algorithm: params.algorithm } as Record<string, unknown>,
						isError: true,
					};
				}
				return {
					content: [{ type: "text", text: digest }],
					details: { ok: true, algorithm: alg, digest } as Record<string, unknown>,
				};
			} catch (err) {
				return {
					content: [{ type: "text", text: `Hash failed: ${err instanceof Error ? err.message : String(err)}` }],
					details: { ok: false, algorithm: params.algorithm } as Record<string, unknown>,
					isError: true,
				};
			}
		},
	});

	const codecJwtDecode = defineTool({
		name: "codec_jwt_decode",
		label: "Codec JWT Decode",
		description: "Decode a JWT token header and payload without verification, flagging alg=none or missing/expired exp.",
		parameters: Type.Object({
			token: Type.String({ description: "Raw JWT token string (header.payload.signature)." }),
		}),
		async execute(_toolCallId, params) {
			const clean = params.token.replace(/^Bearer\s+/i, "").trim();
			const parts = clean.split(".");
			if (parts.length < 2) {
				return {
					content: [{ type: "text", text: "Invalid JWT format (expected at least 2 dot-separated segments)." }],
					details: { ok: false } as Record<string, unknown>,
					isError: true,
				};
			}
			try {
				const header = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8")) as Record<string, unknown>;
				const payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8")) as Record<string, unknown>;
				const notes: string[] = [];
				const alg = String(header.alg || "");
				if (alg.toLowerCase() === "none" || !alg) notes.push("WARNING: alg is missing or 'none'");
				if (!parts[2]) notes.push("WARNING: signature segment is empty");
				if (typeof payload.exp === "number") {
					const expired = payload.exp * 1000 < Date.now();
					notes.push(`exp=${new Date(payload.exp * 1000).toISOString()} (${expired ? "EXPIRED" : "VALID_TIME"})`);
				} else {
					notes.push("NOTE: no exp claim present");
				}
				const out = JSON.stringify({ header, payload, signatureLength: parts[2]?.length ?? 0, notes }, null, 2);
				return {
					content: [{ type: "text", text: out }],
					details: { ok: true, alg, notes } as Record<string, unknown>,
				};
			} catch (err) {
				return {
					content: [{ type: "text", text: `JWT decode error: ${err instanceof Error ? err.message : String(err)}` }],
					details: { ok: false } as Record<string, unknown>,
					isError: true,
				};
			}
		},
	});

	const codecRegexExtract = defineTool({
		name: "codec_regex_extract",
		label: "Codec Regex Extract",
		description: "Extract matching substrings or capture groups from text using a JavaScript RegExp (max 100 matches).",
		parameters: Type.Object({
			pattern: Type.String({ description: "RegExp pattern string." }),
			text: Type.String({ description: "Input text to scan." }),
			flags: Type.Optional(Type.String({ description: "RegExp flags, default 'g'." })),
		}),
		async execute(_toolCallId, params) {
			try {
				const flags = params.flags?.includes("g") ? params.flags : `${params.flags || ""}g`;
				const re = new RegExp(params.pattern, flags);
				const matches: Array<{ match: string; groups: string[]; index: number }> = [];
				let m: RegExpExecArray | null;
				while ((m = re.exec(params.text)) !== null && matches.length < 100) {
					matches.push({ match: m[0], groups: m.slice(1), index: m.index });
					if (m[0].length === 0) re.lastIndex += 1;
				}
				return {
					content: [{ type: "text", text: JSON.stringify({ count: matches.length, matches }, null, 2) }],
					details: { ok: true, count: matches.length } as Record<string, unknown>,
				};
			} catch (err) {
				return {
					content: [{ type: "text", text: `Regex error: ${err instanceof Error ? err.message : String(err)}` }],
					details: { ok: false } as Record<string, unknown>,
					isError: true,
				};
			}
		},
	});

	return [codecTransform, codecHash, codecJwtDecode, codecRegexExtract];
}

function createMobileEnvTool(config: Record<string, unknown>) {
	return defineTool({
		name: "mobile_env_check",
		label: "Mobile Env Check",
		description: "Check availability of adb, jadx, apktool, connected Android devices, and local IDA Pro MCP path.",
		parameters: Type.Object({}),
		async execute() {
			const [adb, jadx, apktool] = await Promise.all([
				probeBinary("adb", ["version"]),
				probeBinary("jadx", ["--version"]),
				probeBinary("apktool", ["--version"]),
			]);
			const idaPath = typeof config.idaMcpPath === "string" ? config.idaMcpPath.trim() : "";
			const idaExists = Boolean(idaPath && fs.existsSync(idaPath));
			let adbDevicesOutput = "(adb not available)";
			if (adb.available) {
				adbDevicesOutput = await new Promise<string>((resolve) => {
					execFile("adb", ["devices", "-l"], { timeout: 1500, windowsHide: true }, (err, stdout, stderr) => {
						if (err) resolve(stderr.trim() || err.message);
						else resolve(stdout.trim() || "(empty)");
					});
				});
			}
			const report = {
				adb,
				adbDevices: adbDevicesOutput,
				jadx,
				apktool,
				idaMcpPath: { path: idaPath, exists: idaExists },
				adbHost: String(config.adbHost || ""),
			};
			return {
				content: [{ type: "text", text: JSON.stringify(report, null, 2) }],
				details: report as unknown as Record<string, unknown>,
			};
		},
	});
}

function createHttpInspectTool(workspaceId: string, config: Record<string, unknown>) {
	return defineTool({
		name: "http_inspect",
		label: "HTTP Inspect",
		description:
			"Send a scope-checked HTTP/HTTPS request to an authorized target URL, optionally routing via configured proxy (e.g. Yakit/Burp).",
		parameters: Type.Object({
			url: Type.String({ description: "Target HTTP or HTTPS URL (validated against workspace scope.json)." }),
			method: Type.Optional(Type.String({ description: "HTTP method (GET, POST, PUT, DELETE, PATCH, HEAD, OPTIONS)." })),
			headers: Type.Optional(Type.Record(Type.String(), Type.String(), { description: "Optional request headers." })),
			body: Type.Optional(Type.String({ description: "Optional request body text." })),
			followRedirects: Type.Optional(Type.Boolean({ description: "If true, follow up to 5 scope-checked 30x redirects. Default false (returns raw 30x + Location header)." })),
			useProxy: Type.Optional(Type.Boolean({ description: "Override pack proxy setting for this request." })),
			timeoutMs: Type.Optional(Type.Number({ description: "Request timeout in milliseconds (default 10000, max 25000)." })),
		}),
		async execute(_toolCallId, params, signal) {
			const ws = getWorkspaceById(workspaceId);
			if (!ws) {
				return {
					content: [{ type: "text", text: "Workspace not found." }],
					details: { ok: false } as Record<string, unknown>,
					isError: true,
				};
			}

			const scopeCheck = checkUrlAgainstWorkspaceScope(ws, params.url);
			if (!scopeCheck.ok) {
				return {
					content: [{ type: "text", text: `Scope check blocked request: ${scopeCheck.reason}` }],
					details: { ok: false, blocked: true, reason: scopeCheck.reason } as Record<string, unknown>,
					isError: true,
				};
			}

			const method = (params.method || "GET").toUpperCase();
			const useProxy = params.useProxy !== undefined ? params.useProxy : Boolean(config.useProxy);
			const proxyUrl = typeof config.proxyUrl === "string" ? config.proxyUrl.trim() : "";
			const insecureTls = Boolean(config.insecureTls);
			const timeoutMs = Math.min(Math.max(Number(params.timeoutMs || 10000), 500), 25000);

			let dispatcher: Dispatcher | undefined;
			try {
				if (useProxy && proxyUrl) {
					dispatcher = new ProxyAgent({
						uri: proxyUrl,
						requestTls: { rejectUnauthorized: !insecureTls },
					});
				} else if (insecureTls) {
					dispatcher = new Agent({
						connect: { rejectUnauthorized: false },
					});
				}

				const ac = new AbortController();
				const timer = setTimeout(() => ac.abort(), timeoutMs);
				const onAbort = () => ac.abort();
				signal?.addEventListener("abort", onAbort, { once: true });

				try {
					const started = Date.now();
					const followRedirects = Boolean(params.followRedirects);
					let currentUrl = params.url;
					let currentMethod = method;
					const redirectChain: string[] = [];
					let res = await undiciFetch(currentUrl, {
						method: currentMethod,
						headers: params.headers,
						body: currentMethod === "GET" || currentMethod === "HEAD" ? undefined : params.body,
						redirect: "manual",
						dispatcher,
						signal: ac.signal,
					});

					while (followRedirects && res.status >= 300 && res.status < 400 && redirectChain.length < 5) {
						const loc = res.headers.get("location");
						if (!loc) break;
						const nextUrl = new URL(loc, currentUrl).toString();
						const hopScope = checkUrlAgainstWorkspaceScope(ws, nextUrl);
						if (!hopScope.ok) {
							return {
								content: [{ type: "text", text: `Scope check blocked redirect hop -> ${nextUrl}: ${hopScope.reason}` }],
								details: { ok: false, blocked: true, redirectChain, reason: hopScope.reason } as Record<string, unknown>,
								isError: true,
							};
						}
						redirectChain.push(`${res.status} -> ${nextUrl}`);
						currentUrl = nextUrl;
						if (res.status === 301 || res.status === 302 || res.status === 303) {
							currentMethod = "GET";
						}
						res = await undiciFetch(currentUrl, {
							method: currentMethod,
							headers: params.headers,
							redirect: "manual",
							dispatcher,
							signal: ac.signal,
						});
					}

					const elapsedMs = Date.now() - started;
					const rawText = await res.text();
					const truncated = rawText.length > 24_000;
					const bodyPreview = truncated ? `${rawText.slice(0, 24_000)}\n...[truncated ${rawText.length - 24_000} chars]` : rawText;
					const resHeaders: Record<string, string | string[]> = {};
					res.headers.forEach((v, k) => {
						if (k.toLowerCase() !== "set-cookie") resHeaders[k] = v;
					});
					const setCookies = typeof res.headers.getSetCookie === "function" ? res.headers.getSetCookie() : [];
					if (setCookies.length > 0) {
						resHeaders["set-cookie"] = setCookies;
					}

					const textOut = [
						`HTTP ${res.status} ${res.statusText} (${elapsedMs}ms)${useProxy && proxyUrl ? ` via ${proxyUrl}` : ""}`,
						...(redirectChain.length > 0 ? [`Redirect Chain: ${redirectChain.join(" | ")}`] : []),
						"",
						"Response Headers:",
						JSON.stringify(resHeaders, null, 2),
						"",
						"Response Body:",
						bodyPreview,
					].join("\n");

					return {
						content: [{ type: "text", text: textOut }],
						details: {
							ok: res.ok,
							status: res.status,
							elapsedMs,
							viaProxy: useProxy && proxyUrl ? proxyUrl : null,
							truncated,
						} as Record<string, unknown>,
					};
				} finally {
					clearTimeout(timer);
					signal?.removeEventListener("abort", onAbort);
				}
			} catch (err) {
				return {
					content: [{ type: "text", text: `HTTP inspect error: ${err instanceof Error ? err.message : String(err)}` }],
					details: { ok: false } as Record<string, unknown>,
					isError: true,
				};
			} finally {
				if (dispatcher && "close" in dispatcher && typeof dispatcher.close === "function") {
					void dispatcher.close();
				}
			}
		},
	});
}

/**
 * Raised by `bindRecommendedMcp` when a binding request cannot be satisfied for
 * a reason the caller should surface as a client error (HTTP 400).
 * Unknown pack/workspace is *not* an error — the manager returns `undefined`
 * so the route can answer 404.
 */
export type PackBindErrorCode = "pack_not_found" | "no_recommended_mcp";

export class PackBindError extends Error {
	readonly code: PackBindErrorCode;

	constructor(code: PackBindErrorCode, message?: string) {
		super(message ?? (code === "pack_not_found" ? "未找到该能力包" : "该能力包没有推荐 MCP 模板"));
		this.name = "PackBindError";
		this.code = code;
	}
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

function commandBasename(command: string): string {
	const normalized = command.replace(/\\/g, "/").trim().toLowerCase();
	const base = normalized.slice(normalized.lastIndexOf("/") + 1);
	return base.replace(/\.(exe|cmd|bat|com)$/i, "");
}

function isWslCommand(command: string): boolean {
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
async function checkWslBridge(wslExecutable: string, args: string[] | undefined): Promise<string[]> {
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
function serviceLabelForPort(port: number, fallback?: string): string {
	if (fallback) return fallback;
	if (port === 11432) return "Yakit";
	if (port === 9094 || port === 9095) return "x64dbg";
	return "本地 MCP 服务";
}

function parseLoopbackTarget(url: string | undefined): { host: string; port: number } | undefined {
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
function hasUnresolvedPlaceholder(value: string): boolean {
	return /%[A-Za-z_][A-Za-z0-9_]*%/.test(value) || /\$\{?[A-Za-z_][A-Za-z0-9_]*\}?/.test(value);
}

export class ToolpackManager {
	private getMergedState(
		workspaceId: string,
		defs: ResolvedToolpackDefinition[] = resolveToolpackDefinitions(),
	): Map<ToolpackId, { enabled: boolean; config: Record<string, unknown> }> {
		const rows = listWorkspaceToolpacks(workspaceId);
		const rowMap = new Map(rows.map((r) => [r.pack_id, r]));
		const stateMap = new Map<ToolpackId, { enabled: boolean; config: Record<string, unknown> }>();
		for (const def of defs) {
			const row = rowMap.get(def.id);
			const enabled = row ? Boolean(row.enabled) : def.defaultEnabled;
			const config = { ...def.defaultConfig, ...parseJsonSafe(row?.config_json) };
			stateMap.set(def.id, { enabled, config });
		}
		return stateMap;
	}

	async listWorkspaceToolpacks(workspaceId: string): Promise<ToolpackView[]> {
		const defs = resolveToolpackDefinitions();
		const stateMap = this.getMergedState(workspaceId, defs);
		const mcpServers = listMcpServersByWorkspace(workspaceId);

		const views = await Promise.all(
			defs.map(async (def): Promise<ToolpackView> => {
				const st = stateMap.get(def.id)!;
				const cfg = st.config;
				const probes: ToolpackProbeItem[] = [];
				let ready = true;
				let statusText = "就绪";
				let builtinBind: ToolpackMcpSuggestion | undefined;

				if (def.id === "codec-pack") {
					probes.push({ label: "内置运行时", available: true, detail: "Node Crypto / Zlib / JWT" });
					ready = true;
					statusText = st.enabled ? "已启用 (内置就绪)" : "未启用";
				} else if (def.id === "wmpf-pack") {
					const endpoint = String(cfg.endpoint || "http://127.0.0.1:18767/mcp").trim();
					const bindName = String(cfg.bindMcpName || "wmpf-workbench").trim();
					const authToken = String(cfg.authToken || "").trim();
					const probe = await probeHttpEndpoint(endpoint, 350);
					const bound = mcpServers.some(
						(s) => s.name === bindName || (s.transport === "http" && s.url === endpoint),
					);
					probes.push({ label: "WMPF MCP 端点", available: probe.reachable, detail: probe.detail });
					probes.push({
						label: "工作区 MCP 绑定",
						available: bound,
						detail: bound ? `已绑定 (${bindName})` : "尚未加入工作区 MCP",
					});
					ready = probe.reachable;
					statusText = !st.enabled
						? probe.reachable
							? "未启用 (端点在线)"
							: "未启用 (端点离线)"
						: probe.reachable
							? bound
								? "已启用并已接入 MCP"
								: "已启用 (请接入 HTTP MCP)"
							: "已启用 (等待 WMPF 服务启动)";
					builtinBind = {
						name: bindName,
						transport: "http",
						url: endpoint,
						headers: authToken ? { Authorization: `Bearer ${authToken}` } : undefined,
						alreadyBound: bound,
					};
				} else if (def.id === "mobile-re-pack") {
					const [adb, jadx, apktool] = await Promise.all([
						probeBinary("adb", ["version"]),
						probeBinary("jadx", ["--version"]),
						probeBinary("apktool", ["--version"]),
					]);
					const idaPath = String(cfg.idaMcpPath || "").trim();
					const idaExists = Boolean(idaPath && fs.existsSync(idaPath));
					const bindName = String(cfg.bindMcpName || "idapro-mcp").trim();
					const idaBound = mcpServers.some((s) => s.name === bindName);

					probes.push({ label: "adb", available: adb.available, detail: adb.detail });
					probes.push({ label: "jadx", available: jadx.available, detail: jadx.detail });
					probes.push({ label: "apktool", available: apktool.available, detail: apktool.detail });
					probes.push({
						label: "IDA Pro MCP",
						available: idaExists,
						detail: idaExists ? idaPath : "未找到路径",
					});

					const availCount = [adb.available, jadx.available, apktool.available, idaExists].filter(Boolean).length;
					ready = availCount > 0;
					statusText = st.enabled ? `已启用 (${availCount}/4 项工具可用)` : `未启用 (${availCount}/4 项工具可用)`;
					if (idaExists) {
						builtinBind = {
							name: bindName,
							transport: "stdio",
							command: "node",
							args: [idaPath],
							alreadyBound: idaBound,
						};
					}
				} else if (def.id === "http-pack") {
					const proxyUrl = String(cfg.proxyUrl || "http://127.0.0.1:8080").trim();
					const useProxy = Boolean(cfg.useProxy);
					let proxyOk = false;
					let proxyDetail = "直连模式";
					if (proxyUrl) {
						const probe = await probeHttpEndpoint(proxyUrl, 350);
						proxyOk = probe.reachable;
						proxyDetail = `${probe.detail}${useProxy ? " (代理开启)" : " (直连优先)"}`;
					}
					probes.push({ label: "代理监听", available: proxyOk, detail: proxyDetail });
					probes.push({ label: "scope.json 校验", available: true, detail: "强制范围检查" });
					ready = !useProxy || proxyOk;
					statusText = !st.enabled
						? "未启用"
						: useProxy
							? proxyOk
								? "已启用 (代理在线)"
								: "已启用 (代理端口未监听)"
							: "已启用 (直连模式)";
				}

				// Declarative external probes (also appended to merged builtin metadata).
				if (def.probeSpecs.length > 0) {
					const externalProbeResults = await Promise.all(
						def.probeSpecs.map((spec) => executeProbeSpec(spec, def.packDir, cfg)),
					);
					probes.push(...externalProbeResults);
					if (def.source === "external") {
						ready = externalProbeResults.some((p) => p.available);
						statusText = !st.enabled
							? ready
								? "未启用 (环境就绪)"
								: "未启用 (环境未就绪)"
							: ready
								? "已启用"
								: "已启用 (部分工具未就绪)";
					}
				} else if (def.source === "external") {
					ready = true;
					statusText = st.enabled ? "已启用" : "未启用";
				}

				const mcpSuggestions: ToolpackMcpSuggestion[] = [];
				if (builtinBind) mcpSuggestions.push(builtinBind);
				const externalSuggestions = def.mcpSpecs.map((spec) => toMcpSuggestion(spec, mcpServers));
				const mergedSuggestions = mergeMcpSuggestions(mcpSuggestions, externalSuggestions);

				let mcpBindSuggestion: ToolpackMcpSuggestion | undefined = builtinBind;
				if (!mcpBindSuggestion) {
					mcpBindSuggestion = pickBindSuggestion(def.mcpSpecs, externalSuggestions);
				} else {
					const primaryExternalIdx = def.mcpSpecs.findIndex((s) => s.primary);
					if (primaryExternalIdx >= 0 && externalSuggestions[primaryExternalIdx]) {
						mcpBindSuggestion = externalSuggestions[primaryExternalIdx];
					}
				}

				const view: ToolpackView = {
					id: def.id,
					name: def.name,
					description: def.description,
					category: def.category,
					enabled: st.enabled,
					defaultEnabled: def.defaultEnabled,
					config: cfg,
					probes,
					ready,
					statusText,
					tools: def.tools,
					source: def.source,
				};
				if (def.packPath) view.packPath = def.packPath;
				if (def.roleProfileId) view.roleProfileId = def.roleProfileId;
				if (def.nodeViewHint) view.nodeViewHint = def.nodeViewHint;
				if (def.skillDirs && def.skillDirs.length > 0) view.skillDirs = def.skillDirs;
				if (def.skillTags && def.skillTags.length > 0) view.skillTags = def.skillTags;
				if (def.kbCategories && def.kbCategories.length > 0) view.kbCategories = def.kbCategories;
				if (def.promptAddon) view.promptAddon = def.promptAddon;
				if (mergedSuggestions.length > 0) view.mcpSuggestions = mergedSuggestions;
				if (mcpBindSuggestion) view.mcpBindSuggestion = mcpBindSuggestion;
				return view;
			}),
		);

		return views;
	}

	async updateWorkspaceToolpack(
		workspaceId: string,
		packId: string,
		patch: { enabled?: boolean; config?: Record<string, unknown> },
	): Promise<ToolpackView | undefined> {
		const defs = resolveToolpackDefinitions();
		const def = defs.find((d) => d.id === packId);
		if (!def) return undefined;
		const stateMap = this.getMergedState(workspaceId, defs);
		const cur = stateMap.get(def.id)!;
		const nextEnabled = patch.enabled !== undefined ? patch.enabled : cur.enabled;
		const nextConfig = patch.config ? { ...cur.config, ...patch.config } : cur.config;
		upsertWorkspaceToolpack({
			workspace_id: workspaceId,
			pack_id: def.id,
			enabled: nextEnabled,
			config_json: JSON.stringify(nextConfig),
		});
		const all = await this.listWorkspaceToolpacks(workspaceId);
		return all.find((t) => t.id === def.id);
	}

	/** Recommended (portable, sanitised) MCP templates declared for a pack. */
	getRecommendedMcpTemplates(packId: string): McpPresetTemplate[] {
		return getPackMcpTemplates(packId);
	}

	/**
	 * One-click binding of a pack's recommended MCP server into the workspace.
	 *
	 * - Returns `undefined` when the workspace or the pack does not exist, so the
	 *   route can answer 404 without exception plumbing.
	 * - Throws `PackBindError("no_recommended_mcp")` when the pack has no template
	 *   (or `serverName` is not part of the pack's recommendation list) → HTTP 400.
	 * - Idempotent: an existing server with the same name (or, for HTTP, the same
	 *   URL) is reused and reported with `created: false`.
	 * - Always creates the entry as `enabled=1` with probe status `unverified`;
	 *   runtime gaps (missing binary, closed port, absent WSL distro, undefined
	 *   placeholder, non-persistable env) are reported in `pending` — never
	 *   reported as connected.
	 */
	async bindRecommendedMcp(
		workspaceId: string,
		packId: string,
		opts?: { serverName?: string },
	): Promise<{ binding: McpPresetBinding; toolpacks: ToolpackView[] } | undefined> {
		const workspace = getWorkspaceById(workspaceId);
		if (!workspace) return undefined;
		const defs = resolveToolpackDefinitions();
		const def = defs.find((d) => d.id === packId);
		if (!def) return undefined;

		const template = getPackMcpTemplate(packId, opts?.serverName);
		if (!template) {
			throw new PackBindError(
				"no_recommended_mcp",
				opts?.serverName
					? `能力包 ${packId} 的推荐清单中没有名为 ${opts.serverName} 的 MCP`
					: `能力包 ${packId} 没有推荐 MCP 模板`,
			);
		}

		const runtimeEnv = process.env;
		const pending: string[] = [];
		const notes: string[] = [];
		const pushPending = (message: string) => {
			if (!pending.includes(message)) pending.push(message);
		};

		let runtimeCommand: string | undefined;
		let runtimeKind: PortableCommandKind = "unresolved";
		let dbCommand: string | null = null;
		let dbArgs: string[] = [];
		let expandedEnv: Record<string, string> = {};

		if (template.transport === "stdio") {
			type Candidate = { command: string; args?: string[]; env?: Record<string, string>; description?: string };
			const candidates: Candidate[] = [];
			if (template.command) candidates.push({ command: template.command, args: template.args, env: template.env });
			for (const fallback of template.fallbacks ?? []) {
				if (fallback.command) {
					candidates.push({
						command: fallback.command,
						args: fallback.args,
						env: fallback.env ?? template.env,
						description: fallback.description,
					});
				}
			}

			let chosen: Candidate | undefined;
			for (let index = 0; index < candidates.length; index += 1) {
				const candidate = candidates[index];
				const resolution = resolvePortableCommand(candidate.command, runtimeEnv);
				if (resolution.kind === "unresolved") continue;
				chosen = candidate;
				runtimeKind = resolution.kind;
				runtimeCommand = resolution.command;
				if (index > 0) {
					notes.push(`主命令 ${template.command} 当前不可用，已回退到 ${candidate.command}`);
				}
				break;
			}

			if (!chosen) {
				const primary = template.command ?? template.name;
				runtimeKind = "unresolved";
				runtimeCommand = expandPortablePath(primary, runtimeEnv);
				chosen = candidates[0];
				if (primary.includes("/") || primary.includes("\\") || primary.startsWith("~")) {
					pushPending(
						`未找到 ${primary} 展开后的可执行文件；请安装 ${template.name} 或在 MCP 设置中手动填写路径`,
					);
				} else {
					pushPending(`未找到运行时 ${primary}，请安装并加入 PATH`);
				}
			}

			const commandTemplate = chosen?.command ?? template.command ?? "";
			dbCommand = expandPortablePath(commandTemplate, runtimeEnv);
			dbArgs = (chosen?.args ?? []).map((arg) => expandPortablePath(arg, runtimeEnv));
			expandedEnv = {};
			for (const [key, value] of Object.entries(chosen?.env ?? {})) {
				expandedEnv[key] = expandPortablePath(value, runtimeEnv);
			}

			if (runtimeKind === "builtin") {
				pushPending(
					`${template.name} 依赖 Handler 内置运行时（${dbCommand}），SecDeck 宿主无法直接启动；请在 Handler 中启用该服务，或改用本地可执行版本后在 MCP 设置中手动绑定`,
				);
			}

			if (runtimeKind === "resolved" && runtimeCommand && isWslCommand(commandTemplate)) {
				const wslPending = await checkWslBridge(runtimeCommand, dbArgs);
				for (const item of wslPending) pushPending(item);
			}

			// Runtime deps: skip the one that is the command itself.
			const ownBase = commandBasename(commandTemplate);
			for (const dep of template.requires ?? []) {
				if (commandBasename(dep) === ownBase) continue;
				const depResolution = resolvePortableCommand(dep, runtimeEnv);
				if (depResolution.kind === "unresolved") {
					pushPending(`未找到运行时 ${dep}，请安装并加入 PATH`);
				}
			}

			// Template placeholders that survived expansion (undefined env vars).
			for (const arg of dbArgs) {
				if (!hasUnresolvedPlaceholder(arg)) continue;
				const placeholder = arg.match(/%[A-Za-z_][A-Za-z0-9_]*%|\$\{?[A-Za-z_][A-Za-z0-9_]*\}?/)?.[0] ?? arg;
				const varName = placeholder.replace(/^[%$]\{?/, "").replace(/\}?$/, "").replace(/%$/, "");
				if (varName === "HANDLER_WEAPONS_DIR") {
					pushPending(
						`未设置环境变量 HANDLER_WEAPONS_DIR，无法定位 ${arg}；请设置该环境变量（指向含 mcp_triage_server.py 的目录），或在 MCP 设置中手动填写脚本路径`,
					);
				} else {
					pushPending(`参数 ${arg} 中的占位 ${placeholder} 未解析（环境变量 ${varName} 未设置）；请在 MCP 设置中手动填写`);
				}
			}
			for (const [key, value] of Object.entries(expandedEnv)) {
				if (hasUnresolvedPlaceholder(value)) {
					pushPending(`环境变量 ${key} 的值依赖未设置的占位（当前为 ${value}）；请设置对应环境变量后重新绑定或手动填写`);
				}
			}
		} else {
			const target = parseLoopbackTarget(template.url);
			const port = template.portHint ?? target?.port;
			const host = target?.host ?? "127.0.0.1";
			if (!template.url) {
				pushPending(`${template.name} 模板缺少 url，无法创建 HTTP 绑定`);
			} else if (port) {
				const listening = await probeTcpHostPort(host, port, 800);
				if (!listening) {
					const label = serviceLabelForPort(port, template.serviceName);
					pushPending(`请先启动 ${label} 并启用端口 ${port}（${host}:${port} 当前未监听）`);
				}
			}
		}

		// Idempotency: same name, or same loopback URL for HTTP transport.
		const existingServers = listMcpServersByWorkspace(workspaceId);
		const existing = existingServers.find(
			(server) =>
				server.name === template.name ||
				Boolean(template.transport === "http" && template.url && server.transport === "http" && server.url === template.url),
		);

		let serverId: string;
		let created = false;
		if (existing) {
			serverId = existing.id;
			notes.push("已存在同名或同 URL 的 MCP 条目，复用现有绑定（未重复创建）");
		} else {
			const persistedEnv: Record<string, string> = {};
			for (const [key, value] of Object.entries(expandedEnv)) {
				if (value && !hasUnresolvedPlaceholder(value)) {
					persistedEnv[key] = value;
				}
			}
			const row = insertMcpServer({
				workspace_id: workspaceId,
				name: template.name,
				transport: template.transport,
				command: template.transport === "stdio" ? dbCommand : null,
				args: template.transport === "stdio" ? dbArgs : [],
				env: template.transport === "stdio" ? persistedEnv : {},
				url: template.transport === "http" ? template.url ?? null : null,
				enabled: true,
			});
			serverId = row.id;
			created = true;
		}

		const binding: McpPresetBinding = {
			serverId,
			name: template.name,
			packId,
			transport: template.transport,
			created,
			pending,
			notes,
		};
		const toolpacks = await this.listWorkspaceToolpacks(workspaceId);
		return { binding, toolpacks };
	}

	createEnabledTools(workspaceId: string): ToolDefinition[] {
		const stateMap = this.getMergedState(workspaceId);
		const tools: ToolDefinition[] = [];
		if (stateMap.get("codec-pack")?.enabled) {
			tools.push(...(createCodecTools() as unknown as ToolDefinition[]));
		}
		const mobileSt = stateMap.get("mobile-re-pack");
		if (mobileSt?.enabled) {
			tools.push(createMobileEnvTool(mobileSt.config) as unknown as ToolDefinition);
		}
		const httpSt = stateMap.get("http-pack");
		if (httpSt?.enabled) {
			tools.push(createHttpInspectTool(workspaceId, httpSt.config) as unknown as ToolDefinition);
		}
		return tools;
	}

	getEnabledPromptAddon(
		workspaceId: string,
		focusPacks?: string[],
		opts?: { compact?: boolean },
	): string {
		const defs = resolveToolpackDefinitions();
		const stateMap = this.getMergedState(workspaceId, defs);
		const focusSet = focusPacks && focusPacks.length > 0 ? new Set(focusPacks) : null;
		const isPackActive = (packId: string) =>
			focusSet ? focusSet.has(packId) : Boolean(stateMap.get(packId)?.enabled);

		// Compact lean index for main combat sessions (cuts ~3KB boilerplate -> ~180 chars)
		// while preserving full domain SOP when focusPacks are explicitly scoped or compact=false.
		if (opts?.compact && !focusSet) {
			const enabledIds = defs.filter((d) => isPackActive(d.id)).map((d) => d.id);
			if (enabledIds.length === 0) return "";
			return [
				"<enabled_toolpacks>",
				`已启能力包：${enabledIds.join(", ")}（专项工具或方法论按需通过 tool_search / skill_search 查询；日常分析直接用 bash、文件工具与直连 MCP）。`,
				"</enabled_toolpacks>",
			].join("\n");
		}

		const mcpServers = listMcpServersByWorkspace(workspaceId);
		const activeNotes: string[] = [];
		if (isPackActive("codec-pack")) {
			activeNotes.push("- [codec-pack] 已启用：需要编解码/Hash/JWT/正则提取时可通过 tool_search 查找 codec_* 或直接使用 bash/Python。");
		}
		const wmpf = stateMap.get("wmpf-pack");
		if (isPackActive("wmpf-pack")) {
			activeNotes.push(
				`- [wmpf-pack] 已启用：端点 ${String(wmpf?.config.endpoint || "http://127.0.0.1:18767/mcp")}；若工作区已绑定 WMPF MCP，可直接调用其 mcp_* 工具开展小程序解包/逆向分析。`,
			);
		}
		if (isPackActive("mobile-re-pack")) {
			activeNotes.push("- [mobile-re-pack] 已启用：开展移动或二进制分析前可通过 tool_search 调用 mobile_env_check 核对 adb/jadx/apktool/IDA 环境。");
		}
		const http = stateMap.get("http-pack");
		if (isPackActive("http-pack")) {
			activeNotes.push(
				`- [http-pack] 已启用：可通过 http_inspect 发送受 scope.json 保护的 HTTP 请求（代理配置：${Boolean(http?.config.useProxy) ? String(http?.config.proxyUrl || "已启用") : "直连"}）。`,
			);
		}

		for (const def of defs) {
			if (!isPackActive(def.id)) continue;
			const isExternal = def.source === "external";
			const hasExtensionMeta = Boolean(
				def.promptAddon ||
					def.mcpSpecs.length > 0 ||
					(def.skillDirs && def.skillDirs.length > 0) ||
					(def.kbCategories && def.kbCategories.length > 0) ||
					def.nodeViewHint,
			);
			if (!isExternal && !hasExtensionMeta) continue;

			const parts: string[] = [];
			if (def.promptAddon) parts.push(def.promptAddon.trim());
			else if (isExternal) parts.push(`${def.name}${def.description ? `：${def.description}` : ""}`);
			if (def.roleProfileId) parts.push(`推荐角色预设: ${def.roleProfileId}`);
			if (def.tools.length > 0) parts.push(`可用工具: ${def.tools.join(", ")}`);
			const suggestions = def.mcpSpecs.map((spec) => toMcpSuggestion(spec, mcpServers));
			if (suggestions.length > 0) {
				parts.push(
					`MCP 建议: ${suggestions
						.map((s) => `${s.name}(${s.alreadyBound ? "已绑定" : "未绑定"})`)
						.join(", ")}`,
				);
			}
			if (def.skillDirs && def.skillDirs.length > 0) parts.push(`技能目录: ${def.skillDirs.join(", ")}`);
			if (def.kbCategories && def.kbCategories.length > 0) parts.push(`KB 分类: ${def.kbCategories.join(", ")}`);
			if (def.nodeViewHint) parts.push(`画布提示: ${def.nodeViewHint}`);
			const prefix = isExternal ? `- [${def.id}] ` : `- [${def.id} 扩展] `;
			activeNotes.push(prefix + parts.filter(Boolean).join("；"));
		}

		if (activeNotes.length === 0) return "";
		return ["<enabled_toolpacks>", ...activeNotes, "</enabled_toolpacks>"].join("\n");
	}

	buildPromptAddon(workspaceId: string): string {
		return this.getEnabledPromptAddon(workspaceId);
	}
}

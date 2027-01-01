// External toolpack manifest scanning, parsing and normalization.
// Declarative packs under the SEC arsenal `packs/` directory are normalized
// here and merged onto the builtin toolpack definitions. Leaf module: it only
// depends on config + probe-utils and never on toolpack-manager.ts.
import fs from "node:fs";
import path from "node:path";
import { getArsenalPaths, IDAPRO_MCP_PATH } from "../config.js";
import { asRecord, asTrimmedString, type ToolpackProbeItem, type ToolpackProbeSpec } from "./probe-utils.js";

// Builtin literal ids are kept as autocomplete hints while allowing any
// declaratively loaded external pack id at runtime.
export type BuiltinToolpackId = "codec-pack" | "wmpf-pack" | "mobile-re-pack" | "http-pack";
export type ToolpackId = BuiltinToolpackId | (string & {});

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

export interface ToolpackDefinition {
	id: ToolpackId;
	name: string;
	description: string;
	category: ToolpackView["category"];
	defaultEnabled: boolean;
	defaultConfig: Record<string, unknown>;
	tools: string[];
}

export interface ToolpackMcpSpec {
	name: string;
	transport?: "http" | "stdio";
	url?: string;
	command?: string;
	args?: string[];
	headers?: Record<string, string>;
	primary?: boolean;
}

export interface ResolvedToolpackDefinition extends ToolpackDefinition {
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

export function resolveToolpackDefinitions(): ResolvedToolpackDefinition[] {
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

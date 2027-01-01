import fs from "node:fs";
import type { ToolDefinition } from "@mariozechner/pi-coding-agent";
import {
	getWorkspaceById,
	insertMcpServer,
	listMcpServersByWorkspace,
	listWorkspaceToolpacks,
	upsertWorkspaceToolpack,
} from "./db.js";
import { getPackMcpTemplate, getPackMcpTemplates, type McpPresetTemplate } from "./mcp-presets.js";
import type { McpPresetBinding } from "./types-mcp.js";
import { prepareMcpBinding } from "./toolpacks/bind-preflight.js";
import { createCodecTools, createHttpInspectTool, createMobileEnvTool } from "./toolpacks/builtin-tools.js";
import {
	resolveToolpackDefinitions,
	type ResolvedToolpackDefinition,
	type ToolpackId,
	type ToolpackMcpSpec,
	type ToolpackMcpSuggestion,
	type ToolpackView,
} from "./toolpacks/manifest-loader.js";
import {
	executeProbeSpec,
	expandHomePath,
	hasUnresolvedPlaceholder,
	probeBinary,
	probeHttpEndpoint,
	type ToolpackProbeItem,
} from "./toolpacks/probe-utils.js";

// Public types stay importable from the original module path; their declarations
// live in the leaf toolpack modules so nothing has to import this file back.
export type { BuiltinToolpackId, ToolpackId, ToolpackMcpSuggestion, ToolpackView } from "./toolpacks/manifest-loader.js";
export type { ToolpackProbeItem } from "./toolpacks/probe-utils.js";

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

		// Resolve portable commands/env and collect every runtime gap as `pending`
		// (missing binary, closed loopback port, absent WSL distro, placeholders).
		const { pending, notes, dbCommand, dbArgs, expandedEnv } = await prepareMcpBinding(template, process.env);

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

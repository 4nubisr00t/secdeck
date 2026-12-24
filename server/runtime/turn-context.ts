import type { ExtensionFactory } from "@mariozechner/pi-coding-agent";
import { buildWorkspaceMemoryPrompt } from "../memory-store.js";
import { type OpsGraphManager, PENTEST_PHASES } from "../ops-graph.js";
import { getEffectiveRoleProfile } from "../role-profiles.js";
import type { SkillRegistry } from "../skill-registry.js";
import type { ToolpackManager } from "../toolpack-manager.js";

export interface TurnContextOptions {
	workspaceId: string;
	getRoleProfileId: () => string;
	focusPacks?: string[];
	includeBlackboard: boolean;
	opsGraph: OpsGraphManager;
	toolpackManager: ToolpackManager;
	skillRegistry?: SkillRegistry;
}

/**
 * Builds the STATIC, byte-immutable system prompt addendum for a session.
 * MUST NOT contain mutable blackboard counts, live node lists, or dynamic memory facts
 * so LLM KV prefix caching (Anthropic / DeepSeek / OpenAI) achieves near-100% cache hit rate.
 */
export function buildStaticSystemAddendum(opts: {
	workspaceId: string;
	roleProfileId: string;
	focusPacks?: string[];
	includeBlackboard: boolean;
	toolpackManager: ToolpackManager;
}): string {
	const profile = getEffectiveRoleProfile(opts.roleProfileId);
	const toolpacksAddon = opts.toolpackManager.getEnabledPromptAddon(opts.workspaceId, opts.focusPacks);
	const blocks: string[] = [
		`<execution_archetype id="${profile.id}" name="${profile.name}">\n${profile.promptAddon}\n</execution_archetype>`,
	];

	if (toolpacksAddon) {
		blocks.push(toolpacksAddon);
	}

	if (opts.includeBlackboard) {
		blocks.push(
			[
				"<blackboard_discipline>",
				"- 统一黑板写入：使用 `canvas_upsert_node` 记录资产/假设/验证/漏洞（支持双轨字段），`canvas_record_capability` 沉淀已获凭据/密钥/偏移/原语，`canvas_update_frontier` 维护攻击面覆盖矩阵，`canvas_group_nodes` 折叠已收敛子分支。",
				"- 知识与工具优先：遇到陌生组件/漏洞先查 `skill_search` / `kb_search`；需要浏览器、IDA/WMPF/Yakit MCP、编解码、记忆或工作流等非核心工具时先调 `tool_search` 再用 `tool_invoke` 执行。",
				"- 证据纪律：未独立复现的发现只能标为 `hypothesis` / `signal`；只有附带可复现证据（命令输出、HTTP 回包、调试寄存器或源码行号）才可标记为 `confirmed`。",
				"</blackboard_discipline>",
			].join("\n"),
		);
	}

	return blocks.join("\n\n");
}

/**
 * Builds the DYNAMIC per-turn blackboard context injected ephemerally at the tail
 * of the LLM `messages[]` array via Pi's `context` hook (never persisted to JSONL,
 * never invalidates the static system prompt KV cache prefix).
 */
export function buildEphemeralTurnContext(opts: {
	workspaceId: string;
	includeBlackboard: boolean;
	opsGraph: OpsGraphManager;
	skillRegistry?: SkillRegistry;
}): string {
	const sections: string[] = [];

	if (opts.includeBlackboard) {
		const scope = opts.opsGraph.getScopeConfig(opts.workspaceId);
		const graph = opts.opsGraph.getWorkspaceGraph(opts.workspaceId);
		const phaseDef = PENTEST_PHASES.find((p) => p.id === graph.currentPhase) ?? PENTEST_PHASES[0];

		const priorityRank: Record<string, number> = { high: 0, medium: 1, low: 2 };
		const topAssets = graph.nodes
			.filter((n) => n.node_type === "asset")
			.slice(0, 8)
			.map((a) => `  - [${a.id}] ${a.label} (${a.subtype || "asset"}, ${a.status})`);

		const openIntents = graph.nodes
			.filter((n) => n.node_type === "intent" && (n.status === "pending" || n.status === "in_progress"))
			.sort((a, b) => (priorityRank[a.priority || "medium"] ?? 1) - (priorityRank[b.priority || "medium"] ?? 1))
			.slice(0, 6)
			.map((i) => `  - [${i.id}] (${i.priority || "medium"}) ${i.label} [${i.status}]`);

		const activeFindings = graph.nodes
			.filter((n) => n.node_type === "finding" && n.status !== "false_positive")
			.slice(0, 8)
			.map((f) => `  - [${f.id}] [${f.severity || "info"}] ${f.label} (${f.status})`);

		const ruledOut = graph.nodes
			.filter((n) => n.node_type === "finding" && (n.status === "false_positive" || n.status === "dead_end"))
			.slice(0, 5)
			.map((f) => `  - ${f.label}`);

		const pinnedCaps = (graph.capabilities ?? [])
			.filter((c) => c.status === "active")
			.slice(0, 8)
			.map((c) => `  - [${c.kind}] ${c.holder} ${c.verb} ${c.object}${c.value_summary ? ` (${c.value_summary})` : ""}`);

		const openFrontier = (graph.frontier ?? [])
			.filter((f) => f.state === "untested" || f.state === "running")
			.slice(0, 6)
			.map((f) => `  - ${f.surface} :: ${f.risk_area}${f.vector ? ` [${f.vector}]` : ""} (${f.state})`);

		const lines: string[] = [
			"<turn_blackboard_context>",
			`- 当前阶段：【${phaseDef.label}】(${phaseDef.id}) | 授权域名 [${scope.allowedDomains.join(", ")}] | 授权IP [${scope.allowedIPs.join(", ")}] | 种子 [${scope.seedTargets.join(", ") || "无"}]`,
			`- 实时黑板：资产 ${graph.stats.assetsTotal}（覆盖 ${graph.stats.assetsCovered}），待测意图 ${graph.stats.intentsOpen}，已证实漏洞 ${graph.stats.findingsConfirmed}，疑似线索 ${graph.stats.findingsHypothesis}，可用能力原语 ${graph.stats.capabilitiesActive ?? pinnedCaps.length}，待测前沿 ${graph.stats.frontierOpen ?? openFrontier.length}`,
		];

		if (pinnedCaps.length > 0) lines.push("- 已有可复用能力原语（能力账本）：", ...pinnedCaps);
		if (topAssets.length > 0) lines.push("- 已落盘关键资产：", ...topAssets);
		if (openFrontier.length > 0) lines.push("- 未测攻击面前沿：", ...openFrontier);
		if (openIntents.length > 0) lines.push("- 高优待测意图：", ...openIntents);
		if (activeFindings.length > 0) lines.push("- 已有漏洞/线索：", ...activeFindings);
		if (ruledOut.length > 0) lines.push("- 已排除误报/死胡同（勿重复验证）：", ...ruledOut);

		if (opts.skillRegistry) {
			const assetContextText = graph.nodes
				.filter((n) => n.node_type === "asset" || n.node_type === "intent")
				.map((n) => `${n.subtype} ${n.label} ${n.summary}`)
				.join(" ");
			const recSkills = opts.skillRegistry.recommendSkillsForContext(opts.workspaceId, assetContextText, 4);
			if (recSkills.length > 0) {
				lines.push(
					"- 命中目标特征的推荐技能（可调 skill_read 加载）：",
					...recSkills.map((s) => `  - ${s.name}: ${s.description.slice(0, 90)}`),
				);
			}
		}

		lines.push("</turn_blackboard_context>");
		sections.push(lines.join("\n"));
	}

	const memBlock = buildWorkspaceMemoryPrompt(opts.workspaceId);
	if (memBlock) {
		sections.push(memBlock);
	}

	return sections.join("\n\n");
}

/**
 * Unified prompt-cache-safe extension factory:
 * 1. `before_agent_start`: appends ONLY the immutable static prefix to `systemPrompt`.
 * 2. `context`: appends fresh live blackboard + workspace memory as an ephemeral
 *    tail message for that LLM call without touching `systemPrompt` or JSONL history.
 */
export function createTurnContextExtensionFactory(opts: TurnContextOptions): ExtensionFactory {
	// Capture static addendum once per session lifecycle to guarantee byte-identical prefix
	const cachedStaticByRole = new Map<string, string>();
	const getStaticAddendum = () => {
		const roleId = opts.getRoleProfileId();
		let cached = cachedStaticByRole.get(roleId);
		if (cached === undefined) {
			cached = buildStaticSystemAddendum({
				workspaceId: opts.workspaceId,
				roleProfileId: roleId,
				focusPacks: opts.focusPacks,
				includeBlackboard: opts.includeBlackboard,
				toolpackManager: opts.toolpackManager,
			});
			cachedStaticByRole.set(roleId, cached);
		}
		return cached;
	};

	return (pi) => {
		pi.on("before_agent_start", (event) => {
			const addendum = getStaticAddendum();
			if (!addendum) return undefined;
			return {
				systemPrompt: `${event.systemPrompt}\n\n${addendum}`,
			};
		});

		pi.on("context", (event) => {
			const dynamicText = buildEphemeralTurnContext({
				workspaceId: opts.workspaceId,
				includeBlackboard: opts.includeBlackboard,
				opsGraph: opts.opsGraph,
				skillRegistry: opts.skillRegistry,
			});
			if (!dynamicText) return undefined;

			// Filter out any previously injected ephemeral turn context just in case
			const cleanMessages = event.messages.filter(
				(m) => !(m.role === "custom" && (m as { customType?: string }).customType === "secdeck-turn-context"),
			);

			return {
				messages: [
					...cleanMessages,
					{
						role: "custom" as const,
						customType: "secdeck-turn-context",
						content: dynamicText,
						display: false,
						timestamp: Date.now(),
					},
				],
			};
		});
	};
}

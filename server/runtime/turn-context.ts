import type { ExtensionFactory } from "@mariozechner/pi-coding-agent";
import { buildBoardDeltaPrompt } from "../board-protocol.js";
import { applyEpochObservationMasking, buildCommanderHandoverReminder } from "../compaction-guard.js";
import { getAppSetting, getWorkspaceBoardRev } from "../db.js";
import { buildEnvFingerprintPrompt } from "../env-fingerprint.js";
import { parseNodeHumanHints } from "../graph-projection.js";
import type { McpManager } from "../mcp-manager.js";
import { type OpsGraphManager } from "../ops-graph.js";
import { NATURAL_FISSION_PROMPT, getEffectiveRoleProfile } from "../role-profiles.js";
import type { SkillRegistry, SkillTier } from "../skill-registry.js";
import type { ToolpackManager } from "../toolpack-manager.js";
import { buildLocalToolsManifest } from "../tools-manifest.js";

export interface TurnContextOptions {
	workspaceId: string;
	sessionId?: string | null;
	runId?: string | null;
	workspaceRootDir?: string;
	execBackend?: string;
	wslDistro?: string;
	dockerContainer?: string;
	getRoleProfileId: () => string;
	/** Explicit hierarchy tier for role-tiered skill index (starter=0, leader<=12, worker<=2). */
	hierarchyTier?: SkillTier;
	/** Optional domain specialization (reverse / pwn / web / crypto / mobile / misc). */
	domain?: string;
	/** Optional task text for task-matched worker skill pointer selection. */
	taskQuery?: string;
	focusPacks?: string[];
	includeBlackboard: boolean;
	opsGraph: OpsGraphManager;
	toolpackManager: ToolpackManager;
	skillRegistry?: SkillRegistry;
	mcpManager?: McpManager;
	getDirectToolNames?: () => Set<string>;
}

/**
 * Builds the STATIC, byte-immutable system prompt addendum for a session.
 * MUST NOT contain mutable blackboard counts, live node lists, or dynamic memory facts
 * so LLM KV prefix caching (Anthropic / DeepSeek / OpenAI) achieves near-100% cache hit rate.
 */
export function buildStaticSystemAddendum(opts: {
	workspaceId: string;
	roleProfileId: string;
	workspaceRootDir?: string;
	execBackend?: string;
	wslDistro?: string;
	dockerContainer?: string;
	hierarchyTier?: SkillTier;
	domain?: string;
	taskQuery?: string;
	focusPacks?: string[];
	includeBlackboard: boolean;
	toolpackManager: ToolpackManager;
	skillRegistry?: SkillRegistry;
}): string {
	const hasExplicitFocus = Boolean(opts.focusPacks && opts.focusPacks.length > 0);
	// Unified tree doctrine is byte-identical for Root and every child. Legacy tier/domain/task/focus
	// pointers are only rendered when explicitly requested by direct legacy callers/tests.
	const legacySkillRequest = Boolean(opts.hierarchyTier || opts.domain || opts.taskQuery || hasExplicitFocus);
	const profile = getEffectiveRoleProfile(opts.roleProfileId);
	// Pack-as-Pure-Router (v4): normal sessions receive 0 Pack prose; only explicit focus-scoped
	// domain subagents receive focused pack instructions. Skills are injected as a role-tiered index.
	const toolpacksAddon = hasExplicitFocus
		? opts.toolpackManager.getEnabledPromptAddon(opts.workspaceId, opts.focusPacks, {
				compact: false,
			})
		: "";
	const effectiveTier: SkillTier = opts.hierarchyTier ?? "worker";
	const roleSkillIndex = legacySkillRequest && opts.skillRegistry
		? opts.skillRegistry.buildRoleSkillIndex(opts.workspaceId, {
				tier: effectiveTier,
				domain: opts.domain,
				taskQuery: opts.taskQuery,
			})
		: "";
	const envFingerprint = buildEnvFingerprintPrompt({
		workspaceRootDir: opts.workspaceRootDir,
		execBackend: opts.execBackend,
		wslDistro: opts.wslDistro,
		dockerContainer: opts.dockerContainer,
	});
	const localToolsManifest = buildLocalToolsManifest({
		workspaceRootDir: opts.workspaceRootDir,
		execBackend: opts.execBackend,
	});
	const blocks: string[] = [`<tree_doctrine>\n${NATURAL_FISSION_PROMPT}\n</tree_doctrine>`];
	if (legacySkillRequest) {
		blocks.push(`<execution_archetype id="${profile.id}" name="${profile.name}">\n${profile.promptAddon}\n</execution_archetype>`);
	}

	if (envFingerprint) {
		blocks.push(envFingerprint);
	}
	if (localToolsManifest) {
		blocks.push(localToolsManifest);
	}
	if (roleSkillIndex) {
		blocks.push(roleSkillIndex);
	}
	if (toolpacksAddon) {
		blocks.push(toolpacksAddon);
	}

	if (opts.includeBlackboard) {
		blocks.push(
			[
				"<working_rhythm_and_canvas_discipline>",
				"- **自主打穿到底**：默认一路推进到最终可验证目标，不要在常规微阶段停下来等确认；仅在硬阻塞（缺凭据/环境不可达/所有方向均证伪）时向用户求助。",
				"- **过程透明、严禁全程哑巴**：每完成一个关键微阶段，顺带用 1 句简短中文同步当前判断与下一步动作，不要连续静默跑十几轮不吐字。",
				"- **实测优先于脑内空想**：遇到状态机、加壳、偏移、算法或运行时行为，立刻写短脚本或在 `bash`/`pwndbg-mcp` 中实测，严禁长时间脑内空转模拟；大输出会自动落盘 `.scratch/tool_outputs/`，按需 `grep`/`read` 即可。",
				"- **画布同步（零文秘负担）**：关键原语与阶段成果通过 `board_commit_fact` / 画布工具落盘到共享画布，无需填表式全量维护，专注解题与实测验证即可（除非用户明确要求编辑画布）。分支的双重角色：画布分支既可挂载子代理，也是人类随时写下人工 Hint/裁决的入口——一旦下方注入了人工 Hint 或裁决，具最高优先级，必须第一时间响应。",
				"- **单兵（CTF/单目标深挖）与集群（SRC/多攻击面）调配**：默认单点起步直接执刀（零多余指挥开销），遇到高噪批量静态探索、并行假设分支或独立复核时按需 `subagent_spawn` / `subagent_fork` 扩编（默认后台并行）；子代理自身也可按需继续递归派生分工深挖。",
				"</working_rhythm_and_canvas_discipline>",
			].join("\n"),
		);
	}

	return blocks.join("\n\n");
}

const MCP_HIGHLIGHT_PATTERN =
	/(?:import_file|analyze_program|analysis_status|list_project_files|get_decompilation|decompile|search_decompilation|get_functions|get_strings|get_symbols|find_cross_references|xref|read_memory|list_imports|call_graph|call_tree|load_executable|execute_command|debug_run|debug_continue|breakpoint_set|inspect_registers|inspect_memory|telescope|vmmap|canary|got_plt|cyclic_gen|cyclic_find|send_to_process|send_bytes_to_process|read_from_process|start_debug|launch|attach|execute_gdb|gdb|heap|challenge|submit|instance|flag|search|list)/i;

function pickHighlightedMcpToolNames(toolNames: string[], limit = 12): string[] {
	const highlighted = toolNames.filter((name) => MCP_HIGHLIGHT_PATTERN.test(name));
	const rest = toolNames.filter((name) => !MCP_HIGHLIGHT_PATTERN.test(name));
	return [...highlighted, ...rest].slice(0, limit);
}

/**
 * Builds the DYNAMIC per-turn blackboard context injected ephemerally at the tail
 * of the LLM `messages[]` array via Pi's `context` hook (never persisted to JSONL,
 * never invalidates the static system prompt KV cache prefix).
 */
export function buildEphemeralTurnContext(opts: {
	workspaceId: string;
	sessionId?: string | null;
	workspaceRootDir?: string;
	includeBlackboard: boolean;
	opsGraph: OpsGraphManager;
	skillRegistry?: SkillRegistry;
	mcpManager?: McpManager;
	directToolNames?: Set<string>;
}): string {
	const sections: string[] = [];

	if (opts.includeBlackboard) {
		const scope = opts.opsGraph.getScopeConfig(opts.workspaceId);
		const graph = opts.opsGraph.getWorkspaceGraph(
			opts.workspaceId,
			opts.sessionId ? { sessionId: opts.sessionId, scopeMode: "session" } : undefined,
		);

		const priorityRank: Record<string, number> = { high: 0, medium: 1, low: 2 };
		const topAssets = graph.nodes
			.filter((n) => n.node_type === "asset")
			.slice(0, 8)
			.map((a) => `  - [${a.id}] ${a.label} (${a.subtype || "asset"}, ${a.status})`);

		const closedIntentStatuses = new Set([
			"completed",
			"confirmed",
			"verified_poc",
			"dropped",
			"dead_end",
			"false_positive",
			"disabled",
			"out_of_scope",
		]);
		const openIntents = graph.nodes
			.filter(
				(n) =>
					n.node_type === "intent" &&
					!closedIntentStatuses.has(n.status) &&
					n.human_verdict !== "refuted" &&
					n.human_verdict !== "waived",
			)
			.sort((a, b) => (priorityRank[a.priority || "medium"] ?? 1) - (priorityRank[b.priority || "medium"] ?? 1))
			.slice(0, 6)
			.map((i) => `  - [${i.id}] (${i.priority || "medium"}) ${i.label} [${i.status}]`);

		const activeFindings = graph.nodes
			.filter((n) => n.node_type === "finding" && n.status !== "false_positive")
			.slice(0, 8)
			.map((f) => `  - [${f.id}] [${f.severity || "info"}] ${f.label} (${f.status})`);

		const ruledOut = graph.nodes
			.filter(
				(n) =>
					n.human_verdict === "refuted" ||
					((n.node_type === "finding" || n.node_type === "intent" || n.node_type === "analysis") &&
						(n.status === "false_positive" || n.status === "dead_end")),
			)
			.slice(0, 6)
			.map((f) => `  - [${f.id}] ${f.label}${f.human_verdict === "refuted" ? "（人工证伪）" : ""}`);

		const activeNodeHints: Array<{
			nodeId: string;
			nodeLabel: string;
			author: "human" | "planner";
			text: string;
			createdAt: number;
		}> = [];
		for (const node of graph.nodes) {
			const hints = parseNodeHumanHints(node.human_hints_json);
			for (const hint of hints) {
				if (!hint.active) continue;
				activeNodeHints.push({
					nodeId: node.id,
					nodeLabel: node.label,
					author: hint.author,
					text: hint.text,
					createdAt: hint.created_at,
				});
			}
		}
		activeNodeHints.sort((a, b) => {
			const rankA = a.author === "human" ? 0 : 1;
			const rankB = b.author === "human" ? 0 : 1;
			if (rankA !== rankB) return rankA - rankB;
			return b.createdAt - a.createdAt;
		});
		const topHumanHints = activeNodeHints.slice(0, 10);

		const VERDICT_GUIDE: Record<string, string> = {
			confirmed: "已确认（优先沿此分支推进）",
			refuted: "已证伪（停止投入，勿作为前提）",
			waived: "已跳过（暂不处理）",
		};
		const humanVerdicts = graph.nodes
			.filter(
				(n) =>
					n.human_verdict === "confirmed" ||
					n.human_verdict === "refuted" ||
					n.human_verdict === "waived",
			)
			.sort((a, b) => b.updated_at - a.updated_at)
			.slice(0, 8)
			.map((n) => `  - [${n.id}] ${n.label} → 人工裁决：${VERDICT_GUIDE[n.human_verdict] || n.human_verdict}`);

		const pinnedCaps = (graph.capabilities ?? [])
			.filter((c) => c.status === "active")
			.slice(0, 8)
			.map((c) => `  - [${c.kind}] ${c.holder} ${c.verb} ${c.object}${c.value_summary ? ` (${c.value_summary})` : ""}`);

		const openFrontier = (graph.frontier ?? [])
			.filter((f) => f.state === "untested" || f.state === "running")
			.slice(0, 6)
			.map((f) => `  - ${f.surface} :: ${f.risk_area}${f.vector ? ` [${f.vector}]` : ""} (${f.state})`);

		const hasSignal =
			topHumanHints.length > 0 ||
			humanVerdicts.length > 0 ||
			pinnedCaps.length > 0 ||
			activeFindings.length > 0 ||
			topAssets.length > 0 ||
			openIntents.length > 0 ||
			ruledOut.length > 0 ||
			openFrontier.length > 0 ||
			Boolean(scope.enabled);

		if (hasSignal) {
			const lines: string[] = ["<turn_blackboard_context>"];
			if (scope.enabled) {
				lines.push(
					`- 授权范围已启（${scope.strictMode ? "严格" : "宽松"}）：域名 [${scope.allowedDomains.join(", ")}] | IP [${scope.allowedIPs.join(", ")}]`,
				);
			}
			if (topHumanHints.length > 0) {
				lines.push(
					"- **[最高优先级] 画布节点人工 Hint / 标记提醒（必须优先响应）**：",
					...topHumanHints.map(
						(h) => `  - [${h.author === "human" ? "HUMAN" : "PLANNER"} @ ${h.nodeLabel} (${h.nodeId})]: ${h.text}`,
					),
				);
			}
			if (humanVerdicts.length > 0) {
				lines.push("- **[最高优先级] 画布节点人工裁决**：", ...humanVerdicts);
			}
			if (pinnedCaps.length > 0) lines.push("- 已有关键原语：", ...pinnedCaps.slice(0, 6));
			if (topAssets.length > 0) lines.push("- 已识别资产：", ...topAssets.slice(0, 5));
			if (activeFindings.length > 0) lines.push("- 已有漏洞/线索：", ...activeFindings.slice(0, 5));
			if (openIntents.length > 0) lines.push("- 待测意图：", ...openIntents.slice(0, 4));
			if (ruledOut.length > 0) lines.push("- 已排除死胡同（勿重复）：", ...ruledOut.slice(0, 4));
			if (openFrontier.length > 0) lines.push("- 未测前沿：", ...openFrontier.slice(0, 4));
			lines.push("</turn_blackboard_context>");
			sections.push(lines.join("\n"));
		}
	}

	if (opts.mcpManager) {
		const connectedServers = opts.mcpManager.getConnectedServerSummaries(opts.workspaceId);
		if (connectedServers.length > 0) {
			const mcpLines: string[] = [
				"<connected_mcp_servers>",
				"- 已连通 MCP（直连工具直接调；其余按需 `tool_search` + `tool_invoke`）：",
			];
			let hasDecompiler = false;
			let hasGhidra = false;
			let hasDebugger = false;
			const directSet = opts.directToolNames;
			for (const srv of connectedServers) {
				const fmt = (name: string) => {
					const sig = srv.toolSignatures?.[name];
					return sig ? `${name}${sig}` : name;
				};
				if (directSet && directSet.size > 0) {
					const directTools = srv.toolNames.filter((n) => directSet.has(n));
					const deferredSamples = pickHighlightedMcpToolNames(
						srv.toolNames.filter((n) => !directSet.has(n)),
						6,
					);
					const parts: string[] = [];
					if (directTools.length > 0) parts.push(`直连: ${directTools.map(fmt).join(", ")}`);
					if (deferredSamples.length > 0) parts.push(`延迟: ${deferredSamples.join(", ")}`);
					mcpLines.push(
						`  - [${srv.name}] (${srv.toolCount} 工具, 前缀 \`${srv.toolPrefix}*\`) | ${parts.join(" ; ")}`,
					);
				} else {
					const samples = pickHighlightedMcpToolNames(srv.toolNames, 8).map(fmt);
					mcpLines.push(
						`  - [${srv.name}] (${srv.toolCount} 工具, 前缀 \`${srv.toolPrefix}*\`): ${samples.join(", ")}`,
					);
				}
				if (/ghidra|reva|ida|re[_-]?mcp/i.test(srv.name)) hasDecompiler = true;
				if (/ghidra|reva/i.test(srv.name)) hasGhidra = true;
				if (/pwndbg|gdb|x64dbg/i.test(srv.name)) hasDebugger = true;
			}
			if (hasDecompiler) {
				const hostPathHint = opts.workspaceRootDir
					? `（宿主路径如 \`${opts.workspaceRootDir}\`，非 \`/mnt/...\`）`
					: "";
				mcpLines.push(
					`- **反编译优先纪律**${hostPathHint}：优先用反编译 MCP 拿伪代码/字符串/交叉引用，勿拿裸 \`objdump\` 硬读大段汇编。`,
				);
				if (hasGhidra) {
					mcpLines.push(
						"- Ghidra PIE 基址为 `0x00100000`（文件/RVA 偏移需减 `0x100000`）；优先从关键字符串/常量 XREF 反向切片，定位核心点后立刻写短脚本或 GDB 实测。",
					);
				}
			}
			if (hasDebugger) {
				mcpLines.push(
					"- 动态调试优先用持久化 `pwndbg-mcp`（WSL `/mnt/...` 路径，`load_executable` → `breakpoint_set`/`debug_run`/`execute_command`）。",
				);
			}
			mcpLines.push("</connected_mcp_servers>");
			sections.push(mcpLines.join("\n"));
		}
	}

	let webSearchEnabled = true;
	try {
		const pref = getAppSetting<{ webSearchEnabled?: unknown }>("user_preferences");
		if (pref && typeof pref.webSearchEnabled === "boolean") {
			webSearchEnabled = pref.webSearchEnabled;
		}
	} catch {
		/* default enabled when setting is absent */
	}
	sections.push(
		webSearchEnabled
			? '<web_search status="enabled">联网搜索已开启：仅在需要查询公开组件文档、标准协议/算法规范、开源代码、最新 CVE 或报错排查时调用 web_search / web_fetch；严禁对正在打的实时新题反复搜索题名/Writeup/Flag（新题网上不可能有题解，无效搜索会灌入大量垃圾网页加速上下文腐烂）。查看内置浏览器画面可调用 browser_screenshot（需先 browser_navigate）。</web_search>'
			: '<web_search status="disabled">联网搜索开关当前已由用户关闭（离线模式）：严禁调用 web_search、web_fetch 或通过 bash/curl 联网检索外部资料，仅依靠本地环境、知识库与目标文件开展分析。</web_search>',
	);

	return sections.join("\n\n");
}

function appendReminderToMessage<T extends Record<string, unknown>>(msg: T, reminderText: string): T {
	const block = { type: "text" as const, text: `\n\n<system-reminder>\n${reminderText}\n</system-reminder>` };
	const content = msg.content;
	if (typeof content === "string") {
		return { ...msg, content: `${content}${block.text}` };
	}
	if (Array.isArray(content)) {
		return { ...msg, content: [...content, block] };
	}
	return msg;
}

/**
 * Unified prompt-cache-safe extension factory:
 * 1. `before_agent_start`: appends ONLY the immutable static prefix to `systemPrompt`.
 * 2. `context`: attaches live blackboard + connected MCP inventory as a `<system-reminder>`
 *    WITHOUT injecting synthetic trailing `role: "user"` messages after `toolResult` (which
 *    breaks DeepSeek/OpenAI multi-step reasoning continuity and misleads the model into
 *    thinking a new user turn arrived).
 */
export function createTurnContextExtensionFactory(opts: TurnContextOptions): ExtensionFactory {
	// Capture static addendum once per session lifecycle to guarantee byte-identical prefix
	const cachedStaticByRole = new Map<string, string>();
	// Freeze the run-start context so the last `user` message remains byte-identical across
	// every tool-use iteration in the same run (maximizing LLM KV prefix cache hits).
	let runInitialContext = "";
	// Track last observed Shared Board revision so mid-run cross-branch breakthroughs,
	// sibling intent locks, dead ends, and human hints sync into the tail toolResult within 1 turn.
	let lastSeenBoardRev = 0;
	let handoverReminderSent = false;

	const getStaticAddendum = () => {
		const roleId = opts.getRoleProfileId();
		let cached = cachedStaticByRole.get(roleId);
		if (cached === undefined) {
			cached = buildStaticSystemAddendum({
				workspaceId: opts.workspaceId,
				roleProfileId: roleId,
				workspaceRootDir: opts.workspaceRootDir,
				execBackend: opts.execBackend,
				wslDistro: opts.wslDistro,
				dockerContainer: opts.dockerContainer,
				hierarchyTier: opts.hierarchyTier,
				domain: opts.domain,
				taskQuery: opts.taskQuery,
				focusPacks: opts.focusPacks,
				includeBlackboard: opts.includeBlackboard,
				toolpackManager: opts.toolpackManager,
				skillRegistry: opts.skillRegistry,
			});
			cachedStaticByRole.set(roleId, cached);
		}
		return cached;
	};

	return (pi) => {
		pi.on("before_agent_start", (event) => {
			runInitialContext = "";
			lastSeenBoardRev = getWorkspaceBoardRev(opts.workspaceId);
			handoverReminderSent = false;
			const addendum = getStaticAddendum();
			if (!addendum) return undefined;
			return {
				systemPrompt: `${event.systemPrompt}\n\n${addendum}`,
			};
		});

		pi.on("context", (event, ctx) => {
			const dynamicText = buildEphemeralTurnContext({
				workspaceId: opts.workspaceId,
				sessionId: opts.sessionId,
				workspaceRootDir: opts.workspaceRootDir,
				includeBlackboard: opts.includeBlackboard,
				opsGraph: opts.opsGraph,
				skillRegistry: opts.skillRegistry,
				mcpManager: opts.mcpManager,
				directToolNames: opts.getDirectToolNames?.(),
			});
			if (!dynamicText) return undefined;

			// Strip any legacy synthetic custom turn-context entries
			const cleanMessages = event.messages.filter(
				(m) => !(m.role === "custom" && (m as { customType?: string }).customType === "secdeck-turn-context"),
			);
			if (cleanMessages.length === 0) return undefined;

			// M3 KV-Cache-Friendly Board-Coupled Epoch Observation Masking:
			// Sweeps stale large toolResults in discrete batches so historical prefixes remain byte-identical
			// across 5 of every 6 turns while reclaiming 40-52% context bloat on long sessions.
			const masked = applyEpochObservationMasking(
				cleanMessages as unknown as Array<Record<string, unknown>>,
			);

			if (!runInitialContext) {
				runInitialContext = dynamicText;
			}

			let handoverReminder = "";
			if (!opts.runId && !handoverReminderSent && opts.workspaceRootDir) {
				try {
					const usage = (ctx as { getContextUsage?: () => { tokens?: number | null; contextWindow?: number; percent?: number | null } } | undefined)?.getContextUsage?.();
					const ratio =
						usage && typeof usage.percent === "number"
							? usage.percent / 100
							: usage && typeof usage.tokens === "number" && usage.contextWindow
								? usage.tokens / usage.contextWindow
								: 0;
					if (ratio >= 0.8) {
						handoverReminder = buildCommanderHandoverReminder(opts.workspaceRootDir);
						handoverReminderSent = true;
					}
				} catch {
					/* usage probe is optional */
				}
			}

			const next = masked.messages as unknown as (typeof cleanMessages)[number][];
			let lastUserIdx = -1;
			for (let i = next.length - 1; i >= 0; i -= 1) {
				if ((next[i] as { role?: string }).role === "user") {
					lastUserIdx = i;
					break;
				}
			}

			if (lastUserIdx >= 0) {
				const userMsg = next[lastUserIdx] as unknown as Record<string, unknown>;
				next[lastUserIdx] = appendReminderToMessage(
					userMsg,
					runInitialContext,
				) as unknown as (typeof cleanMessages)[number];
			}
			if (handoverReminder) {
				const userIdx = Math.max(0, lastUserIdx);
				if (next[userIdx]) {
					next[userIdx] = appendReminderToMessage(
						next[userIdx] as unknown as Record<string, unknown>,
						handoverReminder,
					) as unknown as (typeof cleanMessages)[number];
				}
			}

			// Mid-loop after toolResult: NEVER inject a synthetic user message.
			// 1) Push KV-cache-safe incremental `<board_delta>` if any sibling Worker/Leader/Human updated Board.
			// 2) If ephemeral context changed since run start, attach the fresh snapshot inside the tail toolResult.
			const lastIdx = next.length - 1;
			const lastMsg = next[lastIdx] as unknown as Record<string, unknown>;
			if (lastMsg.role === "toolResult") {
				const tailChunks: string[] = [];
				if (opts.includeBlackboard) {
					const boardDelta = buildBoardDeltaPrompt(opts.workspaceId, lastSeenBoardRev, {
						sessionId: opts.sessionId,
						excludeRunId: opts.runId,
					});
					lastSeenBoardRev = boardDelta.latestRev;
					if (boardDelta.text) tailChunks.push(boardDelta.text);
				}
				if (dynamicText !== runInitialContext) {
					tailChunks.push(dynamicText);
				}
				if (tailChunks.length > 0) {
					next[lastIdx] = appendReminderToMessage(
						lastMsg,
						tailChunks.join("\n\n"),
					) as unknown as (typeof cleanMessages)[number];
				}
			}

			return { messages: next };
		});
	};
}

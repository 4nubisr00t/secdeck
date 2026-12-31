import type { ThinkingLevel } from "@mariozechner/pi-agent-core";
import * as path from "node:path";
import {
	type AgentSession,
	type AuthStorage,
	DefaultResourceLoader,
	createEditToolDefinition,
	createLsToolDefinition,
	createReadToolDefinition,
	createWriteToolDefinition,
	type ExtensionFactory,
	type ModelRegistry,
	type SessionManager,
	SettingsManager,
	type ToolDefinition,
} from "@mariozechner/pi-coding-agent";
import type { ApprovalGateway } from "./approval-gateway.js";
import type { BgProcessManager } from "./bg-process-manager.js";
import { createBoardCommitTool, createBoardDocTool, createBoardRecallTool } from "./board-protocol.js";
import type { BrowserManager } from "./browser-manager.js";
import { PI_AGENT_DIR } from "./config.js";
import { type WorkspaceRow, getWorkspaceById } from "./db.js";
import { type ExecutionBackendManager, parseExecConfig } from "./execution-backend.js";
import type { FoxProfileManager } from "./foxprofile-manager.js";
import type { KbManager } from "./kb-manager.js";
import type { McpManager } from "./mcp-manager.js";
import type { MonitorManager } from "./monitor-manager.js";
import type { OpsGraphManager } from "./ops-graph.js";
import type { PtySessionManager } from "./pty-session-manager.js";
import {
	type EffectiveRoleProfile,
	type ToolGroup,
	isLocalOnlyProvider,
	resolveArchetypeAndPacks,
	resolveModelForTier,
	resolveModelWithOverflow,
} from "./role-profiles.js";
import { createCompactionGuardExtensionFactory } from "./compaction-guard.js";
import type { AgentEngineAdapter, EngineSessionHandle } from "./runtime/agent-engine-adapter.js";
import { PiEngineAdapter } from "./runtime/pi-engine-adapter.js";
import { sharedRunScheduler } from "./runtime/run-scheduler.js";
import { createTurnContextExtensionFactory } from "./runtime/turn-context.js";
import { createLazyMcpTools, hasEnabledMcpServers } from "./runtime/mcp-lazy-tools.js";
import { createLoopDetector, wrapToolWithLoopDetector } from "./runtime/loop-detector.js";
import { createSpillPolicy, wrapToolWithSpillPolicy } from "./runtime/spill-policy.js";
import { type RuntimeGuardsOptions, createRuntimeGuardsExtensionFactory } from "./runtime-guards.js";
import { createSafeFsTools } from "./safe-fs-tools.js";
import type { SkillRegistry, SkillTier } from "./skill-registry.js";
import { createTargetSourceTools } from "./source-tools.js";
import { createTodoTool } from "./todo-tool.js";
import { buildDynamicToolSearch } from "./tool-search.js";
import type { ToolpackManager } from "./toolpack-manager.js";
import { createWebSearchTools } from "./web-search-tools.js";

export type AgentSessionMode = "main" | "subagent" | "workflow";

export interface AgentFactoryDeps {
	authStorage: AuthStorage;
	modelRegistry: ModelRegistry;
	approvalGateway: ApprovalGateway;
	executionBackend: ExecutionBackendManager;
	skillRegistry: SkillRegistry;
	toolpackManager: ToolpackManager;
	opsGraph: OpsGraphManager;
	kbManager: KbManager;
	browserManager: BrowserManager;
	foxProfileManager?: FoxProfileManager;
	mcpManager: McpManager;
	bgProcessManager?: BgProcessManager;
	monitorManager?: MonitorManager;
	ptySessionManager?: PtySessionManager;
	broadcastWorkspaceEvent: (workspaceId: string, event: unknown) => void;
	/** Optional provider-failure callback for key-pool rotation (called with sanitized classification only). */
	handleProviderFailure?: (input: {
		provider?: string | null;
		model?: string | null;
		error: unknown;
		workspaceId?: string;
		sessionId?: string;
	}) => Promise<unknown> | unknown;
	/** Optional pluggable AgentEngineAdapter (defaults to PiEngineAdapter). */
	engineAdapter?: AgentEngineAdapter;
}

export interface CreateUnifiedSessionOptions {
	mode: AgentSessionMode;
	workspace: WorkspaceRow;
	sessionId: string;
	subagentRunId: string | null;
	sessionManager: SessionManager;
	emit: (event: unknown) => void;
	/** Optional isolated working directory (e.g. per-run scratch dir for concurrent subagents). */
	workingDir?: string;
	/** Optional focused Toolpack IDs to scope subagent context & SOP (Context Hygiene). */
	focusPacks?: string[];
	/** Explicit role-tiered skill hierarchy (starter=0, leader<=12, worker<=2). */
	hierarchyTier?: SkillTier;
	/** Optional specialization domain (reverse / pwn / web / crypto / mobile / misc). */
	domain?: string;
	/** Optional task text used for task-matched worker skill pointer selection. */
	taskQuery?: string;
	/** Static execution archetype ID (or dynamic getter for main sessions). */
	roleProfileId?: string | null;
	getRoleProfileId?: () => string;
	/** Explicit provider/model overrides (highest precedence). */
	provider?: string | null;
	modelId?: string | null;
	thinkingLevel?: ThinkingLevel | null;
	/** Restrict subagent/workflow session to read-only filesystem & non-mutating tools. */
	readOnly?: boolean;
	/** Override tool groups assembled for subagent/workflow sessions. */
	toolGroups?: ToolGroup[];
	/** Extra custom tools (e.g., canonical subagent_spawn/fork for tree nodes). */
	extraTools?: ToolDefinition[];
	/** Override runtime guard limits. */
	guards?: RuntimeGuardsOptions;
	/** Optional SpillPolicy inline token cap override (default 12500 or env). */
	spillMaxInlineTokens?: number;
}

export interface CreatedUnifiedSession {
	session: AgentSession;
	engineHandle: EngineSessionHandle;
	profile: EffectiveRoleProfile;
	readOnly: boolean;
	workingDir: string;
}

const ALL_MAIN_TOOL_GROUPS: ToolGroup[] = [
	"source",
	"ops",
	"toolpack",
	"kb",
	"browser",
	"mcp",
	"todo",
];

/**
 * Core direct tool table: read/write/edit/bash + six tree primitives + board/load_skill/kb primitives
 * (17 base tools; with 2 search meta tools + up to 4 lazy MCP primitives the active table stays <= 24).
 * Secondary tools (pty, bg, web, browser, toolpack, ops canvas) remain lazy via tool_search/tool_invoke.
 */
const LEAN_RUNTIME_DIRECT_NAMES = new Set<string>([
	"read",
	"write",
	"edit",
	"bash",
	"subagent_spawn",
	"subagent_fork",
	"send_message",
	"interrupt_agent",
	"list_agents",
	"peek_agent",
	"board_commit_fact",
	"board_recall",
	"board_doc",
	"load_skill",
	"kb_search",
	"kb_show",
	"kb_add",
]);

export const CORE_DIRECT_TOOL_NAMES = new Set<string>([
	"read",
	"write",
	"edit",
	"ls",
	"bash",
	"grep",
	"find",
	"structured_output",
	"board_commit_fact",
	"kb_search",
	"kb_show",
	"kb_add",
	"bg_exec",
	"bg_status",
	"bg_stop",
	"pty_start",
	"pty_send",
	"pty_read",
	"pty_stop",
	"subagent_spawn",
	"subagent_fork",
	"send_message",
	"interrupt_agent",
	"list_agents",
	"peek_agent",
	"board_recall",
	"board_doc",
	"load_skill",
	"web_search",
	"web_fetch",
]);

/**
 * Coordinator ("大管家") direct toolset for multi-target Swarm mode (`general`).
 * Retains full execution capability (`bash`, `bg_exec`, `write`, `edit`) alongside recursive
 * tree delegation (`subagent_spawn`, `subagent_fork`, `send_message`, `interrupt_agent`)
 */
export const COORDINATOR_DIRECT_TOOL_NAMES = new Set<string>([
	"read",
	"write",
	"edit",
	"ls",
	"bash",
	"grep",
	"find",
	"board_commit_fact",
	"kb_search",
	"kb_show",
	"kb_add",
	"subagent_spawn",
	"subagent_fork",
	"send_message",
	"interrupt_agent",
	"list_agents",
	"peek_agent",
	"board_recall",
	"board_doc",
	"load_skill",
	"structured_output",
	"pty_start",
	"pty_send",
	"pty_read",
	"pty_stop",
	"bg_exec",
	"bg_status",
	"bg_stop",
	"monitor_start",
	"monitor_list",
	"monitor_stop",
	"web_search",
	"web_fetch",
]);

export function isCoordinatorTopology(mode: AgentSessionMode, roleProfileId: string): boolean {
	return mode === "main" && roleProfileId === "general";
}

export function partitionWorkspaceCustomTools(
	allCustomTools: ToolDefinition[],
	opts: { hasTargetSource: boolean; coordinatorMode?: boolean },
): { directCoreTools: ToolDefinition[]; deferredDomainTools: ToolDefinition[] } {
	const coreSet = opts.coordinatorMode ? COORDINATOR_DIRECT_TOOL_NAMES : CORE_DIRECT_TOOL_NAMES;
	const directCoreTools: ToolDefinition[] = [];
	const deferredDomainTools: ToolDefinition[] = [];
	for (const tool of allCustomTools) {
		const isConditionalDirect =
			!opts.coordinatorMode &&
			(tool.name === "http_inspect" ||
				(opts.hasTargetSource && (tool.name === "source_grep" || tool.name === "source_read")));
		if (coreSet.has(tool.name) || isConditionalDirect) {
			directCoreTools.push(tool);
		} else {
			deferredDomainTools.push(tool);
		}
	}
	return { directCoreTools, deferredDomainTools };
}

export class AgentSessionFactory {
	private readonly engineAdapter: AgentEngineAdapter;

	constructor(private readonly deps: AgentFactoryDeps) {
		this.engineAdapter = deps.engineAdapter ?? new PiEngineAdapter();
	}

	getEngineAdapter(): AgentEngineAdapter {
		return this.engineAdapter;
	}

	/** Resolve a stronger/faster model tier for fork escalation (`model_tier: "strong" | "fast"`). */
	resolveTierModel(tier: "strong" | "fast"): { provider: string; id: string; model: string } | undefined {
		const mapped = tier === "strong" ? "reasoning" : "fast";
		const model = resolveModelWithOverflow(this.deps.modelRegistry, mapped, (p) =>
			sharedRunScheduler.isProviderSaturatedOrCooling(p),
		);
		return model ? { provider: model.provider, id: model.id, model: model.id } : undefined;
	}

	async releaseRunResources(workspaceId: string, runId: string): Promise<void> {
		await this.deps.browserManager.closeOwner(workspaceId, runId);
	}

	async createSession(opts: CreateUnifiedSessionOptions): Promise<CreatedUnifiedSession> {
		const ws = opts.workspace;
		let foxProfileOnline = false;
		if (this.deps.foxProfileManager) {
			try {
				const status = await this.deps.foxProfileManager.probeStatus();
				foxProfileOnline = Boolean(status.reachable && status.authorized !== false);
			} catch {
				foxProfileOnline = false;
			}
		}
		const resolvedRoleId = opts.getRoleProfileId
			? opts.getRoleProfileId()
			: opts.roleProfileId || "general";
		const resolved = resolveArchetypeAndPacks(resolvedRoleId, opts.focusPacks);
		const profile = resolved.profile;
		const effectiveFocusPacks = resolved.focusPacks.length > 0 ? resolved.focusPacks : undefined;

		// Unified tree doctrine: no Leader/Worker personality or tool-table caste.
		const isCoordinator = false;
		const isReadOnly =
			opts.mode === "main"
				? false
				: opts.readOnly !== undefined
					? opts.readOnly
					: Boolean(profile.readOnlySubagentDefault);

		// 1. Model resolution: explicit override > concurrency-aware tier overflow > workspace default
		const hasExplicitModel = Boolean(opts.provider || opts.modelId);
		const tierModel = !hasExplicitModel
			? resolveModelWithOverflow(this.deps.modelRegistry, profile.defaultTier, (p) =>
					sharedRunScheduler.isProviderSaturatedOrCooling(p),
				)
			: undefined;

		const targetProvider = opts.provider || tierModel?.provider || ws.default_provider || null;
		const targetModelId = opts.modelId || tierModel?.id || ws.default_model || null;
		let selectedModel =
			tierModel ??
			(targetProvider && targetModelId
				? this.deps.modelRegistry.find(targetProvider, targetModelId)
				: undefined);
		if (!selectedModel && targetModelId) {
			selectedModel = this.deps.modelRegistry.getAll().find((m) => m.id === targetModelId);
		}
		// Automatic Model Fallback Chain when requested/tier model is missing or unauthenticated
		if (!selectedModel || !this.deps.modelRegistry.hasConfiguredAuth(selectedModel)) {
			const fallbackCandidates = [
				resolveModelForTier(this.deps.modelRegistry, "reasoning"),
				resolveModelForTier(this.deps.modelRegistry, "fast"),
				ws.default_provider && ws.default_model
					? this.deps.modelRegistry.find(ws.default_provider, ws.default_model)
					: undefined,
				...this.deps.modelRegistry.getAvailable().filter((m) => !isLocalOnlyProvider(m.provider)),
			];
			const fallback = fallbackCandidates.find(
				(m) => Boolean(m) && this.deps.modelRegistry.hasConfiguredAuth(m!),
			);
			if (fallback) {
				selectedModel = fallback;
			}
		}

		// 2. Tool groups resolution
		const toolGroups = new Set<ToolGroup>(
			opts.mode === "main" || !isReadOnly
				? ALL_MAIN_TOOL_GROUPS
				: opts.toolGroups ?? profile.subagentToolGroups,
		);
		if (isReadOnly) {
			toolGroups.delete("browser");
		}

		// 3. Skills & Prompt-Cache-Safe extension stack
		const settingsManager = SettingsManager.create(ws.root_dir, PI_AGENT_DIR);
		// When role-tiered skill index is active (v4), keep Pi's built-in skillsOverride empty
		// so only the compact curated <role_skill_index> is injected (0 for starter, <=12 leader, <=2 worker).
		const enabledSkills = { skills: [], diagnostics: [] };

		const defaultGuards: RuntimeGuardsOptions = {
			maxToolCallsPerRun: 0,
			maxConsecutiveToolErrors: 3,
			maxDuplicateToolCalls: 3,
			maxRepeatedErrorHash: 3,
		};

		let directToolNameSet = new Set<string>();

		const execCfg = parseExecConfig(ws);
		const extensionFactories: ExtensionFactory[] = [
			createRuntimeGuardsExtensionFactory({ ...defaultGuards, ...opts.guards }),
			createCompactionGuardExtensionFactory({
				enableProactiveCompact: opts.mode === "main",
				workspaceId: ws.id,
				workspaceRootDir: ws.root_dir,
				sessionId: opts.sessionId,
			}),
			// Unified static-prefix + ephemeral-tail blackboard context (preserves LLM KV Prompt Cache)
			createTurnContextExtensionFactory({
				workspaceId: ws.id,
				sessionId: opts.sessionId,
				runId: opts.subagentRunId,
				workspaceRootDir: ws.root_dir,
				execBackend: ws.exec_backend || "host",
				wslDistro: execCfg.wslDistro,
				dockerContainer: execCfg.dockerContainer,
				getRoleProfileId: opts.getRoleProfileId ?? (() => profile.id),
				includeBlackboard: toolGroups.has("ops") || opts.mode === "main",
				opsGraph: this.deps.opsGraph,
				toolpackManager: this.deps.toolpackManager,
				skillRegistry: this.deps.skillRegistry,
				mcpManager: this.deps.mcpManager,
				getDirectToolNames: () => directToolNameSet,
				...(toolGroups.has("mcp") && this.deps.foxProfileManager
					? {
							getSharedBrowserHint: () => this.deps.foxProfileManager!.getSharedBrowserHint(ws.id),
						}
					: {}),
			}),
			this.deps.executionBackend.createExtensionFactory(ws.id, getWorkspaceById),
			this.deps.approvalGateway.createExtensionFactory({
				workspaceId: ws.id,
				sessionId: opts.sessionId,
				subagentRunId: opts.subagentRunId,
				emit: opts.emit,
			}),
		];

		const effectiveCwd = opts.workingDir || ws.root_dir;
		const isChildWorkingDir = path.resolve(effectiveCwd) !== path.resolve(ws.root_dir);
		const spillPolicy = createSpillPolicy({
			workspaceRootDir: ws.root_dir,
			...(isChildWorkingDir ? { workingDir: effectiveCwd } : {}),
			...(typeof opts.spillMaxInlineTokens === "number" ? { maxInlineTokens: opts.spillMaxInlineTokens } : {}),
		});
		const loopDetector = createLoopDetector({
			onBreak: (signal) => {
				this.deps.broadcastWorkspaceEvent(ws.id, {
					...signal,
					workspaceId: ws.id,
					sessionId: opts.sessionId,
					runId: opts.subagentRunId,
				});
			},
		});
		const loader = new DefaultResourceLoader({
			// Loader cwd stays workspace root for byte-identical base system prompt across parent/child.
			cwd: ws.root_dir,
			agentDir: PI_AGENT_DIR,
			settingsManager,
			noExtensions: true,
			noSkills: true,
			noThemes: true,
			noPromptTemplates: true,
			skillsOverride: () => enabledSkills,
			extensionFactories,
		});
		await loader.reload();

		// 4. Assemble domain custom tools declaratively
		const customTools: ToolDefinition[] = [
			// Override Pi built-ins with cwd-scoped definitions so the child's writable cwd is private
			// while its base system prompt (workspace cwd) stays byte-identical to its parent.
			createReadToolDefinition(effectiveCwd) as unknown as ToolDefinition,
			...(isReadOnly ? [] : [createWriteToolDefinition(effectiveCwd) as unknown as ToolDefinition, createEditToolDefinition(effectiveCwd) as unknown as ToolDefinition]),
			createLsToolDefinition(effectiveCwd) as unknown as ToolDefinition,
			...createSafeFsTools(effectiveCwd),
			...this.deps.skillRegistry.createSkillTools(ws.id),
		];

		if (!isReadOnly) {
			const customBashTool = this.deps.executionBackend.createBashToolForWorkspace(ws, {
				cwd: effectiveCwd,
				tempDir: effectiveCwd,
			});
			if (customBashTool) customTools.push(customBashTool);
		}
		if (!isReadOnly && this.deps.bgProcessManager) {
			customTools.push(...this.deps.bgProcessManager.createTools(ws, opts.sessionId, opts.emit));
		}
		if (!isReadOnly && this.deps.ptySessionManager) {
			customTools.push(...this.deps.ptySessionManager.createTools(ws, opts.sessionId));
		}
		if (!isReadOnly && this.deps.monitorManager) {
			customTools.push(...this.deps.monitorManager.createTools(ws, opts.sessionId, opts.emit));
		}

		if (toolGroups.has("kb")) {
			customTools.push(...this.deps.kbManager.createKbTools(ws.id));
		}
		if (toolGroups.has("source")) {
			customTools.push(...createTargetSourceTools(ws.id));
		}
		if (toolGroups.has("browser") && !isReadOnly && !foxProfileOnline) {
			const browserOwnerKey = opts.mode === "main" ? "main" : opts.subagentRunId || opts.sessionId;
			customTools.push(...this.deps.browserManager.createBrowserTools(ws.id, browserOwnerKey));
		}
		if (toolGroups.has("ops")) {
			customTools.push(
				createBoardCommitTool({
					workspaceId: ws.id,
					sessionId: opts.sessionId,
					runId: opts.subagentRunId,
					role: profile.id,
					opsGraph: this.deps.opsGraph,
					broadcast: (ev) => this.deps.broadcastWorkspaceEvent(ws.id, ev),
				}),
				createBoardRecallTool({ workspaceId: ws.id }),
				createBoardDocTool({ workspaceId: ws.id }),
				...this.deps.opsGraph.createTools(
					ws.id,
					(ev) => this.deps.broadcastWorkspaceEvent(ws.id, ev),
					opts.sessionId,
					{ includeLegacyOps: false },
				),
			);
		}
		if (toolGroups.has("toolpack")) {
			customTools.push(...this.deps.toolpackManager.createEnabledTools(ws.id));
		}
		if (toolGroups.has("todo")) {
			customTools.push(createTodoTool(opts.emit));
		}
		customTools.push(...createWebSearchTools(ws.root_dir));
		if (opts.extraTools && opts.extraTools.length > 0) {
			customTools.push(...opts.extraTools);
		}
		let lazyMcpTools: ToolDefinition[] = [];
		if (toolGroups.has("mcp")) {
			// Strix-style lazy MCP: Turn 0 has 0 concrete MCP schemas; only 4 meta primitives when enabled.
			if (hasEnabledMcpServers(ws.id) || foxProfileOnline) {
				lazyMcpTools = createLazyMcpTools({
					workspaceId: ws.id,
					cwd: effectiveCwd,
					workspaceRootDir: ws.root_dir,
					mcpManager: this.deps.mcpManager,
					spillPolicy,
				});
			}
		}
		const { directCoreTools, deferredDomainTools } = partitionWorkspaceCustomTools(customTools, {
			hasTargetSource: Boolean(ws.target_source_dir?.trim()),
			coordinatorMode: true,
		});
		const leanCoreTools = directCoreTools.filter((t) => LEAN_RUNTIME_DIRECT_NAMES.has(t.name));
		const leanDeferredTools = [
			...deferredDomainTools,
			...directCoreTools.filter((t) => !LEAN_RUNTIME_DIRECT_NAMES.has(t.name)),
		];
		const partitioned = buildDynamicToolSearch({
			coreTools: [...leanCoreTools, ...lazyMcpTools],
			deferredTools: leanDeferredTools,
		});
		directToolNameSet = new Set(partitioned.directTools.map((t) => t.name));
		const finalCustomTools: ToolDefinition[] = [
			...partitioned.directTools,
			...partitioned.searchTools,
		];
		const guardedCustomTools: ToolDefinition[] = finalCustomTools.map((tool) => {
			const withSpill = wrapToolWithSpillPolicy(tool as any, spillPolicy, {
				workspaceRootDir: ws.root_dir,
				...(isChildWorkingDir ? { workingDir: effectiveCwd } : {}),
			}) as ToolDefinition;
			return wrapToolWithLoopDetector(withSpill as any, loopDetector) as ToolDefinition;
		});

		// Never expose Pi's built-in `grep` / `find` (which attempt 120s GitHub downloads of rg/fd on Windows);
		// our timeout-bounded pure-Node `grep` & `find` in `safe-fs-tools.ts` replace them cleanly.
		const builtinToolsAllowlist: string[] = [];

		const engineHandle = await this.engineAdapter.createSession({
			sessionId: opts.subagentRunId || opts.sessionId,
			// Keep Pi's base system prompt (which embeds cwd/date) byte-identical for parent & fork/spawn child.
			cwd: ws.root_dir,
			agentDir: PI_AGENT_DIR,
			authStorage: this.deps.authStorage,
			modelRegistry: this.deps.modelRegistry,
			model: selectedModel,
			thinkingLevel:
				opts.thinkingLevel ||
				(ws.default_thinking as ThinkingLevel | null) ||
				"medium",
			builtinToolsAllowlist,
			resourceLoader: loader,
			sessionManager: opts.sessionManager,
			settingsManager,
			customTools: guardedCustomTools,
			...(this.deps.handleProviderFailure
				? {
						onProviderFailure: (input: { provider?: string | null; model?: string | null; error: unknown }) =>
							this.deps.handleProviderFailure?.({
								...input,
								workspaceId: ws.id,
								sessionId: opts.sessionId,
							}),
					}
				: {}),
		});

		return {
			session: engineHandle.raw,
			engineHandle,
			profile,
			readOnly: isReadOnly,
			workingDir: effectiveCwd,
		};
	}
}

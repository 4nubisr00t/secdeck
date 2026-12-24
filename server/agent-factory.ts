import type { ThinkingLevel } from "@mariozechner/pi-agent-core";
import {
	type AgentSession,
	type AuthStorage,
	DefaultResourceLoader,
	type ExtensionFactory,
	type ModelRegistry,
	type SessionManager,
	SettingsManager,
	type ToolDefinition,
} from "@mariozechner/pi-coding-agent";
import type { ApprovalGateway } from "./approval-gateway.js";
import type { BrowserManager } from "./browser-manager.js";
import { PI_AGENT_DIR } from "./config.js";
import { type WorkspaceRow, getWorkspaceById } from "./db.js";
import type { ExecutionBackendManager } from "./execution-backend.js";
import type { KbManager } from "./kb-manager.js";
import type { McpManager } from "./mcp-manager.js";
import { createMemoryTools } from "./memory-store.js";
import type { OpsGraphManager } from "./ops-graph.js";
import {
	type EffectiveRoleProfile,
	type ToolGroup,
	resolveArchetypeAndPacks,
	resolveModelForTier,
} from "./role-profiles.js";
import { createCompactionGuardExtensionFactory } from "./compaction-guard.js";
import type { AgentEngineAdapter, EngineSessionHandle } from "./runtime/agent-engine-adapter.js";
import { PiEngineAdapter } from "./runtime/pi-engine-adapter.js";
import { createTurnContextExtensionFactory } from "./runtime/turn-context.js";
import { type RuntimeGuardsOptions, createRuntimeGuardsExtensionFactory } from "./runtime-guards.js";
import type { SkillRegistry } from "./skill-registry.js";
import { createTargetSourceTools } from "./source-tools.js";
import { createTodoTool } from "./todo-tool.js";
import { buildDynamicToolSearch } from "./tool-search.js";
import type { ToolpackManager } from "./toolpack-manager.js";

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
	mcpManager: McpManager;
	broadcastWorkspaceEvent: (workspaceId: string, event: unknown) => void;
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
	/** Extra custom tools (e.g., spawn_subagent / run_workflow for main sessions only). */
	extraTools?: ToolDefinition[];
	/** Override runtime guard limits. */
	guards?: RuntimeGuardsOptions;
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
	"memory",
	"browser",
	"mcp",
	"todo",
];

const READ_ONLY_SAFE_MEMORY_TOOLS = new Set(["memory_list", "memory_search"]);

export const CORE_DIRECT_TOOL_NAMES = new Set<string>([
	"bash",
	"structured_output",
	"canvas_upsert_node",
	"canvas_group_nodes",
	"canvas_record_capability",
	"canvas_update_frontier",
	"spawn_subagent",
	"list_subagents",
	"steer_subagent",
	"abort_subagent",
	"skill_search",
	"skill_read",
	"kb_search",
	"kb_read",
]);

export function partitionWorkspaceCustomTools(
	allCustomTools: ToolDefinition[],
	opts: { hasTargetSource: boolean },
): { directCoreTools: ToolDefinition[]; deferredDomainTools: ToolDefinition[] } {
	const directCoreTools: ToolDefinition[] = [];
	const deferredDomainTools: ToolDefinition[] = [];
	for (const tool of allCustomTools) {
		const isConditionalDirect =
			tool.name === "http_inspect" ||
			(opts.hasTargetSource && (tool.name === "source_grep" || tool.name === "source_read"));
		if (CORE_DIRECT_TOOL_NAMES.has(tool.name) || isConditionalDirect) {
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

	async releaseRunResources(workspaceId: string, runId: string): Promise<void> {
		await this.deps.browserManager.closeOwner(workspaceId, runId);
	}

	async createSession(opts: CreateUnifiedSessionOptions): Promise<CreatedUnifiedSession> {
		const ws = opts.workspace;
		const resolvedRoleId = opts.getRoleProfileId
			? opts.getRoleProfileId()
			: opts.roleProfileId || "general";
		const resolved = resolveArchetypeAndPacks(resolvedRoleId, opts.focusPacks);
		const profile = resolved.profile;
		const effectiveFocusPacks = resolved.focusPacks.length > 0 ? resolved.focusPacks : undefined;

		const isReadOnly =
			opts.mode === "main"
				? false
				: opts.readOnly !== undefined
					? opts.readOnly
					: Boolean(profile.readOnlySubagentDefault);

		// 1. Model resolution: explicit override > archetype tier routing (incl. critic) > workspace default
		const hasExplicitModel = Boolean(opts.provider || opts.modelId);
		const tierModel = !hasExplicitModel
			? resolveModelForTier(this.deps.modelRegistry, profile.defaultTier)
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
				...this.deps.modelRegistry.getAvailable(),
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
			opts.mode === "main"
				? ALL_MAIN_TOOL_GROUPS
				: opts.toolGroups ?? profile.subagentToolGroups,
		);
		if (isReadOnly) {
			toolGroups.delete("browser");
		}

		// 3. Skills & Prompt-Cache-Safe extension stack
		const settingsManager = SettingsManager.create(ws.root_dir, PI_AGENT_DIR);
		const enabledSkills = this.deps.skillRegistry.getSkillsForRole(ws.id, profile.id).result;

		const defaultGuards: RuntimeGuardsOptions =
			opts.mode === "main"
				? { maxToolCallsPerRun: 64, maxConsecutiveToolErrors: 6 }
				: { maxToolCallsPerRun: 28, maxConsecutiveToolErrors: 5 };

		const extensionFactories: ExtensionFactory[] = [
			createRuntimeGuardsExtensionFactory({ ...defaultGuards, ...opts.guards }),
			createCompactionGuardExtensionFactory({
				enableProactiveCompact: opts.mode === "main",
			}),
			// Unified static-prefix + ephemeral-tail blackboard context (preserves LLM KV Prompt Cache)
			createTurnContextExtensionFactory({
				workspaceId: ws.id,
				getRoleProfileId: opts.getRoleProfileId ?? (() => profile.id),
				focusPacks: effectiveFocusPacks,
				includeBlackboard: toolGroups.has("ops") || opts.mode === "main",
				opsGraph: this.deps.opsGraph,
				toolpackManager: this.deps.toolpackManager,
				skillRegistry: this.deps.skillRegistry,
			}),
			this.deps.executionBackend.createExtensionFactory(ws.id, getWorkspaceById),
			this.deps.approvalGateway.createExtensionFactory({
				workspaceId: ws.id,
				sessionId: opts.sessionId,
				subagentRunId: opts.subagentRunId,
				emit: opts.emit,
			}),
		];

		const loader = new DefaultResourceLoader({
			cwd: ws.root_dir,
			agentDir: PI_AGENT_DIR,
			settingsManager,
			noSkills: true,
			noThemes: true,
			noPromptTemplates: true,
			skillsOverride: () => enabledSkills,
			extensionFactories,
		});
		await loader.reload();

		// 4. Assemble domain custom tools declaratively
		const customTools: ToolDefinition[] = [
			...this.deps.skillRegistry.createSkillTools(ws.id),
		];

		if (!isReadOnly) {
			const customBashTool = this.deps.executionBackend.createBashToolForWorkspace(ws);
			if (customBashTool) customTools.push(customBashTool);
		}

		if (toolGroups.has("memory")) {
			const memTools = createMemoryTools(ws.id, opts.sessionId);
			customTools.push(
				...(isReadOnly ? memTools.filter((t) => READ_ONLY_SAFE_MEMORY_TOOLS.has(t.name)) : memTools),
			);
		}
		if (toolGroups.has("kb")) {
			customTools.push(...this.deps.kbManager.createKbTools(ws.id));
		}
		if (toolGroups.has("source")) {
			customTools.push(...createTargetSourceTools(ws.id));
		}
		if (toolGroups.has("browser") && !isReadOnly) {
			const browserOwnerKey = opts.mode === "main" ? "main" : opts.subagentRunId || opts.sessionId;
			customTools.push(...this.deps.browserManager.createBrowserTools(ws.id, browserOwnerKey));
		}
		if (toolGroups.has("ops")) {
			customTools.push(
				...this.deps.opsGraph.createTools(ws.id, (ev) => this.deps.broadcastWorkspaceEvent(ws.id, ev)),
			);
		}
		if (toolGroups.has("toolpack")) {
			customTools.push(...this.deps.toolpackManager.createEnabledTools(ws.id));
		}
		if (toolGroups.has("todo")) {
			customTools.push(createTodoTool(opts.emit));
		}
		if (opts.extraTools && opts.extraTools.length > 0) {
			customTools.push(...opts.extraTools);
		}
		let mcpTools: ToolDefinition[] = [];
		if (toolGroups.has("mcp")) {
			mcpTools = await this.deps.mcpManager
				.getWorkspaceMcpTools(ws.id, ws.root_dir)
				.catch(() => [] as ToolDefinition[]);
		}
		const { directCoreTools, deferredDomainTools } = partitionWorkspaceCustomTools(customTools, {
			hasTargetSource: Boolean(ws.target_source_dir?.trim()),
		});
		const partitioned = buildDynamicToolSearch({
			coreTools: directCoreTools,
			deferredTools: deferredDomainTools,
			mcpTools,
		});
		const finalCustomTools: ToolDefinition[] = [
			...partitioned.directTools,
			...partitioned.searchTools,
		];

		const builtinToolsAllowlist =
			opts.mode === "main"
				? undefined
				: isReadOnly
					? ["read", "grep", "find", "ls"]
					: ["read", "bash", "edit", "write", "grep", "find", "ls"];

		const effectiveCwd = opts.workingDir || ws.root_dir;
		const engineHandle = await this.engineAdapter.createSession({
			cwd: effectiveCwd,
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
			customTools: finalCustomTools,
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

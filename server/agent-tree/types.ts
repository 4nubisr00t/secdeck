import type { SessionManager, ToolDefinition } from "@mariozechner/pi-coding-agent";
import type { AgentSessionFactory } from "../agent-factory.js";
import type { DeferredResultCoordinator } from "../deferred-coordinator.js";
import type { SkillRegistry, SkillTier } from "../skill-registry.js";
import type { SubagentRunRow } from "../db.js";
import type { SubagentSpawnMode } from "../types-canvas.js";

export interface SubagentRunnerDeps {
	workspaceId: string;
	parentSessionId: string;
	parentRunId?: string | null;
	depth?: number;
	/** Effective narrowed concurrency limit inherited by this caller's subtree (0 = no subtree narrowing). */
	subtreeMaxConcurrency?: number;
	ownerLeaderId?: string | null;
	agentFactory: AgentSessionFactory;
	deferredCoordinator: DeferredResultCoordinator;
	emitToParent: (event: unknown) => void;
	broadcastWorkspaceEvent?: (workspaceId: string, event: unknown) => void;
	skillRegistry?: SkillRegistry;
	/** Resolve the live/persisted SessionManager of the calling parent (Root or subagent). */
	getParentSessionManager?: (parentSessionId: string) => SessionManager | undefined;
	/** Test/DI override for the parent SessionManager used by fork snapshots. */
	parentSessionManager?: SessionManager;
	wakeSession?: (sessionId: string, message: string) => Promise<void> | void;
	onChildSettled?: (run: SubagentRunRow) => void;
	onAgentMessage?: (fromRunId: string, message: string) => void;
	onProviderFailure?: (input: {
		provider?: string | null;
		model?: string | null;
		error: unknown;
	}) => Promise<unknown> | unknown;
}

export interface LaunchNodeBranchParams {
	label?: string;
	role?: string;
	task?: string;
	direction?: string;
	fork?: boolean;
	provider?: string;
	model?: string;
	model_tier?: "strong" | "fast" | string;
	modelTier?: "strong" | "fast" | string;
	thinkingLevel?: string;
	mode?: "explore" | "worker" | "verify" | string;
	packs?: string[];
	domain?: string;
	hierarchyTier?: SkillTier;
	nodeTypeOverride?: "intent" | "step" | "leader";
	edgeRelationOverride?: string;
	extraTools?: ToolDefinition[];
	toolGroups?: ("source" | "ops" | "toolpack" | "kb" | "browser" | "mcp" | "todo")[];
	extraNodeMeta?: Record<string, unknown>;
	roleProfile?: string;
	readOnly?: boolean;
	/** Optional per-spawn subtree cap; inherited via Math.min and clamped by session cap. */
	child_max_concurrency?: number;
	timeoutSeconds?: number;
	maxTurns?: number;
	maxTokens?: number;
	async?: boolean;
	run_in_background?: boolean;
	anchorNodeId?: string | null;
	/** "new" opens a child scope room; "inherit" shares the parent scope's causal graph. */
	boardScope?: "new" | "inherit" | string;
	/** Optional title for a newly opened child scope room. */
	scope_title?: string;
	/** Explicit anchor Fact id (must exist inside the parent scope). */
	anchorFactId?: string | null;
	branchTitle?: string;
	spawnMode?: SubagentSpawnMode | string;
	skill?: string;
	/** Optional 1~3 orthogonal primary Skills bound to the child (hard cap 3; merged with `skill`). */
	skills?: string[];
	reuseNodeId?: string | null;
	signal?: AbortSignal;
	deferNotifyParent?: boolean;
}

export interface LaunchNodeBranchResult {
	ok: boolean;
	runId: string;
	branchNodeId: string | null;
	anchorNodeId: string | null;
	scopeId?: string | null;
	role: string;
	status: string;
	error: string;
	summary: string;
	deferredTaskId: string | null;
	roleProfile: string;
	spawnMode: SubagentSpawnMode;
	workingDir?: string;
	forkedFromRunId?: string | null;
	forkPrefixLen?: number;
	provider?: string | null;
	model?: string | null;
}

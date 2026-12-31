import type {
	CapabilityItemRow,
	CapabilityKind,
	CapabilityStatus,
	CoverageFrontierRow,
	FrontierState,
	HumanVerdict,
	NodeHintItem,
	SubagentSpawnMode,
} from "../types-canvas.js";

export type {
	CapabilityItemRow,
	CapabilityKind,
	CapabilityStatus,
	CoverageFrontierRow,
	FrontierState,
	HumanVerdict,
	NodeHintItem,
	SubagentSpawnMode,
};

export type ApprovalMode = "supervised" | "auto";
export type ExecBackendType = "host" | "wsl" | "docker";
export type SubagentStatus = "running" | "completed" | "failed" | "aborted" | "interrupted";
export type AuditDecision = "allow" | "approved" | "denied" | "blocked";
export type MemoryKind = "pinned" | "fact";
export type DeferredTaskStatus = "running" | "resolved" | "failed" | "aborted" | "interrupted";
export type McpTransport = "stdio" | "http";
export type WorkflowStatus = "running" | "completed" | "failed" | "aborted" | "interrupted";

export interface MemoryItemRow {
	id: string;
	workspace_id: string;
	kind: MemoryKind;
	category: string;
	content: string;
	source_session_id: string | null;
	created_at: number;
	updated_at: number;
}

export interface CheckpointRow {
	id: string;
	workspace_id: string;
	session_id: string | null;
	tool_name: string;
	file_path: string;
	content: string;
	size_bytes: number;
	created_at: number;
}

export interface DeferredTaskRow {
	id: string;
	workspace_id: string;
	parent_session_id: string;
	kind: string;
	label: string;
	status: DeferredTaskStatus;
	result_text: string | null;
	error: string | null;
	trigger_parent_turn: number;
	delivered: number;
	created_at: number;
	completed_at: number | null;
}

export interface McpServerRow {
	id: string;
	workspace_id: string;
	name: string;
	transport: McpTransport;
	command: string | null;
	args_json: string;
	env_json?: string;
	url: string | null;
	headers_json: string;
	enabled: number;
	is_global?: number;
	disabled_tools_json: string;
	probe_status?: string;
	last_probed_at?: string | null;
	latency_ms?: number | null;
	discovered_tools_json?: string;
	last_error_json?: string;
	oauth_json?: string;
	created_at: number;
	updated_at: number;
}

export interface WorkflowRunRow {
	id: string;
	workspace_id: string;
	session_id: string | null;
	name: string;
	status: WorkflowStatus;
	steps_json: string;
	spec_json?: string | null;
	current_step: number;
	output_json: string | null;
	error: string | null;
	started_at: number;
	ended_at: number | null;
}

export interface WorkspaceRow {
	id: string;
	name: string;
	slug: string;
	description: string;
	root_dir: string;
	target_source_dir: string;
	foxprofile_name?: string | null;
	approval_mode: ApprovalMode;
	exec_backend: ExecBackendType;
	exec_config_json: string;
	default_provider: string | null;
	default_model: string | null;
	default_thinking: string | null;
	created_at: number;
	updated_at: number;
}

export interface SessionRow {
	id: string;
	workspace_id: string;
	title: string;
	session_file: string;
	provider: string | null;
	model: string | null;
	thinking_level: string | null;
	role_profile: string;
	autonomous_patrol: number;
	patrol_interval_ms: number;
	archived: number;
	created_at: number;
	updated_at: number;
}

export interface WorkspaceToolpackRow {
	id: string;
	workspace_id: string;
	pack_id: string;
	enabled: number;
	config_json: string;
	updated_at: number;
}

export interface SubagentRunRow {
	id: string;
	workspace_id: string;
	parent_session_id: string;
	parent_run_id: string | null;
	depth: number;
	role: string;
	task: string;
	provider: string | null;
	model: string | null;
	status: SubagentStatus;
	session_file: string | null;
	summary: string | null;
	error: string | null;
	started_at: number;
	ended_at: number | null;
	anchor_node_id: string | null;
	branch_node_id: string | null;
	spawn_mode: SubagentSpawnMode;
	forked_from_run_id: string | null;
	working_dir: string | null;
	skill_name: string | null;
}

export interface AuditLogRow {
	id: string;
	workspace_id: string;
	session_id: string | null;
	subagent_run_id: string | null;
	tool_call_id: string | null;
	tool_name: string;
	args_preview: string;
	decision: AuditDecision;
	reason: string | null;
	is_error: number;
	duration_ms: number | null;
	created_at: number;
}

export interface ProviderConfigRow {
	id: string;
	display_name: string;
	base_url: string;
	api: string;
	api_key: string;
	headers_json?: string;
	is_custom: number;
	created_at: number;
	updated_at: number;
}

export interface EnabledModelRow {
	id: string;
	provider: string;
	model_id: string;
	display_name: string;
	reasoning: number;
	vision?: number;
	context_window: number;
	max_tokens?: number;
	enabled: number;
}

export interface SkillSourceRow {
	id: string;
	bundle_id: string;
	name: string;
	root_path: string;
	mode: "reference" | "copy";
	default_enabled: number;
	is_builtin: number;
	created_at: number;
}

export interface WorkspaceSkillOverrideRow {
	workspace_id: string;
	skill_name: string;
	enabled: number;
}

export interface KbSourceRow {
	id: string;
	workspace_id: string;
	name: string;
	root_path: string;
	kind: string;
	enabled: number;
	file_count: number;
	indexed_at: number | null;
	created_at: number;
}

export interface OpsNodeRow {
	id: string;
	workspace_id: string;
	node_type: string;
	subtype: string;
	label: string;
	status: string;
	severity: string | null;
	priority: string | null;
	summary: string;
	body_md: string;
	meta_json: string;
	created_at: number;
	updated_at: number;
	subagent_run_id: string | null;
	branch_session_id: string | null;
	session_id?: string | null;
	group_id: string | null;
	is_collapsed: number;
	human_verdict: HumanVerdict;
	human_hints_json: string;
	domain_payload_json: string;
	owner_leader_id?: string | null;
	claimed_by_run_id?: string | null;
	claimed_by_role?: string | null;
	claim_expires_at?: number | null;
	board_rev?: number;
}

export interface OpsEdgeRow {
	id: string;
	workspace_id: string;
	source_id: string;
	target_id: string;
	relation: string;
	label: string;
	created_at: number;
}

export interface CapabilityItemPatch {
	source_node_id?: string | null;
	kind?: CapabilityKind;
	holder?: string;
	verb?: string;
	object?: string;
	value_summary?: string;
	evidence?: string;
	verified?: boolean | number;
	pinned?: boolean | number;
	status?: CapabilityStatus;
}

export interface CoverageFrontierPatch {
	surface?: string;
	risk_area?: string;
	vector?: string;
	actor?: string;
	state?: FrontierState;
	linked_node_id?: string | null;
	notes?: string;
}

export interface ZombieRecoverySummary {
	subagents: number;
	workflows: number;
	deferredTasks: number;
	nodes: number;
}

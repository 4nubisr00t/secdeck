export type ApprovalMode = "supervised" | "auto";
export type ExecBackendType = "host" | "wsl" | "docker";
export type ThinkingLevel = "off" | "minimal" | "low" | "medium" | "high";
export type WorkspaceMode = "chat" | "split" | "canvas" | "browser";
export type UiTheme = "dark" | "light";

export interface TreeQuotaPreset {
	id?: string;
	name: string;
	maxDepth: number;
	maxConcurrency: number;
}

export interface SessionTreeQuota {
	maxDepth: number;
	maxConcurrency: number;
}

export interface UserPreferences {
	theme: UiTheme;
	defaultLayoutMode: WorkspaceMode;
	defaultModel: string;
	pinnedModels: string[];
	compactThresholdPct: number;
	finalReportEnabled?: boolean;
	treeQuotaPresets?: TreeQuotaPreset[];
}

export interface StreamRetryNotice {
	attempt: number;
	maxAttempts: number;
	reason: string;
	delayMs: number;
}

export interface SessionSearchHit {
	sessionId: string;
	title: string;
	updatedAt: number;
	snippet: string;
	/** 服务端搜索命中会带回归档标记；旧响应缺省时按未归档处理。 */
	archived?: boolean;
}

/** 侧栏等跨会话 UI 使用的会话级实时状态（仅保存在客户端内存，不落库）。 */
export interface SessionLiveStatus {
	streaming: boolean;
	activeSubagents: number;
	pendingApprovals: number;
	unreadDone: boolean;
}

export interface ExecBackendConfig {
	wslDistro?: string;
	wslWorkdir?: string;
	dockerContainer?: string;
	dockerImage?: string;
	dockerWorkdir?: string;
	dockerNetwork?: "bridge" | "host" | "none";
	mountWorkspace?: boolean;
	mountTargetSourceRo?: boolean;
}

export interface DockerContainerInfo {
	name: string;
	image: string;
	status: string;
	state: string;
	managed: boolean;
}

export interface ExecutionEnvProbe {
	platform: string;
	wslAvailable: boolean;
	wslDistros: string[];
	dockerAvailable: boolean;
	dockerVersion: string;
	dockerContainers: DockerContainerInfo[];
}

export interface WorkspaceExecStatus {
	backend: ExecBackendType;
	config: Required<ExecBackendConfig>;
	ready: boolean;
	summary: string;
	containerState?: "running" | "exited" | "missing";
	containerManaged?: boolean;
}

export interface Workspace {
	id: string;
	name: string;
	slug: string;
	description: string;
	root_dir: string;
	target_source_dir?: string;
	foxprofile_name?: string | null;
	approval_mode: ApprovalMode;
	exec_backend?: ExecBackendType;
	exec_config_json?: string;
	default_provider: string | null;
	default_model: string | null;
	default_thinking: string | null;
	sessionCount?: number;
	created_at: number;
	updated_at: number;
}

export interface Session {
	id: string;
	workspace_id: string;
	title: string;
	session_file: string;
	provider: string | null;
	model: string | null;
	thinking_level: string | null;
	role_profile?: string;
	autonomous_patrol?: number;
	patrol_interval_ms?: number;
	/** 会话级树形配额（snake_case 为服务端持久化字段；camelCase 为兼容接口返回）。 */
	tree_max_depth?: number;
	tree_max_concurrency?: number;
	treeMaxDepth?: number;
	treeMaxConcurrency?: number;
	archived: number;
	created_at: number;
	updated_at: number;
}

export interface ModelInfo {
	provider: string;
	id: string;
	name: string;
	reasoning: boolean;
	input: string[];
	contextWindow: number;
	hasAuth: boolean;
}

export interface SubagentRun {
	id: string;
	workspace_id: string;
	parent_session_id: string;
	parent_run_id?: string | null;
	depth?: number;
	branch_node_id?: string | null;
	role: string;
	task: string;
	provider: string | null;
	model: string | null;
	status: "running" | "waiting_children" | "completed" | "failed" | "aborted" | "interrupted";
	spawn_mode?: string;
	forked_from_run_id?: string | null;
	working_dir?: string | null;
	skill_name?: string | null;
	session_file: string | null;
	summary: string | null;
	error: string | null;
	started_at: number;
	ended_at: number | null;
}

export interface SubagentTranscriptMessage {
	role: string;
	content: string;
	thinking?: string;
	toolCalls?: Array<{ id?: string; name: string; argsText: string }>;
	timestamp: number | string | null;
	toolCallId?: string;
	toolName?: string;
	isError?: boolean;
	entryType?: string;
}

export interface SubagentRunTranscript {
	run: SubagentRun | null;
	isLive: boolean;
	messages: SubagentTranscriptMessage[];
	siblings: SubagentRun[];
}

export interface DeferredTask {
	id: string;
	workspace_id: string;
	parent_session_id: string;
	kind: string;
	label: string;
	status: "running" | "resolved" | "failed" | "aborted" | "interrupted";
	result_text: string | null;
	error: string | null;
	trigger_parent_turn: number;
	delivered: number;
	created_at: number;
	completed_at: number | null;
}

export interface Checkpoint {
	id: string;
	workspace_id: string;
	session_id: string | null;
	tool_name: string;
	file_path: string;
	size_bytes: number;
	created_at: number;
}

export interface McpServerRow {
	id: string;
	workspace_id: string;
	name: string;
	transport: "stdio" | "http";
	command: string | null;
	args_json: string;
	env_json?: string;
	url: string | null;
	headers_json: string;
	enabled: number;
	is_global?: number;
	disabled_tools_json?: string;
	created_at: number;
	updated_at: number;
}

export interface McpToolSchema {
	name: string;
	description?: string;
	/** 原样透传的 JSON Schema（用于从 required 提炼必填参数摘要）。 */
	inputSchema?: Record<string, unknown>;
}

export type McpOAuthStatus = "none" | "needs_auth" | "authorized" | "expired";

export interface McpOAuthState {
	status: McpOAuthStatus;
	authorized: boolean;
	hasRefreshToken: boolean;
	expiresAt: number | null;
	scope?: string;
	authorizationServer?: string;
	clientIdSource?: string;
}

export interface McpServerState {
	server: McpServerRow;
	connected: boolean;
	tools: McpToolSchema[];
	disabledTools?: string[];
	error: string | null;
	/** P0-1 真实探测快照字段（与 server/types-mcp.ts 镜像）。 */
	probeStatus: McpProbeStatus;
	lastProbedAt: string | null;
	latencyMs: number | null;
	discoveredTools: McpToolPreview[];
	toolCount: number;
	lastError: McpErrorInfo | null;
	oauth?: McpOAuthState;
}

export type McpProbeStatus = "unverified" | "connected" | "degraded" | "error";

export type McpErrorCategory =
	| "spawn_failed"
	| "protocol_error"
	| "timeout"
	| "auth_failed"
	| "network_error"
	| "process_exited"
	| "invalid_config"
	| "unknown";

export interface McpToolPreview {
	name: string;
	description?: string;
	inputSchemaSummary?: string;
}

export interface McpErrorInfo {
	category: McpErrorCategory;
	message: string;
	rawDetail?: string;
}

export type McpDiagnosticStatus = "pass" | "warn" | "fail";

export interface McpDiagnosticCheck {
	step: string;
	status: McpDiagnosticStatus;
	detail: string;
	fixHint?: string;
}

export interface McpDiagnosticReport {
	serverId: string;
	serverName: string;
	transport: "stdio" | "http";
	checkedAt: string;
	ok: boolean;
	summary: string;
	checks: McpDiagnosticCheck[];
}

export interface McpProbeAllFailure {
	serverId: string;
	name: string;
	error: McpErrorInfo;
}

export interface McpProbeAllResult {
	items: McpServerState[];
	probed: number;
	okCount: number;
	failCount: number;
	skipped: number;
	failures: McpProbeAllFailure[];
	concurrency: number;
	durationMs: number;
}

export interface McpPresetBinding {
	serverId: string;
	name: string;
	packId: string;
	transport: "stdio" | "http";
	created: boolean;
	pending: string[];
	notes: string[];
}

export interface BrowserNetworkEntry {
	id: number;
	method: string;
	url: string;
	status: number | null;
	resourceType: string;
	timestamp: number;
}

export interface BrowserConsoleEntry {
	type: string;
	text: string;
	timestamp: number;
}

export interface BrowserState {
	active: boolean;
	url: string;
	title: string;
	screenshotBase64: string | null;
	viewport: { width: number; height: number };
	network: BrowserNetworkEntry[];
	consoleLogs: BrowserConsoleEntry[];
	error: string | null;
}

export interface FoxProfilePublicConfig {
	url: string;
	dir: string;
	autoLaunch: boolean;
	hasToken: boolean;
	tokenMasked: string | null;
}

export interface FoxProfileStatus extends FoxProfilePublicConfig {
	reachable: boolean;
	managedBySecDeck: boolean;
	runningProfiles: string[];
	baseUrl: string;
	foxprofileDir: string;
	error?: string;
	authRequired?: boolean;
	authorized?: boolean;
}

export interface FoxProfileInfo {
	name: string;
	proxy: string | null;
	os_type: string;
	timezone?: string | null;
	locale?: string | null;
	engine: "camoufox" | "chrome" | string;
	data_dir: string;
	is_running: boolean;
}

export interface FoxProfileListResponse {
	profiles: FoxProfileInfo[];
	total: number;
}

export interface FoxProfileTab {
	index: number;
	url: string;
	title: string;
	active: boolean;
}

export interface HumanTakeoverLock {
	locked: boolean;
	lockedAt: number | null;
	reason?: string;
}

export interface FoxProfileState {
	running: boolean;
	tabs: FoxProfileTab[];
	url: string;
	title: string;
	screenshotBase64: string | null;
	viewport: { width: number; height: number };
	humanTakeoverLock: HumanTakeoverLock;
	error?: string;
}

export interface AuditLog {
	id: string;
	workspace_id: string;
	session_id: string | null;
	subagent_run_id: string | null;
	tool_call_id: string | null;
	tool_name: string;
	args_preview: string;
	decision: "allow" | "approved" | "denied" | "blocked";
	reason: string | null;
	is_error: number;
	duration_ms: number | null;
	created_at: number;
}

export interface ApprovalRequest {
	approvalId: string;
	workspaceId: string;
	sessionId: string;
	subagentRunId: string | null;
	toolCallId: string;
	toolName: string;
	argsPreview: string;
	createdAt: number;
}

export interface WorkspaceFileEntry {
	name: string;
	path: string;
	kind: "file" | "dir";
	size: number;
	updatedAt: number;
}

export interface SkillInfo {
	name: string;
	description: string;
	filePath: string;
	baseDir?: string;
	sourceId?: string;
	bundleId?: string;
	sourceLabel?: string;
	source?: string;
	enabled?: boolean;
	defaultEnabled?: boolean;
}

export interface SkillBundle {
	id: string;
	name: string;
	defaultEnabled: boolean;
	enabledCount: number;
	totalCount: number;
	isBuiltin: boolean;
	sourceIds: string[];
	skills: SkillInfo[];
}

export interface SkillSource {
	id: string;
	bundle_id: string;
	name: string;
	root_path: string;
	mode: "reference" | "copy";
	default_enabled: number;
	is_builtin: number;
	created_at: number;
}

export type ProviderGroup = "coding-plan" | "api" | "custom";
export type ProviderAuthType = "api-key" | "none";
export type ProviderApiProtocol =
	| "openai-completions"
	| "openai-responses"
	| "anthropic-messages"
	| "google-generative-ai";

export interface ProviderModelView {
	provider: string;
	id: string;
	name: string;
	reasoning: boolean;
	vision: boolean;
	contextWindow: number;
	maxTokens: number;
	enabled: boolean;
	inCatalog: boolean;
	source: "enabled" | "discovered" | "default" | "registry";
}

export interface ProviderProbeStatus {
	ok: boolean;
	status?: number;
	latencyMs?: number;
	error?: string;
	diagnosisCode?: string;
	actionableHint?: string;
	testedAt: number;
}

export interface ProviderSummary {
	id: string;
	displayName: string;
	group: ProviderGroup;
	authType: ProviderAuthType;
	baseUrl: string;
	api: string;
	hasKey: boolean;
	maskedKey: string;
	headers: Record<string, string>;
	/** Provider row the user has configured (saved config, auth, or real model rows). */
	configured: boolean;
	/** Hand-declared relay/custom API (not a built-in preset). */
	declared: boolean;
	/** True when SQLite enabled_models holds the authoritative rows for this provider. */
	modelsOverridden: boolean;
	/** @deprecated use configured */
	isConfigured: boolean;
	/** @deprecated use declared */
	isCustom: boolean;
	hint?: string;
	discoveredAt: number | null;
	probeStatus?: ProviderProbeStatus | null;
	models: ProviderModelView[];
}

export interface ProviderModelSaveInput {
	modelId: string;
	displayName?: string;
	contextWindow?: number;
	maxTokens?: number;
	reasoning?: boolean;
	vision?: boolean;
	enabled?: boolean;
}

export interface ProviderTestResult {
	ok: boolean;
	status: number;
	latencyMs: number;
	skipped?: string;
	error?: string;
	effectiveBaseUrl: string;
	diagnosisCode?: string;
	actionableHint?: string;
}

export interface QuickSetupProviderResult {
	ok: boolean;
	probe: ProviderTestResult;
	fetchResult?: {
		ok: boolean;
		source: string;
		note?: string;
		error?: string;
		models?: unknown[];
	};
	autoEnabledIds: string[];
	provider?: ProviderSummary;
	providers?: ProviderSummary[];
	models?: ModelInfo[];
	error?: string;
}

export interface ProviderFetchModelsResult {
	ok: boolean;
	source: "remote" | "catalog" | "error";
	fetchedAt?: number;
	note?: string;
	error?: string;
	models: Array<{
		id: string;
		name?: string;
		contextWindow?: number;
		maxTokens?: number;
		reasoning?: boolean;
		vision?: boolean;
	}>;
	providers?: ProviderSummary[];
}

export interface McpPreset {
	id: string;
	name: string;
	transport: "stdio" | "http";
	command?: string;
	args?: string[];
	url?: string;
	description: string;
	available: boolean;
}

export interface KbSource {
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

export interface KbPreset {
	name: string;
	rootPath: string;
	kind: string;
	exists: boolean;
}

export interface KbSearchHit {
	sourceId: string;
	sourceName: string;
	relPath: string;
	title: string;
	category: string;
	tags: string[];
	line: number;
	snippet: string;
	score: number;
}

export interface TodoItem {
	content: string;
	activeForm: string;
	status: "pending" | "in_progress" | "completed";
}

export interface ContextUsageInfo {
	estimatedTokens: number;
	contextWindow: number;
	ratio: number;
	tokens?: number | null;
	percent?: number | null;
}

export interface SessionUsageStats {
	tokens?: {
		input: number;
		output: number;
		cacheRead: number;
		cacheWrite: number;
		total: number;
	};
	cost?: number;
}

export interface PromptImageAttachment {
	type: "image";
	data: string;
	mimeType: string;
	name?: string;
}

export interface ToolCallItem {
	id: string;
	name: string;
	argsText: string;
	resultText: string;
	status: "running" | "done" | "error";
	startedAt?: number;
	durationMs?: number;
}

export interface ChatTurnItem {
	id: string;
	role: "user" | "assistant";
	text: string;
	images?: PromptImageAttachment[];
	thinking?: string;
	tools?: ToolCallItem[];
	isStreaming?: boolean;
	timestamp?: number;
}

export type OpsNodeType =
	| "scope"
	| "asset"
	| "intent"
	| "step"
	| "finding"
	| "report"
	| "group"
	| "analysis"
	| "leader"
	| "agent";
export type PentestPhase = "recon" | "attack_surface" | "exploitation" | "verification" | "reporting";

export type HumanVerdict = "unreviewed" | "confirmed" | "refuted" | "waived";

export interface NodeHintItem {
	id: string;
	text: string;
	author: "human" | "planner";
	created_at: number;
	active: boolean;
}

export interface ReverseDomainPayload {
	original_name?: string;
	semantic_name?: string;
	address?: string;
	raw_pseudocode?: string;
	cleaned_code?: string;
	raw_asm?: string;
	extracted_data?: Record<string, unknown> | Array<unknown> | string;
}

export type NodeDomainPayload = ReverseDomainPayload & {
	repro_cmd?: string;
	http_exchange?: string;
	source_ref?: string;
	capability_gained?: string;
	[key: string]: unknown;
};

export type SubagentSpawnMode = "spawn" | "fork" | "deep_dive" | "verify" | "parallel_explore";

export interface OpsNode {
	id: string;
	workspace_id: string;
	session_id?: string | null;
	node_type: OpsNodeType;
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
	subagent_run_id?: string | null;
	branch_session_id?: string | null;
	group_id?: string | null;
	is_collapsed?: number;
	human_verdict?: HumanVerdict;
	human_hints_json?: string;
	domain_payload_json?: string;
	owner_leader_id?: string | null;
	claimed_by_run_id?: string | null;
	claimed_by_role?: string | null;
	claim_expires_at?: number | null;
	board_rev?: number;
	scope_id?: string | null;
	parent_scope_id?: string | null;
}

export interface OpsEdge {
	id: string;
	workspace_id: string;
	source_id: string;
	target_id: string;
	relation: string;
	label: string;
	meta_json?: string;
	created_at: number;
}

export interface OpsScopeConfig {
	enabled: boolean;
	strictMode: boolean;
	allowedDomains: string[];
	allowedIPs: string[];
	blockedTargets: string[];
	ignoredHostTokens: string[];
	seedTargets: string[];
	notes: string;
}

export interface OpsGraphStats {
	assetsTotal: number;
	assetsCovered: number;
	intentsOpen: number;
	stepsTotal: number;
	findingsConfirmed: number;
	findingsHypothesis: number;
	reportsTotal: number;
	groupsTotal?: number;
	humanConfirmed?: number;
}

export interface OpsGraphSnapshot {
	scope: OpsScopeConfig;
	currentPhase?: PentestPhase;
	nodes: OpsNode[];
	edges: OpsEdge[];
	stats: OpsGraphStats;
}

export interface NodeSubSessionMessage {
	role: string;
	text?: string;
	timestamp?: number | string | null;
	toolCallId?: string;
	toolName?: string;
	toolCalls?: Array<{ id?: string; name: string; argsText: string }>;
	thinking?: string;
	isError?: boolean;
	content?: string;
	entryType?: string;
}

export interface NodeSubSessionData {
	node: OpsNode;
	activeRun: SubagentRun | null;
	runs: SubagentRun[];
	messages: NodeSubSessionMessage[];
	isLive: boolean;
	projection?: Record<string, unknown>;
}

export interface BranchLiveEvent {
	ts: number;
	workspaceId: string;
	nodeId: string;
	runId: string;
	eventType: string;
	toolName?: string;
	deltaText?: string;
	message?: string;
	deltaKind?: string;
}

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
	id: string;
	name: string;
	description: string;
	category: string;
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

export type ModelTier = "inherit" | "reasoning" | "fast" | "critic";
export type RoleSkillMode = "curated" | "custom" | "workspace" | "none";

export interface RoleProfileDef {
	id: string;
	name: string;
	shortLabel: string;
	description: string;
	defaultTier: ModelTier;
	recommendedToolpacks: string[];
	skillMode?: RoleSkillMode;
	customSkills?: string[];
	activeSkills?: string[];
	activeSkillCount?: number;
	promptAddon?: string;
}

export interface ModelTierRouting {
	reasoningModel: string;
	fastModel: string;
	criticModel?: string;
	reasoningFallbacks?: string[];
	fastFallbacks?: string[];
	criticFallbacks?: string[];
}

export type LogExportFormat = "markdown" | "html" | "json" | "jsonl";

export interface LogExportOptions {
	format: LogExportFormat;
	includeSubagents?: boolean;
	includeThinking?: boolean;
	includeToolOutputs?: boolean;
	includeOpsGraph?: boolean;
}

export interface LogExportStats {
	mainMessages: number;
	subagentCount: number;
	subagentMessages: number;
	toolCalls: number;
	opsNodes: number;
	sha256: string;
	bytes: number;
}

export interface LogExportResponse {
	filename: string;
	mimeType: string;
	format: LogExportFormat;
	content: string;
	stats: LogExportStats;
}

export type ExportModalTarget =
	| { kind: "session"; sessionId: string; title?: string }
	| { kind: "subagent"; runId: string; role?: string; parentSessionId?: string | null };

// ── 子代理树形配额纯逻辑（客户端与服务端 tree-quota.ts 语义保持一致） ──

export const DEFAULT_TREE_QUOTA_PRESETS: ReadonlyArray<TreeQuotaPreset> = [
	{ id: "serial", name: "串行省流", maxDepth: 2, maxConcurrency: 1 },
	{ id: "standard", name: "标准波次", maxDepth: 3, maxConcurrency: 3 },
	{ id: "fleet", name: "大舰队", maxDepth: 4, maxConcurrency: 6 },
];

function clampTreeQuotaNumber(value: unknown, min: number, max: number, fallback: number): number {
	if (value === undefined || value === null || value === "") return fallback;
	const n = Number(value);
	if (!Number.isFinite(n)) return fallback;
	return Math.min(max, Math.max(min, Math.round(n)));
}

/** 归一化三档预设：固定 3 项，名称回退默认，深度钳制 1..8，并发钳制 1..16。 */
export function normalizeTreeQuotaPresets(raw: unknown): TreeQuotaPreset[] {
	const source = Array.isArray(raw) ? raw : [];
	return DEFAULT_TREE_QUOTA_PRESETS.map((def, index) => {
		const item = source[index];
		const rec = item && typeof item === "object" ? (item as Record<string, unknown>) : {};
		const rawName = typeof rec.name === "string" ? rec.name.trim() : "";
		const rawId = typeof rec.id === "string" ? rec.id.trim() : "";
		return {
			id: rawId || def.id,
			name: (rawName || def.name).slice(0, 24),
			maxDepth: clampTreeQuotaNumber(rec.maxDepth ?? rec.max_depth, 1, 8, def.maxDepth),
			maxConcurrency: clampTreeQuotaNumber(
				rec.maxConcurrency ?? rec.max_concurrency,
				1,
				16,
				def.maxConcurrency,
			),
		};
	});
}

/** 读取会话配额：兼容 snake_case/camelCase，缺省回退新会话默认 3/3，0 表示不限。 */
export function readSessionTreeQuota(session: Session | null | undefined): SessionTreeQuota {
	const rawDepth = session?.tree_max_depth ?? session?.treeMaxDepth;
	const rawConcurrency = session?.tree_max_concurrency ?? session?.treeMaxConcurrency;
	return {
		maxDepth: clampTreeQuotaNumber(rawDepth, 0, 8, 3),
		maxConcurrency: clampTreeQuotaNumber(rawConcurrency, 0, 16, 3),
	};
}

/** Composer 胶囊文案：0=不限，并发 1=串行，其余并 M。 */
export function formatTreeQuotaLabel(maxDepth: number, maxConcurrency: number): string {
	const depth = Math.max(0, Math.round(maxDepth));
	const concurrency = Math.max(0, Math.round(maxConcurrency));
	if (depth === 0 && concurrency === 0) return "树 不限";
	const depthLabel = depth === 0 ? "不限" : String(depth);
	const concurrencyLabel = concurrency === 0 ? "不限" : concurrency === 1 ? "串行" : `并${concurrency}`;
	return `树 深${depthLabel}·${concurrencyLabel}`;
}

/** 预设档位文案：`名称 · 深N·串行/并M`。 */
export function formatTreeQuotaPresetLabel(preset: TreeQuotaPreset, index: number): string {
	const name = preset.name.trim() || DEFAULT_TREE_QUOTA_PRESETS[index]?.name || `预设 ${index + 1}`;
	const concurrencyLabel = preset.maxConcurrency === 1 ? "串行" : `并${preset.maxConcurrency}`;
	return `${name} · 深${preset.maxDepth}·${concurrencyLabel}`;
}

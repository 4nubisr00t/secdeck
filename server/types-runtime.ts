export interface ModelSummary {
	provider: string;
	id: string;
	name: string;
	reasoning: boolean;
	input: string[];
	contextWindow: number;
	hasAuth: boolean;
}

export interface SkillSummary {
	name: string;
	description: string;
	source: string;
	filePath: string;
}

export interface ContextUsageEstimate {
	/** Backward-compatible Pi fields. */
	tokens: number | null;
	contextWindow: number;
	percent: number | null;
	/** Harness-friendly estimate fields. */
	estimatedTokens: number;
	ratio: number;
}

export interface WorkspaceSessionSearchResult {
	id: string;
	sessionId: string;
	workspaceId: string;
	title: string;
	archived: boolean;
	updatedAt: number;
	matchedIn: "title" | "content" | "title+content";
	snippet: string;
}

export interface WorkflowStepSpec {
	id: string;
	role: string;
	roleProfile?: string;
	promptTemplate: string;
	dependsOn?: string[];
	when?: string;
	retries?: number;
	provider?: string;
	model?: string;
	readOnly?: boolean;
	expectJson?: boolean;
	outputSchema?: Record<string, unknown>;
}

export interface WorkflowStepJournal {
	id: string;
	role: string;
	dependsOn?: string[];
	status: "pending" | "running" | "completed" | "skipped" | "failed" | "aborted";
	output?: string;
	parsedJson?: unknown;
	replayed?: boolean;
	attempts?: number;
	error?: string;
	durationMs?: number;
}

export interface PersistedWorkflowSpec {
	input?: string;
	steps: WorkflowStepSpec[];
}

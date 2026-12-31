import type { ThinkingLevel } from "@mariozechner/pi-agent-core";
import type {
	AgentSession,
	AgentSessionEvent,
	AuthStorage,
	DefaultResourceLoader,
	ModelRegistry,
	SessionManager,
	SettingsManager,
	ToolDefinition,
} from "@mariozechner/pi-coding-agent";

export interface EnginePromptImage {
	type: "image";
	data: string;
	mimeType: string;
}

export interface EnginePromptOptions {
	streamingBehavior?: "steer" | "followUp";
	images?: EnginePromptImage[];
}

export interface EngineCreateSessionParams {
	sessionId?: string;
	cwd: string;
	agentDir: string;
	authStorage: AuthStorage;
	modelRegistry: ModelRegistry;
	model?: ReturnType<ModelRegistry["find"]>;
	thinkingLevel: ThinkingLevel;
	resourceLoader: DefaultResourceLoader;
	sessionManager: SessionManager;
	settingsManager: SettingsManager;
	builtinToolsAllowlist?: string[];
	customTools: ToolDefinition[];
	onProviderFailure?: (input: { provider?: string | null; model?: string | null; error: unknown }) => Promise<unknown> | unknown;
}

/**
 * Thin uniform handle returned by any AgentEngineAdapter implementation.
 * Isolates SecDeck's harness from engine-specific session construction & lifecycle
 * so future runtimes (Claude Agent SDK / Codex App Server / ACP / DSH) can plug in
 * without rewriting canvas, scheduler, or route layers.
 */
export interface EngineSessionHandle {
	readonly engineId: string;
	readonly raw: AgentSession;
	readonly sessionFile: string | undefined;
	readonly isStreaming: boolean;
	readonly thinkingLevel: ThinkingLevel;
	readonly model: AgentSession["model"];
	readonly messages: AgentSession["messages"];
	prompt(text: string, options?: EnginePromptOptions): Promise<void>;
	steer(text: string): Promise<void>;
	abort(): Promise<void>;
	compact(instructions?: string): Promise<unknown>;
	setModel(model: NonNullable<AgentSession["model"]>): Promise<void>;
	setThinkingLevel(level: ThinkingLevel): void;
	subscribe(listener: (event: AgentSessionEvent) => void): () => void;
	getContextUsage(): ReturnType<AgentSession["getContextUsage"]>;
	getSessionStats(): ReturnType<AgentSession["getSessionStats"]>;
	disableBuiltInAutoRetry(): void;
	dispose(): void;
}

export interface AgentEngineAdapter {
	readonly id: string;
	readonly label: string;
	createSession(params: EngineCreateSessionParams): Promise<EngineSessionHandle>;
}

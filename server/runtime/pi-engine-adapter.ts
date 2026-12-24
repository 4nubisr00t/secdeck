import type { ThinkingLevel } from "@mariozechner/pi-agent-core";
import {
	type AgentSession,
	type AgentSessionEvent,
	createAgentSession,
} from "@mariozechner/pi-coding-agent";
import { installAssistantStreamGuard } from "../../hanako/lib/pi-sdk/stream-guard.js";
import type {
	AgentEngineAdapter,
	EngineCreateSessionParams,
	EnginePromptOptions,
	EngineSessionHandle,
} from "./agent-engine-adapter.js";

class PiEngineSessionHandle implements EngineSessionHandle {
	readonly engineId = "pi-sdk";

	constructor(readonly raw: AgentSession) {}

	get sessionFile(): string | undefined {
		return this.raw.sessionFile;
	}

	get isStreaming(): boolean {
		return this.raw.isStreaming;
	}

	get thinkingLevel(): ThinkingLevel {
		return this.raw.thinkingLevel;
	}

	get model(): AgentSession["model"] {
		return this.raw.model;
	}

	get messages(): AgentSession["messages"] {
		return this.raw.messages;
	}

	async prompt(text: string, options?: EnginePromptOptions): Promise<void> {
		await this.raw.prompt(text, options);
	}

	async steer(text: string): Promise<void> {
		await this.raw.steer(text);
	}

	async abort(): Promise<void> {
		await this.raw.abort();
	}

	async compact(instructions?: string): Promise<unknown> {
		return this.raw.compact(instructions);
	}

	async setModel(model: NonNullable<AgentSession["model"]>): Promise<void> {
		await this.raw.setModel(model);
	}

	setThinkingLevel(level: ThinkingLevel): void {
		this.raw.setThinkingLevel(level);
	}

	subscribe(listener: (event: AgentSessionEvent) => void): () => void {
		return this.raw.subscribe(listener);
	}

	getContextUsage(): ReturnType<AgentSession["getContextUsage"]> {
		return this.raw.getContextUsage();
	}

	getSessionStats(): ReturnType<AgentSession["getSessionStats"]> {
		return this.raw.getSessionStats();
	}

	disableBuiltInAutoRetry(): void {
		try {
			this.raw.settingsManager.applyOverrides({ retry: { enabled: false } });
		} catch {
			/* ignore when override API is unavailable */
		}
	}

	dispose(): void {
		this.raw.dispose();
	}
}

export class PiEngineAdapter implements AgentEngineAdapter {
	readonly id = "pi-sdk";
	readonly label = "Pi Coding Agent SDK";

	async createSession(params: EngineCreateSessionParams): Promise<EngineSessionHandle> {
		const createOpts: Parameters<typeof createAgentSession>[0] = {
			cwd: params.cwd,
			agentDir: params.agentDir,
			authStorage: params.authStorage,
			modelRegistry: params.modelRegistry,
			model: params.model,
			thinkingLevel: params.thinkingLevel,
			resourceLoader: params.resourceLoader,
			sessionManager: params.sessionManager,
			settingsManager: params.settingsManager,
			customTools: params.customTools,
		};
		if (params.builtinToolsAllowlist) {
			(createOpts as unknown as { tools?: string[] }).tools = params.builtinToolsAllowlist;
		}
		const { session } = await createAgentSession(createOpts);

		installAssistantStreamGuard(session);
		return new PiEngineSessionHandle(session);
	}
}

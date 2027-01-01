import { ignoreExpectedError } from "../ignore-expected-error.js";
import type { ThinkingLevel } from "@mariozechner/pi-agent-core";
import {
	type AgentSession,
	type AgentSessionEvent,
	createAgentSession,
} from "@mariozechner/pi-coding-agent";
import { installAssistantStreamGuard } from "../../hanako/lib/pi-sdk/stream-guard.js";
import {
	asProviderError,
	classifyProviderFailure,
	sanitizeProviderMessage,
	type ProviderFailureCategory,
} from "./provider-errors.js";
import type {
	AgentEngineAdapter,
	EngineCreateSessionParams,
	EnginePromptOptions,
	EngineSessionHandle,
} from "./agent-engine-adapter.js";

export { classifyProviderFailure, sanitizeProviderMessage };
export type { ProviderFailureCategory };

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
		} catch (err) {
			ignoreExpectedError("pi-engine-adapter: override API unavailable", err);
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
			// CRITICAL (Pi SDK 0.73): `options.tools` is enforced as a GLOBAL `allowedToolNames`
			// whitelist across BOTH built-in tools AND `customTools` (skipping `includeAllExtensionTools`).
			// Always union every registered customTool name so orchestration, browser, PTY, MCP,
			// tool_search/tool_invoke, and safe grep/find tools are NEVER silently stripped!
			const customToolNames = (params.customTools ?? []).map((t) => t.name);
			(createOpts as unknown as { tools?: string[] }).tools = Array.from(
				new Set([...params.builtinToolsAllowlist, ...customToolNames]),
			);
		}
		const { session } = await createAgentSession(createOpts);

		// Give each concurrent SecDeck session its own x-opencode-session header on opencode-go
		// so parallel sessions don't collide on one shared upstream sticky-routing / rate-limit bucket.
		if (params.sessionId && session?.agent && typeof session.agent.streamFn === "function") {
			const cleanSessionTag = `secdeck-${params.sessionId.replace(/[^a-zA-Z0-9._-]+/g, "_").slice(0, 64)}`;
			const baseStreamFn = session.agent.streamFn;
			session.agent.streamFn = (model, context, options) => {
				const prov = String(model?.provider || "").toLowerCase();
				const baseUrl = String(model?.baseUrl || "").toLowerCase();
				if (prov === "opencode-go" || prov === "opencode" || baseUrl.includes("opencode.ai")) {
					const existingHeaders = (options?.headers as Record<string, string> | undefined) || {};
					const nextOptions = {
						...(options || {}),
						headers: {
							...existingHeaders,
							"x-opencode-session": cleanSessionTag,
						},
					};
					return baseStreamFn(model, context, nextOptions);
				}
				return baseStreamFn(model, context, options);
			};
		}

		installAssistantStreamGuard(session);
		// Preserve x-opencode-session behavior above and wrap the final stream boundary with
		// sanitized provider classification (429/transient vs 401/billing/context overflow).
		if (session?.agent && typeof session.agent.streamFn === "function") {
			const baseStreamWithHeaders = session.agent.streamFn;
			session.agent.streamFn = async (model, context, options) => {
				try {
					return await baseStreamWithHeaders(model, context, options);
				} catch (err) {
					const modelInfo = model as { provider?: string; id?: string; contextWindow?: number } | undefined;
					const classification = classifyProviderFailure(err, modelInfo?.contextWindow);
					if (
						params.onProviderFailure &&
						(classification.category === "auth" || classification.category === "billing_quota")
					) {
						try {
							await params.onProviderFailure({
								provider: modelInfo?.provider,
								model: modelInfo?.id,
								error: err,
							});
						} catch (err) {
							console.warn("[pi-engine-adapter] provider failure callback threw; keeping original failure", err instanceof Error ? err.message : String(err));
						}
					}
					throw asProviderError(err, (model as { contextWindow?: number } | undefined)?.contextWindow);
				}
			};
		}
		return new PiEngineSessionHandle(session);
	}
}

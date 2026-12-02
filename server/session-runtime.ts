import * as fs from "node:fs";
import * as path from "node:path";
import type { ThinkingLevel } from "@mariozechner/pi-agent-core";
import {
	type AgentSession,
	AuthStorage,
	DefaultResourceLoader,
	ModelRegistry,
	SessionManager,
	SettingsManager,
	type ToolDefinition,
	createAgentSession,
} from "@mariozechner/pi-coding-agent";
import { ApprovalGateway } from "./approval-gateway.js";
import { BrowserManager } from "./browser-manager.js";
import { EXTRA_SKILLS_DIRS, PI_AGENT_DIR } from "./config.js";
import {
	type SessionRow,
	type WorkspaceRow,
	deleteSessionRow,
	getSessionById,
	getWorkspaceById,
	insertSession,
	listDeferredTasksBySession,
	listSubagentRunsBySession,
	touchSession,
	updateSession,
} from "./db.js";
import { DeferredResultCoordinator } from "./deferred-coordinator.js";
import { ExecutionBackendManager } from "./execution-backend.js";
import { KbManager } from "./kb-manager.js";
import { McpManager } from "./mcp-manager.js";
import { createMemoryExtensionFactory, createMemoryTools } from "./memory-store.js";
import { OpsGraphManager } from "./ops-graph.js";
import { ProviderManager } from "./provider-manager.js";
import {
	createRoleProfileExtensionFactory,
	getEffectiveRoleProfile,
	resolveModelForTier,
} from "./role-profiles.js";
import { createRuntimeGuardsExtensionFactory } from "./runtime-guards.js";
import { acquireSessionLock } from "./session-lock.js";
import { SkillRegistry } from "./skill-registry.js";
import { createTargetSourceTools } from "./source-tools.js";
import { SessionStreamStore } from "./stream-store.js";
import { createSubagentTools } from "./subagent-runner.js";
import { createTodoTool, extractLatestTodosFromMessages } from "./todo-tool.js";
import { ToolpackManager } from "./toolpack-manager.js";
import { WorkflowEngine } from "./workflow-engine.js";
import { getWorkspaceSessionsDir } from "./workspace-manager.js";
import { installAssistantStreamGuard } from "../hanako/lib/pi-sdk/stream-guard.js";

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

interface ActiveSessionEntry {
	sessionId: string;
	workspaceId: string;
	agentSession: AgentSession;
	subscribers: Set<(event: unknown) => void>;
	unsubscribePi: () => void;
}

export class SessionRuntimeManager {
	readonly authStorage: AuthStorage;
	readonly modelRegistry: ModelRegistry;
	readonly approvalGateway = new ApprovalGateway();
	readonly streamStore = new SessionStreamStore();
	readonly deferredCoordinator = new DeferredResultCoordinator();
	readonly mcpManager = new McpManager();
	readonly workflowEngine = new WorkflowEngine();
	readonly browserManager = new BrowserManager();
	readonly providerManager = new ProviderManager();
	readonly skillRegistry = new SkillRegistry();
	readonly kbManager = new KbManager();
	readonly opsGraph = new OpsGraphManager();
	readonly toolpackManager = new ToolpackManager();
	readonly executionBackend = new ExecutionBackendManager();

	private active = new Map<string, ActiveSessionEntry>();
	private loading = new Map<string, Promise<ActiveSessionEntry>>();

	constructor() {
		fs.mkdirSync(PI_AGENT_DIR, { recursive: true });
		this.authStorage = AuthStorage.create(path.join(PI_AGENT_DIR, "auth.json"));
		this.modelRegistry = ModelRegistry.create(this.authStorage, path.join(PI_AGENT_DIR, "models.json"));
		this.providerManager.applyToRegistry(this.authStorage, this.modelRegistry);

		this.deferredCoordinator.setDeliverHandler(async (parentSessionId, message) => {
			const entry = await this.getOrLoadSession(parentSessionId);
			const behavior = entry.agentSession.isStreaming ? "followUp" : undefined;
			await entry.agentSession.prompt(message, behavior ? { streamingBehavior: behavior } : undefined);
		});
		this.deferredCoordinator.start();
	}

	listModels(): ModelSummary[] {
		return this.providerManager.listChatModels(this.modelRegistry);
	}

	async warmupSkills(workspaceId: string): Promise<number> {
		this.skillRegistry.ensureSeeded();
		return this.skillRegistry.listWorkspaceSkillBundles(workspaceId).skills.length;
	}

	refreshWorkspaceSessions(workspaceId: string): void {
		for (const entry of this.active.values()) {
			if (entry.workspaceId === workspaceId && !entry.agentSession.isStreaming) {
				this.disposeSession(entry.sessionId);
			}
		}
	}

	createSessionRecord(workspace: WorkspaceRow, title?: string, roleProfile = "general"): SessionRow {
		const sessionsDir = getWorkspaceSessionsDir(workspace);
		fs.mkdirSync(sessionsDir, { recursive: true });
		const sm = SessionManager.create(workspace.root_dir, sessionsDir);
		const sessionFile = sm.getSessionFile() || path.join(sessionsDir, `${Date.now()}.jsonl`);
		const profile = getEffectiveRoleProfile(roleProfile);
		const tierModel = resolveModelForTier(this.modelRegistry, profile.defaultTier);

		return insertSession({
			workspace_id: workspace.id,
			title: title?.trim() || "新会话",
			session_file: sessionFile,
			provider: tierModel?.provider ?? workspace.default_provider,
			model: tierModel?.id ?? workspace.default_model,
			thinking_level: workspace.default_thinking || "medium",
			role_profile: profile.id,
		});
	}

	forkSession(sessionId: string, title?: string): SessionRow {
		const release = acquireSessionLock(sessionId, "fork");
		try {
			const source = getSessionById(sessionId);
			if (!source) throw new Error(`Session not found: ${sessionId}`);
			const ws = getWorkspaceById(source.workspace_id);
			if (!ws) throw new Error(`Workspace not found: ${source.workspace_id}`);

			const sessionsDir = getWorkspaceSessionsDir(ws);
			fs.mkdirSync(sessionsDir, { recursive: true });

			let targetFile: string;
			if (source.session_file && fs.existsSync(source.session_file)) {
				const forkedSm = SessionManager.forkFrom(source.session_file, ws.root_dir, sessionsDir);
				targetFile = forkedSm.getSessionFile() || path.join(sessionsDir, `fork_${Date.now()}.jsonl`);
			} else {
				const newSm = SessionManager.create(ws.root_dir, sessionsDir);
				targetFile = newSm.getSessionFile() || path.join(sessionsDir, `fork_${Date.now()}.jsonl`);
			}

			const forkTitle = title?.trim() || `${source.title} (Fork)`;
			return insertSession({
				workspace_id: ws.id,
				title: forkTitle,
				session_file: targetFile,
				provider: source.provider,
				model: source.model,
				thinking_level: source.thinking_level,
				role_profile: source.role_profile,
			});
		} finally {
			release();
		}
	}

	broadcastWorkspaceEvent(workspaceId: string, event: unknown): void {
		for (const entry of this.active.values()) {
			if (entry.workspaceId !== workspaceId) continue;
			for (const cb of entry.subscribers) {
				try {
					cb(event);
				} catch {
					/* ignore listener error */
				}
			}
		}
	}

	async getOrLoadSession(sessionId: string): Promise<ActiveSessionEntry> {
		const existing = this.active.get(sessionId);
		if (existing) return existing;

		const inflight = this.loading.get(sessionId);
		if (inflight) return inflight;

		const promise = this.loadSessionInternal(sessionId).finally(() => {
			this.loading.delete(sessionId);
		});
		this.loading.set(sessionId, promise);
		return promise;
	}

	private async loadSessionInternal(
		sessionId: string,
		preservedSubscribers?: Set<(event: unknown) => void>,
	): Promise<ActiveSessionEntry> {
		const row = getSessionById(sessionId);
		if (!row) throw new Error(`Session not found: ${sessionId}`);
		const ws = getWorkspaceById(row.workspace_id);
		if (!ws) throw new Error(`Workspace not found for session: ${row.workspace_id}`);

		const sessionsDir = getWorkspaceSessionsDir(ws);
		fs.mkdirSync(sessionsDir, { recursive: true });

		const sessionManager = fs.existsSync(row.session_file)
			? SessionManager.open(row.session_file, sessionsDir, ws.root_dir)
			: SessionManager.create(ws.root_dir, sessionsDir);

		const effectiveFile = sessionManager.getSessionFile();
		if (effectiveFile && effectiveFile !== row.session_file) {
			updateSession(row.id, { session_file: effectiveFile });
		}

		const subscribers = preservedSubscribers ?? new Set<(event: unknown) => void>();
		const emit = (event: unknown) => {
			this.streamStore.recordEvent(row.id, event);
			for (const cb of subscribers) {
				try {
					cb(event);
				} catch {
					/* ignore listener error */
				}
			}
		};

		const settingsManager = SettingsManager.create(ws.root_dir, PI_AGENT_DIR);
		const enabledSkills = this.skillRegistry.getSkillsForRole(ws.id, row.role_profile || "general").result;
		const loader = new DefaultResourceLoader({
			cwd: ws.root_dir,
			agentDir: PI_AGENT_DIR,
			settingsManager,
			noSkills: true,
			noThemes: true,
			noPromptTemplates: true,
			skillsOverride: () => enabledSkills,
			extensionFactories: [
				createRuntimeGuardsExtensionFactory(),
				createMemoryExtensionFactory(ws.id),
				this.opsGraph.createExtensionFactory(ws.id),
				createRoleProfileExtensionFactory({
					workspaceId: ws.id,
					getRoleProfileId: () => getSessionById(row.id)?.role_profile || "general",
					toolpackManager: this.toolpackManager,
				}),
				this.executionBackend.createExtensionFactory(ws.id, getWorkspaceById),
				this.approvalGateway.createExtensionFactory({
					workspaceId: ws.id,
					sessionId: row.id,
					subagentRunId: null,
					emit,
				}),
			],
		});
		await loader.reload();

		const targetProvider = row.provider || ws.default_provider;
		const targetModelId = row.model || ws.default_model;
		const model = targetProvider && targetModelId
			? this.modelRegistry.find(targetProvider, targetModelId)
			: undefined;

		const mcpTools = await this.mcpManager.getWorkspaceMcpTools(ws.id, ws.root_dir).catch(() => [] as ToolDefinition[]);
		const customBashTool = this.executionBackend.createBashToolForWorkspace(ws);
		const customTools: ToolDefinition[] = [
			...(customBashTool ? [customBashTool] : []),
			...createSubagentTools({
				workspaceId: ws.id,
				parentSessionId: row.id,
				authStorage: this.authStorage,
				modelRegistry: this.modelRegistry,
				approvalGateway: this.approvalGateway,
				deferredCoordinator: this.deferredCoordinator,
				executionBackend: this.executionBackend,
				skillRegistry: this.skillRegistry,
				emitToParent: emit,
			}),
			...createMemoryTools(ws.id, row.id),
			...this.kbManager.createKbTools(ws.id),
			...createTargetSourceTools(ws.id),
			...this.browserManager.createBrowserTools(ws.id),
			...this.opsGraph.createTools(ws.id, (ev) => this.broadcastWorkspaceEvent(ws.id, ev)),
			...this.toolpackManager.createEnabledTools(ws.id),
			createTodoTool(emit),
			this.workflowEngine.createWorkflowTool({
				workspaceId: ws.id,
				sessionId: row.id,
				authStorage: this.authStorage,
				modelRegistry: this.modelRegistry,
				approvalGateway: this.approvalGateway,
				emit,
				deferredCoordinator: this.deferredCoordinator,
			}),
			...mcpTools,
		];

		const { session: agentSession } = await createAgentSession({
			cwd: ws.root_dir,
			agentDir: PI_AGENT_DIR,
			authStorage: this.authStorage,
			modelRegistry: this.modelRegistry,
			model,
			thinkingLevel: (row.thinking_level as ThinkingLevel | null) || (ws.default_thinking as ThinkingLevel | null) || "medium",
			resourceLoader: loader,
			sessionManager,
			settingsManager,
			customTools,
		});
		installAssistantStreamGuard(agentSession);

		const unsubscribePi = agentSession.subscribe((event) => {
			if (event.type === "agent_end") {
				touchSession(row.id);
				const updatedFile = agentSession.sessionFile;
				if (updatedFile && updatedFile !== row.session_file) {
					updateSession(row.id, { session_file: updatedFile });
				}
				emit({
					type: "usage_updated",
					contextUsage: agentSession.getContextUsage() ?? null,
					stats: agentSession.getSessionStats(),
				});
			}
			emit(event);
		});

		const entry: ActiveSessionEntry = {
			sessionId: row.id,
			workspaceId: ws.id,
			agentSession,
			subscribers,
			unsubscribePi,
		};
		this.active.set(row.id, entry);
		return entry;
	}

	async subscribe(sessionId: string, listener: (event: unknown) => void): Promise<() => void> {
		const entry = await this.getOrLoadSession(sessionId);
		entry.subscribers.add(listener);
		listener({
			type: "session_snapshot",
			state: this.getSessionSnapshot(entry),
			pendingApprovals: this.approvalGateway.listPendingForSession(sessionId),
			subagents: listSubagentRunsBySession(sessionId),
			deferredTasks: listDeferredTasksBySession(sessionId),
			bufferedEvents: entry.agentSession.isStreaming ? this.streamStore.getBufferedEvents(sessionId) : [],
		});
		return () => {
			entry.subscribers.delete(listener);
		};
	}

	getSessionSnapshot(entry: ActiveSessionEntry) {
		const s = entry.agentSession;
		const row = getSessionById(entry.sessionId);
		return {
			sessionId: entry.sessionId,
			workspaceId: entry.workspaceId,
			title: row?.title ?? "新会话",
			roleProfile: row?.role_profile || "general",
			isStreaming: s.isStreaming,
			thinkingLevel: s.thinkingLevel,
			model: s.model
				? { provider: s.model.provider, id: s.model.id, name: s.model.name, reasoning: s.model.reasoning }
				: null,
			messages: s.messages,
			contextUsage: s.getContextUsage() ?? null,
			stats: s.getSessionStats(),
			todos: extractLatestTodosFromMessages(s.messages),
		};
	}

	async getHistory(sessionId: string) {
		const entry = await this.getOrLoadSession(sessionId);
		return this.getSessionSnapshot(entry);
	}

	async sendPrompt(
		sessionId: string,
		text: string,
		streamingBehavior?: "steer" | "followUp",
		images?: Array<{ type: "image"; data: string; mimeType: string }>,
	): Promise<void> {
		const entry = await this.getOrLoadSession(sessionId);
		const row = getSessionById(sessionId);
		if (row && (row.title === "New Session" || row.title === "新会话" || !row.title.trim()) && text.trim()) {
			const autoTitle = text.trim().replace(/\s+/g, " ").slice(0, 48);
			updateSession(sessionId, { title: autoTitle });
		}
		touchSession(sessionId);
		const opts: {
			streamingBehavior?: "steer" | "followUp";
			images?: Array<{ type: "image"; data: string; mimeType: string }>;
		} = {};
		if (streamingBehavior) opts.streamingBehavior = streamingBehavior;
		if (images && images.length > 0) opts.images = images;
		await entry.agentSession.prompt(
			text,
			Object.keys(opts).length > 0 ? opts : undefined,
		);
	}

	async abort(sessionId: string): Promise<void> {
		const entry = this.active.get(sessionId);
		this.approvalGateway.denyAllForSession(sessionId);
		if (entry) {
			await entry.agentSession.abort();
		}
	}

	async compact(sessionId: string) {
		const release = acquireSessionLock(sessionId, "compact");
		try {
			const entry = await this.getOrLoadSession(sessionId);
			await entry.agentSession.compact();
			const contextUsage = entry.agentSession.getContextUsage() ?? null;
			const stats = entry.agentSession.getSessionStats();
			for (const sub of entry.subscribers) {
				try {
					sub({ type: "usage_updated", contextUsage, stats });
				} catch {
					/* ignore */
				}
			}
			return { contextUsage, stats };
		} finally {
			release();
		}
	}

	async setModel(sessionId: string, provider: string, modelId: string): Promise<ModelSummary> {
		const entry = await this.getOrLoadSession(sessionId);
		const model = this.modelRegistry.find(provider, modelId);
		if (!model) {
			throw new Error(`Model not found: ${provider}/${modelId}`);
		}
		await entry.agentSession.setModel(model);
		updateSession(sessionId, { provider: model.provider, model: model.id });
		return {
			provider: model.provider,
			id: model.id,
			name: model.name || model.id,
			reasoning: Boolean(model.reasoning),
			input: Array.isArray(model.input) ? model.input : ["text"],
			contextWindow: model.contextWindow ?? 128000,
			hasAuth: this.modelRegistry.hasConfiguredAuth(model),
		};
	}

	async setThinkingLevel(sessionId: string, level: ThinkingLevel): Promise<ThinkingLevel> {
		const entry = await this.getOrLoadSession(sessionId);
		entry.agentSession.setThinkingLevel(level);
		updateSession(sessionId, { thinking_level: entry.agentSession.thinkingLevel });
		return entry.agentSession.thinkingLevel;
	}

	async setRoleProfile(
		sessionId: string,
		profileId: string,
	): Promise<{
		roleProfile: string;
		model: { provider: string; id: string; name: string; reasoning: boolean } | null;
	}> {
		const entry = await this.getOrLoadSession(sessionId);
		const profile = getEffectiveRoleProfile(profileId);
		updateSession(sessionId, { role_profile: profile.id });
		const tierModel = resolveModelForTier(this.modelRegistry, profile.defaultTier);
		if (tierModel) {
			updateSession(sessionId, { provider: tierModel.provider, model: tierModel.id });
		}

		// Reload idle AgentSession in-place preserving live WebSocket subscribers so the new assistant's
		// curated skills and system prompt take effect cleanly on the next turn.
		let activeEntry = entry;
		if (!entry.agentSession.isStreaming) {
			const preservedSubs = new Set(entry.subscribers);
			entry.unsubscribePi();
			entry.subscribers.clear();
			entry.agentSession.dispose();
			this.active.delete(sessionId);
			const reloadPromise = this.loadSessionInternal(sessionId, preservedSubs).finally(() => {
				this.loading.delete(sessionId);
			});
			this.loading.set(sessionId, reloadPromise);
			activeEntry = await reloadPromise;
		} else if (tierModel) {
			await entry.agentSession.setModel(tierModel);
		}

		const activeModel = activeEntry.agentSession.model;
		return {
			roleProfile: profile.id,
			model: activeModel
				? {
						provider: activeModel.provider,
						id: activeModel.id,
						name: activeModel.name,
						reasoning: Boolean(activeModel.reasoning),
					}
				: null,
		};
	}

	disposeSession(sessionId: string): void {
		this.approvalGateway.denyAllForSession(sessionId);
		this.streamStore.clear(sessionId);
		const entry = this.active.get(sessionId);
		if (!entry) return;
		entry.unsubscribePi();
		entry.subscribers.clear();
		entry.agentSession.dispose();
		this.active.delete(sessionId);
	}

	deleteSession(sessionId: string): boolean {
		const release = acquireSessionLock(sessionId, "delete");
		try {
			const row = getSessionById(sessionId);
			if (!row) return false;
			this.disposeSession(sessionId);
			const ok = deleteSessionRow(sessionId);
			if (ok && row.session_file && fs.existsSync(row.session_file)) {
				try {
					fs.unlinkSync(row.session_file);
				} catch {
					/* ignore */
				}
			}
			return ok;
		} finally {
			release();
		}
	}
}

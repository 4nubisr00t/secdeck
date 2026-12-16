import { create } from "zustand";
import { api } from "../api";
import type {
	ApprovalRequest,
	AuditLog,
	BranchLiveEvent,
	BrowserState,
	ChatTurnItem,
	Checkpoint,
	ContextUsageInfo,
	DeferredTask,
	ExecutionEnvProbe,
	KbPreset,
	KbSource,
	McpPreset,
	McpServerState,
	MemoryItem,
	ModelInfo,
	ModelTierRouting,
	OpsGraphSnapshot,
	PromptImageAttachment,
	ProviderSummary,
	RoleProfileDef,
	Session,
	SessionUsageStats,
	SkillBundle,
	SkillInfo,
	SkillSource,
	StreamRetryNotice,
	SubagentRun,
	ThinkingLevel,
	TodoItem,
	ToolpackView,
	UiTheme,
	WorkflowRun,
	Workspace,
	WorkspaceExecStatus,
	WorkspaceFileEntry,
	WorkspaceMode,
} from "../types";
import { applyStreamEventToTurns, messagesToTurns } from "./chat-helpers";

const CHAT_RETRY_FALLBACK_REASON = "流式响应中断，正在重试";

function normalizeContextUsage(raw: unknown): ContextUsageInfo | null {
	if (!raw || typeof raw !== "object") return null;
	const r = raw as Record<string, unknown>;
	const contextWindowRaw = Number(r.contextWindow ?? r.context_window ?? 0);
	const contextWindow = Number.isFinite(contextWindowRaw) && contextWindowRaw > 0 ? contextWindowRaw : 0;
	const tokensRaw = r.tokens ?? r.estimatedTokens ?? r.estimated_tokens;
	const tokens =
		typeof tokensRaw === "number" && Number.isFinite(tokensRaw) ? Math.max(0, Math.round(tokensRaw)) : null;
	const estimatedRaw = r.estimatedTokens ?? r.estimated_tokens ?? tokens ?? 0;
	const estimatedNum = Number(estimatedRaw);
	const estimatedTokens = Number.isFinite(estimatedNum) ? Math.max(0, Math.round(estimatedNum)) : 0;
	const ratioRaw = Number(r.ratio);
	const ratio =
		Number.isFinite(ratioRaw) && r.ratio !== undefined && r.ratio !== null
			? ratioRaw
			: contextWindow > 0
				? estimatedTokens / contextWindow
				: 0;
	const percentRaw = r.percent;
	const percent =
		typeof percentRaw === "number" && Number.isFinite(percentRaw)
			? percentRaw
			: contextWindow > 0
				? ratio * 100
				: null;
	return { estimatedTokens, contextWindow, ratio, tokens, percent };
}

export type PreviewTab = "browser" | "terminal" | "editor";
export type OpsViewMode = "all" | "recon" | "campaign" | "manage" | "reverse" | "hot_only";
export type RightWorkspaceTab = "files" | "checkpoints";
export type FloatingPanelId = "activity" | "workflows" | "skills" | "mcp" | "kb" | "toolpacks" | null;
export type SettingsTab = "workspace" | "assistants" | "providers" | "security" | "mcp" | "kb" | "browser" | "general";

export interface BranchLiveStream {
	runId: string;
	isLive: boolean;
	activeTool: string;
	streamingText: string;
	events: BranchLiveEvent[];
	updatedAt: number;
}

let toastTimer: ReturnType<typeof setTimeout> | null = null;
let workspaceLoadSeq = 0;

export interface WorkbenchState {
	// UI Slice (Hana 5-zone layout)
	sidebarOpen: boolean;
	sidebarWidth: number;
	jianOpen: boolean;
	jianWidth: number;
	previewOpen: boolean;
	previewWidth: number;
	previewTab: PreviewTab;
	opsOpen: boolean;
	opsFullscreen: boolean;
	workspaceMode: WorkspaceMode;
	opsWidth: number;
	opsViewMode: OpsViewMode;
	selectedOpsNodeId: string | null;
	openNodeWindows: string[];
	activeNodeWindowId: string | null;
	ledgerDrawerOpen: boolean;
	pendingComposerDraft: string | null;
	rightWorkspaceTab: RightWorkspaceTab;
	memoryDrawerOpen: boolean;
	activePanel: FloatingPanelId;
	settingsOpen: boolean;
	settingsTab: SettingsTab;
	guideOpen: boolean;
	newSessionModalOpen: boolean;
	folderPickerOpen: boolean;
	browserCardCollapsed: boolean;
	toast: string | null;
	theme: UiTheme;
	pinnedModels: string[];
	commandPaletteOpen: boolean;
	streamRetryNotice: StreamRetryNotice | null;

	// Workspace Slice
	workspaces: Workspace[];
	activeWsId: string | null;
	sessions: Session[];
	sessionsByWorkspace: Record<string, Session[]>;
	activeSessionId: string | null;
	models: ModelInfo[];
	providers: ProviderSummary[];
	files: WorkspaceFileEntry[];
	workspaceDirPath: string;
	targetSourceFiles: WorkspaceFileEntry[];
	targetSourceDirPath: string;
	selectedFilePath: string;
	fileContent: string;
	selectedFileReadOnly: boolean;
	skills: SkillInfo[];
	skillBundles: SkillBundle[];
	skillSources: SkillSource[];
	auditLogs: AuditLog[];
	checkpoints: Checkpoint[];
	memoryItems: MemoryItem[];
	mcpServers: McpServerState[];
	mcpPresets: McpPreset[];
	kbSources: KbSource[];
	kbPresets: KbPreset[];
	workflows: WorkflowRun[];
	browserState: BrowserState | null;
	opsGraph: OpsGraphSnapshot | null;
	toolpacks: ToolpackView[];
	roleProfiles: RoleProfileDef[];
	modelRouting: ModelTierRouting;
	execEnv: ExecutionEnvProbe | null;
	workspaceExecStatus: WorkspaceExecStatus | null;

	// Chat / Session Slice
	wsConnected: boolean;
	currentModel: { provider: string; id: string; name?: string } | null;
	thinkingLevel: ThinkingLevel;
	currentRoleProfile: string;
	isStreaming: boolean;
	streamingTurnId: string | null;
	turns: ChatTurnItem[];
	todos: TodoItem[];
	contextUsage: ContextUsageInfo | null;
	sessionStats: SessionUsageStats | null;
	pendingApprovals: ApprovalRequest[];
	subagents: SubagentRun[];
	subagentProgress: Record<string, { role: string; toolName: string; eventType: string }>;
	branchLiveStreams: Record<string, BranchLiveStream>;
	deferredTasks: DeferredTask[];

	// UI Actions
	toggleSidebar: () => void;
	toggleJian: () => void;
	togglePreview: () => void;
	openPreview: (tab: PreviewTab) => void;
	closePreview: () => void;
	setSidebarWidth: (w: number) => void;
	setJianWidth: (w: number) => void;
	setPreviewWidth: (w: number) => void;
	toggleOps: () => void;
	openOps: (mode?: OpsViewMode) => void;
	closeOps: () => void;
	toggleOpsFullscreen: () => void;
	setOpsWidth: (w: number) => void;
	setOpsViewMode: (mode: OpsViewMode) => void;
	setSelectedOpsNodeId: (nodeId: string | null) => void;
	openNodeWindow: (nodeId: string) => void;
	closeNodeWindow: (nodeId: string) => void;
	focusNodeWindow: (nodeId: string) => void;
	setLedgerDrawerOpen: (open: boolean) => void;
	ingestBranchStreamEvent: (ev: BranchLiveEvent) => void;
	clearBranchStream: (nodeId: string) => void;
	queueComposerDraft: (text: string) => void;
	consumeComposerDraft: () => string | null;
	setRightWorkspaceTab: (tab: RightWorkspaceTab) => void;
	setMemoryDrawerOpen: (open: boolean) => void;
	togglePanel: (panel: Exclude<FloatingPanelId, null>) => void;
	closePanel: () => void;
	openSettings: (tab?: SettingsTab) => void;
	closeSettings: () => void;
	setSettingsTab: (tab: SettingsTab) => void;
	openGuide: () => void;
	closeGuide: () => void;
	toggleGuide: () => void;
	openNewSessionModal: () => void;
	closeNewSessionModal: () => void;
	openFolderPicker: () => void;
	closeFolderPicker: () => void;
	resetLayout: () => void;
	setBrowserCardCollapsed: (collapsed: boolean) => void;
	showToast: (msg: string) => void;
	setWorkspaceMode: (mode: WorkspaceMode) => void;
	setTheme: (theme: UiTheme) => void;
	togglePinnedModel: (modelKey: string) => void;
	setCommandPaletteOpen: (open: boolean) => void;
	toggleCommandPalette: () => void;

	// Data Actions
	initLoad: () => Promise<void>;
	selectWorkspace: (wsId: string) => void;
	loadWorkspaceResources: (wsId: string, fileToOpen?: string) => Promise<void>;
	selectSession: (sessionId: string | null) => void;
	openWorkspaceSession: (wsId: string, sessionId: string) => Promise<void>;
	refreshAllWorkspaceSessions: () => Promise<void>;
	setBrowserState: (state: BrowserState | null) => void;
	setWsConnected: (connected: boolean) => void;
	resetSessionRuntimeState: () => void;
	handleWsMessage: (msg: Record<string, unknown>) => void;
	appendUserTurn: (text: string, images?: PromptImageAttachment[]) => void;
	setSelectedFile: (filePath: string, content: string, readOnly?: boolean) => void;
	refreshWorkspaceFiles: (relDir?: string) => Promise<void>;
	refreshTargetSourceFiles: (relDir?: string) => Promise<void>;
	setWorkspaces: (fn: (prev: Workspace[]) => Workspace[]) => void;
	setSessions: (fn: (prev: Session[]) => Session[]) => void;
	setMemoryItems: (fn: (prev: MemoryItem[]) => MemoryItem[]) => void;
	setMcpServers: (fn: (prev: McpServerState[]) => McpServerState[]) => void;
	setProvidersAndModels: (providers: ProviderSummary[], models: ModelInfo[]) => void;
	setSkillBundlePayload: (payload: { skills: SkillInfo[]; bundles: SkillBundle[]; sources: SkillSource[] }) => void;
	setKbSources: (fn: (prev: KbSource[]) => KbSource[]) => void;
	refreshSkills: () => Promise<void>;
	setWorkflows: (fn: (prev: WorkflowRun[]) => WorkflowRun[]) => void;
	setSubagents: (fn: (prev: SubagentRun[]) => SubagentRun[]) => void;
	setAuditLogs: (logs: AuditLog[]) => void;
	setOpsGraph: (graph: OpsGraphSnapshot | null) => void;
	setToolpacks: (toolpacks: ToolpackView[]) => void;
	refreshToolpacks: () => Promise<void>;
	setModelRouting: (routing: ModelTierRouting) => void;
	setRoleProfiles: (profiles: RoleProfileDef[]) => void;
	refreshRoleProfiles: (wsId?: string) => Promise<void>;
	setCurrentRoleProfile: (profileId: string) => void;
	setExecEnv: (env: ExecutionEnvProbe | null) => void;
	setWorkspaceExecStatus: (status: WorkspaceExecStatus | null) => void;
	refreshExecutionState: () => Promise<void>;
}

export const useWorkbenchStore = create<WorkbenchState>((set, get) => ({
	// UI defaults matching Hana layout
	sidebarOpen: true,
	sidebarWidth: 240,
	jianOpen: false,
	jianWidth: 292,
	previewOpen: false,
	previewWidth: 500,
	previewTab: "browser",
	opsOpen: false,
	opsFullscreen: false,
	workspaceMode: "chat",
	opsWidth: 600,
	opsViewMode: "all",
	selectedOpsNodeId: null,
	openNodeWindows: [],
	activeNodeWindowId: null,
	ledgerDrawerOpen: false,
	pendingComposerDraft: null,
	rightWorkspaceTab: "files",
	memoryDrawerOpen: false,
	activePanel: null,
	settingsOpen: false,
	settingsTab: "workspace",
	guideOpen: false,
	newSessionModalOpen: false,
	folderPickerOpen: false,
	browserCardCollapsed: false,
	toast: null,
	theme: "dark",
	pinnedModels: [],
	commandPaletteOpen: false,
	streamRetryNotice: null,

	// Workspace defaults
	workspaces: [],
	activeWsId: null,
	sessions: [],
	sessionsByWorkspace: {},
	activeSessionId: null,
	models: [],
	providers: [],
	files: [],
	workspaceDirPath: "",
	targetSourceFiles: [],
	targetSourceDirPath: "",
	selectedFilePath: "scope.json",
	fileContent: "",
	selectedFileReadOnly: false,
	skills: [],
	skillBundles: [],
	skillSources: [],
	auditLogs: [],
	checkpoints: [],
	memoryItems: [],
	mcpServers: [],
	mcpPresets: [],
	kbSources: [],
	kbPresets: [],
	workflows: [],
	browserState: null,
	opsGraph: null,
	toolpacks: [],
	roleProfiles: [],
	modelRouting: { reasoningModel: "", fastModel: "" },
	execEnv: null,
	workspaceExecStatus: null,

	// Chat defaults
	wsConnected: false,
	currentModel: null,
	thinkingLevel: "medium",
	currentRoleProfile: "general",
	isStreaming: false,
	streamingTurnId: null,
	turns: [],
	todos: [],
	contextUsage: null,
	sessionStats: null,
	pendingApprovals: [],
	subagents: [],
	subagentProgress: {},
	branchLiveStreams: {},
	deferredTasks: [],

	// UI Actions
	toggleSidebar: () => set((s) => ({ sidebarOpen: !s.sidebarOpen })),
	toggleJian: () =>
		set((s) => {
			const nextOpen = !s.jianOpen;
			return {
				jianOpen: nextOpen,
				previewOpen: nextOpen ? false : s.previewOpen,
				...(nextOpen ? { activePanel: null } : {}),
			};
		}),
	togglePreview: () =>
		set((s) => {
			const nextOpen = !s.previewOpen;
			return {
				previewOpen: nextOpen,
				activePanel: nextOpen ? null : s.activePanel,
				jianOpen: nextOpen ? false : s.jianOpen,
			};
		}),
	openPreview: (tab) =>
		set((s) => ({
			previewOpen: true,
			previewTab: tab,
			activePanel: null,
			jianOpen: false,
			browserCardCollapsed: tab === "browser" ? false : s.browserCardCollapsed,
		})),
	closePreview: () => set({ previewOpen: false }),
	setSidebarWidth: (w) => set({ sidebarWidth: w }),
	setJianWidth: (w) => set({ jianWidth: w }),
	setPreviewWidth: (w) => set({ previewWidth: w }),
	toggleOps: () =>
		set((s) => {
			const nextOpen = !s.opsOpen;
			const nextFullscreen = nextOpen ? s.opsFullscreen : false;
			const nextMode: WorkspaceMode = nextOpen ? (nextFullscreen ? "canvas" : "split") : "chat";
			return {
				opsOpen: nextOpen,
				opsFullscreen: nextFullscreen,
				workspaceMode: nextMode,
				previewOpen: nextOpen ? false : s.previewOpen,
				activePanel: null,
			};
		}),
	openOps: (mode) =>
		set((s) => {
			const nextFullscreen = s.opsFullscreen;
			return {
				opsOpen: true,
				opsFullscreen: nextFullscreen,
				workspaceMode: nextFullscreen ? "canvas" : "split",
				opsViewMode: mode ?? s.opsViewMode,
				previewOpen: false,
				jianOpen: false,
				activePanel: null,
			};
		}),
	closeOps: () =>
		set({ opsOpen: false, opsFullscreen: false, workspaceMode: "chat", jianOpen: false }),
	toggleOpsFullscreen: () =>
		set((s) => {
			const nextFullscreen = !s.opsFullscreen;
			if (!s.opsOpen) return { opsFullscreen: nextFullscreen };
			return {
				opsFullscreen: nextFullscreen,
				workspaceMode: nextFullscreen ? "canvas" : "split",
			};
		}),
	setWorkspaceMode: (mode) =>
		set({
			workspaceMode: mode,
			opsOpen: mode !== "chat",
			opsFullscreen: mode === "canvas",
		}),
	setTheme: (theme) => {
		set({ theme });
		if (typeof document !== "undefined") {
			document.documentElement.dataset.theme = theme;
		}
		api.savePreferences({ theme }).catch(() => {});
	},
	togglePinnedModel: (modelKey) => {
		const key = String(modelKey || "").trim();
		if (!key) return;
		set((s) => ({
			pinnedModels: s.pinnedModels.includes(key)
				? s.pinnedModels.filter((k) => k !== key)
				: [...s.pinnedModels, key],
		}));
		api.savePreferences({ pinnedModels: get().pinnedModels }).catch(() => {});
	},
	setCommandPaletteOpen: (open) => set({ commandPaletteOpen: open }),
	toggleCommandPalette: () => set((s) => ({ commandPaletteOpen: !s.commandPaletteOpen })),
	setOpsWidth: (w) => set({ opsWidth: w }),
	setOpsViewMode: (mode) => set({ opsViewMode: mode }),
	setSelectedOpsNodeId: (nodeId) => set({ selectedOpsNodeId: nodeId }),
	openNodeWindow: (nodeId) =>
		set((s) => {
			if (!nodeId) return {};
			if (s.openNodeWindows.includes(nodeId)) {
				return { activeNodeWindowId: nodeId };
			}
			const next = [...s.openNodeWindows, nodeId].slice(-3);
			return { openNodeWindows: next, activeNodeWindowId: nodeId };
		}),
	closeNodeWindow: (nodeId) =>
		set((s) => {
			if (!s.openNodeWindows.includes(nodeId)) return {};
			const next = s.openNodeWindows.filter((id) => id !== nodeId);
			const active = s.activeNodeWindowId === nodeId ? next[next.length - 1] ?? null : s.activeNodeWindowId;
			return { openNodeWindows: next, activeNodeWindowId: active };
		}),
	focusNodeWindow: (nodeId) =>
		set((s) => {
			if (!nodeId) return {};
			if (s.openNodeWindows.includes(nodeId)) return { activeNodeWindowId: nodeId };
			const next = [...s.openNodeWindows, nodeId].slice(-3);
			return { openNodeWindows: next, activeNodeWindowId: nodeId };
		}),
	setLedgerDrawerOpen: (open) => set({ ledgerDrawerOpen: open }),
	ingestBranchStreamEvent: (ev) => {
		const nodeId = ev.nodeId;
		if (!nodeId) return;
		set((s) => {
			const prev = s.branchLiveStreams[nodeId];
			const base = prev && prev.runId === ev.runId ? prev : null;
			const eventType = String(ev.eventType || "");
			const isTerminal =
				eventType === "agent_end" ||
				eventType === "completed" ||
				eventType === "failed" ||
				eventType === "aborted";
			let activeTool = base?.activeTool || "";
			if (eventType === "tool_execution_start" || eventType === "tool_start") {
				activeTool = ev.toolName || activeTool || "tool";
			} else if (eventType === "tool_execution_end" || eventType === "tool_end") {
				if (!ev.toolName || ev.toolName === activeTool) activeTool = "";
			} else if (isTerminal) {
				activeTool = "";
			}
			const streamingText = base
				? typeof ev.deltaText === "string" && ev.deltaText.length > 0
					? `${base.streamingText}${ev.deltaText}`
					: base.streamingText
				: typeof ev.deltaText === "string"
					? ev.deltaText
					: "";
			const events = [...(base?.events || []), ev].slice(-60);
			const isLive = isTerminal
				? false
				: eventType === "agent_start"
					? true
					: base
						? base.isLive
						: true;
			const updatedAt =
				typeof ev.ts === "number" && Number.isFinite(ev.ts) ? ev.ts : Date.now();
			const entry: BranchLiveStream = {
				runId: ev.runId || base?.runId || "",
				isLive,
				activeTool,
				streamingText,
				events,
				updatedAt,
			};
			return { branchLiveStreams: { ...s.branchLiveStreams, [nodeId]: entry } };
		});
	},
	clearBranchStream: (nodeId) =>
		set((s) => {
			if (!(nodeId in s.branchLiveStreams)) return {};
			const next = { ...s.branchLiveStreams };
			delete next[nodeId];
			return { branchLiveStreams: next };
		}),
	queueComposerDraft: (text) => set({ pendingComposerDraft: text }),
	consumeComposerDraft: () => {
		const txt = get().pendingComposerDraft;
		if (txt !== null) set({ pendingComposerDraft: null });
		return txt;
	},
	setRightWorkspaceTab: (tab) => set({ rightWorkspaceTab: tab }),
	setMemoryDrawerOpen: (open) => set({ memoryDrawerOpen: open }),
	togglePanel: (panel) => set((s) => ({ activePanel: s.activePanel === panel ? null : panel, guideOpen: false })),
	closePanel: () => set({ activePanel: null }),
	openSettings: (tab) => set((s) => ({ activePanel: null, guideOpen: false, settingsOpen: true, settingsTab: tab ?? s.settingsTab })),
	closeSettings: () => set({ settingsOpen: false }),
	setSettingsTab: (tab) => set({ settingsTab: tab }),
	openGuide: () => set({ activePanel: null, settingsOpen: false, newSessionModalOpen: false, guideOpen: true }),
	closeGuide: () => set({ guideOpen: false }),
	toggleGuide: () => set((s) => ({ activePanel: null, settingsOpen: false, newSessionModalOpen: false, guideOpen: !s.guideOpen })),
	openNewSessionModal: () => set({ activePanel: null, settingsOpen: false, guideOpen: false, newSessionModalOpen: true }),
	closeNewSessionModal: () => set({ newSessionModalOpen: false }),
	openFolderPicker: () => set({ activePanel: null, settingsOpen: false, guideOpen: false, newSessionModalOpen: false, folderPickerOpen: true }),
	closeFolderPicker: () => set({ folderPickerOpen: false }),
	resetLayout: () =>
		set({
			sidebarOpen: true,
			sidebarWidth: 240,
			jianOpen: false,
			jianWidth: 292,
			previewOpen: false,
			previewWidth: 500,
			opsOpen: false,
			opsFullscreen: false,
			workspaceMode: "chat",
			opsWidth: 600,
		}),
	setBrowserCardCollapsed: (collapsed) => set({ browserCardCollapsed: collapsed }),
	showToast: (msg) => {
		if (toastTimer) clearTimeout(toastTimer);
		set({ toast: msg });
		toastTimer = setTimeout(() => {
			set((s) => (s.toast === msg ? { toast: null } : s));
		}, 3200);
	},

	// Data Actions
	initLoad: async () => {
		const [wsRes, allSesRes, mRes, pRes, mcpPreRes, kbPreRes, rpRes, execEnvRes, prefRes] = await Promise.all([
			api.listWorkspaces(),
			api.listAllWorkspaceSessions().catch(() => ({ sessionsByWorkspace: {} })),
			api.listModels(),
			api.listProviders(),
			api.listMcpPresets().catch(() => ({ presets: [] })),
			api.listKbPresets().catch(() => ({ presets: [] })),
			api.listRoleProfiles().catch(() => ({ profiles: [], modelRouting: { reasoningModel: "", fastModel: "" } })),
			api.getExecutionEnv().catch(() => ({ env: null })),
			api.getPreferences().catch(() => null),
		]);
		const firstWsId = wsRes.workspaces[0]?.id || null;
		const prefs = prefRes?.preferences ?? null;
		const loadedTheme: UiTheme = prefs?.theme === "light" ? "light" : "dark";
		const loadedMode: WorkspaceMode =
			prefs?.defaultLayoutMode === "split" || prefs?.defaultLayoutMode === "canvas"
				? prefs.defaultLayoutMode
				: "chat";
		if (typeof document !== "undefined") {
			document.documentElement.dataset.theme = loadedTheme;
		}
		set({
			workspaces: wsRes.workspaces,
			sessionsByWorkspace: allSesRes.sessionsByWorkspace,
			models: mRes.models,
			providers: pRes.providers,
			mcpPresets: mcpPreRes.presets,
			kbPresets: kbPreRes.presets,
			roleProfiles: rpRes.profiles,
			modelRouting: rpRes.modelRouting,
			execEnv: execEnvRes.env,
			activeWsId: firstWsId,
			theme: loadedTheme,
			pinnedModels: Array.isArray(prefs?.pinnedModels) ? prefs.pinnedModels : [],
			workspaceMode: loadedMode,
			opsOpen: loadedMode !== "chat",
			opsFullscreen: loadedMode === "canvas",
		});
		if (firstWsId) {
			await get().loadWorkspaceResources(firstWsId);
		}
	},

	selectWorkspace: (wsId) => {
		const switched = get().activeWsId !== wsId;
		set({
			activeSessionId: null,
			activeWsId: wsId,
			browserState: null,
			...(switched
				? {
						openNodeWindows: [],
						activeNodeWindowId: null,
						branchLiveStreams: {},
					}
				: {}),
		});
		get().loadWorkspaceResources(wsId).catch((err) => {
			get().showToast(`加载失败：${err instanceof Error ? err.message : String(err)}`);
		});
	},

	loadWorkspaceResources: async (wsId, fileToOpen = "scope.json") => {
		const reqSeq = ++workspaceLoadSeq;
		const [sesRes, filesRes, sourceRes, skillsRes, auditRes, chkRes, memRes, mcpRes, kbRes, wfRes, brRes, opsRes, tpRes, execRes, rpRes] = await Promise.all([
			api.listSessions(wsId),
			api.listWorkspaceFiles(wsId),
			api.listTargetSourceFiles(wsId).catch(() => ({ root: "", files: [] })),
			api.listSkills(wsId),
			api.listAuditLogs(wsId),
			api.listCheckpoints(wsId),
			api.listMemory(wsId),
			api.listMcpServers(wsId),
			api.listKbSources(wsId),
			api.listWorkflows(wsId),
			api.browserState(wsId).catch(() => ({ state: null })),
			api.getOpsGraph(wsId).catch(() => ({ graph: null })),
			api.listToolpacks(wsId).catch(() => ({ toolpacks: [] })),
			api.getWorkspaceExecution(wsId).catch(() => ({ env: null, status: null })),
			api.listRoleProfiles(wsId).catch(() => ({ profiles: [], modelRouting: get().modelRouting })),
		]);

		let fileContent = "";
		let selectedPath = fileToOpen;
		try {
			const f = await api.readWorkspaceFile(wsId, fileToOpen);
			selectedPath = f.path;
			fileContent = f.content;
		} catch {
			fileContent = "";
		}

		// Ignore stale response if user switched workspaces while requests were in flight
		if (reqSeq !== workspaceLoadSeq || get().activeWsId !== wsId) return;

		set((s) => ({
			sessions: sesRes.sessions,
			sessionsByWorkspace: { ...s.sessionsByWorkspace, [wsId]: sesRes.sessions },
			files: filesRes.files,
			workspaceDirPath: "",
			targetSourceFiles: sourceRes.files,
			targetSourceDirPath: "",
			skills: skillsRes.skills,
			skillBundles: skillsRes.bundles,
			skillSources: skillsRes.sources,
			auditLogs: auditRes.logs,
			checkpoints: chkRes.checkpoints,
			memoryItems: memRes.items,
			mcpServers: mcpRes.servers,
			kbSources: kbRes.sources,
			workflows: wfRes.runs,
			browserState: brRes.state,
			opsGraph: opsRes.graph,
			toolpacks: tpRes.toolpacks,
			roleProfiles: rpRes.profiles.length > 0 ? rpRes.profiles : s.roleProfiles,
			modelRouting: rpRes.modelRouting,
			execEnv: execRes.env ?? get().execEnv,
			workspaceExecStatus: execRes.status,
			selectedOpsNodeId: null,
			selectedFilePath: selectedPath,
			fileContent,
			selectedFileReadOnly: false,
			activeSessionId:
				s.activeSessionId && sesRes.sessions.some((ses) => ses.id === s.activeSessionId)
					? s.activeSessionId
					: sesRes.sessions[0]?.id || null,
		}));
	},

	selectSession: (sessionId) => set({ activeSessionId: sessionId }),
	openWorkspaceSession: async (wsId, sessionId) => {
		if (get().activeWsId === wsId) {
			set({ activeSessionId: sessionId });
			return;
		}
		set({
			activeWsId: wsId,
			activeSessionId: sessionId,
			browserState: null,
			openNodeWindows: [],
			activeNodeWindowId: null,
			branchLiveStreams: {},
		});
		try {
			await get().loadWorkspaceResources(wsId);
			if (get().activeWsId === wsId) {
				set({ activeSessionId: sessionId });
			}
		} catch (err) {
			get().showToast(`切换工作区失败：${err instanceof Error ? err.message : String(err)}`);
		}
	},
	refreshAllWorkspaceSessions: async () => {
		const res = await api.listAllWorkspaceSessions().catch(() => null);
		if (res) {
			set({ sessionsByWorkspace: res.sessionsByWorkspace });
		}
	},
	setBrowserState: (state) => set({ browserState: state }),
	setWsConnected: (connected) => set({ wsConnected: connected }),
	resetSessionRuntimeState: () =>
		set({
			turns: [],
			todos: [],
			contextUsage: null,
			sessionStats: null,
			subagents: [],
			subagentProgress: {},
			deferredTasks: [],
			pendingApprovals: [],
			streamingTurnId: null,
			isStreaming: false,
			streamRetryNotice: null,
		}),

	handleWsMessage: (msg) => {
		switch (msg.type) {
			case "stream_retry": {
				const attemptRaw = Number(msg.attempt);
				const maxAttemptsRaw = Number(msg.maxAttempts);
				const delayRaw = Number(msg.delayMs ?? msg.delay_ms);
				set({
					streamRetryNotice: {
						attempt:
							Number.isFinite(attemptRaw) && attemptRaw > 0 ? Math.floor(attemptRaw) : 1,
						maxAttempts:
							Number.isFinite(maxAttemptsRaw) && maxAttemptsRaw > 0
								? Math.floor(maxAttemptsRaw)
								: Math.max(1, Number.isFinite(attemptRaw) ? Math.floor(attemptRaw) : 1),
						reason:
							typeof msg.reason === "string" && msg.reason.trim()
								? msg.reason
								: typeof msg.error === "string" && msg.error.trim()
									? msg.error
									: typeof msg.message === "string" && msg.message.trim()
										? msg.message
										: CHAT_RETRY_FALLBACK_REASON,
						delayMs: Number.isFinite(delayRaw) && delayRaw > 0 ? Math.round(delayRaw) : 0,
					},
				});
				break;
			}
			case "context_usage": {
				const rawUsage = msg.contextUsage ?? msg.usage ?? msg;
				set({ contextUsage: normalizeContextUsage(rawUsage) });
				break;
			}
			case "session_snapshot": {
				const st = msg.state as {
					isStreaming: boolean;
					thinkingLevel: ThinkingLevel;
					roleProfile?: string;
					model: { provider: string; id: string; name?: string } | null;
					messages: unknown[];
					contextUsage?: ContextUsageInfo | null;
					stats?: SessionUsageStats | null;
					todos?: TodoItem[];
				};
				let turns = messagesToTurns(st.messages || []);
				let streamingTurnId: string | null = null;
				let isStreaming = Boolean(st.isStreaming);
				const buffered = (msg.bufferedEvents as Array<Record<string, unknown>> | undefined) || [];
				for (const b of buffered) {
					const next = applyStreamEventToTurns(turns, b, streamingTurnId);
					turns = next.turns;
					streamingTurnId = next.streamingTurnId;
					if (next.isStreaming !== undefined) isStreaming = next.isStreaming;
				}
				set({
					isStreaming,
					streamingTurnId,
					thinkingLevel: st.thinkingLevel || "medium",
					currentRoleProfile: st.roleProfile || "general",
					currentModel: st.model || null,
					turns,
					todos: Array.isArray(st.todos) ? st.todos : [],
					contextUsage: st.contextUsage !== undefined ? normalizeContextUsage(st.contextUsage) : null,
					sessionStats: st.stats ?? null,
					pendingApprovals: (msg.pendingApprovals as ApprovalRequest[]) || [],
					subagents: (msg.subagents as SubagentRun[]) || [],
					deferredTasks: (msg.deferredTasks as DeferredTask[]) || [],
					streamRetryNotice: null,
				});
				break;
			}
			case "agent_start":
			case "message_update":
			case "tool_execution_start":
			case "tool_execution_update":
			case "tool_execution_end": {
				set((s) => {
					const next = applyStreamEventToTurns(s.turns, msg, s.streamingTurnId);
					return {
						turns: next.turns,
						streamingTurnId: next.streamingTurnId,
						isStreaming: next.isStreaming !== undefined ? next.isStreaming : s.isStreaming,
						...(msg.type === "message_update" ? { streamRetryNotice: null } : {}),
					};
				});
				break;
			}
			case "agent_end": {
				set((s) => {
					const next = applyStreamEventToTurns(s.turns, msg, s.streamingTurnId);
					return {
						turns: next.turns,
						streamingTurnId: null,
						isStreaming: false,
						streamRetryNotice: null,
					};
				});
				const wsId = get().activeWsId;
				if (wsId) {
					api.listSessions(wsId).then((r) => set({ sessions: r.sessions })).catch(() => {});
				}
				break;
			}
			case "approval_request": {
				const apr = msg.approval as ApprovalRequest;
				set((s) => ({ pendingApprovals: [...s.pendingApprovals, apr] }));
				break;
			}
			case "approval_resolved": {
				const id = String(msg.approvalId);
				set((s) => ({ pendingApprovals: s.pendingApprovals.filter((a) => a.approvalId !== id) }));
				break;
			}
			case "checkpoint_created": {
				const chk = msg.checkpoint as Checkpoint | undefined;
				if (chk) set((s) => ({ checkpoints: [chk, ...s.checkpoints].slice(0, 50) }));
				break;
			}
			case "subagent_progress": {
				const runId = String(msg.runId || "");
				if (!runId) break;
				set((s) => ({
					subagentProgress: {
						...s.subagentProgress,
						[runId]: {
							role: String(msg.role || "subagent"),
							toolName: String(msg.toolName || ""),
							eventType: String(msg.eventType || ""),
						},
					},
				}));
				break;
			}
			case "subagent_event": {
				const run = msg.run as SubagentRun | undefined;
				if (!run) break;
				set((s) => {
					const idx = s.subagents.findIndex((r) => r.id === run.id);
					const nextProgress = { ...s.subagentProgress };
					if (run.status !== "running") delete nextProgress[run.id];
					if (idx >= 0) {
						const copy = [...s.subagents];
						copy[idx] = run;
						return { subagents: copy, subagentProgress: nextProgress };
					}
					return { subagents: [run, ...s.subagents] };
				});
				break;
			}
			case "deferred_task_event": {
				const task = msg.task as DeferredTask | undefined;
				if (!task) break;
				set((s) => {
					const idx = s.deferredTasks.findIndex((t) => t.id === task.id);
					if (idx >= 0) {
						const copy = [...s.deferredTasks];
						copy[idx] = task;
						return { deferredTasks: copy };
					}
					return { deferredTasks: [task, ...s.deferredTasks] };
				});
				break;
			}
			case "workflow_event": {
				const wf = msg.run as WorkflowRun | undefined;
				if (!wf) break;
				set((s) => {
					const idx = s.workflows.findIndex((w) => w.id === wf.id);
					if (idx >= 0) {
						const copy = [...s.workflows];
						copy[idx] = wf;
						return { workflows: copy };
					}
					return { workflows: [wf, ...s.workflows] };
				});
				break;
			}
			case "audit_log": {
				const log = msg.log as AuditLog | undefined;
				if (log) set((s) => ({ auditLogs: [log, ...s.auditLogs].slice(0, 100) }));
				break;
			}
			case "todo_updated": {
				const todos = Array.isArray(msg.todos) ? (msg.todos as TodoItem[]) : [];
				set({ todos });
				break;
			}
			case "usage_updated": {
				set({
					contextUsage: normalizeContextUsage(msg.contextUsage),
					sessionStats: (msg.stats as SessionUsageStats | null) ?? null,
				});
				break;
			}
			case "branch_stream_event": {
				const nodeId = typeof msg.nodeId === "string" ? msg.nodeId : "";
				if (!nodeId) break;
				const wsId = typeof msg.workspaceId === "string" ? msg.workspaceId : "";
				if (wsId && get().activeWsId && wsId !== get().activeWsId) break;
				const ts =
					typeof msg.ts === "number"
						? msg.ts
						: typeof msg.timestamp === "number"
							? msg.timestamp
							: Date.now();
				get().ingestBranchStreamEvent({
					ts,
					workspaceId: wsId || get().activeWsId || "",
					nodeId,
					runId: typeof msg.runId === "string" ? msg.runId : "",
					eventType: typeof msg.eventType === "string" ? msg.eventType : "",
					...(typeof msg.toolName === "string" ? { toolName: msg.toolName } : {}),
					...(typeof msg.deltaText === "string" ? { deltaText: msg.deltaText } : {}),
					...(typeof msg.message === "string" ? { message: msg.message } : {}),
					...(typeof msg.deltaKind === "string" ? { deltaKind: msg.deltaKind } : {}),
				});
				break;
			}
			case "branch_event": {
				const wsId = typeof msg.workspaceId === "string" ? msg.workspaceId : get().activeWsId;
				if (!wsId || wsId !== get().activeWsId) break;
				const action = typeof msg.action === "string" ? msg.action : "";
				const nodeId = typeof msg.nodeId === "string" ? msg.nodeId : "";
				const runId = typeof msg.runId === "string" ? msg.runId : "";
				if (nodeId && (action === "started" || action === "continued" || action === "completed" || action === "failed" || action === "aborted")) {
					const isTerminal = action === "completed" || action === "failed" || action === "aborted";
					set((s) => {
						const prev = s.branchLiveStreams[nodeId];
						if (isTerminal) {
							if (!prev) return {};
							if (runId && prev.runId && prev.runId !== runId) return {};
							return {
								branchLiveStreams: {
									...s.branchLiveStreams,
									[nodeId]: {
										...prev,
										isLive: false,
										activeTool: "",
										updatedAt: Date.now(),
									},
								},
							};
						}
						const sameRun = Boolean(prev && (!runId || prev.runId === runId));
						return {
							branchLiveStreams: {
								...s.branchLiveStreams,
								[nodeId]: {
									runId: runId || prev?.runId || "",
									isLive: true,
									activeTool: "",
									streamingText: sameRun && prev ? prev.streamingText : "",
									events: sameRun && prev ? prev.events : [],
									updatedAt: Date.now(),
								},
							},
						};
					});
				}
				if (msg.graph && typeof msg.graph === "object") {
					set({ opsGraph: msg.graph as OpsGraphSnapshot });
				} else {
					api.getOpsGraph(wsId)
						.then((res) => {
							if (get().activeWsId === wsId && res.graph) {
								set({ opsGraph: res.graph });
							}
						})
						.catch(() => {});
				}
				break;
			}
			case "ops_graph_updated": {
				if (msg.workspaceId === get().activeWsId && msg.graph) {
					set({ opsGraph: msg.graph as OpsGraphSnapshot });
				}
				break;
			}
			case "model_changed": {
				const m = msg.model as { provider: string; id: string; name?: string };
				set({ currentModel: m });
				get().showToast(`已切换模型：${m.provider}/${m.id}`);
				break;
			}
			case "thinking_level_changed":
				set({ thinkingLevel: msg.level as ThinkingLevel });
				break;
			case "role_profile_changed": {
				const roleProfile = String(msg.roleProfile || "general");
				const model = msg.model as { provider: string; id: string; name?: string } | null | undefined;
				set((s) => ({
					currentRoleProfile: roleProfile,
					currentModel: model || s.currentModel,
				}));
				const rpName = get().roleProfiles.find((r) => r.id === roleProfile)?.name || roleProfile;
				get().showToast(model ? `角色已切换：${rpName}（${model.provider}/${model.id}）` : `角色已切换：${rpName}`);
				break;
			}
			case "compacted": {
				if (msg.contextUsage !== undefined || msg.stats !== undefined) {
					set({
						contextUsage:
							msg.contextUsage !== undefined
								? normalizeContextUsage(msg.contextUsage)
								: get().contextUsage,
						sessionStats: (msg.stats as SessionUsageStats | null) ?? get().sessionStats,
					});
				}
				get().showToast("上下文压缩完成");
				break;
			}
			case "error":
				set({ isStreaming: false });
				get().showToast(`错误：${String(msg.message || "未知错误")}`);
				break;
		}
	},

	appendUserTurn: (text, images) =>
		set((s) => ({
			turns: [
				...s.turns,
				{
					id: `u-${Date.now()}`,
					role: "user",
					text,
					images: images && images.length > 0 ? images : undefined,
					timestamp: Date.now(),
				},
			],
		})),
	setSelectedFile: (filePath, content, readOnly = false) =>
		set({ selectedFilePath: filePath, fileContent: content, selectedFileReadOnly: readOnly }),
	refreshWorkspaceFiles: async (relDir = "") => {
		const wsId = get().activeWsId;
		if (!wsId) return;
		const res = await api.listWorkspaceFiles(wsId, relDir).catch(() => ({ files: [] }));
		if (get().activeWsId !== wsId) return;
		set({ files: res.files, workspaceDirPath: relDir });
	},
	refreshTargetSourceFiles: async (relDir = "") => {
		const wsId = get().activeWsId;
		if (!wsId) return;
		const res = await api.listTargetSourceFiles(wsId, relDir).catch(() => ({ root: "", files: [] }));
		set({ targetSourceFiles: res.files, targetSourceDirPath: relDir });
	},
	setWorkspaces: (fn) => set((s) => ({ workspaces: fn(s.workspaces) })),
	setSessions: (fn) =>
		set((s) => {
			const next = fn(s.sessions);
			return {
				sessions: next,
				sessionsByWorkspace: s.activeWsId
					? { ...s.sessionsByWorkspace, [s.activeWsId]: next }
					: s.sessionsByWorkspace,
			};
		}),
	setMemoryItems: (fn) => set((s) => ({ memoryItems: fn(s.memoryItems) })),
	setMcpServers: (fn) => set((s) => ({ mcpServers: fn(s.mcpServers) })),
	setProvidersAndModels: (providers, models) => set({ providers, models }),
	setSkillBundlePayload: (payload) =>
		set({ skills: payload.skills, skillBundles: payload.bundles, skillSources: payload.sources }),
	setKbSources: (fn) => set((s) => ({ kbSources: fn(s.kbSources) })),
	refreshSkills: async () => {
		const wsId = get().activeWsId;
		if (!wsId) return;
		const res = await api.listSkills(wsId);
		set({ skills: res.skills, skillBundles: res.bundles, skillSources: res.sources });
	},
	setWorkflows: (fn) => set((s) => ({ workflows: fn(s.workflows) })),
	setSubagents: (fn) => set((s) => ({ subagents: fn(s.subagents) })),
	setAuditLogs: (logs) => set({ auditLogs: logs }),
	setOpsGraph: (graph) => set({ opsGraph: graph }),
	setToolpacks: (toolpacks) => set({ toolpacks }),
	refreshToolpacks: async () => {
		const wsId = get().activeWsId;
		if (!wsId) return;
		const res = await api.listToolpacks(wsId).catch(() => ({ toolpacks: [] }));
		set({ toolpacks: res.toolpacks });
	},
	setModelRouting: (modelRouting) => set({ modelRouting }),
	setRoleProfiles: (roleProfiles) => set({ roleProfiles }),
	refreshRoleProfiles: async (wsId) => {
		const id = wsId ?? get().activeWsId ?? undefined;
		const res = await api.listRoleProfiles(id).catch(() => null);
		if (res) {
			set({ roleProfiles: res.profiles, modelRouting: res.modelRouting });
		}
	},
	setCurrentRoleProfile: (currentRoleProfile) => set({ currentRoleProfile }),
	setExecEnv: (execEnv) => set({ execEnv }),
	setWorkspaceExecStatus: (workspaceExecStatus) => set({ workspaceExecStatus }),
	refreshExecutionState: async () => {
		const wsId = get().activeWsId;
		if (!wsId) {
			const res = await api.getExecutionEnv().catch(() => ({ env: null }));
			set({ execEnv: res.env });
			return;
		}
		const res = await api.getWorkspaceExecution(wsId).catch(() => ({ env: null, status: null }));
		set({ execEnv: res.env, workspaceExecStatus: res.status });
	},
}));

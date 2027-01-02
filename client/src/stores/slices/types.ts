import type { StateCreator } from "zustand";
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
	ExportModalTarget,
	KbPreset,
	KbSource,
	McpPreset,
	McpServerState,
	ModelInfo,
	ModelTierRouting,
	OpsGraphSnapshot,
	PromptImageAttachment,
	ProviderSummary,
	RoleProfileDef,
	Session,
	SessionLiveStatus,
	SessionUsageStats,
	SkillBundle,
	SkillInfo,
	SkillSource,
	StreamRetryNotice,
	SubagentRun,
	ThinkingLevel,
	TodoItem,
	ToolpackView,
	TreeQuotaPreset,
	UiTheme,
	Workspace,
	WorkspaceExecStatus,
	WorkspaceFileEntry,
	WorkspaceMode,
} from "../../types";
import type { OpsGraphDeltaPatch } from "../ops-delta";

export type PreviewTab = "browser" | "terminal" | "editor";
export type OpsViewMode = "all" | "recon" | "campaign" | "manage" | "reverse" | "hot_only";
export type RightWorkspaceTab = "files" | "checkpoints";
export type RightPaneTab = "canvas" | "browser";
export type FloatingPanelId = "activity" | "workflows" | "skills" | "mcp" | "kb" | "toolpacks" | null;
export type SettingsTab = "workspace" | "assistants" | "runtime" | "providers" | "security" | "mcp" | "kb" | "browser" | "general";

export interface BranchLiveStream {
	runId: string;
	isLive: boolean;
	activeTool: string;
	streamingText: string;
	events: BranchLiveEvent[];
	updatedAt: number;
}

export interface UiSlice {
	sidebarOpen: boolean;
	sidebarWidth: number;
	jianOpen: boolean;
	jianWidth: number;
	previewOpen: boolean;
	previewWidth: number;
	previewTab: PreviewTab;
	workspaceMode: WorkspaceMode;
	pendingComposerDraft: string | null;
	rightWorkspaceTab: RightWorkspaceTab;
	rightPaneTab: RightPaneTab;
	activePanel: FloatingPanelId;
	settingsOpen: boolean;
	settingsTab: SettingsTab;
	guideOpen: boolean;
	newSessionModalOpen: boolean;
	folderPickerOpen: boolean;
	exportModalTarget: ExportModalTarget | null;
	browserCardCollapsed: boolean;
	toast: string | null;
	theme: UiTheme;
	pinnedModels: string[];
	finalReportEnabled: boolean;
	commandPaletteOpen: boolean;

	toggleSidebar: () => void;
	toggleJian: () => void;
	togglePreview: () => void;
	openPreview: (tab: PreviewTab) => void;
	closePreview: () => void;
	setSidebarWidth: (w: number) => void;
	setJianWidth: (w: number) => void;
	setPreviewWidth: (w: number) => void;
	queueComposerDraft: (text: string) => void;
	consumeComposerDraft: () => string | null;
	setRightWorkspaceTab: (tab: RightWorkspaceTab) => void;
	setRightPaneTab: (tab: RightPaneTab) => void;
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
	openExportModal: (target: ExportModalTarget) => void;
	closeExportModal: () => void;
	resetLayout: () => void;
	setBrowserCardCollapsed: (collapsed: boolean) => void;
	showToast: (msg: string) => void;
	setWorkspaceMode: (mode: WorkspaceMode) => void;
	setTheme: (theme: UiTheme) => void;
	togglePinnedModel: (modelKey: string) => void;
	setFinalReportEnabled: (enabled: boolean, persist?: boolean) => void;
	toggleFinalReport: () => void;
	setCommandPaletteOpen: (open: boolean) => void;
	toggleCommandPalette: () => void;
}

export type OpsGraphScopeMode = "session" | "workspace";

export interface OpsCanvasSlice {
	opsOpen: boolean;
	opsFullscreen: boolean;
	opsWidth: number;
	opsViewMode: OpsViewMode;
	opsGraphScope: OpsGraphScopeMode;
	selectedOpsNodeId: string | null;
	openNodeWindows: string[];
	activeNodeWindowId: string | null;
	opsGraph: OpsGraphSnapshot | null;
	opsGraphCache: Record<string, OpsGraphSnapshot>;
	opsGraphOwnerKey: string | null;
	branchLiveStreams: Record<string, BranchLiveStream>;
	workspaceEventSeq: number;
	/** Current drilled-down scope room id (null = workspace root room). */
	activeScopeId: string | null;
	/** Child scope folder ids currently flat-inline expanded in the canvas. */
	expandedScopeIds: string[];
	/** Pure front-end filter: hide child scope folders whose resolved status is `failed` (default off). */
	hideFailedScopes: boolean;

	toggleOps: () => void;
	openOps: (mode?: OpsViewMode) => void;
	closeOps: () => void;
	toggleOpsFullscreen: () => void;
	setOpsWidth: (w: number) => void;
	setOpsViewMode: (mode: OpsViewMode) => void;
	setOpsGraphScope: (scope: OpsGraphScopeMode) => void;
	refreshActiveOpsGraph: () => Promise<void>;
	setSelectedOpsNodeId: (nodeId: string | null) => void;
	openNodeWindow: (nodeId: string) => void;
	closeNodeWindow: (nodeId: string) => void;
	focusNodeWindow: (nodeId: string) => void;
	ingestBranchStreamEvent: (ev: BranchLiveEvent) => void;
	clearBranchStream: (nodeId: string) => void;
	setOpsGraph: (graph: OpsGraphSnapshot | null) => void;
	applyOpsDelta: (patch: OpsGraphDeltaPatch) => void;
	recordWorkspaceEventSeq: (seq: number) => void;
	enterScope: (scopeId: string | null) => void;
	toggleExpandScope: (scopeId: string) => void;
	toggleHideFailedScopes: () => void;
	resetScopeView: () => void;
}

export interface WorkspaceSlice {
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
	mcpServers: McpServerState[];
	mcpPresets: McpPreset[];
	kbSources: KbSource[];
	kbPresets: KbPreset[];
	browserState: BrowserState | null;
	toolpacks: ToolpackView[];
	roleProfiles: RoleProfileDef[];
	modelRouting: ModelTierRouting;
	execEnv: ExecutionEnvProbe | null;
	workspaceExecStatus: WorkspaceExecStatus | null;
	treeQuotaPresets: TreeQuotaPreset[];

	initLoad: () => Promise<void>;
	selectWorkspace: (wsId: string) => void;
	loadWorkspaceResources: (wsId: string, fileToOpen?: string) => Promise<void>;
	selectSession: (sessionId: string | null) => void;
	openWorkspaceSession: (wsId: string, sessionId: string) => Promise<void>;
	refreshAllWorkspaceSessions: () => Promise<void>;
	setBrowserState: (state: BrowserState | null) => void;
	setSelectedFile: (filePath: string, content: string, readOnly?: boolean) => void;
	refreshWorkspaceFiles: (relDir?: string) => Promise<void>;
	refreshTargetSourceFiles: (relDir?: string) => Promise<void>;
	setWorkspaces: (fn: (prev: Workspace[]) => Workspace[]) => void;
	setSessions: (fn: (prev: Session[]) => Session[]) => void;
	replaceWorkspaceSessions: (wsId: string, sessions: Session[]) => void;
	setMcpServers: (fn: (prev: McpServerState[]) => McpServerState[]) => void;
	setProvidersAndModels: (providers: ProviderSummary[], models: ModelInfo[]) => void;
	setSkillBundlePayload: (payload: { skills: SkillInfo[]; bundles: SkillBundle[]; sources: SkillSource[] }) => void;
	setKbSources: (fn: (prev: KbSource[]) => KbSource[]) => void;
	refreshSkills: () => Promise<void>;
	setAuditLogs: (logs: AuditLog[]) => void;
	setToolpacks: (toolpacks: ToolpackView[]) => void;
	refreshToolpacks: () => Promise<void>;
	setModelRouting: (routing: ModelTierRouting) => void;
	setRoleProfiles: (profiles: RoleProfileDef[]) => void;
	setTreeQuotaPresets: (presets: TreeQuotaPreset[]) => void;
	updateSessionTreeQuota: (sessionId: string, maxDepth: number, maxConcurrency: number) => Promise<Session>;
	refreshRoleProfiles: (wsId?: string) => Promise<void>;
	setExecEnv: (env: ExecutionEnvProbe | null) => void;
	setWorkspaceExecStatus: (status: WorkspaceExecStatus | null) => void;
	refreshExecutionState: () => Promise<void>;
}

export interface SessionChatSlice {
	wsConnected: boolean;
	sessionLoading: boolean;
	turnsLoadedSessionId: string | null;
	turnsCache: Record<string, ChatTurnItem[]>;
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
	activeSubagentRunId: string | null;
	subagentProgress: Record<
		string,
		{
			role: string;
			toolName: string;
			eventType: string;
			livePulse?: {
				taskSnippet: string;
				toolName?: string;
				toolBrief?: string;
				latestText?: string;
				turns: number;
				startedAt: number;
			};
		}
	>;
	deferredTasks: DeferredTask[];
	streamRetryNotice: StreamRetryNotice | null;
	/** 按会话 id 记录的轻量实时状态：运行/活跃子代理/待审批/未读完成。 */
	sessionLiveStatus: Record<string, SessionLiveStatus>;

	setWsConnected: (connected: boolean) => void;
	resetSessionRuntimeState: (nextSessionId?: string | null) => void;
	handleWsMessage: (msg: Record<string, unknown>) => void;
	appendUserTurn: (text: string, images?: PromptImageAttachment[]) => void;
	setSubagents: (fn: (prev: SubagentRun[]) => SubagentRun[]) => void;
	setActiveSubagentRunId: (runId: string | null) => void;
	setCurrentRoleProfile: (profileId: string) => void;
	/** 打开/切到某会话时清除其后台完成未读标记。 */
	markSessionOpened: (sessionId: string | null) => void;
}

export type WorkbenchState = UiSlice & OpsCanvasSlice & WorkspaceSlice & SessionChatSlice;

export type WorkbenchSliceCreator<T> = StateCreator<WorkbenchState, [], [], T>;

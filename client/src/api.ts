import type {
	ApprovalMode,
	AuditLog,
	BrowserState,
	CapabilityItem,
	CapabilityKind,
	Checkpoint,
	CoverageFrontierCell,
	DeferredTask,
	ExecBackendConfig,
	ExecBackendType,
	ExecutionEnvProbe,
	FrontierState,
	FoxProfileInfo,
	FoxProfileListResponse,
	FoxProfilePublicConfig,
	FoxProfileState,
	FoxProfileStatus,
	HumanVerdict,
	HumanTakeoverLock,
	KbPreset,
	KbSearchHit,
	KbSource,
	LogExportOptions,
	LogExportResponse,
	McpDiagnosticReport,
	McpPresetBinding,
	McpPreset,
	McpProbeAllResult,
	McpServerState,
	ModelInfo,
	ModelTierRouting,
	NodeSubSessionData,
	NodeSubSessionMessage,
	OpsGraphSnapshot,
	OpsNode,
	OpsNodeType,
	OpsScopeConfig,
	PentestPhase,
	ProviderFetchModelsResult,
	ProviderSummary,
	ProviderTestResult,
	QuickSetupProviderResult,
	RoleProfileDef,
	RoleSkillMode,
	Session,
	SessionSearchHit,
	SkillBundle,
	SkillInfo,
	SkillSource,
	SubagentRun,
	SubagentRunTranscript,
	SubagentSpawnMode,
	ToolpackView,
	UserPreferences,
	Workspace,
	WorkspaceExecStatus,
	WorkspaceFileEntry,
} from "./types";

let cachedAuthToken: string | null = null;
let pendingAuthBootstrap: Promise<string | null> | null = null;

function readMetaAuthToken(): string | null {
	if (typeof document === "undefined") return null;
	const el = document.querySelector('meta[name="secdeck-token"]');
	const val = el?.getAttribute("content")?.trim();
	return val || null;
}

export function getClientAuthToken(): string | null {
	if (cachedAuthToken) return cachedAuthToken;
	const fromMeta = readMetaAuthToken();
	if (fromMeta) {
		cachedAuthToken = fromMeta;
		return fromMeta;
	}
	return null;
}

export async function refreshClientAuthToken(): Promise<string | null> {
	if (pendingAuthBootstrap) return pendingAuthBootstrap;
	pendingAuthBootstrap = (async () => {
		try {
			const res = await fetch("/api/auth/bootstrap", {
				method: "GET",
				credentials: "same-origin",
				cache: "no-store",
			});
			if (!res.ok) return null;
			const body = (await res.json().catch(() => ({}))) as { token?: string };
			const token = typeof body.token === "string" && body.token.trim() ? body.token.trim() : null;
			if (token) cachedAuthToken = token;
			return token;
		} catch {
			return null;
		} finally {
			pendingAuthBootstrap = null;
		}
	})();
	return pendingAuthBootstrap;
}

export async function ensureClientAuthToken(): Promise<string | null> {
	return getClientAuthToken() ?? (await refreshClientAuthToken());
}

async function req<T>(url: string, init?: RequestInit, allowAuthRetry = true): Promise<T> {
	const token = await ensureClientAuthToken();
	const headers: Record<string, string> = {
		"Content-Type": "application/json",
		...(token ? { "X-SecDeck-Token": token } : {}),
		...((init?.headers as Record<string, string> | undefined) || {}),
	};
	const res = await fetch(url, {
		credentials: "same-origin",
		...init,
		headers,
	});
	const data = await res.json().catch(() => ({}));
	if (
		res.status === 403 &&
		allowAuthRetry &&
		(data as { code?: string }).code === "AUTH_TOKEN_REQUIRED"
	) {
		cachedAuthToken = null;
		const fresh = await refreshClientAuthToken();
		if (fresh) {
			return req<T>(url, init, false);
		}
	}
	if (!res.ok) {
		throw new Error((data as { error?: string }).error || `HTTP ${res.status}`);
	}
	return data as T;
}

export const api = {
	listModels: () => req<{ models: ModelInfo[] }>("/api/models"),
	listProviders: () => req<{ providers: ProviderSummary[] }>("/api/providers"),
	revealProviderApiKey: (id: string) =>
		req<{ apiKey: string }>(`/api/providers/${encodeURIComponent(id)}/api-key`),
	testProvider: (payload: {
		id?: string;
		baseUrl?: string;
		api?: string;
		apiKey?: string;
		headers?: Record<string, string>;
		modelId?: string;
	}) =>
		req<ProviderTestResult>("/api/providers/test", {
			method: "POST",
			body: JSON.stringify(payload),
		}),
	fetchProviderModels: (payload: {
		id: string;
		baseUrl?: string;
		api?: string;
		apiKey?: string;
		headers?: Record<string, string>;
	}) =>
		req<ProviderFetchModelsResult>("/api/providers/fetch-models", {
			method: "POST",
			body: JSON.stringify(payload),
		}),
	quickSetupProvider: (
		id: string,
		body: {
			displayName?: string;
			baseUrl?: string;
			api?: string;
			apiKey?: string;
			headers?: Record<string, string>;
			autoEnableCount?: number;
		},
	) =>
		req<QuickSetupProviderResult>(`/api/providers/${encodeURIComponent(id)}/quick-setup`, {
			method: "POST",
			body: JSON.stringify(body ?? {}),
		}),
	saveProvider: (
		id: string,
		payload: {
			displayName?: string;
			baseUrl: string;
			api: string;
			apiKey?: string;
			clearApiKey?: boolean;
			headers?: Record<string, string>;
			isCustom?: boolean;
			seedDefaultModels?: boolean;
		},
	) =>
		req<{ providers: ProviderSummary[]; models: ModelInfo[] }>(`/api/providers/${encodeURIComponent(id)}`, {
			method: "PUT",
			body: JSON.stringify(payload),
		}),
	deleteProvider: (id: string) =>
		req<{ providers: ProviderSummary[]; models: ModelInfo[] }>(`/api/providers/${encodeURIComponent(id)}`, {
			method: "DELETE",
		}),
	addProviderModel: (
		providerId: string,
		payload: {
			modelId: string;
			displayName?: string;
			reasoning?: boolean;
			vision?: boolean;
			contextWindow?: number;
			maxTokens?: number;
			enabled?: boolean;
		},
	) =>
		req<{ providers: ProviderSummary[]; models: ModelInfo[] }>(
			`/api/providers/${encodeURIComponent(providerId)}/models`,
			{ method: "POST", body: JSON.stringify(payload) },
		),
	updateProviderModel: (
		providerId: string,
		modelId: string,
		payload: {
			displayName?: string;
			reasoning?: boolean;
			vision?: boolean;
			contextWindow?: number;
			maxTokens?: number;
			enabled?: boolean;
		},
	) =>
		req<{ providers: ProviderSummary[]; models: ModelInfo[] }>(
			`/api/providers/${encodeURIComponent(providerId)}/models/${encodeURIComponent(modelId)}`,
			{ method: "PUT", body: JSON.stringify(payload) },
		),
	toggleModel: (provider: string, modelId: string, enabled: boolean) =>
		req<{ providers: ProviderSummary[]; models: ModelInfo[] }>("/api/models/toggle", {
			method: "PATCH",
			body: JSON.stringify({ provider, modelId, enabled }),
		}),
	deleteProviderModel: (providerId: string, modelId: string) =>
		req<{ providers: ProviderSummary[]; models: ModelInfo[] }>(
			`/api/providers/${encodeURIComponent(providerId)}/models/${encodeURIComponent(modelId)}`,
			{ method: "DELETE" },
		),
	listWorkspaces: () => req<{ workspaces: Workspace[] }>("/api/workspaces"),
	listAllWorkspaceSessions: () =>
		req<{ sessionsByWorkspace: Record<string, Session[]> }>("/api/workspaces/sessions"),
	browseDirectories: (dirPath?: string) =>
		req<{
			currentPath: string;
			parentPath: string | null;
			homePath: string;
			drives?: string[];
			quickPaths?: Array<{ label: string; path: string }>;
			warning?: string | null;
			defaultExecBackend?: ExecBackendType;
			entries: Array<{ name: string; path: string; hasSecdeck: boolean; hasGit: boolean }>;
		}>(`/api/fs/browse${dirPath ? `?path=${encodeURIComponent(dirPath)}` : ""}`),
	createDirectory: (parentPath: string, name: string) =>
		req<{ ok: boolean; path: string; name: string }>("/api/fs/mkdir", {
			method: "POST",
			body: JSON.stringify({ parentPath, name }),
		}),
	pickNativeFolder: (initialPath?: string) =>
		req<{ supported: boolean; cancelled: boolean; path: string | null; error?: string }>("/api/fs/pick-native", {
			method: "POST",
			body: JSON.stringify({ initialPath }),
		}),
	createWorkspace: (payload: {
		name: string;
		description?: string;
		root_dir?: string;
		target_source_dir?: string;
		approval_mode?: ApprovalMode;
		exec_backend?: ExecBackendType;
		role_profile?: string;
		default_provider?: string | null;
		default_model?: string | null;
	}) =>
		req<{ workspace: Workspace; initialSession: Session }>("/api/workspaces", {
			method: "POST",
			body: JSON.stringify(payload),
		}),
	updateWorkspace: (id: string, patch: Partial<Workspace>) =>
		req<{ workspace: Workspace }>(`/api/workspaces/${encodeURIComponent(id)}`, {
			method: "PATCH",
			body: JSON.stringify(patch),
		}),
	deleteWorkspace: (id: string) =>
		req<{ ok: boolean }>(`/api/workspaces/${encodeURIComponent(id)}`, { method: "DELETE" }),

	listWorkspaceFiles: (id: string, dir = "") =>
		req<{ files: WorkspaceFileEntry[] }>(
			`/api/workspaces/${encodeURIComponent(id)}/files?dir=${encodeURIComponent(dir)}`,
		),
	readWorkspaceFile: (id: string, filePath: string) =>
		req<{ path: string; content: string }>(
			`/api/workspaces/${encodeURIComponent(id)}/file?path=${encodeURIComponent(filePath)}`,
		),
	writeWorkspaceFile: (id: string, filePath: string, content: string) =>
		req<{ ok: boolean }>(`/api/workspaces/${encodeURIComponent(id)}/file`, {
			method: "PUT",
			body: JSON.stringify({ path: filePath, content }),
		}),

	listTargetSourceFiles: (id: string, dir = "") =>
		req<{ root: string; files: WorkspaceFileEntry[] }>(
			`/api/workspaces/${encodeURIComponent(id)}/source/files?dir=${encodeURIComponent(dir)}`,
		),
	readTargetSourceFile: (id: string, filePath: string, startLine = 1, endLine = 400) =>
		req<{ path: string; content: string; totalLines: number }>(
			`/api/workspaces/${encodeURIComponent(id)}/source/file?path=${encodeURIComponent(filePath)}&startLine=${startLine}&endLine=${endLine}`,
		),
	searchTargetSource: (id: string, query: string, limit = 40) =>
		req<{ hits: Array<{ path: string; line: number; text: string }> }>(
			`/api/workspaces/${encodeURIComponent(id)}/source/search`,
			{ method: "POST", body: JSON.stringify({ query, limit }) },
		),

	listSkills: (wsId: string) =>
		req<{ skills: SkillInfo[]; bundles: SkillBundle[]; sources: SkillSource[] }>(
			`/api/workspaces/${encodeURIComponent(wsId)}/skills`,
		),
	toggleSkill: (wsId: string, skillName: string, enabled: boolean) =>
		req<{ skills: SkillInfo[]; bundles: SkillBundle[]; sources: SkillSource[] }>(
			`/api/workspaces/${encodeURIComponent(wsId)}/skills/toggle`,
			{ method: "PATCH", body: JSON.stringify({ skillName, enabled }) },
		),
	toggleSkillBundle: (wsId: string, bundleId: string, enabled: boolean) =>
		req<{ skills: SkillInfo[]; bundles: SkillBundle[]; sources: SkillSource[] }>(
			`/api/workspaces/${encodeURIComponent(wsId)}/skills/bundle-toggle`,
			{ method: "PATCH", body: JSON.stringify({ bundleId, enabled }) },
		),
	importSkillPath: (payload: {
		workspaceId?: string;
		rootPath: string;
		bundleName?: string;
		mode?: "reference" | "copy";
		defaultEnabled?: boolean;
	}) =>
		req<{ source: SkillSource; count: number }>("/api/skills/import-path", {
			method: "POST",
			body: JSON.stringify(payload),
		}),
	importSkillArchive: (payload: {
		workspaceId?: string;
		filename: string;
		base64Data: string;
		bundleName?: string;
		defaultEnabled?: boolean;
	}) =>
		req<{ source: SkillSource; count: number }>("/api/skills/import-archive", {
			method: "POST",
			body: JSON.stringify(payload),
		}),
	deleteSkillSource: (sourceId: string) =>
		req<{ ok: boolean }>(`/api/skills/sources/${encodeURIComponent(sourceId)}`, { method: "DELETE" }),
	listAuditLogs: (wsId: string, limit = 100) =>
		req<{ logs: AuditLog[] }>(`/api/workspaces/${encodeURIComponent(wsId)}/audit?limit=${limit}`),

	listCheckpoints: (wsId: string) =>
		req<{ checkpoints: Checkpoint[] }>(`/api/workspaces/${encodeURIComponent(wsId)}/checkpoints`),
	rollbackCheckpoint: (chkId: string) =>
		req<{ ok: boolean; filePath: string }>(`/api/checkpoints/${encodeURIComponent(chkId)}/rollback`, {
			method: "POST",
		}),

	listMcpServers: (wsId: string) =>
		req<{ servers: McpServerState[] }>(`/api/workspaces/${encodeURIComponent(wsId)}/mcp`),
	addMcpServer: (
		wsId: string,
		payload: {
			name: string;
			transport: "stdio" | "http";
			command?: string;
			args?: string[];
			env?: Record<string, string>;
			url?: string;
			headers?: Record<string, string>;
			is_global?: boolean;
		},
	) =>
		req<{ server: McpServerState }>(`/api/workspaces/${encodeURIComponent(wsId)}/mcp`, {
			method: "POST",
			body: JSON.stringify(payload),
		}),
	toggleMcpServer: (id: string, enabled: boolean) =>
		req<{ server: McpServerState }>(`/api/mcp/${encodeURIComponent(id)}`, {
			method: "PATCH",
			body: JSON.stringify({ enabled }),
		}),
	setMcpGlobal: (id: string, isGlobal: boolean) =>
		req<{ server: McpServerState }>(`/api/mcp/${encodeURIComponent(id)}`, {
			method: "PATCH",
			body: JSON.stringify({ is_global: isGlobal }),
		}),
	setMcpDisabledTools: (id: string, disabledTools: string[]) =>
		req<{ server: McpServerState }>(`/api/mcp/${encodeURIComponent(id)}`, {
			method: "PATCH",
			body: JSON.stringify({ disabled_tools: disabledTools }),
		}),
	reconnectMcpServer: (id: string) =>
		req<{ server: McpServerState }>(`/api/mcp/${encodeURIComponent(id)}/reconnect`, { method: "POST" }),
	startMcpOAuth: (id: string, origin?: string) =>
		req<{
			authorizeUrl: string;
			state: string;
			authorizationServer: string;
			scope: string;
			redirectUri: string;
		}>(`/api/mcp/${encodeURIComponent(id)}/oauth/start`, {
			method: "POST",
			body: JSON.stringify({ origin }),
		}),
	disconnectMcpOAuth: (id: string) =>
		req<{ server: McpServerState }>(`/api/mcp/${encodeURIComponent(id)}/oauth/disconnect`, {
			method: "POST",
		}),
	updateMcpHeaders: (id: string, headers: Record<string, string>) =>
		req<{ server: McpServerState }>(`/api/mcp/${encodeURIComponent(id)}`, {
			method: "PATCH",
			body: JSON.stringify({ headers }),
		}),
	updateMcpEnv: (id: string, env: Record<string, string>) =>
		req<{ server: McpServerState }>(`/api/mcp/${encodeURIComponent(id)}`, {
			method: "PATCH",
			body: JSON.stringify({ env }),
		}),
	probeMcpServer: (id: string) =>
		req<{ server: McpServerState }>(`/api/mcp/${encodeURIComponent(id)}/probe`, {
			method: "POST",
			body: JSON.stringify({}),
		}),
	probeAllMcpServers: (workspaceId?: string) =>
		req<{ result: McpProbeAllResult }>("/api/mcp/probe-all", {
			method: "POST",
			body: JSON.stringify({ workspaceId }),
		}),
	diagnoseMcpServer: (id: string) =>
		req<{ report: McpDiagnosticReport }>(`/api/mcp/${encodeURIComponent(id)}/diagnose`, {
			method: "POST",
			body: JSON.stringify({}),
		}),
	listMcpPresets: () => req<{ presets: McpPreset[] }>("/api/mcp/presets"),
	importMcpJson: (wsId: string, json: string) =>
		req<{ added: McpServerState[]; servers: McpServerState[] }>(
			`/api/workspaces/${encodeURIComponent(wsId)}/mcp/import-json`,
			{ method: "POST", body: JSON.stringify({ json }) },
		),
	deleteMcpServer: (id: string) =>
		req<{ ok: boolean }>(`/api/mcp/${encodeURIComponent(id)}`, { method: "DELETE" }),
	bindToolpackMcp: (packId: string, body: { workspaceId?: string; serverName?: string }) =>
		req<{ binding: McpPresetBinding; toolpacks: ToolpackView[]; servers: McpServerState[] }>(
			`/api/toolpacks/${encodeURIComponent(packId)}/bind-mcp`,
			{ method: "POST", body: JSON.stringify(body ?? {}) },
		),

	listKbPresets: () => req<{ presets: KbPreset[] }>("/api/kb/presets"),
	listKbSources: (wsId: string) => req<{ sources: KbSource[] }>(`/api/workspaces/${encodeURIComponent(wsId)}/kb`),
	mountKbSource: (wsId: string, payload: { name: string; rootPath: string; kind?: string; enabled?: boolean }) =>
		req<{ source: KbSource }>(`/api/workspaces/${encodeURIComponent(wsId)}/kb`, {
			method: "POST",
			body: JSON.stringify(payload),
		}),
	toggleKbSource: (kbId: string, enabled: boolean) =>
		req<{ source: KbSource }>(`/api/kb/${encodeURIComponent(kbId)}`, {
			method: "PATCH",
			body: JSON.stringify({ enabled }),
		}),
	deleteKbSource: (kbId: string) =>
		req<{ ok: boolean }>(`/api/kb/${encodeURIComponent(kbId)}`, { method: "DELETE" }),
	searchKb: (wsId: string, query: string, sourceId?: string) =>
		req<{ hits: KbSearchHit[] }>(`/api/workspaces/${encodeURIComponent(wsId)}/kb/search`, {
			method: "POST",
			body: JSON.stringify({ query, sourceId }),
		}),
	readKbFile: (kbId: string, relPath: string, startLine = 1, endLine = 160) =>
		req<{ sourceName: string; relPath: string; content: string; totalLines: number }>(
			`/api/kb/${encodeURIComponent(kbId)}/file?path=${encodeURIComponent(relPath)}&startLine=${startLine}&endLine=${endLine}`,
		),

	browserState: (wsId: string) =>
		req<{ state: BrowserState }>(`/api/workspaces/${encodeURIComponent(wsId)}/browser/state`),
	browserNavigate: (wsId: string, url: string) =>
		req<{ state: BrowserState }>(`/api/workspaces/${encodeURIComponent(wsId)}/browser/navigate`, {
			method: "POST",
			body: JSON.stringify({ url }),
		}),
	browserReload: (wsId: string) =>
		req<{ state: BrowserState }>(`/api/workspaces/${encodeURIComponent(wsId)}/browser/reload`, { method: "POST" }),
	browserBack: (wsId: string) =>
		req<{ state: BrowserState }>(`/api/workspaces/${encodeURIComponent(wsId)}/browser/back`, { method: "POST" }),
	browserClick: (wsId: string, x: number, y: number) =>
		req<{ state: BrowserState }>(`/api/workspaces/${encodeURIComponent(wsId)}/browser/click`, {
			method: "POST",
			body: JSON.stringify({ x, y }),
		}),
	browserType: (wsId: string, text: string, pressEnter = false) =>
		req<{ state: BrowserState }>(`/api/workspaces/${encodeURIComponent(wsId)}/browser/type`, {
			method: "POST",
			body: JSON.stringify({ text, pressEnter }),
		}),
	browserScroll: (wsId: string, deltaY: number) =>
		req<{ state: BrowserState }>(`/api/workspaces/${encodeURIComponent(wsId)}/browser/scroll`, {
			method: "POST",
			body: JSON.stringify({ deltaY }),
		}),
	browserClose: (wsId: string) =>
		req<{ ok: boolean }>(`/api/workspaces/${encodeURIComponent(wsId)}/browser/close`, { method: "POST" }),

	foxprofileStatus: () => req<FoxProfileStatus>("/api/foxprofile/status"),
	foxprofileSaveConfig: (payload: {
		url?: string;
		token?: string;
		dir?: string;
		autoLaunch?: boolean;
		clearToken?: boolean;
	}) =>
		req<{ ok: boolean; config: FoxProfilePublicConfig; status: FoxProfileStatus }>("/api/foxprofile/config", {
			method: "POST",
			body: JSON.stringify(payload),
		}),
	foxprofileStart: (payload?: { autoLaunch?: boolean }) =>
		req<{ ok: boolean; status: FoxProfileStatus }>("/api/foxprofile/start", {
			method: "POST",
			body: JSON.stringify(payload ?? {}),
		}),
	foxprofileListProfiles: () => req<FoxProfileListResponse>("/api/foxprofile/profiles"),
	foxprofileCreateProfile: (payload: {
		name: string;
		engine?: string;
		os_type?: string;
		proxy?: string;
		timezone?: string;
		locale?: string;
	}) =>
		req<FoxProfileInfo>("/api/foxprofile/profiles", {
			method: "POST",
			body: JSON.stringify(payload),
		}),
	foxprofileLaunchProfile: (name: string) =>
		req<{ success: boolean; message: string }>(
			`/api/foxprofile/profiles/${encodeURIComponent(name)}/launch`,
			{ method: "POST" },
		),
	foxprofileStopProfile: (name: string) =>
		req<{ message: string }>(`/api/foxprofile/profiles/${encodeURIComponent(name)}/stop`, {
			method: "POST",
		}),
	foxprofileBindWorkspace: (wsId: string, profileName: string | null) =>
		req<{ workspace: Workspace; foxprofileName: string | null }>(
			`/api/workspaces/${encodeURIComponent(wsId)}/foxprofile/bind`,
			{
				method: "POST",
				body: JSON.stringify({ profileName }),
			},
		),
	foxprofileTakeover: (name: string, payload: { locked: boolean; reason?: string }) =>
		req<{ profileName: string; humanTakeoverLock: HumanTakeoverLock }>(
			`/api/foxprofile/profiles/${encodeURIComponent(name)}/takeover`,
			{
				method: "POST",
				body: JSON.stringify(payload),
			},
		),
	foxprofileState: (name: string, withScreenshot = true) =>
		req<FoxProfileState>(
			`/api/foxprofile/profiles/${encodeURIComponent(name)}/state?withScreenshot=${withScreenshot ? "1" : "0"}`,
		),
	foxprofileNavigate: (name: string, url: string, waitUntil = "load") =>
		req<{ url: string; title: string }>(
			`/api/foxprofile/profiles/${encodeURIComponent(name)}/page/navigate`,
			{
				method: "POST",
				body: JSON.stringify({ url, waitUntil }),
			},
		),
	foxprofileBack: (name: string) =>
		req<{ url: string; title: string }>(
			`/api/foxprofile/profiles/${encodeURIComponent(name)}/page/back`,
			{ method: "POST" },
		),
	foxprofileClickAt: (name: string, x: number, y: number) =>
		req<{ url: string; title: string }>(
			`/api/foxprofile/profiles/${encodeURIComponent(name)}/page/click-at`,
			{
				method: "POST",
				body: JSON.stringify({ x, y }),
			},
		),
	foxprofileKeyboard: (name: string, text: string) =>
		req<{ url: string; title: string }>(
			`/api/foxprofile/profiles/${encodeURIComponent(name)}/page/keyboard`,
			{
				method: "POST",
				body: JSON.stringify({ text }),
			},
		),
	foxprofilePress: (name: string, key: string) =>
		req<{ url: string; title: string }>(
			`/api/foxprofile/profiles/${encodeURIComponent(name)}/page/press`,
			{
				method: "POST",
				body: JSON.stringify({ key }),
			},
		),
	foxprofileTabNew: (name: string, url?: string) =>
		req<{ tabs: FoxProfileState["tabs"] }>(
			`/api/foxprofile/profiles/${encodeURIComponent(name)}/page/tab-new`,
			{
				method: "POST",
				body: JSON.stringify({ url }),
			},
		),
	foxprofileTabSelect: (name: string, index: number) =>
		req<{ tabs: FoxProfileState["tabs"] }>(
			`/api/foxprofile/profiles/${encodeURIComponent(name)}/page/tab-select`,
			{
				method: "POST",
				body: JSON.stringify({ index }),
			},
		),
	foxprofileTabClose: (name: string, index: number) =>
		req<{ tabs: FoxProfileState["tabs"] }>(
			`/api/foxprofile/profiles/${encodeURIComponent(name)}/page/tab-close`,
			{
				method: "POST",
				body: JSON.stringify({ index }),
			},
		),

	listSessions: (wsId: string) =>
		req<{ sessions: Session[] }>(`/api/workspaces/${encodeURIComponent(wsId)}/sessions`),
	createSession: (
		wsId: string,
		opts?: string | { title?: string; roleProfile?: string; enableRecommendedToolpacks?: boolean },
	) => {
		const payload = typeof opts === "string" ? { title: opts } : opts || {};
		return req<{ session: Session; toolpacks?: ToolpackView[] }>(
			`/api/workspaces/${encodeURIComponent(wsId)}/sessions`,
			{
				method: "POST",
				body: JSON.stringify(payload),
			},
		);
	},
	forkSession: (sessionId: string, title?: string) =>
		req<{ session: Session }>(`/api/sessions/${encodeURIComponent(sessionId)}/fork`, {
			method: "POST",
			body: JSON.stringify({ title }),
		}),
	renameSession: (
		sessionId: string,
		titleOrPatch:
			| string
			| {
					title?: string;
					archived?: boolean;
					autonomousPatrol?: boolean;
					patrolIntervalMs?: number;
			  },
	) => {
		const payload =
			typeof titleOrPatch === "string"
				? { title: titleOrPatch }
				: titleOrPatch && typeof titleOrPatch === "object"
					? titleOrPatch
					: {};
		return req<{ session: Session }>(`/api/sessions/${encodeURIComponent(sessionId)}`, {
			method: "PATCH",
			body: JSON.stringify(payload),
		});
	},
	setSessionPatrol: (sessionId: string, autonomousPatrol: boolean, patrolIntervalMs?: number) =>
		req<{ session: Session }>(`/api/sessions/${encodeURIComponent(sessionId)}`, {
			method: "PATCH",
			body: JSON.stringify({
				autonomousPatrol,
				...(patrolIntervalMs !== undefined ? { patrolIntervalMs } : {}),
			}),
		}),
	searchWorkspaceSessions: (workspaceId: string, query: string) =>
		req<{ results: SessionSearchHit[] }>(
			`/api/workspaces/${encodeURIComponent(workspaceId)}/sessions/search?q=${encodeURIComponent(query)}`,
		),
	exportSession: (sessionId: string, opts?: Partial<LogExportOptions>) => {
		const params = new URLSearchParams();
		params.set("format", opts?.format || "markdown");
		if (opts?.includeSubagents !== undefined) params.set("includeSubagents", opts.includeSubagents ? "1" : "0");
		if (opts?.includeThinking !== undefined) params.set("includeThinking", opts.includeThinking ? "1" : "0");
		if (opts?.includeToolOutputs !== undefined) {
			params.set("includeToolOutputs", opts.includeToolOutputs ? "1" : "0");
		}
		if (opts?.includeOpsGraph !== undefined) params.set("includeOpsGraph", opts.includeOpsGraph ? "1" : "0");
		return req<LogExportResponse>(
			`/api/sessions/${encodeURIComponent(sessionId)}/export?${params.toString()}`,
		);
	},
	exportSessionMarkdown: (sessionId: string) =>
		req<LogExportResponse>(`/api/sessions/${encodeURIComponent(sessionId)}/export?format=markdown`),
	exportSubagent: (runId: string, opts?: Partial<LogExportOptions>) => {
		const params = new URLSearchParams();
		params.set("format", opts?.format || "markdown");
		if (opts?.includeThinking !== undefined) params.set("includeThinking", opts.includeThinking ? "1" : "0");
		if (opts?.includeToolOutputs !== undefined) {
			params.set("includeToolOutputs", opts.includeToolOutputs ? "1" : "0");
		}
		return req<LogExportResponse>(
			`/api/subagents/${encodeURIComponent(runId)}/export?${params.toString()}`,
		);
	},
	getPreferences: () => req<{ preferences: UserPreferences }>("/api/preferences"),
	savePreferences: (patch: Partial<UserPreferences>) =>
		req<{ preferences: UserPreferences }>("/api/preferences", {
			method: "PUT",
			body: JSON.stringify({ preferences: patch }),
		}),
	deleteSession: (sessionId: string) =>
		req<{ ok: boolean }>(`/api/sessions/${encodeURIComponent(sessionId)}`, { method: "DELETE" }),

	listSubagents: (sessionId: string) =>
		req<{ runs: SubagentRun[] }>(`/api/sessions/${encodeURIComponent(sessionId)}/subagents`),
	getSubagentTranscript: (runId: string) =>
		req<SubagentRunTranscript>(`/api/subagents/${encodeURIComponent(runId)}/transcript`),
	steerSubagent: (runId: string, message: string) =>
		req<{
			ok: boolean;
			steered: boolean;
			live: boolean;
			runId: string | null;
			nodeId: string | null;
			mode?: "steered" | "woke" | "parent";
			messageId?: string;
		}>(
			`/api/subagents/${encodeURIComponent(runId)}/steer`,
			{
				method: "POST",
				body: JSON.stringify({ message }),
			},
		),
	listDeferredTasks: (sessionId: string) =>
		req<{ tasks: DeferredTask[] }>(`/api/sessions/${encodeURIComponent(sessionId)}/deferred`),
	abortSubagent: (runId: string) =>
		req<{ ok: boolean }>(`/api/subagents/${encodeURIComponent(runId)}/abort`, { method: "POST" }),

	resolveApproval: (approvalId: string, approved: boolean, rememberForSession = false) =>
		req<{ ok: boolean }>(`/api/approvals/${encodeURIComponent(approvalId)}`, {
			method: "POST",
			body: JSON.stringify({ approved, rememberForSession }),
		}),

	getOpsGraph: (
		wsId: string,
		opts?: { sessionId?: string | null; scope?: "session" | "workspace" },
	) => {
		const params = new URLSearchParams();
		if (opts?.sessionId) params.set("sessionId", opts.sessionId);
		if (opts?.scope) params.set("scope", opts.scope);
		const qs = params.toString();
		return req<{ graph: OpsGraphSnapshot }>(
			`/api/workspaces/${encodeURIComponent(wsId)}/ops-graph${qs ? `?${qs}` : ""}`,
		);
	},
	setOpsPhase: (wsId: string, phase: PentestPhase) =>
		req<{ graph: OpsGraphSnapshot }>(`/api/workspaces/${encodeURIComponent(wsId)}/ops-graph/phase`, {
			method: "PUT",
			body: JSON.stringify({ phase }),
		}),
	saveOpsScope: (wsId: string, scope: Partial<OpsScopeConfig>) =>
		req<{ graph: OpsGraphSnapshot }>(`/api/workspaces/${encodeURIComponent(wsId)}/ops-graph/scope`, {
			method: "PUT",
			body: JSON.stringify(scope),
		}),
	upsertOpsNode: (
		wsId: string,
		payload: {
			id?: string;
			node_type: OpsNodeType;
			subtype?: string;
			label: string;
			status?: string;
			severity?: string | null;
			priority?: string | null;
			summary?: string;
			body_md?: string;
			parentId?: string;
			relation?: string;
			edgeLabel?: string;
		},
	) =>
		req<{ graph: OpsGraphSnapshot }>(`/api/workspaces/${encodeURIComponent(wsId)}/ops-graph/nodes`, {
			method: "POST",
			body: JSON.stringify(payload),
		}),
	updateOpsNode: (
		wsId: string,
		nodeId: string,
		patch: {
			label?: string;
			subtype?: string;
			status?: string;
			severity?: string | null;
			priority?: string | null;
			summary?: string;
			body_md?: string;
		},
	) =>
		req<{ graph: OpsGraphSnapshot }>(
			`/api/workspaces/${encodeURIComponent(wsId)}/ops-graph/nodes/${encodeURIComponent(nodeId)}`,
			{
				method: "PATCH",
				body: JSON.stringify(patch),
			},
		),
	deleteOpsNode: (wsId: string, nodeId: string) =>
		req<{ graph: OpsGraphSnapshot }>(
			`/api/workspaces/${encodeURIComponent(wsId)}/ops-graph/nodes/${encodeURIComponent(nodeId)}`,
			{ method: "DELETE" },
		),
	createOpsEdge: (wsId: string, payload: { sourceId: string; targetId: string; relation?: string; label?: string }) =>
		req<{ graph: OpsGraphSnapshot }>(`/api/workspaces/${encodeURIComponent(wsId)}/ops-graph/edges`, {
			method: "POST",
			body: JSON.stringify(payload),
		}),
	exportOpsReport: (wsId: string, format: "markdown" | "html" | "sarif") =>
		req<{ format: string; filename: string; content: string }>(
			`/api/workspaces/${encodeURIComponent(wsId)}/ops-graph/export?format=${format}`,
		),

	// ── Canvas-First Ops API (node sub-sessions, hints, verdicts, groups, ledger, frontier) ──
	getOpsNodeSession: async (workspaceId: string, nodeId: string): Promise<NodeSubSessionData> => {
		const raw = await req<{
			node: OpsNode;
			activeRun: SubagentRun | null;
			runs?: SubagentRun[];
			messages?: Array<Record<string, unknown>>;
			isLive?: boolean;
			projection?: Record<string, unknown>;
			branchProjection?: Record<string, unknown>;
		}>(
			`/api/workspaces/${encodeURIComponent(workspaceId)}/ops/nodes/${encodeURIComponent(nodeId)}/session`,
		);
		const messages: NodeSubSessionMessage[] = (raw.messages || []).map((m) => {
			const timestamp =
				typeof m.timestamp === "number"
					? m.timestamp
					: typeof m.timestamp === "string"
						? Date.parse(m.timestamp) || undefined
						: undefined;
			const text =
				typeof m.text === "string"
					? m.text
					: typeof m.content === "string"
						? m.content
						: "";
			return {
				role: typeof m.role === "string" ? m.role : "assistant",
				text,
				...(timestamp !== undefined ? { timestamp } : {}),
				...(typeof m.toolName === "string" ? { toolName: m.toolName } : {}),
				...(typeof m.isError === "boolean" ? { isError: m.isError } : {}),
				...(typeof m.entryType === "string" ? { entryType: m.entryType } : {}),
			};
		});
		return {
			node: raw.node,
			activeRun: raw.activeRun ?? null,
			runs: raw.runs ?? [],
			messages,
			isLive: Boolean(raw.isLive),
			projection: raw.projection ?? raw.branchProjection,
		};
	},
	spawnOpsNodeSubagent: (
		workspaceId: string,
		nodeId: string,
		payload: {
			mode?: "explore" | "worker" | "verify";
			packs?: string[];
			roleProfile?: string;
			role?: string;
			task: string;
			branchTitle?: string;
			spawnMode?: SubagentSpawnMode;
			provider?: string;
			model?: string;
			thinkingLevel?: string;
			readOnly?: boolean;
			async?: boolean;
		},
	) =>
		req<{
			ok: boolean;
			runId: string;
			branchNodeId: string;
			anchorNodeId?: string;
			role?: string;
			status?: string;
			spawnMode?: string;
		}>(
			`/api/workspaces/${encodeURIComponent(workspaceId)}/ops/nodes/${encodeURIComponent(nodeId)}/spawn`,
			{
				method: "POST",
				body: JSON.stringify(payload),
			},
		),
	sendOpsNodeMessage: (
		workspaceId: string,
		nodeId: string,
		payload: {
			message: string;
			roleProfile?: string;
			provider?: string;
			model?: string;
			thinkingLevel?: string;
		},
	) =>
		req<Record<string, unknown>>(
			`/api/workspaces/${encodeURIComponent(workspaceId)}/ops/nodes/${encodeURIComponent(nodeId)}/message`,
			{
				method: "POST",
				body: JSON.stringify(payload),
			},
		),
	addOpsNodeHint: (
		workspaceId: string,
		nodeId: string,
		payload: { text: string; steerIfRunning?: boolean },
	) =>
		req<{
			ok?: boolean;
			steered?: boolean;
			live?: boolean;
			steeredTarget?: "leader" | "subagent" | "main_session" | "none";
			steeredSessionIds?: string[];
			chainRoute?: {
				routeType: string;
				ownerLeaderId: string | null;
				activeWorkerRunId: string | null;
				boardRev: number;
			} | null;
			[key: string]: unknown;
		}>(
			`/api/workspaces/${encodeURIComponent(workspaceId)}/ops/nodes/${encodeURIComponent(nodeId)}/hints`,
			{
				method: "POST",
				body: JSON.stringify(payload),
			},
		),
	requestOpsNodeDeepDive: (
		workspaceId: string,
		nodeId: string,
		payload: { reason?: string; domain?: string } = {},
	) =>
		req<{
			ok?: boolean;
			steered?: boolean;
			live?: boolean;
			steeredTarget?: "leader" | "main_session" | "none";
			chainRoute?: {
				routeType: string;
				ownerLeaderId: string | null;
				activeWorkerRunId: string | null;
				boardRev: number;
			} | null;
			[key: string]: unknown;
		}>(
			`/api/workspaces/${encodeURIComponent(workspaceId)}/ops/nodes/${encodeURIComponent(nodeId)}/request-deep-dive`,
			{
				method: "POST",
				body: JSON.stringify(payload),
			},
		),
	setOpsNodeHintActive: (
		workspaceId: string,
		nodeId: string,
		hintId: string,
		active: boolean,
	) =>
		req<{ ok?: boolean; [key: string]: unknown }>(
			`/api/workspaces/${encodeURIComponent(workspaceId)}/ops/nodes/${encodeURIComponent(nodeId)}/hints/${encodeURIComponent(hintId)}`,
			{
				method: "PATCH",
				body: JSON.stringify({ active }),
			},
		),
	setOpsNodeVerdict: (workspaceId: string, nodeId: string, verdict: HumanVerdict) =>
		req<{
			ok?: boolean;
			steered?: boolean;
			steeredTarget?: "subagent" | "main_session" | "none";
			[key: string]: unknown;
		}>(
			`/api/workspaces/${encodeURIComponent(workspaceId)}/ops/nodes/${encodeURIComponent(nodeId)}/verdict`,
			{
				method: "PATCH",
				body: JSON.stringify({ verdict }),
			},
		),
	createOpsGroup: (
		workspaceId: string,
		payload: { label: string; summary?: string; nodeIds: string[]; collapsed?: boolean },
	) =>
		req<Record<string, unknown>>(
			`/api/workspaces/${encodeURIComponent(workspaceId)}/ops/groups`,
			{
				method: "POST",
				body: JSON.stringify(payload),
			},
		),
	toggleOpsGroupCollapse: (workspaceId: string, groupId: string, collapsed: boolean) =>
		req<Record<string, unknown>>(
			`/api/workspaces/${encodeURIComponent(workspaceId)}/ops/groups/${encodeURIComponent(groupId)}/collapse`,
			{
				method: "PATCH",
				body: JSON.stringify({ collapsed }),
			},
		),
	listOpsCapabilities: (workspaceId: string) =>
		req<{ capabilities: CapabilityItem[] }>(
			`/api/workspaces/${encodeURIComponent(workspaceId)}/ops/capabilities`,
		),
	upsertOpsCapability: (
		workspaceId: string,
		payload: Omit<Partial<CapabilityItem>, "verified" | "pinned"> & {
			kind: CapabilityKind;
			holder: string;
			verb: string;
			object: string;
			value_summary: string;
			verified?: boolean | number;
			pinned?: boolean | number;
		},
	) =>
		req<Record<string, unknown>>(
			`/api/workspaces/${encodeURIComponent(workspaceId)}/ops/capabilities`,
			{
				method: "POST",
				body: JSON.stringify(payload),
			},
		),
	updateOpsCapability: (
		workspaceId: string,
		capId: string,
		patch: Omit<Partial<CapabilityItem>, "verified" | "pinned"> & {
			verified?: boolean | number;
			pinned?: boolean | number;
		},
	) =>
		req<Record<string, unknown>>(
			`/api/workspaces/${encodeURIComponent(workspaceId)}/ops/capabilities/${encodeURIComponent(capId)}`,
			{
				method: "PATCH",
				body: JSON.stringify(patch),
			},
		),
	deleteOpsCapability: (workspaceId: string, capId: string) =>
		req<Record<string, unknown>>(
			`/api/workspaces/${encodeURIComponent(workspaceId)}/ops/capabilities/${encodeURIComponent(capId)}`,
			{ method: "DELETE" },
		),
	listOpsFrontier: (workspaceId: string) =>
		req<{ frontier: CoverageFrontierCell[] }>(
			`/api/workspaces/${encodeURIComponent(workspaceId)}/ops/frontier`,
		),
	upsertOpsFrontier: (
		workspaceId: string,
		payload: {
			surface: string;
			risk_area: string;
			vector?: string;
			actor?: string;
			state?: FrontierState;
			linked_node_id?: string | null;
			notes?: string;
		},
	) =>
		req<Record<string, unknown>>(
			`/api/workspaces/${encodeURIComponent(workspaceId)}/ops/frontier`,
			{
				method: "POST",
				body: JSON.stringify(payload),
			},
		),
	updateOpsFrontier: (
		workspaceId: string,
		cellId: string,
		patch: Partial<CoverageFrontierCell>,
	) =>
		req<Record<string, unknown>>(
			`/api/workspaces/${encodeURIComponent(workspaceId)}/ops/frontier/${encodeURIComponent(cellId)}`,
			{
				method: "PATCH",
				body: JSON.stringify(patch),
			},
		),

	listToolpacks: (wsId: string) =>
		req<{ toolpacks: ToolpackView[] }>(`/api/workspaces/${encodeURIComponent(wsId)}/toolpacks`),
	updateToolpack: (
		wsId: string,
		packId: string,
		patch: { enabled?: boolean; config?: Record<string, unknown> },
	) =>
		req<{ toolpack: ToolpackView; toolpacks: ToolpackView[] }>(
			`/api/workspaces/${encodeURIComponent(wsId)}/toolpacks/${encodeURIComponent(packId)}`,
			{
				method: "PATCH",
				body: JSON.stringify(patch),
			},
		),
	listRoleProfiles: (wsId?: string) =>
		req<{ profiles: RoleProfileDef[]; modelRouting: ModelTierRouting }>(
			wsId ? `/api/role-profiles?workspaceId=${encodeURIComponent(wsId)}` : "/api/role-profiles",
		),
	updateRoleProfile: (
		profileId: string,
		patch: { skillMode?: RoleSkillMode; customSkills?: string[]; promptAddon?: string; workspaceId?: string },
	) =>
		req<{ profiles: RoleProfileDef[]; modelRouting: ModelTierRouting }>(
			`/api/role-profiles/${encodeURIComponent(profileId)}`,
			{
				method: "PUT",
				body: JSON.stringify(patch),
			},
		),
	saveModelRouting: (routing: ModelTierRouting) =>
		req<{ modelRouting: ModelTierRouting }>("/api/model-routing", {
			method: "PUT",
			body: JSON.stringify(routing),
		}),

	getExecutionEnv: () => req<{ env: ExecutionEnvProbe }>("/api/execution/env"),
	getWorkspaceExecution: (wsId: string) =>
		req<{ env: ExecutionEnvProbe; status: WorkspaceExecStatus }>(
			`/api/workspaces/${encodeURIComponent(wsId)}/execution`,
		),
	updateWorkspaceExecution: (
		wsId: string,
		payload: { backend?: ExecBackendType; config?: Partial<ExecBackendConfig> },
	) =>
		req<{ workspace: Workspace; status: WorkspaceExecStatus }>(
			`/api/workspaces/${encodeURIComponent(wsId)}/execution`,
			{
				method: "PATCH",
				body: JSON.stringify(payload),
			},
		),
	manageWorkspaceContainer: (wsId: string, action: "start" | "stop" | "remove") =>
		req<{ ok: boolean; action?: string; message: string; env: ExecutionEnvProbe; status: WorkspaceExecStatus }>(
			`/api/workspaces/${encodeURIComponent(wsId)}/execution/container`,
			{
				method: "POST",
				body: JSON.stringify({ action }),
			},
		),
	testWorkspaceExecution: (wsId: string) =>
		req<{ result: { ok: boolean; exitCode: number | null; output: string; durationMs: number } }>(
			`/api/workspaces/${encodeURIComponent(wsId)}/execution/test`,
			{ method: "POST" },
		),

	getRuntimeScheduler: () =>
		req<{
			engine: { id: string; label: string };
			scheduler: {
				globalActive: number;
				globalLimit: number;
				queuedCount: number;
				defaultPerProviderLimit: number;
				maxPerWorkspaceLimit: number;
				providers: Array<{
					provider: string;
					active: number;
					limit: number;
					queued: number;
					rateLimitStreak: number;
					cooldownUntil: number | null;
					cooldownRemainingMs: number;
				}>;
				workspaces: Record<
					string,
					{
						active: number;
						usage: {
							totalTokens: number;
							inputTokens: number;
							outputTokens: number;
							totalCostUsd: number;
							completedRuns: number;
							failedRuns: number;
						};
						budget: { maxTokens: number | null; maxCostUsd: number | null };
					}
				>;
			};
			activeBrowsers: string[];
		}>("/api/runtime/scheduler"),
	updateSchedulerConfig: (payload: {
		maxGlobalConcurrent?: number;
		defaultPerProviderConcurrent?: number;
		maxPerWorkspaceConcurrent?: number;
		providerLimits?: Record<string, number>;
	}) =>
		req<{ config: Record<string, unknown>; scheduler: Record<string, unknown> }>(
			"/api/runtime/scheduler/config",
			{
				method: "PUT",
				body: JSON.stringify(payload),
			},
		),
	setWorkspaceBudget: (wsId: string, payload: { maxTokens?: number | null; maxCostUsd?: number | null }) =>
		req<{ workspaceId: string; budget: { maxTokens: number | null; maxCostUsd: number | null } }>(
			`/api/workspaces/${encodeURIComponent(wsId)}/budget`,
			{
				method: "PUT",
				body: JSON.stringify(payload),
			},
		),
	listWorkspaceTraces: (wsId: string, limit = 25) =>
		req<{
			traces: Array<{
				runId: string;
				startedAt: number | null;
				endedAt: number | null;
				durationMs: number;
				totalToolCalls: number;
				toolErrors: number;
				toolErrorRate: number;
				evidenceGateBlocks: number;
				autoIngestedNodes: number;
				inputTokens: number;
				outputTokens: number;
				cacheReadTokens: number;
				cacheHitRatio: number;
				costUsd: number;
			}>;
		}>(`/api/workspaces/${encodeURIComponent(wsId)}/traces?limit=${limit}`),
	ingestCliOutput: (
		wsId: string,
		payload: { toolHint?: string; command?: string; stdout: string; sessionId?: string | null },
	) =>
		req<{
			ok: boolean;
			summary: { parser: string; nodesUpserted: number; frontierUpserted: number; nodeIds: string[] };
			graph: OpsGraphSnapshot;
		}>(`/api/workspaces/${encodeURIComponent(wsId)}/ops/ingest-output`, {
			method: "POST",
			body: JSON.stringify(payload),
		}),
};

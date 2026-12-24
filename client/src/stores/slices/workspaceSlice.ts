import { api } from "../../api";
import type { UiTheme, WorkspaceMode } from "../../types";
import type { WorkbenchSliceCreator, WorkspaceSlice } from "./types";

let workspaceLoadSeq = 0;

export const createWorkspaceSlice: WorkbenchSliceCreator<WorkspaceSlice> = (set, get) => ({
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
	toolpacks: [],
	roleProfiles: [],
	modelRouting: { reasoningModel: "", fastModel: "" },
	execEnv: null,
	workspaceExecStatus: null,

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
						workspaceEventSeq: 0,
					}
				: {}),
		});
		get()
			.loadWorkspaceResources(wsId)
			.catch((err) => {
				get().showToast(`加载失败：${err instanceof Error ? err.message : String(err)}`);
			});
	},

	loadWorkspaceResources: async (wsId, fileToOpen = "scope.json") => {
		const reqSeq = ++workspaceLoadSeq;
		const [
			sesRes,
			filesRes,
			sourceRes,
			skillsRes,
			auditRes,
			chkRes,
			memRes,
			mcpRes,
			kbRes,
			wfRes,
			brRes,
			opsRes,
			tpRes,
			execRes,
			rpRes,
		] = await Promise.all([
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
			workspaceEventSeq: 0,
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
	setAuditLogs: (logs) => set({ auditLogs: logs }),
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
});

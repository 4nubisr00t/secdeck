import { api } from "../../api";
import type { UiTheme, WorkspaceMode } from "../../types";
import { makeOpsGraphKey } from "./opsCanvasSlice";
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
			webSearchEnabled: typeof prefs?.webSearchEnabled === "boolean" ? prefs.webSearchEnabled : true,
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

		const nextActiveSessionId =
			get().activeSessionId && sesRes.sessions.some((ses) => ses.id === get().activeSessionId)
				? get().activeSessionId
				: sesRes.sessions[0]?.id || null;

		const currentScope = get().opsGraphScope;
		let scopedGraph = opsRes.graph;
		if (currentScope === "session" && nextActiveSessionId) {
			try {
				const scopedRes = await api.getOpsGraph(wsId, {
					sessionId: nextActiveSessionId,
					scope: "session",
				});
				scopedGraph = scopedRes.graph;
			} catch {
				/* fallback to workspace snapshot */
			}
		}

		if (reqSeq !== workspaceLoadSeq || get().activeWsId !== wsId) return;

		const ownerKey = makeOpsGraphKey(wsId, currentScope, nextActiveSessionId);
		const wsGraphKey = makeOpsGraphKey(wsId, "workspace", null);

		set((s) => {
			const nextCache = { ...s.opsGraphCache };
			if (wsGraphKey && opsRes.graph) nextCache[wsGraphKey] = opsRes.graph;
			if (ownerKey && scopedGraph) nextCache[ownerKey] = scopedGraph;
			return {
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
				opsGraph: scopedGraph,
				opsGraphOwnerKey: scopedGraph ? ownerKey : null,
				opsGraphCache: nextCache,
				toolpacks: tpRes.toolpacks,
				roleProfiles: rpRes.profiles.length > 0 ? rpRes.profiles : s.roleProfiles,
				modelRouting: rpRes.modelRouting,
				execEnv: execRes.env ?? get().execEnv,
				workspaceExecStatus: execRes.status,
				selectedOpsNodeId: null,
				selectedFilePath: selectedPath,
				fileContent,
				selectedFileReadOnly: false,
				activeSessionId: nextActiveSessionId,
			};
		});
	},

	selectSession: (sessionId) => {
		const s = get();
		if (s.activeSessionId === sessionId) return;
		const nextKey = makeOpsGraphKey(s.activeWsId, s.opsGraphScope, sessionId);
		const cached = nextKey ? s.opsGraphCache[nextKey] ?? null : null;
		set({
			activeSessionId: sessionId,
			selectedOpsNodeId: null,
			openNodeWindows: [],
			activeNodeWindowId: null,
			...(cached ? { opsGraph: cached, opsGraphOwnerKey: nextKey } : {}),
		});
		void get().refreshActiveOpsGraph();
	},
	openWorkspaceSession: async (wsId, sessionId) => {
		if (get().activeWsId === wsId) {
			get().selectSession(sessionId);
			return;
		}
		const scope = get().opsGraphScope;
		const nextKey = makeOpsGraphKey(wsId, scope, sessionId);
		const cached = nextKey ? get().opsGraphCache[nextKey] ?? null : null;
		const cachedSessions = get().sessionsByWorkspace[wsId];
		set({
			activeWsId: wsId,
			activeSessionId: sessionId,
			...(cachedSessions ? { sessions: cachedSessions } : {}),
			browserState: null,
			selectedOpsNodeId: null,
			openNodeWindows: [],
			activeNodeWindowId: null,
			branchLiveStreams: {},
			workspaceEventSeq: 0,
			...(cached ? { opsGraph: cached, opsGraphOwnerKey: nextKey } : {}),
		});
		try {
			await get().loadWorkspaceResources(wsId);
			if (get().activeWsId === wsId) {
				const st = get();
				const expectedKey = makeOpsGraphKey(wsId, st.opsGraphScope, sessionId);
				if (st.activeSessionId !== sessionId) {
					set({ activeSessionId: sessionId, selectedOpsNodeId: null });
					void get().refreshActiveOpsGraph();
				} else if (st.opsGraphOwnerKey !== expectedKey) {
					void get().refreshActiveOpsGraph();
				}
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

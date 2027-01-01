import { api } from "../../api";
import type { WorkspaceMode } from "../../types";
import { applyOpsGraphDelta } from "../ops-delta";
import type { BranchLiveStream, OpsCanvasSlice, OpsGraphScopeMode, WorkbenchSliceCreator } from "./types";

export function makeOpsGraphKey(
	wsId: string | null,
	scope: OpsGraphScopeMode,
	sessionId: string | null,
): string | null {
	if (!wsId) return null;
	return scope === "session" ? `${wsId}:session:${sessionId || "none"}` : `${wsId}:workspace`;
}

export const createOpsCanvasSlice: WorkbenchSliceCreator<OpsCanvasSlice> = (set, get) => ({
	opsOpen: false,
	opsFullscreen: false,
	opsWidth: 600,
	opsViewMode: "all",
	opsGraphScope: "session",
	selectedOpsNodeId: null,
	openNodeWindows: [],
	activeNodeWindowId: null,
	opsGraph: null,
	opsGraphCache: {},
	opsGraphOwnerKey: null,
	branchLiveStreams: {},
	workspaceEventSeq: 0,
	activeScopeId: null,
	expandedScopeIds: [],
	hideFailedScopes: false,

	toggleOps: () =>
		set((s) => {
			const nextOpen = !s.opsOpen;
			const nextFullscreen = nextOpen ? s.opsFullscreen : false;
			const nextMode: WorkspaceMode = nextOpen ? (nextFullscreen ? "canvas" : "split") : "chat";
			return {
				opsOpen: nextOpen,
				opsFullscreen: nextFullscreen,
				workspaceMode: nextMode,
				...(nextOpen ? { rightPaneTab: "canvas" as const } : {}),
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
				rightPaneTab: "canvas" as const,
				opsViewMode: mode ?? s.opsViewMode,
				previewOpen: false,
				jianOpen: false,
				activePanel: null,
			};
		}),
	closeOps: () => set({ opsOpen: false, opsFullscreen: false, workspaceMode: "chat", jianOpen: false }),
	toggleOpsFullscreen: () =>
		set((s) => {
			const nextFullscreen = !s.opsFullscreen;
			if (!s.opsOpen) return { opsFullscreen: nextFullscreen };
			return {
				opsFullscreen: nextFullscreen,
				workspaceMode: nextFullscreen ? "canvas" : "split",
				...(nextFullscreen ? { rightPaneTab: "canvas" as const } : {}),
			};
		}),
	setOpsWidth: (w) => set({ opsWidth: w }),
	setOpsViewMode: (mode) => set({ opsViewMode: mode }),
	setOpsGraphScope: (scope) => {
		const s = get();
		const nextKey = makeOpsGraphKey(s.activeWsId, scope, s.activeSessionId);
		const cached = nextKey ? s.opsGraphCache[nextKey] ?? null : null;
		set({
			opsGraphScope: scope,
			selectedOpsNodeId: null,
			...(cached ? { opsGraph: cached, opsGraphOwnerKey: nextKey } : {}),
		});
		void get().refreshActiveOpsGraph();
	},
	refreshActiveOpsGraph: async () => {
		const wsId = get().activeWsId;
		if (!wsId) return;
		const sessionId = get().activeSessionId;
		const scope = get().opsGraphScope;
		const key = makeOpsGraphKey(wsId, scope, sessionId);
		try {
			const res = await api.getOpsGraph(wsId, {
				sessionId: scope === "session" ? sessionId : undefined,
				scope,
			});
			if (
				get().activeWsId === wsId &&
				get().opsGraphScope === scope &&
				(scope === "workspace" || get().activeSessionId === sessionId)
			) {
				set((s) => ({
					opsGraph: res.graph,
					opsGraphOwnerKey: key,
					opsGraphCache: key ? { ...s.opsGraphCache, [key]: res.graph } : s.opsGraphCache,
				}));
			}
		} catch {
			/* ignore transient graph fetch error */
		}
	},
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
			const isLive = isTerminal ? false : eventType === "agent_start" ? true : base ? base.isLive : true;
			const updatedAt = typeof ev.ts === "number" && Number.isFinite(ev.ts) ? ev.ts : Date.now();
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
	setOpsGraph: (graph) =>
		set((s) => {
			const key = makeOpsGraphKey(s.activeWsId, s.opsGraphScope, s.activeSessionId);
			return {
				opsGraph: graph,
				opsGraphOwnerKey: graph ? key : null,
				opsGraphCache: graph && key ? { ...s.opsGraphCache, [key]: graph } : s.opsGraphCache,
			};
		}),
	applyOpsDelta: (patch) =>
		set((s) => {
			if (!s.opsGraph) return {};
			let effectivePatch = patch;
			if (s.opsGraphScope === "session" && s.activeSessionId) {
				const active = s.activeSessionId;
				const upsertNodes = (patch.upsertNodes ?? []).filter(
					(n) => n.session_id === active || (n.node_type === "scope" && !n.parent_scope_id),
				);
				const knownIds = new Set(s.opsGraph.nodes.map((n) => n.id));
				for (const n of upsertNodes) knownIds.add(n.id);
				effectivePatch = {
					...patch,
					...(patch.upsertNodes ? { upsertNodes } : {}),
					...(patch.upsertEdges
						? { upsertEdges: patch.upsertEdges.filter((e) => knownIds.has(e.source_id) && knownIds.has(e.target_id)) }
						: {}),
				};
			}
			const nextGraph = applyOpsGraphDelta(s.opsGraph, effectivePatch);
			const key = s.opsGraphOwnerKey ?? makeOpsGraphKey(s.activeWsId, s.opsGraphScope, s.activeSessionId);
			return {
				opsGraph: nextGraph,
				opsGraphCache: key ? { ...s.opsGraphCache, [key]: nextGraph } : s.opsGraphCache,
			};
		}),
	recordWorkspaceEventSeq: (seq) =>
		set((s) => (Number.isFinite(seq) && seq > s.workspaceEventSeq ? { workspaceEventSeq: seq } : {})),
	enterScope: (scopeId) =>
		set({
			activeScopeId: scopeId,
			selectedOpsNodeId: null,
		}),
	toggleExpandScope: (scopeId) =>
		set((s) => ({
			expandedScopeIds: s.expandedScopeIds.includes(scopeId)
				? s.expandedScopeIds.filter((id) => id !== scopeId)
				: [...s.expandedScopeIds, scopeId],
		})),
	toggleHideFailedScopes: () => set((s) => ({ hideFailedScopes: !s.hideFailedScopes })),
	resetScopeView: () => set({ activeScopeId: null, expandedScopeIds: [] }),
});

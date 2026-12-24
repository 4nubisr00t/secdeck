import type { WorkspaceMode } from "../../types";
import { applyOpsGraphDelta } from "../ops-delta";
import type { BranchLiveStream, OpsCanvasSlice, WorkbenchSliceCreator } from "./types";

export const createOpsCanvasSlice: WorkbenchSliceCreator<OpsCanvasSlice> = (set) => ({
	opsOpen: false,
	opsFullscreen: false,
	opsWidth: 600,
	opsViewMode: "all",
	selectedOpsNodeId: null,
	openNodeWindows: [],
	activeNodeWindowId: null,
	ledgerDrawerOpen: false,
	opsGraph: null,
	branchLiveStreams: {},
	workspaceEventSeq: 0,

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
	closeOps: () => set({ opsOpen: false, opsFullscreen: false, workspaceMode: "chat", jianOpen: false }),
	toggleOpsFullscreen: () =>
		set((s) => {
			const nextFullscreen = !s.opsFullscreen;
			if (!s.opsOpen) return { opsFullscreen: nextFullscreen };
			return {
				opsFullscreen: nextFullscreen,
				workspaceMode: nextFullscreen ? "canvas" : "split",
			};
		}),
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
	setOpsGraph: (graph) => set({ opsGraph: graph }),
	applyOpsDelta: (patch) =>
		set((s) => {
			if (!s.opsGraph) return {};
			return { opsGraph: applyOpsGraphDelta(s.opsGraph, patch) };
		}),
	recordWorkspaceEventSeq: (seq) =>
		set((s) => (Number.isFinite(seq) && seq > s.workspaceEventSeq ? { workspaceEventSeq: seq } : {})),
});

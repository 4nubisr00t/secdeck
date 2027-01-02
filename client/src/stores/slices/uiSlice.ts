import { api } from "../../api";
import type { UiSlice, WorkbenchSliceCreator } from "./types";

let toastTimer: ReturnType<typeof setTimeout> | null = null;

export const createUiSlice: WorkbenchSliceCreator<UiSlice> = (set, get) => ({
	sidebarOpen: true,
	sidebarWidth: 240,
	jianOpen: false,
	jianWidth: 292,
	previewOpen: false,
	previewWidth: 500,
	previewTab: "browser",
	workspaceMode: "chat",
	pendingComposerDraft: null,
	rightWorkspaceTab: "files",
	rightPaneTab: "canvas",
	activePanel: null,
	settingsOpen: false,
	settingsTab: "workspace",
	guideOpen: false,
	newSessionModalOpen: false,
	folderPickerOpen: false,
	exportModalTarget: null,
	browserCardCollapsed: false,
	toast: null,
	theme: "dark",
	pinnedModels: [],
	finalReportEnabled: false,
	commandPaletteOpen: false,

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
	setWorkspaceMode: (mode) =>
		set((s) => ({
			workspaceMode: mode,
			opsOpen: mode !== "chat",
			opsFullscreen: mode === "canvas" || mode === "browser",
			...(mode === "browser" ? { rightPaneTab: "browser" as const } : {}),
			...(mode === "canvas" ? { rightPaneTab: "canvas" as const } : {}),
			...(mode === "split" && s.rightPaneTab !== "browser" ? { rightPaneTab: "canvas" as const } : {}),
		})),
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
	setFinalReportEnabled: (enabled, persist = true) => {
		set({ finalReportEnabled: Boolean(enabled) });
		if (persist) api.savePreferences({ finalReportEnabled: Boolean(enabled) }).catch(() => {});
	},
	toggleFinalReport: () => {
		const next = !get().finalReportEnabled;
		set({ finalReportEnabled: next });
		api.savePreferences({ finalReportEnabled: next }).catch(() => {});
		get().showToast(
			next
				? "已开启最终人工报告（阶段 2 收口后自动启动阶段 3 终审成稿）"
				: "已关闭最终人工报告（轻量快速模式：阶段 2 收口后直接精简汇总）",
		);
	},
	setCommandPaletteOpen: (open) => set({ commandPaletteOpen: open }),
	toggleCommandPalette: () => set((s) => ({ commandPaletteOpen: !s.commandPaletteOpen })),
	queueComposerDraft: (text) => set({ pendingComposerDraft: text }),
	consumeComposerDraft: () => {
		const txt = get().pendingComposerDraft;
		if (txt !== null) set({ pendingComposerDraft: null });
		return txt;
	},
	setRightWorkspaceTab: (tab) => set({ rightWorkspaceTab: tab }),
	setRightPaneTab: (tab) => set({ rightPaneTab: tab }),
	togglePanel: (panel) => set((s) => ({ activePanel: s.activePanel === panel ? null : panel, guideOpen: false })),
	closePanel: () => set({ activePanel: null }),
	openSettings: (tab) =>
		set((s) => ({ activePanel: null, guideOpen: false, settingsOpen: true, settingsTab: tab ?? s.settingsTab })),
	closeSettings: () => set({ settingsOpen: false }),
	setSettingsTab: (tab) => set({ settingsTab: tab }),
	openGuide: () => set({ activePanel: null, settingsOpen: false, newSessionModalOpen: false, guideOpen: true }),
	closeGuide: () => set({ guideOpen: false }),
	toggleGuide: () =>
		set((s) => ({ activePanel: null, settingsOpen: false, newSessionModalOpen: false, guideOpen: !s.guideOpen })),
	openNewSessionModal: () =>
		set({ activePanel: null, settingsOpen: false, guideOpen: false, newSessionModalOpen: true }),
	closeNewSessionModal: () => set({ newSessionModalOpen: false }),
	openFolderPicker: () =>
		set({
			activePanel: null,
			settingsOpen: false,
			guideOpen: false,
			newSessionModalOpen: false,
			exportModalTarget: null,
			folderPickerOpen: true,
		}),
	closeFolderPicker: () => set({ folderPickerOpen: false }),
	openExportModal: (target) =>
		set({
			activePanel: null,
			settingsOpen: false,
			guideOpen: false,
			newSessionModalOpen: false,
			folderPickerOpen: false,
			exportModalTarget: target,
		}),
	closeExportModal: () => set({ exportModalTarget: null }),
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
			rightPaneTab: "canvas",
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
});

import { create } from "zustand";
import { createOpsCanvasSlice } from "./slices/opsCanvasSlice";
import { createSessionChatSlice } from "./slices/sessionChatSlice";
import type {
	BranchLiveStream,
	FloatingPanelId,
	OpsViewMode,
	PreviewTab,
	RightPaneTab,
	RightWorkspaceTab,
	SettingsTab,
	WorkbenchState,
} from "./slices/types";
import { createUiSlice } from "./slices/uiSlice";
import { createWorkspaceSlice } from "./slices/workspaceSlice";

export type {
	BranchLiveStream,
	FloatingPanelId,
	OpsViewMode,
	PreviewTab,
	RightPaneTab,
	RightWorkspaceTab,
	SettingsTab,
	WorkbenchState,
};

export const useWorkbenchStore = create<WorkbenchState>((...a) => ({
	...createUiSlice(...a),
	...createOpsCanvasSlice(...a),
	...createWorkspaceSlice(...a),
	...createSessionChatSlice(...a),
}));

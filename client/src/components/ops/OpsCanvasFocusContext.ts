import { createContext } from "react";

export interface OpsCanvasFocusState {
	selectedNodeId: string | null;
	lineageActive: boolean;
	lineageNodeIds: Set<string>;
	lineageEdgeIds: Set<string>;
	liveNodeIds: Set<string>;
	isNarrowCanvas: boolean;
}

const EMPTY_SET = new Set<string>();

export const OpsCanvasFocusContext = createContext<OpsCanvasFocusState>({
	selectedNodeId: null,
	lineageActive: false,
	lineageNodeIds: EMPTY_SET,
	lineageEdgeIds: EMPTY_SET,
	liveNodeIds: EMPTY_SET,
	isNarrowCanvas: false,
});

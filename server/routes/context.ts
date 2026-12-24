import type { SessionRuntimeManager } from "../session-runtime.js";

export interface RouteContext {
	runtime: SessionRuntimeManager;
	getLocalAuthToken: () => string;
}

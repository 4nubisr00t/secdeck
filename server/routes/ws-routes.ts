import { ignoreExpectedError } from "../ignore-expected-error.js";
import type { ThinkingLevel } from "@mariozechner/pi-agent-core";
import type { createNodeWebSocket } from "@hono/node-ws";
import type { Hono } from "hono";
import { getSessionById, getWorkspaceById } from "../db.js";
import { type TerminalHandle, type TerminalProfile, spawnWorkspaceTerminal } from "../terminal-manager.js";
import type { RouteContext } from "./context.js";

type UpgradeWebSocketFn = ReturnType<typeof createNodeWebSocket>["upgradeWebSocket"];

export function registerWebSocketRoutes(
	app: Hono,
	ctx: RouteContext,
	upgradeWebSocket: UpgradeWebSocketFn,
): void {
	const { runtime } = ctx;

	// ── WebSocket Stream (Agent Session + Multiplexed Workspace EventBus) ──

	app.get(
		"/ws",
		upgradeWebSocket((c) => {
			const sessionId = c.req.query("sessionId") || "";
			const rawSinceSeq = c.req.query("sinceSeq");
			const sinceSeq = rawSinceSeq !== undefined && rawSinceSeq !== "" ? Number(rawSinceSeq) : null;
			let unsubscribe: (() => void) | null = null;
			const extraWorkspaceUnsubs = new Map<string, () => void>();
			let closed = false;

			return {
				onOpen(_event, ws) {
					if (!sessionId) {
						ws.send(JSON.stringify({ type: "error", message: "Missing sessionId query parameter" }));
						ws.close(1008, "Missing sessionId");
						return;
					}
					const sessionRow = getSessionById(sessionId);
					const sendJson = (payload: unknown) => {
						try {
							ws.send(JSON.stringify(payload));
						} catch (err) {
							ignoreExpectedError("ws-routes: send on closed websocket", err);
						}
					};

					// Send instant persisted JSONL history (~3ms) before full AgentSession + MCP warm-up finishes
					const fastSnapshot = runtime.getFastSessionSnapshot(sessionId);
					if (fastSnapshot) {
						sendJson(fastSnapshot);
					}

					runtime
						.subscribe(sessionId, sendJson)
						.then((unsub) => {
							if (closed) {
								unsub();
								return;
							}
							unsubscribe = unsub;

							// Replay missed workspace EventBus deltas if client reconnected with `sinceSeq`
							if (sessionRow && sinceSeq !== null && Number.isFinite(sinceSeq) && sinceSeq > 0) {
								const missed = runtime.eventBus.getEventsSince(sessionRow.workspace_id, sinceSeq);
								if (missed === null) {
									sendJson({
										type: "ops_graph_updated",
										workspaceId: sessionRow.workspace_id,
										graph: runtime.opsGraph.getWorkspaceGraph(sessionRow.workspace_id),
										_seq: runtime.eventBus.getLatestSeq(sessionRow.workspace_id),
									});
								} else {
									for (const env of missed) {
										sendJson(env.event);
									}
								}
							}
						})
						.catch((err) => {
							sendJson({
								type: "error",
								message: err instanceof Error ? err.message : String(err),
							});
						});
				},
				async onMessage(event, ws) {
					if (!sessionId) return;
					let msg: Record<string, unknown>;
					try {
						msg = JSON.parse(String(event.data));
					} catch {
						return;
					}
					try {
						const images = Array.isArray(msg.images)
							? (msg.images as Array<Record<string, unknown>>)
									.filter(
										(img) =>
											img &&
											img.type === "image" &&
											typeof img.data === "string" &&
											typeof img.mimeType === "string",
									)
									.map((img) => ({
										type: "image" as const,
										data: String(img.data),
										mimeType: String(img.mimeType),
									}))
							: undefined;
						const text = typeof msg.text === "string" ? msg.text : "";

						switch (msg.type) {
							case "prompt":
								if (text.trim() || (images && images.length > 0)) {
									await runtime.sendPrompt(sessionId, text || "[图片输入]", undefined, images);
								}
								break;
							case "steer":
								if (text.trim() || (images && images.length > 0)) {
									await runtime.sendPrompt(sessionId, text || "[图片输入]", "steer", images);
								}
								break;
							case "followUp":
								if (text.trim() || (images && images.length > 0)) {
									await runtime.sendPrompt(sessionId, text || "[图片输入]", "followUp", images);
								}
								break;
							case "abort":
								await runtime.abort(sessionId);
								break;
							case "compact": {
								const res = await runtime.compact(sessionId);
								ws.send(JSON.stringify({ type: "compacted", ...res }));
								break;
							}
							case "set_model":
								if (typeof msg.provider === "string" && typeof msg.modelId === "string") {
									const model = await runtime.setModel(sessionId, msg.provider, msg.modelId);
									ws.send(JSON.stringify({ type: "model_changed", model }));
								}
								break;
							case "set_thinking_level":
								if (typeof msg.level === "string") {
									const level = await runtime.setThinkingLevel(sessionId, msg.level as ThinkingLevel);
									ws.send(JSON.stringify({ type: "thinking_level_changed", level }));
								}
								break;
							case "set_role_profile":
								if (typeof msg.profileId === "string") {
									const res = await runtime.setRoleProfile(sessionId, msg.profileId);
									ws.send(JSON.stringify({ type: "role_profile_changed", ...res }));
								}
								break;
							case "subscribe_workspace": {
								const targetWsId = typeof msg.workspaceId === "string" ? msg.workspaceId.trim() : "";
								if (targetWsId && !extraWorkspaceUnsubs.has(targetWsId)) {
									const unsubWs = runtime.eventBus.subscribeWorkspace(targetWsId, (ev) => {
										try {
											ws.send(JSON.stringify(ev));
										} catch (err) {
											ignoreExpectedError("ws-routes: workspace event send on closed websocket", err);
										}
									});
									extraWorkspaceUnsubs.set(targetWsId, unsubWs);
								}
								break;
							}
							case "unsubscribe_workspace": {
								const targetWsId = typeof msg.workspaceId === "string" ? msg.workspaceId.trim() : "";
								const existing = extraWorkspaceUnsubs.get(targetWsId);
								if (existing) {
									existing();
									extraWorkspaceUnsubs.delete(targetWsId);
								}
								break;
							}
						}
					} catch (err) {
						ws.send(
							JSON.stringify({
								type: "error",
								message: err instanceof Error ? err.message : String(err),
							}),
						);
					}
				},
				onClose() {
					closed = true;
					if (unsubscribe) {
						unsubscribe();
						unsubscribe = null;
					}
					for (const fn of extraWorkspaceUnsubs.values()) {
						fn();
					}
					extraWorkspaceUnsubs.clear();
				},
			};
		}),
	);

	// ── WebSocket Stream (Embedded PTY Terminal) ──

	app.get(
		"/ws/terminal",
		upgradeWebSocket((c) => {
			const workspaceId = c.req.query("workspaceId") || "";
			const rawProfile = c.req.query("profile");
			const profile = (
				rawProfile === "docker" ? "docker" : rawProfile === "kali" ? "kali" : "pwsh"
			) as TerminalProfile;
			const cols = Number(c.req.query("cols") || 100);
			const rows = Number(c.req.query("rows") || 28);
			let handle: TerminalHandle | null = null;
			let closed = false;

			return {
				onOpen(_event, ws) {
					const workspace = getWorkspaceById(workspaceId);
					if (!workspace) {
						ws.send(JSON.stringify({ type: "error", message: "Invalid workspaceId" }));
						ws.close(1008, "Invalid workspaceId");
						return;
					}
					spawnWorkspaceTerminal({
						workspace,
						profile,
						cols,
						rows,
						onData: (data) => {
							try {
								ws.send(JSON.stringify({ type: "data", data }));
							} catch (err) {
								ignoreExpectedError("ws-routes: stream data send on closed websocket", err);
							}
						},
						onExit: (code) => {
							try {
								ws.send(JSON.stringify({ type: "exit", code }));
								ws.close();
							} catch (err) {
								ignoreExpectedError("ws-routes: exit message send on closed websocket", err);
							}
						},
					})
						.then((h) => {
							if (closed) {
								h.dispose();
							} else {
								handle = h;
							}
						})
						.catch((err) => {
							try {
								ws.send(
									JSON.stringify({
										type: "error",
										message: err instanceof Error ? err.message : String(err),
									}),
								);
								ws.close();
							} catch (err) {
								ignoreExpectedError("ws-routes: error message send on closed websocket", err);
							}
						});
				},
				onMessage(event) {
					if (!handle) return;
					try {
						const msg = JSON.parse(String(event.data)) as {
							type?: string;
							data?: string;
							cols?: number;
							rows?: number;
						};
						if (msg.type === "input" && typeof msg.data === "string") {
							handle.write(msg.data);
						} else if (msg.type === "resize" && typeof msg.cols === "number" && typeof msg.rows === "number") {
							handle.resize(msg.cols, msg.rows);
						}
					} catch (err) {
						console.warn("[ws-routes] failed to handle client websocket message", err instanceof Error ? err.message : String(err));
					}
				},
				onClose() {
					closed = true;
					if (handle) {
						handle.dispose();
						handle = null;
					}
				},
			};
		}),
	);
}

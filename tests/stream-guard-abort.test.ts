import test from "node:test";
import assert from "node:assert/strict";
import {
	guardAssistantMessageStream,
	installAssistantStreamGuard,
} from "../hanako/lib/pi-sdk/stream-guard.js";

test("guardAssistantMessageStream: aborts a hung silent stream in <100ms instead of waiting 120s", async () => {
	let innerReturned = false;
	const hungInner = {
		[Symbol.asyncIterator]() {
			return {
				next() {
					return new Promise<IteratorResult<unknown>>(() => {
						// Never resolves — simulates a hung relay socket holding TCP open with 0 bytes.
					});
				},
				return() {
					innerReturned = true;
					return Promise.resolve({ done: true, value: undefined });
				},
			};
		},
	};

	const ac = new AbortController();
	const guarded = guardAssistantMessageStream(hungInner, { idleTimeoutMs: 120_000, signal: ac.signal });
	const start = Date.now();
	setTimeout(() => ac.abort(), 15);

	const events: Array<{ type?: string; reason?: string; error?: { stopReason?: string } }> = [];
	for await (const ev of guarded) {
		events.push(ev as { type?: string; reason?: string; error?: { stopReason?: string } });
	}
	const elapsedMs = Date.now() - start;

	assert.ok(elapsedMs < 500, `Expected instant abort (<500ms), got ${elapsedMs}ms`);
	assert.equal(innerReturned, true, "Inner iterator should be closed best-effort on abort");
	assert.equal(events.length, 1);
	assert.equal(events[0].type, "error");
	assert.equal(events[0].reason, "aborted");
	assert.equal(events[0].error?.stopReason, "aborted");
});

test("installAssistantStreamGuard: aborts a hung pre-header streamFn before response resolves", async () => {
	const fakeSession = {
		agent: {
			streamFn: () =>
				new Promise(() => {
					// Never resolves — simulates TLS/header hang on an unresponsive relay.
				}),
		},
	};
	installAssistantStreamGuard(fakeSession);

	const ac = new AbortController();
	const start = Date.now();
	setTimeout(() => ac.abort(), 15);

	await assert.rejects(
		() => (fakeSession.agent.streamFn as unknown as (m: unknown, c: unknown, o: { signal: AbortSignal }) => Promise<unknown>)(null, null, { signal: ac.signal }),
		/aborted/i,
	);
	const elapsedMs = Date.now() - start;
	assert.ok(elapsedMs < 500, `Expected instant pre-header abort (<500ms), got ${elapsedMs}ms`);
});

test("node-launcher: subagent_spawn inherits active session model even when workspace default is null", async () => {
	const fs = await import("node:fs");
	const path = await import("node:path");
	const os = await import("node:os");
	const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "secdeck-spawn-inherit-"));
	process.env.WORKBENCH_DATA_DIR = path.join(tmpRoot, "data");
	process.env.PI_CODING_AGENT_DIR = path.join(tmpRoot, "agent");
	try {
		const { insertWorkspace, insertSession, getSubagentRunById } = await import("../server/db.js");
		const { DeferredResultCoordinator } = await import("../server/deferred-coordinator.js");
		const { launchNodeBranchSubagent } = await import("../server/agent-tree/node-launcher.js");

		const wsRoot = path.join(tmpRoot, "ws");
		fs.mkdirSync(wsRoot, { recursive: true });
		const ws = insertWorkspace({
			name: "spawn-inherit-test",
			slug: `spawn-inherit-${Date.now()}`,
			root_dir: wsRoot,
			default_provider: null,
			default_model: null,
		});
		const ses = insertSession({
			workspace_id: ws.id,
			title: "switched-session",
			session_file: path.join(wsRoot, "main.jsonl"),
			provider: "custom-provider",
			model: "global:deepseek-v4.1-flash-sg",
		});
		let capturedProvider: string | undefined;
		let capturedModelId: string | undefined;
		const fakeFactory = {
			releaseRunResources: async () => {},
			async createSession(opts: { provider?: string; modelId?: string }) {
				capturedProvider = opts.provider;
				capturedModelId = opts.modelId;
				return {
					session: {
						isStreaming: false,
						subscribe: () => () => {},
						prompt: async () => {},
						abort: async () => {},
						dispose: () => {},
						messages: [{ role: "assistant", content: [{ type: "text", text: "ok" }] }],
						getSessionStats: () => ({ tokens: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, total: 2 }, cost: 0 }),
					},
					model: { provider: opts.provider, id: opts.modelId },
				};
			},
		};
		const coordinator = new DeferredResultCoordinator();
		const res = await launchNodeBranchSubagent(
			{
				workspaceId: ws.id,
				parentSessionId: ses.id,
				agentFactory: fakeFactory as never,
				deferredCoordinator: coordinator,
				emitToParent: () => {},
			},
			{
				label: "child-inherit",
				task: "check inherited model",
				run_in_background: false,
				async: false,
			},
		);
		coordinator.stop();
		assert.equal(res.ok, true);
		assert.equal(capturedProvider, "custom-provider");
		assert.equal(capturedModelId, "global:deepseek-v4.1-flash-sg");
		const row = getSubagentRunById(res.runId);
		assert.equal(row?.provider, "custom-provider");
		assert.equal(row?.model, "global:deepseek-v4.1-flash-sg");
	} finally {
		try {
			fs.rmSync(tmpRoot, { recursive: true, force: true });
		} catch {
			// Windows holds open SQLite WAL handle until test runner process exits.
		}
	}
});

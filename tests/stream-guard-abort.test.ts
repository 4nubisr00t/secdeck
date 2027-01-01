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

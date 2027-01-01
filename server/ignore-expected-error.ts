/**
 * Lightweight sink for genuinely expected, idempotent failure paths:
 * temp-file cleanup ENOENT, closing an already-closed socket/abort, teardown of
 * processes we own, and best-effort callback isolation.
 *
 * Do NOT use this for core network / database / subagent / streaming / approval /
 * state-sync failures — those must emit a structured console.warn instead.
 */
export function ignoreExpectedError(_context: string, _err?: unknown): void {
	// Intentionally silent: callers only pass harmless expected exceptions here.
}

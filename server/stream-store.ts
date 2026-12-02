// Per-session stream event ring buffer backed by OpenHanako's session-stream-store
// (seq tracking, 8MB byte cap, and large-field compaction).
import {
	appendSessionStreamEvent,
	beginSessionStream,
	createSessionStreamState,
	finishSessionStream,
	resumeSessionStream,
} from "../hanako/server/session-stream-store.js";

type StreamState = ReturnType<typeof createSessionStreamState>;

export class SessionStreamStore {
	private states = new Map<string, StreamState>();

	private getOrCreate(sessionId: string): StreamState {
		let state = this.states.get(sessionId);
		if (!state) {
			state = createSessionStreamState();
			this.states.set(sessionId, state);
		}
		return state;
	}

	recordEvent(sessionId: string, event: unknown): void {
		if (!event || typeof event !== "object") return;
		const type = (event as { type?: string }).type;
		const state = this.getOrCreate(sessionId);
		if (type === "agent_start") {
			beginSessionStream(state);
			appendSessionStreamEvent(state, event);
			return;
		}
		if (type === "agent_end") {
			finishSessionStream(state);
			return;
		}
		if (state.isStreaming) {
			appendSessionStreamEvent(state, event);
		}
	}

	resume(sessionId: string, opts?: { streamId?: string | null; sinceSeq?: number }) {
		const state = this.states.get(sessionId);
		if (!state) {
			return {
				streamId: null,
				sinceSeq: 0,
				nextSeq: 1,
				isStreaming: false,
				reset: false,
				truncated: false,
				events: [] as Array<{ seq: number; event: unknown; ts: number }>,
			};
		}
		return resumeSessionStream(state, opts);
	}

	getBufferedEvents(sessionId: string): unknown[] {
		const res = this.resume(sessionId, { sinceSeq: 0 });
		return (res.events as Array<{ event: unknown }>).map((entry) => entry.event);
	}

	clear(sessionId: string): void {
		this.states.delete(sessionId);
	}
}

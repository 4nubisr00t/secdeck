import type {
	CapabilityItemRow,
	CoverageFrontierRow,
	OpsEdgeRow,
	OpsNodeRow,
} from "../db.js";

export interface OpsGraphDeltaPatch {
	upsertNodes?: OpsNodeRow[];
	removeNodeIds?: string[];
	upsertEdges?: OpsEdgeRow[];
	removeEdgeIds?: string[];
	upsertCapabilities?: CapabilityItemRow[];
	removeCapabilityIds?: string[];
	upsertFrontier?: CoverageFrontierRow[];
	phase?: string;
	scope?: Record<string, unknown>;
}

export interface WorkspaceEventEnvelope {
	seq: number;
	workspaceId: string;
	ts: number;
	event: Record<string, unknown>;
}

const DEFAULT_RING_LIMIT = 200;

/**
 * Multiplexed, sequence-numbered workspace EventBus.
 *
 * - Every published workspace event receives a monotonically increasing per-workspace `seq`.
 * - Recent events are retained in a bounded ring buffer so reconnecting WebSockets
 *   can catch up incrementally via `sinceSeq` without re-downloading full snapshots.
 * - Supports lightweight `ops_graph_delta` patches alongside legacy full-snapshot events.
 */
export class WorkspaceEventBus {
	private seqByWorkspace = new Map<string, number>();
	private historyByWorkspace = new Map<string, WorkspaceEventEnvelope[]>();
	private workspaceSubscribers = new Map<string, Set<(event: Record<string, unknown>) => void>>();
	private readonly ringLimit: number;

	constructor(ringLimit = DEFAULT_RING_LIMIT) {
		this.ringLimit = Math.max(16, ringLimit);
	}

	getLatestSeq(workspaceId: string): number {
		return this.seqByWorkspace.get(workspaceId) ?? 0;
	}

	subscribeWorkspace(
		workspaceId: string,
		listener: (event: Record<string, unknown>) => void,
	): () => void {
		let set = this.workspaceSubscribers.get(workspaceId);
		if (!set) {
			set = new Set();
			this.workspaceSubscribers.set(workspaceId, set);
		}
		set.add(listener);
		return () => {
			set?.delete(listener);
			if (set && set.size === 0) {
				this.workspaceSubscribers.delete(workspaceId);
			}
		};
	}

	publish(workspaceId: string, rawEvent: unknown): WorkspaceEventEnvelope {
		const seq = (this.seqByWorkspace.get(workspaceId) ?? 0) + 1;
		this.seqByWorkspace.set(workspaceId, seq);
		const ts = Date.now();
		const baseObj =
			rawEvent && typeof rawEvent === "object" && !Array.isArray(rawEvent)
				? (rawEvent as Record<string, unknown>)
				: { type: "raw", payload: rawEvent };

		const enriched: Record<string, unknown> = {
			...baseObj,
			workspaceId: baseObj.workspaceId ?? workspaceId,
			_seq: seq,
		};

		const envelope: WorkspaceEventEnvelope = {
			seq,
			workspaceId,
			ts,
			event: enriched,
		};

		let ring = this.historyByWorkspace.get(workspaceId);
		if (!ring) {
			ring = [];
			this.historyByWorkspace.set(workspaceId, ring);
		}
		ring.push(envelope);
		if (ring.length > this.ringLimit) {
			ring.splice(0, ring.length - this.ringLimit);
		}

		const subs = this.workspaceSubscribers.get(workspaceId);
		if (subs) {
			for (const fn of subs) {
				try {
					fn(enriched);
				} catch {
					/* ignore subscriber error */
				}
			}
		}

		return envelope;
	}

	publishOpsDelta(workspaceId: string, patch: OpsGraphDeltaPatch): WorkspaceEventEnvelope {
		return this.publish(workspaceId, {
			type: "ops_graph_delta",
			workspaceId,
			patch,
		});
	}

	/**
	 * Return buffered events with `seq > sinceSeq`.
	 * Returns `null` if `sinceSeq` is older than the retained ring buffer (client should fetch full snapshot).
	 */
	getEventsSince(workspaceId: string, sinceSeq: number): WorkspaceEventEnvelope[] | null {
		const latest = this.getLatestSeq(workspaceId);
		if (sinceSeq >= latest) return [];
		const ring = this.historyByWorkspace.get(workspaceId);
		if (!ring || ring.length === 0) return [];
		const oldestSeq = ring[0].seq;
		if (sinceSeq < oldestSeq - 1) {
			return null;
		}
		return ring.filter((env) => env.seq > sinceSeq);
	}

	clearWorkspace(workspaceId: string): void {
		this.historyByWorkspace.delete(workspaceId);
		this.workspaceSubscribers.delete(workspaceId);
	}

	clearAll(): void {
		this.seqByWorkspace.clear();
		this.historyByWorkspace.clear();
		this.workspaceSubscribers.clear();
	}
}

export type HumanVerdict = "unreviewed" | "confirmed" | "refuted" | "waived";

export interface NodeHintItem {
	id: string;
	text: string;
	author: "human" | "planner";
	created_at: number;
	active: boolean;
}

export interface ReverseDomainPayload {
	original_name?: string;
	semantic_name?: string;
	address?: string;
	raw_pseudocode?: string;
	cleaned_code?: string;
	raw_asm?: string;
	extracted_data?: Record<string, unknown> | Array<unknown> | string;
}

export type NodeDomainPayload = ReverseDomainPayload & {
	repro_cmd?: string;
	http_exchange?: string;
	source_ref?: string;
	capability_gained?: string;
	[key: string]: unknown;
};

export type CapabilityKind =
	| "credential"
	| "session"
	| "key"
	| "offset"
	| "primitive"
	| "endpoint"
	| "symbol"
	| "other";

export type CapabilityStatus = "active" | "revoked";

export interface CapabilityItemRow {
	id: string;
	workspace_id: string;
	source_node_id: string | null;
	kind: CapabilityKind;
	holder: string;
	verb: string;
	object: string;
	value_summary: string;
	evidence: string;
	verified: number;
	pinned: number;
	status: CapabilityStatus;
	created_at: number;
	updated_at: number;
}

export type FrontierState =
	| "untested"
	| "running"
	| "verified_clean"
	| "vulnerable"
	| "out_of_scope"
	| "waived";

export interface CoverageFrontierRow {
	id: string;
	workspace_id: string;
	surface: string;
	risk_area: string;
	vector: string;
	actor: string;
	state: FrontierState;
	linked_node_id: string | null;
	notes: string;
	updated_at: number;
}

/** Canonical tree launch modes plus legacy canvas modes kept for old rows/API callers. */
export type SubagentSpawnMode = "spawn" | "fork" | "deep_dive" | "verify" | "parallel_explore";

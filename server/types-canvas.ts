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

/** Canonical tree launch modes plus legacy canvas modes kept for old rows/API callers. */
export type SubagentSpawnMode = "spawn" | "fork" | "deep_dive" | "verify" | "parallel_explore";

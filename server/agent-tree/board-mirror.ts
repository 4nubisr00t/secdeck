import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import {
	type OpsNodeRow,
	getOpsNodeById,
	getWorkspaceBoardRev,
	getWorkspaceById,
	listOpsNodesByWorkspace,
} from "../db.js";

export const BOARD_MIRROR_DIR = ".secdeck/board";
export const COMMANDER_STATE_MAX_LINES = 150;
const AUTO_COMMANDER_MARKER = "<!-- secdeck:auto-commander-state -->";

export interface BoardFactMeta {
	kind?: string;
	closure_state?: string;
	flag_status?: string;
	tags?: string[];
	description?: string;
	title?: string;
	fact?: boolean;
	runId?: string;
	role?: string;
	artifacts?: string[];
	[key: string]: unknown;
}

export function parseNodeMeta(node: Pick<OpsNodeRow, "meta_json"> | null | undefined): BoardFactMeta {
	if (!node?.meta_json) return {};
	try {
		const parsed = JSON.parse(node.meta_json) as unknown;
		return parsed && typeof parsed === "object" && !Array.isArray(parsed)
			? (parsed as BoardFactMeta)
			: {};
	} catch {
		return {};
	}
}

export function getBoardMirrorDir(rootDir: string): string {
	return path.join(rootDir, ...BOARD_MIRROR_DIR.split("/"));
}

export function getBoardFactFilePath(rootDir: string, nodeId: string): string {
	const safe = String(nodeId || "unknown").replace(/[^a-zA-Z0-9._-]+/g, "_").slice(0, 120);
	return path.join(getBoardMirrorDir(rootDir), "facts", `${safe}.md`);
}

export function getBoardIndexPath(rootDir: string): string {
	return path.join(getBoardMirrorDir(rootDir), "INDEX.md");
}

function safeScopeSegment(scopeId: string): string {
	return String(scopeId || "scope_root").replace(/[^a-zA-Z0-9._-]+/g, "_").slice(0, 96) || "scope_root";
}

export function getScopedBoardDir(rootDir: string, scopeId: string): string {
	return path.join(getBoardMirrorDir(rootDir), "scopes", safeScopeSegment(scopeId));
}

export function getScopedBoardIndexPath(rootDir: string, scopeId: string): string {
	return path.join(getScopedBoardDir(rootDir, scopeId), "INDEX.md");
}

export function getScopedBoardFactFilePath(rootDir: string, scopeId: string, nodeId: string): string {
	const safe = String(nodeId || "unknown").replace(/[^a-zA-Z0-9._-]+/g, "_").slice(0, 120);
	return path.join(getScopedBoardDir(rootDir, scopeId), "facts", `${safe}.md`);
}

export function getCommanderStatePath(rootDir: string): string {
	return path.join(getBoardMirrorDir(rootDir), "commander-state.md");
}

function writeFileAtomic(target: string, content: string): void {
	fs.mkdirSync(path.dirname(target), { recursive: true });
	const tmp = `${target}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
	fs.writeFileSync(tmp, content, "utf8");
	try {
		fs.renameSync(tmp, target);
	} catch {
		// Windows cannot always replace an existing file via rename; fall back defensively.
		try {
			fs.rmSync(target, { force: true });
		} catch (err) {
			console.warn("[board-mirror] failed to remove previous mirror file before replace", err instanceof Error ? err.message : String(err));
		}
		fs.renameSync(tmp, target);
	}
}

function oneLine(value: string, max = 240): string {
	const compact = String(value || "").replace(/\s+/g, " ").trim();
	return compact.length > max ? `${compact.slice(0, max - 1)}…` : compact;
}

export function truncateToMaxLines(content: string, maxLines = COMMANDER_STATE_MAX_LINES): string {
	const lines = content.split(/\r?\n/);
	if (lines.length <= maxLines) return content.endsWith("\n") ? content : `${content}\n`;
	const kept = lines.slice(0, Math.max(1, maxLines - 1));
	kept.push(`> [truncated to <${maxLines} lines; see .secdeck/board/INDEX.md for the full board index]`);
	return `${kept.join("\n")}\n`;
}

export function renderBoardFactMarkdown(node: OpsNodeRow, meta = parseNodeMeta(node)): string {
	const tags = Array.isArray(meta.tags) ? meta.tags.join(", ") : "";
	const flagLine = meta.flag_status ? `- flag_status: ${meta.flag_status}` : "";
	const runId = meta.runId || node.subagent_run_id || "root";
	const doc = node.body_md?.trim() || "_(no full document; title + description only)_";
	return [
		`# ${oneLine(node.label, 120)}`,
		"",
		`- node_id: ${node.id}`,
		`- kind: ${meta.kind || node.subtype || "loot"}`,
		`- closure_state: ${meta.closure_state || node.status || "confirmed"}`,
		...(flagLine ? [flagLine] : []),
		`- run_id: ${runId}`,
		`- role: ${meta.role || node.node_type}`,
		`- tags: ${tags}`,
		`- board_rev: ${node.board_rev ?? getWorkspaceBoardRev(node.workspace_id)}`,
		`- updated_at: ${new Date(node.updated_at).toISOString()}`,
		"",
		"## Description",
		node.summary?.trim() || meta.description || "_(empty)_",
		"",
		"## Doc",
		doc,
		"",
	].join("\n");
}

function factNodes(workspaceId: string): OpsNodeRow[] {
	return listOpsNodesByWorkspace(workspaceId)
		.filter((n) => parseNodeMeta(n).fact === true)
		.sort((a, b) => b.updated_at - a.updated_at);
}

function scopeNodes(workspaceId: string): OpsNodeRow[] {
	return listOpsNodesByWorkspace(workspaceId)
		.filter((n) => n.node_type === "scope")
		.sort((a, b) => a.created_at - b.created_at);
}

function renderScopeIndex(workspaceId: string, wsRootDir: string, scope: OpsNodeRow): string {
	const all = listOpsNodesByWorkspace(workspaceId);
	const meta = parseNodeMeta(scope);
	const handoff = Array.isArray(meta.handoffFactIds) ? (meta.handoffFactIds as string[]) : [];
	const transferred = Array.isArray(meta.transferredFactIds) ? (meta.transferredFactIds as string[]) : [];
	const facts = all.filter((n) => parseNodeMeta(n).fact === true && (n.scope_id || "") === scope.id);
	const agents = all.filter(
		(n) => (n.scope_id || "") === scope.id && (n.node_type === "agent" || parseNodeMeta(n).branch === true),
	);
	const children = all.filter((n) => n.node_type === "scope" && (n.parent_scope_id || "") === scope.id);
	const lines = [
		`# Scope Index — ${scope.id}`,
		`title: ${oneLine(scope.label, 120)} | status: ${scope.status}`,
		`facts: ${facts.length} | agents: ${agents.length} | child_scopes: ${children.length}`,
		...(handoff.length ? [`handoff_fact_ids: ${handoff.join(", ")}`] : []),
		...(transferred.length ? [`transferred_fact_ids: ${transferred.join(", ")}`] : []),
		"",
		"## Facts",
		...facts
			.sort((a, b) => b.updated_at - a.updated_at)
			.map((n) => {
				const m = parseNodeMeta(n);
				const kind = String(m.kind || n.subtype || "loot");
				const closure = String(m.closure_state || n.status || "confirmed");
				const flag = m.flag_status ? ` flag=${m.flag_status}` : "";
				return `- [${n.id}](facts/${path.basename(getScopedBoardFactFilePath(wsRootDir, scope.id, n.id))}) \`${kind}\` \`${closure}\`${flag} — **${oneLine(n.label, 80)}**: ${oneLine(n.summary, 180)}`;
			}),
		"",
		"## Agents",
		...agents.map((n) => `- [${n.id}] ${oneLine(n.label, 80)} | status=${n.status}`),
		"",
		"## Child scopes",
		...children.map(
			(c) => `- [${c.id}] ${oneLine(c.label, 80)} | path: scopes/${safeScopeSegment(c.id)}/INDEX.md`,
		),
		"",
	];
	return lines.join("\n");
}

/** Rewrites `<board>/scopes/<scopeId>/INDEX.md` + commander-state summary for a scope node. */
export function syncScopeMirror(workspaceId: string, scopeId: string): { ok: boolean; indexPath?: string } {
	try {
		const ws = getWorkspaceById(workspaceId);
		const scope = getOpsNodeById(scopeId);
		if (!ws || !scope || scope.workspace_id !== workspaceId || scope.node_type !== "scope") return { ok: false };
		const indexPath = getScopedBoardIndexPath(ws.root_dir, scopeId);
		writeFileAtomic(indexPath, renderScopeIndex(workspaceId, ws.root_dir, scope));
		for (const allScope of scopeNodes(workspaceId)) {
			if (allScope.id === scopeId) continue;
			writeFileAtomic(
				getScopedBoardIndexPath(ws.root_dir, allScope.id),
				renderScopeIndex(workspaceId, ws.root_dir, allScope),
			);
		}
		const commanderPath = getCommanderStatePath(ws.root_dir);
		try {
			const existing = fs.existsSync(commanderPath) ? fs.readFileSync(commanderPath, "utf8") : "";
			if (!existing || existing.startsWith(AUTO_COMMANDER_MARKER)) {
				writeFileAtomic(commanderPath, renderCommanderState(workspaceId, ws.name, factNodes(workspaceId), scopeNodes(workspaceId)));
			}
		} catch (err) {
			console.warn("[board-mirror] commander-state refresh failed", err instanceof Error ? err.message : String(err));
		}
		return { ok: true, indexPath };
	} catch (err) {
		console.warn("[board-mirror] scope mirror sync failed", err instanceof Error ? err.message : String(err));
		return { ok: false };
	}
}

function renderCommanderState(
	workspaceId: string,
	wsName: string,
	nodes: OpsNodeRow[],
	scopes: OpsNodeRow[] = [],
): string {
	const lines: string[] = [
		AUTO_COMMANDER_MARKER,
		`# Commander State — ${wsName || workspaceId}`,
		"> Compact handover (<150 lines). Root may replace this file; the board will preserve custom notes.",
		`- updated_at: ${new Date().toISOString()}`,
	];
	if (scopes.length > 0) {
		const childrenByParent = new Map<string, OpsNodeRow[]>();
		for (const s of scopes) {
			const parentKey = s.parent_scope_id || "__root_scopes__";
			const arr = childrenByParent.get(parentKey) ?? [];
			arr.push(s);
			childrenByParent.set(parentKey, arr);
		}
		const rootScope = scopes.find((s) => !s.parent_scope_id);
		lines.push("", "## Scope tree");
		const walk = (scope: OpsNodeRow, depth: number) => {
			const indent = "  ".repeat(depth);
			const factsInScope = nodes.filter((n) => (n.scope_id || "") === scope.id).length;
			const activeAgents = nodes.filter(
				(n) => (n.scope_id || "") === scope.id && n.node_type === "agent" && ["running", "waiting_children"].includes(n.status),
			).length;
			const isRoot = !scope.parent_scope_id;
			lines.push(
				`${indent}- [${scope.id}] "${oneLine(scope.label, 60)}" status=${scope.status} agents=${activeAgents} facts=${factsInScope}${isRoot ? "" : ` | INDEX.md: scopes/${safeScopeSegment(scope.id)}/INDEX.md`}`,
			);
			for (const child of childrenByParent.get(scope.id) ?? []) walk(child, depth + 1);
		};
		if (rootScope) walk(rootScope, 0);
		for (const s of scopes) {
			if (!rootScope && (s.parent_scope_id || "") === workspaceId) walk(s, 0);
		}
		const flags = nodes.filter((n) => parseNodeMeta(n).kind === "flag");
		if (flags.length > 0) {
			lines.push("", "## Flags");
			for (const f of flags.slice(0, 12)) {
				const m = parseNodeMeta(f);
				lines.push(`- [${m.flag_status || "recorded"}] ${oneLine(f.label, 70)} (${f.id})`);
			}
		}
	}
	const list: Array<{ nodeId: string; title: string; kind: string; closure: string; flags: string; run: string }> = [];
	for (const n of nodes) {
		const m = parseNodeMeta(n);
		list.push({
			nodeId: n.id,
			title: oneLine(n.label, 80),
			kind: String(m.kind || n.subtype || "loot"),
			closure: String(m.closure_state || n.status || "confirmed"),
			flags: String(m.flag_status || "-"),
			run: String(m.runId || n.subagent_run_id || "root"),
		});
	}
	lines.push("", "## Board facts (newest first)", "| id | kind | closure | flag | run | title |", "|---|---|---|---|---|---|");
	const budgetForFacts = Math.max(10, 110 - lines.length);
	for (const row of list.slice(0, budgetForFacts)) {
		lines.push(`| ${row.nodeId} | ${row.kind} | ${row.closure} | ${row.flags} | ${row.run} | ${row.title.replace(/\|/g, "/")} |`);
	}
	if (list.length > budgetForFacts) lines.push(`- ... ${list.length - budgetForFacts} more facts in INDEX.md`);
	lines.push("", "## Next moves", "- Read board INDEX.md / board_recall(query) before duplicating work.", "");
	return truncateToMaxLines(lines.join("\n"), COMMANDER_STATE_MAX_LINES);
}

/**
 * Mirror one authoritative board fact to `<root>/.secdeck/board/facts/<nodeId>.md`
 * and refresh the compact INDEX.md + commander-state.md. Never throws into a board write.
 */
export function syncBoardFactMirror(workspaceId: string, nodeId: string): { ok: boolean; factPath?: string } {
	try {
		const ws = getWorkspaceById(workspaceId);
		const node = getOpsNodeById(nodeId);
		if (!ws || !node || node.workspace_id !== workspaceId) return { ok: false };
		const meta = parseNodeMeta(node);
		if (meta.fact !== true) return { ok: false };
		const factPath = getBoardFactFilePath(ws.root_dir, node.id);
		writeFileAtomic(factPath, renderBoardFactMarkdown(node, meta));
		const scopeId = node.scope_id || "scope_root";
		const scopedFactPath = getScopedBoardFactFilePath(ws.root_dir, scopeId, node.id);
		writeFileAtomic(scopedFactPath, renderBoardFactMarkdown(node, meta));

		const nodes = factNodes(workspaceId);
		const rev = getWorkspaceBoardRev(workspaceId);
		const cleanIndexLines = [
			`# Shared Board Index — ${ws.slug || ws.name}`,
			`rev: ${rev} | facts: ${nodes.length}`,
			"",
			...nodes.slice(0, 100).map((n) => {
				const m = parseNodeMeta(n);
				const kind = String(m.kind || n.subtype || "loot");
				const closure = String(m.closure_state || n.status || "confirmed");
				const flag = m.flag_status ? ` flag=${m.flag_status}` : "";
				return `- [${n.id}](facts/${path.basename(getBoardFactFilePath(ws.root_dir, n.id))}) \`${kind}\` \`${closure}\`${flag} — **${oneLine(n.label, 80)}**: ${oneLine(n.summary, 180)}`;
			}),
			...(nodes.length > 100 ? [`- ... ${nodes.length - 100} older facts omitted from this compact index`] : []),
			"",
		];
		writeFileAtomic(getBoardIndexPath(ws.root_dir), cleanIndexLines.join("\n"));

		const scopes = scopeNodes(workspaceId);
		for (const scope of scopes) {
			writeFileAtomic(
				getScopedBoardIndexPath(ws.root_dir, scope.id),
				renderScopeIndex(workspaceId, ws.root_dir, scope),
			);
		}

		const commanderPath = getCommanderStatePath(ws.root_dir);
		let writeAutoState = !fs.existsSync(commanderPath);
		if (!writeAutoState) {
			try {
				const existing = fs.readFileSync(commanderPath, "utf8");
				writeAutoState = existing.trim() === "" || existing.startsWith(AUTO_COMMANDER_MARKER);
				if (!writeAutoState && existing.split(/\r?\n/).length > COMMANDER_STATE_MAX_LINES) {
					writeFileAtomic(commanderPath, truncateToMaxLines(existing, COMMANDER_STATE_MAX_LINES));
				}
			} catch {
				writeAutoState = true;
			}
		}
		if (writeAutoState) {
			writeFileAtomic(commanderPath, renderCommanderState(workspaceId, ws.name, nodes, scopes));
		}
		return { ok: true, factPath };
	} catch {
		return { ok: false };
	}
}

export function writeCommanderState(rootDir: string, content: string): string {
	const target = getCommanderStatePath(rootDir);
	writeFileAtomic(target, truncateToMaxLines(content, COMMANDER_STATE_MAX_LINES));
	return target;
}

export function readBoardFactMirror(rootDir: string, nodeId: string): string | null {
	try {
		const p = getBoardFactFilePath(rootDir, nodeId);
		return fs.existsSync(p) ? fs.readFileSync(p, "utf8") : null;
	} catch {
		return null;
	}
}

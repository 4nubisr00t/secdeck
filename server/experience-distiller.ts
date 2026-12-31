import * as fs from "node:fs";
import * as path from "node:path";
import { DATA_DIR, getArsenalPaths } from "./config.js";
import {
	getOpsNodeById,
	getWorkspaceById,
	listCapabilitiesByWorkspace,
	listOpsEdgesByWorkspace,
	listOpsNodesByWorkspace,
} from "./db.js";
import type { NodeDomainPayload } from "./types-canvas.js";

export interface DistilledExperienceDraft {
	suggestedSlug: string;
	suggestedTitle: string;
	targetKind: "skill" | "kb";
	domain: string;
	markdown: string;
	sourceNodeId: string;
	sourceLabel: string;
}

export interface SaveDistilledExperienceResult {
	ok: boolean;
	savedPath: string;
	targetKind: "skill" | "kb";
	slug: string;
}

function slugifySafe(raw: string): string {
	const cleaned = raw
		.toLowerCase()
		.replace(/[^a-z0-9\u4e00-\u9fff_-]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 48);
	return cleaned || `exp-${Date.now().toString(36)}`;
}

function inferDomainFromNode(subtype: string, text: string): string {
	const subLower = (subtype || "").toLowerCase();
	if (/reverse|re_|binary|decompile|unpack/.test(subLower)) return "reverse";
	if (/pwn|exploit|heap|rop/.test(subLower)) return "pwn";
	if (/crypto|cipher/.test(subLower)) return "crypto";
	if (/web|http|api|sqli|xss/.test(subLower)) return "web";

	const lower = text.toLowerCase();
	const scores: Array<[string, number]> = [
		["pwn", (lower.match(/\b(pwn|rop|heap|tcache|glibc|canary|shellcode|overflow|pwndbg|fsop)\b/g) ?? []).length],
		[
			"reverse",
			(lower.match(/\b(ghidra|ida|decompile|reverse|elf|upx|unpack|vm|opcode|oep|asm|keygen|license)\b/g) ?? [])
				.length,
		],
		["crypto", (lower.match(/\b(aes|rsa|xor|cipher|z3|sage|lattice|elliptic|ecc|hash|crc|crypto)\b/g) ?? []).length],
		["web", (lower.match(/\b(sqli|xss|ssrf|idor|jwt|http|cookie|oauth|csrf|ssti|graphql|api|web)\b/g) ?? []).length],
	];
	scores.sort((a, b) => b[1] - a[1]);
	return scores[0][1] > 0 ? scores[0][0] : "general";
}

function parseJsonSafe<T>(raw: string | null | undefined, fallback: T): T {
	if (!raw) return fallback;
	try {
		const parsed = JSON.parse(raw) as T;
		return parsed ?? fallback;
	} catch {
		return fallback;
	}
}

/**
 * Distills a verified OpsGraph node (and its linked Facts / Artifacts / Dead-Ends)
 * into a clean, reusable Markdown Skill or KB experience card draft for human review.
 */
export function distillNodeToExperienceCard(opts: {
	workspaceId: string;
	nodeId: string;
	targetKind?: "skill" | "kb";
	domain?: string;
}): DistilledExperienceDraft {
	const node = getOpsNodeById(opts.nodeId);
	if (!node || node.workspace_id !== opts.workspaceId) {
		throw new Error(`Node not found in workspace: ${opts.nodeId}`);
	}

	const payload = parseJsonSafe<NodeDomainPayload>(node.domain_payload_json, {});
	const allNodes = listOpsNodesByWorkspace(opts.workspaceId);
	const edges = listOpsEdgesByWorkspace(opts.workspaceId);
	const relatedIds = new Set<string>([node.id]);
	for (const e of edges) {
		if (e.source_id === node.id) relatedIds.add(e.target_id);
		if (e.target_id === node.id) relatedIds.add(e.source_id);
	}

	const linkedFacts = listCapabilitiesByWorkspace(opts.workspaceId)
		.filter((c) => c.status === "active" && (!c.source_node_id || relatedIds.has(c.source_node_id)))
		.slice(0, 8);
	const linkedDeadEnds = allNodes
		.filter((n) => relatedIds.has(n.id) && (n.status === "dead_end" || n.status === "false_positive"))
		.slice(0, 6);

	const combinedContext = `${node.label} ${node.subtype} ${node.summary} ${node.body_md}`;
	const domain = (opts.domain || inferDomainFromNode(node.subtype, combinedContext)).trim().toLowerCase();
	const targetKind: "skill" | "kb" = opts.targetKind === "kb" ? "kb" : "skill";
	const suggestedSlug = slugifySafe(`${domain}-${node.label}`);
	const suggestedTitle = node.label.trim();
	const ws = getWorkspaceById(opts.workspaceId);

	const frontmatter = [
		"---",
		`name: ${suggestedSlug}`,
		`title: "${suggestedTitle.replace(/"/g, "'")}"`,
		`category: ${domain}`,
		`tags: [${domain}, distilled, field-verified]`,
		`description: "${(node.summary || suggestedTitle).replace(/[\r\n"]+/g, " ").slice(0, 140)}"`,
		`distilled_from: "${ws?.slug || opts.workspaceId}/${node.id}"`,
		`created_at: "${new Date().toISOString()}"`,
		"---",
	].join("\n");

	const sections: string[] = [
		frontmatter,
		"",
		`# ${suggestedTitle}`,
		"",
		"## 触发特征与适用场景",
		`- 领域分类：\`${domain}\` / 节点类型：\`${node.node_type}${node.subtype ? `/${node.subtype}` : ""}\``,
		`- 摘要特征：${node.summary || "（请补充可复用特征与识别指纹）"}`,
	];

	if (payload.address || payload.original_name || payload.semantic_name) {
		sections.push(
			`- 关键符号/地址：${[payload.semantic_name, payload.original_name, payload.address].filter(Boolean).join(" / ")}`,
		);
	}

	sections.push("", "## 核心方法与分析结论");
	if (node.body_md?.trim()) {
		sections.push(node.body_md.trim());
	} else {
		sections.push(node.summary || "（请补充核心原理与验证步骤）");
	}

	const templateBlocks: string[] = [];
	if (payload.repro_cmd?.trim()) {
		templateBlocks.push(`### 复现 / 验证命令\n\`\`\`bash\n${payload.repro_cmd.trim()}\n\`\`\``);
	}
	if (payload.cleaned_code?.trim()) {
		templateBlocks.push(`### 核心还原逻辑\n\`\`\`\n${payload.cleaned_code.trim().slice(0, 1800)}\n\`\`\``);
	}
	if (linkedFacts.length > 0) {
		templateBlocks.push(
			"### 关联已证实原语（Facts）\n" +
				linkedFacts
					.map((f) => `- [${f.kind}] **${f.object}**: \`${f.value_summary || f.verb}\`${f.evidence ? ` (ref: \`${f.evidence}\`)` : ""}`)
					.join("\n"),
		);
	}
	if (templateBlocks.length > 0) {
		sections.push("", "## 关键命令、模板与证据", ...templateBlocks);
	}

	if (linkedDeadEnds.length > 0) {
		sections.push(
			"",
			"## 避坑与已证伪方向（Dead-Ends）",
			...linkedDeadEnds.map((d) => `- **${d.label}**：${d.summary || "已证伪，勿重复尝试"}`),
		);
	}

	return {
		suggestedSlug,
		suggestedTitle,
		targetKind,
		domain,
		markdown: `${sections.join("\n").trim()}\n`,
		sourceNodeId: node.id,
		sourceLabel: node.label,
	};
}

/**
 * Persists a human-reviewed distilled experience card into the local Skill or KB directory.
 * Always writes into an isolated `distilled/` subdirectory (never overwrites built-in files).
 */
export function saveDistilledExperienceCard(opts: {
	slug: string;
	targetKind: "skill" | "kb";
	domain?: string;
	markdown: string;
	baseDirOverride?: string;
}): SaveDistilledExperienceResult {
	const safeSlug = slugifySafe(opts.slug);
	const safeDomain = slugifySafe(opts.domain || "general");
	const content = String(opts.markdown || "").trim();
	if (!content) {
		throw new Error("markdown content cannot be empty");
	}

	const arsenal = getArsenalPaths();
	const targetKind: "skill" | "kb" = opts.targetKind === "kb" ? "kb" : "skill";

	let targetRoot: string;
	if (opts.baseDirOverride) {
		targetRoot = path.resolve(opts.baseDirOverride);
	} else if (targetKind === "skill") {
		targetRoot = fs.existsSync(arsenal.skillsDir)
			? path.join(arsenal.skillsDir, "distilled", safeDomain)
			: path.join(DATA_DIR, "skills", "distilled", safeDomain);
	} else {
		targetRoot = fs.existsSync(arsenal.kbDir)
			? path.join(arsenal.kbDir, "distilled", safeDomain)
			: path.join(DATA_DIR, "kb", "distilled", safeDomain);
	}

	fs.mkdirSync(targetRoot, { recursive: true });
	const savedPath = path.join(targetRoot, `${safeSlug}.md`);
	fs.writeFileSync(savedPath, `${content}\n`, "utf8");

	return {
		ok: true,
		savedPath,
		targetKind,
		slug: safeSlug,
	};
}

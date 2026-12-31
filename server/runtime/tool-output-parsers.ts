import * as crypto from "node:crypto";
import {
	upsertFrontierCell,
	upsertOpsNode,
} from "../db.js";

export interface ParsedChecksecResult {
	target: string;
	arch?: string;
	relro?: string;
	canary?: string;
	nx?: string;
	pie?: string;
	rpath?: string;
	runpath?: string;
	fortify?: string;
}

export interface ParsedNmapService {
	host: string;
	port: number;
	protocol: string;
	service: string;
	version: string;
}

export interface ParsedHttpxEndpoint {
	url: string;
	statusCode?: number;
	title?: string;
	tech?: string[];
}

export interface ParsedNucleiFinding {
	templateId: string;
	protocol: string;
	severity: string;
	target: string;
	matcherName?: string;
	extracted?: string[];
}

export interface AutoIngestSummary {
	parser: "checksec" | "nmap" | "httpx" | "nuclei" | "none";
	nodesUpserted: number;
	frontierUpserted: number;
	nodeIds: string[];
}

function deterministicNodeId(prefix: string, workspaceId: string, key: string): string {
	return `${prefix}_${crypto.createHash("sha1").update(`${workspaceId}:${key}`).digest("hex").slice(0, 12)}`;
}

function stripAnsi(raw: string): string {
	return raw.replace(/\x1b\[[0-9;]*[a-zA-Z]/g, "");
}

export function parseChecksecOutput(raw: string): ParsedChecksecResult | null {
	const clean = stripAnsi(raw);
	if (!/\b(?:RELRO|Stack|Canary|NX|PIE)\b/i.test(clean)) return null;

	const res: ParsedChecksecResult = { target: "binary" };
	const fileMatch = clean.match(/(?:File|Binary|\[\*\]\s+['"]?)([^\r\n'"]+)/i);
	if (fileMatch) res.target = fileMatch[1].trim().replace(/^['"]|['"]$/g, "");

	const archMatch = clean.match(/Arch:\s*([^\r\n]+)/i);
	if (archMatch) res.arch = archMatch[1].trim();

	const relroMatch = clean.match(/RELRO:\s*([^\r\n]+)/i);
	if (relroMatch) res.relro = relroMatch[1].trim();

	const canaryMatch = clean.match(/(?:Stack|Canary):\s*([^\r\n]+)/i);
	if (canaryMatch) res.canary = canaryMatch[1].trim();

	const nxMatch = clean.match(/NX:\s*([^\r\n]+)/i);
	if (nxMatch) res.nx = nxMatch[1].trim();

	const pieMatch = clean.match(/PIE:\s*([^\r\n]+)/i);
	if (pieMatch) res.pie = pieMatch[1].trim();

	const rpathMatch = clean.match(/RPATH:\s*([^\r\n]+)/i);
	if (rpathMatch) res.rpath = rpathMatch[1].trim();

	const runpathMatch = clean.match(/RUNPATH:\s*([^\r\n]+)/i);
	if (runpathMatch) res.runpath = runpathMatch[1].trim();

	const fortifyMatch = clean.match(/FORTIFY:\s*([^\r\n]+)/i);
	if (fortifyMatch) res.fortify = fortifyMatch[1].trim();

	const foundFields = [res.arch, res.relro, res.canary, res.nx, res.pie].filter(Boolean).length;
	return foundFields >= 2 ? res : null;
}

export function parseNmapOutput(raw: string): ParsedNmapService[] {
	const clean = stripAnsi(raw);
	const lines = clean.split(/\r?\n/);
	let currentHost = "target";
	const services: ParsedNmapService[] = [];

	for (const line of lines) {
		const hostMatch = line.match(/^Nmap scan report for\s+(.+)$/i);
		if (hostMatch) {
			const parenIp = hostMatch[1].match(/\(([^)]+)\)/);
			currentHost = (parenIp ? parenIp[1] : hostMatch[1]).trim();
			continue;
		}
		const portMatch = line.match(/^(\d{1,5})\/(tcp|udp)\s+open(?:\|filtered)?\s+([^\s]+)(?:\s+(.*))?$/i);
		if (portMatch) {
			services.push({
				host: currentHost,
				port: Number(portMatch[1]),
				protocol: portMatch[2].toLowerCase(),
				service: portMatch[3].trim(),
				version: (portMatch[4] || "").trim(),
			});
		}
	}
	return services;
}

export function parseHttpxOutput(raw: string): ParsedHttpxEndpoint[] {
	const clean = stripAnsi(raw);
	const endpoints: ParsedHttpxEndpoint[] = [];
	const seen = new Set<string>();

	for (const rawLine of clean.split(/\r?\n/)) {
		const line = rawLine.trim();
		if (!line) continue;
		if (line.startsWith("{") && line.endsWith("}")) {
			try {
				const obj = JSON.parse(line) as {
					url?: string;
					status_code?: number;
					statusCode?: number;
					title?: string;
					tech?: string[];
				};
				if (obj.url && !seen.has(obj.url)) {
					seen.add(obj.url);
					endpoints.push({
						url: obj.url,
						statusCode: obj.status_code ?? obj.statusCode,
						title: obj.title,
						tech: Array.isArray(obj.tech) ? obj.tech : undefined,
					});
				}
				continue;
			} catch {
				/* fall through to plain text */
			}
		}
		const m = line.match(/^(https?:\/\/[^\s]+)(?:\s+\[(\d{3})\])?(?:\s+\[([^\]]*)\])?(?:\s+\[([^\]]*)\])?/i);
		if (m && !seen.has(m[1])) {
			seen.add(m[1]);
			endpoints.push({
				url: m[1],
				statusCode: m[2] ? Number(m[2]) : undefined,
				title: m[3]?.trim() || undefined,
				tech: m[4] ? m[4].split(",").map((s) => s.trim()).filter(Boolean) : undefined,
			});
		}
	}
	return endpoints;
}

export function parseNucleiOutput(raw: string): ParsedNucleiFinding[] {
	const clean = stripAnsi(raw);
	const findings: ParsedNucleiFinding[] = [];

	for (const rawLine of clean.split(/\r?\n/)) {
		const line = rawLine.trim();
		if (!line) continue;
		if (line.startsWith("{") && line.endsWith("}")) {
			try {
				const obj = JSON.parse(line) as {
					"template-id"?: string;
					templateID?: string;
					type?: string;
					"matched-at"?: string;
					host?: string;
					info?: { severity?: string };
					"matcher-name"?: string;
					"extracted-results"?: string[];
				};
				const templateId = obj["template-id"] || obj.templateID;
				const target = obj["matched-at"] || obj.host;
				if (templateId && target) {
					findings.push({
						templateId,
						protocol: obj.type || "http",
						severity: String(obj.info?.severity || "info").toLowerCase(),
						target,
						matcherName: obj["matcher-name"],
						extracted: obj["extracted-results"],
					});
				}
				continue;
			} catch {
				/* fall through to plain line parser */
			}
		}
		// Plain nuclei format: [template-id] [http] [high] https://target/path [extra]
		const m = line.match(
			/^\[([a-zA-Z0-9._:-]+)\]\s+\[([a-zA-Z0-9_-]+)\]\s+\[(critical|high|medium|low|info)\]\s+([^\s]+)(?:\s+\[([^\]]+)\])?/i,
		);
		if (m) {
			findings.push({
				templateId: m[1],
				protocol: m[2].toLowerCase(),
				severity: m[3].toLowerCase(),
				target: m[4],
				extracted: m[5] ? [m[5]] : undefined,
			});
		}
	}
	return findings;
}

/**
 * Deterministically parse raw security tool CLI output (`checksec`, `nmap`, `httpx`, `nuclei`)
 * and ingest structured nodes + coverage frontier entries directly into SQLite without
 * relying on LLM tool-calling compliance.
 */
export function autoIngestSecurityToolOutput(opts: {
	workspaceId: string;
	sessionId?: string | null;
	toolHint?: string;
	command?: string;
	stdout: string;
}): AutoIngestSummary {
	const hint = `${opts.toolHint || ""} ${opts.command || ""}`.toLowerCase();
	const stdout = opts.stdout || "";
	const stampSession = opts.sessionId ?? undefined;
	const nodeIds: string[] = [];
	let frontierUpserted = 0;

	// 1. Checksec
	if (hint.includes("checksec") || (!opts.toolHint && /RELRO:/.test(stdout) && /PIE:/.test(stdout))) {
		const parsed = parseChecksecOutput(stdout);
		if (parsed) {
			const id = deterministicNodeId("checksec", opts.workspaceId, parsed.target);
			upsertOpsNode({
				id,
				workspace_id: opts.workspaceId,
				session_id: stampSession,
				node_type: "analysis",
				subtype: "binary-mitigations",
				label: `Protection Matrix: ${parsed.target}`,
				status: "completed",
				summary: [
					parsed.arch ? `Arch=${parsed.arch}` : "",
					parsed.relro ? `RELRO=${parsed.relro}` : "",
					parsed.canary ? `Canary=${parsed.canary}` : "",
					parsed.nx ? `NX=${parsed.nx}` : "",
					parsed.pie ? `PIE=${parsed.pie}` : "",
				]
					.filter(Boolean)
					.join(" | "),
				body_md: "```text\n" + stripAnsi(stdout).trim().slice(0, 3000) + "\n```",
				domain_payload_json: JSON.stringify({
					extracted_data: parsed,
					repro_cmd: opts.command || `checksec --file=${parsed.target}`,
				}),
			});
			nodeIds.push(id);
			return { parser: "checksec", nodesUpserted: 1, frontierUpserted: 0, nodeIds };
		}
	}

	// 2. Nuclei
	if (hint.includes("nuclei") || /^\[[a-zA-Z0-9._:-]+\]\s+\[[a-zA-Z0-9_-]+\]\s+\[(?:critical|high|medium|low|info)\]/m.test(stripAnsi(stdout))) {
		const findings = parseNucleiOutput(stdout);
		if (findings.length > 0) {
			for (const f of findings.slice(0, 40)) {
				const id = deterministicNodeId("nuclei", opts.workspaceId, `${f.templateId}:${f.target}`);
				upsertOpsNode({
					id,
					workspace_id: opts.workspaceId,
					session_id: stampSession,
					node_type: "finding",
					subtype: f.protocol,
					label: `[${f.templateId}] ${f.target}`,
					status: "hypothesis",
					severity: f.severity,
					summary: `Nuclei matched ${f.templateId} (${f.severity}) on ${f.target}`,
					domain_payload_json: JSON.stringify({
						repro_cmd: opts.command || `nuclei -t ${f.templateId} -u ${f.target}`,
						extracted_data: f,
					}),
				});
				nodeIds.push(id);
				upsertFrontierCell({
					workspace_id: opts.workspaceId,
					surface: f.target,
					risk_area: f.templateId,
					vector: f.protocol,
					state: "untested",
					linked_node_id: id,
					notes: `Auto-ingested nuclei signal (${f.severity}); awaiting independent verification.`,
				});
				frontierUpserted += 1;
			}
			return { parser: "nuclei", nodesUpserted: nodeIds.length, frontierUpserted, nodeIds };
		}
	}

	// 3. Nmap
	if (hint.includes("nmap") || /\d+\/(?:tcp|udp)\s+open/i.test(stripAnsi(stdout))) {
		const services = parseNmapOutput(stdout);
		if (services.length > 0) {
			for (const svc of services.slice(0, 60)) {
				const surface = `${svc.host}:${svc.port}/${svc.protocol}`;
				const id = deterministicNodeId("asset", opts.workspaceId, surface);
				upsertOpsNode({
					id,
					workspace_id: opts.workspaceId,
					session_id: stampSession,
					node_type: "asset",
					subtype: svc.service,
					label: `${surface} (${svc.service})`,
					status: "discovered",
					summary: svc.version ? `${svc.service} ${svc.version}` : svc.service,
					domain_payload_json: JSON.stringify({
						extracted_data: svc,
						repro_cmd: opts.command || `nmap -sV -p ${svc.port} ${svc.host}`,
					}),
				});
				nodeIds.push(id);
				upsertFrontierCell({
					workspace_id: opts.workspaceId,
					surface,
					risk_area: svc.service,
					vector: svc.protocol,
					state: "untested",
					linked_node_id: id,
					notes: svc.version || "Auto-ingested open service from nmap.",
				});
				frontierUpserted += 1;
			}
			return { parser: "nmap", nodesUpserted: nodeIds.length, frontierUpserted, nodeIds };
		}
	}

	// 4. Httpx
	if (hint.includes("httpx")) {
		const endpoints = parseHttpxOutput(stdout);
		if (endpoints.length > 0) {
			for (const ep of endpoints.slice(0, 60)) {
				const id = deterministicNodeId("asset", opts.workspaceId, ep.url);
				upsertOpsNode({
					id,
					workspace_id: opts.workspaceId,
					session_id: stampSession,
					node_type: "asset",
					subtype: "http",
					label: ep.url,
					status: "discovered",
					summary: [
						ep.statusCode ? `HTTP ${ep.statusCode}` : "",
						ep.title || "",
						ep.tech?.length ? ep.tech.join(", ") : "",
					]
						.filter(Boolean)
						.join(" | "),
					domain_payload_json: JSON.stringify({ extracted_data: ep }),
				});
				nodeIds.push(id);
				upsertFrontierCell({
					workspace_id: opts.workspaceId,
					surface: ep.url,
					risk_area: "web-surface",
					vector: "http",
					state: "untested",
					linked_node_id: id,
					notes: ep.title || "Auto-ingested live HTTP endpoint.",
				});
				frontierUpserted += 1;
			}
			return { parser: "httpx", nodesUpserted: nodeIds.length, frontierUpserted, nodeIds };
		}
	}

	return { parser: "none", nodesUpserted: 0, frontierUpserted: 0, nodeIds: [] };
}

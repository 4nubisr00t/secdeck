import { useEffect, useState, type FormEvent } from "react";
import { api } from "../../api";
import { useWorkbenchStore } from "../../stores/useWorkbenchStore";
import type { OpsGraphSnapshot, OpsNodeType } from "../../types";

interface OpsScopeManagerProps {
	workspaceId: string;
	graph: OpsGraphSnapshot;
	onSelectNode: (nodeId: string) => void;
}

function splitLines(text: string): string[] {
	return text
		.split(/[\n,]+/)
		.map((s) => s.trim())
		.filter(Boolean);
}

function mergeUniqueLines(existingText: string, incoming: string[]): string {
	const merged = Array.from(new Set([...splitLines(existingText), ...incoming.map((x) => x.trim()).filter(Boolean)]));
	return merged.join("\n");
}

function parseScopeDraftInput(raw: string): {
	allowedDomains: string[];
	allowedIPs: string[];
	seedTargets: string[];
	blockedTargets: string[];
	notes?: string;
} {
	const trimmed = raw.trim();
	const fenced = trimmed.match(/```json\s*([\s\S]*?)```/i);
	const jsonCandidate = fenced ? fenced[1].trim() : trimmed;
	try {
		const obj = JSON.parse(jsonCandidate) as Record<string, unknown>;
		if (obj && typeof obj === "object" && !Array.isArray(obj)) {
			const toList = (v: unknown) =>
				Array.isArray(v) ? v.map((x) => String(x).trim()).filter(Boolean) : [];
			return {
				allowedDomains: toList(obj.allowedDomains),
				allowedIPs: toList(obj.allowedIPs),
				seedTargets: toList(obj.seedTargets),
				blockedTargets: toList(obj.blockedTargets),
				notes: typeof obj.notes === "string" ? obj.notes.trim() : undefined,
			};
		}
	} catch {
		/* fallback to plain-text extraction */
	}

	const seedTargets = new Set<string>();
	const allowedDomains = new Set<string>();
	const allowedIPs = new Set<string>();

	const urlRe = /\bhttps?:\/\/[^\s"'<>]+/gi;
	let m: RegExpExecArray | null;
	while ((m = urlRe.exec(trimmed)) !== null) {
		seedTargets.add(m[0]);
		try {
			const host = new URL(m[0]).hostname.toLowerCase();
			if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)) allowedIPs.add(host);
			else if (host) allowedDomains.add(host);
		} catch {
			/* ignore */
		}
	}

	const ipRe = /\b(?:\d{1,3}\.){3}\d{1,3}(?:\/\d{1,2})?\b/g;
	while ((m = ipRe.exec(trimmed)) !== null) {
		allowedIPs.add(m[0]);
	}

	const domainRe = /\b(?:\*\.)?[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9-]{1,63})+\b/g;
	while ((m = domainRe.exec(trimmed)) !== null) {
		const d = m[0].toLowerCase();
		if (/^\d+(?:\.\d+)+$/.test(d)) continue;
		if (/\.(json|md|txt|js|ts|py|go|java|php|yaml|yml|xml|html|css|png|jpg|pdf|zip)$/.test(d)) continue;
		allowedDomains.add(d);
	}

	return {
		allowedDomains: Array.from(allowedDomains),
		allowedIPs: Array.from(allowedIPs),
		seedTargets: Array.from(seedTargets),
		blockedTargets: [],
	};
}

export function OpsScopeManager({ workspaceId, graph, onSelectNode }: OpsScopeManagerProps) {
	const setOpsGraph = useWorkbenchStore((s) => s.setOpsGraph);
	const setOpsViewMode = useWorkbenchStore((s) => s.setOpsViewMode);
	const queueComposerDraft = useWorkbenchStore((s) => s.queueComposerDraft);
	const showToast = useWorkbenchStore((s) => s.showToast);

	const [enabled, setEnabled] = useState(graph.scope.enabled);
	const [strictMode, setStrictMode] = useState(graph.scope.strictMode);
	const [domainsText, setDomainsText] = useState(graph.scope.allowedDomains.join("\n"));
	const [ipsText, setIpsText] = useState(graph.scope.allowedIPs.join("\n"));
	const [seedsText, setSeedsText] = useState(graph.scope.seedTargets.join("\n"));
	const [blockedText, setBlockedText] = useState(graph.scope.blockedTargets.join("\n"));
	const [notes, setNotes] = useState(graph.scope.notes);
	const [savingScope, setSavingScope] = useState(false);

	// AI Keyword Scope Discovery & Draft Import (Human-in-the-loop)
	const [discoverKeyword, setDiscoverKeyword] = useState("");
	const [draftImportOpen, setDraftImportOpen] = useState(false);
	const [draftImportText, setDraftImportText] = useState("");

	// Quick node add form
	const [addType, setAddType] = useState<OpsNodeType>("asset");
	const [addSubtype, setAddSubtype] = useState("webapp");
	const [addLabel, setAddLabel] = useState("");
	const [addSummary, setAddSummary] = useState("");

	// Ledger filter
	const [ledgerFilter, setLedgerFilter] = useState<"all" | "asset" | "finding" | "report">("all");

	useEffect(() => {
		setEnabled(graph.scope.enabled);
		setStrictMode(graph.scope.strictMode);
		setDomainsText(graph.scope.allowedDomains.join("\n"));
		setIpsText(graph.scope.allowedIPs.join("\n"));
		setSeedsText(graph.scope.seedTargets.join("\n"));
		setBlockedText(graph.scope.blockedTargets.join("\n"));
		setNotes(graph.scope.notes);
	}, [graph.scope]);

	function handleRequestAiScopeDraft(e: FormEvent) {
		e.preventDefault();
		const kw = discoverKeyword.trim();
		if (!kw) return;
		const prompt = [
			`请围绕授权目标关键词「${kw}」开展只读资产范围梳理，并为我拟定一份待人工确认的 scope.json 草案：`,
			"1. 先检索工作区本地文档、知识库（kb_search）、已挂载源码配置（source_grep）以及可用的只读情报线索，整理与该目标直接相关的域名、子域通配规则、IP/网段与起始入口 URL。",
			"2. 严格遵守只读边界：不要直接修改 scope.json，也不要对未确认资产发起主动扫描。",
			"3. 最后请输出一个标准 ```json 代码块，包含 allowedDomains、allowedIPs、seedTargets、blockedTargets、notes 字段，方便我审核后一键导入范围表单。",
		].join("\n");
		queueComposerDraft(prompt);
		setDraftImportOpen(true);
		showToast("已将「AI 范围拟定指令」填入对话输入框，发送后可将返回的 JSON 粘贴到下方一键导入");
	}

	function handleApplyDraftImport() {
		if (!draftImportText.trim()) return;
		const parsed = parseScopeDraftInput(draftImportText);
		const total =
			parsed.allowedDomains.length +
			parsed.allowedIPs.length +
			parsed.seedTargets.length +
			parsed.blockedTargets.length;
		if (total === 0) {
			showToast("未能从文本中识别出域名、IP 或 URL，请检查格式");
			return;
		}
		if (parsed.allowedDomains.length > 0) setDomainsText((prev) => mergeUniqueLines(prev, parsed.allowedDomains));
		if (parsed.allowedIPs.length > 0) setIpsText((prev) => mergeUniqueLines(prev, parsed.allowedIPs));
		if (parsed.seedTargets.length > 0) setSeedsText((prev) => mergeUniqueLines(prev, parsed.seedTargets));
		if (parsed.blockedTargets.length > 0) setBlockedText((prev) => mergeUniqueLines(prev, parsed.blockedTargets));
		if (parsed.notes && !notes.trim()) setNotes(parsed.notes);
		setDraftImportText("");
		setDraftImportOpen(false);
		showToast(`已填入 ${total} 条候选范围项，请人工核对后点击「保存范围并生成图谱」生效`);
	}

	async function handleSaveScope(e: FormEvent) {
		e.preventDefault();
		setSavingScope(true);
		try {
			const res = await api.saveOpsScope(workspaceId, {
				enabled,
				strictMode,
				allowedDomains: splitLines(domainsText),
				allowedIPs: splitLines(ipsText),
				seedTargets: splitLines(seedsText),
				blockedTargets: splitLines(blockedText),
				notes,
			});
			setOpsGraph(res.graph);
			showToast("授权范围已同步至 scope.json 与作战图谱");
		} catch (err) {
			showToast(`保存失败：${err instanceof Error ? err.message : String(err)}`);
		} finally {
			setSavingScope(false);
		}
	}

	async function handleQuickAddNode(e: FormEvent) {
		e.preventDefault();
		if (!addLabel.trim()) return;
		try {
			const statusByType: Record<string, string> = {
				asset: "unscanned",
				intent: "pending",
				step: "in_progress",
				finding: "hypothesis",
				report: "covered",
			};
			const res = await api.upsertOpsNode(workspaceId, {
				node_type: addType,
				subtype: addSubtype.trim() || addType,
				label: addLabel.trim(),
				status: statusByType[addType] || "pending",
				priority: addType === "intent" ? "high" : null,
				severity: addType === "finding" ? "medium" : null,
				summary: addSummary.trim(),
			});
			setOpsGraph(res.graph);
			setAddLabel("");
			setAddSummary("");
			showToast("节点已写入作战图谱");
		} catch (err) {
			showToast(`添加失败：${err instanceof Error ? err.message : String(err)}`);
		}
	}

	const ledgerItems = graph.nodes.filter((n) => {
		if (n.node_type === "scope") return false;
		if (ledgerFilter === "all") return true;
		return n.node_type === ledgerFilter;
	});

	return (
		<div className="ops-manage-grid">
			<form className="inspector-card" onSubmit={handleRequestAiScopeDraft} style={{ gap: "8px" }}>
				<div className="section-header">
					<span>AI 关键词辅助拟定范围（人工审核后落盘 scope.json）</span>
					<button
						type="button"
						className={`btn-xs${draftImportOpen ? " active" : ""}`}
						onClick={() => setDraftImportOpen((v) => !v)}
					>
						{draftImportOpen ? "收起导入框" : "导入 JSON / 文本草案"}
					</button>
				</div>
				<div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
					<input
						id="opsDiscoverKeywordInput"
						className="input-control"
						style={{ flex: 1, minWidth: "220px" }}
						value={discoverKeyword}
						onChange={(e) => setDiscoverKeyword(e.target.value)}
						placeholder="输入目标关键词、项目名或根域名（如：acme.lab / 某测试系统）..."
					/>
					<button
						type="submit"
						id="btnOpsAiScopeDraft"
						className="btn-primary"
						disabled={!discoverKeyword.trim()}
					>
						AI 搜集并拟定范围草案
					</button>
				</div>
				{draftImportOpen && (
					<div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
						<textarea
							id="opsDraftImportTextarea"
							className="code-editor"
							style={{ minHeight: "84px" }}
							value={draftImportText}
							onChange={(e) => setDraftImportText(e.target.value)}
							placeholder="粘贴 AI 返回的 scope JSON 代码块，或直接粘贴含 URL / 域名 / IP 的纯文本清单..."
						/>
						<div style={{ display: "flex", justifyContent: "flex-end", gap: "6px" }}>
							<button
								type="button"
								id="btnApplyScopeDraftImport"
								className="btn-secondary"
								disabled={!draftImportText.trim()}
								onClick={handleApplyDraftImport}
							>
								解析并填入下方范围表单
							</button>
						</div>
					</div>
				)}
			</form>

			<form className="inspector-card" onSubmit={handleSaveScope}>
				<div className="section-header">
					<span>人工划定测试范围 (双向同步 scope.json 与网关拦截)</span>
					<div style={{ display: "flex", gap: "10px", alignItems: "center" }}>
						<label className="mono-sm" style={{ display: "flex", alignItems: "center", gap: "4px" }}>
							<input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
							启用范围校验
						</label>
						<label className="mono-sm" style={{ display: "flex", alignItems: "center", gap: "4px" }}>
							<input type="checkbox" checked={strictMode} onChange={(e) => setStrictMode(e.target.checked)} />
							严格拦截越界目标
						</label>
					</div>
				</div>

				<div className="ops-scope-fields">
					<label className="form-field">
						<span>起始种子目标（URL / 主机 / 入口，每行或逗号分隔，自动生成种子资产节点）</span>
						<textarea
							id="opsSeedTargetsInput"
							className="code-editor"
							style={{ minHeight: "64px" }}
							value={seedsText}
							onChange={(e) => setSeedsText(e.target.value)}
							placeholder="例如：http://10.10.0.12:8080"
						/>
					</label>

					<label className="form-field">
						<span>允许域名（支持 *.target.lab 通配）</span>
						<textarea
							id="opsAllowedDomainsInput"
							className="code-editor"
							style={{ minHeight: "64px" }}
							value={domainsText}
							onChange={(e) => setDomainsText(e.target.value)}
						/>
					</label>

					<label className="form-field">
						<span>允许 IP / CIDR 网段</span>
						<textarea
							id="opsAllowedIpsInput"
							className="code-editor"
							style={{ minHeight: "64px" }}
							value={ipsText}
							onChange={(e) => setIpsText(e.target.value)}
						/>
					</label>

					<label className="form-field">
						<span>排除黑名单（禁止触碰的主机/网段）</span>
						<textarea
							id="opsBlockedTargetsInput"
							className="code-editor"
							style={{ minHeight: "64px" }}
							value={blockedText}
							onChange={(e) => setBlockedText(e.target.value)}
						/>
					</label>
				</div>

				<label className="form-field">
					<span>作战目标备注</span>
					<input
						id="opsScopeNotesInput"
						className="input-control"
						value={notes}
						onChange={(e) => setNotes(e.target.value)}
						placeholder="补充授权边界、测试时间窗口或测试账号说明..."
					/>
				</label>

				<div style={{ display: "flex", justifyContent: "flex-end", gap: "8px" }}>
					<button type="submit" id="btnSaveOpsScope" className="btn-primary" disabled={savingScope}>
						{savingScope ? "保存中..." : "保存范围并生成图谱"}
					</button>
				</div>
			</form>

			<form className="inspector-card" onSubmit={handleQuickAddNode}>
				<div className="section-header">
					<span>手动追加图谱节点（资产 / 攻击意图 / 阶段报告）</span>
				</div>
				<div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
					<select
						id="opsQuickTypeSelect"
						className="select-control"
						style={{ width: "120px" }}
						value={addType}
						onChange={(e) => setAddType(e.target.value as OpsNodeType)}
					>
						<option value="asset">目标资产</option>
						<option value="intent">待测意图</option>
						<option value="finding">疑似漏洞</option>
						<option value="report">阶段报告</option>
					</select>
					<input
						id="opsQuickSubtypeInput"
						className="input-control"
						style={{ width: "120px" }}
						value={addSubtype}
						onChange={(e) => setAddSubtype(e.target.value)}
						placeholder="子类型"
					/>
					<input
						id="opsQuickLabelInput"
						className="input-control"
						style={{ flex: 1, minWidth: "180px" }}
						value={addLabel}
						onChange={(e) => setAddLabel(e.target.value)}
						placeholder="标题（如：10.10.0.12:8080 或 鉴权绕过排查）"
					/>
					<button type="submit" id="btnOpsQuickAdd" className="btn-secondary" disabled={!addLabel.trim()}>
						添加节点
					</button>
				</div>
				<input
					id="opsQuickSummaryInput"
					className="input-control"
					value={addSummary}
					onChange={(e) => setAddSummary(e.target.value)}
					placeholder="可选摘要说明..."
				/>
			</form>

			<div className="inspector-card">
				<div className="section-header">
					<span>结构化节点台账（{ledgerItems.length} 条，点击查看详情）</span>
					<div style={{ display: "flex", gap: "4px" }}>
						{(
							[
								["all", "全部"],
								["asset", "资产"],
								["finding", "漏洞"],
								["report", "阶段报告"],
							] as const
						).map(([key, text]) => (
							<button
								key={key}
								type="button"
								className={`btn-xs${ledgerFilter === key ? " toggle-pill on" : ""}`}
								onClick={() => setLedgerFilter(key)}
							>
								{text}
							</button>
						))}
					</div>
				</div>

				{ledgerItems.length === 0 ? (
					<span className="mono-sm">暂无节点记录。设定种子目标或下发侦察任务后，AI 会自动填充此图谱。</span>
				) : (
					<div className="ops-ledger-list">
						{ledgerItems.map((item) => (
							<button
								key={item.id}
								type="button"
								className="ops-ledger-row"
								onClick={() => {
									onSelectNode(item.id);
									setOpsViewMode("all");
								}}
							>
								<span className="badge">{item.node_type}</span>
								<strong style={{ flex: 1, textAlign: "left" }}>{item.label}</strong>
								<span className="mono-sm">{item.status}</span>
							</button>
						))}
					</div>
				)}
			</div>
		</div>
	);
}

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

export function OpsScopeManager({ workspaceId, graph, onSelectNode }: OpsScopeManagerProps) {
	const setOpsGraph = useWorkbenchStore((s) => s.setOpsGraph);
	const setOpsViewMode = useWorkbenchStore((s) => s.setOpsViewMode);
	const showToast = useWorkbenchStore((s) => s.showToast);

	const [enabled, setEnabled] = useState(graph.scope.enabled);
	const [strictMode, setStrictMode] = useState(graph.scope.strictMode);
	const [domainsText, setDomainsText] = useState(graph.scope.allowedDomains.join("\n"));
	const [ipsText, setIpsText] = useState(graph.scope.allowedIPs.join("\n"));
	const [seedsText, setSeedsText] = useState(graph.scope.seedTargets.join("\n"));
	const [blockedText, setBlockedText] = useState(graph.scope.blockedTargets.join("\n"));
	const [notes, setNotes] = useState(graph.scope.notes);
	const [savingScope, setSavingScope] = useState(false);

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
				priority: addType === "intent" ? "P1" : null,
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

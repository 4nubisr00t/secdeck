import {
	Activity,
	ArrowRight,
	Ban,
	Binary,
	BookBookmark,
	ChevronDown,
	ChevronRight,
	CircleCheck,
	CircleDot,
	Clock,
	Cpu,
	Crosshair,
	Database,
	ExternalLink,
	Globe,
	KeyRound,
	ListFilter,
	PackageOpen,
	Pin,
	PinOff,
	Plus,
	PowerOff,
	RotateCcw,
	SkipForward,
	Ticket,
	Trash,
	TriangleExclamationPoint,
	X,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { useMemo, useState } from "react";
import { api } from "../../api";
import { useWorkbenchStore } from "../../stores/useWorkbenchStore";
import type {
	CapabilityItem,
	CapabilityKind,
	CoverageFrontierCell,
	FrontierState,
} from "../../types";

type DrawerTab = "capabilities" | "frontier";
type FrontierFilter = "all" | "open" | "vulnerable" | "waived";

const CAPABILITY_KINDS: CapabilityKind[] = [
	"credential",
	"session",
	"key",
	"offset",
	"primitive",
	"endpoint",
	"symbol",
	"other",
];

const KIND_LABELS: Record<CapabilityKind, string> = {
	credential: "credential · 凭据",
	session: "session · 会话",
	key: "key · 密钥",
	offset: "offset · 偏移",
	primitive: "primitive · 原语",
	endpoint: "endpoint · 端点",
	symbol: "symbol · 符号",
	other: "other · 其他",
};

const KIND_CLASS: Record<CapabilityKind, string> = {
	credential: "kind-cred",
	session: "kind-fact",
	key: "kind-cred",
	offset: "kind-fact",
	primitive: "kind-capability",
	endpoint: "kind-capability",
	symbol: "kind-fact",
	other: "kind-misc",
};

const KIND_ICONS: Record<CapabilityKind, LucideIcon> = {
	credential: KeyRound,
	session: Ticket,
	key: KeyRound,
	offset: Crosshair,
	primitive: Cpu,
	endpoint: Globe,
	symbol: Binary,
	other: PackageOpen,
};

const FRONTIER_STATES: FrontierState[] = [
	"untested",
	"running",
	"verified_clean",
	"vulnerable",
	"out_of_scope",
	"waived",
];

const FRONTIER_STATE_LABELS: Record<FrontierState, string> = {
	untested: "未测",
	running: "运行中",
	verified_clean: "无洞",
	vulnerable: "漏洞",
	out_of_scope: "范围外",
	waived: "已跳过",
};

const FRONTIER_STATE_ICONS: Record<FrontierState, LucideIcon> = {
	untested: Clock,
	running: Activity,
	verified_clean: CircleCheck,
	vulnerable: TriangleExclamationPoint,
	out_of_scope: Ban,
	waived: SkipForward,
};

const FRONTIER_FILTERS: Array<[FrontierFilter, string]> = [
	["all", "全部"],
	["open", "仅未测 open"],
	["vulnerable", "漏洞"],
	["waived", "已跳过"],
];

function formatDateTime(ts: number | undefined): string {
	if (typeof ts !== "number" || !Number.isFinite(ts) || ts <= 0) return "—";
	const d = new Date(ts);
	const p = (n: number) => String(n).padStart(2, "0");
	return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export function LedgerFrontierDrawer() {
	const ledgerDrawerOpen = useWorkbenchStore((s) => s.ledgerDrawerOpen);
	const setLedgerDrawerOpen = useWorkbenchStore((s) => s.setLedgerDrawerOpen);
	const opsGraph = useWorkbenchStore((s) => s.opsGraph);
	const activeWsId = useWorkbenchStore((s) => s.activeWsId);
	const setOpsGraph = useWorkbenchStore((s) => s.setOpsGraph);
	const openNodeWindow = useWorkbenchStore((s) => s.openNodeWindow);
	const showToast = useWorkbenchStore((s) => s.showToast);

	const [tab, setTab] = useState<DrawerTab>("capabilities");
	const [busyKey, setBusyKey] = useState<string | null>(null);

	const [capFormOpen, setCapFormOpen] = useState(false);
	const [capKind, setCapKind] = useState<CapabilityKind>("credential");
	const [capHolder, setCapHolder] = useState("");
	const [capVerb, setCapVerb] = useState("");
	const [capObject, setCapObject] = useState("");
	const [capValue, setCapValue] = useState("");
	const [capEvidence, setCapEvidence] = useState("");
	const [capPinned, setCapPinned] = useState(true);

	const [frontierFilter, setFrontierFilter] = useState<FrontierFilter>("all");
	const [frontierFormOpen, setFrontierFormOpen] = useState(false);
	const [frSurface, setFrSurface] = useState("");
	const [frRiskArea, setFrRiskArea] = useState("");
	const [frVector, setFrVector] = useState("");
	const [frActor, setFrActor] = useState("");
	const [frNotes, setFrNotes] = useState("");

	const capabilities = useMemo(() => opsGraph?.capabilities ?? [], [opsGraph]);
	const frontierCells = useMemo(() => opsGraph?.frontier ?? [], [opsGraph]);

	const filteredFrontier = useMemo(() => {
		if (frontierFilter === "all") return frontierCells;
		if (frontierFilter === "open") {
			return frontierCells.filter((cell) => cell.state === "untested" || cell.state === "running");
		}
		if (frontierFilter === "vulnerable") {
			return frontierCells.filter((cell) => cell.state === "vulnerable");
		}
		return frontierCells.filter((cell) => cell.state === "waived");
	}, [frontierCells, frontierFilter]);

	const frontierCounts = useMemo(() => {
		let open = 0;
		let vulnerable = 0;
		let waived = 0;
		for (const cell of frontierCells) {
			if (cell.state === "untested" || cell.state === "running") open += 1;
			else if (cell.state === "vulnerable") vulnerable += 1;
			else if (cell.state === "waived") waived += 1;
		}
		return { all: frontierCells.length, open, vulnerable, waived };
	}, [frontierCells]);

	if (!activeWsId) return null;
	const wsId = activeWsId;

	async function refreshGraph(): Promise<void> {
		try {
			const res = await api.getOpsGraph(wsId);
			if (res.graph) setOpsGraph(res.graph);
		} catch (err) {
			showToast(`刷新作战图谱失败：${err instanceof Error ? err.message : String(err)}`);
		}
	}

	async function toggleCapPin(cap: CapabilityItem) {
		if (busyKey) return;
		setBusyKey(`pin:${cap.id}`);
		try {
			await api.updateOpsCapability(wsId, cap.id, { pinned: cap.pinned ? 0 : 1 });
			await refreshGraph();
			showToast(cap.pinned ? "已取消钉选" : "已钉选共享能力");
		} catch (err) {
			showToast(`更新钉选失败：${err instanceof Error ? err.message : String(err)}`);
		} finally {
			setBusyKey(null);
		}
	}

	async function toggleCapStatus(cap: CapabilityItem) {
		if (busyKey) return;
		setBusyKey(`status:${cap.id}`);
		try {
			const nextStatus = cap.status === "active" ? "revoked" : "active";
			await api.updateOpsCapability(wsId, cap.id, { status: nextStatus });
			await refreshGraph();
			showToast(nextStatus === "revoked" ? "能力条目已作废" : "能力条目已恢复");
		} catch (err) {
			showToast(`更新能力状态失败：${err instanceof Error ? err.message : String(err)}`);
		} finally {
			setBusyKey(null);
		}
	}

	async function removeCapability(cap: CapabilityItem) {
		if (busyKey) return;
		setBusyKey(`delete:${cap.id}`);
		try {
			await api.deleteOpsCapability(wsId, cap.id);
			await refreshGraph();
			showToast("已删除能力条目");
		} catch (err) {
			showToast(`删除能力条目失败：${err instanceof Error ? err.message : String(err)}`);
		} finally {
			setBusyKey(null);
		}
	}

	async function submitCapability() {
		if (busyKey) return;
		const holder = capHolder.trim();
		const verb = capVerb.trim();
		const object = capObject.trim();
		if (!holder || !verb || !object) {
			showToast("请填写 holder、verb 与 object");
			return;
		}
		setBusyKey("cap:new");
		try {
			await api.upsertOpsCapability(wsId, {
				kind: capKind,
				holder,
				verb,
				object,
				value_summary: capValue.trim(),
				evidence: capEvidence.trim(),
				pinned: capPinned ? 1 : 0,
			});
			await refreshGraph();
			setCapHolder("");
			setCapVerb("");
			setCapObject("");
			setCapValue("");
			setCapEvidence("");
			setCapFormOpen(false);
			showToast("已登记共享能力");
		} catch (err) {
			showToast(`登记共享能力失败：${err instanceof Error ? err.message : String(err)}`);
		} finally {
			setBusyKey(null);
		}
	}

	async function setFrontierState(cell: CoverageFrontierCell, nextState: FrontierState) {
		if (busyKey) return;
		setBusyKey(`frontier:${cell.id}`);
		try {
			await api.updateOpsFrontier(wsId, cell.id, { state: nextState });
			await refreshGraph();
			showToast(`前沿状态已更新：${FRONTIER_STATE_LABELS[nextState]}`);
		} catch (err) {
			showToast(`更新前沿状态失败：${err instanceof Error ? err.message : String(err)}`);
		} finally {
			setBusyKey(null);
		}
	}

	async function submitFrontier() {
		if (busyKey) return;
		const surface = frSurface.trim();
		const riskArea = frRiskArea.trim();
		if (!surface || !riskArea) {
			showToast("请填写 surface 与 risk_area");
			return;
		}
		setBusyKey("frontier:new");
		try {
			await api.upsertOpsFrontier(wsId, {
				surface,
				risk_area: riskArea,
				vector: frVector.trim(),
				actor: frActor.trim(),
				notes: frNotes.trim(),
			});
			await refreshGraph();
			setFrSurface("");
			setFrRiskArea("");
			setFrVector("");
			setFrActor("");
			setFrNotes("");
			setFrontierFormOpen(false);
			showToast("已新增待测前沿");
		} catch (err) {
			showToast(`新增待测前沿失败：${err instanceof Error ? err.message : String(err)}`);
		} finally {
			setBusyKey(null);
		}
	}

	return (
		<aside
			className={`ledger-drawer${ledgerDrawerOpen ? " is-open" : ""}`}
			aria-hidden={!ledgerDrawerOpen}
			aria-label="全局能力账本与覆盖前沿矩阵"
		>
			<div className="ledger-drawer-header" style={{ padding: "12px 14px" }}>
				<div className="ledger-drawer-title">
					<BookBookmark
						size={14}
						strokeWidth={1.7}
						aria-hidden="true"
						style={{ color: "var(--accent)", flexShrink: 0 }}
					/>
					<span>能力账本 &amp; 覆盖前沿</span>
					{opsGraph?.stats ? (
						<>
							<span className="badge ok">
								能力 {opsGraph.stats.capabilitiesActive ?? capabilities.length}
							</span>
							<span className="badge warn">
								待测 {opsGraph.stats.frontierOpen ?? frontierCounts.open}
							</span>
						</>
					) : null}
				</div>
				<button
					type="button"
					className="node-subwin-close"
					title="关闭账本抽屉"
					aria-label="关闭账本抽屉"
					onClick={() => setLedgerDrawerOpen(false)}
				>
					<X size={15} strokeWidth={1.8} aria-hidden="true" />
				</button>
			</div>

			<div className="node-subwin-tabs" role="tablist" style={{ padding: "0 10px" }}>
				<button
					type="button"
					role="tab"
					aria-selected={tab === "capabilities"}
					className={`node-subwin-tab${tab === "capabilities" ? " active" : ""}`}
					style={{ display: "inline-flex", alignItems: "center", gap: 5 }}
					onClick={() => setTab("capabilities")}
				>
					<Database size={12} strokeWidth={1.8} aria-hidden="true" />
					<span>全局能力账本 ({capabilities.length})</span>
				</button>
				<button
					type="button"
					role="tab"
					aria-selected={tab === "frontier"}
					className={`node-subwin-tab${tab === "frontier" ? " active" : ""}`}
					style={{ display: "inline-flex", alignItems: "center", gap: 5 }}
					onClick={() => setTab("frontier")}
				>
					<ListFilter size={12} strokeWidth={1.8} aria-hidden="true" />
					<span>覆盖前沿矩阵 ({frontierCells.length})</span>
				</button>
			</div>

			<div className="ledger-drawer-body" style={{ gap: 10, padding: "12px 12px 18px" }}>
				{tab === "capabilities" ? (
					<>
						{capabilities.length === 0 ? (
							<div
								className="ledger-card"
								style={{
									alignItems: "center",
									textAlign: "center",
									gap: 8,
									padding: "22px 14px",
									borderStyle: "dashed",
									background: "transparent",
								}}
							>
								<PackageOpen
									size={22}
									strokeWidth={1.5}
									aria-hidden="true"
									style={{ color: "var(--text-muted)" }}
								/>
								<span className="mono-sm" style={{ maxWidth: 260 }}>
									暂无共享能力条目。子代理可通过 canvas_record_capability 自动登记，或在下方手动登记。
								</span>
							</div>
						) : (
							capabilities.map((cap) => {
								const sourceNodeId = cap.source_node_id;
								const pinned = cap.pinned === 1;
								const revoked = cap.status === "revoked";
								const KindIcon = KIND_ICONS[cap.kind] ?? PackageOpen;
								return (
									<div
										key={cap.id}
										className={`ledger-card${pinned ? " pinned" : ""}`}
										style={{
											gap: 6,
											padding: "10px 11px",
											...(revoked ? { opacity: 0.62 } : {}),
										}}
									>
										<div className="ledger-card-head">
											<div
												style={{
													display: "flex",
													alignItems: "center",
													gap: 5,
													flexWrap: "wrap",
													minWidth: 0,
													flex: 1,
												}}
											>
												<span
													className={`ledger-kind-tag ${KIND_CLASS[cap.kind] || "kind-misc"}`}
												>
													<KindIcon size={10} strokeWidth={2} aria-hidden="true" />
													<span>{cap.kind}</span>
												</span>
												<span
													className="ledger-card-title"
													style={{ whiteSpace: "normal", flex: 1 }}
													title={`${cap.holder} -> ${cap.verb} -> ${cap.object}`}
												>
													<span
														style={{
															display: "inline-flex",
															alignItems: "center",
															flexWrap: "wrap",
															gap: 4,
															minWidth: 0,
														}}
													>
														<span>{cap.holder}</span>
														<ArrowRight
															size={11}
															strokeWidth={1.8}
															aria-hidden="true"
															style={{ color: "var(--text-muted)", flexShrink: 0 }}
														/>
														<span>{cap.verb}</span>
														<ArrowRight
															size={11}
															strokeWidth={1.8}
															aria-hidden="true"
															style={{ color: "var(--text-muted)", flexShrink: 0 }}
														/>
														<span>{cap.object}</span>
													</span>
												</span>
											</div>
											<button
												type="button"
												className="ledger-pin-btn"
												title={pinned ? "取消钉选" : "钉选到账本顶部"}
												aria-label={pinned ? "取消钉选" : "钉选到账本顶部"}
												aria-pressed={pinned}
												disabled={busyKey !== null}
												style={pinned ? { color: "var(--amber)" } : undefined}
												onClick={() => void toggleCapPin(cap)}
											>
												{pinned ? (
													<Pin size={13} strokeWidth={1.8} aria-hidden="true" />
												) : (
													<PinOff size={13} strokeWidth={1.8} aria-hidden="true" />
												)}
											</button>
										</div>
										{cap.value_summary ? (
											<div
												className="mono-sm"
												style={{
													color: "var(--accent)",
													whiteSpace: "pre-wrap",
													fontSize: 11.5,
												}}
											>
												{cap.value_summary}
											</div>
										) : null}
										{cap.evidence ? (
											<div
												className="ledger-card-meta"
												style={{ whiteSpace: "pre-wrap", lineHeight: 1.5 }}
											>
												证据：{cap.evidence}
											</div>
										) : null}
										<div
											style={{
												display: "flex",
												alignItems: "center",
												gap: 4,
												flexWrap: "wrap",
											}}
										>
											{revoked ? <span className="badge danger">已作废</span> : null}
											{cap.verified === 1 ? <span className="badge ok">已验证</span> : null}
											{pinned ? <span className="badge warn">钉选</span> : null}
											<span
												className="ledger-card-meta"
												style={{ marginLeft: "auto" }}
											>
												{formatDateTime(cap.updated_at)}
											</span>
										</div>
										<div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
											<button
												type="button"
												className="node-quick-action"
												title={revoked ? "恢复该能力条目" : "作废该能力条目"}
												disabled={busyKey !== null}
												onClick={() => void toggleCapStatus(cap)}
											>
												{revoked ? (
													<RotateCcw size={11} strokeWidth={1.8} aria-hidden="true" />
												) : (
													<PowerOff size={11} strokeWidth={1.8} aria-hidden="true" />
												)}
												<span>{revoked ? "恢复" : "作废"}</span>
											</button>
											<button
												type="button"
												className="node-quick-action"
												title="删除能力条目"
												disabled={busyKey !== null}
												onClick={() => void removeCapability(cap)}
											>
												<Trash size={11} strokeWidth={1.8} aria-hidden="true" />
												<span>删除</span>
											</button>
											{sourceNodeId ? (
												<button
													type="button"
													className="node-quick-action"
													title="打开能力来源节点子窗口"
													onClick={() => openNodeWindow(sourceNodeId)}
												>
													<ExternalLink size={11} strokeWidth={1.8} aria-hidden="true" />
													<span>跳来源节点</span>
												</button>
											) : null}
										</div>
									</div>
								);
							})
						)}

						<div className="ledger-card" style={{ gap: 8, padding: "10px 11px" }}>
							<button
								type="button"
								className="btn-xs"
								style={{ alignSelf: "flex-start" }}
								aria-expanded={capFormOpen}
								onClick={() => setCapFormOpen((v) => !v)}
							>
								{capFormOpen ? (
									<ChevronDown size={12} strokeWidth={1.8} aria-hidden="true" />
								) : (
									<ChevronRight size={12} strokeWidth={1.8} aria-hidden="true" />
								)}
								<span>{capFormOpen ? "收起手动登记表单" : "手动登记共享能力"}</span>
							</button>
							{capFormOpen ? (
								<>
									<label className="form-field">
										<span>kind</span>
										<select
											className="select-control"
											value={capKind}
											onChange={(e) => setCapKind(e.target.value as CapabilityKind)}
										>
											{CAPABILITY_KINDS.map((kind) => (
												<option key={kind} value={kind}>
													{KIND_LABELS[kind]}
												</option>
											))}
										</select>
									</label>
									<label className="form-field">
										<span>holder</span>
										<input
											type="text"
											className="input-control"
											value={capHolder}
											onChange={(e) => setCapHolder(e.target.value)}
											placeholder="例如 attacker / web-user"
										/>
									</label>
									<label className="form-field">
										<span>verb</span>
										<input
											type="text"
											className="input-control"
											value={capVerb}
											onChange={(e) => setCapVerb(e.target.value)}
											placeholder="例如 read / exec / login"
										/>
									</label>
									<label className="form-field">
										<span>object</span>
										<input
											type="text"
											className="input-control"
											value={capObject}
											onChange={(e) => setCapObject(e.target.value)}
											placeholder="例如 /etc/passwd / admin panel"
										/>
									</label>
									<label className="form-field">
										<span>value_summary</span>
										<input
											type="text"
											className="input-control"
											value={capValue}
											onChange={(e) => setCapValue(e.target.value)}
											placeholder="凭据 / 会话 / 偏移等摘要"
										/>
									</label>
									<label className="form-field">
										<span>evidence</span>
										<textarea
											className="textarea-control"
											rows={2}
											value={capEvidence}
											onChange={(e) => setCapEvidence(e.target.value)}
											placeholder="来源请求 / 回执 / 文件路径等证据"
										/>
									</label>
									<label
										style={{
											display: "inline-flex",
											alignItems: "center",
											gap: 5,
											fontSize: "var(--fs-hint)",
											color: "var(--text-secondary)",
											cursor: "pointer",
										}}
									>
										<input
											type="checkbox"
											checked={capPinned}
											onChange={(e) => setCapPinned(e.target.checked)}
										/>
										登记后立即钉选 (pinned)
									</label>
									<button
										type="button"
										className="btn-primary"
										disabled={
											busyKey !== null ||
											!capHolder.trim() ||
											!capVerb.trim() ||
											!capObject.trim()
										}
										onClick={() => void submitCapability()}
									>
										<Plus size={13} strokeWidth={1.8} aria-hidden="true" />
										<span>{busyKey === "cap:new" ? "提交中…" : "提交共享能力"}</span>
									</button>
								</>
							) : null}
						</div>
					</>
				) : (
					<>
						<div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
							{FRONTIER_FILTERS.map(([filterId, label]) => (
								<button
									key={filterId}
									type="button"
									className={`node-quick-action${frontierFilter === filterId ? " active" : ""}`}
									aria-pressed={frontierFilter === filterId}
									onClick={() => setFrontierFilter(filterId)}
								>
									{label} ({frontierCounts[filterId]})
								</button>
							))}
						</div>

						{filteredFrontier.length === 0 ? (
							<div
								className="ledger-card"
								style={{
									alignItems: "center",
									textAlign: "center",
									gap: 8,
									padding: "22px 14px",
									borderStyle: "dashed",
									background: "transparent",
								}}
							>
								<ListFilter
									size={22}
									strokeWidth={1.5}
									aria-hidden="true"
									style={{ color: "var(--text-muted)" }}
								/>
								<span className="mono-sm">当前筛选条件下暂无覆盖前沿单元。</span>
							</div>
						) : (
							<div className="frontier-grid" style={{ gap: 8 }}>
								{filteredFrontier.map((cell) => {
									const state = (cell.state || "untested") as FrontierState;
									const linkedNodeId = cell.linked_node_id;
									const StateIcon = FRONTIER_STATE_ICONS[state] ?? CircleDot;
									return (
										<div
											key={cell.id}
											className={`frontier-row state-${state}`}
											data-state={state}
											style={{ gap: 7, padding: "9px 11px" }}
										>
											<div
												style={{
													display: "flex",
													alignItems: "center",
													gap: 6,
													width: "100%",
													minWidth: 0,
												}}
											>
												<span
													className={`frontier-state-pill state-${state}`}
													data-state={state}
												>
													<StateIcon size={10} strokeWidth={2} aria-hidden="true" />
													<span>{FRONTIER_STATE_LABELS[state] || state}</span>
												</span>
												<span
													className="frontier-row-main"
													title={`${cell.surface || ""} / ${cell.risk_area || ""}`}
												>
													<strong>{cell.surface || "—"}</strong> /{" "}
													{cell.risk_area || "—"}
												</span>
												{linkedNodeId ? (
													<button
														type="button"
														className="btn-xs"
														title="打开绑定的节点子窗口"
														onClick={() => openNodeWindow(linkedNodeId)}
													>
														<ExternalLink size={11} strokeWidth={1.8} aria-hidden="true" />
														<span>打开节点</span>
													</button>
												) : null}
											</div>
											<div
												style={{
													display: "flex",
													alignItems: "center",
													flexWrap: "wrap",
													gap: 4,
													width: "100%",
												}}
											>
												{cell.vector ? (
													<span className="badge">{cell.vector}</span>
												) : null}
												{cell.actor ? (
													<span className="badge">@{cell.actor}</span>
												) : null}
												{cell.notes ? (
													<span
														className="mono-sm"
														style={{
															flex: 1,
															minWidth: 120,
															whiteSpace: "normal",
														}}
													>
														{cell.notes}
													</span>
												) : null}
												<select
													className="select-control"
													style={{
														width: "auto",
														marginLeft: "auto",
														padding: "2px 6px",
														fontSize: "var(--fs-hint)",
													}}
													value={state}
													disabled={busyKey !== null}
													aria-label="修改前沿状态"
													onChange={(e) =>
														void setFrontierState(
															cell,
															e.target.value as FrontierState,
														)
													}
												>
													{FRONTIER_STATES.map((st) => (
														<option key={st} value={st}>
															{FRONTIER_STATE_LABELS[st]}
														</option>
													))}
												</select>
											</div>
											<div
												style={{
													display: "flex",
													flexWrap: "wrap",
													gap: 4,
													width: "100%",
												}}
											>
												<button
													type="button"
													className="node-quick-action"
													disabled={busyKey !== null}
													onClick={() =>
														void setFrontierState(cell, "waived")
													}
												>
													<Ban size={11} strokeWidth={1.8} aria-hidden="true" />
													<span>Waive 跳过</span>
												</button>
												<button
													type="button"
													className="node-quick-action"
													disabled={busyKey !== null}
													onClick={() =>
														void setFrontierState(cell, "verified_clean")
													}
												>
													<CircleCheck size={11} strokeWidth={1.8} aria-hidden="true" />
													<span>标记无洞 Clean</span>
												</button>
												<button
													type="button"
													className="node-quick-action"
													disabled={busyKey !== null}
													onClick={() =>
														void setFrontierState(cell, "vulnerable")
													}
												>
													<TriangleExclamationPoint
														size={11}
														strokeWidth={1.8}
														aria-hidden="true"
													/>
													<span>标记漏洞</span>
												</button>
											</div>
										</div>
									);
								})}
							</div>
						)}

						<div className="ledger-card" style={{ gap: 8, padding: "10px 11px" }}>
							<button
								type="button"
								className="btn-xs"
								style={{ alignSelf: "flex-start" }}
								aria-expanded={frontierFormOpen}
								onClick={() => setFrontierFormOpen((v) => !v)}
							>
								{frontierFormOpen ? (
									<ChevronDown size={12} strokeWidth={1.8} aria-hidden="true" />
								) : (
									<ChevronRight size={12} strokeWidth={1.8} aria-hidden="true" />
								)}
								<span>{frontierFormOpen ? "收起新增前沿表单" : "新增待测前沿"}</span>
							</button>
							{frontierFormOpen ? (
								<>
									<label className="form-field">
										<span>surface</span>
										<input
											type="text"
											className="input-control"
											value={frSurface}
											onChange={(e) => setFrSurface(e.target.value)}
											placeholder="例如 /api/admin/users"
										/>
									</label>
									<label className="form-field">
										<span>risk_area</span>
										<input
											type="text"
											className="input-control"
											value={frRiskArea}
											onChange={(e) => setFrRiskArea(e.target.value)}
											placeholder="例如 越权 / SQLi / 认证绕过"
										/>
									</label>
									<div className="ops-scope-fields">
										<label className="form-field">
											<span>vector</span>
											<input
												type="text"
												className="input-control"
												value={frVector}
												onChange={(e) => setFrVector(e.target.value)}
												placeholder="vector"
											/>
										</label>
										<label className="form-field">
											<span>actor</span>
											<input
												type="text"
												className="input-control"
												value={frActor}
												onChange={(e) => setFrActor(e.target.value)}
												placeholder="actor"
											/>
										</label>
									</div>
									<label className="form-field">
										<span>notes</span>
										<textarea
											className="textarea-control"
											rows={2}
											value={frNotes}
											onChange={(e) => setFrNotes(e.target.value)}
											placeholder="备注 / 测试线索"
										/>
									</label>
									<button
										type="button"
										className="btn-primary"
										disabled={
											busyKey !== null ||
											!frSurface.trim() ||
											!frRiskArea.trim()
										}
										onClick={() => void submitFrontier()}
									>
										<Plus size={13} strokeWidth={1.8} aria-hidden="true" />
										<span>{busyKey === "frontier:new" ? "提交中…" : "新增待测前沿"}</span>
									</button>
								</>
							) : null}
						</div>
					</>
				)}
			</div>
		</aside>
	);
}

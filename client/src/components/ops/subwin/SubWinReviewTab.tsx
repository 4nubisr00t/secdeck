import { useMemo, useState } from "react";
import { api } from "../../../api";
import type { HumanVerdict, NodeHintItem } from "../../../types";

interface SubWinReviewTabProps {
	nodeId: string;
	activeWsId: string;
	humanHintsJson: string | undefined;
	currentVerdict: HumanVerdict;
	isLive: boolean;
	onVerdictUpdated: (verdict: HumanVerdict) => void;
	loadSession: (silent: boolean) => Promise<void>;
	refreshOpsGraph: () => Promise<void>;
	showToast: (msg: string) => void;
}

const VERDICT_OPTIONS: Array<[HumanVerdict, string]> = [
	["confirmed", "已确认"],
	["refuted", "证伪"],
	["waived", "跳过"],
	["unreviewed", "待审"],
];

const VERDICT_LABELS: Record<HumanVerdict, string> = {
	confirmed: "已确认",
	refuted: "证伪",
	waived: "跳过",
	unreviewed: "待审",
};

function formatDateTime(ts: number | undefined): string {
	if (typeof ts !== "number" || !Number.isFinite(ts) || ts <= 0) return "—";
	const d = new Date(ts);
	const mm = String(d.getMonth() + 1).padStart(2, "0");
	const dd = String(d.getDate()).padStart(2, "0");
	const hh = String(d.getHours()).padStart(2, "0");
	const mi = String(d.getMinutes()).padStart(2, "0");
	return `${d.getFullYear()}-${mm}-${dd} ${hh}:${mi}`;
}

function parseHumanHints(raw: string | null | undefined): NodeHintItem[] {
	if (!raw) return [];
	try {
		const parsed = JSON.parse(raw) as unknown;
		if (!Array.isArray(parsed)) return [];
		const items: NodeHintItem[] = [];
		for (const entry of parsed) {
			if (!entry || typeof entry !== "object") continue;
			const record = entry as Record<string, unknown>;
			const text = typeof record.text === "string" ? record.text : "";
			if (!text) continue;
			items.push({
				id: typeof record.id === "string" ? record.id : "",
				text,
				author: record.author === "planner" ? "planner" : "human",
				created_at: typeof record.created_at === "number" ? record.created_at : 0,
				active: record.active === true,
			});
		}
		return items.sort((a, b) => a.created_at - b.created_at);
	} catch {
		return [];
	}
}

export function SubWinReviewTab({
	nodeId,
	activeWsId,
	humanHintsJson,
	currentVerdict,
	isLive,
	onVerdictUpdated,
	loadSession,
	refreshOpsGraph,
	showToast,
}: SubWinReviewTabProps) {
	const [verdictBusy, setVerdictBusy] = useState(false);
	const [hintText, setHintText] = useState("");
	const [steerIfRunning, setSteerIfRunning] = useState(true);
	const [hintBusy, setHintBusy] = useState(false);
	const [togglingHintId, setTogglingHintId] = useState<string | null>(null);

	const hints = useMemo(() => parseHumanHints(humanHintsJson), [humanHintsJson]);

	async function handleToggleHint(hint: NodeHintItem) {
		if (!hint.id || togglingHintId) return;
		setTogglingHintId(hint.id);
		try {
			await api.setOpsNodeHintActive(activeWsId, nodeId, hint.id, !hint.active);
			await refreshOpsGraph();
			await loadSession(true);
			showToast(hint.active ? "已归档该 Hint（后续轮次不再置顶注入）" : "已重新激活该 Hint");
		} catch (err) {
			showToast(`切换 Hint 状态失败：${err instanceof Error ? err.message : String(err)}`);
		} finally {
			setTogglingHintId(null);
		}
	}

	async function handleVerdict(verdict: HumanVerdict) {
		if (verdictBusy) return;
		setVerdictBusy(true);
		try {
			const res = await api.setOpsNodeVerdict(activeWsId, nodeId, verdict);
			onVerdictUpdated(verdict);
			await refreshOpsGraph();
			const steerSuffix =
				res.steeredTarget === "subagent"
					? "（已即时通知节点子代理）"
					: res.steeredTarget === "main_session"
						? "（已即时 Steer 主会话）"
						: "";
			showToast(`人工验收状态已更新：${VERDICT_LABELS[verdict]}${steerSuffix}`);
		} catch (err) {
			showToast(`更新验收状态失败：${err instanceof Error ? err.message : String(err)}`);
		} finally {
			setVerdictBusy(false);
		}
	}

	async function handleAddHint() {
		const text = hintText.trim();
		if (!text || hintBusy) return;
		setHintBusy(true);
		try {
			const res = await api.addOpsNodeHint(activeWsId, nodeId, { text, steerIfRunning });
			setHintText("");
			await refreshOpsGraph();
			await loadSession(true);
			if (res.steeredTarget === "subagent") {
				showToast("Hint 已写入并立即 Steer 节点子代理");
			} else if (res.steeredTarget === "main_session") {
				showToast("Hint 已写入并立即 Steer 运行中的主会话");
			} else {
				showToast("Hint 已写入节点（将在主会话与子代理下一轮生效）");
			}
		} catch (err) {
			showToast(`写入 Hint 失败：${err instanceof Error ? err.message : String(err)}`);
		} finally {
			setHintBusy(false);
		}
	}

	return (
		<>
			<div className="node-verdict-bar" style={{ borderTop: "none" }}>
				{VERDICT_OPTIONS.map(([verdict, label]) => {
					const active = currentVerdict === verdict;
					return (
						<button
							key={verdict}
							type="button"
							className={`node-verdict-btn ${verdict}${active ? " active" : ""}`}
							data-verdict={verdict}
							aria-pressed={active}
							disabled={verdictBusy}
							onClick={() => void handleVerdict(verdict)}
						>
							{label}
						</button>
					);
				})}
			</div>

			<div className="node-hint-list" style={{ flex: 1 }}>
				{hints.length === 0 ? (
					<div className="mono-sm">
						当前节点暂无人工 Hint。写入后将持久化为画布标记，运行中会即时 Steer 节点子代理或主会话，空闲时自动注入下一轮主会话与子代理上下文。
					</div>
				) : (
					hints.map((hint, idx) => (
						<div
							key={hint.id || `${hint.created_at}-${idx}`}
							className="node-hint-item"
							style={hint.active ? undefined : { opacity: 0.55 }}
						>
							<div className="node-hint-item-head">
								<span>
									{hint.author === "planner"
										? "AI 规划 (planner)"
										: "人工指令 (human)"}
									{hint.active ? "" : " · 已归档"}
								</span>
								<span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
									<span className="node-hint-item-meta">
										{formatDateTime(hint.created_at)}
									</span>
									{hint.id ? (
										<button
											type="button"
											className="btn-xs"
											style={{ height: 20, padding: "0 6px", fontSize: 10 }}
											disabled={togglingHintId === hint.id}
											onClick={() => void handleToggleHint(hint)}
										>
											{hint.active ? "已处理" : "重新激活"}
										</button>
									) : null}
								</span>
							</div>
							<div style={{ whiteSpace: "pre-wrap" }}>{hint.text}</div>
						</div>
					))
				)}
			</div>

			<div className="node-subwin-composer">
				<textarea
					className="node-composer-input"
					rows={2}
					value={hintText}
					onChange={(e) => setHintText(e.target.value)}
					placeholder="输入节点 Hint / 主会话标记提醒（写入即持久化，主会话与子代理均可读取）…"
				/>
				<div
					style={{
						display: "flex",
						alignItems: "center",
						justifyContent: "space-between",
						gap: 8,
						flexWrap: "wrap",
					}}
				>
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
							checked={steerIfRunning}
							onChange={(e) => setSteerIfRunning(e.target.checked)}
						/>
						运行中立即 Steer（优先节点子代理，否则主会话）
					</label>
					<button
						type="button"
						className={isLive ? "node-composer-steer" : "node-composer-send"}
						style={{ height: 28 }}
						disabled={hintBusy || !hintText.trim()}
						onClick={() => void handleAddHint()}
					>
						{hintBusy ? "写入中…" : "写入 Hint"}
					</button>
				</div>
			</div>
		</>
	);
}

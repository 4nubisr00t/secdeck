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

	const hints = useMemo(() => parseHumanHints(humanHintsJson), [humanHintsJson]);

	async function handleVerdict(verdict: HumanVerdict) {
		if (verdictBusy) return;
		setVerdictBusy(true);
		try {
			await api.setOpsNodeVerdict(activeWsId, nodeId, verdict);
			onVerdictUpdated(verdict);
			await refreshOpsGraph();
			showToast(`人工验收状态已更新：${VERDICT_LABELS[verdict]}`);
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
			await api.addOpsNodeHint(activeWsId, nodeId, { text, steerIfRunning });
			setHintText("");
			await refreshOpsGraph();
			await loadSession(true);
			showToast(steerIfRunning && isLive ? "Hint 已写入并立即 Steer" : "Hint 已写入节点");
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
						当前节点暂无人工 Hint。下方写入后将持久化，并在子代理运行时即时 Steer。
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
									{hint.active ? "" : " · 已失效"}
								</span>
								<span className="node-hint-item-meta">
									{formatDateTime(hint.created_at)}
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
					placeholder="输入节点 Hint（持久化写入并在运行时 Steer）…"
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
						若子代理正在运行则立即 Steer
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

import { useEffect, useMemo, useState } from "react";
import { Bot, PanelRightOpen } from "lucide-react";
import { useWorkbenchStore } from "../../../stores/useWorkbenchStore";
import type { ToolCallItem } from "../../../types";
import {
	CardShell,
	HeaderMeta,
	clipForDisplay,
	clipText,
	formatDuration,
	parseRecord,
	pickString,
	type ToolViewProps,
} from "./toolViewShared";

const SUBAGENT_TOOL_LABELS: Record<string, string> = {
	subagent_spawn: "派生子代理",
	subagent_fork: "分叉子代理",
	send_message: "发消息给子代理",
	interrupt_agent: "中止子代理当前轮次",
	list_agents: "子代理树",
	peek_agent: "查看子代理轨迹",
};

type ToolWithProgressMeta = ToolCallItem & {
	progress?: unknown;
	progressPct?: unknown;
	progress_pct?: unknown;
	percent?: unknown;
	completion?: unknown;
};

const SUBAGENT_PROGRESS_KEYS = ["progress", "progressPct", "progress_pct", "percent", "completion"];

function resolveSubagentRole(args: Record<string, unknown> | null): { toneClass: string; dataRole?: string } {
	const role = pickString(args, ["role", "roleProfile", "role_profile", "name"]);
	const profile = pickString(args, ["roleProfile", "role_profile"]);
	const probe = `${role} ${profile}`.toLowerCase();
	if (/(verifier|verify|review|复核|审查)/.test(probe)) return { toneClass: "is-verifier", dataRole: "verifier" };
	if (/(exploit|pwn|attack|利用)/.test(probe)) return { toneClass: "is-exploit", dataRole: "pwn-exploit" };
	if (/(recon|scan|enum|osint|fingerprint|侦察)/.test(probe)) return { toneClass: "is-recon", dataRole: "recon" };
	return { toneClass: "" };
}

function findSubagentIds(
	args: Record<string, unknown> | null,
	result: Record<string, unknown> | null,
	resultText: string,
): { branchNodeId: string; runId: string } {
	const branchNodeId =
		pickString(args, ["branchNodeId", "branch_node_id"]) ||
		pickString(result, ["branchNodeId", "branch_node_id"]);
	const runId = pickString(args, ["runId", "run_id"]) || pickString(result, ["runId", "run_id"]);

	let branchFromText = "";
	let runFromText = "";
	if (resultText) {
		const branchMatch = /(?:branchNodeId|branch_node_id|branch)\s*["'\s:=]+([A-Za-z0-9_:.-]+)/i.exec(resultText);
		if (branchMatch) branchFromText = branchMatch[1];
		const runMatch = /(?:runId|run_id)\s*["'\s:=]+([A-Za-z0-9_:.-]+)/i.exec(resultText);
		if (runMatch) runFromText = runMatch[1];
		if (!runFromText) {
			const bracketMatch = /\[subagent\s+([^\s|\]]+)/i.exec(resultText);
			if (bracketMatch) runFromText = bracketMatch[1];
		}
		if (!runFromText) {
			const startedMatch = /Started background subagent\s+([^\s(|]+)/i.exec(resultText);
			if (startedMatch) runFromText = startedMatch[1];
		}
	}
	return { branchNodeId: branchNodeId || branchFromText, runId: runId || runFromText };
}

function normalizeProgressValue(value: unknown): number | null {
	if (typeof value === "number" && Number.isFinite(value)) {
		if (value < 0) return null;
		const pct = value <= 1 ? value * 100 : value <= 100 ? value : null;
		return pct === null ? null : Math.max(0, Math.min(100, Math.round(pct)));
	}
	if (typeof value === "string") {
		const trimmed = value.trim();
		if (!trimmed) return null;
		const isPercent = trimmed.endsWith("%");
		const numeric = Number(isPercent ? trimmed.slice(0, -1).trim() : trimmed);
		if (!Number.isFinite(numeric) || numeric < 0) return null;
		const pct = isPercent ? numeric : numeric <= 1 ? numeric * 100 : numeric;
		return pct > 100 ? null : Math.max(0, Math.min(100, Math.round(pct)));
	}
	return null;
}

function pickSubagentProgress(args: Record<string, unknown> | null, tool: ToolCallItem): number | null {
	if (args) {
		for (const key of SUBAGENT_PROGRESS_KEYS) {
			const pct = normalizeProgressValue(args[key]);
			if (pct !== null) return pct;
		}
	}
	const meta = tool as ToolWithProgressMeta;
	for (const key of SUBAGENT_PROGRESS_KEYS) {
		const pct = normalizeProgressValue(meta[key as keyof ToolWithProgressMeta]);
		if (pct !== null) return pct;
	}
	return null;
}

export function SubagentToolView({ tool, open, onToggle }: ToolViewProps) {
	const args = useMemo(() => parseRecord(tool.argsText), [tool.argsText]);
	const resultRecord = useMemo(() => parseRecord(tool.resultText), [tool.resultText]);
	const openNodeWindow = useWorkbenchStore((s) => s.openNodeWindow);
	const setActiveSubagentRunId = useWorkbenchStore((s) => s.setActiveSubagentRunId);
	const setWorkspaceMode = useWorkbenchStore((s) => s.setWorkspaceMode);
	const workspaceMode = useWorkbenchStore((s) => s.workspaceMode);
	const showToast = useWorkbenchStore((s) => s.showToast);

	const roleInfo = useMemo(() => resolveSubagentRole(args), [args]);
	const roleRaw =
		pickString(args, ["roleProfile", "role_profile"]) || pickString(args, ["role", "name"]) || "subagent";
	const task =
		pickString(args, ["task", "prompt", "instruction", "message"]) ||
		pickString(args, ["branchTitle", "branch_title"]) ||
		tool.resultText ||
		tool.name;
	const actionLabel = SUBAGENT_TOOL_LABELS[tool.name] || tool.name;
	const ids = useMemo(
		() => findSubagentIds(args, resultRecord, tool.resultText || ""),
		[args, resultRecord, tool.resultText],
	);
	const output = tool.resultText || "";
	const progressPct = useMemo(() => pickSubagentProgress(args, tool), [args, tool]);
	const [liveElapsedMs, setLiveElapsedMs] = useState<number>(() => {
		if (tool.status !== "running") return 0;
		const startedAt = typeof tool.startedAt === "number" && Number.isFinite(tool.startedAt) ? tool.startedAt : Date.now();
		return Math.max(0, Date.now() - startedAt);
	});

	useEffect(() => {
		if (tool.status !== "running") return;
		const startedAt = typeof tool.startedAt === "number" && Number.isFinite(tool.startedAt) ? tool.startedAt : Date.now();
		const tick = () => setLiveElapsedMs(Math.max(0, Date.now() - startedAt));
		tick();
		const timer = window.setInterval(tick, 250);
		return () => window.clearInterval(timer);
	}, [tool.status, tool.startedAt]);

	const liveDuration = formatDuration(tool.status === "running" ? liveElapsedMs : tool.durationMs);

	function handleOpenBranch() {
		if (!ids.branchNodeId) return;
		if (workspaceMode === "chat") setWorkspaceMode("split");
		openNodeWindow(ids.branchNodeId);
		showToast(`已打开分支研究：${ids.branchNodeId}`);
	}

	const header = (
		<>
			<span className="tool-card-icon">
				<Bot size={12} strokeWidth={1.8} aria-hidden="true" />
			</span>
			<span className="tool-card-head-main">
				<span className="tool-card-title">{actionLabel}</span>
				<span className="tool-card-summary" title={task}>
					{clipText(task, 64) || tool.name}
				</span>
			</span>
			<span className="tool-role-pill" title={`子代理角色：${roleRaw}`}>
				{roleRaw}
			</span>
			{tool.status === "running" ? <span className="tool-progress-pulse" aria-hidden="true" title="子代理运行中" /> : null}
			<HeaderMeta status={tool.status} durationMs={tool.status === "running" ? liveElapsedMs : tool.durationMs} />
		</>
	);

	return (
		<CardShell
			variant="subagent"
			open={open}
			onToggle={onToggle}
			toolName={tool.name}
			dataRole={roleInfo.dataRole}
			extraClass={roleInfo.toneClass}
			header={header}
		>
			<div className="tool-subagent-meta">
				<span className="tool-role-badge">角色 · {roleRaw}</span>
				{ids.runId ? <span>run {ids.runId}</span> : null}
				{ids.branchNodeId ? <span>branch {ids.branchNodeId}</span> : null}
				{tool.status === "running" ? <span>执行中</span> : null}
			</div>

			<div className="tool-subagent-meta" style={{ alignItems: "flex-start", whiteSpace: "pre-wrap" }}>
				<span>{clipForDisplay(task === tool.name ? "未提供任务说明" : task, 2400)}</span>
			</div>

			{tool.status === "running" ? (
				<div className="tool-subagent-progress-block">
					{progressPct !== null ? (
						<div className="subagent-progress-bar" role="progressbar" aria-label="子代理运行进度" aria-valuemin={0} aria-valuemax={100} aria-valuenow={progressPct}>
							<span className="subagent-progress-fill" style={{ width: `${progressPct}%` }} />
						</div>
					) : (
						<div className="subagent-progress-bar is-indeterminate" role="progressbar" aria-label="子代理执行中（进度不确定）">
							<span className="subagent-progress-indeterminate" />
						</div>
					)}
					<div className="tool-subagent-meta">
						<span className="tool-progress-pulse" aria-hidden="true" />
						<span>执行中</span>
						{progressPct !== null ? <span>{progressPct}%</span> : null}
						{liveDuration ? <span>{liveDuration}</span> : null}
					</div>
				</div>
			) : null}

			{ids.runId || ids.branchNodeId ? (
				<div style={{ display: "flex", justifyContent: "flex-end", gap: 6, flexWrap: "wrap" }}>
					{ids.runId ? (
						<button type="button" className="tool-card-action tool-subagent-open-btn" title="打开该子代理的独立对话与工具执行窗口" onClick={() => setActiveSubagentRunId(ids.runId)}>
							<PanelRightOpen size={11} strokeWidth={1.8} aria-hidden="true" />
							查看子代理窗口 →
						</button>
					) : null}
					{ids.branchNodeId ? (
						<button type="button" className="tool-card-action tool-subagent-open-btn" title="在画布分栏打开该子代理的分支研究节点" onClick={handleOpenBranch}>
							<PanelRightOpen size={11} strokeWidth={1.8} aria-hidden="true" />
							画布节点 ↗
						</button>
					) : null}
				</div>
			) : null}

			{output && tool.name !== "subagent_spawn" && tool.name !== "subagent_fork" ? (
				<pre className="tool-mcp-json" style={{ whiteSpace: "pre-wrap" }}>
					{clipForDisplay(output, 3000)}
				</pre>
			) : null}
		</CardShell>
	);
}

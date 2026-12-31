import { useEffect, useState } from "react";
import {
	Check,
	Copy,
	Download,
	FileCode2,
	FileJson2,
	FileText,
	Loader2,
	Printer,
	ShieldCheck,
	X,
} from "lucide-react";
import { api } from "../../api";
import { useWorkbenchStore } from "../../stores/useWorkbenchStore";
import type { LogExportFormat, LogExportStats } from "../../types";

const FORMAT_CARDS: Array<{
	format: LogExportFormat;
	label: string;
	ext: string;
	desc: string;
	badge?: string;
	Icon: typeof FileText;
}> = [
	{
		format: "markdown",
		label: "Markdown 完整日志",
		ext: ".md",
		desc: "主会话 + 子代理 + 思考链 + 工具调用，直接交文档或改 Writeup",
		badge: "推荐",
		Icon: FileText,
	},
	{
		format: "html",
		label: "可打印报告 / 转 PDF",
		ext: ".html",
		desc: "自带打印排版与展开/折叠开关，浏览器打开一键另存为 PDF",
		badge: "交 PDF",
		Icon: Printer,
	},
	{
		format: "json",
		label: "结构化审计包",
		ext: ".json",
		desc: "完整元数据 + 主/子会话结构化消息 + SHA-256 防篡改摘要",
		Icon: FileJson2,
	},
	{
		format: "jsonl",
		label: "原始对话流日志",
		ext: ".jsonl",
		desc: "逐行原始记录（标注 main/subagent），适合竞赛平台直交",
		Icon: FileCode2,
	},
];

function formatBytes(bytes: number): string {
	if (!Number.isFinite(bytes) || bytes < 1024) return `${bytes || 0} B`;
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
	return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function triggerBrowserDownload(filename: string, content: string, mimeType: string) {
	const blob = new Blob([content], { type: mimeType || "text/plain;charset=utf-8" });
	const url = URL.createObjectURL(blob);
	const link = document.createElement("a");
	link.href = url;
	link.download = filename;
	link.style.display = "none";
	document.body.appendChild(link);
	link.click();
	link.remove();
	window.setTimeout(() => URL.revokeObjectURL(url), 1500);
}

export function ExportLogModal() {
	const target = useWorkbenchStore((s) => s.exportModalTarget);
	const closeExportModal = useWorkbenchStore((s) => s.closeExportModal);
	const openExportModal = useWorkbenchStore((s) => s.openExportModal);
	const sessions = useWorkbenchStore((s) => s.sessions);
	const activeSessionId = useWorkbenchStore((s) => s.activeSessionId);
	const activeSubagentRunId = useWorkbenchStore((s) => s.activeSubagentRunId);
	const subagents = useWorkbenchStore((s) => s.subagents);
	const showToast = useWorkbenchStore((s) => s.showToast);

	const [includeSubagents, setIncludeSubagents] = useState(true);
	const [includeThinking, setIncludeThinking] = useState(true);
	const [includeToolOutputs, setIncludeToolOutputs] = useState(true);
	const [includeOpsGraph, setIncludeOpsGraph] = useState(true);
	const [busyFormat, setBusyFormat] = useState<LogExportFormat | "copy" | null>(null);
	const [lastResult, setLastResult] = useState<{
		filename: string;
		stats: LogExportStats;
		copied?: boolean;
	} | null>(null);

	useEffect(() => {
		setLastResult(null);
	}, [target]);

	useEffect(() => {
		if (!target) return;
		const onKey = (e: KeyboardEvent) => {
			if (e.key === "Escape") {
				e.preventDefault();
				closeExportModal();
			}
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [target, closeExportModal]);

	if (!target) return null;

	const isSubagent = target.kind === "subagent";
	const activeSession = sessions.find(
		(s) => s.id === (target.kind === "session" ? target.sessionId : target.parentSessionId || activeSessionId),
	);
	const activeSub =
		target.kind === "subagent"
			? subagents.find((r) => r.id === target.runId) || null
			: activeSubagentRunId
				? subagents.find((r) => r.id === activeSubagentRunId) || null
				: null;

	const displayTitle = isSubagent
		? `${target.role || activeSub?.role || "子代理"} (${target.runId})`
		: target.title || activeSession?.title || target.sessionId;

	const canToggleScope = Boolean(
		(isSubagent && (target.parentSessionId || activeSessionId)) ||
			(!isSubagent && activeSubagentRunId && target.sessionId === activeSessionId),
	);

	async function fetchExport(format: LogExportFormat) {
		if (!target) throw new Error("No export target");
		if (target.kind === "subagent") {
			return api.exportSubagent(target.runId, {
				format,
				includeThinking,
				includeToolOutputs,
			});
		}
		return api.exportSession(target.sessionId, {
			format,
			includeSubagents,
			includeThinking,
			includeToolOutputs,
			includeOpsGraph,
		});
	}

	async function handleDownload(format: LogExportFormat) {
		if (busyFormat) return;
		setBusyFormat(format);
		try {
			const res = await fetchExport(format);
			triggerBrowserDownload(res.filename, res.content, res.mimeType);
			setLastResult({ filename: res.filename, stats: res.stats });
			showToast(
				`已导出 ${res.filename}（${formatBytes(res.stats.bytes)} · SHA-256 ${res.stats.sha256.slice(0, 8)}）`,
			);
		} catch (err) {
			showToast(`导出日志失败：${err instanceof Error ? err.message : String(err)}`);
		} finally {
			setBusyFormat(null);
		}
	}

	async function handleCopyMarkdown() {
		if (busyFormat) return;
		setBusyFormat("copy");
		try {
			const res = await fetchExport("markdown");
			await navigator.clipboard.writeText(res.content);
			setLastResult({ filename: res.filename, stats: res.stats, copied: true });
			showToast(`已复制完整 Markdown 日志到剪贴板（${formatBytes(res.stats.bytes)}）`);
		} catch (err) {
			showToast(`复制失败：${err instanceof Error ? err.message : String(err)}`);
		} finally {
			setBusyFormat(null);
		}
	}

	return (
		<div
			className="modal-backdrop"
			id="exportLogModal"
			role="dialog"
			aria-modal="true"
			aria-label="导出竞赛对话日志"
			onClick={closeExportModal}
		>
			<div className="modal-card export-log-modal" onClick={(e) => e.stopPropagation()}>
				<div className="export-log-head">
					<div style={{ display: "flex", alignItems: "center", gap: 9, minWidth: 0 }}>
						<Download size={16} strokeWidth={1.8} style={{ color: "var(--accent)", flexShrink: 0 }} />
						<div style={{ minWidth: 0 }}>
							<div className="export-log-title">导出对话日志（比赛材料）</div>
							<div className="export-log-sub truncate" title={displayTitle}>
								<span className="export-scope-tag">{isSubagent ? "子代理" : "主会话"}</span>
								<span>{displayTitle}</span>
							</div>
						</div>
					</div>
					<button
						type="button"
						className="btn-icon"
						title="关闭 (Esc)"
						aria-label="关闭导出弹窗"
						onClick={closeExportModal}
					>
						<X size={15} />
					</button>
				</div>

				{canToggleScope && (
					<div className="export-scope-switcher" role="tablist" aria-label="切换导出范围">
						<button
							type="button"
							role="tab"
							aria-selected={!isSubagent}
							className={`export-scope-btn${!isSubagent ? " active" : ""}`}
							onClick={() => {
								const sid =
									target.kind === "subagent"
										? target.parentSessionId || activeSessionId
										: target.sessionId;
								if (sid) {
									openExportModal({
										kind: "session",
										sessionId: sid,
										title: activeSession?.title,
									});
								}
							}}
						>
							主会话全量（含子代理）
						</button>
						<button
							type="button"
							role="tab"
							aria-selected={isSubagent}
							className={`export-scope-btn${isSubagent ? " active" : ""}`}
							onClick={() => {
								const rid = target.kind === "subagent" ? target.runId : activeSubagentRunId;
								if (rid) {
									openExportModal({
										kind: "subagent",
										runId: rid,
										role: activeSub?.role,
										parentSessionId: activeSessionId,
									});
								}
							}}
						>
							仅当前子代理 ({activeSub?.role || "subagent"})
						</button>
					</div>
				)}

				<div className="export-options-grid">
					{!isSubagent && (
						<label className="export-opt-chip">
							<input
								type="checkbox"
								checked={includeSubagents}
								onChange={(e) => setIncludeSubagents(e.target.checked)}
							/>
							<span>包含子代理完整日志{subagents.length > 0 ? ` (${subagents.length})` : ""}</span>
						</label>
					)}
					<label className="export-opt-chip">
						<input
							type="checkbox"
							checked={includeThinking}
							onChange={(e) => setIncludeThinking(e.target.checked)}
						/>
						<span>包含思考过程 (Thinking)</span>
					</label>
					<label className="export-opt-chip">
						<input
							type="checkbox"
							checked={includeToolOutputs}
							onChange={(e) => setIncludeToolOutputs(e.target.checked)}
						/>
						<span>包含工具入参与输出</span>
					</label>
					{!isSubagent && (
						<label className="export-opt-chip">
							<input
								type="checkbox"
								checked={includeOpsGraph}
								onChange={(e) => setIncludeOpsGraph(e.target.checked)}
							/>
							<span>附带作战图谱摘要</span>
						</label>
					)}
				</div>

				<div className="export-format-grid">
					{FORMAT_CARDS.map(({ format, label, ext, desc, badge, Icon }) => {
						const busy = busyFormat === format;
						return (
							<button
								key={format}
								type="button"
								id={`btnExportFormat-${format}`}
								className={`export-format-card${format === "markdown" ? " is-primary" : ""}`}
								disabled={busyFormat !== null}
								onClick={() => void handleDownload(format)}
							>
								<div className="export-format-top">
									<span className="export-format-icon">
										{busy ? <Loader2 size={15} className="spin-icon" /> : <Icon size={15} strokeWidth={1.75} />}
									</span>
									<span className="export-format-label">{label}</span>
									<span className="export-format-ext">{ext}</span>
									{badge && <span className="export-format-badge">{badge}</span>}
								</div>
								<div className="export-format-desc">{desc}</div>
							</button>
						);
					})}
				</div>

				{lastResult && (
					<div className="export-result-banner" role="status">
						<ShieldCheck size={14} strokeWidth={1.8} style={{ color: "#2dd4bf", flexShrink: 0 }} />
						<div className="export-result-text">
							<div>
								{lastResult.copied ? "已复制 Markdown：" : "已下载："}
								<strong>{lastResult.filename}</strong> ({formatBytes(lastResult.stats.bytes)})
							</div>
							<div className="mono-sm" style={{ opacity: 0.75 }}>
								消息 {lastResult.stats.mainMessages + lastResult.stats.subagentMessages} 条 · 子代理{" "}
								{lastResult.stats.subagentCount} 个 · 工具 {lastResult.stats.toolCalls} 次 · SHA-256{" "}
								{lastResult.stats.sha256.slice(0, 12)}
							</div>
						</div>
					</div>
				)}

				<div className="export-log-footer">
					<button
						type="button"
						id="btnCopyMarkdownLog"
						className="btn-secondary"
						disabled={busyFormat !== null}
						onClick={() => void handleCopyMarkdown()}
					>
						{busyFormat === "copy" ? (
							<Loader2 size={13} className="spin-icon" />
						) : lastResult?.copied ? (
							<Check size={13} />
						) : (
							<Copy size={13} />
						)}
						<span>复制 Markdown 到剪贴板</span>
					</button>
					<button type="button" className="btn-ghost" onClick={closeExportModal}>
						关闭
					</button>
				</div>
			</div>
		</div>
	);
}

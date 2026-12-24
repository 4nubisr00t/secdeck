import { useEffect, useMemo, useState } from "react";
import {
	ArrowRight,
	Boxes,
	Cpu,
	Crosshair,
	FileCode2,
	FolderKanban,
	Layers,
	Network,
	ShieldAlert,
	Terminal,
	TriangleAlert,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { api } from "../../api";
import { useWorkbenchStore } from "../../stores/useWorkbenchStore";
import type { ModelInfo, Session, ToolpackView } from "../../types";
import { THINKING_OPTIONS, normalizeThinkingLevel } from "./ThinkingEffortPopover";

export interface EmptyStageProps {
	workspaceName: string;
	activeSession: Session | null;
	models: ModelInfo[];
	onOpenProviders: () => void;
	onPickStarter: (prompt: string) => void;
}

interface DynamicAction {
	id: string;
	label: string;
	desc: string;
	icon: LucideIcon;
	toneClass?: string;
	onTrigger: () => void;
}

function formatSessionTime(ts: number | undefined): string {
	if (!ts || !Number.isFinite(ts)) return "";
	const d = new Date(ts);
	const hh = String(d.getHours()).padStart(2, "0");
	const mm = String(d.getMinutes()).padStart(2, "0");
	return `${d.getMonth() + 1}/${d.getDate()} ${hh}:${mm}`;
}

export function EmptyStage({
	workspaceName,
	activeSession,
	models,
	onOpenProviders,
	onPickStarter,
}: EmptyStageProps) {
	const activeWsId = useWorkbenchStore((s) => s.activeWsId);
	const workspaces = useWorkbenchStore((s) => s.workspaces);
	const files = useWorkbenchStore((s) => s.files);
	const targetSourceFiles = useWorkbenchStore((s) => s.targetSourceFiles);
	const toolpacks = useWorkbenchStore((s) => s.toolpacks);
	const mcpServers = useWorkbenchStore((s) => s.mcpServers);
	const opsGraph = useWorkbenchStore((s) => s.opsGraph);
	const wsConnected = useWorkbenchStore((s) => s.wsConnected);
	const currentModel = useWorkbenchStore((s) => s.currentModel);
	const thinkingLevel = useWorkbenchStore((s) => s.thinkingLevel);
	const workspaceExecStatus = useWorkbenchStore((s) => s.workspaceExecStatus);

	const openGuide = useWorkbenchStore((s) => s.openGuide);
	const openSettings = useWorkbenchStore((s) => s.openSettings);
	const setWorkspaceMode = useWorkbenchStore((s) => s.setWorkspaceMode);
	const setToolpacks = useWorkbenchStore((s) => s.setToolpacks);
	const showToast = useWorkbenchStore((s) => s.showToast);

	const [schedInfo, setSchedInfo] = useState<{
		active: number;
		limit: number;
		queued: number;
		providersCount: number;
		cooldownCount: number;
		engine: string;
	} | null>(null);
	const [togglingPackId, setTogglingPackId] = useState<string | null>(null);

	useEffect(() => {
		let cancelled = false;
		api
			.getRuntimeScheduler()
			.then((res) => {
				if (cancelled) return;
				const cooldownCount = res.scheduler.providers.filter((p) => p.cooldownRemainingMs > 0).length;
				setSchedInfo({
					active: res.scheduler.globalActive,
					limit: res.scheduler.globalLimit,
					queued: res.scheduler.queuedCount,
					providersCount: res.scheduler.providers.length,
					cooldownCount,
					engine: res.engine.id,
				});
			})
			.catch(() => {});
		return () => {
			cancelled = true;
		};
	}, [activeWsId, activeSession?.id]);

	const activeWs = workspaces.find((w) => w.id === activeWsId) || null;
	const hydrated = workspaces.length > 0 || models.length > 0;
	const noReadyModel = hydrated && models.every((m) => !m.hasAuth);
	const enabledPacks = toolpacks.filter((p) => p.enabled);
	const connectedMcps = mcpServers.filter((s) => s.connected);
	const backendLabel =
		activeWs?.exec_backend === "docker"
			? "Docker"
			: activeWs?.exec_backend === "wsl"
				? "WSL2"
				: "Host";

	const thinkingMeta =
		THINKING_OPTIONS.find((o) => o.value === normalizeThinkingLevel(thinkingLevel)) ||
		THINKING_OPTIONS[2];

	// Build 100% live workspace-derived actions (zero static marketing demo prompts).
	const liveActions = useMemo<DynamicAction[]>(() => {
		const actions: DynamicAction[] = [];

		// 1. Top open frontier surface from real OpsGraph
		const openFrontier = (opsGraph?.frontier || []).find(
			(f) => f.state === "untested" || f.state === "running" || f.state === "vulnerable",
		);
		if (openFrontier) {
			const riskDesc = [openFrontier.risk_area, openFrontier.vector].filter(Boolean).join(" / ");
			actions.push({
				id: `frontier-${openFrontier.id}`,
				label: `推进前沿：${openFrontier.surface}`,
				desc: `${riskDesc || "未分类"} · 当前状态 ${openFrontier.state}`,
				icon: Crosshair,
				toneClass: "is-cyan",
				onTrigger: () =>
					onPickStarter(
						`继续推进作战黑板中的待测前沿「${openFrontier.surface}」（风险域：${riskDesc || "待定"}，状态：${openFrontier.state}），执行定向验证并更新画布节点与前沿覆盖状态。`,
					),
			});
		}

		// 2. Unreviewed or hypothesis finding from real OpsGraph
		const pendingFinding = (opsGraph?.nodes || []).find(
			(n) =>
				n.node_type === "finding" &&
				(n.status === "hypothesis" || !n.human_verdict || n.human_verdict === "unreviewed"),
		);
		if (pendingFinding) {
			actions.push({
				id: `verify-${pendingFinding.id}`,
				label: `复核发现：${pendingFinding.label}`,
				desc: `节点 ${pendingFinding.id} · ${pendingFinding.status}`,
				icon: ShieldAlert,
				toneClass: "is-amber",
				onTrigger: () =>
					onPickStarter(
						`请以 verify 独立复核模式核验黑板发现「${pendingFinding.label}」（${pendingFinding.id}），核查复现命令与证据链，确认或证伪后写回节点状态。`,
					),
			});
		}

		// 3. Mounted read-only source directory
		if (targetSourceFiles.length > 0) {
			actions.push({
				id: "live-source-audit",
				label: `审计已挂载源码（${targetSourceFiles.length} 个文件）`,
				desc: activeWs?.target_source_dir || "只读源码目录",
				icon: FileCode2,
				toneClass: "is-green",
				onTrigger: () =>
					onPickStarter(
						`请使用 source_grep 与 source_read 检索已挂载只读源码目录（共 ${targetSourceFiles.length} 个文件），定位入口路由与高危函数调用链，并附精确文件行号。`,
					),
			});
		}

		// 4. Real workspace files / scope.json check
		const fileCount = files.filter((f) => f.kind === "file").length;
		const hasScope = files.some((f) => f.path === "scope.json");
		if (actions.length < 4) {
			actions.push({
				id: "live-workspace-check",
				label: hasScope ? `读取 scope.json 与目录（${fileCount} 项）` : `盘点当前目录文件（${fileCount} 项）`,
				desc: activeWs?.root_dir || "工作区目录",
				icon: FolderKanban,
				onTrigger: () =>
					onPickStarter(
						`请先读取当前工作区目录文件${hasScope ? "及 scope.json 授权边界" : ""}，确认当前目标与待分析工件，并同步更新作战黑板。`,
					),
			});
		}

		// 5. Direct CLI output parser shortcut when fewer than 4 actions
		if (actions.length < 4) {
			actions.push({
				id: "live-cli-ingest",
				label: "导入扫描工具输出入图",
				desc: "直接解析 checksec / nmap / httpx / nuclei",
				icon: Terminal,
				toneClass: "is-cyan",
				onTrigger: () => openSettings("runtime"),
			});
		}

		return actions.slice(0, 4);
	}, [opsGraph, targetSourceFiles.length, files, activeWs, onPickStarter, openSettings]);

	async function handleTogglePack(pack: ToolpackView) {
		if (!activeWsId || togglingPackId) return;
		setTogglingPackId(pack.id);
		try {
			const res = await api.updateToolpack(activeWsId, pack.id, { enabled: !pack.enabled });
			setToolpacks(res.toolpacks);
			showToast(`${pack.name}：${res.toolpack.enabled ? "已武装" : "已卸下"}`);
		} catch (err) {
			showToast(`切换能力包失败：${err instanceof Error ? err.message : String(err)}`);
		} finally {
			setTogglingPackId(null);
		}
	}

	const sessionShortId = activeSession?.id ? activeSession.id.slice(0, 12) : "未选中会话";

	return (
		<div
			key={activeSession?.id || activeWsId || "empty"}
			className="empty-stage command-deck-stage session-stage-enter"
			data-session-id={activeSession?.id || ""}
		>
			{/* ── Real Active Session Context Bar (updates visibly on every session switch) ── */}
			<div className="deck-session-bar" id="emptyStageSessionBar">
				<span
					className={`deck-live-dot${wsConnected ? "" : " is-offline"}`}
					aria-hidden="true"
				/>
				<span className="deck-session-title" id="emptyStageSessionTitle">
					{activeSession?.title || "空白会话"}
				</span>
				<span className="deck-session-sep" aria-hidden="true">·</span>
				<span className="mono-sm" id="emptyStageSessionId">{sessionShortId}</span>
				{activeSession?.created_at && (
					<>
						<span className="deck-session-sep" aria-hidden="true">·</span>
						<span className="mono-sm">{formatSessionTime(activeSession.created_at)}</span>
					</>
				)}
				<span className="deck-session-sep" aria-hidden="true">·</span>
				<span className="mono-sm">
					{currentModel ? currentModel.name || currentModel.id : "未选模型"} · 思考:{thinkingMeta.shortLabel}
				</span>
			</div>

			<h2 className="empty-stage-title">{workspaceName}</h2>
			{activeWs?.root_dir && (
				<p className="deck-root-path mono-sm" title={activeWs.root_dir}>
					{activeWs.root_dir}
				</p>
			)}

			{noReadyModel && (
				<div className="setup-banner" role="status">
					<span className="setup-banner-icon" aria-hidden="true">
						<TriangleAlert size={14} strokeWidth={1.9} />
					</span>
					<span>尚未配置可用模型</span>
					<button type="button" className="setup-banner-link" onClick={onOpenProviders}>
						去配置供应商 →
					</button>
					<span aria-hidden="true">·</span>
					<button
						type="button"
						className="setup-banner-link"
						data-testid="empty-stage-banner-guide"
						onClick={openGuide}
					>
						上手指南
					</button>
				</div>
			)}

			{/* ── Live Workspace & Runtime Telemetry (100% real API/store metrics) ── */}
			<div className="deck-telemetry-strip" role="region" aria-label="工作区实时状态">
				<button
					type="button"
					className="deck-metric-card"
					onClick={() => openSettings("workspace")}
					title="配置执行后端与目录边界"
				>
					<span className="deck-metric-label">
						<Terminal size={12} strokeWidth={1.75} aria-hidden="true" />
						执行环境
					</span>
					<span className="deck-metric-value">{backendLabel}</span>
					<span className="deck-metric-sub">
						{workspaceExecStatus?.summary ||
							`${files.filter((f) => f.kind === "file").length} 文件 · 源码 ${targetSourceFiles.length}`}
					</span>
				</button>

				<button
					type="button"
					className="deck-metric-card"
					onClick={() => openSettings("runtime")}
					title="打开并发调度器、三档路由与 Trace 面板"
				>
					<span className="deck-metric-label">
						<Cpu size={12} strokeWidth={1.75} aria-hidden="true" />
						并发调度
					</span>
					<span className="deck-metric-value">
						{schedInfo ? `${schedInfo.active} / ${schedInfo.limit} 运行` : "读取中..."}
					</span>
					<span className="deck-metric-sub">
						{schedInfo
							? schedInfo.cooldownCount > 0
								? `排队 ${schedInfo.queued} · ${schedInfo.cooldownCount} 冷却中`
								: `排队 ${schedInfo.queued} · 内核 ${schedInfo.engine}`
							: "连接调度器"}
					</span>
				</button>

				<button
					type="button"
					className="deck-metric-card"
					onClick={() => openSettings("assistants")}
					title="管理能力包与 MCP 工具"
				>
					<span className="deck-metric-label">
						<Boxes size={12} strokeWidth={1.75} aria-hidden="true" />
						能力包 / MCP
					</span>
					<span className="deck-metric-value">
						{enabledPacks.length} / {toolpacks.length} 已启
					</span>
					<span className="deck-metric-sub">
						{connectedMcps.length > 0
							? `MCP: ${connectedMcps.map((s) => s.server.name).join(", ")}`
							: "MCP: 0 项在线"}
					</span>
				</button>

				<button
					type="button"
					className="deck-metric-card"
					onClick={() => setWorkspaceMode("split")}
					title="打开分屏作战画布（工作区共享黑板）"
				>
					<span className="deck-metric-label">
						<Network size={12} strokeWidth={1.75} aria-hidden="true" />
						工作区黑板
					</span>
					<span className="deck-metric-value">
						{opsGraph
							? `${opsGraph.nodes.length} 节点 · ${opsGraph.stats.findingsConfirmed} 证实`
							: "0 节点"}
					</span>
					<span className="deck-metric-sub">
						原语 {opsGraph?.stats.capabilitiesActive ?? 0} · 待测前沿 {opsGraph?.stats.frontierOpen ?? 0}
					</span>
				</button>
			</div>

			{/* ── Live Toolpack Toggle Bar ── */}
			{toolpacks.length > 0 && (
				<div className="deck-arsenal-bar">
					<div className="deck-arsenal-head">
						<span style={{ display: "inline-flex", alignItems: "center", gap: 6, fontWeight: 600 }}>
							<Layers size={12} strokeWidth={1.75} aria-hidden="true" style={{ color: "var(--accent)" }} />
							当前工作区能力包 ({enabledPacks.length}/{toolpacks.length})
						</span>
						<button
							type="button"
							className="btn-xs"
							onClick={() => openSettings("assistants")}
						>
							管理
						</button>
					</div>
					<div className="deck-arsenal-chips">
						{toolpacks.map((pack) => (
							<button
								key={pack.id}
								type="button"
								className="deck-pack-chip"
								aria-pressed={pack.enabled}
								disabled={togglingPackId === pack.id}
								title={`${pack.description || pack.name}${pack.ready ? "（已就绪）" : "（未完整探测）"}`}
								onClick={() => void handleTogglePack(pack)}
							>
								<span className="deck-pack-dot" aria-hidden="true" />
								<span>{pack.name}</span>
							</button>
						))}
					</div>
				</div>
			)}

			{/* ── Workspace-Derived Live Quick Actions ── */}
			{liveActions.length > 0 && (
				<div className="starter-grid">
					{liveActions.map((act) => {
						const Icon = act.icon;
						return (
							<button
								key={act.id}
								type="button"
								className={`starter-card${act.toneClass ? ` ${act.toneClass}` : ""}`}
								title={act.desc}
								onClick={act.onTrigger}
							>
								<span className="starter-card-icon" aria-hidden="true">
									<Icon size={14} strokeWidth={1.8} />
								</span>
								<span className="starter-card-body">
									<span className="starter-card-title">{act.label}</span>
									<span className="starter-card-desc">{act.desc}</span>
								</span>
								<ArrowRight
									className="starter-card-arrow"
									size={14}
									strokeWidth={1.8}
									aria-hidden="true"
								/>
							</button>
						);
					})}
				</div>
			)}
		</div>
	);
}

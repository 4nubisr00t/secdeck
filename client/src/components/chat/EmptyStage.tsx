import { useEffect, useState } from "react";
import {
	ArrowRight,
	BookOpen,
	Boxes,
	Cpu,
	Crosshair,
	GitBranch,
	Layers,
	Network,
	Radar,
	ScanSearch,
	ShieldCheck,
	Terminal,
	TriangleAlert,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { api } from "../../api";
import { useWorkbenchStore } from "../../stores/useWorkbenchStore";
import type { ModelInfo, ToolpackView } from "../../types";

export interface EmptyStageProps {
	workspaceName: string;
	models: ModelInfo[];
	onOpenProviders: () => void;
	onPickStarter: (prompt: string) => void;
}

interface StarterPrompt {
	id: string;
	label: string;
	desc: string;
	prompt: string;
	icon: LucideIcon;
	toneClass?: string;
}

const STARTER_PROMPTS: StarterPrompt[] = [
	{
		id: "scope-frontier",
		label: "范围测绘与前沿建模",
		desc: "确认 scope.json 边界并建立初始资产与覆盖面矩阵",
		prompt:
			"请先核对当前工作区的 scope.json 与目录入口，盘点授权目标资产并写入 canvas_upsert_node 与 canvas_update_frontier，列出优先攻击面。",
		icon: Radar,
	},
	{
		id: "source-audit",
		label: "白盒源码污染链审计",
		desc: "只读追踪入口到危险汇聚点，绑定精确文件行号",
		prompt:
			"请以只读视角检索挂载的目标源码（source_grep / source_read），优先排查命令执行、SQL 注入、SSRF 与鉴权绕过，结论必须附带精确文件路径、行号与前置条件。",
		icon: ScanSearch,
		toneClass: "is-amber",
	},
	{
		id: "binary-pwn",
		label: "逆向 / Pwn 动静结合",
		desc: "先跑保护矩阵，双轨记录函数与利用原语",
		prompt:
			"请先盘点工作区内的目标二进制/脚本文件与保护机制（checksec / readelf），结合静态反编译与动态调试核验关键逻辑，用双轨字段写入画布并沉淀能力原语。",
		icon: Crosshair,
		toneClass: "is-cyan",
	},
	{
		id: "parallel-verify",
		label: "多分支并行探索与复核",
		desc: "按 explore / worker / verify 正交派发子代理协同",
		prompt:
			"请将当前目标拆分为多个独立攻击面分支锚定在画布上，并行派发 explore（只读测绘）与 worker（隔离深挖）子代理，关键发现交付 verify 异构复核官独立证伪。",
		icon: GitBranch,
		toneClass: "is-green",
	},
];

export function EmptyStage({ workspaceName, models, onOpenProviders, onPickStarter }: EmptyStageProps) {
	const activeWsId = useWorkbenchStore((s) => s.activeWsId);
	const workspaces = useWorkbenchStore((s) => s.workspaces);
	const toolpacks = useWorkbenchStore((s) => s.toolpacks);
	const mcpServers = useWorkbenchStore((s) => s.mcpServers);
	const opsGraph = useWorkbenchStore((s) => s.opsGraph);

	const openGuide = useWorkbenchStore((s) => s.openGuide);
	const openSettings = useWorkbenchStore((s) => s.openSettings);
	const setWorkspaceMode = useWorkbenchStore((s) => s.setWorkspaceMode);
	const setToolpacks = useWorkbenchStore((s) => s.setToolpacks);
	const showToast = useWorkbenchStore((s) => s.showToast);

	const [schedInfo, setSchedInfo] = useState<{ active: number; limit: number; engine: string } | null>(null);
	const [togglingPackId, setTogglingPackId] = useState<string | null>(null);

	useEffect(() => {
		let cancelled = false;
		api
			.getRuntimeScheduler()
			.then((res) => {
				if (cancelled) return;
				setSchedInfo({
					active: res.scheduler.globalActive,
					limit: res.scheduler.globalLimit,
					engine: res.engine.id,
				});
			})
			.catch(() => {});
		return () => {
			cancelled = true;
		};
	}, [activeWsId]);

	const activeWs = workspaces.find((w) => w.id === activeWsId) || null;
	const noReadyModel = models.every((m) => !m.hasAuth);
	const enabledPacks = toolpacks.filter((p) => p.enabled);
	const connectedMcpCount = mcpServers.filter((s) => s.connected).length;
	const backendLabel =
		activeWs?.exec_backend === "docker"
			? "Docker 隔离"
			: activeWs?.exec_backend === "wsl"
				? "WSL2 Linux"
				: "宿主机 Host";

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

	return (
		<div className="empty-stage command-deck-stage">
			<div className="deck-eyebrow">
				<span className="deck-live-dot" aria-hidden="true" />
				<span>SECDECK COMMAND DECK · V2</span>
			</div>

			<div className="empty-stage-mark" aria-hidden="true">
				<ShieldCheck size={22} strokeWidth={1.7} />
			</div>

			<h2 className="empty-stage-title">{workspaceName}</h2>
			<p className="empty-stage-sub">
				知识面 · 外部武器库 · 黑板长上下文 · 并发流程 · 人机协同
			</p>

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
						查看上手指南
					</button>
				</div>
			)}

			{/* ── Live Tactical Telemetry Strip ── */}
			<div className="deck-telemetry-strip" role="region" aria-label="工作区实时态势">
				<button
					type="button"
					className="deck-metric-card"
					onClick={() => openSettings("workspace")}
					title="点击配置执行后端与目录边界"
				>
					<span className="deck-metric-label">
						<Terminal size={12} strokeWidth={1.75} aria-hidden="true" />
						执行沙箱
					</span>
					<span className="deck-metric-value">{backendLabel}</span>
					<span className="deck-metric-sub">
						{activeWs?.target_source_dir ? "已挂载只读源码" : `内核 ${schedInfo?.engine || "pi-sdk"}`}
					</span>
				</button>

				<button
					type="button"
					className="deck-metric-card"
					onClick={() => openSettings("runtime")}
					title="点击打开并发调度器、三档异构路由与 Trace 评测中心"
				>
					<span className="deck-metric-label">
						<Cpu size={12} strokeWidth={1.75} aria-hidden="true" />
						并发调度
					</span>
					<span className="deck-metric-value">
						{schedInfo ? `${schedInfo.active} / ${schedInfo.limit} 槽位` : "0 / 8 槽位"}
					</span>
					<span className="deck-metric-sub">按供应商隔离 · 429 冷却</span>
				</button>

				<button
					type="button"
					className="deck-metric-card"
					onClick={() => openSettings("assistants")}
					title="点击管理可叠加垂直能力包与 MCP 工具"
				>
					<span className="deck-metric-label">
						<Boxes size={12} strokeWidth={1.75} aria-hidden="true" />
						武器库栈
					</span>
					<span className="deck-metric-value">
						{enabledPacks.length} / {toolpacks.length} 能力包
					</span>
					<span className="deck-metric-sub">MCP 已就绪 {connectedMcpCount} 项</span>
				</button>

				<button
					type="button"
					className="deck-metric-card"
					onClick={() => setWorkspaceMode("split")}
					title="点击进入分屏作战画布"
				>
					<span className="deck-metric-label">
						<Network size={12} strokeWidth={1.75} aria-hidden="true" />
						作战黑板
					</span>
					<span className="deck-metric-value">
						{opsGraph ? `${opsGraph.nodes.length} 节点 · ${opsGraph.stats.findingsConfirmed} 证实` : "0 节点"}
					</span>
					<span className="deck-metric-sub">
						原语 {opsGraph?.stats.capabilitiesActive ?? 0} · 前沿 {opsGraph?.stats.frontierOpen ?? 0}
					</span>
				</button>
			</div>

			{/* ── One-Click Composable Arsenal Arming Bar ── */}
			{toolpacks.length > 0 && (
				<div className="deck-arsenal-bar">
					<div className="deck-arsenal-head">
						<span style={{ display: "inline-flex", alignItems: "center", gap: 6, fontWeight: 600 }}>
							<Layers size={12} strokeWidth={1.75} aria-hidden="true" style={{ color: "var(--accent)" }} />
							按需叠加本战场能力包（点击即时启停，不再受单一角色限制）
						</span>
						<button
							type="button"
							className="btn-xs"
							onClick={() => openSettings("assistants")}
						>
							全部管理
						</button>
					</div>
					<div className="deck-arsenal-chips">
						{toolpacks.slice(0, 8).map((pack) => (
							<button
								key={pack.id}
								type="button"
								className="deck-pack-chip"
								aria-pressed={pack.enabled}
								disabled={togglingPackId === pack.id}
								title={`${pack.description || pack.name}${pack.ready ? "（环境已就绪）" : "（部分探测未就绪）"}`}
								onClick={() => void handleTogglePack(pack)}
							>
								<span className="deck-pack-dot" aria-hidden="true" />
								<span>{pack.name}</span>
							</button>
						))}
					</div>
				</div>
			)}

			<div className="starter-grid">
				{STARTER_PROMPTS.map((starter) => {
					const Icon = starter.icon;
					return (
						<button
							key={starter.id}
							type="button"
							className={`starter-card${starter.toneClass ? ` ${starter.toneClass}` : ""}`}
							title={starter.prompt}
							onClick={() => onPickStarter(starter.prompt)}
						>
							<span className="starter-card-icon" aria-hidden="true">
								<Icon size={14} strokeWidth={1.8} />
							</span>
							<span className="starter-card-body">
								<span className="starter-card-title">{starter.label}</span>
								<span className="starter-card-desc">{starter.desc}</span>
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

			<div
				className="empty-stage-guide-bar"
				style={{
					display: "flex",
					alignItems: "center",
					justifyContent: "center",
					flexWrap: "wrap",
					gap: 8,
					marginTop: 4,
				}}
			>
				<span className="mono-sm" style={{ color: "var(--text-muted)" }}>
					快捷键：Ctrl+1 对话 · Ctrl+2 分屏 · Ctrl+3 画布 · Ctrl+K 命令面板
				</span>
				<button
					type="button"
					className="btn-secondary btn-sm"
					data-testid="empty-stage-open-guide"
					onClick={openGuide}
				>
					<BookOpen size={13} strokeWidth={1.8} aria-hidden="true" />
					上手指南
				</button>
			</div>
		</div>
	);
}

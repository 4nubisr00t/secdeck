import { useMemo } from "react";
import {
	FileCode2,
	FolderKanban,
	ShieldAlert,
	Terminal,
	TriangleAlert,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { useWorkbenchStore } from "../../stores/useWorkbenchStore";
import type { ModelInfo, Session } from "../../types";
import { DedSecSigil } from "../dedsec/DedSecSigil";

export interface EmptyStageProps {
	workspaceName: string;
	activeSession: Session | null;
	models: ModelInfo[];
	onOpenProviders: () => void;
	onPickStarter: (prompt: string) => void;
}

interface QuickStarter {
	id: string;
	label: string;
	title: string;
	icon: LucideIcon;
	tone: "starlight" | "carmine" | "celadon";
	onTrigger: () => void;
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

	const openGuide = useWorkbenchStore((s) => s.openGuide);
	const openSettings = useWorkbenchStore((s) => s.openSettings);
	const setWorkspaceMode = useWorkbenchStore((s) => s.setWorkspaceMode);

	const activeWs = workspaces.find((w) => w.id === activeWsId) || null;
	const hydrated = workspaces.length > 0 || models.length > 0;
	const noReadyModel = hydrated && models.every((m) => !m.hasAuth);
	const enabledPacksCount = toolpacks.filter((p) => p.enabled).length;
	const connectedMcpsCount = mcpServers.filter((s) => s.connected).length;
	const backendLabel =
		activeWs?.exec_backend === "docker"
			? "Docker"
			: activeWs?.exec_backend === "wsl"
				? "WSL2"
				: "Host";

	const quickStarters = useMemo<QuickStarter[]>(() => {
		const list: QuickStarter[] = [];

		const pendingFinding = (opsGraph?.nodes || []).find(
			(n) =>
				n.node_type === "finding" &&
				(n.status === "hypothesis" || !n.human_verdict || n.human_verdict === "unreviewed"),
		);
		if (pendingFinding) {
			list.push({
				id: `verify-${pendingFinding.id}`,
				label: `复核发现：${pendingFinding.label}`,
				title: `独立复核节点 ${pendingFinding.id}`,
				icon: ShieldAlert,
				tone: "carmine",
				onTrigger: () =>
					onPickStarter(
						`请以 verify 独立复核模式核验黑板发现「${pendingFinding.label}」（${pendingFinding.id}），核查复现命令与证据链，确认或证伪后写回节点状态。`,
					),
			});
		}

		if (targetSourceFiles.length > 0) {
			list.push({
				id: "live-source-audit",
				label: `审计源码（${targetSourceFiles.length}）`,
				title: activeWs?.target_source_dir || "检索已挂载只读源码目录",
				icon: FileCode2,
				tone: "starlight",
				onTrigger: () =>
					onPickStarter(
						`请使用 source_grep 与 source_read 检索已挂载只读源码目录（共 ${targetSourceFiles.length} 个文件），定位入口路由与高危函数调用链，并附精确文件行号。`,
					),
			});
		}

		const fileCount = files.filter((f) => f.kind === "file").length;
		const hasScope = files.some((f) => f.path === "scope.json");
		if (list.length < 3) {
			list.push({
				id: "live-workspace-check",
				label: hasScope ? `盘点范围（${fileCount}）` : `盘点目录（${fileCount}）`,
				title: activeWs?.root_dir || "查看当前工作区文件",
				icon: FolderKanban,
				tone: "starlight",
				onTrigger: () =>
					onPickStarter(
						`请先读取当前工作区目录文件${hasScope ? "及 scope.json 授权边界" : ""}，确认当前目标与待分析工件，并同步更新作战黑板。`,
					),
			});
		}

		if (list.length < 3) {
			list.push({
				id: "live-cli-ingest",
				label: "导入扫描",
				title: "配置工作区并导入扫描输出到作战星图",
				icon: Terminal,
				tone: "celadon",
				onTrigger: () => openSettings("runtime"),
			});
		}

		return list.slice(0, 3);
	}, [opsGraph, targetSourceFiles.length, files, activeWs, onPickStarter, openSettings]);

	const graphNodeCount = opsGraph?.nodes.length ?? 0;

	return (
		<div className="empty-stage-shell">
			<div
				key={activeSession?.id || activeWsId || "empty"}
				className="empty-stage empty-stage-minimal session-stage-enter"
				data-session-id={activeSession?.id || ""}
			>
				<DedSecSigil size="lg" />

				<h2 className="empty-stage-title">{workspaceName}</h2>

				{activeWs?.root_dir && (
					<p className="empty-stage-path mono-sm" title={activeWs.root_dir}>
						{activeWs.root_dir}
					</p>
				)}

				<div className="empty-meta-row" role="group" aria-label="工作区概要">
					<button
						type="button"
						className="empty-meta-link"
						title="配置执行后端与目录边界"
						onClick={() => openSettings("workspace")}
					>
						{backendLabel}
					</button>
					<span className="empty-meta-dot" aria-hidden="true">·</span>
					<button
						type="button"
						className="empty-meta-link"
						title="打开能力中心（能力包 / MCP / Skills）"
						onClick={() => openSettings("assistants")}
					>
						{enabledPacksCount} 能力包{connectedMcpsCount > 0 ? ` / ${connectedMcpsCount} MCP` : ""}
					</button>
					{graphNodeCount > 1 && (
						<>
							<span className="empty-meta-dot" aria-hidden="true">·</span>
							<button
								type="button"
								className="empty-meta-link"
								title="打开分屏作战画布"
								onClick={() => setWorkspaceMode("split")}
							>
								{graphNodeCount} 画布节点
							</button>
						</>
					)}
				</div>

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

				{quickStarters.length > 0 && (
					<div className="empty-quick-chips" role="group" aria-label="快捷起步">
						{quickStarters.map((item) => {
							const Icon = item.icon;
							return (
								<button
									key={item.id}
									type="button"
									className={`empty-quick-chip tone-${item.tone}`}
									title={item.title}
									onClick={item.onTrigger}
								>
									<Icon size={13.5} strokeWidth={1.8} aria-hidden="true" />
									<span>{item.label}</span>
								</button>
							);
						})}
					</div>
				)}
			</div>
		</div>
	);
}

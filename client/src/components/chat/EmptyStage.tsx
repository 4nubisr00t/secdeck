import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from "react";
import {
	Crosshair,
	FileCode2,
	FolderKanban,
	ShieldAlert,
	Terminal,
	TriangleAlert,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { useWorkbenchStore } from "../../stores/useWorkbenchStore";
import type { ModelInfo, Session } from "../../types";
import { CyberGlitchText } from "../dedsec/CyberGlitchText";
import { DedSecEmptyCanvas } from "../dedsec/DedSecEmptyCanvas";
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
	onTrigger: () => void;
}

const PULSE_CODES = ["0xF0B5", "0x2A85", "0xDE5C", "0xC705", "0x1337"];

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

	const openGuide = useWorkbenchStore((s) => s.openGuide);
	const openSettings = useWorkbenchStore((s) => s.openSettings);
	const setWorkspaceMode = useWorkbenchStore((s) => s.setWorkspaceMode);

	const shellRef = useRef<HTMLDivElement | null>(null);
	const pointerRef = useRef<{ x: number; y: number; active: boolean }>({ x: -9999, y: -9999, active: false });
	const tiltRafRef = useRef<number>(0);
	const pendingTiltRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
	const [tilt, setTilt] = useState({ x: 0, y: 0 });
	const [pulseTag, setPulseTag] = useState<string | null>(null);
	const pulseTimerRef = useRef<number | null>(null);
	const pulseIdxRef = useRef(0);

	useEffect(() => {
		return () => {
			if (tiltRafRef.current) cancelAnimationFrame(tiltRafRef.current);
			if (pulseTimerRef.current !== null) window.clearTimeout(pulseTimerRef.current);
		};
	}, []);

	const handleMouseMove = useCallback((ev: ReactMouseEvent<HTMLDivElement>) => {
		const el = shellRef.current;
		if (!el) return;
		const rect = el.getBoundingClientRect();
		const rx = ev.clientX - rect.left;
		const ry = ev.clientY - rect.top;
		pointerRef.current = { x: rx, y: ry, active: true };

		if (rect.width > 0 && rect.height > 0) {
			pendingTiltRef.current = {
				x: Math.max(-1, Math.min(1, (rx / rect.width - 0.5) * 2)),
				y: Math.max(-1, Math.min(1, (ry / rect.height - 0.5) * 2)),
			};
			if (!tiltRafRef.current) {
				tiltRafRef.current = requestAnimationFrame(() => {
					tiltRafRef.current = 0;
					setTilt(pendingTiltRef.current);
				});
			}
		}
	}, []);

	const handleMouseLeave = useCallback(() => {
		pointerRef.current = { x: -9999, y: -9999, active: false };
		setTilt({ x: 0, y: 0 });
	}, []);

	const handleGlitchPulse = useCallback(() => {
		const code = PULSE_CODES[pulseIdxRef.current % PULSE_CODES.length];
		pulseIdxRef.current += 1;
		setPulseTag(`SIGNAL_OVERRIDE // ${code}`);
		if (pulseTimerRef.current !== null) window.clearTimeout(pulseTimerRef.current);
		pulseTimerRef.current = window.setTimeout(() => {
			setPulseTag(null);
			pulseTimerRef.current = null;
		}, 1200);
	}, []);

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

		const openFrontier = (opsGraph?.frontier || []).find(
			(f) => f.state === "untested" || f.state === "running" || f.state === "vulnerable",
		);
		if (openFrontier) {
			const riskDesc = [openFrontier.risk_area, openFrontier.vector].filter(Boolean).join(" / ");
			list.push({
				id: `frontier-${openFrontier.id}`,
				label: `推进前沿：${openFrontier.surface}`,
				title: `${riskDesc || "待测攻击面"} · 当前状态 ${openFrontier.state}`,
				icon: Crosshair,
				onTrigger: () =>
					onPickStarter(
						`继续推进作战黑板中的待测前沿「${openFrontier.surface}」（风险域：${riskDesc || "待定"}，状态：${openFrontier.state}），执行定向验证并更新画布节点与前沿覆盖状态。`,
					),
			});
		}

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
				label: hasScope ? `盘点目录与范围（${fileCount}）` : `盘点目录文件（${fileCount}）`,
				title: activeWs?.root_dir || "查看当前工作区文件",
				icon: FolderKanban,
				onTrigger: () =>
					onPickStarter(
						`请先读取当前工作区目录文件${hasScope ? "及 scope.json 授权边界" : ""}，确认当前目标与待分析工件，并同步更新作战黑板。`,
					),
			});
		}

		if (list.length < 3) {
			list.push({
				id: "live-cli-ingest",
				label: "导入扫描输出入图",
				title: "直接解析 checksec / nmap / httpx / nuclei 输出到作战画布",
				icon: Terminal,
				onTrigger: () => openSettings("runtime"),
			});
		}

		return list.slice(0, 3);
	}, [opsGraph, targetSourceFiles.length, files, activeWs, onPickStarter, openSettings]);

	const graphNodeCount = opsGraph?.nodes.length ?? 0;

	return (
		<div
			ref={shellRef}
			className="empty-stage-shell"
			onMouseMove={handleMouseMove}
			onMouseLeave={handleMouseLeave}
		>
			<DedSecEmptyCanvas pointerRef={pointerRef} />

			<div
				key={activeSession?.id || activeWsId || "empty"}
				className="empty-stage empty-stage-minimal session-stage-enter"
				data-session-id={activeSession?.id || ""}
			>
				<DedSecSigil
					size="lg"
					interactive
					tiltX={tilt.x}
					tiltY={tilt.y}
					onGlitchPulse={handleGlitchPulse}
				/>

				<div className="empty-dedsec-tag" aria-live="polite">
					<span className="empty-dedsec-tag-dot" aria-hidden="true" />
					<span>{pulseTag || (wsConnected ? "NEXUS // ONLINE" : "NEXUS // STANDBY")}</span>
				</div>

				<h2 className="empty-stage-title">
					<CyberGlitchText
						text={workspaceName}
						triggerKey={activeSession?.id || activeWsId || "ws"}
					/>
				</h2>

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
									className="empty-quick-chip"
									title={item.title}
									onClick={item.onTrigger}
								>
									<Icon size={13} strokeWidth={1.75} aria-hidden="true" />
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

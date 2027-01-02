import {
	Check,
	CircleX,
	Ellipsis,
	EyeOff,
	FileBraces,
	FileText,
	Layers,
	ListTree,
	Map as MapIcon,
	Maximize2,
	MessageSquareMore,
	Minimize2,
	PanelRightOpen,
	Plus,
	X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useWorkbenchStore, type OpsViewMode } from "../../stores/useWorkbenchStore";
import type { HumanVerdict } from "../../types";
import { SelectPopover } from "../common/SelectPopover";
import { IconAutoLayout } from "../icons/SecDeckIcons";
import { collectGroupMemberIds } from "./ops-layout";

const VIEW_OPTIONS: Array<{ value: OpsViewMode; label: string; title: string }> = [
	{ value: "all", label: "全链路总览", title: "展示完整作战链路" },
	{ value: "reverse", label: "逆向子图", title: "聚焦分析节点、宏节点组、漏洞与授权范围" },
	{ value: "hot_only", label: "活分支", title: "仅展示推进中节点、上游祖先链与关键结论" },
	{ value: "recon", label: "信息收集", title: "聚焦授权范围、资产与阶段报告" },
	{ value: "campaign", label: "推进拓扑", title: "聚焦攻击意图、推进步骤、漏洞与报告" },
	{ value: "manage", label: "范围管理", title: "管理授权范围、手动节点与结构化台账" },
];

export interface OpsCanvasToolbarProps {
	assetCount: number;
	findingCount: number;
	stepsTotal: number;
	compactHud: boolean;
	ultraCompactHud: boolean;
	onAutoLayout: () => void;
	showStepNodes: boolean;
	onToggleStepNodes: () => void;
	showMessageEdges?: boolean;
	onToggleMessageEdges?: () => void;
	showMiniMap: boolean;
	onToggleMiniMap: () => void;
	groupBusy: boolean;
	groupComposerOpen: boolean;
	groupLabel: string;
	onGroupLabelChange: (value: string) => void;
	onGroupSelected: () => void;
	onToggleGroupComposer: () => void;
	onCancelGroupComposer: () => void;
	onConfirmGroup: (label: string) => void;
	onExport: (format: "markdown" | "html" | "sarif") => void;
	verdictBusy: boolean;
	onSetVerdict: (nodeId: string, verdict: HumanVerdict) => void;
	/** Root -> active scope breadcrumb (only rendered when the workspace has child scopes). */
	scopePath?: Array<{ id: string; label: string }>;
	onEnterScope?: (scopeId: string) => void;
	/** Number of direct child scope folders whose resolved status is `failed` in the current view. */
	failedScopeCount?: number;
	hideFailedScopes?: boolean;
	onToggleHideFailedScopes?: () => void;
}

/**
 * Canvas top toolbar (view switch, scope, KPI, auto-layout, overflow actions),
 * selected-node quick-action capsule and the macro-group composer overlay.
 */
export function OpsCanvasToolbar({
	assetCount, findingCount, stepsTotal, compactHud, ultraCompactHud,
	onAutoLayout, showStepNodes, onToggleStepNodes, showMessageEdges = false, onToggleMessageEdges, showMiniMap, onToggleMiniMap,
	groupBusy, groupComposerOpen, groupLabel, onGroupLabelChange,
	onGroupSelected, onToggleGroupComposer, onCancelGroupComposer, onConfirmGroup,
	onExport, verdictBusy, onSetVerdict,
	scopePath, onEnterScope,
	failedScopeCount = 0, hideFailedScopes = false, onToggleHideFailedScopes,
}: OpsCanvasToolbarProps) {
	const opsViewMode = useWorkbenchStore((s) => s.opsViewMode);
	const setOpsViewMode = useWorkbenchStore((s) => s.setOpsViewMode);
	const opsGraphScope = useWorkbenchStore((s) => s.opsGraphScope);
	const setOpsGraphScope = useWorkbenchStore((s) => s.setOpsGraphScope);
	const workspaceMode = useWorkbenchStore((s) => s.workspaceMode);
	const setWorkspaceMode = useWorkbenchStore((s) => s.setWorkspaceMode);
	const opsGraph = useWorkbenchStore((s) => s.opsGraph);
	const selectedOpsNodeId = useWorkbenchStore((s) => s.selectedOpsNodeId);
	const setSelectedOpsNodeId = useWorkbenchStore((s) => s.setSelectedOpsNodeId);
	const openNodeWindows = useWorkbenchStore((s) => s.openNodeWindows);
	const openNodeWindow = useWorkbenchStore((s) => s.openNodeWindow);
	const closeOps = useWorkbenchStore((s) => s.closeOps);

	const [overflowOpen, setOverflowOpen] = useState(false);
	const overflowRef = useRef<HTMLDivElement | null>(null);

	useEffect(() => {
		if (!overflowOpen) return;
		const onMouseDown = (event: MouseEvent) => {
			const root = overflowRef.current;
			if (root && event.target instanceof Element && !root.contains(event.target)) setOverflowOpen(false);
		};
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key === "Escape") setOverflowOpen(false);
		};
		document.addEventListener("mousedown", onMouseDown);
		document.addEventListener("keydown", onKeyDown);
		return () => {
			document.removeEventListener("mousedown", onMouseDown);
			document.removeEventListener("keydown", onKeyDown);
		};
	}, [overflowOpen]);

	const selectedNode = useMemo(() => {
		if (!opsGraph || !selectedOpsNodeId) return null;
		return opsGraph.nodes.find((n) => n.id === selectedOpsNodeId) || null;
	}, [opsGraph, selectedOpsNodeId]);
	const groupPreviewCount = selectedNode
		? collectGroupMemberIds(selectedNode.id, opsGraph?.nodes ?? [], opsGraph?.edges ?? []).length
		: 0;
	const selectedVerdict = selectedNode?.human_verdict ?? "unreviewed";
	const groupDisabled = !selectedNode || selectedNode.node_type === "group" || groupBusy;
	const showSelectionCapsule = Boolean(
		selectedNode && opsViewMode !== "manage" && openNodeWindows.length === 0,
	);

	return (
		<>
			<div className="canvas-hud" id="opsCanvasHud" role="toolbar" aria-label="图谱画布控制" style={{ gap: 4 }}>
				<SelectPopover
					id="opsViewSelect"
					value={opsViewMode}
					placement="bottom"
					align="left"
					headerTitle="图谱视图筛选"
					ariaLabel="切换图谱视图"
					title="切换图谱视图"
					triggerClassName="canvas-hud-popover-trigger"
					popoverWidth={248}
					options={VIEW_OPTIONS.map((option) => ({ value: option.value, label: option.label, desc: option.title }))}
					onChange={(val) => {
						const next = val as OpsViewMode;
						setOpsViewMode(next);
						setOverflowOpen(false);
						if (next === "manage") onCancelGroupComposer();
					}}
				/>

				<div className="canvas-scope-seg" role="group" aria-label="画布数据范围">
					<button type="button" id="opsScopeSession"
						className={`canvas-scope-btn${opsGraphScope === "session" ? " is-active" : ""}`}
						aria-pressed={opsGraphScope === "session"}
						title="仅展示当前会话产生的画布节点（切换会话自动切换画布）"
						onClick={() => setOpsGraphScope("session")}>
						本会话
					</button>
					<button type="button" id="opsScopeWorkspace"
						className={`canvas-scope-btn${opsGraphScope === "workspace" ? " is-active" : ""}`}
						aria-pressed={opsGraphScope === "workspace"}
						title="汇总展示当前工作区全部会话的共享作战黑板"
						onClick={() => setOpsGraphScope("workspace")}>
						全工作区
					</button>
				</div>

				{scopePath && scopePath.length > 1 && (
					<nav className="canvas-scope-breadcrumb" id="scopeBreadcrumb" aria-label="Scope 面包屑路径">
						{scopePath.map((crumb, idx) => (
							<span className="scope-crumb-wrap" key={crumb.id}>
								{idx > 0 && <span className="scope-crumb-sep" aria-hidden="true">/</span>}
								<button
									type="button"
									className={`scope-crumb${idx === scopePath.length - 1 ? " is-active" : ""}`}
									title={idx === 0 ? "返回全盘沙盘" : `下钻/返回 ${crumb.label}`}
									data-scope-crumb={idx}
									data-scope-id={crumb.id}
									onClick={() => onEnterScope?.(crumb.id)}
								>
									{crumb.label}
								</button>
							</span>
						))}
					</nav>
				)}

				{!ultraCompactHud && (
					<>
						<span className="canvas-hud-divider" aria-hidden="true" />
						<span
							className="canvas-hud-count"
							title={`资产 ${assetCount} 个 · 发现 ${findingCount} 个`}
							style={compactHud ? { gap: 2, fontSize: 10.5 } : undefined}
						>
							<span>资产 {assetCount}</span>
							<span aria-hidden="true">·</span>
							<span>发现 {findingCount}</span>
						</span>
					</>
				)}

				<span className="canvas-hud-spacer" />

				{failedScopeCount > 0 && (
					<button type="button" id="btnOpsHideFailedScopes"
						className={`canvas-hud-btn${hideFailedScopes ? " active" : ""}`}
						aria-pressed={hideFailedScopes}
						title="纯前端过滤：隐藏状态为失败的旧战区文件夹（不删除任何数据）"
						onClick={onToggleHideFailedScopes}>
						<span>{hideFailedScopes ? `显示失败 (${failedScopeCount})` : `隐藏失败 (${failedScopeCount})`}</span>
					</button>
				)}

				<button type="button" id="btnOpsAutoLayout" className="canvas-hud-btn"
					title="自动排布（Dagre 重新计算节点位置）" aria-label="自动排布" onClick={onAutoLayout}>
					<IconAutoLayout size={13} strokeWidth={1.65} aria-hidden="true" />
					{!compactHud && <span>自动排布</span>}
				</button>

				<div ref={overflowRef} style={{ position: "relative", display: "flex", flexShrink: 0 }}>
					<button type="button" id="btnOpsOverflow"
						className={`canvas-hud-btn${overflowOpen ? " active" : ""}`}
						title="更多画布操作" aria-label="更多画布操作" aria-haspopup="menu" aria-expanded={overflowOpen}
						onClick={() => setOverflowOpen((v) => !v)}>
						<Ellipsis size={15} strokeWidth={1.8} aria-hidden="true" />
					</button>

					{overflowOpen && (
						<div className="canvas-overflow-menu" role="menu" aria-label="画布更多操作"
							style={{ maxHeight: "min(62vh, 420px)", overflowY: "auto" }}>
							<div className="canvas-overflow-label">画布显示</div>
							<button type="button" id="btnOpsToggleSteps" role="menuitem" className="canvas-overflow-item"
								aria-pressed={showStepNodes}
								onClick={() => { onToggleStepNodes(); setOverflowOpen(false); }}>
								<ListTree size={13} strokeWidth={1.7} aria-hidden="true" />
								<span>显示/隐藏步骤节点</span>
								<span className="canvas-hud-badge" style={{ marginLeft: "auto" }}>
									{showStepNodes ? "已显示" : "已隐藏"} · {stepsTotal}
								</span>
							</button>
							<button type="button" id="btnOpsToggleMessages" role="menuitem" className="canvas-overflow-item"
								aria-pressed={showMessageEdges}
								onClick={() => { onToggleMessageEdges?.(); setOverflowOpen(false); }}>
								<MessageSquareMore size={13} strokeWidth={1.7} aria-hidden="true" />
								<span>显示/隐藏通信轨迹</span>
								<span className="canvas-hud-badge" style={{ marginLeft: "auto" }}>
									{showMessageEdges ? "已显示" : "按需"}
								</span>
							</button>
							<button type="button" id="btnOpsToggleMiniMap" role="menuitem" className="canvas-overflow-item"
								aria-pressed={showMiniMap}
								onClick={() => { onToggleMiniMap(); setOverflowOpen(false); }}>
								<MapIcon size={13} strokeWidth={1.7} aria-hidden="true" />
								<span>显示/隐藏小地图 MiniMap</span>
								<span className="canvas-hud-badge" style={{ marginLeft: "auto" }}>
									{showMiniMap ? "已开启" : "已关闭"}
								</span>
							</button>
							{failedScopeCount > 0 && (
								<button type="button" id="btnOpsMenuToggleFailedScopes" role="menuitem" className="canvas-overflow-item"
									aria-pressed={hideFailedScopes}
									onClick={() => { onToggleHideFailedScopes?.(); setOverflowOpen(false); }}>
									<EyeOff size={13} strokeWidth={1.7} aria-hidden="true" />
									<span>{hideFailedScopes ? "显示失败战区" : "隐藏失败战区"}</span>
									<span className="canvas-hud-badge" style={{ marginLeft: "auto" }}>
										{failedScopeCount}
									</span>
								</button>
							)}

							<div className="canvas-overflow-sep" />
							<div className="canvas-overflow-label">节点编组</div>
							<button type="button" id="btnOpsGroupSelected" role="menuitem" className="canvas-overflow-item"
								disabled={groupDisabled}
								title={selectedNode ? "一键将选中节点及其直接子节点归组为宏节点" : "请先在画布中选中一个节点"}
								onClick={() => { setOverflowOpen(false); onGroupSelected(); }}>
								<Layers size={13} strokeWidth={1.7} aria-hidden="true" />
								<span>{groupBusy ? "归组中..." : "将选中节点归组"}</span>
							</button>
							<button type="button" id="btnOpsNewGroup" role="menuitem" className="canvas-overflow-item"
								disabled={!selectedNode || selectedNode.node_type === "group" || groupBusy}
								title="自定义宏组名称并归组选中节点及其子节点"
								onClick={() => { setOverflowOpen(false); onToggleGroupComposer(); }}>
								<Plus size={13} strokeWidth={1.7} aria-hidden="true" />
								<span>{groupComposerOpen ? "收起新建宏组" : "新建宏组"}</span>
							</button>

							<div className="canvas-overflow-sep" />
							<div className="canvas-overflow-label">布局</div>
							<button type="button" id="btnOpsFullscreen" role="menuitem" className="canvas-overflow-item"
								onClick={() => {
									setWorkspaceMode(workspaceMode === "canvas" ? "split" : "canvas");
									setOverflowOpen(false);
								}}>
								{workspaceMode === "canvas" ? (
									<Minimize2 size={13} strokeWidth={1.7} aria-hidden="true" />
								) : (
									<Maximize2 size={13} strokeWidth={1.7} aria-hidden="true" />
								)}
								<span>切换分屏 / 全屏画布</span>
								<span className="canvas-hud-badge" style={{ marginLeft: "auto" }}>
									{workspaceMode === "canvas" ? "全屏" : "分屏"}
								</span>
							</button>

							<div className="canvas-overflow-sep" />
							<div className="canvas-overflow-label">交付与面板</div>
							<button type="button" id="btnExportMd" role="menuitem" className="canvas-overflow-item"
								onClick={() => { setOverflowOpen(false); onExport("markdown"); }}>
								<FileText size={13} strokeWidth={1.7} aria-hidden="true" />
								<span>导出 Markdown 报告</span>
							</button>
							<button type="button" id="btnExportSarif" role="menuitem" className="canvas-overflow-item"
								onClick={() => { setOverflowOpen(false); onExport("sarif"); }}>
								<FileBraces size={13} strokeWidth={1.7} aria-hidden="true" />
								<span>导出 SARIF</span>
							</button>
							<div className="canvas-overflow-sep" />
							<button type="button" id="btnCloseOps" role="menuitem" className="canvas-overflow-item danger"
								onClick={() => { setOverflowOpen(false); closeOps(); }}>
								<X size={13} strokeWidth={1.7} aria-hidden="true" />
								<span>关闭作战图谱</span>
							</button>
						</div>
					)}
				</div>
			</div>

			{groupComposerOpen && (
				<div
					className="inspector-card"
					role="dialog"
					aria-label="新建宏组"
					style={{
						position: "absolute", left: "50%", bottom: 72, transform: "translateX(-50%)",
						zIndex: "calc(var(--z-hud) + 2)", width: "min(420px, calc(100% - 24px))", padding: 10, gap: 8,
						background: "var(--bg-elevated)", boxShadow: "var(--shadow-md)",
					}}
				>
					<div className="section-header" style={{ textTransform: "none", letterSpacing: 0 }}>
						<span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
							<Layers size={13} strokeWidth={1.7} aria-hidden="true" />
							<span>新建宏组</span>
						</span>
						<button type="button" className="btn-xs" disabled={groupBusy} onClick={onCancelGroupComposer}>
							取消
						</button>
					</div>
					<input
						type="text"
						id="opsGroupLabelInput"
						className="input-control"
						aria-label="宏组名称"
						value={groupLabel}
						disabled={groupBusy || !selectedNode}
						placeholder={selectedNode ? `${selectedNode.label} · 宏组` : "宏组名称"}
						onChange={(e) => onGroupLabelChange(e.target.value)}
						onKeyDown={(e) => {
							if (e.key === "Enter") { e.preventDefault(); onConfirmGroup(groupLabel); }
							else if (e.key === "Escape") onCancelGroupComposer();
						}}
					/>
					<div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
						<span className="mono-sm">
							{selectedNode
								? `包含选中节点及其直接子节点，共 ${groupPreviewCount} 个`
								: "请先在画布中选中一个节点"}
						</span>
						<button type="button" id="btnOpsConfirmGroup" className="btn-primary"
							disabled={groupBusy || !selectedNode || selectedNode.node_type === "group"}
							style={{ height: 28 }} onClick={() => onConfirmGroup(groupLabel)}>
							{groupBusy ? "归组中..." : "确认归组"}
						</button>
					</div>
				</div>
			)}

			{showSelectionCapsule && selectedNode && (
				<div
					className="canvas-selection-capsule"
					id="opsSelectionCapsule"
					role="region"
					aria-label="选中节点快捷操作"
				>
					<span
						className="truncate"
						title={selectedNode.label || selectedNode.id}
						style={{ maxWidth: compactHud ? 88 : 150, fontSize: 12, fontWeight: 600, color: "var(--text)" }}
					>
						{selectedNode.label || selectedNode.id}
					</span>
					<span className="canvas-hud-divider" aria-hidden="true" />
					<button type="button" id="btnOpsOpenNodeWindow" className="canvas-hud-btn active"
						title="打开节点检查器" onClick={() => openNodeWindow(selectedNode.id)}>
						<PanelRightOpen size={13} strokeWidth={1.7} aria-hidden="true" />
						{!compactHud && <span>打开深度子会话</span>}
					</button>
					<button type="button" id="btnOpsQuickConfirm"
						className={`canvas-hud-btn${selectedVerdict === "confirmed" ? " active" : ""}`}
						title="快速人工确认" aria-pressed={selectedVerdict === "confirmed"}
						disabled={verdictBusy}
						style={selectedVerdict === "confirmed" ? {
							color: "var(--green)", background: "rgba(var(--green-rgb), 0.12)", borderColor: "rgba(var(--green-rgb), 0.45)",
						} : undefined}
						onClick={() => onSetVerdict(selectedNode.id, "confirmed")}>
						<Check size={13} strokeWidth={1.9} aria-hidden="true" />
						<span>确认</span>
					</button>
					<button type="button" id="btnOpsQuickRefute"
						className={`canvas-hud-btn${selectedVerdict === "refuted" ? " active" : ""}`}
						title="快速人工证伪" aria-pressed={selectedVerdict === "refuted"}
						disabled={verdictBusy}
						style={selectedVerdict === "refuted" ? {
							color: "var(--danger)", background: "rgba(var(--danger-rgb), 0.12)", borderColor: "rgba(var(--danger-rgb), 0.45)",
						} : undefined}
						onClick={() => onSetVerdict(selectedNode.id, "refuted")}>
						<CircleX size={13} strokeWidth={1.8} aria-hidden="true" />
						<span>证伪</span>
					</button>
					<button type="button" id="btnOpsCapsuleGroup" className="canvas-hud-btn"
						title="将选中节点及其直接子节点归组为宏节点" disabled={groupDisabled} onClick={onGroupSelected}>
						<Layers size={13} strokeWidth={1.7} aria-hidden="true" />
						<span>{groupBusy ? "归组中..." : "归组"}</span>
					</button>
					<button type="button" className="canvas-hud-btn" title="取消选择" aria-label="取消选择" onClick={() => setSelectedOpsNodeId(null)}>
						<X size={14} strokeWidth={1.8} aria-hidden="true" />
					</button>
				</div>
			)}
		</>
	);
}

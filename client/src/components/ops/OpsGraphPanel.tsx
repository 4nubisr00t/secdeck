import dagre from "@dagrejs/dagre";
import {
	Background,
	Controls,
	MarkerType,
	MiniMap,
	ReactFlow,
	type Edge,
	type Node,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { renderMarkdownSafe } from "../../utils/markdownSafe";
import { useMemo, useState } from "react";
import { api } from "../../api";
import { useWorkbenchStore } from "../../stores/useWorkbenchStore";
import type { OpsNode, OpsNodeType, PentestPhase } from "../../types";
import { OpsNodeCard } from "./OpsNodeCard";
import { OpsScopeManager } from "./OpsScopeManager";

interface OpsGraphPanelProps {
	onStartResize: (e: React.MouseEvent<HTMLDivElement>) => void;
}

const NODE_TYPES = {
	opsCard: OpsNodeCard,
};

const NODE_WIDTH = 248;
const NODE_HEIGHT = 86;

const STATUS_OPTIONS_BY_TYPE: Record<OpsNodeType, Array<[string, string]>> = {
	scope: [
		["covered", "已生效"],
		["disabled", "已停用"],
	],
	asset: [
		["unscanned", "未探测"],
		["scanning", "探测中"],
		["covered", "已覆盖"],
		["out_of_scope", "越界排除"],
	],
	intent: [
		["pending", "待测试"],
		["in_progress", "推进中"],
		["completed", "已完成"],
		["dropped", "已放弃"],
	],
	step: [
		["in_progress", "执行中"],
		["signal", "发现线索"],
		["dead_end", "死胡同"],
		["confirmed", "已确认"],
	],
	finding: [
		["hypothesis", "待验证假设"],
		["verified_poc", "PoC已验证"],
		["false_positive", "误报"],
	],
	report: [["covered", "已归档"]],
};



function layoutFlowElements(
	rawNodes: OpsNode[],
	rawEdges: Array<{ id: string; source_id: string; target_id: string; relation: string; label: string }>,
	selectedId: string | null,
): { nodes: Node[]; edges: Edge[] } {
	const g = new dagre.graphlib.Graph();
	g.setDefaultEdgeLabel(() => ({}));
	g.setGraph({ rankdir: "LR", nodesep: 28, ranksep: 64, marginx: 24, marginy: 24 });

	const visibleIds = new Set(rawNodes.map((n) => n.id));
	for (const n of rawNodes) {
		g.setNode(n.id, { width: NODE_WIDTH, height: NODE_HEIGHT });
	}
	const validEdges = rawEdges.filter((e) => visibleIds.has(e.source_id) && visibleIds.has(e.target_id));
	for (const e of validEdges) {
		g.setEdge(e.source_id, e.target_id);
	}

	dagre.layout(g);

	const nodes: Node[] = rawNodes.map((n) => {
		const pos = g.node(n.id);
		return {
			id: n.id,
			type: "opsCard",
			position: {
				x: (pos?.x ?? 0) - NODE_WIDTH / 2,
				y: (pos?.y ?? 0) - NODE_HEIGHT / 2,
			},
			data: {
				raw: n,
				isSelected: n.id === selectedId,
			},
		};
	});

	const edges: Edge[] = validEdges.map((e) => ({
		id: e.id,
		source: e.source_id,
		target: e.target_id,
		label: e.label || undefined,
		animated: e.relation === "executes",
		markerEnd: { type: MarkerType.ArrowClosed, width: 14, height: 14, color: "#64748b" },
		style: { stroke: "#64748b", strokeWidth: 1.4 },
		labelStyle: { fill: "#cbd5e1", fontSize: 10 },
		labelBgStyle: { fill: "#181e28", fillOpacity: 0.9 },
	}));

	return { nodes, edges };
}

export function OpsGraphPanel({ onStartResize }: OpsGraphPanelProps) {
	const opsOpen = useWorkbenchStore((s) => s.opsOpen);
	const opsFullscreen = useWorkbenchStore((s) => s.opsFullscreen);
	const opsViewMode = useWorkbenchStore((s) => s.opsViewMode);
	const selectedOpsNodeId = useWorkbenchStore((s) => s.selectedOpsNodeId);
	const opsGraph = useWorkbenchStore((s) => s.opsGraph);
	const activeWsId = useWorkbenchStore((s) => s.activeWsId);
	const activeSessionId = useWorkbenchStore((s) => s.activeSessionId);
	const setWorkflows = useWorkbenchStore((s) => s.setWorkflows);
	const togglePanel = useWorkbenchStore((s) => s.togglePanel);

	const closeOps = useWorkbenchStore((s) => s.closeOps);
	const toggleOpsFullscreen = useWorkbenchStore((s) => s.toggleOpsFullscreen);
	const setOpsViewMode = useWorkbenchStore((s) => s.setOpsViewMode);
	const setSelectedOpsNodeId = useWorkbenchStore((s) => s.setSelectedOpsNodeId);
	const setOpsGraph = useWorkbenchStore((s) => s.setOpsGraph);
	const queueComposerDraft = useWorkbenchStore((s) => s.queueComposerDraft);
	const showToast = useWorkbenchStore((s) => s.showToast);

	const [layoutSeed, setLayoutSeed] = useState(0);
	const [showStepNodes, setShowStepNodes] = useState(false);
	const [campaignBusy, setCampaignBusy] = useState(false);

	const filteredRaw = useMemo(() => {
		if (!opsGraph) return { nodes: [] as OpsNode[], edges: [] };
		const { nodes, edges } = opsGraph;
		if (opsViewMode === "recon") {
			const keep = new Set<OpsNodeType>(["scope", "asset", "report"]);
			const subNodes = nodes.filter((n) => keep.has(n.node_type));
			const ids = new Set(subNodes.map((n) => n.id));
			return {
				nodes: subNodes,
				edges: edges.filter((e) => ids.has(e.source_id) && ids.has(e.target_id)),
			};
		}
		if (opsViewMode === "campaign") {
			const keep = new Set<OpsNodeType>(["scope", "intent", "step", "finding", "report"]);
			const subNodes = nodes.filter((n) => keep.has(n.node_type));
			const ids = new Set(subNodes.map((n) => n.id));
			return {
				nodes: subNodes,
				edges: edges.filter((e) => ids.has(e.source_id) && ids.has(e.target_id)),
			};
		}
		if (!showStepNodes) {
			const subNodes = nodes.filter((n) => n.node_type !== "step");
			const ids = new Set(subNodes.map((n) => n.id));
			return {
				nodes: subNodes,
				edges: edges.filter((e) => ids.has(e.source_id) && ids.has(e.target_id)),
			};
		}
		return { nodes, edges };
	}, [opsGraph, opsViewMode, showStepNodes]);

	const flowElements = useMemo(() => {
		void layoutSeed;
		return layoutFlowElements(filteredRaw.nodes, filteredRaw.edges, selectedOpsNodeId);
	}, [filteredRaw, selectedOpsNodeId, layoutSeed]);

	const selectedNode = useMemo(() => {
		if (!opsGraph || !selectedOpsNodeId) return null;
		return opsGraph.nodes.find((n) => n.id === selectedOpsNodeId) || null;
	}, [opsGraph, selectedOpsNodeId]);

	async function handleExport(format: "markdown" | "html" | "sarif") {
		if (!activeWsId) return;
		try {
			const res = await api.exportOpsReport(activeWsId, format);
			const mime =
				format === "html"
					? "text/html;charset=utf-8"
					: format === "sarif"
						? "application/json;charset=utf-8"
						: "text/markdown;charset=utf-8";
			const blob = new Blob([res.content], { type: mime });
			const url = URL.createObjectURL(blob);
			const a = document.createElement("a");
			a.href = url;
			a.download = res.filename;
			document.body.appendChild(a);
			a.click();
			a.remove();
			URL.revokeObjectURL(url);
			showToast(`已导出报告：${res.filename}`);
		} catch (err) {
			showToast(`导出失败：${err instanceof Error ? err.message : String(err)}`);
		}
	}

	async function handleChangeNodeStatus(nodeId: string, nextStatus: string) {
		if (!activeWsId) return;
		try {
			const res = await api.updateOpsNode(activeWsId, nodeId, { status: nextStatus });
			setOpsGraph(res.graph);
			showToast("节点状态已更新");
		} catch (err) {
			showToast(`更新失败：${err instanceof Error ? err.message : String(err)}`);
		}
	}

	async function handleDeleteNode(nodeId: string) {
		if (!activeWsId) return;
		try {
			const res = await api.deleteOpsNode(activeWsId, nodeId);
			setOpsGraph(res.graph);
			setSelectedOpsNodeId(null);
			showToast("节点已删除");
		} catch (err) {
			showToast(`删除失败：${err instanceof Error ? err.message : String(err)}`);
		}
	}

	const stats = opsGraph?.stats;

	return (
		<section
			className={`ops-panel${opsOpen ? "" : " collapsed"}${opsFullscreen ? " fullscreen" : ""}`}
			id="opsGraphPanel"
		>
			{!opsFullscreen && <div className="resize-handle resize-handle-left" onMouseDown={onStartResize} />}
			<div className="ops-panel-inner">
				<div className="ops-header">
					<div className="ops-header-left">
						<strong className="ops-title">作战图谱</strong>
						{stats && (
							<div className="ops-kpi-row">
								<span className="badge">资产 {stats.assetsCovered}/{stats.assetsTotal}</span>
								<span className="badge">待测 {stats.intentsOpen}</span>
								<span className={`badge ${stats.findingsConfirmed > 0 ? "danger" : ""}`}>
									漏洞 {stats.findingsConfirmed}
								</span>
								<span className="badge ok">阶段报告 {stats.reportsTotal}</span>
							</div>
						)}
					</div>

					<div className="ops-header-actions">
						{opsViewMode === "all" && (
							<button
								type="button"
								id="btnOpsToggleSteps"
								className={`btn-xs${showStepNodes ? " active" : ""}`}
								title="默认仅展示关键路径（范围 → 资产 → 意图 → 漏洞 → 报告），点击展开全部过程步骤节点"
								onClick={() => setShowStepNodes((v) => !v)}
							>
								{showStepNodes ? "折叠步骤节点" : `显示步骤 (${stats?.stepsTotal ?? 0})`}
							</button>
						)}
						<button
							type="button"
							id="btnOpsAutoLayout"
							className="btn-xs"
							onClick={() => setLayoutSeed((n) => n + 1)}
						>
							自动排布
						</button>
						<button
							type="button"
							id="btnOpsFullscreen"
							className="btn-xs"
							onClick={toggleOpsFullscreen}
						>
							{opsFullscreen ? "分屏视图" : "全屏展开"}
						</button>
						<button type="button" id="btnExportMd" className="btn-xs" onClick={() => handleExport("markdown")}>
							导出 MD
						</button>
						<button type="button" id="btnExportSarif" className="btn-xs" onClick={() => handleExport("sarif")}>
							SARIF
						</button>
						<button type="button" id="btnCloseOps" className="btn-xs" onClick={closeOps}>
							关闭
						</button>
					</div>
				</div>

				<div
					id="opsPhaseStepper"
					style={{
						display: "flex",
						alignItems: "center",
						justifyContent: "space-between",
						gap: "8px",
						padding: "6px 12px",
						borderBottom: "1px solid var(--border)",
						flexWrap: "wrap",
					}}
				>
					<div style={{ display: "flex", alignItems: "center", gap: "4px", flexWrap: "wrap" }}>
						{(
							[
								["recon", "1. 信息收集"],
								["attack_surface", "2. 攻击面建模"],
								["exploitation", "3. 定向验证"],
								["verification", "4. 独立复核"],
								["reporting", "5. 报告交付"],
							] as Array<[PentestPhase, string]>
						).map(([phaseId, label], idx) => {
							const phasesOrder: PentestPhase[] = ["recon", "attack_surface", "exploitation", "verification", "reporting"];
							const curIdx = phasesOrder.indexOf(opsGraph?.currentPhase || "recon");
							const isCurrent = idx === curIdx;
							const isDone = idx < curIdx;
							return (
								<button
									key={phaseId}
									type="button"
									className={`btn-xs${isCurrent ? " active" : ""}`}
									style={isDone ? { opacity: 0.85, borderColor: "rgba(74, 222, 128, 0.4)" } : undefined}
									title="点击切换当前渗透阶段（同步更新所有智能体的共享战情纪律）"
									onClick={async () => {
										if (!activeWsId) return;
										try {
											const res = await api.setOpsPhase(activeWsId, phaseId);
											setOpsGraph(res.graph);
											showToast(`当前渗透阶段已切换为：${label}`);
										} catch (err) {
											showToast(`切换阶段失败：${err instanceof Error ? err.message : String(err)}`);
										}
									}}
								>
									{isDone ? "[完成] " : ""}{label}
								</button>
							);
						})}
					</div>
					<button
						type="button"
						id="btnLaunchPentestCampaign"
						className="btn-primary"
						disabled={!activeWsId || campaignBusy}
						title="启动标准五阶段 DAG 渗透协同流程（侦察/白盒并行 -> 定向验证 -> 独立复核 -> 图谱报告落盘）"
						onClick={async () => {
							if (!activeWsId) return;
							setCampaignBusy(true);
							try {
								const res = await api.launchOpsCampaign(activeWsId, { sessionId: activeSessionId });
								setWorkflows((prev) => [res.run, ...prev.filter((w) => w.id !== res.run.id)]);
								showToast("已启动标准五阶段 DAG 渗透流程，各阶段进展将实时写入作战图谱");
								togglePanel("workflows");
							} catch (err) {
								showToast(`启动失败：${err instanceof Error ? err.message : String(err)}`);
							} finally {
								setCampaignBusy(false);
							}
						}}
					>
						{campaignBusy ? "启动中..." : "▶ 启动五阶段渗透"}
					</button>
				</div>

				<div className="ops-view-tabs">
					<button
						type="button"
						id="opsTabAll"
						className={`preview-mode-btn${opsViewMode === "all" ? " active" : ""}`}
						onClick={() => setOpsViewMode("all")}
					>
						全链路总览
					</button>
					<button
						type="button"
						id="opsTabRecon"
						className={`preview-mode-btn${opsViewMode === "recon" ? " active" : ""}`}
						onClick={() => setOpsViewMode("recon")}
					>
						信息收集范围图
					</button>
					<button
						type="button"
						id="opsTabCampaign"
						className={`preview-mode-btn${opsViewMode === "campaign" ? " active" : ""}`}
						onClick={() => setOpsViewMode("campaign")}
					>
						推进拓扑图
					</button>
					<button
						type="button"
						id="opsTabManage"
						className={`preview-mode-btn${opsViewMode === "manage" ? " active" : ""}`}
						onClick={() => setOpsViewMode("manage")}
					>
						资产与范围设定
					</button>
				</div>

				{opsOpen && opsGraph && activeWsId && (
					<div className="ops-body">
						{opsViewMode === "manage" ? (
							<div className="ops-manage-scroll">
								<OpsScopeManager
									workspaceId={activeWsId}
									graph={opsGraph}
									onSelectNode={(id) => setSelectedOpsNodeId(id)}
								/>
							</div>
						) : (
							<div className="ops-canvas-wrap">
								<ReactFlow
									key={`${activeWsId}-${opsViewMode}-${layoutSeed}`}
									nodes={flowElements.nodes}
									edges={flowElements.edges}
									nodeTypes={NODE_TYPES}
									fitView
									minZoom={0.25}
									maxZoom={1.6}
									proOptions={{ hideAttribution: true }}
									onNodeClick={(_ev, node) => setSelectedOpsNodeId(node.id)}
									onPaneClick={() => setSelectedOpsNodeId(null)}
								>
									<Background gap={18} size={1} color="rgba(255,255,255,0.06)" />
									<Controls showInteractive={false} />
									<MiniMap
										pannable
										zoomable
										nodeColor={(n) => {
											const t = (n.data as { raw?: OpsNode } | undefined)?.raw?.node_type;
											if (t === "finding") return "#ef4444";
											if (t === "report") return "#4ade80";
											if (t === "asset") return "#60a5fa";
											if (t === "intent") return "#f59e0b";
											return "#94a3b8";
										}}
									/>
								</ReactFlow>
							</div>
						)}

						{selectedNode && opsViewMode !== "manage" && (
							<aside className="ops-drawer" id="opsNodeDrawer">
								<div className="ops-drawer-header">
									<div>
										<div className="mono-sm">
											{selectedNode.node_type} / {selectedNode.subtype || "-"}
										</div>
										<strong style={{ fontSize: "13.5px" }}>{selectedNode.label}</strong>
									</div>
									<button
										type="button"
										className="btn-xs"
										onClick={() => setSelectedOpsNodeId(null)}
									>
										收起
									</button>
								</div>

								<div className="ops-drawer-meta">
									<label className="form-field" style={{ flex: 1 }}>
										<span>节点状态</span>
										<select
											id="opsNodeStatusSelect"
											className="select-control"
											value={selectedNode.status}
											onChange={(e) => handleChangeNodeStatus(selectedNode.id, e.target.value)}
										>
											{(STATUS_OPTIONS_BY_TYPE[selectedNode.node_type] || [["pending", "待处理"]]).map(
												([val, text]) => (
													<option key={val} value={val}>
														{text}
													</option>
												),
											)}
										</select>
									</label>
								</div>

								{selectedNode.summary && (
									<div className="inspector-card" style={{ padding: "8px 10px" }}>
										<span className="mono-sm" style={{ color: "var(--text)" }}>{selectedNode.summary}</span>
									</div>
								)}

								<div className="ops-drawer-content">
									{selectedNode.body_md ? (
										<div
											className="markdown-body"
											dangerouslySetInnerHTML={{ __html: renderMarkdownSafe(selectedNode.body_md) }}
										/>
									) : (
										<span className="mono-sm">该节点暂无附加正文或证据文档。</span>
									)}
								</div>

								{selectedNode.node_type === "finding" && (() => {
									type FindingReceipt = { reproCommand?: string; reproHttpUrl?: string; expectedIndicator?: string };
									let receipt: FindingReceipt | null = null;
									try {
										const meta = JSON.parse(selectedNode.meta_json || "{}") as { receipt?: FindingReceipt };
										receipt = meta.receipt ?? null;
									} catch {
										receipt = null;
									}
									const handleRetest = () => {
										const parts = [
											`请委派 verifier 子代理对漏洞节点 [${selectedNode.id}]「${selectedNode.label}」执行最小化一键复测：`,
											receipt?.reproHttpUrl ? `- 目标 URL：${receipt.reproHttpUrl}` : null,
											receipt?.reproCommand ? `- 复现命令：${receipt.reproCommand}` : null,
											receipt?.expectedIndicator ? `- 预期命中特征：${receipt.expectedIndicator}` : null,
											"请严格核实是否仍可复现，并使用 ops_finding_upsert 更新其 status（verified_poc 或 false_positive）与最新证据。",
										].filter(Boolean);
										queueComposerDraft(parts.join("\n"));
										showToast("已生成漏洞复测指令并填入输入框，按回车即可执行");
									};
									return (
										<div className="inspector-card" style={{ padding: "8px 10px", gap: "6px" }}>
											<div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
												<span className="badge ok">复现回执 (Receipt)</span>
												<button type="button" id="btnOpsRetestFinding" className="btn-primary" onClick={handleRetest}>
													一键复测
												</button>
											</div>
											{receipt?.reproHttpUrl && <div className="mono-sm">URL: {receipt.reproHttpUrl}</div>}
											{receipt?.reproCommand && <pre className="box-body" style={{ margin: 0 }}>{receipt.reproCommand}</pre>}
											{receipt?.expectedIndicator && <div className="mono-sm">预期特征: {receipt.expectedIndicator}</div>}
										</div>
									);
								})()}

								<div className="ops-drawer-actions">
									<button
										type="button"
										id="btnOpsDiveNode"
										className="btn-primary"
										onClick={() => {
											queueComposerDraft(
												`请围绕作战图谱节点 [${selectedNode.label}]（类型：${selectedNode.node_type}，当前状态：${selectedNode.status}）继续深入分析与验证，并将发现结果实时更新回作战图谱。`,
											);
											if (opsFullscreen) toggleOpsFullscreen();
											showToast("已填入针对该节点的指令到输入框");
										}}
									>
										指派 AI 深挖
									</button>
									{selectedNode.node_type !== "scope" && (
										<button
											type="button"
											id="btnOpsDeleteNode"
											className="btn-danger"
											onClick={() => handleDeleteNode(selectedNode.id)}
										>
											删除节点
										</button>
									)}
								</div>
							</aside>
						)}
					</div>
				)}
			</div>
		</section>
	);
}

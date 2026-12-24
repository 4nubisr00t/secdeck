import { useState, type CSSProperties, type FormEvent } from "react";
import {
	Activity,
	Braces,
	Check,
	ChevronRight,
	ChevronUp,
	CircleCheck,
	CircleExclamationPoint,
	CircleX,
	Copy,
	LoaderCircle,
	PlugZap,
	Plus,
	RefreshCw,
	Search,
	Server,
	Sparkles,
	Stethoscope,
	Trash,
	Upload,
	X,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { api } from "../../api";
import { useWorkbenchStore } from "../../stores/useWorkbenchStore";
import type {
	McpDiagnosticCheck,
	McpDiagnosticReport,
	McpErrorCategory,
	McpPreset,
	McpServerState,
} from "../../types";

function SectionIcon({ icon: Icon }: { icon: LucideIcon }) {
	return (
		<span className="settings-section-icon">
			<Icon size={14} strokeWidth={1.65} aria-hidden="true" />
		</span>
	);
}

const ICON_BTN_STYLE: CSSProperties = {
	display: "inline-flex",
	alignItems: "center",
	gap: "5px",
};

/** 错误分类 → 中文标签（与 server/types-mcp.ts 的 McpErrorCategory 一一对应）。 */
const ERROR_CATEGORY_LABELS: Record<McpErrorCategory, string> = {
	spawn_failed: "启动失败",
	protocol_error: "协议错误",
	timeout: "超时",
	auth_failed: "鉴权失败",
	network_error: "网络不可达",
	process_exited: "进程退出",
	invalid_config: "配置无效",
	unknown: "未知错误",
};

/** 诊断步骤 → 中文标签；未知步骤原样回退显示 step 本身。 */
const DIAGNOSTIC_STEP_LABELS: Record<string, string> = {
	command_path: "命令/路径存在性",
	wsl_bridge: "WSL 桥接",
	host_port: "宿主机监听端口",
	runtime_deps: "运行时依赖",
	protocol_handshake: "协议握手与 stdout 检查",
	port_hint: "端口提示",
};

type ProbeTone = "" | "ok" | "warn" | "danger";

interface ProbeBadgeView {
	tone: ProbeTone;
	label: string;
}

/** 统一探测徽标映射：严格只有 probeStatus === "connected" 使用绿色。 */
function probeBadgeView(st: McpServerState): ProbeBadgeView {
	const enabled = st.server.enabled === 1;
	const disabledSuffix = enabled ? "" : "（已停用）";
	switch (st.probeStatus) {
		case "connected":
			return {
				tone: "ok",
				label: `已连通 · ${st.latencyMs ?? "-"}ms · ${st.toolCount ?? 0} 工具${disabledSuffix}`,
			};
		case "degraded":
			return { tone: "warn", label: `部分可用${disabledSuffix}` };
		case "error":
			return { tone: "danger", label: `连接失败${disabledSuffix}` };
		default:
			return { tone: "", label: `待验证${disabledSuffix}` };
	}
}

function errorCategoryLabel(category: McpErrorCategory | undefined): string {
	if (!category) return ERROR_CATEGORY_LABELS.unknown;
	return ERROR_CATEGORY_LABELS[category] ?? ERROR_CATEGORY_LABELS.unknown;
}

function diagnosticStepLabel(step: string): string {
	return DIAGNOSTIC_STEP_LABELS[step] ?? step;
}

function formatCheckedAt(iso: string): string {
	const ts = Date.parse(iso);
	if (!Number.isFinite(ts)) return iso;
	return new Date(ts).toLocaleTimeString();
}

interface ToolEntry {
	name: string;
	description?: string;
	summary?: string;
}

function summarizeInputSchema(schema?: Record<string, unknown>): string | undefined {
	if (!schema) return undefined;
	const required = Array.isArray(schema.required)
		? schema.required.filter((x): x is string => typeof x === "string" && x.length > 0)
		: [];
	return required.length > 0 ? `必填: ${required.join(", ")}` : "无必填参数";
}

/** 合并 tools（已连接的实时列表）与 discoveredTools（探测快照），按 name 去重。 */
function buildToolEntries(st: McpServerState): ToolEntry[] {
	const discovered = st.discoveredTools ?? [];
	const discoveredByName = new Map(discovered.map((d) => [d.name, d]));
	const liveTools = st.tools ?? [];
	const out: ToolEntry[] = [];
	const seen = new Set<string>();

	for (const tool of liveTools) {
		if (seen.has(tool.name)) continue;
		seen.add(tool.name);
		const preview = discoveredByName.get(tool.name);
		out.push({
			name: tool.name,
			description: tool.description ?? preview?.description,
			summary: preview?.inputSchemaSummary ?? summarizeInputSchema(tool.inputSchema),
		});
	}
	for (const preview of discovered) {
		if (seen.has(preview.name)) continue;
		seen.add(preview.name);
		out.push({
			name: preview.name,
			description: preview.description,
			summary: preview.inputSchemaSummary,
		});
	}
	return out;
}

const DIAGNOSTIC_STATUS_ICONS: Record<McpDiagnosticCheck["status"], LucideIcon> = {
	pass: CircleCheck,
	warn: CircleExclamationPoint,
	fail: CircleX,
};

export function McpSettingsTab() {
	const activeWsId = useWorkbenchStore((s) => s.activeWsId);
	const mcpServers = useWorkbenchStore((s) => s.mcpServers);
	const mcpPresets = useWorkbenchStore((s) => s.mcpPresets);
	const setMcpServers = useWorkbenchStore((s) => s.setMcpServers);
	const showToast = useWorkbenchStore((s) => s.showToast);

	const [formOpen, setFormOpen] = useState(false);
	const [jsonOpen, setJsonOpen] = useState(false);
	const [expandedTools, setExpandedTools] = useState<Record<string, boolean>>({});
	const [toolSearch, setToolSearch] = useState<Record<string, string>>({});
	const [probeBusy, setProbeBusy] = useState<Record<string, boolean>>({});
	const [diagnoseBusy, setDiagnoseBusy] = useState<Record<string, boolean>>({});
	const [diagnoseOpen, setDiagnoseOpen] = useState<Record<string, boolean>>({});
	const [diagnostics, setDiagnostics] = useState<Record<string, McpDiagnosticReport>>({});
	const [probeAllBusy, setProbeAllBusy] = useState(false);

	const [mcpName, setMcpName] = useState("");
	const [mcpTransport, setMcpTransport] = useState<"stdio" | "http">("stdio");
	const [mcpCommand, setMcpCommand] = useState("");
	const [mcpArgs, setMcpArgs] = useState("");
	const [mcpUrl, setMcpUrl] = useState("");
	const [mcpJsonText, setMcpJsonText] = useState("");

	const connectedCount = mcpServers.filter((s) => s.probeStatus === "connected").length;
	const unverifiedCount = mcpServers.filter((s) => s.probeStatus === "unverified").length;

	async function handleInstallPreset(preset: McpPreset) {
		if (!activeWsId) return;
		try {
			const res = await api.addMcpServer(activeWsId, {
				name: preset.name,
				transport: preset.transport,
				command: preset.command,
				args: preset.args,
				url: preset.url,
			});
			setMcpServers((prev) => [...prev, res.server]);
			showToast(`已添加 MCP：${preset.name}`);
		} catch (err) {
			showToast(`添加预设失败：${err instanceof Error ? err.message : String(err)}`);
		}
	}

	async function handleAddMcp(e: FormEvent) {
		e.preventDefault();
		if (!activeWsId || !mcpName.trim()) return;
		try {
			const args = mcpArgs.trim() ? mcpArgs.trim().split(/\s+/) : [];
			const res = await api.addMcpServer(activeWsId, {
				name: mcpName.trim(),
				transport: mcpTransport,
				command: mcpTransport === "stdio" ? mcpCommand.trim() : undefined,
				args: mcpTransport === "stdio" ? args : undefined,
				url: mcpTransport === "http" ? mcpUrl.trim() : undefined,
			});
			setMcpServers((prev) => [...prev, res.server]);
			setMcpName("");
			setMcpCommand("");
			setMcpArgs("");
			setMcpUrl("");
			showToast(`MCP ${res.server.server.name}：${probeBadgeView(res.server).label}`);
		} catch (err) {
			showToast(`添加 MCP 失败：${err instanceof Error ? err.message : String(err)}`);
		}
	}

	async function handleImportJson() {
		if (!activeWsId || !mcpJsonText.trim()) return;
		try {
			const res = await api.importMcpJson(activeWsId, mcpJsonText);
			setMcpServers(() => res.servers);
			setMcpJsonText("");
			setJsonOpen(false);
			showToast(`成功导入 ${res.added.length} 个 MCP 服务`);
		} catch (err) {
			showToast(err instanceof Error ? err.message : "JSON 导入失败");
		}
	}

	async function handleToggleServer(st: McpServerState, enabled: boolean) {
		try {
			const res = await api.toggleMcpServer(st.server.id, enabled);
			setMcpServers((prev) => prev.map((s) => (s.server.id === st.server.id ? res.server : s)));
			showToast(`MCP ${st.server.name}：${enabled ? "已启用" : "已停用"}`);
		} catch (err) {
			showToast(`切换 MCP 失败：${err instanceof Error ? err.message : String(err)}`);
		}
	}

	async function handleReconnectServer(st: McpServerState) {
		try {
			const res = await api.reconnectMcpServer(st.server.id);
			setMcpServers((prev) => prev.map((s) => (s.server.id === st.server.id ? res.server : s)));
			showToast(`MCP ${st.server.name}：${probeBadgeView(res.server).label}`);
		} catch (err) {
			showToast(`重连失败：${err instanceof Error ? err.message : String(err)}`);
		}
	}

	async function handleProbeServer(st: McpServerState) {
		const id = st.server.id;
		setProbeBusy((prev) => ({ ...prev, [id]: true }));
		try {
			const res = await api.probeMcpServer(id);
			setMcpServers((prev) => prev.map((s) => (s.server.id === id ? res.server : s)));
			const view = probeBadgeView(res.server);
			const err = res.server.lastError;
			showToast(
				err
					? `MCP ${res.server.server.name}：${view.label} · ${errorCategoryLabel(err.category)}：${err.message}`
					: `MCP ${res.server.server.name}：${view.label}`,
			);
		} catch (err) {
			showToast(`探测失败：${err instanceof Error ? err.message : String(err)}`);
		} finally {
			setProbeBusy((prev) => ({ ...prev, [id]: false }));
		}
	}

	async function handleProbeAll() {
		if (!activeWsId) return;
		setProbeAllBusy(true);
		try {
			const res = await api.probeAllMcpServers(activeWsId);
			setMcpServers(() => res.result.items);
			showToast(
				`探测完成：连通 ${res.result.okCount} / 失败 ${res.result.failCount} / 跳过 ${res.result.skipped}（${res.result.durationMs}ms）`,
			);
		} catch (err) {
			showToast(`全部探测失败：${err instanceof Error ? err.message : String(err)}`);
		} finally {
			setProbeAllBusy(false);
		}
	}

	async function handleDiagnoseServer(st: McpServerState) {
		const id = st.server.id;
		const alreadyOpen = Boolean(diagnoseOpen[id]) && Boolean(diagnostics[id]);
		if (alreadyOpen) {
			setDiagnoseOpen((prev) => ({ ...prev, [id]: false }));
			return;
		}
		setDiagnoseBusy((prev) => ({ ...prev, [id]: true }));
		try {
			const res = await api.diagnoseMcpServer(id);
			setDiagnostics((prev) => ({ ...prev, [id]: res.report }));
			setDiagnoseOpen((prev) => ({ ...prev, [id]: true }));
			showToast(
				`${st.server.name} 诊断：${res.report.ok ? "通过" : "发现问题"} · ${res.report.summary}`,
			);
		} catch (err) {
			showToast(`诊断失败：${err instanceof Error ? err.message : String(err)}`);
		} finally {
			setDiagnoseBusy((prev) => ({ ...prev, [id]: false }));
		}
	}

	async function handleCopyFixHint(text: string) {
		try {
			await navigator.clipboard.writeText(text);
			showToast("已复制修复命令");
		} catch {
			// 剪贴板不可用时静默忽略，用户仍可手动选中复制
		}
	}

	async function handleDeleteServer(st: McpServerState) {
		try {
			await api.deleteMcpServer(st.server.id);
			setMcpServers((prev) => prev.filter((s) => s.server.id !== st.server.id));
			setDiagnostics((prev) => {
				const next = { ...prev };
				delete next[st.server.id];
				return next;
			});
			showToast(`已移除 MCP：${st.server.name}`);
		} catch (err) {
			showToast(`移除失败：${err instanceof Error ? err.message : String(err)}`);
		}
	}

	async function handleSetDisabledTools(st: McpServerState, disabledTools: string[]) {
		try {
			const res = await api.setMcpDisabledTools(st.server.id, disabledTools);
			setMcpServers((prev) => prev.map((s) => (s.server.id === st.server.id ? res.server : s)));
		} catch (err) {
			showToast(`更新工具开关失败：${err instanceof Error ? err.message : String(err)}`);
		}
	}

	async function handleToggleTool(
		st: McpServerState,
		toolName: string,
		currentlyEnabled: boolean,
	) {
		const disabledSet = new Set(st.disabledTools || []);
		const nextDisabled = currentlyEnabled
			? [...disabledSet, toolName]
			: [...disabledSet].filter((x) => x !== toolName);
		await handleSetDisabledTools(st, nextDisabled);
	}

	return (
		<>
			<section className="settings-section-card" id="mcpServersCard">
				<div className="settings-section-head">
					<div className="settings-section-title">
						<SectionIcon icon={Server} />
						<span>当前工作区 MCP 服务</span>
					</div>
					<div className="settings-section-actions">
						{unverifiedCount > 0 && (
							<span className="badge" title="尚未真实探测的服务，状态未知">
								待验证 {unverifiedCount}
							</span>
						)}
						<span className={`badge${connectedCount > 0 ? " ok" : ""}`}>
							已连通 {connectedCount} / {mcpServers.length}
						</span>
						<button
							type="button"
							id="btnProbeAllMcp"
							className="btn-xs"
							style={ICON_BTN_STYLE}
							disabled={probeAllBusy || mcpServers.length === 0 || !activeWsId}
							title="并发探测全部启用的 MCP 服务，仅统计真实握手结果"
							onClick={() => void handleProbeAll()}
						>
							{probeAllBusy ? (
								<LoaderCircle
									size={12}
									strokeWidth={1.65}
									aria-hidden="true"
									className="mcp-spin"
								/>
							) : (
								<Activity size={12} strokeWidth={1.65} aria-hidden="true" />
							)}
							{probeAllBusy ? "探测中…" : "全部探测"}
						</button>
					</div>
				</div>
				<div className="settings-section-desc">
					管理当前工作区的 stdio / HTTP 服务；启停即时生效，展开后可逐项过滤工具。
					「待验证」表示该服务仅登记未真实握手，状态未知——点「探测」后才会出现已连通 / 连接失败等真实结论。
				</div>

				{mcpServers.length === 0 ? (
					<div className="settings-section-desc">
						当前工作区尚未添加 MCP 服务，可从下方预设安装或手动新增；新增后建议先「探测」确认真实可用。
					</div>
				) : (
					<div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
						{mcpServers.map((st) => {
							const disabledSet = new Set(st.disabledTools || []);
							const toolEntries = buildToolEntries(st);
							const enabledToolCount = toolEntries.filter(
								(t) => !disabledSet.has(t.name),
							).length;
							const expanded = Boolean(expandedTools[st.server.id]);
							const isEnabled = st.server.enabled === 1;
							const probeView = probeBadgeView(st);
							const dotClass = isEnabled && probeView.tone ? ` ${probeView.tone}` : "";
							const diagnoseOpenNow =
								Boolean(diagnoseOpen[st.server.id]) &&
								Boolean(diagnostics[st.server.id]);
							const report = diagnostics[st.server.id];
							const probing = Boolean(probeBusy[st.server.id]);
							const diagnosing = Boolean(diagnoseBusy[st.server.id]);
							const searchTerm = toolSearch[st.server.id] ?? "";
							const normalizedQuery = searchTerm.trim().toLowerCase();
							const visibleTools = normalizedQuery
								? toolEntries.filter(
										(t) =>
											t.name.toLowerCase().includes(normalizedQuery) ||
											(t.description || "")
												.toLowerCase()
												.includes(normalizedQuery),
									)
								: toolEntries;
							const endpoint =
								st.server.transport === "stdio"
									? `${st.server.command || ""} ${st.server.args_json || ""}`.trim()
									: st.server.url || "";
							const lastError = st.lastError;
							return (
								<div
									key={st.server.id}
									id={`mcpRow-${st.server.id}`}
									className="mcp-row"
									style={{
										flexDirection: "column",
										alignItems: "stretch",
										gap: "8px",
									}}
								>
									<div style={{ display: "flex", alignItems: "center", gap: "10px", minWidth: 0 }}>
										<span
											className={`status-dot${dotClass}`}
											aria-hidden="true"
										/>
										<div className="mcp-row-main">
											<div className="mcp-row-head">
												<span className="mcp-row-name">{st.server.name}</span>
												<span className="badge">{st.server.transport}</span>
												<span
													id={`mcpProbeBadge-${st.server.id}`}
													className={`badge${probeView.tone ? ` ${probeView.tone}` : ""}`}
												>
													{probeView.label}
												</span>
												{!isEnabled && <span className="badge">已停用</span>}
											</div>
											<div className="mcp-row-path">{endpoint || "(未配置端点)"}</div>
											{lastError && (
												<div className="mcp-row-err">
													<span className="mcp-row-err-cat">
														{errorCategoryLabel(lastError.category)}
													</span>
													<span className="mono-sm">{lastError.message}</span>
												</div>
											)}
											{!lastError && st.error && (
												<div className="mono-sm" style={{ color: "var(--danger)" }}>
													{st.error}
												</div>
											)}
										</div>
										<div className="mcp-row-actions">
											<button
												type="button"
												id={`btnProbeMcp-${st.server.id}`}
												className="btn-xs"
												style={ICON_BTN_STYLE}
												disabled={probing}
												title="真实握手探测：initialize → tools/list"
												onClick={() => void handleProbeServer(st)}
											>
												{probing ? (
													<LoaderCircle
														size={12}
														strokeWidth={1.65}
														aria-hidden="true"
														className="mcp-spin"
													/>
												) : (
													<Activity size={12} strokeWidth={1.65} aria-hidden="true" />
												)}
												{probing ? "探测中" : "探测"}
											</button>
											<button
												type="button"
												id={`btnDiagnoseMcp-${st.server.id}`}
												className={`btn-xs${diagnoseOpenNow ? " active" : ""}`}
												style={ICON_BTN_STYLE}
												disabled={diagnosing}
												aria-expanded={diagnoseOpenNow}
												title="分步诊断命令/端口/依赖/握手"
												onClick={() => void handleDiagnoseServer(st)}
											>
												{diagnosing ? (
													<LoaderCircle
														size={12}
														strokeWidth={1.65}
														aria-hidden="true"
														className="mcp-spin"
													/>
												) : (
													<Stethoscope size={12} strokeWidth={1.65} aria-hidden="true" />
												)}
												{diagnosing ? "诊断中" : "诊断"}
											</button>
											<button
												type="button"
												id={`btnReconnectMcp-${st.server.id}`}
												className="btn-xs"
												style={ICON_BTN_STYLE}
												onClick={() => void handleReconnectServer(st)}
											>
												<RefreshCw size={12} strokeWidth={1.65} aria-hidden="true" />
												重连
											</button>
											{toolEntries.length > 0 && (
												<button
													type="button"
													id={`btnExpandMcpTools-${st.server.id}`}
													className="btn-xs"
													style={ICON_BTN_STYLE}
													aria-expanded={expanded}
													onClick={() =>
														setExpandedTools((prev) => ({
															...prev,
															[st.server.id]: !prev[st.server.id],
														}))
													}
												>
													{expanded ? (
														<ChevronUp size={12} strokeWidth={1.65} aria-hidden="true" />
													) : (
														<ChevronRight size={12} strokeWidth={1.65} aria-hidden="true" />
													)}
													{expanded
														? "收起工具"
														: `工具 ${enabledToolCount}/${toolEntries.length}`}
												</button>
											)}
											<button
												type="button"
												role="switch"
												aria-checked={isEnabled}
												aria-label={`${isEnabled ? "停用" : "启用"} MCP 服务 ${st.server.name}`}
												id={`btnToggleMcp-${st.server.id}`}
												className="ui-switch ui-switch-sm"
												onClick={() => void handleToggleServer(st, !isEnabled)}
											/>
											<button
												type="button"
												className="btn-xs"
												style={{ ...ICON_BTN_STYLE, color: "var(--danger)" }}
												onClick={() => void handleDeleteServer(st)}
											>
												<Trash size={12} strokeWidth={1.65} aria-hidden="true" />
												删除
											</button>
										</div>
									</div>

									{diagnoseOpenNow && report && (
										<div className="mcp-diagnose-panel" id={`mcpDiagnosePanel-${st.server.id}`}>
											<div className="mcp-diagnose-summary">
												<span className={`badge ${report.ok ? "ok" : "danger"}`}>
													{report.ok ? "诊断通过" : "发现问题"}
												</span>
												<span className="mcp-diagnose-summary-text">{report.summary}</span>
												<span className="mcp-diagnose-time">
													{report.transport} · {formatCheckedAt(report.checkedAt)}
												</span>
											</div>
											{report.checks.map((check, idx) => {
												const StatusIcon = DIAGNOSTIC_STATUS_ICONS[check.status];
												return (
													<div
														key={`${st.server.id}-${check.step}-${idx}`}
														className={`mcp-diagnose-check ${check.status}`}
													>
														<span className="mcp-diagnose-icon">
															<StatusIcon
																size={13}
																strokeWidth={1.75}
																aria-hidden="true"
															/>
														</span>
														<div className="mcp-diagnose-check-main">
															<div className="mcp-diagnose-check-head">
																<span className="mcp-diagnose-step">
																	{diagnosticStepLabel(check.step)}
																</span>
																<code className="mono-sm">{check.step}</code>
															</div>
															<div className="mcp-diagnose-detail">{check.detail}</div>
															{check.fixHint && (
																<code
																	className="mcp-diagnose-fix"
																	role="button"
																	tabIndex={0}
																	title="点击复制修复命令"
																	onClick={() => void handleCopyFixHint(check.fixHint as string)}
																	onKeyDown={(e) => {
																		if (e.key === "Enter" || e.key === " " || e.key === "Spacebar") {
																			e.preventDefault();
																			void handleCopyFixHint(check.fixHint as string);
																		}
																	}}
																>
																	<span className="mcp-diagnose-fix-text">{check.fixHint}</span>
																	<Copy size={11} strokeWidth={1.75} aria-hidden="true" />
																</code>
															)}
														</div>
													</div>
												);
											})}
										</div>
									)}

									{expanded && toolEntries.length > 0 && (
										<div className="mcp-tool-preview">
											<div className="mcp-tool-preview-head">
												<span className="mono-sm">
													工具级上下文过滤：已启用 {enabledToolCount} / {toolEntries.length}
												</span>
												<div style={{ display: "flex", gap: "4px" }}>
													<button
														type="button"
														className="btn-xs"
														style={ICON_BTN_STYLE}
														onClick={() => void handleSetDisabledTools(st, [])}
													>
														<Check size={11} strokeWidth={1.65} aria-hidden="true" />
														全开
													</button>
													<button
														type="button"
														className="btn-xs"
														style={ICON_BTN_STYLE}
														onClick={() =>
															void handleSetDisabledTools(
																st,
																toolEntries.map((t) => t.name),
															)
														}
													>
														<X size={11} strokeWidth={1.65} aria-hidden="true" />
														全关
													</button>
												</div>
											</div>
											<div className="mcp-tool-search">
												<Search size={12} strokeWidth={1.65} aria-hidden="true" />
												<input
													id={`mcpToolSearch-${st.server.id}`}
													className="input-control mcp-tool-search-input"
													value={searchTerm}
													placeholder="搜索工具名或描述…"
													onChange={(e) =>
														setToolSearch((prev) => ({
															...prev,
															[st.server.id]: e.target.value,
														}))
													}
												/>
											</div>
											{visibleTools.length === 0 ? (
												<div className="mcp-tool-empty">没有匹配的工具</div>
											) : (
												<div className="mcp-tool-list">
													{visibleTools.map((tool) => {
														const isOn = !disabledSet.has(tool.name);
														return (
															<div key={tool.name} className="mcp-tool-row">
																<div className="mcp-tool-main">
																	<div className="mcp-tool-head">
																		<code className="mcp-tool-name">{tool.name}</code>
																	</div>
																	{tool.description && (
																		<div className="mcp-tool-desc" title={tool.description}>
																			{tool.description}
																		</div>
																	)}
																	<div className="mcp-tool-schema">
																		{tool.summary || "无必填参数"}
																	</div>
																</div>
																<button
																	type="button"
																	role="switch"
																	aria-checked={isOn}
																	aria-label={`${isOn ? "停用" : "启用"}工具 ${tool.name}`}
																	id={`btnMcpTool-${st.server.id}-${tool.name}`}
																	data-mcp-tool={`${st.server.id}:${tool.name}`}
																	className="ui-switch ui-switch-sm"
																	onClick={() =>
																		void handleToggleTool(st, tool.name, isOn)
																	}
																/>
															</div>
														);
													})}
												</div>
											)}
										</div>
									)}
								</div>
							);
						})}
					</div>
				)}
			</section>

			<section className="settings-section-card" id="mcpPresetsCard">
				<div className="settings-section-head">
					<div className="settings-section-title">
						<SectionIcon icon={Sparkles} />
						<span>检测到的本地 MCP 预设</span>
					</div>
					<span className="badge">共 {mcpPresets.length} 个</span>
				</div>
				{mcpPresets.length === 0 ? (
					<div className="settings-section-desc">
						未检测到本地预设，可手动新增或粘贴 mcpServers JSON 批量导入。
					</div>
				) : (
					<div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
						{mcpPresets.map((preset) => {
							const alreadyAdded = mcpServers.some((s) => s.server.name === preset.name);
							return (
								<button
									key={preset.id}
									type="button"
									id={`btnInstallMcpPreset-${preset.id}`}
									className="btn-secondary"
									style={{
										...ICON_BTN_STYLE,
										maxWidth: "100%",
									}}
									title={preset.description}
									disabled={!preset.available || !activeWsId || alreadyAdded}
									onClick={() => void handleInstallPreset(preset)}
								>
									{alreadyAdded ? (
										<Check size={13} strokeWidth={1.65} aria-hidden="true" />
									) : preset.available ? (
										<Plus size={13} strokeWidth={1.65} aria-hidden="true" />
									) : (
										<X size={13} strokeWidth={1.65} aria-hidden="true" />
									)}
									<span style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis" }}>
										{alreadyAdded
											? `${preset.name}（已添加）`
											: preset.available
												? `一键安装 ${preset.name}`
												: `${preset.name}（未检测到文件）`}
									</span>
								</button>
							);
						})}
					</div>
				)}
			</section>

			<section className="settings-section-card" id="mcpAddSection">
				<div className="settings-section-head">
					<div className="settings-section-title">
						<SectionIcon icon={Plus} />
						<span>新增 MCP / JSON 导入</span>
					</div>
					<div className="settings-section-actions">
						<button
							type="button"
							id="btnToggleMcpForm"
							className={`btn-xs${formOpen ? " active" : ""}`}
							style={ICON_BTN_STYLE}
							aria-expanded={formOpen}
							onClick={() => setFormOpen((v) => !v)}
						>
							{formOpen ? (
								<ChevronUp size={12} strokeWidth={1.65} aria-hidden="true" />
							) : (
								<Plus size={12} strokeWidth={1.65} aria-hidden="true" />
							)}
							{formOpen ? "收起新增" : "新增 MCP"}
						</button>
						<button
							type="button"
							id="btnToggleMcpJson"
							className={`btn-xs${jsonOpen ? " active" : ""}`}
							style={ICON_BTN_STYLE}
							aria-expanded={jsonOpen}
							onClick={() => setJsonOpen((v) => !v)}
						>
							{jsonOpen ? (
								<ChevronUp size={12} strokeWidth={1.65} aria-hidden="true" />
							) : (
								<Braces size={12} strokeWidth={1.65} aria-hidden="true" />
							)}
							{jsonOpen ? "收起 JSON 导入" : "粘贴 mcpServers JSON"}
						</button>
					</div>
				</div>

				{!formOpen && !jsonOpen && (
					<div className="settings-section-desc">
						展开后可手动填写 stdio / HTTP 服务，或批量粘贴标准 mcpServers JSON。
					</div>
				)}

				{formOpen && (
					<form
						id="mcpAddForm"
						onSubmit={handleAddMcp}
						style={{
							display: "flex",
							flexDirection: "column",
							gap: "10px",
							paddingTop: "10px",
							borderTop: "1px solid var(--border)",
						}}
					>
						<div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
							<input
								id="mcpNameInput"
								className="input-control"
								style={{ flex: 1, minWidth: "180px" }}
								value={mcpName}
								onChange={(e) => setMcpName(e.target.value)}
								placeholder="服务名称（如 idapro-mcp）"
							/>
							<select
								id="mcpTransportSelect"
								className="select-control"
								style={{ width: "110px" }}
								value={mcpTransport}
								onChange={(e) => setMcpTransport(e.target.value as "stdio" | "http")}
							>
								<option value="stdio">stdio</option>
								<option value="http">http</option>
							</select>
						</div>
						{mcpTransport === "stdio" ? (
							<div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
								<input
									id="mcpCommandInput"
									className="input-control"
									style={{ flex: 1, minWidth: "160px" }}
									value={mcpCommand}
									onChange={(e) => setMcpCommand(e.target.value)}
									placeholder="启动命令（如 npx / node）"
								/>
								<input
									id="mcpArgsInput"
									className="input-control"
									style={{ flex: 1, minWidth: "160px" }}
									value={mcpArgs}
									onChange={(e) => setMcpArgs(e.target.value)}
									placeholder="参数列表（空格分隔）"
								/>
							</div>
						) : (
							<input
								id="mcpUrlInput"
								className="input-control"
								value={mcpUrl}
								onChange={(e) => setMcpUrl(e.target.value)}
								placeholder="http://127.0.0.1:8000/mcp"
							/>
						)}
						<div style={{ display: "flex", justifyContent: "flex-end" }}>
							<button
								type="submit"
								id="btnAddMcp"
								className="btn-primary"
								style={ICON_BTN_STYLE}
								disabled={!activeWsId || !mcpName.trim()}
							>
								<PlugZap size={13} strokeWidth={1.65} aria-hidden="true" />
								添加并连接
							</button>
						</div>
					</form>
				)}

				{jsonOpen && (
					<div
						id="mcpJsonImportCard"
						style={{
							display: "flex",
							flexDirection: "column",
							gap: "10px",
							paddingTop: "10px",
							borderTop: "1px solid var(--border)",
						}}
					>
						<div className="settings-section-desc">
							批量导入标准 mcpServers JSON，支持 stdio 与 HTTP 服务配置。
						</div>
						<textarea
							id="mcpJsonInput"
							className="input-control"
							rows={5}
							value={mcpJsonText}
							onChange={(e) => setMcpJsonText(e.target.value)}
							placeholder='{"mcpServers":{"my-tool":{"command":"node","args":["index.js"]}}}'
						/>
						<div style={{ display: "flex", justifyContent: "flex-end" }}>
							<button
								type="button"
								id="btnImportMcpJson"
								className="btn-primary"
								style={ICON_BTN_STYLE}
								disabled={!activeWsId || !mcpJsonText.trim()}
								onClick={() => void handleImportJson()}
							>
								<Upload size={13} strokeWidth={1.65} aria-hidden="true" />
								导入并连接
							</button>
						</div>
					</div>
				)}
			</section>
		</>
	);
}
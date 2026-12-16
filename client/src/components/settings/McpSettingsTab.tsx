import { useState, type CSSProperties, type FormEvent } from "react";
import {
	Braces,
	Check,
	ChevronRight,
	ChevronUp,
	PlugZap,
	Plus,
	RefreshCw,
	Server,
	Sparkles,
	Trash,
	Upload,
	X,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { api } from "../../api";
import { useWorkbenchStore } from "../../stores/useWorkbenchStore";
import type { McpPreset, McpServerState } from "../../types";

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

export function McpSettingsTab() {
	const activeWsId = useWorkbenchStore((s) => s.activeWsId);
	const mcpServers = useWorkbenchStore((s) => s.mcpServers);
	const mcpPresets = useWorkbenchStore((s) => s.mcpPresets);
	const setMcpServers = useWorkbenchStore((s) => s.setMcpServers);
	const showToast = useWorkbenchStore((s) => s.showToast);

	const [formOpen, setFormOpen] = useState(false);
	const [jsonOpen, setJsonOpen] = useState(false);
	const [expandedTools, setExpandedTools] = useState<Record<string, boolean>>({});

	const [mcpName, setMcpName] = useState("");
	const [mcpTransport, setMcpTransport] = useState<"stdio" | "http">("stdio");
	const [mcpCommand, setMcpCommand] = useState("");
	const [mcpArgs, setMcpArgs] = useState("");
	const [mcpUrl, setMcpUrl] = useState("");
	const [mcpJsonText, setMcpJsonText] = useState("");

	const connectedCount = mcpServers.filter((s) => s.connected).length;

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
			showToast(
				`MCP ${res.server.server.name}：${res.server.connected ? "连接成功" : "连接失败"}`,
			);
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
			setMcpServers((prev) =>
				prev.map((s) => (s.server.id === st.server.id ? res.server : s)),
			);
			showToast(`MCP ${st.server.name}：${enabled ? "已启用" : "已停用"}`);
		} catch (err) {
			showToast(`切换 MCP 失败：${err instanceof Error ? err.message : String(err)}`);
		}
	}

	async function handleReconnectServer(st: McpServerState) {
		try {
			const res = await api.reconnectMcpServer(st.server.id);
			setMcpServers((prev) =>
				prev.map((s) => (s.server.id === st.server.id ? res.server : s)),
			);
			showToast(`MCP ${st.server.name}：${res.server.connected ? "重连成功" : "重连失败"}`);
		} catch (err) {
			showToast(`重连失败：${err instanceof Error ? err.message : String(err)}`);
		}
	}

	async function handleDeleteServer(st: McpServerState) {
		try {
			await api.deleteMcpServer(st.server.id);
			setMcpServers((prev) => prev.filter((s) => s.server.id !== st.server.id));
			showToast(`已移除 MCP：${st.server.name}`);
		} catch (err) {
			showToast(`移除失败：${err instanceof Error ? err.message : String(err)}`);
		}
	}

	async function handleSetDisabledTools(st: McpServerState, disabledTools: string[]) {
		try {
			const res = await api.setMcpDisabledTools(st.server.id, disabledTools);
			setMcpServers((prev) =>
				prev.map((s) => (s.server.id === st.server.id ? res.server : s)),
			);
		} catch (err) {
			showToast(`更新工具开关失败：${err instanceof Error ? err.message : String(err)}`);
		}
	}

	async function handleToggleTool(st: McpServerState, toolName: string, isOn: boolean) {
		const disabledSet = new Set(st.disabledTools || []);
		const nextDisabled = isOn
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
						<span className={`badge ${connectedCount > 0 ? "ok" : ""}`}>
							已连接 {connectedCount} / {mcpServers.length}
						</span>
					</div>
				</div>
				<div className="settings-section-desc">
					管理当前工作区的 stdio / HTTP 服务；启停即时生效，展开后可逐项过滤工具。
				</div>

				{mcpServers.length === 0 ? (
					<div className="settings-section-desc">
						当前工作区尚未添加 MCP 服务，可从下方预设安装或手动新增。
					</div>
				) : (
					<div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
						{mcpServers.map((st) => {
							const disabledSet = new Set(st.disabledTools || []);
							const enabledToolCount = st.tools.filter((t) => !disabledSet.has(t.name)).length;
							const expanded = Boolean(expandedTools[st.server.id]);
							const isEnabled = st.server.enabled === 1;
							const statusClass = st.connected ? "ok" : isEnabled ? "danger" : "";
							const endpoint =
								st.server.transport === "stdio"
									? `${st.server.command || ""} ${st.server.args_json || ""}`.trim()
									: st.server.url || "";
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
											className={`status-dot${statusClass ? ` ${statusClass}` : ""}`}
											aria-hidden="true"
										/>
										<div className="mcp-row-main">
											<div className="mcp-row-head">
												<span className="mcp-row-name">{st.server.name}</span>
												<span className="badge">{st.server.transport}</span>
												<span
													className={`badge ${
														st.connected ? "ok" : isEnabled ? "danger" : ""
													}`}
												>
													{st.connected
														? `${st.tools.length} 个工具`
														: isEnabled
															? "连接异常"
															: "已停用"}
												</span>
											</div>
											<div className="mcp-row-path">{endpoint || "(未配置端点)"}</div>
											{st.error && (
												<div className="mono-sm" style={{ color: "var(--danger)" }}>
													{st.error}
												</div>
											)}
										</div>
										<div className="mcp-row-actions">
											{st.tools.length > 0 && (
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
														: `工具 ${enabledToolCount}/${st.tools.length}`}
												</button>
											)}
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

									{expanded && st.tools.length > 0 && (
										<div
											style={{
												display: "flex",
												flexDirection: "column",
												gap: "6px",
												paddingTop: "8px",
												borderTop: "1px solid var(--border)",
											}}
										>
											<div
												style={{
													display: "flex",
													alignItems: "center",
													justifyContent: "space-between",
													gap: "8px",
													flexWrap: "wrap",
												}}
											>
												<span className="mono-sm">
													工具级上下文过滤：已启用 {enabledToolCount} / {st.tools.length}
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
																st.tools.map((t) => t.name),
															)
														}
													>
														<X size={11} strokeWidth={1.65} aria-hidden="true" />
														全关
													</button>
												</div>
											</div>
											<div style={{ display: "flex", gap: "4px", flexWrap: "wrap" }}>
												{st.tools.map((tool) => {
													const isOn = !disabledSet.has(tool.name);
													return (
														<button
															key={tool.name}
															type="button"
															data-mcp-tool={`${st.server.id}:${tool.name}`}
															aria-pressed={isOn}
															className={`btn-xs toggle-pill${isOn ? " on" : ""}`}
															onClick={() => void handleToggleTool(st, tool.name, isOn)}
														>
															{tool.name}
														</button>
													);
												})}
											</div>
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

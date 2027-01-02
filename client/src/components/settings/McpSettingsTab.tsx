import { useEffect, useState, type FormEvent } from "react";
import { Activity, Braces, Check, ChevronUp, LoaderCircle, PlugZap, Plus, Server, Sparkles, Upload, X } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { api } from "../../api";
import { useWorkbenchStore } from "../../stores/useWorkbenchStore";
import type { McpDiagnosticReport, McpPreset, McpServerState } from "../../types";
import { McpServerRowCard } from "./mcp/McpServerRowCard";
import { errorCategoryLabel, probeBadgeView } from "./mcp/mcpHelpers";

function SectionIcon({ icon: Icon }: { icon: LucideIcon }) {
	return (
		<span className="settings-section-icon">
			<Icon size={14} strokeWidth={1.65} aria-hidden="true" />
		</span>
	);
}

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
	const [oauthBusy, setOauthBusy] = useState<Record<string, boolean>>({});
	const [oauthLinkById, setOauthLinkById] = useState<Record<string, string>>({});
	const [diagnoseOpen, setDiagnoseOpen] = useState<Record<string, boolean>>({});
	const [diagnostics, setDiagnostics] = useState<Record<string, McpDiagnosticReport>>({});
	const [probeAllBusy, setProbeAllBusy] = useState(false);

	const [mcpName, setMcpName] = useState("");
	const [mcpTransport, setMcpTransport] = useState<"stdio" | "http">("stdio");
	const [mcpCommand, setMcpCommand] = useState("");
	const [mcpArgs, setMcpArgs] = useState("");
	const [mcpEnvText, setMcpEnvText] = useState("");
	const [mcpUrl, setMcpUrl] = useState("");
	const [mcpHeadersText, setMcpHeadersText] = useState("");
	const [mcpJsonText, setMcpJsonText] = useState("");

	useEffect(() => {
		const onMessage = (ev: MessageEvent) => {
			if (ev.origin !== window.location.origin) return;
			const data = ev.data as { type?: string; ok?: boolean; serverId?: string; serverName?: string; toolCount?: number; error?: string } | undefined;
			if (!data || data.type !== "secdeck_mcp_oauth_complete") return;
			if (data.serverId) {
				setOauthBusy((prev) => ({ ...prev, [data.serverId as string]: false }));
				setOauthLinkById((prev) => { const next = { ...prev }; delete next[data.serverId as string]; return next; });
			}
			if (data.ok) {
				showToast(`MCP ${data.serverName || ""} OAuth 授权成功${typeof data.toolCount === "number" ? ` · ${data.toolCount} 工具` : ""}`);
				if (activeWsId) void api.listMcpServers(activeWsId).then((res) => setMcpServers(() => res.servers)).catch(() => {});
			} else {
				showToast(`MCP OAuth 授权失败：${data.error || "未知错误"}`);
			}
		};
		window.addEventListener("message", onMessage);
		return () => window.removeEventListener("message", onMessage);
	}, [activeWsId, setMcpServers, showToast]);

	const connectedCount = mcpServers.filter((s) => s.probeStatus === "connected").length;
	const unverifiedCount = mcpServers.filter((s) => s.probeStatus === "unverified").length;

	async function handleInstallPreset(preset: McpPreset) {
		if (!activeWsId) return;
		try {
			const res = await api.addMcpServer(activeWsId, {
				name: preset.name, transport: preset.transport, command: preset.command, args: preset.args, url: preset.url, is_global: true,
			});
			setMcpServers((prev) => [...prev, res.server]);
			showToast(`已添加 MCP：${preset.name}`);
		} catch (err) {
			showToast(`添加预设失败：${err instanceof Error ? err.message : String(err)}`);
		}
	}

	function parseStringRecord(text: string, label: string): Record<string, string> | null | undefined {
		if (!text.trim()) return undefined;
		try {
			const raw = JSON.parse(text);
			if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
				showToast(`${label}必须是 JSON 对象`);
				return null;
			}
			const out: Record<string, string> = {};
			for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
				if (typeof v === "string") out[k] = v;
			}
			return out;
		} catch (err) {
			showToast(`${label} JSON 解析失败：${err instanceof Error ? err.message : String(err)}`);
			return null;
		}
	}

	async function handleAddMcp(e: FormEvent) {
		e.preventDefault();
		if (!activeWsId || !mcpName.trim()) return;
		const parsedHeaders = mcpTransport === "http" ? parseStringRecord(mcpHeadersText, "请求头") : undefined;
		if (parsedHeaders === null) return;
		const parsedEnv = mcpTransport === "stdio" ? parseStringRecord(mcpEnvText, "环境变量") : undefined;
		if (parsedEnv === null) return;
		try {
			const res = await api.addMcpServer(activeWsId, {
				name: mcpName.trim(),
				transport: mcpTransport,
				command: mcpTransport === "stdio" ? mcpCommand.trim() : undefined,
				args: mcpTransport === "stdio" && mcpArgs.trim() ? mcpArgs.trim().split(/\s+/) : [],
				env: parsedEnv,
				url: mcpTransport === "http" ? mcpUrl.trim() : undefined,
				headers: parsedHeaders,
				is_global: true,
			});
			setMcpServers((prev) => [...prev, res.server]);
			setMcpName(""); setMcpCommand(""); setMcpArgs(""); setMcpEnvText(""); setMcpUrl(""); setMcpHeadersText("");
			showToast(
				res.server.oauth?.status === "needs_auth"
					? `MCP ${res.server.server.name} 已添加，需要 OAuth 授权登录`
					: `MCP ${res.server.server.name}：${probeBadgeView(res.server).label}`,
			);
		} catch (err) {
			showToast(`添加 MCP 失败：${err instanceof Error ? err.message : String(err)}`);
		}
	}

	async function handleStartOAuth(st: McpServerState) {
		const id = st.server.id;
		setOauthBusy((prev) => ({ ...prev, [id]: true }));
		try {
			const res = await api.startMcpOAuth(id, window.location.origin);
			setOauthLinkById((prev) => ({ ...prev, [id]: res.authorizeUrl }));
			const popup = window.open(res.authorizeUrl, `secdeck_mcp_oauth_${id}`, "width=580,height=740,noopener=no");
			if (!popup) {
				showToast("浏览器拦截了授权弹窗，请点击服务下方的「打开授权页面」链接完成登录");
				setOauthBusy((prev) => ({ ...prev, [id]: false }));
				return;
			}
			showToast(`已打开 ${st.server.name} OAuth 授权页，请在浏览器中完成登录…`);
			const pollTimer = window.setInterval(() => {
				if (popup.closed) {
					window.clearInterval(pollTimer);
					setOauthBusy((prev) => ({ ...prev, [id]: false }));
					if (activeWsId) void api.listMcpServers(activeWsId).then((list) => setMcpServers(() => list.servers)).catch(() => {});
				}
			}, 1000);
			window.setTimeout(() => window.clearInterval(pollTimer), 5 * 60 * 1000);
		} catch (err) {
			setOauthBusy((prev) => ({ ...prev, [id]: false }));
			showToast(`启动 OAuth 授权失败：${err instanceof Error ? err.message : String(err)}`);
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
			showToast(err ? `MCP ${res.server.server.name}：${view.label} · ${errorCategoryLabel(err.category)}：${err.message}` : `MCP ${res.server.server.name}：${view.label}`);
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
			showToast(`探测完成：连通 ${res.result.okCount} / 失败 ${res.result.failCount} / 跳过 ${res.result.skipped}（${res.result.durationMs}ms）`);
		} catch (err) {
			showToast(`全部探测失败：${err instanceof Error ? err.message : String(err)}`);
		} finally {
			setProbeAllBusy(false);
		}
	}

	async function handleDiagnoseServer(st: McpServerState) {
		const id = st.server.id;
		if (diagnoseOpen[id] && diagnostics[id]) {
			setDiagnoseOpen((prev) => ({ ...prev, [id]: false }));
			return;
		}
		setDiagnoseBusy((prev) => ({ ...prev, [id]: true }));
		try {
			const res = await api.diagnoseMcpServer(id);
			setDiagnostics((prev) => ({ ...prev, [id]: res.report }));
			setDiagnoseOpen((prev) => ({ ...prev, [id]: true }));
			showToast(`${st.server.name} 诊断：${res.report.ok ? "通过" : "发现问题"} · ${res.report.summary}`);
		} catch (err) {
			showToast(`诊断失败：${err instanceof Error ? err.message : String(err)}`);
		} finally {
			setDiagnoseBusy((prev) => ({ ...prev, [id]: false }));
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

	return (
		<>
			<section className="settings-section-card" id="mcpServersCard">
				<div className="settings-section-head">
					<div className="settings-section-title">
						<SectionIcon icon={Server} />
						<span>当前工作区 MCP 服务</span>
					</div>
					<div className="settings-section-actions">
						{unverifiedCount > 0 && <span className="badge" title="尚未真实探测的服务，状态未知">待验证 {unverifiedCount}</span>}
						<span className={`badge${connectedCount > 0 ? " ok" : ""}`}>已连通 {connectedCount} / {mcpServers.length}</span>
						<button type="button" id="btnProbeAllMcp" className="btn-xs" disabled={probeAllBusy || mcpServers.length === 0 || !activeWsId} title="并发探测全部启用的 MCP 服务，仅统计真实握手结果" onClick={() => void handleProbeAll()}>
							{probeAllBusy ? <LoaderCircle size={12} strokeWidth={1.65} aria-hidden="true" className="mcp-spin" /> : <Activity size={12} strokeWidth={1.65} aria-hidden="true" />}
							{probeAllBusy ? "探测中…" : "全部探测"}
						</button>
					</div>
				</div>
				<div className="settings-section-desc">
					管理当前工作区的 stdio / HTTP 服务；启停即时生效，展开后可逐项过滤工具。「待验证」表示该服务仅登记未真实握手——点「探测」后才会出现真实结论。
				</div>

				{mcpServers.length === 0 ? (
					<div className="settings-section-desc">当前工作区尚未添加 MCP 服务，可从下方预设安装或手动新增；新增后建议先「探测」确认真实可用。</div>
				) : (
					<div className="flex flex-col gap-2">
						{mcpServers.map((st) => (
							<McpServerRowCard
								key={st.server.id}
								state={st}
								expanded={Boolean(expandedTools[st.server.id])}
								diagnoseOpen={Boolean(diagnoseOpen[st.server.id]) && Boolean(diagnostics[st.server.id])}
								report={diagnostics[st.server.id]}
								probing={Boolean(probeBusy[st.server.id])}
								diagnosing={Boolean(diagnoseBusy[st.server.id])}
								oauthLoading={Boolean(oauthBusy[st.server.id])}
								oauthLink={oauthLinkById[st.server.id]}
								searchTerm={toolSearch[st.server.id] ?? ""}
								onSearchChange={(val) => setToolSearch((prev) => ({ ...prev, [st.server.id]: val }))}
								onToggleExpand={() => setExpandedTools((prev) => ({ ...prev, [st.server.id]: !prev[st.server.id] }))}
								onToggleGlobal={async () => {
									const nextGlobal = st.server.is_global !== 1;
									try {
										const r = await api.setMcpGlobal(st.server.id, nextGlobal);
										setMcpServers((prev) => prev.map((x) => (x.server.id === st.server.id ? r.server : x)));
										showToast(nextGlobal ? `${st.server.name} 已设为全局共享` : `${st.server.name} 已改为仅当前文件夹`);
									} catch (err) { showToast(`切换失败：${err instanceof Error ? err.message : String(err)}`); }
								}}
								onStartOAuth={() => void handleStartOAuth(st)}
								onDisconnectOAuth={async () => {
									try {
										const res = await api.disconnectMcpOAuth(st.server.id);
										setMcpServers((prev) => prev.map((s) => (s.server.id === st.server.id ? res.server : s)));
										showToast(`已断开 ${st.server.name} 的 OAuth 授权`);
									} catch (err) { showToast(`断开 OAuth 授权失败：${err instanceof Error ? err.message : String(err)}`); }
								}}
								onProbe={() => void handleProbeServer(st)}
								onDiagnose={() => void handleDiagnoseServer(st)}
								onReconnect={async () => {
									try {
										const res = await api.reconnectMcpServer(st.server.id);
										setMcpServers((prev) => prev.map((s) => (s.server.id === st.server.id ? res.server : s)));
										showToast(`MCP ${st.server.name}：${probeBadgeView(res.server).label}`);
									} catch (err) { showToast(`重连失败：${err instanceof Error ? err.message : String(err)}`); }
								}}
								onToggleEnabled={async () => {
									const enabled = st.server.enabled !== 1;
									try {
										const res = await api.toggleMcpServer(st.server.id, enabled);
										setMcpServers((prev) => prev.map((s) => (s.server.id === st.server.id ? res.server : s)));
										showToast(`MCP ${st.server.name}：${enabled ? "已启用" : "已停用"}`);
									} catch (err) { showToast(`切换 MCP 失败：${err instanceof Error ? err.message : String(err)}`); }
								}}
								onDelete={async () => {
									try {
										await api.deleteMcpServer(st.server.id);
										setMcpServers((prev) => prev.filter((s) => s.server.id !== st.server.id));
										setDiagnostics((prev) => { const next = { ...prev }; delete next[st.server.id]; return next; });
										showToast(`已移除 MCP：${st.server.name}`);
									} catch (err) { showToast(`移除失败：${err instanceof Error ? err.message : String(err)}`); }
								}}
								onCopyFixHint={async (text) => {
									try { await navigator.clipboard.writeText(text); showToast("已复制修复命令"); } catch { /* clipboard unavailable */ }
								}}
								onSetDisabledTools={async (disabled) => {
									try {
										const res = await api.setMcpDisabledTools(st.server.id, disabled);
										setMcpServers((prev) => prev.map((s) => (s.server.id === st.server.id ? res.server : s)));
									} catch (err) { showToast(`更新工具开关失败：${err instanceof Error ? err.message : String(err)}`); }
								}}
								onToggleTool={async (toolName, currentlyEnabled) => {
									const set = new Set(st.disabledTools || []);
									const next = currentlyEnabled ? [...set, toolName] : [...set].filter((x) => x !== toolName);
									try {
										const res = await api.setMcpDisabledTools(st.server.id, next);
										setMcpServers((prev) => prev.map((s) => (s.server.id === st.server.id ? res.server : s)));
									} catch (err) { showToast(`更新工具开关失败：${err instanceof Error ? err.message : String(err)}`); }
								}}
							/>
						))}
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
					<div className="settings-section-desc">未检测到本地预设，可手动新增或粘贴 mcpServers JSON 批量导入。</div>
				) : (
					<div className="flex flex-wrap gap-2">
						{mcpPresets.map((preset) => {
							const alreadyAdded = mcpServers.some((s) => s.server.name === preset.name);
							return (
								<button key={preset.id} type="button" id={`btnInstallMcpPreset-${preset.id}`} className="btn-secondary max-w-full" title={preset.description} disabled={!preset.available || !activeWsId || alreadyAdded} onClick={() => void handleInstallPreset(preset)}>
									{alreadyAdded ? <Check size={13} strokeWidth={1.65} aria-hidden="true" /> : preset.available ? <Plus size={13} strokeWidth={1.65} aria-hidden="true" /> : <X size={13} strokeWidth={1.65} aria-hidden="true" />}
									<span className="truncate">{alreadyAdded ? `${preset.name}（已添加）` : preset.available ? `一键安装 ${preset.name}` : `${preset.name}（未检测到文件）`}</span>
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
						<button type="button" id="btnToggleMcpForm" className={`btn-xs${formOpen ? " active" : ""}`} aria-expanded={formOpen} onClick={() => setFormOpen((v) => !v)}>
							{formOpen ? <ChevronUp size={12} strokeWidth={1.65} aria-hidden="true" /> : <Plus size={12} strokeWidth={1.65} aria-hidden="true" />}
							{formOpen ? "收起新增" : "新增 MCP"}
						</button>
						<button type="button" id="btnToggleMcpJson" className={`btn-xs${jsonOpen ? " active" : ""}`} aria-expanded={jsonOpen} onClick={() => setJsonOpen((v) => !v)}>
							{jsonOpen ? <ChevronUp size={12} strokeWidth={1.65} aria-hidden="true" /> : <Braces size={12} strokeWidth={1.65} aria-hidden="true" />}
							{jsonOpen ? "收起 JSON 导入" : "粘贴 mcpServers JSON"}
						</button>
					</div>
				</div>
				{!formOpen && !jsonOpen && <div className="settings-section-desc">展开后可手动填写 stdio / HTTP 服务，或批量粘贴标准 mcpServers JSON。</div>}

				{formOpen && (
					<form id="mcpAddForm" onSubmit={handleAddMcp} className="flex flex-col gap-2.5 border-t border-border pt-2.5">
						<div className="flex flex-wrap gap-2">
							<input id="mcpNameInput" className="input-control min-w-[180px] flex-1" value={mcpName} onChange={(e) => setMcpName(e.target.value)} placeholder="服务名称（如 idapro-mcp）" />
							<select id="mcpTransportSelect" className="select-control w-[110px]" value={mcpTransport} onChange={(e) => setMcpTransport(e.target.value as "stdio" | "http")}>
								<option value="stdio">stdio</option>
								<option value="http">http</option>
							</select>
						</div>
						{mcpTransport === "stdio" ? (
							<div className="flex flex-col gap-2">
								<div className="flex flex-wrap gap-2">
									<input id="mcpCommandInput" className="input-control min-w-[160px] flex-1" value={mcpCommand} onChange={(e) => setMcpCommand(e.target.value)} placeholder="启动命令（如 npx / node / ~/.local/bin/mcp-reva.exe）" />
									<input id="mcpArgsInput" className="input-control min-w-[160px] flex-1" value={mcpArgs} onChange={(e) => setMcpArgs(e.target.value)} placeholder="参数列表（空格分隔）" />
								</div>
								<input id="mcpEnvInput" className="input-control" value={mcpEnvText} onChange={(e) => setMcpEnvText(e.target.value)} placeholder='可选环境变量 JSON（如 {"GHIDRA_INSTALL_DIR":"/path/to/ghidra"}）' />
							</div>
						) : (
							<div className="flex flex-col gap-2">
								<input id="mcpUrlInput" className="input-control" value={mcpUrl} onChange={(e) => setMcpUrl(e.target.value)} placeholder="https://example.com/api/mcp 或 http://127.0.0.1:8000/mcp" />
								<input id="mcpHeadersInput" className="input-control" value={mcpHeadersText} onChange={(e) => setMcpHeadersText(e.target.value)} placeholder='可选请求头 JSON（OAuth 服务可留空，如 {"Authorization":"Bearer ..."}）' />
							</div>
						)}
						<div className="flex justify-end">
							<button type="submit" id="btnAddMcp" className="btn-primary" disabled={!activeWsId || !mcpName.trim()}>
								<PlugZap size={13} strokeWidth={1.65} aria-hidden="true" />
								添加并连接
							</button>
						</div>
					</form>
				)}

				{jsonOpen && (
					<div id="mcpJsonImportCard" className="flex flex-col gap-2.5 border-t border-border pt-2.5">
						<div className="settings-section-desc">批量导入标准 mcpServers JSON，支持 stdio 与 HTTP 服务配置。</div>
						<textarea id="mcpJsonInput" className="input-control" rows={5} value={mcpJsonText} onChange={(e) => setMcpJsonText(e.target.value)} placeholder='{"mcpServers":{"my-tool":{"command":"node","args":["index.js"]}}}' />
						<div className="flex justify-end">
							<button type="button" id="btnImportMcpJson" className="btn-primary" disabled={!activeWsId || !mcpJsonText.trim()} onClick={() => void handleImportJson()}>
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

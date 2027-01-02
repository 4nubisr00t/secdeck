import {
	Activity, Check, ChevronRight, ChevronUp, Copy, ExternalLink, Globe, KeyRound,
	LoaderCircle, LogOut, RefreshCw, Search, Stethoscope, Trash, X,
} from "lucide-react";
import type { McpDiagnosticReport, McpServerState } from "../../../types";
import {
	DIAGNOSTIC_STATUS_ICONS,
	buildToolEntries,
	diagnosticStepLabel,
	errorCategoryLabel,
	formatCheckedAt,
	probeBadgeView,
} from "./mcpHelpers";

export interface McpServerRowCardProps {
	state: McpServerState;
	expanded: boolean;
	diagnoseOpen: boolean;
	report?: McpDiagnosticReport;
	probing: boolean;
	diagnosing: boolean;
	oauthLoading: boolean;
	oauthLink?: string;
	searchTerm: string;
	onSearchChange: (val: string) => void;
	onToggleExpand: () => void;
	onToggleGlobal: () => void;
	onStartOAuth: () => void;
	onDisconnectOAuth: () => void;
	onProbe: () => void;
	onDiagnose: () => void;
	onReconnect: () => void;
	onToggleEnabled: () => void;
	onDelete: () => void;
	onCopyFixHint: (text: string) => void;
	onSetDisabledTools: (disabled: string[]) => void;
	onToggleTool: (toolName: string, currentlyEnabled: boolean) => void;
}

export function McpServerRowCard(props: McpServerRowCardProps) {
	const { state: st, expanded, diagnoseOpen, report, probing, diagnosing, oauthLoading, oauthLink, searchTerm } = props;
	const disabledSet = new Set(st.disabledTools || []);
	const toolEntries = buildToolEntries(st);
	const enabledToolCount = toolEntries.filter((t) => !disabledSet.has(t.name)).length;
	const isEnabled = st.server.enabled === 1;
	const probeView = probeBadgeView(st);
	const dotClass = isEnabled && probeView.tone ? ` ${probeView.tone}` : "";
	const isHttp = st.server.transport === "http";
	const oauthStatus = st.oauth?.status ?? "none";
	const needsOAuth = isHttp && (oauthStatus === "needs_auth" || oauthStatus === "expired" || st.lastError?.category === "auth_failed");
	const hasOAuthToken = isHttp && Boolean(st.oauth?.authorized);
	const q = searchTerm.trim().toLowerCase();
	const visibleTools = q
		? toolEntries.filter((t) => t.name.toLowerCase().includes(q) || (t.description || "").toLowerCase().includes(q))
		: toolEntries;
	const endpoint = st.server.transport === "stdio" ? `${st.server.command || ""} ${st.server.args_json || ""}`.trim() : st.server.url || "";
	const envKeys = (() => {
		if (st.server.transport !== "stdio" || !st.server.env_json) return [] as string[];
		try {
			const parsed = JSON.parse(st.server.env_json);
			return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? Object.keys(parsed as Record<string, unknown>) : [];
		} catch {
			return [] as string[];
		}
	})();
	const lastError = st.lastError;

	return (
		<div id={`mcpRow-${st.server.id}`} className="mcp-row flex-col items-stretch gap-2">
			<div className="flex min-w-0 items-center gap-2.5">
				<span className={`status-dot${dotClass}`} aria-hidden="true" />
				<div className="mcp-row-main">
					<div className="mcp-row-head">
						<span className="mcp-row-name">{st.server.name}</span>
						<span className="badge">{st.server.transport}</span>
						<span id={`mcpProbeBadge-${st.server.id}`} className={`badge${probeView.tone ? ` ${probeView.tone}` : ""}`}>
							{probeView.label}
						</span>
						{needsOAuth && <span className="badge warn">{oauthStatus === "expired" ? "OAuth 令牌已过期" : "需要 OAuth 授权"}</span>}
						{hasOAuthToken && <span className="badge ok" title={st.oauth?.authorizationServer || "OAuth 2.1"}>OAuth 已授权</span>}
						{envKeys.length > 0 && <span className="badge" title={`环境变量：${envKeys.join(", ")}`}>env {envKeys.length} 项</span>}
						{st.server.is_global === 1 && <span className="badge ok" title="所有文件夹工作区共享该 MCP 服务">全局共享</span>}
						{!isEnabled && <span className="badge">已停用</span>}
					</div>
					<div className="mcp-row-path">{endpoint || "(未配置端点)"}</div>
					{oauthLink && (
						<div className="mono-sm mt-1 flex items-center gap-1.5">
							<a href={oauthLink} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-gold">
								<ExternalLink size={11} strokeWidth={1.75} aria-hidden="true" />
								打开 OAuth 授权页面
							</a>
						</div>
					)}
					{lastError && (
						<div className="mcp-row-err">
							<span className="mcp-row-err-cat">{errorCategoryLabel(lastError.category)}</span>
							<span className="mono-sm">{lastError.message}</span>
						</div>
					)}
					{!lastError && st.error && <div className="mono-sm text-carmine">{st.error}</div>}
				</div>

				<div className="mcp-row-actions flex-wrap">
					<button
						type="button"
						className={`btn-xs${st.server.is_global === 1 ? " active" : ""}`}
						title={st.server.is_global === 1 ? "当前为全局共享，点击改为仅当前文件夹" : "点击设为全局共享（所有新旧文件夹工作区自动继承）"}
						onClick={props.onToggleGlobal}
					>
						<Globe size={11} strokeWidth={1.7} aria-hidden="true" />
						<span>{st.server.is_global === 1 ? "全局" : "单目录"}</span>
					</button>
					{(needsOAuth || hasOAuthToken) && (
						<button
							type="button"
							id={`btnOAuthMcp-${st.server.id}`}
							className={needsOAuth ? "btn-primary btn-xs" : "btn-xs"}
							disabled={oauthLoading}
							title="使用 MCP OAuth 2.1（PKCE + 动态客户端注册）完成浏览器授权登录"
							onClick={props.onStartOAuth}
						>
							{oauthLoading ? <LoaderCircle size={12} strokeWidth={1.65} aria-hidden="true" className="mcp-spin" /> : <KeyRound size={12} strokeWidth={1.65} aria-hidden="true" />}
							{oauthLoading ? "等待授权" : hasOAuthToken ? "重新授权" : "OAuth 授权"}
						</button>
					)}
					{hasOAuthToken && (
						<button type="button" id={`btnDisconnectOAuthMcp-${st.server.id}`} className="btn-xs" title="清除已保存的 OAuth 令牌并断开连接" onClick={props.onDisconnectOAuth}>
							<LogOut size={12} strokeWidth={1.65} aria-hidden="true" />
							断开授权
						</button>
					)}
					<button type="button" id={`btnProbeMcp-${st.server.id}`} className="btn-xs" disabled={probing} title="真实握手探测：initialize → tools/list" onClick={props.onProbe}>
						{probing ? <LoaderCircle size={12} strokeWidth={1.65} aria-hidden="true" className="mcp-spin" /> : <Activity size={12} strokeWidth={1.65} aria-hidden="true" />}
						{probing ? "探测中" : "探测"}
					</button>
					<button type="button" id={`btnDiagnoseMcp-${st.server.id}`} className={`btn-xs${diagnoseOpen ? " active" : ""}`} disabled={diagnosing} aria-expanded={diagnoseOpen} title="分步诊断命令/端口/依赖/握手" onClick={props.onDiagnose}>
						{diagnosing ? <LoaderCircle size={12} strokeWidth={1.65} aria-hidden="true" className="mcp-spin" /> : <Stethoscope size={12} strokeWidth={1.65} aria-hidden="true" />}
						{diagnosing ? "诊断中" : "诊断"}
					</button>
					<button type="button" id={`btnReconnectMcp-${st.server.id}`} className="btn-xs" onClick={props.onReconnect}>
						<RefreshCw size={12} strokeWidth={1.65} aria-hidden="true" />
						重连
					</button>
					{toolEntries.length > 0 && (
						<button type="button" id={`btnExpandMcpTools-${st.server.id}`} className="btn-xs" aria-expanded={expanded} onClick={props.onToggleExpand}>
							{expanded ? <ChevronUp size={12} strokeWidth={1.65} aria-hidden="true" /> : <ChevronRight size={12} strokeWidth={1.65} aria-hidden="true" />}
							{expanded ? "收起工具" : `工具 ${enabledToolCount}/${toolEntries.length}`}
						</button>
					)}
					<button type="button" role="switch" aria-checked={isEnabled} aria-label={`${isEnabled ? "停用" : "启用"} MCP 服务 ${st.server.name}`} id={`btnToggleMcp-${st.server.id}`} className="ui-switch ui-switch-sm" onClick={props.onToggleEnabled} />
					<button type="button" className="btn-xs text-carmine" onClick={props.onDelete}>
						<Trash size={12} strokeWidth={1.65} aria-hidden="true" />
						删除
					</button>
				</div>
			</div>

			{diagnoseOpen && report && (
				<div className="mcp-diagnose-panel" id={`mcpDiagnosePanel-${st.server.id}`}>
					<div className="mcp-diagnose-summary">
						<span className={`badge ${report.ok ? "ok" : "danger"}`}>{report.ok ? "诊断通过" : "发现问题"}</span>
						<span className="mcp-diagnose-summary-text">{report.summary}</span>
						<span className="mcp-diagnose-time">{report.transport} · {formatCheckedAt(report.checkedAt)}</span>
					</div>
					{report.checks.map((check, idx) => {
						const StatusIcon = DIAGNOSTIC_STATUS_ICONS[check.status];
						return (
							<div key={`${st.server.id}-${check.step}-${idx}`} className={`mcp-diagnose-check ${check.status}`}>
								<span className="mcp-diagnose-icon"><StatusIcon size={13} strokeWidth={1.75} aria-hidden="true" /></span>
								<div className="mcp-diagnose-check-main">
									<div className="mcp-diagnose-check-head">
										<span className="mcp-diagnose-step">{diagnosticStepLabel(check.step)}</span>
										<code className="mono-sm">{check.step}</code>
									</div>
									<div className="mcp-diagnose-detail">{check.detail}</div>
									{check.fixHint && (
										<code
											className="mcp-diagnose-fix"
											role="button"
											tabIndex={0}
											title="点击复制修复命令"
											onClick={() => props.onCopyFixHint(check.fixHint as string)}
											onKeyDown={(e) => {
												if (e.key === "Enter" || e.key === " " || e.key === "Spacebar") {
													e.preventDefault();
													props.onCopyFixHint(check.fixHint as string);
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
						<span className="mono-sm">工具级上下文过滤：已启用 {enabledToolCount} / {toolEntries.length}</span>
						<div className="flex gap-1">
							<button type="button" className="btn-xs" onClick={() => props.onSetDisabledTools([])}>
								<Check size={11} strokeWidth={1.65} aria-hidden="true" />全开
							</button>
							<button type="button" className="btn-xs" onClick={() => props.onSetDisabledTools(toolEntries.map((t) => t.name))}>
								<X size={11} strokeWidth={1.65} aria-hidden="true" />全关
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
							onChange={(e) => props.onSearchChange(e.target.value)}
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
											<div className="mcp-tool-head"><code className="mcp-tool-name">{tool.name}</code></div>
											{tool.description && <div className="mcp-tool-desc" title={tool.description}>{tool.description}</div>}
											<div className="mcp-tool-schema">{tool.summary || "无必填参数"}</div>
										</div>
										<button
											type="button"
											role="switch"
											aria-checked={isOn}
											aria-label={`${isOn ? "停用" : "启用"}工具 ${tool.name}`}
											id={`btnMcpTool-${st.server.id}-${tool.name}`}
											data-mcp-tool={`${st.server.id}:${tool.name}`}
											className="ui-switch ui-switch-sm"
											onClick={() => props.onToggleTool(tool.name, isOn)}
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
}

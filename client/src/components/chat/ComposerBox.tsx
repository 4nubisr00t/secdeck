import {
	forwardRef,
	useEffect,
	useImperativeHandle,
	useMemo,
	useRef,
	useState,
	type ChangeEvent,
	type ClipboardEvent,
	type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { FileText, ImagePlus, Square, Zap } from "lucide-react";
import { api } from "../../api";
import { useWorkbenchStore } from "../../stores/useWorkbenchStore";
import type { PromptImageAttachment, ThinkingLevel } from "../../types";
import { IconSendVector } from "../icons/SecDeckIcons";
import {
	ComposerAttachmentsBar,
	ComposerAutocompleteMenus,
	ComposerTodoBar,
	type SlashCommandItem,
} from "./ComposerOverlays";
import { ModelPickerPopover, type ModelPickerHandle } from "./ModelPickerPopover";
import { TreeQuotaPopover } from "./TreeQuotaPopover";

export interface ComposerBoxProps {
	onSendPrompt: (text: string, mode?: "steer" | "followUp", images?: PromptImageAttachment[]) => void;
	onAbort: () => void;
	onCompactSession: () => void;
	onNewSession: () => void;
	onSelectModel: (provider: string, modelId: string) => void;
	onSelectThinking: (level: ThinkingLevel) => void;
	onSelectRoleProfile: (profileId: string) => void;
}

export interface ComposerBoxHandle {
	setDraft: (text: string) => void;
	focus: () => void;
}

const DRAFT_STORAGE_PREFIX = "workbench.draft.";
const MAX_IMAGE_ATTACHMENTS = 4;

function formatCompactTokens(n: number | null | undefined): string {
	if (n == null || !Number.isFinite(n)) return "-";
	if (n >= 1_000_000) {
		const m = n / 1_000_000;
		return `${Number.isInteger(m) ? m : m.toFixed(1)}M`;
	}
	if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
	return String(Math.round(n));
}

export const ComposerBox = forwardRef<ComposerBoxHandle, ComposerBoxProps>(function ComposerBox(
	{ onSendPrompt, onAbort, onCompactSession, onNewSession, onSelectModel, onSelectThinking },
	ref,
) {
	const activeWsId = useWorkbenchStore((s) => s.activeWsId);
	const activeSessionId = useWorkbenchStore((s) => s.activeSessionId);
	const setSessions = useWorkbenchStore((s) => s.setSessions);
	const workspaces = useWorkbenchStore((s) => s.workspaces);
	const sessions = useWorkbenchStore((s) => s.sessions);
	const models = useWorkbenchStore((s) => s.models);
	const currentModel = useWorkbenchStore((s) => s.currentModel);
	const thinkingLevel = useWorkbenchStore((s) => s.thinkingLevel);
	const isStreaming = useWorkbenchStore((s) => s.isStreaming);
	const files = useWorkbenchStore((s) => s.files);
	const contextUsage = useWorkbenchStore((s) => s.contextUsage);
	const sessionStats = useWorkbenchStore((s) => s.sessionStats);
	const pendingComposerDraft = useWorkbenchStore((s) => s.pendingComposerDraft);
	const streamRetryNotice = useWorkbenchStore((s) => s.streamRetryNotice);
	const todos = useWorkbenchStore((s) => s.todos);
	const workspaceExecStatus = useWorkbenchStore((s) => s.workspaceExecStatus);
	const finalReportEnabled = useWorkbenchStore((s) => s.finalReportEnabled);
	const toggleFinalReport = useWorkbenchStore((s) => s.toggleFinalReport);
	const consumeComposerDraft = useWorkbenchStore((s) => s.consumeComposerDraft);
	const showToast = useWorkbenchStore((s) => s.showToast);
	const openSettings = useWorkbenchStore((s) => s.openSettings);
	const openOps = useWorkbenchStore((s) => s.openOps);
	const openPreview = useWorkbenchStore((s) => s.openPreview);
	const openGuide = useWorkbenchStore((s) => s.openGuide);

	const workspace = workspaces.find((w) => w.id === activeWsId) || null;
	const session = sessions.find((s) => s.id === activeSessionId) || null;

	const [input, setInput] = useState("");
	const [images, setImages] = useState<PromptImageAttachment[]>([]);
	const [autoDismissed, setAutoDismissed] = useState(false);
	const [menuIndex, setMenuIndex] = useState(0);
	const [draftChip, setDraftChip] = useState<string | null>(null);
	const [todoExpanded, setTodoExpanded] = useState(false);
	const [patrolBusy, setPatrolBusy] = useState(false);

	const textareaRef = useRef<HTMLTextAreaElement | null>(null);
	const fileInputRef = useRef<HTMLInputElement | null>(null);
	const skipPersistRef = useRef(false);
	const modelPickerRef = useRef<ModelPickerHandle | null>(null);

	useEffect(() => {
		skipPersistRef.current = true;
		setImages([]);
		setAutoDismissed(false);
		setMenuIndex(0);
		if (!activeSessionId) {
			setInput("");
			setDraftChip(null);
			return;
		}
		try {
			const saved = window.localStorage.getItem(`${DRAFT_STORAGE_PREFIX}${activeSessionId}`) || "";
			setInput(saved);
			setDraftChip(saved ? "已恢复草稿" : null);
		} catch {
			setInput("");
			setDraftChip(null);
		}
	}, [activeSessionId]);

	useEffect(() => {
		if (!activeSessionId) return;
		if (skipPersistRef.current) {
			skipPersistRef.current = false;
			return;
		}
		try {
			if (input) window.localStorage.setItem(`${DRAFT_STORAGE_PREFIX}${activeSessionId}`, input);
			else window.localStorage.removeItem(`${DRAFT_STORAGE_PREFIX}${activeSessionId}`);
		} catch {
			/* ignore storage quota errors */
		}
	}, [activeSessionId, input]);

	useEffect(() => {
		if (!pendingComposerDraft) return;
		const draft = consumeComposerDraft();
		if (!draft) return;
		setInput(draft);
		setDraftChip("已载入草稿");
		setAutoDismissed(false);
		setMenuIndex(0);
		window.setTimeout(() => textareaRef.current?.focus(), 20);
	}, [pendingComposerDraft, consumeComposerDraft]);

	useEffect(() => {
		const el = textareaRef.current;
		if (!el) return;
		el.style.height = "auto";
		el.style.height = `${Math.min(180, Math.max(44, el.scrollHeight))}px`;
	}, [input]);

	useEffect(() => {
		setMenuIndex(0);
	}, [input]);

	useImperativeHandle(
		ref,
		() => ({
			setDraft(text: string) {
				setInput(text);
				setDraftChip(null);
				setAutoDismissed(false);
				setMenuIndex(0);
				window.setTimeout(() => textareaRef.current?.focus(), 20);
			},
			focus() {
				textareaRef.current?.focus();
			},
		}),
		[],
	);

	const slashCommands: SlashCommandItem[] = [
		{ command: "/compact", label: "/compact", desc: "压缩当前会话上下文窗口", action: onCompactSession },
		{ command: "/new", label: "/new", desc: "在当前工作区新建对话会话", action: onNewSession },
		{ command: "/model", label: "/model", desc: "切换本会话使用的模型", action: () => modelPickerRef.current?.open("model") },
		{ command: "/toolpacks", label: "/toolpacks", desc: "打开统一能力中心（能力包 / MCP / Skills）", action: () => openSettings("assistants") },
		{ command: "/skills", label: "/skills", desc: "打开能力中心 · Skills 与知识库", action: () => openSettings("kb") },
		{ command: "/mcp", label: "/mcp", desc: "打开能力中心 · MCP 工具服务", action: () => openSettings("mcp") },
		{ command: "/kb", label: "/kb", desc: "打开能力中心 · 知识库与技能", action: () => openSettings("kb") },
		{ command: "/ops", label: "/ops", desc: "打开独立作战图谱面板", action: () => openOps() },
		{ command: "/browser", label: "/browser", desc: "在预览窗格打开内置浏览器", action: () => openPreview("browser") },
		{ command: "/terminal", label: "/terminal", desc: "在预览窗格打开 PTY 终端", action: () => openPreview("terminal") },
		{
			command: "/review",
			label: "/review",
			desc: "拉起独立只读 verifier 逐条复核当前发现与代码行号，剔除误报",
			action: () => {
				setInput("请委派只读 verifier 子代理对当前工作区 OpsGraph 中的全部疑似漏洞（hypothesis / verified_poc）与关键源码行号进行独立复核，剔除误报并通过 board_commit_fact（dead_end / closure_state=ruled_out）回写复核结论。");
				setDraftChip(null);
				setAutoDismissed(false);
				setTimeout(() => textareaRef.current?.focus(), 20);
			},
		},
		{
			command: "/init",
			label: "/init",
			desc: "自动扫描当前绑定文件夹技术栈并生成定制版 AGENTS.md 审计规范",
			action: () => {
				setInput("请先只读探测当前工作区目录结构、主要编程语言/框架与构建配置，然后生成或更新当前工作区的 AGENTS.md，沉淀针对本项目的安全审计重点、禁区与工具使用约定。");
				setDraftChip(null);
				setAutoDismissed(false);
				setTimeout(() => textareaRef.current?.focus(), 20);
			},
		},
		{ command: "/help", label: "/help", desc: "打开 SecDeck 新手指南与概念速查", action: openGuide },
	];

	const slashQuery = !autoDismissed && input.startsWith("/") && !input.includes("\n") && !input.includes(" ") ? input.toLowerCase() : null;
	const slashMatches = slashQuery === null ? [] : slashCommands.filter((c) => c.command.startsWith(slashQuery));

	const mentionQuery = useMemo(() => {
		if (autoDismissed || slashQuery !== null) return null;
		const match = input.match(/(?:^|\s)@([^\s@]*)$/);
		return match ? match[1].toLowerCase() : null;
	}, [input, autoDismissed, slashQuery]);

	const mentionMatches = useMemo(() => {
		if (mentionQuery === null) return [];
		const fileList = files.filter((f) => f.kind === "file");
		if (!mentionQuery) return fileList.slice(0, 8);
		return fileList.filter((f) => f.path.toLowerCase().includes(mentionQuery) || f.name.toLowerCase().includes(mentionQuery)).slice(0, 8);
	}, [files, mentionQuery]);

	const showSlashPopover = slashQuery !== null;
	const showMentionPopover = mentionQuery !== null;
	const activeMatchCount = showSlashPopover ? slashMatches.length : mentionMatches.length;
	const safeMenuIndex = activeMatchCount > 0 ? Math.min(menuIndex, activeMatchCount - 1) : 0;

	function clearDraft() {
		setInput("");
		setDraftChip(null);
		setAutoDismissed(false);
		setMenuIndex(0);
		if (activeSessionId) {
			try { window.localStorage.removeItem(`${DRAFT_STORAGE_PREFIX}${activeSessionId}`); } catch { /* ignore */ }
		}
		textareaRef.current?.focus();
	}

	function runSlashCommand(cmd: SlashCommandItem) {
		setInput("");
		setDraftChip(null);
		setAutoDismissed(false);
		setMenuIndex(0);
		cmd.action();
	}

	function applyFileMention(filePath: string) {
		setInput((prev) => prev.replace(/(^|\s)@([^\s@]*)$/, (_m: string, prefix: string) => `${prefix}@${filePath} `));
		setDraftChip(null);
		setAutoDismissed(false);
		setMenuIndex(0);
		setTimeout(() => textareaRef.current?.focus(), 0);
	}

	function handleSubmit() {
		if (!session) return;
		const trimmed = input.trim();
		if (!trimmed && images.length === 0) return;
		const exactCmd = slashCommands.find((c) => c.command === trimmed);
		if (exactCmd && images.length === 0) {
			runSlashCommand(exactCmd);
			return;
		}
		onSendPrompt(trimmed || "[图片输入]", isStreaming ? "steer" : undefined, images);
		setInput("");
		setImages([]);
		setDraftChip(null);
		setAutoDismissed(false);
		setMenuIndex(0);
		if (activeSessionId) {
			try { window.localStorage.removeItem(`${DRAFT_STORAGE_PREFIX}${activeSessionId}`); } catch { /* ignore */ }
		}
	}

	function readImageFile(file: File) {
		const reader = new FileReader();
		reader.onload = () => {
			const res = String(reader.result || "");
			const commaIdx = res.indexOf(",");
			const base64 = commaIdx >= 0 ? res.slice(commaIdx + 1) : res;
			if (!base64) return;
			setImages((prev) => [
				...prev.slice(0, MAX_IMAGE_ATTACHMENTS - 1),
				{ type: "image", data: base64, mimeType: file.type || "image/png", name: file.name || "pasted-image.png" },
			]);
		};
		reader.readAsDataURL(file);
	}

	function handlePaste(e: ClipboardEvent<HTMLTextAreaElement>) {
		const imageItem = Array.from(e.clipboardData?.items || []).find((item) => item.type.startsWith("image/"));
		const file = imageItem?.getAsFile();
		if (!file) return;
		e.preventDefault();
		readImageFile(file);
		showToast("已附加剪贴板图片");
	}

	function handleImageUpload(e: ChangeEvent<HTMLInputElement>) {
		const file = e.target.files?.[0];
		e.target.value = "";
		if (file) readImageFile(file);
	}

	function handleTextareaKeyDown(e: ReactKeyboardEvent<HTMLTextAreaElement>) {
		if (e.nativeEvent.isComposing) return;
		if (showSlashPopover || showMentionPopover) {
			const len = showSlashPopover ? slashMatches.length : mentionMatches.length;
			if (e.key === "ArrowDown") {
				e.preventDefault();
				if (len > 0) setMenuIndex((i) => (Math.min(i, len - 1) + 1) % len);
				return;
			}
			if (e.key === "ArrowUp") {
				e.preventDefault();
				if (len > 0) setMenuIndex((i) => (Math.min(i, len - 1) - 1 + len) % len);
				return;
			}
			if (e.key === "Escape") {
				e.preventDefault();
				setAutoDismissed(true);
				return;
			}
			if ((e.key === "Enter" || e.key === "Tab") && !e.shiftKey && len > 0) {
				e.preventDefault();
				if (showSlashPopover) {
					const picked = slashMatches[safeMenuIndex] || slashMatches[0];
					if (picked) runSlashCommand(picked);
				} else {
					const picked = mentionMatches[safeMenuIndex] || mentionMatches[0];
					if (picked) applyFileMention(picked.path);
				}
				return;
			}
		}
		if (e.key === "Enter" && !e.shiftKey) {
			e.preventDefault();
			handleSubmit();
		}
	}

	const contextTokens = contextUsage?.tokens ?? contextUsage?.estimatedTokens ?? null;
	const contextWindowValue = contextUsage?.contextWindow ?? null;
	const contextWindowSize = contextWindowValue ?? 0;
	const fallbackPct = contextUsage
		? contextWindowSize > 0 ? (contextUsage.estimatedTokens / contextWindowSize) * 100 : (contextUsage.ratio ?? 0) * 100
		: 0;
	const rawPct = contextUsage?.percent ?? fallbackPct;
	const clampedPct = Number.isFinite(rawPct) ? Math.max(0, Math.min(100, Math.round(rawPct))) : 0;
	const ctxLevelClass = clampedPct >= 85 ? " danger" : clampedPct >= 70 ? " warn" : "";
	const usageTooltip = [
		`上下文窗口：${contextTokens != null ? contextTokens.toLocaleString() : "-"} / ${contextWindowValue != null ? contextWindowValue.toLocaleString() : "-"} tokens (${clampedPct}% · ${formatCompactTokens(contextTokens)} / ${formatCompactTokens(contextWindowValue)})`,
		sessionStats?.tokens ? `累计输入 ${formatCompactTokens(sessionStats.tokens.input)} / 输出 ${formatCompactTokens(sessionStats.tokens.output)}` : null,
		"点击手动压缩上下文",
	].filter(Boolean).join(" | ");

	const execBackendLabel = workspace?.exec_backend === "wsl" ? "WSL" : workspace?.exec_backend === "docker" ? "Docker" : "Host";
	const execTone = workspaceExecStatus && !workspaceExecStatus.ready ? " warn" : " ok";
	const patrolEnabled = Boolean(session?.autonomous_patrol);

	async function handleTogglePatrol() {
		if (!session || patrolBusy || isStreaming) return;
		setPatrolBusy(true);
		try {
			const res = await api.setSessionPatrol(session.id, !patrolEnabled, session.patrol_interval_ms || 180_000);
			setSessions((prev) => prev.map((s) => (s.id === res.session.id ? res.session : s)));
			showToast(
				res.session.autonomous_patrol
					? `已开启无人值守巡板（每 ${Math.round((res.session.patrol_interval_ms || 180_000) / 1000)} 秒，仅在有活跃子代理且 Root 空闲时唤醒）`
					: "已关闭无人值守巡板",
			);
		} catch (err) {
			showToast(`切换巡板失败：${err instanceof Error ? err.message : String(err)}`);
		} finally {
			setPatrolBusy(false);
		}
	}

	const placeholder = !session
		? "请先选择或新建会话..."
		: isStreaming
			? "飞行中插话纠偏 Steer：输入纠偏说明，Enter 发送（Shift+Enter 换行）..."
			: "给智能体发消息，支持 @文件、/ 快捷指令，Ctrl+V 粘贴截图（Enter 发送，Shift+Enter 换行）...";

	return (
		<div className="composer-dock">
			<ComposerTodoBar todos={todos} expanded={todoExpanded} onToggle={() => setTodoExpanded((v) => !v)} />

			<div className={`composer-box${isStreaming ? " is-streaming" : ""}`} style={{ position: "relative" }}>
				{isStreaming && <div className="composer-stream-laser" aria-hidden="true" />}
				{streamRetryNotice && (
					<div className="stream-status-bar is-reconnecting" role="status">
						<span className="stream-status-spinner" aria-hidden="true" />
						<span className="stream-status-text" title={streamRetryNotice.reason}>
							网络波动，正在自动重连重试 ({streamRetryNotice.attempt}/{streamRetryNotice.maxAttempts})
							{streamRetryNotice.reason ? ` · ${streamRetryNotice.reason}` : ""}
						</span>
						{streamRetryNotice.delayMs > 0 && <span className="stream-status-retry">{streamRetryNotice.delayMs}ms 后重试</span>}
					</div>
				)}

				<ComposerAttachmentsBar
					images={images}
					draftChip={draftChip}
					onRemoveImage={(idx) => setImages((prev) => prev.filter((_, i) => i !== idx))}
					onClearDraft={clearDraft}
				/>

				<ComposerAutocompleteMenus
					showSlash={showSlashPopover}
					showMention={showMentionPopover}
					slashMatches={slashMatches}
					mentionMatches={mentionMatches}
					activeIndex={safeMenuIndex}
					onHoverIndex={setMenuIndex}
					onRunSlash={runSlashCommand}
					onApplyMention={applyFileMention}
				/>

				<textarea
					ref={textareaRef}
					id="promptInput"
					className="composer-input"
					value={input}
					disabled={!session}
					placeholder={placeholder}
					aria-label="消息输入"
					onChange={(e) => { setInput(e.target.value); setAutoDismissed(false); setDraftChip(null); }}
					onPaste={handlePaste}
					onKeyDown={handleTextareaKeyDown}
				/>

				<div className="composer-toolbar">
					<div className="composer-toolbar-left">
						<ModelPickerPopover
							ref={modelPickerRef}
							models={models}
							currentProvider={currentModel?.provider ?? null}
							currentModelId={currentModel?.id ?? null}
							onSelect={onSelectModel}
							onManageProviders={() => openSettings("providers")}
							thinkingLevel={thinkingLevel}
							onSelectThinking={onSelectThinking}
						/>
						<TreeQuotaPopover session={session} />
						<button
							type="button"
							id="btnExecBackendBadge"
							className={`env-badge${execTone}`}
							disabled={!workspace}
							title={workspaceExecStatus?.summary || "配置工作区命令执行后端（Host / WSL / Docker）"}
							onClick={() => openSettings("workspace")}
						>
							{execBackendLabel}
						</button>
						<button
							type="button"
							id="btnFinalReportToggle"
							className={`env-badge final-report-toggle${finalReportEnabled ? " is-on" : " is-off"}`}
							aria-pressed={finalReportEnabled}
							title={
								finalReportEnabled
									? "最终人工报告已开启（阶段 2 收口后自动开启阶段 3 vuln-report-evidence 终审成稿）— 点击切回精简模式"
									: "最终人工报告已关闭（轻量快速模式：阶段 2 收口后直接精简汇总，省 token 与耗时）— 点击开启正式报告"
							}
							onClick={toggleFinalReport}
						>
							<FileText size={11.5} strokeWidth={1.8} aria-hidden="true" />
							<span>{finalReportEnabled ? "报告" : "精简"}</span>
						</button>
						<button
							type="button"
							id="btnAutonomousPatrolToggle"
							className={`env-badge patrol-toggle${patrolEnabled ? " is-on" : " is-off"}`}
							aria-pressed={patrolEnabled}
							disabled={!session || isStreaming || patrolBusy}
							title={
								patrolEnabled
									? "无人值守巡板已开启：仅当存在 ≥1 个运行中子代理且 Root 空闲时按间隔投递 <80 行 War Board；0 活跃子代理时 0 Token 静默。点击关闭"
									: "开启无人值守巡板：事件驱动始终开启；此开关只控制定时巡检心跳"
							}
							onClick={() => void handleTogglePatrol()}
						>
							<span className={`dsh-state-dot is-${patrolEnabled ? "running" : "inactive"}`} />
							<span>{patrolBusy ? "巡板…" : patrolEnabled ? "巡板" : "巡板关"}</span>
						</button>
					</div>

					<div className="composer-toolbar-right">
						<button
							type="button"
							id="btnAttachImage"
							className="composer-attach-btn"
							title="添加截图或图片（支持 Ctrl+V 粘贴）"
							aria-label="添加截图或图片"
							disabled={!session}
							onClick={() => fileInputRef.current?.click()}
						>
							<ImagePlus size={15} strokeWidth={1.8} aria-hidden="true" />
						</button>
						<input ref={fileInputRef} id="imageFileInput" type="file" accept="image/*" style={{ display: "none" }} onChange={handleImageUpload} />

						<button
							type="button"
							id="btnContextCompact"
							className={`ctx-meter${ctxLevelClass}`}
							disabled={!session}
							title={usageTooltip}
							aria-label={usageTooltip}
							onClick={onCompactSession}
						>
							<span className="ctx-meter-head">
								<span>上下文</span>
								<span>{clampedPct}%</span>
							</span>
							<span className="ctx-meter-track">
								<span className="ctx-meter-fill" style={{ width: `${clampedPct}%` }} />
							</span>
						</button>

						{(isStreaming || Boolean(streamRetryNotice)) && (
							<button
								type="button"
								id="btnAbortGeneration"
								className="composer-stop-btn"
								title={streamRetryNotice && !isStreaming ? "取消重试并停止" : "停止生成"}
								aria-label="停止生成"
								onClick={onAbort}
							>
								<Square size={11} fill="currentColor" strokeWidth={0} aria-hidden="true" />
							</button>
						)}

						<button
							type="button"
							id="btnSendPrompt"
							className="composer-send-btn"
							disabled={!session || (!input.trim() && images.length === 0)}
							title={isStreaming ? "飞行中插话纠偏 Steer（Enter 发送，Shift+Enter 换行）" : "发送（Enter 发送，Shift+Enter 换行）"}
							onClick={handleSubmit}
						>
							{isStreaming ? <Zap size={13} strokeWidth={2} aria-hidden="true" /> : <IconSendVector size={13} strokeWidth={1.9} aria-hidden="true" />}
							{isStreaming ? "Steer 插话" : "发送"}
						</button>
					</div>
				</div>
			</div>
		</div>
	);
});

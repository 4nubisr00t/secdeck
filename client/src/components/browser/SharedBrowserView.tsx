import {
	useCallback,
	useEffect,
	useRef,
	useState,
} from "react";
import {
	ArrowLeft,
	ExternalLink,
	Globe,
	Loader2,
	Lock,
	Play,
	Plus,
	RefreshCw,
	Square,
	Unlock,
	X,
} from "lucide-react";
import { api } from "../../api";
import { useWorkbenchStore } from "../../stores/useWorkbenchStore";
import type {
	FoxProfileInfo,
	FoxProfileState,
	FoxProfileStatus,
} from "../../types";

const POLL_INTERVAL_MS = 1_500;

function errorText(err: unknown): string {
	return err instanceof Error ? err.message : String(err);
}

function hostOf(url: string): string {
	try {
		return new URL(url).host;
	} catch {
		return "";
	}
}

export function SharedBrowserView() {
	const activeWsId = useWorkbenchStore((s) => s.activeWsId);
	const workspaces = useWorkbenchStore((s) => s.workspaces);
	const setWorkspaces = useWorkbenchStore((s) => s.setWorkspaces);
	const workspaceMode = useWorkbenchStore((s) => s.workspaceMode);
	const rightPaneTab = useWorkbenchStore((s) => s.rightPaneTab);
	const openPreview = useWorkbenchStore((s) => s.openPreview);
	const showToast = useWorkbenchStore((s) => s.showToast);

	const activeWorkspace = workspaces.find((ws) => ws.id === activeWsId) || null;
	const boundProfile = String(activeWorkspace?.foxprofile_name || "").trim();

	const [status, setStatus] = useState<FoxProfileStatus | null>(null);
	const [profiles, setProfiles] = useState<FoxProfileInfo[]>([]);
	const [state, setState] = useState<FoxProfileState | null>(null);
	const [selectedProfile, setSelectedProfile] = useState(boundProfile);
	const [busy, setBusy] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [autoRefresh, setAutoRefresh] = useState(true);
	const [urlDraft, setUrlDraft] = useState("");
	const [typeInput, setTypeInput] = useState("");
	const [visible, setVisible] = useState(true);
	const [newProfileOpen, setNewProfileOpen] = useState(false);
	const [newName, setNewName] = useState("");
	const [newEngine, setNewEngine] = useState<"camoufox" | "chrome">("camoufox");
	const [newProxy, setNewProxy] = useState("");

	const rootRef = useRef<HTMLDivElement | null>(null);
	const imgRef = useRef<HTMLImageElement | null>(null);
	const addressFocusedRef = useRef(false);
	const pollInFlightRef = useRef(false);

	useEffect(() => {
		setSelectedProfile(boundProfile);
	}, [boundProfile, activeWsId]);

	const refreshProfile = useCallback(
		async (quiet = false) => {
			const name = selectedProfile.trim();
			if (!name) {
				setState(null);
				return;
			}
			if (pollInFlightRef.current) return;
			pollInFlightRef.current = true;
			try {
				const next = await api.foxprofileState(name, true);
				setState(next);
				setError(next.error || null);
				if (next.url && !addressFocusedRef.current) setUrlDraft(next.url);
			} catch (err) {
				if (!quiet) setError(errorText(err));
			} finally {
				pollInFlightRef.current = false;
			}
		},
		[selectedProfile],
	);

	const refreshProfiles = useCallback(async () => {
		try {
			const res = await api.foxprofileListProfiles();
			const list = Array.isArray(res.profiles) ? res.profiles : [];
			setProfiles(list);
			return list;
		} catch {
			setProfiles([]);
			return [];
		}
	}, []);

	const refreshStatus = useCallback(async () => {
		try {
			const next = await api.foxprofileStatus();
			setStatus(next);
			setError(next.error || null);
			if (next.reachable) {
				await refreshProfiles();
			} else {
				setProfiles([]);
				setState(null);
			}
			return next;
		} catch (err) {
			setStatus(null);
			setError(errorText(err));
			return null;
		}
	}, [refreshProfiles]);

	useEffect(() => {
		void refreshStatus();
	}, [refreshStatus, activeWsId]);

	useEffect(() => {
		if (selectedProfile) {
			void refreshProfile();
		} else {
			setState(null);
			setUrlDraft("");
		}
	}, [selectedProfile, refreshProfile]);

	useEffect(() => {
		const el = rootRef.current;
		if (!el || typeof IntersectionObserver === "undefined") {
			setVisible(true);
			return;
		}
		const observer = new IntersectionObserver(
			(entries) => {
				const entry = entries[0];
				setVisible(Boolean(entry && entry.isIntersecting && entry.intersectionRatio > 0));
			},
			{ threshold: 0.05 },
		);
		observer.observe(el);
		return () => observer.disconnect();
	}, []);

	const viewIsActive =
		workspaceMode === "browser" || (workspaceMode === "split" && rightPaneTab === "browser");

	useEffect(() => {
		if (!autoRefresh || !viewIsActive || !visible || !selectedProfile || !status?.reachable || !state?.running) {
			return;
		}
		if (typeof document !== "undefined" && document.visibilityState !== "visible") return;
		const timer = setInterval(() => {
			if (document.visibilityState === "visible") {
				void refreshProfile(true);
			}
		}, POLL_INTERVAL_MS);
		return () => clearInterval(timer);
	}, [
		autoRefresh,
		viewIsActive,
		visible,
		selectedProfile,
		status?.reachable,
		state?.running,
		refreshProfile,
	]);

	const lock = state?.humanTakeoverLock || { locked: false, lockedAt: null as number | null };
	const isRunning = Boolean(state?.running);

	async function runAction(label: string, action: () => Promise<unknown>, quietError = false) {
		setBusy(label);
		if (!quietError) setError(null);
		try {
			await action();
			await refreshProfile();
		} catch (err) {
			const message = errorText(err);
			setError(message);
			if (!quietError) showToast(message);
		} finally {
			setBusy(null);
		}
	}

	async function handleStartFoxProfile() {
		setBusy("start-foxprofile");
		setError(null);
		try {
			const res = await api.foxprofileStart({ autoLaunch: true });
			setStatus(res.status);
			await refreshProfiles();
			showToast(res.status.managedBySecDeck ? "FoxProfile 已由 SecDeck 拉起" : "已复用正在运行的 FoxProfile");
		} catch (err) {
			const message = errorText(err);
			setError(message);
			showToast(message);
		} finally {
			setBusy(null);
		}
	}

	async function handleBindProfile(name: string) {
		setSelectedProfile(name);
		setState(null);
		if (!activeWsId) return;
		try {
			const res = await api.foxprofileBindWorkspace(activeWsId, name || null);
			setWorkspaces((prev) =>
				prev.map((ws) => (ws.id === activeWsId ? { ...ws, foxprofile_name: res.foxprofileName } : ws)),
			);
			showToast(name ? `工作区已绑定 Profile：${name}` : "已解除 Profile 绑定");
		} catch (err) {
			showToast(`绑定失败：${errorText(err)}`);
		}
	}

	async function handleCreateProfile(e: React.FormEvent) {
		e.preventDefault();
		const name = newName.trim();
		if (!name) {
			showToast("请输入 Profile 名称");
			return;
		}
		setBusy("create-profile");
		setError(null);
		try {
			const created = await api.foxprofileCreateProfile({
				name,
				engine: newEngine,
				os_type: "windows",
				proxy: newProxy.trim() || undefined,
			});
			setNewProfileOpen(false);
			setNewName("");
			setNewProxy("");
			await refreshProfiles();
			await handleBindProfile(created.name || name);
			showToast(`Profile 已创建：${created.name || name}`);
		} catch (err) {
			const message = errorText(err);
			setError(message);
			showToast(message);
		} finally {
			setBusy(null);
		}
	}

	async function handleLaunch() {
		if (!selectedProfile) return;
		setBusy("launch");
		setError(null);
		try {
			await api.foxprofileLaunchProfile(selectedProfile);
			await refreshStatus();
			await refreshProfile();
			showToast(`Profile 已启动：${selectedProfile}`);
		} catch (err) {
			const message = errorText(err);
			setError(message);
			showToast(message);
		} finally {
			setBusy(null);
		}
	}

	async function handleStop() {
		if (!selectedProfile) return;
		setBusy("stop");
		setError(null);
		try {
			await api.foxprofileStopProfile(selectedProfile);
			await refreshStatus();
			await refreshProfile();
			showToast(`Profile 已停止：${selectedProfile}`);
		} catch (err) {
			const message = errorText(err);
			setError(message);
			showToast(message);
		} finally {
			setBusy(null);
		}
	}

	async function handleToggleTakeover() {
		if (!selectedProfile) return;
		const nextLocked = !lock.locked;
		setBusy("takeover");
		setError(null);
		try {
			const res = await api.foxprofileTakeover(selectedProfile, {
				locked: nextLocked,
				reason: nextLocked ? "operator-manual-takeover" : undefined,
			});
			setState((prev) =>
				prev ? { ...prev, humanTakeoverLock: res.humanTakeoverLock } : prev,
			);
			showToast(nextLocked ? "已开启人工接管，Agent 写入操作已暂停" : "已交还 Agent");
		} catch (err) {
			const message = errorText(err);
			setError(message);
			showToast(message);
		} finally {
			setBusy(null);
		}
	}

	function handleNavigate(e: React.FormEvent) {
		e.preventDefault();
		if (!selectedProfile || !urlDraft.trim()) return;
		void runAction("navigate", () => api.foxprofileNavigate(selectedProfile, urlDraft.trim()));
	}

	function handleViewportClick(e: React.MouseEvent<HTMLImageElement>) {
		if (!selectedProfile || busy || !state?.screenshotBase64) return;
		const img = imgRef.current;
		if (!img) return;
		const rect = img.getBoundingClientRect();
		if (rect.width <= 0 || rect.height <= 0) return;
		const imageWidth = img.naturalWidth || state.viewport.width;
		const imageHeight = img.naturalHeight || state.viewport.height;
		if (!imageWidth || !imageHeight) return;
		const rawX = ((e.clientX - rect.left) / rect.width) * imageWidth;
		const rawY = ((e.clientY - rect.top) / rect.height) * imageHeight;
		const x = Number(Math.max(0, Math.min(imageWidth, rawX)).toFixed(1));
		const y = Number(Math.max(0, Math.min(imageHeight, rawY)).toFixed(1));
		void runAction("click", () => api.foxprofileClickAt(selectedProfile, x, y), true);
	}

	function handleSendText(e: React.FormEvent) {
		e.preventDefault();
		if (!selectedProfile || !typeInput) return;
		const text = typeInput;
		setTypeInput("");
		void runAction("keyboard", () => api.foxprofileKeyboard(selectedProfile, text));
	}

	function handlePressKey(key: string) {
		if (!selectedProfile) return;
		void runAction(`press-${key}`, () => api.foxprofilePress(selectedProfile, key));
	}

	function handleReload() {
		if (!selectedProfile || !state?.url) return;
		void runAction("reload", () => api.foxprofileNavigate(selectedProfile, state.url as string));
	}

	function handleSelectTab(index: number) {
		if (!selectedProfile) return;
		void runAction("tab-select", () => api.foxprofileTabSelect(selectedProfile, index));
	}

	function handleNewTab() {
		if (!selectedProfile) return;
		void runAction("tab-new", () => api.foxprofileTabNew(selectedProfile));
	}

	function handleCloseTab(e: React.MouseEvent, index: number) {
		e.stopPropagation();
		if (!selectedProfile) return;
		void runAction("tab-close", () => api.foxprofileTabClose(selectedProfile, index));
	}

	const busyLabel = busy ? "处理中..." : "";

	return (
		<div
			className={`shared-browser-view${lock.locked ? " is-locked" : ""}`}
			id="sharedBrowserView"
			ref={rootRef}
			data-profile={selectedProfile}
		>
			<div className="sb-topbar">
				<div className="sb-topline">
					<div className="sb-status-group">
						<span
							className={`sb-live-badge${status?.reachable ? " is-live" : ""}`}
							id="sbFoxProfileStatus"
							title={status?.error || status?.baseUrl || ""}
						>
							<span className="sb-live-dot" aria-hidden="true" />
							{status?.reachable ? "FoxProfile LIVE" : "未启动"}
						</span>
						{status?.managedBySecDeck && <span className="sb-managed-pill">SecDeck 托管</span>}
						{status?.reachable && status.authRequired === true && (
							<span className="sb-managed-pill is-warn">需要 Token</span>
						)}
						{!status?.reachable && (
							<button
								type="button"
								id="sbStartFoxProfile"
								className="btn-primary sb-btn"
								disabled={Boolean(busy)}
								onClick={() => void handleStartFoxProfile()}
							>
								{busy === "start-foxprofile" ? (
									<Loader2 size={12} className="sb-spin" aria-hidden="true" />
								) : (
									<Play size={12} aria-hidden="true" />
								)}
								启动 FoxProfile (--headed)
							</button>
						)}
					</div>

					<div className="sb-control-group">
						<Globe size={13} strokeWidth={1.7} aria-hidden="true" />
						<select
							id="sbProfileSelect"
							className="sb-select"
							value={selectedProfile}
							onChange={(e) => void handleBindProfile(e.target.value)}
							disabled={!status?.reachable}
							aria-label="选择并绑定 FoxProfile"
						>
							<option value="">选择 Profile…</option>
							{profiles.map((profile) => (
								<option key={profile.name} value={profile.name}>
									{profile.name} · {profile.engine}
									{profile.is_running ? " · 运行中" : ""}
								</option>
							))}
						</select>
						<button
							type="button"
							id="sbNewProfileBtn"
							className="btn-xs sb-btn"
							disabled={!status?.reachable || Boolean(busy)}
							onClick={() => setNewProfileOpen(true)}
						>
							<Plus size={12} aria-hidden="true" />
							新建 Profile
						</button>
						<button
							type="button"
							id="sbLaunchProfileBtn"
							className="btn-xs sb-btn"
							disabled={!selectedProfile || !status?.reachable || Boolean(busy) || isRunning}
							onClick={() => void handleLaunch()}
						>
							<Play size={12} aria-hidden="true" />
							启动
						</button>
						<button
							type="button"
							id="sbStopProfileBtn"
							className="btn-xs sb-btn"
							disabled={!selectedProfile || Boolean(busy) || !isRunning}
							onClick={() => void handleStop()}
						>
							<Square size={11} aria-hidden="true" />
							停止
						</button>
					</div>
				</div>

				<div className="sb-lock-row">
					<button
						type="button"
						id="sbTakeoverBtn"
						className={`sb-takeover-btn${lock.locked ? " is-locked" : ""}`}
						disabled={!selectedProfile || Boolean(busy)}
						aria-pressed={lock.locked}
						onClick={() => void handleToggleTakeover()}
					>
						{lock.locked ? <Unlock size={13} aria-hidden="true" /> : <Lock size={13} aria-hidden="true" />}
						{lock.locked ? "交还 Agent" : "人工接管"}
					</button>
					{lock.locked && lock.reason && <span className="sb-lock-reason">{lock.reason}</span>}
					<span className="sb-lock-spacer" />
					{status !== null && !status.reachable && (
						<button
							type="button"
							id="sbLegacyBrowserFallback"
							className="sb-fallback-link"
							onClick={() => openPreview("browser")}
							title="切回旧 BrowserPanel.tsx 无头 Playwright 兜底"
						>
							<ExternalLink size={12} aria-hidden="true" />
							切换旧版无头浏览器兜底
						</button>
					)}
				</div>

				{lock.locked && (
					<div className="sb-takeover-banner" id="sbTakeoverBanner" role="status">
						人工接管中 · Agent 写入操作已暂停，可直接在下方视口或桌面 FoxProfile 原生窗口操作
					</div>
				)}
				{error && (
					<div className="sb-error" role="alert">
						{error}
					</div>
				)}
			</div>

			<div className="sb-tabs-row">
				<div className="sb-tab-list" role="tablist" aria-label="FoxProfile 标签页">
					{(state?.tabs || []).map((tab) => (
						<div
							key={`${tab.index}-${tab.url}`}
							className={`sb-tab-item${tab.active ? " is-active" : ""}`}
						>
							<button
								type="button"
								className="sb-tab-main"
								role="tab"
								aria-selected={tab.active}
								title={`${tab.title || "新标签页"}\n${tab.url || ""}`}
								onClick={() => handleSelectTab(tab.index)}
							>
								<span className="sb-tab-title">{tab.title || hostOf(tab.url) || "新标签页"}</span>
								{tab.url && <span className="sb-tab-host">{hostOf(tab.url)}</span>}
							</button>
							<button
								type="button"
								className="sb-tab-close"
								aria-label={`关闭标签 ${tab.title || tab.index}`}
								onClick={(e) => handleCloseTab(e, tab.index)}
							>
								<X size={11} aria-hidden="true" />
							</button>
						</div>
					))}
				</div>
				<button
					type="button"
					id="sbTabNew"
					className="sb-tab-new"
					disabled={!selectedProfile || !isRunning || Boolean(busy)}
					title="新建标签页"
					aria-label="新建标签页"
					onClick={handleNewTab}
				>
					<Plus size={14} aria-hidden="true" />
				</button>
			</div>

			<div className="sb-navbar">
				<button
					type="button"
					id="sbBack"
					className="sb-icon-btn"
					disabled={!selectedProfile || !isRunning || Boolean(busy)}
					title="后退"
					aria-label="后退"
					onClick={() =>
						selectedProfile &&
						void runAction("back", () => api.foxprofileBack(selectedProfile))
					}
				>
					<ArrowLeft size={14} aria-hidden="true" />
				</button>
				<button
					type="button"
					id="sbReload"
					className="sb-icon-btn"
					disabled={!selectedProfile || !isRunning || Boolean(busy) || !state?.url}
					title="刷新"
					aria-label="刷新"
					onClick={handleReload}
				>
					<RefreshCw size={14} aria-hidden="true" />
				</button>
				<form className="sb-address-form" onSubmit={handleNavigate}>
					<input
						id="sbAddressInput"
						className="sb-address-input"
						value={urlDraft}
						disabled={!selectedProfile || !status?.reachable}
						spellCheck={false}
						placeholder="输入 http(s):// 地址后按 Enter 导航"
						aria-label="浏览器地址"
						onFocus={() => {
							addressFocusedRef.current = true;
						}}
						onBlur={() => {
							addressFocusedRef.current = false;
							if (state?.url) setUrlDraft(state.url);
						}}
						onChange={(e) => setUrlDraft(e.target.value)}
					/>
					<button
						type="submit"
						id="sbGo"
						className="btn-xs sb-btn"
						disabled={!selectedProfile || !isRunning || Boolean(busy) || !urlDraft.trim()}
					>
						前往
					</button>
				</form>
				<label className="sb-autorefresh" title="仅当视图可见且 Profile 运行时每 1.5 秒刷新截图">
					<input
						type="checkbox"
						id="sbAutoRefresh"
						checked={autoRefresh}
						onChange={(e) => setAutoRefresh(e.target.checked)}
					/>
					<span>自动刷新 1.5s</span>
				</label>
			</div>

			<div className="sb-viewport-wrap">
				{state?.screenshotBase64 ? (
					<img
						ref={imgRef}
						id="sbViewportImg"
						className="sb-viewport-img"
						src={`data:image/png;base64,${state.screenshotBase64}`}
						alt="FoxProfile 实时浏览器视口"
						onClick={handleViewportClick}
						draggable={false}
					/>
				) : (
					<div className="sb-viewport-empty">
						<Globe size={26} strokeWidth={1.35} aria-hidden="true" />
						<span>
							{!status?.reachable
								? "FoxProfile 未连接。点击上方“启动 FoxProfile (--headed)”后选择 Profile。"
								: !selectedProfile
									? "请选择或新建一个 Profile 并绑定到当前工作区。"
									: !isRunning
										? `Profile ${selectedProfile} 尚未启动。点击“启动”后此处将显示实时视口。`
										: busy
											? "正在获取视口截图..."
											: "等待视口截图..."}
						</span>
					</div>
				)}
			</div>

			<div className="sb-inputbar">
				<form className="sb-keyboard-form" onSubmit={handleSendText}>
					<input
						id="sbKeyboardInput"
						className="sb-address-input"
						value={typeInput}
						disabled={!selectedProfile || !isRunning}
						placeholder="向当前焦点元素输入文本并提交..."
						aria-label="向焦点元素输入文本"
						onChange={(e) => setTypeInput(e.target.value)}
					/>
					<button
						type="submit"
						id="sbKeyboardSend"
						className="btn-xs sb-btn"
						disabled={!selectedProfile || !isRunning || Boolean(busy) || !typeInput}
					>
						输入
					</button>
				</form>
				<div className="sb-key-buttons">
					{["Enter", "Backspace", "Tab", "Escape"].map((key) => (
						<button
							key={key}
							type="button"
							className="sb-key-btn"
							disabled={!selectedProfile || !isRunning || Boolean(busy)}
							onClick={() => handlePressKey(key)}
						>
							{key}
						</button>
					))}
				</div>
				<div className="sb-hint">
					复杂滑块 / 验证码请直接切到桌面 FoxProfile 原生 <code>--headed</code> 窗口操作，同一会话无缝同步。
					{busyLabel && <span className="sb-busy-label"> · {busyLabel}</span>}
				</div>
			</div>

			{newProfileOpen && (
				<div className="sb-modal-backdrop" role="dialog" aria-modal="true" aria-label="新建 Profile">
					<form className="sb-modal" onSubmit={(e) => void handleCreateProfile(e)}>
						<div className="sb-modal-head">
							<span>新建 FoxProfile Profile</span>
							<button
								type="button"
								className="sb-icon-btn"
								aria-label="关闭新建 Profile"
								onClick={() => setNewProfileOpen(false)}
							>
								<X size={14} aria-hidden="true" />
							</button>
						</div>
						<label className="sb-field">
							<span>名称</span>
							<input
								id="sbNewProfileName"
								className="sb-address-input"
								value={newName}
								autoFocus
								placeholder="例如 secdeck_m4_smoke"
								onChange={(e) => setNewName(e.target.value)}
							/>
						</label>
						<label className="sb-field">
							<span>引擎</span>
							<select
								id="sbNewProfileEngine"
								className="sb-select"
								value={newEngine}
								onChange={(e) => setNewEngine(e.target.value as "camoufox" | "chrome")}
							>
								<option value="camoufox">camoufox (Firefox)</option>
								<option value="chrome">chrome (fingerprint-chromium)</option>
							</select>
						</label>
						<label className="sb-field">
							<span>代理（可选）</span>
							<input
								id="sbNewProfileProxy"
								className="sb-address-input"
								value={newProxy}
								placeholder="[scheme://][user:pass@]host:port"
								onChange={(e) => setNewProxy(e.target.value)}
							/>
						</label>
						<div className="sb-modal-actions">
							<button
								type="button"
								className="btn-xs"
								disabled={Boolean(busy)}
								onClick={() => setNewProfileOpen(false)}
							>
								取消
							</button>
							<button
								type="submit"
								id="sbConfirmNewProfile"
								className="btn-primary"
								disabled={Boolean(busy) || !newName.trim()}
							>
								{busy === "create-profile" ? "创建中..." : "创建并绑定"}
							</button>
						</div>
					</form>
				</div>
			)}
		</div>
	);
}

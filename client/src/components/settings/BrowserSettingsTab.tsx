import { useCallback, useEffect, useState } from "react";
import {
	CircleX,
	ExternalLink,
	FolderOpen,
	Globe,
	KeyRound,
	Play,
	RefreshCw,
	Save,
	ShieldCheck,
} from "lucide-react";
import { api } from "../../api";
import type { BrowserState, FoxProfileStatus, Workspace } from "../../types";

interface BrowserSettingsTabProps {
	activeWorkspace: Workspace | null;
	activeWsId: string | null;
	browserState: BrowserState | null;
	onCloseSettings: () => void;
	onOpenBrowserPreview: () => void;
	onOpenSharedBrowser: () => void;
	onBrowserStateChange: (state: BrowserState | null) => void;
	onToast: (msg: string) => void;
}

const ICON_BTN_STYLE = {
	display: "inline-flex",
	alignItems: "center",
	gap: "6px",
} as const;

export function BrowserSettingsTab({
	activeWorkspace,
	activeWsId,
	browserState,
	onCloseSettings,
	onOpenBrowserPreview,
	onOpenSharedBrowser,
	onBrowserStateChange,
	onToast,
}: BrowserSettingsTabProps) {
	const [fpStatus, setFpStatus] = useState<FoxProfileStatus | null>(null);
	const [urlInput, setUrlInput] = useState("http://127.0.0.1:8000");
	const [dirInput, setDirInput] = useState("");
	const [tokenInput, setTokenInput] = useState("");
	const [autoLaunch, setAutoLaunch] = useState(false);
	const [busy, setBusy] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);

	const profileDir = activeWorkspace
		? `${activeWorkspace.root_dir.replace(/[\\/]+$/, "")}/browser-profile`
		: "-";
	const isActive = Boolean(browserState?.active);

	const refreshFoxProfileStatus = useCallback(async () => {
		try {
			const st = await api.foxprofileStatus();
			setFpStatus(st);
			setUrlInput(st.url || "http://127.0.0.1:8000");
			setDirInput(st.dir || "");
			setAutoLaunch(Boolean(st.autoLaunch));
			setError(st.error || null);
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		}
	}, []);

	useEffect(() => {
		void refreshFoxProfileStatus();
	}, [refreshFoxProfileStatus]);

	async function handleSaveConfig(e: React.FormEvent) {
		e.preventDefault();
		setBusy("save");
		setError(null);
		try {
			const res = await api.foxprofileSaveConfig({
				url: urlInput.trim(),
				dir: dirInput.trim(),
				autoLaunch,
				...(tokenInput.trim() ? { token: tokenInput.trim() } : {}),
			});
			setFpStatus(res.status);
			setTokenInput("");
			onToast("FoxProfile 配置已保存（Token 不回显）");
		} catch (err) {
			const message = err instanceof Error ? err.message : String(err);
			setError(message);
			onToast(`保存失败：${message}`);
		} finally {
			setBusy(null);
		}
	}

	async function handleClearToken() {
		setBusy("clear-token");
		setError(null);
		try {
			const res = await api.foxprofileSaveConfig({ clearToken: true });
			setFpStatus(res.status);
			onToast("已清除已保存的 FoxProfile Token");
		} catch (err) {
			const message = err instanceof Error ? err.message : String(err);
			setError(message);
			onToast(`清除 Token 失败：${message}`);
		} finally {
			setBusy(null);
		}
	}

	async function handleStartFoxProfile() {
		setBusy("start");
		setError(null);
		try {
			const res = await api.foxprofileStart({ autoLaunch: true });
			setFpStatus(res.status);
			onToast(
				res.status.managedBySecDeck
					? "FoxProfile 已由 SecDeck 拉起"
					: "已复用正在运行的 FoxProfile",
			);
		} catch (err) {
			const message = err instanceof Error ? err.message : String(err);
			setError(message);
			onToast(`启动 FoxProfile 失败：${message}`);
		} finally {
			setBusy(null);
		}
	}

	return (
		<>
			<section className="settings-section-card" id="foxprofileSettingsCard">
				<div className="settings-section-head">
					<div className="settings-section-title">
						<span className="settings-section-icon">
							<ShieldCheck size={14} strokeWidth={1.65} aria-hidden="true" />
						</span>
						<span>FoxProfile 人机共用浏览器</span>
					</div>
					<span className={`badge ${fpStatus?.reachable ? "ok" : ""}`}>
						{fpStatus?.reachable ? "FoxProfile LIVE" : "未启动"}
					</span>
				</div>
				<div className="settings-section-desc">
					在线时优先使用 FoxProfile 独立浏览器视图（位置 1），模型侧通过
					<code> list_mcps → search_mcp_tools("foxprofile") </code>
					懒加载；人工接管锁开启时仅拦截 Agent 写操作，人类在视口或桌面
					<code> --headed </code>
					窗口操作不受影响。API Token 保存后只显示掩码，绝不回显明文。
				</div>
				<div className="settings-section-body">
					<div className="settings-row">
						<div className="settings-row-main">
							<span className="settings-row-title">连接状态</span>
							<span className="mono-sm" style={{ wordBreak: "break-all" }}>
								{fpStatus?.reachable
									? `${fpStatus.baseUrl} · ${fpStatus.managedBySecDeck ? "SecDeck 托管子进程" : "复用外部已运行实例"} · 运行中 Profile ${fpStatus.runningProfiles?.length ?? 0}`
									: fpStatus?.error || "无法连接 FoxProfile"}
							</span>
						</div>
						<div style={{ display: "flex", gap: "6px", flexWrap: "wrap" }}>
							<button
								type="button"
								className="btn-xs"
								style={ICON_BTN_STYLE}
								disabled={Boolean(busy)}
								onClick={() => void refreshFoxProfileStatus()}
							>
								<RefreshCw size={12} aria-hidden="true" />
								刷新状态
							</button>
							{!fpStatus?.reachable && (
								<button
									type="button"
									id="btnStartFoxProfileFromSettings"
									className="btn-primary"
									style={ICON_BTN_STYLE}
									disabled={Boolean(busy)}
									onClick={() => void handleStartFoxProfile()}
								>
									<Play size={12} aria-hidden="true" />
									{busy === "start" ? "启动中..." : "启动 FoxProfile (--headed)"}
								</button>
							)}
						</div>
					</div>

					<form onSubmit={(e) => void handleSaveConfig(e)} style={{ display: "flex", flexDirection: "column", gap: "9px" }}>
						<div className="settings-row">
							<div className="settings-row-main" style={{ flex: 1 }}>
								<span className="settings-row-title">FOXPROFILE_URL</span>
								<input
									id="foxprofileUrlInput"
									className="input-control"
									value={urlInput}
									onChange={(e) => setUrlInput(e.target.value)}
									placeholder="http://127.0.0.1:8000"
								/>
							</div>
						</div>
						<div className="settings-row">
							<div className="settings-row-main" style={{ flex: 1 }}>
								<span className="settings-row-title" style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
									<FolderOpen size={12} aria-hidden="true" />
									FOXPROFILE_DIR
								</span>
								<input
									id="foxprofileDirInput"
									className="input-control"
									value={dirInput}
									onChange={(e) => setDirInput(e.target.value)}
									placeholder="例如 G:\\pantest\\foxprofile"
								/>
							</div>
						</div>
						<div className="settings-row">
							<div className="settings-row-main" style={{ flex: 1 }}>
								<span className="settings-row-title" style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
									<KeyRound size={12} aria-hidden="true" />
									FOXPROFILE_API_TOKEN（可选）
								</span>
								<input
									id="foxprofileTokenInput"
									type="password"
									autoComplete="new-password"
									className="input-control"
									value={tokenInput}
									onChange={(e) => setTokenInput(e.target.value)}
									placeholder={
										fpStatus?.hasToken
											? `已配置（${fpStatus.tokenMasked || "••••••••"}，留空保持不变）`
											: "未配置，可留空"
									}
								/>
								<span className="mono-sm">
									Token 状态：{fpStatus?.hasToken ? `已配置 ${fpStatus.tokenMasked || "••••••••"}` : "未配置"}
								</span>
							</div>
							{fpStatus?.hasToken && (
								<button
									type="button"
									className="btn-xs"
									disabled={Boolean(busy)}
									onClick={() => void handleClearToken()}
								>
									清除 Token
								</button>
							)}
						</div>
						<label
							htmlFor="foxprofileAutoLaunch"
							style={{ display: "inline-flex", alignItems: "center", gap: 7, fontSize: 12, color: "var(--text-secondary)" }}
						>
							<input
								id="foxprofileAutoLaunch"
								type="checkbox"
								checked={autoLaunch}
								onChange={(e) => setAutoLaunch(e.target.checked)}
							/>
								autoLaunch：FoxProfile 未启动时允许 SecDeck 以 <code>python -m src.server --headed</code> 拉起（仅本机回环地址）
						</label>
						{error && (
							<div className="sb-error" role="alert">
								{error}
							</div>
						)}
						<div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
							<button
								type="submit"
								id="btnSaveFoxProfileConfig"
								className="btn-primary"
								style={ICON_BTN_STYLE}
								disabled={Boolean(busy)}
							>
								<Save size={13} aria-hidden="true" />
								{busy === "save" ? "保存中..." : "保存 FoxProfile 配置"}
							</button>
							<button
								type="button"
								id="btnOpenSharedBrowserView"
								className="btn-secondary"
								style={ICON_BTN_STYLE}
								onClick={() => {
									onCloseSettings();
									onOpenSharedBrowser();
								}}
							>
								<Globe size={13} aria-hidden="true" />
								打开人机共用浏览器视图
							</button>
						</div>
					</form>
				</div>
			</section>

			<section className="settings-section-card" id="browserSettingsCard">
				<div className="settings-section-head">
					<div className="settings-section-title">
						<span className="settings-section-icon">
							<Globe size={14} strokeWidth={1.65} aria-hidden="true" />
						</span>
						<span>旧版无头浏览器（Playwright 兜底）</span>
					</div>
					<span className={`badge ${isActive ? "ok" : ""}`}>{isActive ? "运行中" : "空闲"}</span>
				</div>

				<div className="settings-section-desc">
					FoxProfile 未运行或不可用时，Agent 会自动回退到该工作区隔离的 Playwright
					无头浏览器；下方仍可查看旧会话状态或一键切回 BrowserPanel.tsx 兜底。
				</div>

				<div className="settings-section-body">
					<div className="settings-row">
						<div className="settings-row-main">
							<span
								className="settings-row-title"
								style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}
							>
								<FolderOpen
									size={13}
									strokeWidth={1.65}
									aria-hidden="true"
									style={{ color: "var(--accent)" }}
								/>
								数据目录
							</span>
							<span className="mono-sm" style={{ wordBreak: "break-all" }}>
								{profileDir}
							</span>
						</div>
					</div>

					<div className="settings-row">
						<div className="settings-row-main">
							<span
								className="settings-row-title"
								style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}
							>
								<Globe
									size={13}
									strokeWidth={1.65}
									aria-hidden="true"
									style={{ color: "var(--accent)" }}
								/>
								当前地址
							</span>
							<span className="mono-sm" style={{ wordBreak: "break-all" }}>
								{browserState?.url || "(无)"}
							</span>
						</div>
					</div>

					<div
						style={{
							display: "flex",
							gap: "8px",
							flexWrap: "wrap",
							paddingTop: "4px",
							borderTop: "1px solid var(--border)",
						}}
					>
						<button
							type="button"
							id="btnOpenBrowserPreview"
							className="btn-secondary"
							style={ICON_BTN_STYLE}
							onClick={() => {
								onCloseSettings();
								onOpenBrowserPreview();
							}}
						>
							<ExternalLink size={13} strokeWidth={1.65} aria-hidden="true" />
							在右侧预览打开旧浏览器
						</button>
						{isActive && activeWsId && (
							<button
								type="button"
								id="btnCloseBrowserSession"
								className="btn-danger"
								style={ICON_BTN_STYLE}
								onClick={async () => {
									try {
										await api.browserClose(activeWsId);
										const res = await api.browserState(activeWsId);
										onBrowserStateChange(res.state);
										onToast("浏览器会话已关闭");
									} catch (err) {
										onToast(
											`关闭浏览器失败：${err instanceof Error ? err.message : String(err)}`,
										);
									}
								}}
							>
								<CircleX size={13} strokeWidth={1.65} aria-hidden="true" />
								关闭浏览器会话
							</button>
						)}
					</div>
				</div>
			</section>
		</>
	);
}

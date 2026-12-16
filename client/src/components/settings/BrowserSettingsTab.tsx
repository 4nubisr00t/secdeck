import { CircleX, ExternalLink, FolderOpen, Globe } from "lucide-react";
import { api } from "../../api";
import type { BrowserState, Workspace } from "../../types";

interface BrowserSettingsTabProps {
	activeWorkspace: Workspace | null;
	activeWsId: string | null;
	browserState: BrowserState | null;
	onCloseSettings: () => void;
	onOpenBrowserPreview: () => void;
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
	onBrowserStateChange,
	onToast,
}: BrowserSettingsTabProps) {
	const profileDir = activeWorkspace
		? `${activeWorkspace.root_dir.replace(/[\\/]+$/, "")}/browser-profile`
		: "-";
	const isActive = Boolean(browserState?.active);

	return (
		<section className="settings-section-card" id="browserSettingsCard">
			<div className="settings-section-head">
				<div className="settings-section-title">
					<span className="settings-section-icon">
						<Globe size={14} strokeWidth={1.65} aria-hidden="true" />
					</span>
					<span>内置作用域受控浏览器配置</span>
				</div>
				<span className={`badge ${isActive ? "ok" : ""}`}>{isActive ? "运行中" : "空闲"}</span>
			</div>

			<div className="settings-section-desc">
				浏览器会话由当前工作区托管，数据目录独立保存，仅用于授权范围内的页面访问。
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
						className="btn-primary"
						style={ICON_BTN_STYLE}
						onClick={() => {
							onCloseSettings();
							onOpenBrowserPreview();
						}}
					>
						<ExternalLink size={13} strokeWidth={1.65} aria-hidden="true" />
						在右侧预览打开浏览器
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
	);
}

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

	return (
		<div className="inspector-card">
			<div className="section-header">
				<span>内置作用域受控浏览器配置</span>
				<span className={`badge ${browserState?.active ? "ok" : ""}`}>
					{browserState?.active ? "运行中" : "空闲"}
				</span>
			</div>
			<div className="mono-sm">数据目录：{profileDir}</div>
			<div className="mono-sm">当前地址：{browserState?.url || "(无)"}</div>
			<div style={{ display: "flex", gap: "8px", marginTop: "4px" }}>
				<button
					type="button"
					className="btn-primary"
					onClick={() => {
						onCloseSettings();
						onOpenBrowserPreview();
					}}
				>
					在右侧预览打开浏览器
				</button>
				{browserState?.active && activeWsId && (
					<button
						type="button"
						className="btn-danger"
						onClick={async () => {
							try {
								await api.browserClose(activeWsId);
								const res = await api.browserState(activeWsId);
								onBrowserStateChange(res.state);
								onToast("浏览器会话已关闭");
							} catch (err) {
								onToast(`关闭浏览器失败：${err instanceof Error ? err.message : String(err)}`);
							}
						}}
					>
						关闭浏览器会话
					</button>
				)}
			</div>
		</div>
	);
}

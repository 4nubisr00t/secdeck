import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../api";
import { useWorkbenchStore } from "../stores/useWorkbenchStore";
import type { BrowserState, Workspace } from "../types";

interface BrowserPanelProps {
	workspace: Workspace | null;
	onError: (msg: string) => void;
}

export function BrowserPanel({ workspace, onError }: BrowserPanelProps) {
	const storeState = useWorkbenchStore((s) => s.browserState);
	const setStoreBrowserState = useWorkbenchStore((s) => s.setBrowserState);
	const [urlInput, setUrlInput] = useState("http://127.0.0.1:4100/api/health");
	const [typeInput, setTypeInput] = useState("");
	const [busy, setBusy] = useState(false);
	const [subTab, setSubTab] = useState<"network" | "console">("network");
	const imgRef = useRef<HTMLImageElement | null>(null);
	const onErrorRef = useRef(onError);
	onErrorRef.current = onError;
	const wsId = workspace?.id ?? null;

	const refreshState = useCallback(async () => {
		if (!wsId) return;
		try {
			const res = await api.browserState(wsId);
			setStoreBrowserState(res.state);
			if (res.state.url) setUrlInput(res.state.url);
		} catch (err) {
			onErrorRef.current(err instanceof Error ? err.message : String(err));
		}
	}, [wsId, setStoreBrowserState]);

	useEffect(() => {
		refreshState();
	}, [refreshState]);

	async function runAction(fn: () => Promise<{ state: BrowserState }>) {
		setBusy(true);
		try {
			const res = await fn();
			setStoreBrowserState(res.state);
			if (res.state.url) setUrlInput(res.state.url);
		} catch (err) {
			onErrorRef.current(err instanceof Error ? err.message : String(err));
		} finally {
			setBusy(false);
		}
	}

	function handleImageClick(e: React.MouseEvent<HTMLImageElement>) {
		if (!workspace || !storeState || !imgRef.current) return;
		const rect = imgRef.current.getBoundingClientRect();
		if (rect.width <= 0 || rect.height <= 0) return;
		const scaleX = storeState.viewport.width / rect.width;
		const scaleY = storeState.viewport.height / rect.height;
		const x = Math.round((e.clientX - rect.left) * scaleX);
		const y = Math.round((e.clientY - rect.top) * scaleY);
		runAction(() => api.browserClick(workspace.id, x, y));
	}

	if (!workspace) {
		return <div className="inspector-card"><span className="mono-sm">请先选择工作区。</span></div>;
	}

	return (
		<>
			<div className="inspector-card">
				<div className="section-header">
					<span>内置浏览器 (作用域受控)</span>
					<span className={`badge ${storeState?.active ? "ok" : ""}`}>{storeState?.active ? "运行中" : "空闲"}</span>
				</div>

				<form
					style={{ display: "flex", gap: "6px" }}
					onSubmit={(e) => {
						e.preventDefault();
						if (!urlInput.trim()) return;
						runAction(() => api.browserNavigate(workspace.id, urlInput.trim()));
					}}
				>
					<input
						id="browserUrlInput"
						className="input-control"
						value={urlInput}
						onChange={(e) => setUrlInput(e.target.value)}
						placeholder="http://127.0.0.1:..."
					/>
					<button type="submit" id="btnBrowserGo" className="btn-primary" disabled={busy}>
						访问
					</button>
				</form>

				<div style={{ display: "flex", gap: "6px", flexWrap: "wrap" }}>
					<button
						type="button"
						className="btn-xs"
						disabled={busy || !storeState?.active}
						onClick={() => runAction(() => api.browserBack(workspace.id))}
					>
						后退
					</button>
					<button
						type="button"
						className="btn-xs"
						disabled={busy || !storeState?.active}
						onClick={() => runAction(() => api.browserReload(workspace.id))}
					>
						刷新
					</button>
					<button
						type="button"
						className="btn-xs"
						disabled={busy || !storeState?.active}
						onClick={() => runAction(() => api.browserScroll(workspace.id, 400))}
					>
						向下滚动
					</button>
					<button type="button" className="btn-xs" disabled={busy} onClick={refreshState}>
						截屏
					</button>
					{storeState?.active && (
						<button
							type="button"
							id="btnBrowserClose"
							className="btn-danger"
							disabled={busy}
							onClick={async () => {
								await api.browserClose(workspace.id);
								refreshState();
							}}
						>
							关闭
						</button>
					)}
				</div>

				{storeState?.title && <div className="mono-sm">页面标题：{storeState.title}</div>}
			</div>

			{storeState?.screenshotBase64 ? (
				<>
					<div className="browser-viewport-wrap">
						<img
							ref={imgRef}
							id="browserScreenshotImg"
							className="browser-viewport-img"
							src={`data:image/png;base64,${storeState.screenshotBase64}`}
							alt="浏览器视口截图"
							onClick={handleImageClick}
						/>
					</div>

					<form
						style={{ display: "flex", gap: "6px" }}
						onSubmit={(e) => {
							e.preventDefault();
							if (!typeInput) return;
							runAction(() => api.browserType(workspace.id, typeInput, true));
							setTypeInput("");
						}}
					>
						<input
							className="input-control"
							value={typeInput}
							onChange={(e) => setTypeInput(e.target.value)}
							placeholder="向焦点元素输入文本并回车..."
						/>
						<button type="submit" className="btn-secondary" disabled={busy}>
							输入
						</button>
					</form>
				</>
			) : (
				<div className="inspector-card">
					<span className="mono-sm">
						在上方输入已授权目标 URL 并点击“访问”，即可启动工作区隔离的内置浏览器。
					</span>
				</div>
			)}

			<div className="inspector-card">
				<div style={{ display: "flex", gap: "6px" }}>
					<button
						type="button"
						className="btn-xs"
						style={subTab === "network" ? { borderColor: "var(--accent)", color: "var(--text)" } : undefined}
						onClick={() => setSubTab("network")}
					>
						网络请求 ({storeState?.network.length ?? 0})
					</button>
					<button
						type="button"
						className="btn-xs"
						style={subTab === "console" ? { borderColor: "var(--accent)", color: "var(--text)" } : undefined}
						onClick={() => setSubTab("console")}
					>
						控制台 ({storeState?.consoleLogs.length ?? 0})
					</button>
				</div>

				<div style={{ maxHeight: "180px", overflowY: "auto", display: "flex", flexDirection: "column", gap: "4px" }}>
					{subTab === "network" ? (
						(storeState?.network.length ?? 0) === 0 ? (
							<span className="mono-sm">暂未捕获网络请求。</span>
						) : (
							storeState!.network.slice(0, 30).map((n) => (
								<div key={n.id} className="mono-sm" style={{ borderBottom: "1px solid rgba(255,255,255,0.04)", paddingBottom: "3px" }}>
									<span className={`badge ${(n.status ?? 0) >= 400 || n.status === 0 ? "danger" : "ok"}`} style={{ marginRight: "6px" }}>
										{n.status ?? "-"}
									</span>
									<span>{n.method} {n.url}</span>
								</div>
							))
						)
					) : (
						(storeState?.consoleLogs.length ?? 0) === 0 ? (
							<span className="mono-sm">暂无控制台输出。</span>
						) : (
							storeState!.consoleLogs.slice(0, 30).map((c, idx) => (
								<div key={idx} className="mono-sm">
									[{c.type}] {c.text}
								</div>
							))
						)
					)}
				</div>
			</div>
		</>
	);
}

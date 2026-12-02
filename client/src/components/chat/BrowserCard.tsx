import { useWorkbenchStore } from "../../stores/useWorkbenchStore";

export function BrowserCard() {
	const browserState = useWorkbenchStore((s) => s.browserState);
	const collapsed = useWorkbenchStore((s) => s.browserCardCollapsed);
	const openPreview = useWorkbenchStore((s) => s.openPreview);
	const setCollapsed = useWorkbenchStore((s) => s.setBrowserCardCollapsed);

	if (!browserState?.active || collapsed) return null;

	let displayHost = browserState.url || "浏览器已启动";
	try {
		if (browserState.url) displayHost = new URL(browserState.url).host || browserState.url;
	} catch {
		/* keep raw */
	}

	return (
		<div
			className="browser-floating-card"
			id="browserFloatingCard"
			onClick={() => openPreview("browser")}
		>
			<div className="browser-floating-info">
				<div className="browser-floating-icon">
					<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
						<circle cx="12" cy="12" r="10" />
						<line x1="2" y1="12" x2="22" y2="12" />
						<path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z" />
					</svg>
				</div>
				<div>
					<div className="browser-floating-label">内置浏览器运行中</div>
					<div className="browser-floating-url">{displayHost}</div>
				</div>
			</div>
			<div className="browser-floating-right">
				{browserState.screenshotBase64 && (
					<img
						className="browser-floating-thumb"
						src={`data:image/png;base64,${browserState.screenshotBase64}`}
						alt="浏览器缩略图"
					/>
				)}
				<button
					type="button"
					className="browser-floating-close"
					title="隐藏悬浮卡片"
					onClick={(e) => {
						e.stopPropagation();
						setCollapsed(true);
					}}
				>
					x
				</button>
			</div>
		</div>
	);
}

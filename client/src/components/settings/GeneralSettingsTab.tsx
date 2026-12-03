interface GeneralSettingsTabProps {
	onResetLayout: () => void;
	onToast: (msg: string) => void;
}

export function GeneralSettingsTab({ onResetLayout, onToast }: GeneralSettingsTabProps) {
	return (
		<div className="inspector-card">
			<div className="section-header">
				<span>界面与核心运行时</span>
				<span className="badge ok">统一底座 + DAG 编排</span>
			</div>
			<div className="mono-sm">
				核心引擎：Pi Coding Agent SDK + 统一 AgentSessionFactory + 三层防死锁上下文压缩守卫 + 可断点续跑 DAG 工作流引擎 + OpenHanako 核心原语（StreamStore、SessionLock、CheckpointStore、WorkflowJournal、McpStdio/AutoHttp、PinnedMemory、StreamGuard、ToolPairing）。
			</div>
			<div style={{ display: "flex", gap: "8px", marginTop: "6px" }}>
				<button
					type="button"
					id="btnResetLayout"
					className="btn-secondary"
					onClick={() => {
						onResetLayout();
						onToast("面板布局已重置为默认极简两栏布局");
					}}
				>
					重置面板布局
				</button>
			</div>
		</div>
	);
}

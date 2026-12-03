import type { ApprovalMode, Workspace } from "../../types";

interface SecuritySettingsTabProps {
	activeWorkspace: Workspace | null;
	onToggleMode: (mode: ApprovalMode) => void;
}

export function SecuritySettingsTab({ activeWorkspace, onToggleMode }: SecuritySettingsTabProps) {
	return (
		<div className="inspector-card">
			<div className="section-header">
				<span>执行策略与安全护栏</span>
				<span className={`pill-toggle ${activeWorkspace?.approval_mode || "supervised"}`}>
					{activeWorkspace?.approval_mode === "auto" ? "自动放行" : "受控审批"}
				</span>
			</div>
			<div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
				<button
					type="button"
					className={activeWorkspace?.approval_mode === "supervised" ? "btn-primary" : "btn-secondary"}
					onClick={() => onToggleMode("supervised")}
				>
					受控审批（支持单次允许 / 本会话放行同类）
				</button>
				<button
					type="button"
					className={activeWorkspace?.approval_mode === "auto" ? "btn-primary" : "btn-secondary"}
					onClick={() => onToggleMode("auto")}
				>
					自动放行（仅限作用域内目标自动执行）
				</button>
			</div>
			<div className="mono-sm">
				已强制启用护栏：scope.json 网段/域名严格拦截、write/edit 工作区与只读源码硬边界、破坏性命令与 win32-bash-guard 阻断、单轮工具预算与连续报错熔断、Markdown 协议级 XSS 过滤、log-redactor + pii-guard + secret-fingerprint 自动脱敏。
			</div>
		</div>
	);
}

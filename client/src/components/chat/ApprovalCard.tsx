import { useState } from "react";
import { Check, CheckCheck, ShieldAlert, X } from "lucide-react";
import { api } from "../../api";
import { useWorkbenchStore } from "../../stores/useWorkbenchStore";
import type { ApprovalRequest } from "../../types";

export interface ApprovalCardProps {
	approval: ApprovalRequest;
	onSendCorrection?: (text: string) => void;
}

type DecisionAction = "allow" | "session" | "deny";

interface RiskInfo {
	level: "high" | "medium" | "low";
	label: string;
	badgeClass: "danger" | "warn" | "ok";
}

function inferRisk(approval: ApprovalRequest): RiskInfo {
	const name = approval.toolName.toLowerCase();
	const preview = (approval.argsPreview || "").toLowerCase();

	const dangerousArg =
		/(rm\s+-rf|del\s+|remove-item|format\s+|mkfs|dd\s+if=|shutdown|reboot|drop\s+table|truncate|chmod\s+777|reg\s+delete|>\s*\/)/;
	const mutatingTool =
		/(write|edit|delete|remove|move|rename|upload|exec|shell|command|bash|powershell|terminal|rollback|docker|wsl|browser_click|browser_type)/;
	if (dangerousArg.test(preview) || mutatingTool.test(name)) {
		return { level: "high", label: "高风险", badgeClass: "danger" };
	}

	const mediumTool = /(browser_|http_|fetch|network|scan|probe|toolpack|mcp|web_|curl|wget)/;
	if (mediumTool.test(name)) {
		return { level: "medium", label: "中风险", badgeClass: "warn" };
	}

	const readOnlyTool = /(read|list|grep|search|get|stat|tree|view|source_)/;
	if (readOnlyTool.test(name)) {
		return { level: "low", label: "低风险", badgeClass: "ok" };
	}

	return { level: "medium", label: "中风险", badgeClass: "warn" };
}

export function ApprovalCard({ approval, onSendCorrection }: ApprovalCardProps) {
	const showToast = useWorkbenchStore((s) => s.showToast);
	const [busy, setBusy] = useState<DecisionAction | null>(null);
	const [showNote, setShowNote] = useState(false);
	const [denyNote, setDenyNote] = useState("");

	const risk = inferRisk(approval);
	const noteText = denyNote.trim();

	async function handleDecision(action: DecisionAction) {
		if (busy) return;
		setBusy(action);
		try {
			if (action === "deny") {
				await api.resolveApproval(approval.approvalId, false);
				showToast(`已拒绝执行：${approval.toolName}`);
				if (noteText) {
					onSendCorrection?.(noteText);
					setDenyNote("");
					setShowNote(false);
				}
			} else if (action === "session") {
				await api.resolveApproval(approval.approvalId, true, true);
				showToast(`本会话已放行同类工具：${approval.toolName}`);
			} else {
				await api.resolveApproval(approval.approvalId, true);
				showToast(`已允许执行：${approval.toolName}`);
			}
		} catch (err) {
			showToast(`审批操作失败：${err instanceof Error ? err.message : String(err)}`);
		} finally {
			setBusy(null);
		}
	}

	return (
		<div className="approval-card">
			<div className="approval-card-title">
				<span
					style={{
						display: "inline-flex",
						alignItems: "center",
						gap: 6,
						flexWrap: "wrap",
						minWidth: 0,
					}}
				>
					<ShieldAlert
						size={15}
						strokeWidth={1.9}
						style={{ color: "var(--amber)", flexShrink: 0 }}
						aria-hidden="true"
					/>
					<span>需要确认执行</span>
					<code
						style={{
							fontFamily: "var(--font-mono)",
							fontSize: "12px",
							fontWeight: 600,
							color: "var(--text)",
						}}
					>
						{approval.toolName}
					</code>
					{approval.subagentRunId && (
						<span className="mono-sm">子代理 {approval.subagentRunId}</span>
					)}
				</span>
				<span style={{ display: "inline-flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
					<span className="badge info">受控审批</span>
					<span
						className={`badge ${risk.badgeClass}`}
						title="根据工具类型与参数自动评估的参考风险级别"
					>
						{risk.label}
					</span>
				</span>
			</div>

			<pre className="approval-command">{approval.argsPreview || "{}"}</pre>

			<div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
				<button
					type="button"
					className="btn-xs"
					style={{ alignSelf: "flex-start" }}
					aria-expanded={showNote}
					disabled={busy !== null}
					onClick={() => setShowNote((v) => !v)}
				>
					{showNote ? "收起纠偏说明" : "拒绝时附带纠偏说明..."}
				</button>
				{showNote && (
					<textarea
						className="textarea-control"
						rows={2}
						style={{ minHeight: 58, resize: "vertical" }}
						value={denyNote}
						disabled={busy !== null}
						placeholder="可选：说明拒绝原因，并告知助手应如何调整（拒绝后会作为纠偏说明发送给助手）"
						aria-label="拒绝时附带纠偏说明"
						onChange={(e) => setDenyNote(e.target.value)}
					/>
				)}
			</div>

			<div className="approval-actions">
				<button
					type="button"
					className="btn-danger"
					disabled={busy !== null}
					title={noteText ? "拒绝并发送纠偏说明" : "拒绝本次工具执行"}
					onClick={() => handleDecision("deny")}
				>
					<X size={14} strokeWidth={2.1} aria-hidden="true" />
					{busy === "deny" ? "拒绝中..." : "拒绝"}
				</button>
				<button
					type="button"
					className="btn-secondary"
					disabled={busy !== null}
					title={`本会话内后续 ${approval.toolName} 调用免弹窗放行（仍强制校验 scope.json 边界）`}
					onClick={() => handleDecision("session")}
				>
					<CheckCheck size={14} strokeWidth={2} aria-hidden="true" />
					{busy === "session" ? "放行中..." : "本会话放行"}
				</button>
				<button
					type="button"
					className="btn-primary"
					disabled={busy !== null}
					title="仅允许本次工具执行"
					onClick={() => handleDecision("allow")}
				>
					<Check size={14} strokeWidth={2.2} aria-hidden="true" />
					{busy === "allow" ? "允许中..." : "允许一次"}
				</button>
			</div>
		</div>
	);
}

import { useEffect, useRef, useState, type CSSProperties } from "react";
import { api } from "../../../api";
import { renderMarkdownSafe } from "../../../utils/markdownSafe";
import type { NodeDomainPayload, OpsNode } from "../../../types";

interface SubWinDualTrackTabProps {
	payload: NodeDomainPayload | null;
	node: OpsNode | null;
	showToast: (msg: string) => void;
}

const KV_GRID: CSSProperties = {
	display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 8, padding: "8px 10px",
};

function formatPayloadValue(value: unknown): string {
	if (value === null || value === undefined) return "";
	if (typeof value === "string") return value;
	if (typeof value === "number" || typeof value === "boolean") return String(value);
	try {
		return JSON.stringify(value, null, 2) ?? String(value);
	} catch {
		return String(value);
	}
}

function buildExtractedRows(data: NodeDomainPayload["extracted_data"]): Array<{ key: string; value: string }> {
	if (data === undefined || data === null) return [];
	if (typeof data === "string") return data.trim() ? [{ key: "text", value: data }] : [];
	if (Array.isArray(data)) return data.map((item, idx) => ({ key: `[${idx}]`, value: formatPayloadValue(item) }));
	if (typeof data === "object") {
		return Object.entries(data as Record<string, unknown>).map(([key, value]) => ({
			key, value: formatPayloadValue(value),
		}));
	}
	return [{ key: "value", value: formatPayloadValue(data) }];
}

async function copyToClipboard(text: string): Promise<boolean> {
	if (!text) return false;
	try {
		if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
			await navigator.clipboard.writeText(text);
		} else {
			const helper = document.createElement("textarea");
			helper.value = text;
			helper.style.position = "fixed";
			helper.style.opacity = "0";
			document.body.appendChild(helper);
			helper.select();
			document.execCommand("copy");
			helper.remove();
		}
		return true;
	} catch {
		return false;
	}
}

export function SubWinDualTrackTab({ payload, node, showToast }: SubWinDualTrackTabProps) {
	const [leftSource, setLeftSource] = useState<"pseudocode" | "asm">("pseudocode");
	const [copiedKey, setCopiedKey] = useState<string | null>(null);
	const copyTimer = useRef<number | null>(null);

	const hasReverse = Boolean(
		payload && (
			payload.semantic_name || payload.original_name || payload.raw_pseudocode || payload.cleaned_code ||
			payload.raw_asm || (payload.extracted_data !== undefined && payload.extracted_data !== null) ||
			payload.address
		),
	);
	const extractedRows = buildExtractedRows(payload?.extracted_data);
	const leftCode = leftSource === "asm" ? payload?.raw_asm || "" : payload?.raw_pseudocode || "";

	useEffect(() => {
		if (!payload) return;
		if (!payload.raw_pseudocode && payload.raw_asm) setLeftSource("asm");
	}, [payload]);

	useEffect(() => () => {
		if (copyTimer.current !== null) window.clearTimeout(copyTimer.current);
	}, []);

	async function handleCopy(text: string, key?: string) {
		const ok = await copyToClipboard(text);
		showToast(ok ? "已复制" : "复制失败，请手动复制");
		if (!ok || !key) return;
		setCopiedKey(key);
		if (copyTimer.current !== null) window.clearTimeout(copyTimer.current);
		copyTimer.current = window.setTimeout(() => setCopiedKey(null), 1200);
	}

	const copyAttr = (key: string) => (copiedKey === key ? "true" : undefined);

	return (
		<div className="node-subwin-stream">
			{payload && hasReverse ? (
				<>
					<div className="dual-track-pane">
						<div className="dual-track-pane-header">
							<span className="dual-track-pane-title">逆向双轨标识</span>
							{payload.address ? <span className="ops-badge-re-addr">{payload.address}</span> : null}
						</div>
						<div style={KV_GRID}>
							<div>
								<div className="mono-sm">semantic_name（语义名）</div>
								<div style={{ fontWeight: 700, color: "var(--text)", fontSize: "var(--fs-sm)" }}>
									{payload.semantic_name || "—"}
								</div>
							</div>
							<div>
								<div className="mono-sm">original_name（原始名）</div>
								<div className="mono-sm" style={{ color: "var(--text-secondary)", fontSize: "var(--fs-sm)" }}>
									{payload.original_name || "—"}
								</div>
							</div>
							<div>
								<div className="mono-sm">address（地址）</div>
								<span className="ops-badge-re-addr">{payload.address || "—"}</span>
							</div>
						</div>
					</div>

					<div className="dual-track-grid">
						<div className="dual-track-pane">
							<div className="dual-track-pane-header">
								<span className="dual-track-pane-title">原始轨</span>
								<div style={{ display: "flex", alignItems: "center", gap: 3 }}>
									<button type="button" className={`btn-xs${leftSource === "pseudocode" ? " active" : ""}`}
										onClick={() => setLeftSource("pseudocode")}>
										原始伪代码
									</button>
									<button type="button" className={`btn-xs${leftSource === "asm" ? " active" : ""}`}
										onClick={() => setLeftSource("asm")}>
										原始汇编
									</button>
								</div>
							</div>
							<pre className="dual-track-code"><code>{leftCode || "（未提供）"}</code></pre>
						</div>
						<div className="dual-track-pane">
							<div className="dual-track-pane-header">
								<span className="dual-track-pane-title">整理后的语义代码</span>
							</div>
							<pre className="dual-track-code">
								<code>{payload.cleaned_code || "（未提供整理后的语义代码）"}</code>
							</pre>
						</div>
					</div>

					{extractedRows.length > 0 ? (
						<div>
							<div className="section-header" style={{ marginBottom: 4 }}>
								<span>提取数据 (extracted_data)</span>
							</div>
							<div className="dual-track-kv-wrap">
								<table className="dual-track-kv-table">
									<thead>
										<tr><th>键</th><th>值</th><th>复制</th></tr>
									</thead>
									<tbody>
										{extractedRows.map((row, idx) => {
											const rowKey = `${row.key}-${idx}`;
											return (
												<tr key={rowKey}>
													<td><code>{row.key}</code></td>
													<td className="dual-track-kv-value" style={{ whiteSpace: "pre-wrap" }}>
														{row.value || "—"}
													</td>
													<td style={{ whiteSpace: "nowrap" }}>
														<button type="button" className="dual-track-kv-copy"
															data-copied={copyAttr(rowKey)}
															style={{ border: "none", background: "transparent", padding: 0 }}
															onClick={() => void handleCopy(row.value, rowKey)}>
															复制
														</button>
													</td>
												</tr>
											);
										})}
									</tbody>
								</table>
							</div>
						</div>
					) : null}
				</>
			) : (
				<div className="mono-sm">该节点暂无逆向双轨载荷（domain_payload_json 中未发现逆向字段）。</div>
			)}

			{payload?.source_ref || payload?.repro_cmd || payload?.http_exchange || payload?.capability_gained || node?.body_md ? (
				<div className="inspector-card" style={{ gap: 8 }}>
					{payload?.source_ref ? (
						<div>
							<div className="mono-sm">source_ref</div>
							<div style={{ wordBreak: "break-all", fontSize: "var(--fs-sm)", color: "var(--text-secondary)" }}>
								{payload.source_ref}
							</div>
						</div>
					) : null}
					{payload?.capability_gained ? (
						<div>
							<div className="mono-sm">capability_gained</div>
							<div style={{ wordBreak: "break-word", fontSize: "var(--fs-sm)", color: "var(--text-secondary)" }}>
								{payload.capability_gained}
							</div>
						</div>
					) : null}
					{payload?.repro_cmd ? (
						<div>
							<div className="section-header">
								<span>repro_cmd</span>
								<button type="button" className="btn-xs" onClick={() => void handleCopy(payload.repro_cmd || "")}>复制</button>
							</div>
							<pre className="dual-track-code" style={{ borderRadius: "var(--radius-md)" }}>
								<code>{payload.repro_cmd}</code>
							</pre>
						</div>
					) : null}
					{payload?.http_exchange ? (
						<div>
							<div className="section-header">
								<span>http_exchange</span>
								<button type="button" className="btn-xs" onClick={() => void handleCopy(payload.http_exchange || "")}>复制</button>
							</div>
							<pre className="dual-track-code" style={{ borderRadius: "var(--radius-md)" }}>
								<code>{payload.http_exchange}</code>
							</pre>
						</div>
					) : null}
					{node?.body_md ? (
						<div>
							<div className="section-header"><span>节点正文</span></div>
							<div className="markdown-body" dangerouslySetInnerHTML={{ __html: renderMarkdownSafe(node.body_md) }} />
						</div>
					) : null}
				</div>
			) : null}

		</div>
	);
}

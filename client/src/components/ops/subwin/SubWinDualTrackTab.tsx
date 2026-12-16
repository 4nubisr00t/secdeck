import hljs from "highlight.js/lib/core";
import c from "highlight.js/lib/languages/c";
import cpp from "highlight.js/lib/languages/cpp";
import json from "highlight.js/lib/languages/json";
import plaintext from "highlight.js/lib/languages/plaintext";
import python from "highlight.js/lib/languages/python";
import x86asm from "highlight.js/lib/languages/x86asm";
import {
	Binary,
	Braces,
	Check,
	Copy,
	Crosshair,
	Database,
	FileText,
	Globe,
	Terminal,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { renderMarkdownSafe } from "../../../utils/markdownSafe";
import { highlightCodeHtml } from "../../../utils/syntaxHighlight";
import type { NodeDomainPayload, OpsNode } from "../../../types";

interface SubWinDualTrackTabProps {
	payload: NodeDomainPayload | null;
	node: OpsNode | null;
	showToast: (msg: string) => void;
}

type HljsLanguage = "c" | "cpp" | "x86asm" | "python" | "json" | "plaintext";

const LANGUAGE_LABELS: Record<HljsLanguage, string> = {
	c: "C",
	cpp: "C/C++",
	x86asm: "x86-64 ASM",
	python: "Python",
	json: "JSON",
	plaintext: "TEXT",
};

// 独立注册 VB-1 所需的轻量语言集，不依赖其他并行 worker 模块
hljs.registerLanguage("c", c);
hljs.registerLanguage("cpp", cpp);
hljs.registerLanguage("x86asm", x86asm);
hljs.registerLanguage("python", python);
hljs.registerLanguage("json", json);
hljs.registerLanguage("plaintext", plaintext);

const KV_GRID: CSSProperties = {
	display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 8, padding: "8px 10px",
};

function escapeHtml(value: string): string {
	return value
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;")
		.replace(/'/g, "&#39;");
}

function detectCodeLanguage(code: string, fallback: HljsLanguage): HljsLanguage {
	const trimmed = code.trim();
	if (!trimmed) return "plaintext";
	if (
		(trimmed.startsWith("{") && trimmed.endsWith("}")) ||
		(trimmed.startsWith("[") && trimmed.endsWith("]"))
	) {
		try {
			JSON.parse(trimmed);
			return "json";
		} catch {
			/* not valid JSON, continue detection */
		}
	}
	if (
		/^\s*(?:def|class|import|from|async\s+def)\b/m.test(trimmed) ||
		/\bself\b|\bNone\b|\bTrue\b|\bFalse\b/.test(trimmed)
	) {
		return "python";
	}
	if (
		/^\s*(?:#include|#define|typedef|struct|enum|union)\b/m.test(trimmed) ||
		/\b(?:int|void|char|unsigned|size_t|uint\d+_t|static|const)\b/.test(trimmed) ||
		/;\s*$/m.test(trimmed)
	) {
		return "cpp";
	}
	if (
		/\b(?:mov|lea|push|pop|call|ret|jmp|jnz|jz|cmp|xor|add|sub|test)\b/i.test(trimmed) &&
		/(?:0x[0-9a-f]+|\b(?:eax|ebx|ecx|edx|rax|rbx|rcx|rdx|rsp|rbp|rsi|rdi)\b)/i.test(trimmed)
	) {
		return "x86asm";
	}
	return fallback;
}

/**
 * highlight.js 会对其输出做 HTML 转义；fallback 分支同样显式转义，
 * 因此结果可安全用于 dangerouslySetInnerHTML，避免 XSS。
 */
function highlightToHtml(source: string, language: HljsLanguage): string {
	if (!source) return "";
	if (language === "plaintext") return escapeHtml(source);
	try {
		if (!hljs.getLanguage(language)) return escapeHtml(source);
		return hljs.highlight(source, { language, ignoreIllegals: true }).value;
	} catch {
		return escapeHtml(source);
	}
}

function buildLineNumbers(code: string): number[] {
	if (!code) return [];
	return Array.from({ length: code.split("\n").length }, (_, index) => index + 1);
}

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
	const [syncScroll, setSyncScroll] = useState(true);
	const copyTimer = useRef<number | null>(null);
	const leftCodeScrollRef = useRef<HTMLDivElement | null>(null);
	const rightCodeScrollRef = useRef<HTMLDivElement | null>(null);
	const syncingRef = useRef<"left" | "right" | null>(null);

	const rawPseudocode = typeof payload?.raw_pseudocode === "string" ? payload.raw_pseudocode : "";
	const rawAsm = typeof payload?.raw_asm === "string" ? payload.raw_asm : "";
	const rawDisasmValue = payload?.raw_disasm;
	const rawDisasm = typeof rawDisasmValue === "string" ? rawDisasmValue : "";
	const disasmCode = rawAsm || rawDisasm;
	const cleanedCode = typeof payload?.cleaned_code === "string" ? payload.cleaned_code : "";

	const semanticName = typeof payload?.semantic_name === "string" ? payload.semantic_name.trim() : "";
	const originalName = typeof payload?.original_name === "string" ? payload.original_name.trim() : "";
	const symbolValue = payload?.symbol;
	const symbolName = typeof symbolValue === "string" ? symbolValue.trim() : "";
	const payloadAddress = typeof payload?.address === "string" ? payload.address.trim() : "";
	const nodeAddressValue = (node as unknown as { address?: unknown } | null)?.address;
	const nodeAddress = typeof nodeAddressValue === "string" ? nodeAddressValue.trim() : "";
	const addressLabel = payloadAddress || nodeAddress;

	const sourceRef = typeof payload?.source_ref === "string" ? payload.source_ref : "";
	const reproCode = typeof payload?.repro_cmd === "string" ? payload.repro_cmd : "";
	const httpCode = typeof payload?.http_exchange === "string" ? payload.http_exchange : "";
	const capabilityGained = typeof payload?.capability_gained === "string" ? payload.capability_gained : "";

	const hasCodeTrack = Boolean(rawPseudocode || disasmCode || cleanedCode);
	const hasEvidence = Boolean(
		payload && (
			(payload.extracted_data !== undefined && payload.extracted_data !== null) ||
			sourceRef ||
			reproCode ||
			httpCode ||
			addressLabel ||
			symbolName ||
			originalName ||
			semanticName
		),
	);
	const hasIdentity = Boolean(payload && (semanticName || originalName || addressLabel || symbolName));
	const hasEvidenceCard = Boolean(
		sourceRef || reproCode || httpCode || capabilityGained || node?.body_md,
	);

	const extractedRows = buildExtractedRows(payload?.extracted_data);
	const leftCode = leftSource === "asm" ? disasmCode : rawPseudocode;

	const leftLanguage: HljsLanguage = leftCode
		? leftSource === "asm"
			? "x86asm"
			: detectCodeLanguage(leftCode, "cpp")
		: "plaintext";
	const cleanedLanguage = useMemo<HljsLanguage>(
		() => (cleanedCode ? detectCodeLanguage(cleanedCode, "python") : "plaintext"),
		[cleanedCode],
	);
	const leftHighlighted = useMemo(
		() => highlightToHtml(leftCode, leftLanguage),
		[leftCode, leftLanguage],
	);
	const cleanedHighlighted = useMemo(
		() => highlightToHtml(cleanedCode, cleanedLanguage),
		[cleanedCode, cleanedLanguage],
	);
	const leftLineNumbers = useMemo(() => buildLineNumbers(leftCode), [leftCode]);
	const cleanedLineNumbers = useMemo(() => buildLineNumbers(cleanedCode), [cleanedCode]);
	const reproHighlight = useMemo(() => highlightCodeHtml(reproCode, "bash"), [reproCode]);
	const httpHighlight = useMemo(() => highlightCodeHtml(httpCode, "http"), [httpCode]);

	useEffect(() => {
		if (!payload) return;
		if (!rawPseudocode && disasmCode) setLeftSource("asm");
	}, [payload, rawPseudocode, disasmCode]);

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

	function handleCodeScroll(source: "left" | "right") {
		if (!syncScroll) return;
		if (syncingRef.current === source) return;
		const src = source === "left" ? leftCodeScrollRef.current : rightCodeScrollRef.current;
		const dst = source === "left" ? rightCodeScrollRef.current : leftCodeScrollRef.current;
		if (!src || !dst) return;
		const srcMax = src.scrollHeight - src.clientHeight;
		const dstMax = dst.scrollHeight - dst.clientHeight;
		const ratio = srcMax > 0 ? src.scrollTop / srcMax : 0;
		syncingRef.current = source === "left" ? "right" : "left";
		dst.scrollTop = ratio * dstMax;
		window.requestAnimationFrame(() => {
			syncingRef.current = null;
		});
	}

	const copyAttr = (key: string) => (copiedKey === key ? "true" : undefined);
	const renderCopyButton = (text: string, key: string, label: string) => (
		<button
			type="button"
			className="btn-xs"
			title={label}
			aria-label={label}
			disabled={!text}
			style={{ width: 24, padding: 0, flexShrink: 0 }}
			onClick={() => void handleCopy(text, key)}
		>
			{copiedKey === key ? (
				<Check size={12} strokeWidth={1.9} aria-hidden="true" />
			) : (
				<Copy size={12} strokeWidth={1.7} aria-hidden="true" />
			)}
		</button>
	);

	return (
		<div className="node-subwin-stream">
			{!hasCodeTrack && hasEvidence ? (
				<div className="dual-track-info-banner" role="status">
					<span>该节点暂无源码/反编译代码轨，下方展示核验与提取证据</span>
				</div>
			) : null}

			{payload && (hasCodeTrack || hasEvidence) ? (
				<>
					{hasIdentity ? (
						<div className="dual-track-pane">
							<div className="dual-track-pane-header">
								<span className="dual-track-pane-title">
									<Crosshair size={12} strokeWidth={1.8} aria-hidden="true" />
									<span>逆向双轨标识</span>
								</span>
								{addressLabel ? (
									<span className="ops-badge-re-addr" title={`地址 ${addressLabel}`}>
										{addressLabel}
									</span>
								) : null}
							</div>
							<div style={KV_GRID}>
								<div>
									<div className="mono-sm">semantic_name（语义名）</div>
									<div style={{ fontWeight: 700, color: "var(--text)", fontSize: "var(--fs-sm)" }}>
										{semanticName || "—"}
									</div>
								</div>
								<div>
									<div className="mono-sm">original_name（原始名）</div>
									<div className="mono-sm" style={{ color: "var(--text-secondary)", fontSize: "var(--fs-sm)" }}>
										{originalName || "—"}
									</div>
								</div>
								<div>
									<div className="mono-sm">address（地址）</div>
									<span className="ops-badge-re-addr">{addressLabel || "—"}</span>
								</div>
								{symbolName ? (
									<div>
										<div className="mono-sm">symbol（符号）</div>
										<div className="mono-sm" style={{ color: "var(--text-secondary)", fontSize: "var(--fs-sm)" }}>
											{symbolName}
										</div>
									</div>
								) : null}
							</div>
						</div>
					) : null}

					{hasCodeTrack ? (
						<>
							<div className="dual-track-toolbar">
								<span className="dual-track-toolbar-title">
									<Binary size={12} strokeWidth={1.8} aria-hidden="true" />
									<span>双轨代码对照</span>
								</span>
								<button
									type="button"
									className={`btn-xs${syncScroll ? " active" : ""}`}
									aria-pressed={syncScroll}
									title="同步滚动左右代码轨"
									style={{ display: "inline-flex", alignItems: "center", gap: 4 }}
									onClick={() => setSyncScroll((value) => !value)}
								>
									<span>同步滚动</span>
								</button>
							</div>

							<div className="dual-track-grid">
								<div className="dual-track-pane">
									<div className="dual-track-pane-header">
										<span className="dual-track-pane-title">
											<Binary size={12} strokeWidth={1.8} aria-hidden="true" />
											<span>原始轨</span>
											<span className="canvas-hud-badge" title={`语法高亮：${LANGUAGE_LABELS[leftLanguage]}`}>
												{LANGUAGE_LABELS[leftLanguage]}
											</span>
											{addressLabel ? (
												<span className="ops-badge-re-addr" title={`地址 ${addressLabel}`}>
													{addressLabel}
												</span>
											) : null}
										</span>
										<div style={{ display: "flex", alignItems: "center", gap: 3, flexShrink: 0 }}>
											<button type="button" className={`btn-xs${leftSource === "pseudocode" ? " active" : ""}`}
												aria-pressed={leftSource === "pseudocode"}
												onClick={() => setLeftSource("pseudocode")}>
												原始伪代码
											</button>
											<button type="button" className={`btn-xs${leftSource === "asm" ? " active" : ""}`}
												aria-pressed={leftSource === "asm"}
												onClick={() => setLeftSource("asm")}>
												原始汇编
											</button>
											{renderCopyButton(leftCode, "left-code", "复制原始轨代码")}
										</div>
									</div>
									{leftCode ? (
										<div
											className="dual-track-code-wrap"
											ref={leftCodeScrollRef}
											onScroll={() => handleCodeScroll("left")}
										>
											<div className="dual-track-linenos" aria-hidden="true">
												{leftLineNumbers.map((lineNumber) => (
													<span key={lineNumber}>{lineNumber}</span>
												))}
											</div>
											<pre className="dual-track-code">
												<code
													className={`hljs language-${leftLanguage}`}
													dangerouslySetInnerHTML={{ __html: leftHighlighted }}
												/>
											</pre>
										</div>
									) : (
										<pre className="dual-track-code">
											<code style={{ color: "var(--text-muted)" }}>（未提供）</code>
										</pre>
									)}
								</div>
								<div className="dual-track-pane">
									<div className="dual-track-pane-header">
										<span className="dual-track-pane-title">
											<Braces size={12} strokeWidth={1.8} aria-hidden="true" />
											<span>整理后的语义代码</span>
											<span className="canvas-hud-badge" title={`语法高亮：${LANGUAGE_LABELS[cleanedLanguage]}`}>
												{LANGUAGE_LABELS[cleanedLanguage]}
											</span>
											{addressLabel ? (
												<span className="ops-badge-re-addr" title={`地址 ${addressLabel}`}>
													{addressLabel}
												</span>
											) : null}
										</span>
										<div style={{ display: "flex", alignItems: "center", gap: 3, flexShrink: 0 }}>
											{renderCopyButton(cleanedCode, "right-code", "复制语义代码")}
										</div>
									</div>
									{cleanedCode ? (
										<div
											className="dual-track-code-wrap"
											ref={rightCodeScrollRef}
											onScroll={() => handleCodeScroll("right")}
										>
											<div className="dual-track-linenos" aria-hidden="true">
												{cleanedLineNumbers.map((lineNumber) => (
													<span key={lineNumber}>{lineNumber}</span>
												))}
											</div>
											<pre className="dual-track-code">
												<code
													className={`hljs language-${cleanedLanguage}`}
													dangerouslySetInnerHTML={{ __html: cleanedHighlighted }}
												/>
											</pre>
										</div>
									) : (
										<pre className="dual-track-code">
											<code style={{ color: "var(--text-muted)" }}>（未提供整理后的语义代码）</code>
										</pre>
									)}
								</div>
							</div>
						</>
					) : null}

					{extractedRows.length > 0 ? (
						<div>
							<div className="section-header" style={{ marginBottom: 4 }}>
								<span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
									<Database size={12} strokeWidth={1.8} aria-hidden="true" />
									<span>提取数据 (extracted_data)</span>
								</span>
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
															style={{
																border: "none",
																background: "transparent",
																padding: 0,
																display: "inline-flex",
																alignItems: "center",
																gap: 3,
															}}
															onClick={() => void handleCopy(row.value, rowKey)}>
															{copiedKey === rowKey ? (
																<Check size={11} strokeWidth={1.9} aria-hidden="true" />
															) : (
																<Copy size={11} strokeWidth={1.7} aria-hidden="true" />
															)}
															<span>复制</span>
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

			{hasEvidenceCard ? (
				<div className="inspector-card" style={{ gap: 8 }}>
					{sourceRef ? (
						<div>
							<div className="mono-sm">source_ref</div>
							<div style={{ wordBreak: "break-all", fontSize: "var(--fs-sm)", color: "var(--text-secondary)" }}>
								{sourceRef}
							</div>
						</div>
					) : null}
					{capabilityGained ? (
						<div>
							<div className="mono-sm">capability_gained</div>
							<div style={{ wordBreak: "break-word", fontSize: "var(--fs-sm)", color: "var(--text-secondary)" }}>
								{capabilityGained}
							</div>
						</div>
					) : null}
					{reproCode ? (
						<div>
							<div className="section-header">
								<span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
									<Terminal size={12} strokeWidth={1.8} aria-hidden="true" />
									<span>repro_cmd</span>
								</span>
								<button type="button" className="btn-xs" onClick={() => void handleCopy(reproCode, "repro_cmd")}>
									{copiedKey === "repro_cmd" ? (
										<Check size={11} strokeWidth={1.9} aria-hidden="true" />
									) : (
										<Copy size={11} strokeWidth={1.7} aria-hidden="true" />
									)}
									<span>复制</span>
								</button>
							</div>
							<pre className="dual-track-code" style={{ borderRadius: "var(--radius-md)" }}>
								<code
									className={`hljs language-${reproHighlight.language}`}
									dangerouslySetInnerHTML={{ __html: reproHighlight.html }}
								/>
							</pre>
						</div>
					) : null}
					{httpCode ? (
						<div>
							<div className="section-header">
								<span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
									<Globe size={12} strokeWidth={1.8} aria-hidden="true" />
									<span>http_exchange</span>
								</span>
								<button type="button" className="btn-xs" onClick={() => void handleCopy(httpCode, "http_exchange")}>
									{copiedKey === "http_exchange" ? (
										<Check size={11} strokeWidth={1.9} aria-hidden="true" />
									) : (
										<Copy size={11} strokeWidth={1.7} aria-hidden="true" />
									)}
									<span>复制</span>
								</button>
							</div>
							<pre className="dual-track-code" style={{ borderRadius: "var(--radius-md)" }}>
								<code
									className={`hljs language-${httpHighlight.language}`}
									dangerouslySetInnerHTML={{ __html: httpHighlight.html }}
								/>
							</pre>
						</div>
					) : null}
					{node?.body_md ? (
						<div>
							<div className="section-header">
								<span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
									<FileText size={12} strokeWidth={1.8} aria-hidden="true" />
									<span>节点正文</span>
								</span>
							</div>
							<div className="markdown-body" dangerouslySetInnerHTML={{ __html: renderMarkdownSafe(node.body_md) }} />
						</div>
					) : null}
				</div>
			) : null}
		</div>
	);
}

import hljs from "highlight.js/lib/core";
import c from "highlight.js/lib/languages/c";
import cpp from "highlight.js/lib/languages/cpp";
import x86asm from "highlight.js/lib/languages/x86asm";
import python from "highlight.js/lib/languages/python";
import typescript from "highlight.js/lib/languages/typescript";
import javascript from "highlight.js/lib/languages/javascript";
import json from "highlight.js/lib/languages/json";
import bash from "highlight.js/lib/languages/bash";
import http from "highlight.js/lib/languages/http";
import sql from "highlight.js/lib/languages/sql";
import xml from "highlight.js/lib/languages/xml";
import yaml from "highlight.js/lib/languages/yaml";
import diff from "highlight.js/lib/languages/diff";
import css from "highlight.js/lib/languages/css";
import markdown from "highlight.js/lib/languages/markdown";
import plaintext from "highlight.js/lib/languages/plaintext";

// Register only the curated language set so the client bundle stays lean.
hljs.registerLanguage("c", c);
hljs.registerLanguage("cpp", cpp);
hljs.registerLanguage("x86asm", x86asm);
hljs.registerLanguage("python", python);
hljs.registerLanguage("typescript", typescript);
hljs.registerLanguage("javascript", javascript);
hljs.registerLanguage("json", json);
hljs.registerLanguage("bash", bash);
hljs.registerLanguage("http", http);
hljs.registerLanguage("sql", sql);
hljs.registerLanguage("xml", xml);
hljs.registerLanguage("yaml", yaml);
hljs.registerLanguage("diff", diff);
hljs.registerLanguage("css", css);
hljs.registerLanguage("markdown", markdown);
hljs.registerLanguage("plaintext", plaintext);

const LANGUAGE_IDS = new Set([
	"c",
	"cpp",
	"x86asm",
	"python",
	"typescript",
	"javascript",
	"json",
	"bash",
	"http",
	"sql",
	"xml",
	"yaml",
	"diff",
	"css",
	"markdown",
	"plaintext",
]);

const ALIAS_TO_LANGUAGE: Record<string, string> = {
	// C / C++
	c: "c",
	h: "c",
	cpp: "cpp",
	"c++": "cpp",
	cxx: "cpp",
	cc: "cpp",
	hpp: "cpp",
	hh: "cpp",
	hxx: "cpp",
	ino: "cpp",
	// Assembly
	x86asm: "x86asm",
	asm: "x86asm",
	assembly: "x86asm",
	x86: "x86asm",
	nasm: "x86asm",
	masm: "x86asm",
	gas: "x86asm",
	intel: "x86asm",
	att: "x86asm",
	// Python
	python: "python",
	py: "python",
	py3: "python",
	python3: "python",
	pyi: "python",
	pyw: "python",
	// TypeScript / JavaScript
	typescript: "typescript",
	ts: "typescript",
	tsx: "typescript",
	mts: "typescript",
	cts: "typescript",
	javascript: "javascript",
	js: "javascript",
	jsx: "javascript",
	mjs: "javascript",
	cjs: "javascript",
	node: "javascript",
	// JSON family
	json: "json",
	json5: "json",
	jsonc: "json",
	jsonl: "json",
	ndjson: "json",
	geojson: "json",
	// Shell
	bash: "bash",
	sh: "bash",
	shell: "bash",
	zsh: "bash",
	ksh: "bash",
	console: "bash",
	shellscript: "bash",
	// HTTP
	http: "http",
	https: "http",
	request: "http",
	response: "http",
	rest: "http",
	// SQL
	sql: "sql",
	mysql: "sql",
	postgres: "sql",
	postgresql: "sql",
	sqlite: "sql",
	plsql: "sql",
	// XML / HTML
	xml: "xml",
	html: "xml",
	htm: "xml",
	xhtml: "xml",
	svg: "xml",
	xslt: "xml",
	xsl: "xml",
	rss: "xml",
	plist: "xml",
	vue: "xml",
	// YAML
	yaml: "yaml",
	yml: "yaml",
	// Diff
	diff: "diff",
	patch: "diff",
	// CSS
	css: "css",
	scss: "css",
	less: "css",
	// Markdown
	markdown: "markdown",
	md: "markdown",
	mdx: "markdown",
	// Plain text
	plaintext: "plaintext",
	plain: "plaintext",
	text: "plaintext",
	txt: "plaintext",
	log: "plaintext",
	output: "plaintext",
};

const EXT_TO_LANGUAGE: Record<string, string> = {
	c: "c",
	h: "c",
	cpp: "cpp",
	cc: "cpp",
	cxx: "cpp",
	hpp: "cpp",
	hh: "cpp",
	hxx: "cpp",
	ino: "cpp",
	asm: "x86asm",
	s: "x86asm",
	nasm: "x86asm",
	py: "python",
	pyi: "python",
	pyw: "python",
	ts: "typescript",
	tsx: "typescript",
	mts: "typescript",
	cts: "typescript",
	js: "javascript",
	jsx: "javascript",
	mjs: "javascript",
	cjs: "javascript",
	json: "json",
	json5: "json",
	jsonc: "json",
	jsonl: "json",
	ndjson: "json",
	sh: "bash",
	bash: "bash",
	zsh: "bash",
	ksh: "bash",
	http: "http",
	rest: "http",
	sql: "sql",
	xml: "xml",
	html: "xml",
	htm: "xml",
	xhtml: "xml",
	svg: "xml",
	xsl: "xml",
	xslt: "xml",
	plist: "xml",
	yaml: "yaml",
	yml: "yaml",
	diff: "diff",
	patch: "diff",
	css: "css",
	scss: "css",
	less: "css",
	md: "markdown",
	markdown: "markdown",
	mdx: "markdown",
	txt: "plaintext",
	text: "plaintext",
	log: "plaintext",
};

const SHELL_BASENAMES = new Set([
	".bashrc",
	".bash_profile",
	".bash_login",
	".bash_logout",
	".zshrc",
	".zprofile",
	".zshenv",
	".profile",
	".bash_history",
	".zsh_history",
]);

const LANGUAGE_LABELS: Record<string, string> = {
	c: "C",
	cpp: "C++",
	x86asm: "x86-64 ASM",
	python: "Python",
	typescript: "TypeScript",
	javascript: "JavaScript",
	json: "JSON",
	bash: "Bash",
	http: "HTTP",
	sql: "SQL",
	xml: "XML",
	yaml: "YAML",
	diff: "Diff",
	css: "CSS",
	markdown: "Markdown",
	plaintext: "Text",
};

function escapeHtml(value: string): string {
	return value
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;")
		.replace(/'/g, "&#39;");
}

/**
 * Normalize an arbitrary language label/alias to one of the registered
 * highlight.js language ids. Returns null when the language is unknown.
 */
export function normalizeLanguage(lang?: string | null): string | null {
	if (!lang) return null;
	let raw = String(lang).trim().toLowerCase();
	if (!raw) return null;
	raw = raw.replace(/^language-/, "").replace(/^\.+/, "");
	raw = raw.split(/[\s;,]/)[0];
	if (!raw) return null;
	if (LANGUAGE_IDS.has(raw)) return raw;
	return ALIAS_TO_LANGUAGE[raw] || null;
}

/**
 * Heuristically infer a highlight.js language id for unlabeled code fences.
 * Inspects raw code text so bare ``` fences in agent reports still get
 * accurate syntax highlighting instead of degrading to plaintext.
 */
export function detectCodeLanguage(code: string): string {
	const raw = typeof code === "string" ? code : String(code ?? "");
	const trimmed = raw.trim();
	if (!trimmed) return "plaintext";

	// 1. JSON / JSON-ish object or array payloads
	if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
		try {
			JSON.parse(trimmed);
			return "json";
		} catch {
			/* not strict JSON; fall through to JSON-ish check */
		}
		if (/"[^"\n]+"\s*:/.test(trimmed)) return "json";
	}

	// 2. HTTP request / response transcripts
	if (
		/^(?:GET|POST|PUT|DELETE|PATCH|HEAD|OPTIONS)\s+\/\S*\s+HTTP\/|^HTTP\/1\.[01]\s+\d{3}/m.test(
			trimmed,
		)
	) {
		return "http";
	}

	// 3. Shell commands / terminal output / CTF-style verdict lines
	if (
		/^\s*\$\s+\S|^\s*(?:PS\s+[A-Z]:\\|curl\s+|python3?\s+|node\s+|gcc\s+|objdump\s+|radare2\s+|gdb\s+|npm\s+|git\s+)|UNLOCKED:|REJECT:/m.test(
			trimmed,
		)
	) {
		return "bash";
	}

	// 4. x86 / x86-64 assembly
	if (
		/^0x[0-9a-f]+:|\b(?:mov|lea|xor|ror|rol|cmp|jne|je|jz|jnz|call|ret|push|pop|sub|add)\b.*\b(?:rax|rbx|rcx|rdx|rsi|rdi|rsp|rbp|eax|ebx|ecx|edx|r8|r9|0x[0-9a-f]+)\b/im.test(
			trimmed,
		)
	) {
		return "x86asm";
	}

	// 5. Python (check before C because Python also uses `return` and function calls)
	if (
		/^\s*(?:def\s+\w+\s*\(|import\s+\w+|from\s+\w+\s+import|for\s+\w+\s+in\s+|print\()/m.test(trimmed)
	) {
		return "python";
	}

	// 6. C / C++ or crypto/algorithmic formulas
	if (
		/#include\b|\b(?:uint8_t|uint32_t|int|void|char|return|const|struct)\b|[a-zA-Z_]\w*\s*\([^)]*\)\s*(?:\^|\||\+|-|==|!=)|key_body\[|ror8\(/.test(
			trimmed,
		)
	) {
		return "c";
	}

	// 7. SQL
	if (
		/\b(?:SELECT|INSERT\s+INTO|UPDATE|DELETE\s+FROM|CREATE\s+TABLE)\b.*\b(?:FROM|WHERE|VALUES|SET)\b/i.test(
			trimmed,
		)
	) {
		return "sql";
	}

	return "plaintext";
}

/**
 * Safely highlight a code string. All output is HTML-escaped (either by
 * highlight.js or by our own escaper for plaintext/fallback), so the result
 * is safe to inject with dangerouslySetInnerHTML.
 */
export function highlightCodeHtml(
	code: string,
	lang?: string,
): { html: string; language: string } {
	const source = typeof code === "string" ? code : String(code ?? "");
	const language = normalizeLanguage(lang) || "plaintext";
	if (language === "plaintext") {
		return { html: escapeHtml(source), language };
	}
	try {
		const result = hljs.highlight(source, { language, ignoreIllegals: true });
		let html = result.value;
		if (language === "bash") {
			html = html
				.replace(/(^|\n)(\$ )(\S+)/g, '$1<span class="hljs-meta">$2</span><span class="hljs-built_in">$3</span>')
				.replace(/(^|\n)(UNLOCKED:[^\n]*)/g, '$1<span class="hljs-addition">$2</span>')
				.replace(/(^|\n)(REJECT:[^\n]*)/g, '$1<span class="hljs-deletion">$2</span>');
		} else if (language === "c" && !html.includes("hljs-title")) {
			html = html.replace(/\b([a-zA-Z_]\w*)(\s*\()/g, '<span class="hljs-title function_">$1</span>$2');
		}
		return { html, language };
	} catch {
		return { html: escapeHtml(source), language: "plaintext" };
	}
}

/**
 * Infer a highlight.js language id from a file path / file name.
 */
export function inferLanguageFromPath(filePath: string): string {
	if (!filePath) return "plaintext";
	const clean = String(filePath).split(/[?#]/, 1)[0].replace(/\\/g, "/");
	const base = clean.slice(clean.lastIndexOf("/") + 1).toLowerCase();
	if (!base) return "plaintext";
	if (SHELL_BASENAMES.has(base)) return "bash";
	const dot = base.lastIndexOf(".");
	if (dot <= 0 || dot === base.length - 1) return "plaintext";
	const ext = base.slice(dot + 1);
	return EXT_TO_LANGUAGE[ext] || "plaintext";
}

function decodeHtmlEntities(input: string): string {
	return input.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z][a-zA-Z0-9]+);/g, (match, entity: string) => {
		if (entity.startsWith("#")) {
			const isHex = entity[1] === "x" || entity[1] === "X";
			const codePoint = Number.parseInt(entity.slice(isHex ? 2 : 1), isHex ? 16 : 10);
			if (!Number.isFinite(codePoint) || codePoint <= 0 || codePoint > 0x10ffff) return match;
			try {
				return String.fromCodePoint(codePoint);
			} catch {
				return match;
			}
		}
		switch (entity.toLowerCase()) {
			case "amp":
				return "&";
			case "lt":
				return "<";
			case "gt":
				return ">";
			case "quot":
				return '"';
			case "apos":
				return "'";
			case "nbsp":
				return "\u00a0";
			default:
				return match;
		}
	});
}

const CODE_BLOCK_PATTERN = /<pre><code(?:\s+class="([^"]*)")?\s*>([\s\S]*?)<\/code><\/pre>/g;

const SEVERITY_PILL_CLASS: Record<string, string> = {
	critical: "sev-critical",
	high: "sev-high",
	medium: "sev-medium",
	low: "sev-low",
	严重: "sev-critical",
	高危: "sev-high",
	中危: "sev-medium",
	低危: "sev-low",
};

function wrapMarkdownTables(html: string): string {
	return html.replace(/<table\b[^>]*>[\s\S]*?<\/table>/g, (match, offset: number, whole: string) => {
		const prefix = whole.slice(Math.max(0, offset - 96), offset);
		if (/<div\b[^>]*class="[^"]*\bmd-table-wrap\b[^"]*"[^>]*>\s*$/.test(prefix)) {
			return match;
		}
		return `<div class="md-table-wrap">${match}</div>`;
	});
}

function enhanceSeverityCells(html: string): string {
	return html.replace(/<td\b([^>]*)>([\s\S]*?)<\/td>/g, (match, attrs: string, inner: string) => {
		const strongMatch = /^\s*<strong(?:\s[^>]*)?>([\s\S]*?)<\/strong>\s*$/.exec(inner);
		const candidate = (strongMatch ? strongMatch[1] : inner).trim();
		if (!candidate || /<[^>]*>/.test(candidate)) return match;
		const pillClass = SEVERITY_PILL_CLASS[candidate.toLowerCase()] || SEVERITY_PILL_CLASS[candidate];
		if (!pillClass) return match;
		return `<td${attrs}><span class="sev-pill ${pillClass}">${candidate}</span></td>`;
	});
}

/**
 * Enhance the sanitized HTML produced by renderMarkdownSafe(): every generated
 * `<pre><code class="language-xxx">` block is wrapped in a `.code-block` shell
 * with a language label, copy button, and real highlight.js markup. Bare code
 * fences are auto-detected, standalone tables are wrapped in `.md-table-wrap`
 * for horizontal scrolling, and severity tokens inside table cells become
 * colored `.sev-pill` badges.
 *
 * Security: the incoming HTML is already sanitized by renderMarkdownSafe();
 * code text is entity-decoded only to re-highlight it, and highlight.js
 * re-escapes all markup. Language class names are normalized against the
 * registered whitelist, and severity labels are matched against an exact
 * allowlist, so no attacker-controlled attribute can leak into the returned
 * HTML. Code blocks are stored behind inert placeholders while tables are
 * enhanced so their inner content is never touched.
 */
export function enhanceMarkdownCodeBlocks(safeHtml: string): string {
	if (!safeHtml) return "";
	const codeBlocks: string[] = [];
	const withPlaceholders = safeHtml.replace(CODE_BLOCK_PATTERN, (_match, classValue: string | undefined, escapedCode: string) => {
		const langMatch = /(?:^|\s)language-([a-zA-Z0-9_+#.-]+)/.exec(classValue || "");
		const requested = langMatch ? langMatch[1] : "";
		const rawCode = decodeHtmlEntities(escapedCode);
		let language = normalizeLanguage(requested) || "plaintext";
		if (!requested || language === "plaintext") {
			const detected = detectCodeLanguage(rawCode);
			if (detected !== "plaintext") language = detected;
		}
		const highlighted = highlightCodeHtml(rawCode, language);
		const label = LANGUAGE_LABELS[language] || language;
		const safeLabel = escapeHtml(label);
		const safeClassLanguage = escapeHtml(highlighted.language);
		const rendered =
			`<div class="code-block">` +
			`<div class="code-block-header">` +
			`<span class="code-block-lang">${safeLabel}</span>` +
			`<button type="button" class="code-block-copy-btn" data-code-copy="true" aria-label="复制代码">复制</button>` +
			`</div>` +
			`<pre><code class="hljs language-${safeClassLanguage}">${highlighted.html}</code></pre>` +
			`</div>`;
		const placeholder = `\uE000SECCODE${codeBlocks.length}\uE001`;
		codeBlocks.push(rendered);
		return placeholder;
	});
	let enhanced = wrapMarkdownTables(withPlaceholders);
	enhanced = enhanceSeverityCells(enhanced);
	return enhanced.replace(/\uE000SECCODE(\d+)\uE001/g, (_match, index: string) => codeBlocks[Number(index)] ?? "");
}

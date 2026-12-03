import { marked, Renderer } from "marked";

const SAFE_URL_PROTOCOLS = new Set(["http:", "https:", "mailto:"]);
const MARKDOWN_CACHE_LIMIT = 300;
const markdownCache = new Map<string, string>();

function escapeHtmlAttr(value: string): string {
	return value
		.replace(/&/g, "&amp;")
		.replace(/"/g, "&quot;")
		.replace(/'/g, "&#39;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;");
}

function escapeHtmlText(value: string): string {
	return value
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;");
}

export function sanitizeMarkdownUrl(rawUrl: string | null | undefined): string | null {
	if (!rawUrl) return null;
	const trimmed = rawUrl.trim();
	if (!trimmed) return null;
	// Allow safe relative paths and in-page anchors
	if (
		trimmed.startsWith("#") ||
		trimmed.startsWith("/") ||
		trimmed.startsWith("./") ||
		trimmed.startsWith("../")
	) {
		// Reject protocol-relative URLs like //evil.com
		if (trimmed.startsWith("//")) return null;
		return trimmed;
	}
	try {
		const parsed = new URL(trimmed);
		if (SAFE_URL_PROTOCOLS.has(parsed.protocol.toLowerCase())) {
			return trimmed;
		}
		return null;
	} catch {
		return null;
	}
}

function createSafeRenderer(): Renderer {
	const renderer = new Renderer();

	// Escape raw inline/block HTML tokens instead of escaping '>' globally (preserves blockquotes)
	renderer.html = ({ text }) => escapeHtmlText(text);

	renderer.link = ({ href, title, tokens }) => {
		const text = renderer.parser.parseInline(tokens);
		const safeHref = sanitizeMarkdownUrl(href);
		if (!safeHref) {
			return `<span class="md-blocked-link" title="Blocked unsafe URL">${text}</span>`;
		}
		const titleAttr = title ? ` title="${escapeHtmlAttr(title)}"` : "";
		const isExternal = safeHref.startsWith("http://") || safeHref.startsWith("https://");
		const targetAttr = isExternal ? ` target="_blank" rel="noopener noreferrer"` : "";
		return `<a href="${escapeHtmlAttr(safeHref)}"${titleAttr}${targetAttr}>${text}</a>`;
	};

	renderer.image = ({ href, title, text }) => {
		const safeSrc = sanitizeMarkdownUrl(href);
		if (!safeSrc) {
			return `<span class="md-blocked-link">[image blocked: ${escapeHtmlText(text || "unsafe url")}]</span>`;
		}
		const altAttr = escapeHtmlAttr(text || "");
		const titleAttr = title ? ` title="${escapeHtmlAttr(title)}"` : "";
		return `<img src="${escapeHtmlAttr(safeSrc)}" alt="${altAttr}"${titleAttr} loading="lazy" />`;
	};

	return renderer;
}

const safeRenderer = createSafeRenderer();

/**
 * Render Markdown to sanitized HTML with strict URL protocol filtering (blocks javascript:/data:/vbscript:)
 * and an LRU cache to avoid re-parsing unchanged historical turns on every streaming delta.
 */
export function renderMarkdownSafe(src: string): string {
	if (!src) return "";
	const cached = markdownCache.get(src);
	if (cached !== undefined) {
		return cached;
	}

	const html = marked.parse(src, {
		async: false,
		gfm: true,
		breaks: true,
		renderer: safeRenderer,
	}) as string;

	if (markdownCache.size >= MARKDOWN_CACHE_LIMIT) {
		const oldestKey = markdownCache.keys().next().value;
		if (oldestKey !== undefined) {
			markdownCache.delete(oldestKey);
		}
	}
	markdownCache.set(src, html);
	return html;
}

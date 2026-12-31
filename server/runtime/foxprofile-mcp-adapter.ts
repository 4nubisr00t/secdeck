import type { FoxProfileManager } from "../foxprofile-manager.js";

export const FOXPROFILE_VIRTUAL_CONNECTION_ID = "foxprofile";

export interface FoxProfileVirtualTool {
	name: string;
	description: string;
	inputSchema: Record<string, unknown>;
}

export interface FoxProfileVirtualResult {
	content: Array<{ type: "text"; text: string }>;
}

const PROFILE_PROP = {
	type: "string",
	description: "FoxProfile profile name (for example: default or secdeck_m4_smoke).",
};

function objectSchema(
	properties: Record<string, unknown>,
	required: string[] = [],
): Record<string, unknown> {
	return {
		type: "object",
		additionalProperties: false,
		properties,
		...(required.length ? { required } : {}),
	};
}

export const FOXPROFILE_VIRTUAL_TOOLS: FoxProfileVirtualTool[] = [
	{
		name: "list_profiles",
		description: "List all FoxProfile profiles with OS, engine, proxy and running state.",
		inputSchema: objectSchema({}),
	},
	{
		name: "get_profile",
		description: "Get one FoxProfile profile by name.",
		inputSchema: objectSchema({ name: PROFILE_PROP }, ["name"]),
	},
	{
		name: "create_profile",
		description:
			"Create a FoxProfile. proxy format: [scheme://][user:pass@]host:port or host:port:user:pass (http, https, socks4, socks5). engine is camoufox or chrome and cannot be changed later.",
		inputSchema: objectSchema(
			{
				name: PROFILE_PROP,
				os_type: { type: "string", enum: ["windows", "macos", "linux"], description: "Profile OS type." },
				engine: { type: "string", enum: ["camoufox", "chrome"], description: "Browser engine." },
				proxy: { type: "string", description: "Optional proxy URL or host:port:user:pass." },
				timezone: { type: "string", description: "Optional IANA timezone." },
				locale: { type: "string", description: "Optional locale such as en-US." },
			},
			["name"],
		),
	},
	{
		name: "launch_profile",
		description: "Launch a FoxProfile browser and wait until it is ready.",
		inputSchema: objectSchema({ name: PROFILE_PROP }, ["name"]),
	},
	{
		name: "stop_profile",
		description: "Stop a running FoxProfile browser (blocked while human takeover lock is held).",
		inputSchema: objectSchema({ name: PROFILE_PROP }, ["name"]),
	},
	{
		name: "running_profiles",
		description: "List names of FoxProfile browsers currently running.",
		inputSchema: objectSchema({}),
	},
	{
		name: "browser_navigate",
		description: "Open an http/https/about:blank URL in the profile's active tab. Blocked while human takeover lock is held.",
		inputSchema: objectSchema(
			{
				profile: PROFILE_PROP,
				url: { type: "string", description: "URL to open." },
				wait_until: {
					type: "string",
					enum: ["load", "domcontentloaded", "networkidle", "commit"],
					description: "Navigation wait condition (default load).",
				},
			},
			["profile", "url"],
		),
	},
	{
		name: "browser_back",
		description: "Go back in the active tab history. Blocked while human takeover lock is held.",
		inputSchema: objectSchema({ profile: PROFILE_PROP }, ["profile"]),
	},
	{
		name: "browser_snapshot",
		description:
			"Read the active tab's accessibility tree (roles, names, text). Pure-text, preferred for understanding pages.",
		inputSchema: objectSchema({
			profile: PROFILE_PROP,
			max_chars: { type: "number", description: "Maximum characters (500-200000, default 40000)." },
		}, ["profile"]),
	},
	{
		name: "browser_get_text",
		description: "Read visible text from a CSS selector (default body).",
		inputSchema: objectSchema({
			profile: PROFILE_PROP,
			selector: { type: "string", description: "Playwright selector (default body)." },
			max_chars: { type: "number", description: "Maximum characters (default 40000)." },
		}, ["profile"]),
	},
	{
		name: "browser_click",
		description:
			"Click the first element matching a Playwright selector (CSS, text=..., role=...). Blocked while human takeover lock is held.",
		inputSchema: objectSchema({
			profile: PROFILE_PROP,
			selector: { type: "string", description: "Playwright selector." },
			timeout_ms: { type: "number", description: "Timeout in milliseconds (default 10000)." },
		}, ["profile", "selector"]),
	},
	{
		name: "browser_type",
		description: "Type into a form field. submit=true presses Enter afterwards; clear=false appends. Blocked while human takeover lock is held.",
		inputSchema: objectSchema({
			profile: PROFILE_PROP,
			selector: { type: "string", description: "Playwright selector for the field." },
			text: { type: "string", description: "Text to type." },
			submit: { type: "boolean", description: "Press Enter after typing." },
			clear: { type: "boolean", description: "Replace existing value (default true)." },
		}, ["profile", "selector", "text"]),
	},
	{
		name: "browser_press",
		description: "Press a key such as Enter, Tab, Escape, Control+A, optionally on a selector. Blocked while human takeover lock is held.",
		inputSchema: objectSchema({
			profile: PROFILE_PROP,
			key: { type: "string", description: "Key name." },
			selector: { type: "string", description: "Optional target selector." },
		}, ["profile", "key"]),
	},
	{
		name: "browser_click_at",
		description: "Click viewport coordinates from a non-full-page screenshot. Blocked while human takeover lock is held.",
		inputSchema: objectSchema({
			profile: PROFILE_PROP,
			x: { type: "number", description: "Viewport X in CSS pixels." },
			y: { type: "number", description: "Viewport Y in CSS pixels." },
		}, ["profile", "x", "y"]),
	},
	{
		name: "browser_wait_for",
		description: "Wait until an element matching the selector appears.",
		inputSchema: objectSchema({
			profile: PROFILE_PROP,
			selector: { type: "string", description: "Playwright selector." },
			timeout_ms: { type: "number", description: "Timeout in milliseconds (default 15000)." },
		}, ["profile", "selector"]),
	},
	{
		name: "browser_screenshot",
		description: "Capture the active tab as a PNG (base64 in the JSON result). Prefer browser_snapshot for text-only reasoning.",
		inputSchema: objectSchema({
			profile: PROFILE_PROP,
			full_page: { type: "boolean", description: "Capture full page instead of viewport." },
		}, ["profile"]),
	},
	{
		name: "browser_evaluate",
		description: "Run JavaScript in the active tab and return its JSON-serialisable result. Blocked while human takeover lock is held.",
		inputSchema: objectSchema({
			profile: PROFILE_PROP,
			script: { type: "string", description: "JavaScript expression or function body." },
		}, ["profile", "script"]),
	},
	{
		name: "browser_tabs",
		description: "List open tabs and identify the active one.",
		inputSchema: objectSchema({ profile: PROFILE_PROP }, ["profile"]),
	},
	{
		name: "browser_tab_new",
		description: "Open a new tab (optionally at a URL) and make it active. Blocked while human takeover lock is held.",
		inputSchema: objectSchema({
			profile: PROFILE_PROP,
			url: { type: "string", description: "Optional URL." },
		}, ["profile"]),
	},
	{
		name: "browser_tab_select",
		description: "Make the tab at index active.",
		inputSchema: objectSchema({
			profile: PROFILE_PROP,
			index: { type: "number", description: "Zero-based tab index." },
		}, ["profile", "index"]),
	},
	{
		name: "browser_tab_close",
		description: "Close the tab at index (the last tab cannot be closed). Blocked while human takeover lock is held.",
		inputSchema: objectSchema({
			profile: PROFILE_PROP,
			index: { type: "number", description: "Zero-based tab index." },
		}, ["profile", "index"]),
	},
];

const FOXPROFILE_WRITE_TOOL_NAMES = new Set([
	"browser_navigate",
	"browser_back",
	"browser_click",
	"browser_click_at",
	"browser_type",
	"browser_press",
	"browser_evaluate",
	"browser_tab_new",
	"browser_tab_close",
	"stop_profile",
]);

export function isFoxProfileAgentWriteTool(toolName: string): boolean {
	return FOXPROFILE_WRITE_TOOL_NAMES.has(toolName);
}

function asArgs(raw: unknown): Record<string, unknown> {
	return raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
}

function requireString(args: Record<string, unknown>, key: string, opts: { trim?: boolean } = {}): string {
	const value = args[key];
	if (typeof value !== "string") {
		throw new Error(`Invalid arguments for FoxProfile tool: "${key}" must be a string.`);
	}
	const result = opts.trim === false ? value : value.trim();
	if (!result) {
		throw new Error(`Invalid arguments for FoxProfile tool: "${key}" cannot be empty.`);
	}
	return result;
}

function optionalString(args: Record<string, unknown>, key: string): string | undefined {
	const value = args[key];
	if (value === undefined || value === null) return undefined;
	if (typeof value !== "string") {
		throw new Error(`Invalid arguments for FoxProfile tool: "${key}" must be a string.`);
	}
	const trimmed = value.trim();
	return trimmed || undefined;
}

function requireNumber(args: Record<string, unknown>, key: string, opts: { integer?: boolean; min?: number } = {}): number {
	const raw = args[key];
	const value = typeof raw === "number" ? raw : Number(raw);
	if (!Number.isFinite(value)) {
		throw new Error(`Invalid arguments for FoxProfile tool: "${key}" must be a finite number.`);
	}
	if (opts.integer && !Number.isInteger(value)) {
		throw new Error(`Invalid arguments for FoxProfile tool: "${key}" must be an integer.`);
	}
	if (opts.min !== undefined && value < opts.min) {
		throw new Error(`Invalid arguments for FoxProfile tool: "${key}" must be >= ${opts.min}.`);
	}
	return value;
}

function optionalNumber(args: Record<string, unknown>, key: string, fallback: number): number {
	const raw = args[key];
	if (raw === undefined || raw === null) return fallback;
	return requireNumber(args, key, { min: 0 });
}

function optionalBoolean(args: Record<string, unknown>, key: string, fallback: boolean): boolean {
	const raw = args[key];
	if (raw === undefined || raw === null) return fallback;
	if (typeof raw !== "boolean") {
		throw new Error(`Invalid arguments for FoxProfile tool: "${key}" must be a boolean.`);
	}
	return raw;
}

function textResult(payload: unknown): FoxProfileVirtualResult {
	return {
		content: [
			{
				type: "text",
				text: typeof payload === "string" ? payload : JSON.stringify(payload, null, 2),
			},
		],
	};
}

export async function callFoxProfileVirtualTool(
	manager: FoxProfileManager,
	toolName: string,
	rawArgs: unknown,
): Promise<FoxProfileVirtualResult> {
	const name = String(toolName || "").trim();
	if (!FOXPROFILE_VIRTUAL_TOOLS.some((tool) => tool.name === name)) {
		throw new Error(`Unknown FoxProfile tool "${name}". Call search_mcp_tools first.`);
	}
	const args = asArgs(rawArgs);
	if (FOXPROFILE_WRITE_TOOL_NAMES.has(name)) {
		const targetProfile = name === "stop_profile"
			? requireString(args, "name")
			: requireString(args, "profile");
		manager.assertAgentMayMutateProfile(targetProfile);
	}

	switch (name) {
		case "list_profiles":
			return textResult(await manager.listProfiles());
		case "get_profile":
			return textResult(await manager.getProfile(requireString(args, "name")));
		case "create_profile":
			return textResult(
				await manager.createProfile(
					requireString(args, "name"),
					optionalString(args, "os_type") || "windows",
					optionalString(args, "engine") || "camoufox",
					optionalString(args, "proxy") || "",
					optionalString(args, "timezone"),
					optionalString(args, "locale"),
				),
			);
		case "launch_profile":
			return textResult(await manager.launchProfile(requireString(args, "name")));
		case "stop_profile":
			return textResult(await manager.stopProfile(requireString(args, "name")));
		case "running_profiles":
			return textResult(await manager.runningProfiles());
		case "browser_navigate": {
			const wait = optionalString(args, "wait_until") || "load";
			if (!["load", "domcontentloaded", "networkidle", "commit"].includes(wait)) {
				throw new Error('Invalid arguments for FoxProfile tool: "wait_until" is not supported.');
			}
			return textResult(
				await manager.navigate(
					requireString(args, "profile"),
					requireString(args, "url"),
					wait as "load" | "domcontentloaded" | "networkidle" | "commit",
				),
			);
		}
		case "browser_back":
			return textResult(await manager.back(requireString(args, "profile")));
		case "browser_snapshot":
			return textResult(
				await manager.snapshot(
					requireString(args, "profile"),
					optionalNumber(args, "max_chars", 40_000),
				),
			);
		case "browser_get_text":
			return textResult(
				await manager.text(
					requireString(args, "profile"),
					optionalString(args, "selector") || "body",
					optionalNumber(args, "max_chars", 40_000),
				),
			);
		case "browser_click":
			return textResult(
				await manager.click(
					requireString(args, "profile"),
					requireString(args, "selector"),
					optionalNumber(args, "timeout_ms", 10_000),
				),
			);
		case "browser_type":
			return textResult(
				await manager.type(
					requireString(args, "profile"),
					requireString(args, "selector"),
					requireString(args, "text", { trim: false }),
					optionalBoolean(args, "submit", false),
					optionalBoolean(args, "clear", true),
				),
			);
		case "browser_press":
			return textResult(
				await manager.press(
					requireString(args, "profile"),
					requireString(args, "key"),
					optionalString(args, "selector"),
				),
			);
		case "browser_click_at":
			return textResult(
				await manager.clickAt(
					requireString(args, "profile"),
					requireNumber(args, "x", { min: 0 }),
					requireNumber(args, "y", { min: 0 }),
				),
			);
		case "browser_wait_for":
			return textResult(
				await manager.waitFor(
					requireString(args, "profile"),
					requireString(args, "selector"),
					optionalNumber(args, "timeout_ms", 15_000),
				),
			);
		case "browser_screenshot":
			return textResult(
				await manager.screenshot(
					requireString(args, "profile"),
					optionalBoolean(args, "full_page", false),
				),
			);
		case "browser_evaluate":
			return textResult(
				await manager.evaluate(
					requireString(args, "profile"),
					requireString(args, "script", { trim: false }),
				),
			);
		case "browser_tabs":
			return textResult(await manager.tabs(requireString(args, "profile")));
		case "browser_tab_new":
			return textResult(
				await manager.tabNew(requireString(args, "profile"), optionalString(args, "url")),
			);
		case "browser_tab_select":
			return textResult(
				await manager.tabSelect(
					requireString(args, "profile"),
					requireNumber(args, "index", { integer: true, min: 0 }),
				),
			);
		case "browser_tab_close":
			return textResult(
				await manager.tabClose(
					requireString(args, "profile"),
					requireNumber(args, "index", { integer: true, min: 0 }),
				),
			);
		default:
			throw new Error(`Unknown FoxProfile tool "${name}".`);
	}
}

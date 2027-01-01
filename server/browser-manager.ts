import * as fs from "node:fs";
import * as path from "node:path";
import { type ToolDefinition, defineTool } from "@mariozechner/pi-coding-agent";
import { type Browser, type BrowserContext, type Page, chromium } from "playwright-core";
import { Type } from "typebox";
import { checkCommandBoundary } from "./approval-gateway.js";
import { type WorkspaceRow, getWorkspaceById } from "./db.js";
import { getWorkspaceMetaDir } from "./workspace-manager.js";

export interface BrowserNetworkEntry {
	id: number;
	method: string;
	url: string;
	status: number | null;
	resourceType: string;
	postData?: string;
	responsePreview?: string;
	timestamp: number;
}

export interface BrowserConsoleEntry {
	type: string;
	text: string;
	timestamp: number;
}

export interface BrowserState {
	active: boolean;
	url: string;
	title: string;
	screenshotBase64: string | null;
	viewport: { width: number; height: number };
	network: BrowserNetworkEntry[];
	consoleLogs: BrowserConsoleEntry[];
	error: string | null;
}

interface BrowserSlot {
	key: string;
	workspaceId: string;
	ownerKey: string;
	persistent: boolean;
	context: BrowserContext;
	page: Page;
	network: BrowserNetworkEntry[];
	consoleLogs: BrowserConsoleEntry[];
	nextNetId: number;
}

const VIEWPORT = { width: 1280, height: 800 };

function findSystemBrowserExecutable(): string | undefined {
	const candidates = [
		"C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
		"C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
		"C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
		"C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
		"/usr/bin/chromium",
		"/usr/bin/google-chrome",
	];
	for (const p of candidates) {
		if (fs.existsSync(p)) return p;
	}
	return undefined;
}

export class BrowserManager {
	private slots = new Map<string, BrowserSlot>();
	private sharedBrowser: Browser | null = null;
	private launchingBrowser: Promise<Browser> | null = null;

	static buildSlotKey(workspaceId: string, ownerKey = "main"): string {
		const cleanOwner = String(ownerKey || "main").trim() || "main";
		return `${workspaceId}::${cleanOwner}`;
	}

	getActiveSlotKeys(workspaceId?: string): string[] {
		const keys = Array.from(this.slots.keys());
		if (!workspaceId) return keys;
		const prefix = `${workspaceId}::`;
		return keys.filter((k) => k.startsWith(prefix));
	}

	private async ensureSharedBrowser(executablePath: string): Promise<Browser> {
		if (this.sharedBrowser && this.sharedBrowser.isConnected()) {
			return this.sharedBrowser;
		}
		if (this.launchingBrowser) {
			return this.launchingBrowser;
		}
		this.launchingBrowser = chromium
			.launch({
				executablePath,
				headless: true,
				args: ["--disable-gpu", "--no-sandbox"],
			})
			.then((browser) => {
				this.sharedBrowser = browser;
				browser.once("disconnected", () => {
					if (this.sharedBrowser === browser) this.sharedBrowser = null;
				});
				return browser;
			})
			.finally(() => {
				this.launchingBrowser = null;
			});
		return this.launchingBrowser;
	}

	private async ensureSlot(ws: WorkspaceRow, ownerKey = "main"): Promise<BrowserSlot> {
		const normalizedOwner = String(ownerKey || "main").trim() || "main";
		const key = BrowserManager.buildSlotKey(ws.id, normalizedOwner);
		const existing = this.slots.get(key);
		if (existing && !existing.page.isClosed()) {
			return existing;
		}

		const executablePath = findSystemBrowserExecutable();
		if (!executablePath) {
			throw new Error("No system Chrome/Edge executable found for playwright-core.");
		}

		let context: BrowserContext;
		const isPersistent = normalizedOwner === "main";
		if (isPersistent) {
			const profileDir = path.join(getWorkspaceMetaDir(ws), "browser-profile");
			fs.mkdirSync(profileDir, { recursive: true });
			context = await chromium.launchPersistentContext(profileDir, {
				executablePath,
				headless: true,
				viewport: VIEWPORT,
				ignoreHTTPSErrors: true,
				args: ["--disable-gpu", "--no-sandbox"],
			});
		} else {
			// Concurrent subagents / workflow steps share one Chromium process but get
			// strictly isolated BrowserContexts (separate cookies, storage, and DOM state).
			const browser = await this.ensureSharedBrowser(executablePath);
			context = await browser.newContext({
				viewport: VIEWPORT,
				ignoreHTTPSErrors: true,
			});
		}

		const page = context.pages()[0] || (await context.newPage());
		const slot: BrowserSlot = {
			key,
			workspaceId: ws.id,
			ownerKey: normalizedOwner,
			persistent: isPersistent,
			context,
			page,
			network: [],
			consoleLogs: [],
			nextNetId: 1,
		};

		page.on("console", (msg) => {
			slot.consoleLogs.push({ type: msg.type(), text: msg.text(), timestamp: Date.now() });
			if (slot.consoleLogs.length > 100) slot.consoleLogs.shift();
		});

		page.on("response", (res) => {
			const req = res.request();
			const rtype = req.resourceType();
			const entry: BrowserNetworkEntry = {
				id: slot.nextNetId++,
				method: req.method(),
				url: res.url(),
				status: res.status(),
				resourceType: rtype,
				postData: req.postData()?.slice(0, 2000) || undefined,
				timestamp: Date.now(),
			};
			slot.network.push(entry);
			if (slot.network.length > 100) slot.network.shift();
			if (rtype === "xhr" || rtype === "fetch") {
				res.text()
					.then((txt) => {
						if (txt) entry.responsePreview = txt.slice(0, 3000);
					})
					.catch(() => {});
			}
		});

		page.on("requestfailed", (req) => {
			slot.network.push({
				id: slot.nextNetId++,
				method: req.method(),
				url: req.url(),
				status: 0,
				resourceType: req.resourceType(),
				timestamp: Date.now(),
			});
			if (slot.network.length > 100) slot.network.shift();
		});

		this.slots.set(key, slot);
		return slot;
	}

	async getState(ws: WorkspaceRow, ownerKey = "main"): Promise<BrowserState> {
		const slot = this.slots.get(BrowserManager.buildSlotKey(ws.id, ownerKey));
		if (!slot || slot.page.isClosed()) {
			return {
				active: false,
				url: "",
				title: "",
				screenshotBase64: null,
				viewport: VIEWPORT,
				network: [],
				consoleLogs: [],
				error: null,
			};
		}
		const buf = await slot.page.screenshot({ type: "png" });
		return {
			active: true,
			url: slot.page.url(),
			title: await slot.page.title().catch(() => ""),
			screenshotBase64: buf.toString("base64"),
			viewport: VIEWPORT,
			network: [...slot.network].reverse(),
			consoleLogs: [...slot.consoleLogs].reverse(),
			error: null,
		};
	}

	private assertScopeUrl(url: string, ws: WorkspaceRow): string {
		const trimmed = url.trim();
		const normalized = /^https?:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
		const check = checkCommandBoundary(normalized, ws);
		if (!check.ok) {
			throw new Error(`[scope-guard] ${check.reason}`);
		}
		return normalized;
	}

	async navigate(ws: WorkspaceRow, url: string, ownerKey = "main"): Promise<BrowserState> {
		const target = this.assertScopeUrl(url, ws);
		const slot = await this.ensureSlot(ws, ownerKey);
		await slot.page.goto(target, { waitUntil: "domcontentloaded", timeout: 25_000 });
		return this.getState(ws, ownerKey);
	}

	async reload(ws: WorkspaceRow, ownerKey = "main"): Promise<BrowserState> {
		const slot = await this.ensureSlot(ws, ownerKey);
		await slot.page.reload({ waitUntil: "domcontentloaded", timeout: 20_000 });
		return this.getState(ws, ownerKey);
	}

	async goBack(ws: WorkspaceRow, ownerKey = "main"): Promise<BrowserState> {
		const slot = await this.ensureSlot(ws, ownerKey);
		await slot.page.goBack({ waitUntil: "domcontentloaded", timeout: 15_000 }).catch(() => {});
		return this.getState(ws, ownerKey);
	}

	async clickPoint(ws: WorkspaceRow, x: number, y: number, ownerKey = "main"): Promise<BrowserState> {
		const slot = await this.ensureSlot(ws, ownerKey);
		await slot.page.mouse.click(x, y);
		await slot.page.waitForTimeout(350);
		return this.getState(ws, ownerKey);
	}

	async clickSelector(ws: WorkspaceRow, selector: string, ownerKey = "main"): Promise<BrowserState> {
		const slot = await this.ensureSlot(ws, ownerKey);
		await slot.page.click(selector, { timeout: 8_000 });
		await slot.page.waitForTimeout(350);
		return this.getState(ws, ownerKey);
	}

	async typeText(
		ws: WorkspaceRow,
		text: string,
		selector?: string,
		pressEnter = false,
		ownerKey = "main",
	): Promise<BrowserState> {
		const slot = await this.ensureSlot(ws, ownerKey);
		if (selector) {
			await slot.page.fill(selector, text, { timeout: 8_000 });
		} else {
			await slot.page.keyboard.type(text);
		}
		if (pressEnter) {
			await slot.page.keyboard.press("Enter");
			await slot.page.waitForTimeout(500);
		}
		return this.getState(ws, ownerKey);
	}

	async pressKey(ws: WorkspaceRow, key: string, ownerKey = "main"): Promise<BrowserState> {
		const slot = await this.ensureSlot(ws, ownerKey);
		await slot.page.keyboard.press(key);
		await slot.page.waitForTimeout(300);
		return this.getState(ws, ownerKey);
	}

	async scroll(ws: WorkspaceRow, deltaY: number, ownerKey = "main"): Promise<BrowserState> {
		const slot = await this.ensureSlot(ws, ownerKey);
		await slot.page.mouse.wheel(0, deltaY);
		await slot.page.waitForTimeout(200);
		return this.getState(ws, ownerKey);
	}

	async evalJs(ws: WorkspaceRow, expression: string, ownerKey = "main"): Promise<unknown> {
		const slot = await this.ensureSlot(ws, ownerKey);
		return slot.page.evaluate(expression);
	}

	async snapshot(ws: WorkspaceRow, ownerKey = "main"): Promise<{
		url: string;
		title: string;
		text: string;
		links: Array<{ text: string; href: string }>;
		inputs: Array<{ tag: string; type: string; name: string; id: string; placeholder: string }>;
	}> {
		const slot = await this.ensureSlot(ws, ownerKey);
		const url = slot.page.url();
		const title = await slot.page.title().catch(() => "");
		const data = await slot.page.evaluate(() => {
			const text = (document.body?.innerText || "").slice(0, 6000);
			const links = Array.from(document.querySelectorAll("a[href]"))
				.slice(0, 40)
				.map((a) => ({
					text: (a.textContent || "").trim().slice(0, 60),
					href: (a as HTMLAnchorElement).href,
				}));
			const inputs = Array.from(document.querySelectorAll("input, textarea, select, button"))
				.slice(0, 40)
				.map((el) => ({
					tag: el.tagName.toLowerCase(),
					type: (el as HTMLInputElement).type || "",
					name: (el as HTMLInputElement).name || "",
					id: el.id || "",
					placeholder: (el as HTMLInputElement).placeholder || (el.textContent || "").trim().slice(0, 40),
				}));
			return { text, links, inputs };
		});
		return { url, title, ...data };
	}

	async closeOwner(wsId: string, ownerKey: string): Promise<void> {
		const key = BrowserManager.buildSlotKey(wsId, ownerKey);
		const slot = this.slots.get(key);
		if (!slot) return;
		this.slots.delete(key);
		await slot.context.close().catch(() => {});
	}

	async close(wsId: string): Promise<void> {
		const prefix = `${wsId}::`;
		const matching = Array.from(this.slots.entries()).filter(([k]) => k.startsWith(prefix));
		for (const [k] of matching) {
			this.slots.delete(k);
		}
		await Promise.allSettled(matching.map(([, slot]) => slot.context.close().catch(() => {})));
	}

	async closeAll(): Promise<void> {
		const all = Array.from(this.slots.values());
		this.slots.clear();
		await Promise.allSettled(all.map((slot) => slot.context.close().catch(() => {})));
		if (this.sharedBrowser) {
			const browser = this.sharedBrowser;
			this.sharedBrowser = null;
			await browser.close().catch(() => {});
		}
	}

	createBrowserTools(workspaceId: string, ownerKey = "main"): ToolDefinition[] {
		const manager = this;
		const getWs = () => {
			const ws = getWorkspaceById(workspaceId);
			if (!ws) throw new Error("Workspace not found");
			return ws;
		};

		const navTool = defineTool({
			name: "browser_navigate",
			label: "Browser Navigate",
			description: "Navigate the workspace built-in browser to an authorized URL (checked against workspace scope.json).",
			parameters: Type.Object({
				url: Type.String({ description: "Target URL to open." }),
			}),
			async execute(_id, params) {
				const state = await manager.navigate(getWs(), params.url, ownerKey);
				return {
					content: [{ type: "text", text: `Navigated to ${state.url} (title: ${state.title})` }],
					details: { ok: true, url: state.url, title: state.title },
				};
			},
		});

		const snapTool = defineTool({
			name: "browser_snapshot",
			label: "Browser Snapshot",
			description: "Capture current page URL, title, visible text excerpt, links, and form inputs.",
			parameters: Type.Object({}),
			async execute() {
				const snap = await manager.snapshot(getWs(), ownerKey);
				return {
					content: [{ type: "text", text: JSON.stringify(snap, null, 2) }],
					details: { ok: true, url: snap.url },
				};
			},
		});

		const clickTool = defineTool({
			name: "browser_click",
			label: "Browser Click",
			description: "Click an element by CSS selector in the built-in browser.",
			parameters: Type.Object({
				selector: Type.String({ description: "CSS selector to click." }),
			}),
			async execute(_id, params) {
				const state = await manager.clickSelector(getWs(), params.selector, ownerKey);
				return {
					content: [{ type: "text", text: `Clicked ${params.selector}; current URL: ${state.url}` }],
					details: { ok: true, url: state.url },
				};
			},
		});

		const typeTool = defineTool({
			name: "browser_type",
			label: "Browser Type",
			description: "Fill text into an input selector in the built-in browser.",
			parameters: Type.Object({
				selector: Type.String({ description: "CSS selector of input/textarea." }),
				text: Type.String({ description: "Text to fill." }),
				pressEnter: Type.Optional(Type.Boolean()),
			}),
			async execute(_id, params) {
				const state = await manager.typeText(getWs(), params.text, params.selector, Boolean(params.pressEnter), ownerKey);
				return {
					content: [{ type: "text", text: `Typed into ${params.selector}; current URL: ${state.url}` }],
					details: { ok: true, url: state.url },
				};
			},
		});

		const evalTool = defineTool({
			name: "browser_eval",
			label: "Browser Eval JS",
			description: "Evaluate a JavaScript expression in the current page context.",
			parameters: Type.Object({
				expression: Type.String({ description: "JS expression to evaluate." }),
			}),
			async execute(_id, params) {
				const result = await manager.evalJs(getWs(), params.expression, ownerKey);
				return {
					content: [{ type: "text", text: JSON.stringify(result, null, 2) ?? "undefined" }],
					details: { ok: true },
				};
			},
		});

		const netTool = defineTool({
			name: "browser_network",
			label: "Browser Network Log",
			description: "Inspect recent HTTP requests/responses and console messages captured by the built-in browser.",
			parameters: Type.Object({}),
			async execute() {
				const st = await manager.getState(getWs(), ownerKey);
				return {
					content: [{ type: "text", text: JSON.stringify({ network: st.network.slice(0, 40), console: st.consoleLogs.slice(0, 30) }, null, 2) }],
					details: { ok: true, count: st.network.length },
				};
			},
		});

		const cookiesTool = defineTool({
			name: "browser_get_cookies",
			label: "Browser Get Auth Cookies & Storage",
			description:
				"Export current browser cookies (formatted as Cookie header + structured list) and localStorage tokens so authenticated sessions can be replayed directly in http_inspect.",
			parameters: Type.Object({}),
			async execute() {
				const slot = await manager.ensureSlot(getWs(), ownerKey);
				const currentUrl = slot.page.url();
				const cookies = await slot.context.cookies(currentUrl ? [currentUrl] : undefined);
				const cookieHeader = cookies.map((c) => `${c.name}=${c.value}`).join("; ");
				const storage = await slot.page
					.evaluate(() => {
						const ls: Record<string, string> = {};
						for (let i = 0; i < Math.min(localStorage.length, 40); i++) {
							const k = localStorage.key(i);
							if (k) ls[k] = String(localStorage.getItem(k) || "").slice(0, 500);
						}
						return ls;
					})
					.catch(() => ({}));
				return {
					content: [
						{
							type: "text",
							text: JSON.stringify({ url: currentUrl, cookieHeader, cookies, localStorage: storage }, null, 2),
						},
					],
					details: { ok: true, count: cookies.length },
				};
			},
		});

		const screenshotTool = defineTool({
			name: "browser_screenshot",
			label: "Browser Screenshot",
			description:
				"Capture a PNG screenshot of the current built-in browser page and return it as a visual image block for multimodal inspection (UI layout, rendered canvas, CAPTCHA, visual state).",
			parameters: Type.Object({
				fullPage: Type.Optional(
					Type.Boolean({ description: "Capture the full scrollable page instead of the current 1280x800 viewport (default false)." }),
				),
			}),
			async execute(_id, params) {
				const ws = getWs();
				const slot = await manager.ensureSlot(ws, ownerKey);
				const buf = await slot.page.screenshot({
					type: "png",
					fullPage: Boolean(params.fullPage),
				});
				const currentUrl = slot.page.url();
				const title = await slot.page.title().catch(() => "");
				const scratchDir = path.join(ws.root_dir, ".scratch");
				let savedRelPath = "";
				try {
					fs.mkdirSync(scratchDir, { recursive: true });
					const filename = `browser-shot-${Date.now()}.png`;
					fs.writeFileSync(path.join(scratchDir, filename), buf);
					savedRelPath = `.scratch/${filename}`;
				} catch (err) {
					console.warn("[browser-manager] failed to save screenshot copy into .scratch", err instanceof Error ? err.message : String(err));
				}
				return {
					content: [
						{
							type: "text",
							text: `Captured screenshot of ${currentUrl || "(blank)"} (title: ${title || "untitled"}, ${buf.length} bytes${savedRelPath ? `, saved: ${savedRelPath}` : ""}).`,
						},
						{
							type: "image",
							data: buf.toString("base64"),
							mimeType: "image/png",
						},
					],
					details: { ok: true, url: currentUrl, title, bytes: buf.length, savedRelPath },
				};
			},
		});

		return [
			navTool,
			snapTool,
			screenshotTool,
			clickTool,
			typeTool,
			evalTool,
			netTool,
			cookiesTool,
		] as unknown as ToolDefinition[];
	}
}

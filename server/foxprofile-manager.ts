import { ignoreExpectedError } from "./ignore-expected-error.js";
import { type ChildProcess, spawn as nodeSpawn } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { PROJECT_ROOT } from "./config.js";
import {
	getAppSetting,
	getWorkspaceById,
	setAppSetting,
} from "./db.js";

const SETTING_KEY = "foxprofile_config";
const DEFAULT_URL = "http://127.0.0.1:8000";
const DEFAULT_DIR = path.resolve(PROJECT_ROOT, "..", "foxprofile");
const DEFAULT_PROBE_TIMEOUT_MS = 1_500;
const DEFAULT_WAIT_TIMEOUT_MS = 15_000;
const DEFAULT_POLL_INTERVAL_MS = 250;
const DEFAULT_API_TIMEOUT_MS = 30_000;
const LAUNCH_TIMEOUT_MS = 120_000;
const MASK = "••••••••";

export interface FoxProfileStoredConfig {
	url?: string;
	token?: string;
	dir?: string;
	autoLaunch?: boolean;
}

export interface FoxProfileResolvedConfig {
	url: string;
	token: string;
	dir: string;
	autoLaunch: boolean;
}

export interface FoxProfileConfigPatch {
	url?: string;
	token?: string;
	dir?: string;
	autoLaunch?: boolean;
	clearToken?: boolean;
}

export interface FoxProfilePublicConfig {
	url: string;
	dir: string;
	autoLaunch: boolean;
	hasToken: boolean;
	tokenMasked: string | null;
}

export interface FoxProfileStatus {
	reachable: boolean;
	managedBySecDeck: boolean;
	baseUrl: string;
	foxprofileDir: string;
	runningProfiles: string[];
	error?: string;
	authRequired?: boolean;
	authorized?: boolean;
}

export interface HumanTakeoverLock {
	locked: boolean;
	lockedAt: number | null;
	reason?: string;
}

export interface FoxProfileTab {
	index: number;
	url: string;
	title: string;
	active: boolean;
}

export interface FoxProfileState {
	running: boolean;
	tabs: FoxProfileTab[];
	url: string;
	title: string;
	screenshotBase64: string | null;
	viewport: { width: number; height: number };
	humanTakeoverLock: HumanTakeoverLock;
	error?: string;
}

export interface FoxProfileManagerOptions {
	fetchImpl?: typeof fetch;
	spawnImpl?: typeof nodeSpawn;
	env?: NodeJS.ProcessEnv;
	now?: () => number;
	sleep?: (ms: number) => Promise<void>;
	healthProbeTimeoutMs?: number;
	healthWaitTimeoutMs?: number;
	healthPollIntervalMs?: number;
	readSetting?: (key: string) => unknown;
	writeSetting?: (key: string, value: unknown) => void;
}

export class FoxProfileApiError extends Error {
	constructor(
		public readonly status: number,
		message: string,
		public readonly path?: string,
	) {
		super(message);
		this.name = "FoxProfileApiError";
	}
}

export class FoxProfileConfigError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "FoxProfileConfigError";
	}
}

export class FoxProfileHumanTakeoverError extends Error {
	readonly code = "FOXPROFILE_HUMAN_TAKEOVER";

	constructor(public readonly profileName: string) {
		super(
			`Human operator holds takeover lock on profile ${profileName}. Wait for the operator to hand control back.`,
		);
		this.name = "FoxProfileHumanTakeoverError";
	}
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function parseBooleanEnv(raw: string | undefined): boolean | undefined {
	if (raw === undefined) return undefined;
	const normalized = raw.trim().toLowerCase();
	if (!normalized) return undefined;
	return normalized === "1" || normalized === "true" || normalized === "yes" || normalized === "on";
}

function errorMessage(err: unknown): string {
	return err instanceof Error ? err.message : String(err);
}

function defaultSleep(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

export function normalizeFoxProfileBaseUrl(raw: string): string {
	let input = String(raw || "").trim();
	if (!input) throw new FoxProfileConfigError("FOXPROFILE_URL is required");
	if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(input)) {
		input = `http://${input}`;
	}
	let parsed: URL;
	try {
		parsed = new URL(input);
	} catch {
		throw new FoxProfileConfigError(`Invalid FOXPROFILE_URL: ${raw}`);
	}
	if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
		throw new FoxProfileConfigError("FOXPROFILE_URL must use http:// or https://");
	}
	let pathname = parsed.pathname.replace(/\/+$/, "");
	if (pathname.toLowerCase().endsWith("/api/v1")) {
		pathname = pathname.slice(0, -"/api/v1".length);
	}
	parsed.pathname = pathname || "/";
	parsed.search = "";
	parsed.hash = "";
	return parsed.toString().replace(/\/+$/, "");
}

function isLoopbackHostname(hostname: string): boolean {
	const host = hostname.trim().toLowerCase().replace(/^\[|\]$/g, "");
	return host === "127.0.0.1" || host === "localhost" || host === "::1";
}

function readPngViewport(base64: string | undefined): { width: number; height: number } | null {
	if (!base64) return null;
	try {
		const head = Buffer.from(base64.slice(0, 32), "base64");
		if (head.length < 24) return null;
		const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
		if (signature.some((byte, index) => head[index] !== byte)) return null;
		const width = head.readUInt32BE(16);
		const height = head.readUInt32BE(20);
		if (!width || !height) return null;
		return { width, height };
	} catch {
		return null;
	}
}

function emptyLock(): HumanTakeoverLock {
	return { locked: false, lockedAt: null };
}

/**
 * Owns the FoxProfile REST bridge and the per-profile human takeover lock.
 *
 * The manager deliberately keeps the lock check separate from the proxy methods:
 * the frontend routes are the human's hands and must remain usable while the lock
 * is held, while every agent-facing call goes through assertAgentMayMutateProfile.
 */
export class FoxProfileManager {
	private readonly fetchImpl: typeof fetch;
	private readonly spawnImpl: typeof nodeSpawn;
	private readonly env: NodeJS.ProcessEnv;
	private readonly now: () => number;
	private readonly sleep: (ms: number) => Promise<void>;
	private readonly healthProbeTimeoutMs: number;
	private readonly healthWaitTimeoutMs: number;
	private readonly healthPollIntervalMs: number;
	private readonly readSetting: (key: string) => unknown;
	private readonly writeSetting: (key: string, value: unknown) => void;
	private readonly locks = new Map<string, HumanTakeoverLock>();
	private child: ChildProcess | null = null;
	private childOutput = "";
	private managedBaseUrl: string | null = null;
	private launchInFlight: Promise<FoxProfileStatus> | null = null;
	private lastStatus: FoxProfileStatus | null = null;

	constructor(options: FoxProfileManagerOptions = {}) {
		this.fetchImpl = options.fetchImpl ?? fetch;
		this.spawnImpl = options.spawnImpl ?? nodeSpawn;
		this.env = options.env ?? process.env;
		this.now = options.now ?? (() => Date.now());
		this.sleep = options.sleep ?? defaultSleep;
		this.healthProbeTimeoutMs = options.healthProbeTimeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS;
		this.healthWaitTimeoutMs = options.healthWaitTimeoutMs ?? DEFAULT_WAIT_TIMEOUT_MS;
		this.healthPollIntervalMs = options.healthPollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
		this.readSetting = options.readSetting ?? ((key) => getAppSetting(key));
		this.writeSetting = options.writeSetting ?? ((key, value) => setAppSetting(key, value));
	}

	private readStoredConfig(): FoxProfileStoredConfig {
		const raw = this.readSetting(SETTING_KEY);
		return isRecord(raw) ? (raw as FoxProfileStoredConfig) : {};
	}

	private resolveConfig(): FoxProfileResolvedConfig {
		const stored = this.readStoredConfig();
		const rawUrl =
			(typeof stored.url === "string" && stored.url.trim()) ||
			(this.env.FOXPROFILE_URL || "").trim() ||
			DEFAULT_URL;
		const url = normalizeFoxProfileBaseUrl(rawUrl);
		const token =
			(typeof stored.token === "string" ? stored.token : this.env.FOXPROFILE_API_TOKEN || "").trim();
		const rawDir =
			(typeof stored.dir === "string" && stored.dir.trim()) ||
			(this.env.FOXPROFILE_DIR || "").trim() ||
			DEFAULT_DIR;
		const dir = path.isAbsolute(rawDir) ? path.resolve(rawDir) : path.resolve(PROJECT_ROOT, rawDir);
		const envAuto = parseBooleanEnv(this.env.FOXPROFILE_AUTO_LAUNCH);
		const autoLaunch =
			typeof stored.autoLaunch === "boolean"
				? stored.autoLaunch
				: envAuto !== undefined
					? envAuto
					: false;
		return { url, token, dir, autoLaunch };
	}

	getPublicConfig(): FoxProfilePublicConfig {
		const cfg = this.resolveConfig();
		return {
			url: cfg.url,
			dir: cfg.dir,
			autoLaunch: cfg.autoLaunch,
			hasToken: Boolean(cfg.token),
			tokenMasked: cfg.token ? MASK : null,
		};
	}

	updateConfig(patch: FoxProfileConfigPatch): FoxProfilePublicConfig {
		const stored = { ...this.readStoredConfig() };
		if (patch.url !== undefined) {
			stored.url = normalizeFoxProfileBaseUrl(patch.url);
		}
		if (patch.dir !== undefined) {
			const dir = String(patch.dir || "").trim();
			if (!dir) throw new FoxProfileConfigError("FOXPROFILE_DIR cannot be empty");
			stored.dir = path.isAbsolute(dir) ? path.resolve(dir) : path.resolve(PROJECT_ROOT, dir);
		}
		if (patch.autoLaunch !== undefined) {
			stored.autoLaunch = Boolean(patch.autoLaunch);
		}
		if (patch.clearToken === true || patch.token === "") {
			delete stored.token;
		} else if (typeof patch.token === "string" && patch.token.trim()) {
			stored.token = patch.token.trim();
		}
		this.writeSetting(SETTING_KEY, stored);
		return this.getPublicConfig();
	}

	private requireProfileName(profileName: string): string {
		const name = String(profileName || "").trim();
		if (!name) throw new FoxProfileConfigError("profile name is required");
		return name;
	}

	getCachedStatus(): FoxProfileStatus | null {
		return this.lastStatus;
	}

	private isManagedChildAlive(): boolean {
		return Boolean(this.child && this.child.exitCode === null && !this.child.killed);
	}

	private async requestJson<T>(
		method: string,
		apiPath: string,
		body?: unknown,
		opts: {
			timeoutMs?: number;
			auth?: boolean;
			config?: FoxProfileResolvedConfig;
			baseUrlOverride?: string;
		} = {},
	): Promise<T> {
		const cfg = opts.config ?? this.resolveConfig();
		const base = opts.baseUrlOverride ?? cfg.url;
		const url = `${base}/api/v1${apiPath}`;
		const headers: Record<string, string> = { Accept: "application/json" };
		if (body !== undefined) headers["Content-Type"] = "application/json";
		if ((opts.auth ?? true) && cfg.token) {
			headers.Authorization = `Bearer ${cfg.token}`;
		}
		const controller = new AbortController();
		const timeoutMs = opts.timeoutMs ?? DEFAULT_API_TIMEOUT_MS;
		const timer = setTimeout(() => controller.abort(), timeoutMs);
		let res: Response;
		try {
			res = await this.fetchImpl(url, {
				method,
				headers,
				...(body !== undefined ? { body: JSON.stringify(body) } : {}),
				signal: controller.signal,
			});
		} catch (err) {
			clearTimeout(timer);
			if (err instanceof Error && err.name === "AbortError") {
				throw new FoxProfileApiError(0, `Timed out after ${timeoutMs}ms contacting FoxProfile at ${base}`, apiPath);
			}
			throw new FoxProfileApiError(
				0,
				`Cannot reach FoxProfile at ${base}: ${errorMessage(err)}`,
				apiPath,
			);
		}
		clearTimeout(timer);
		const text = await res.text();
		let data: unknown = null;
		if (text.trim()) {
			try {
				data = JSON.parse(text);
			} catch {
				data = text;
			}
		}
		if (!res.ok) {
			let detail = "";
			if (isRecord(data)) {
				detail = String(data.detail ?? data.error ?? data.message ?? "");
			} else if (typeof data === "string") {
				detail = data;
			}
			throw new FoxProfileApiError(
				res.status,
				detail.trim() || `FoxProfile API ${res.status} on ${apiPath}`,
				apiPath,
			);
		}
		return data as T;
	}

	private async detectFoxProfileInfo(): Promise<Record<string, unknown>> {
		try {
			const info = await this.requestJson<Record<string, unknown>>("GET", "/info", undefined, {
				auth: false,
				timeoutMs: this.healthProbeTimeoutMs,
			});
			if (isRecord(info) && String(info.name || "").trim().toLowerCase() === "foxprofile") {
				return info;
			}
			throw new FoxProfileApiError(
				0,
				`Endpoint responded, but it is not FoxProfile (info.name=${String(isRecord(info) ? info.name : "") || "missing"}).`,
				"/info",
			);
		} catch (infoErr) {
			if (infoErr instanceof FoxProfileApiError && infoErr.status === 404) {
				const health = await this.requestJson<Record<string, unknown>>("GET", "/health", undefined, {
					auth: false,
					timeoutMs: this.healthProbeTimeoutMs,
				});
				if (
					isRecord(health) &&
					String(health.message || "").toLowerCase().includes("foxprofile api is running")
				) {
					return health;
				}
				throw new FoxProfileApiError(0, "Endpoint responded, but it is not FoxProfile.", "/health");
			}
			throw infoErr;
		}
	}

	async probeStatus(): Promise<FoxProfileStatus> {
		const cfg = this.resolveConfig();
		const status: FoxProfileStatus = {
			reachable: false,
			managedBySecDeck: false,
			baseUrl: cfg.url,
			foxprofileDir: cfg.dir,
			runningProfiles: [],
		};
		try {
			const info = await this.detectFoxProfileInfo();
			status.reachable = true;
			status.authRequired = Boolean(info.auth_required);
			status.authorized = !status.authRequired || Boolean(cfg.token);
			if (status.authRequired && !cfg.token) {
				status.error = "FoxProfile API requires FOXPROFILE_API_TOKEN.";
			} else {
				try {
					const running = await this.requestJson<{ running?: string[] }>("GET", "/browser", undefined, {
						timeoutMs: this.healthProbeTimeoutMs,
					});
					status.runningProfiles = Array.isArray(running?.running)
						? running.running.map(String)
						: [];
					status.authorized = true;
				} catch (err) {
					if (err instanceof FoxProfileApiError && err.status === 401) {
						status.authorized = false;
						status.error = "FoxProfile API token is missing or rejected.";
					} else {
						status.error = errorMessage(err);
					}
				}
			}
			status.managedBySecDeck = this.isManagedChildAlive() && status.reachable;
		} catch (err) {
			status.error = errorMessage(err);
			status.managedBySecDeck = false;
		}
		this.lastStatus = status;
		return status;
	}

	private pythonCommand(cfg: FoxProfileResolvedConfig): string {
		const venvPython =
			process.platform === "win32"
				? path.join(cfg.dir, ".venv", "Scripts", "python.exe")
				: path.join(cfg.dir, ".venv", "bin", "python");
		if (fs.existsSync(venvPython)) return venvPython;
		return "python";
	}

	private async stopManagedChild(): Promise<void> {
		const child = this.child;
		if (!child) return;
		this.child = null;
		this.managedBaseUrl = null;
		if (child.exitCode !== null || child.killed) return;
		try {
			child.kill();
		} catch (err) {
			ignoreExpectedError("foxprofile: kill own child cleanup", err);
		}
		if (typeof child.once === "function") {
			await Promise.race([
				new Promise<void>((resolve) => child.once("exit", () => resolve())),
				this.sleep(2_000),
			]);
		}
	}

	private async launchManaged(): Promise<FoxProfileStatus> {
		const cfg = this.resolveConfig();
		let parsed: URL;
		try {
			parsed = new URL(cfg.url);
		} catch {
			throw new FoxProfileConfigError(`Invalid FOXPROFILE_URL: ${cfg.url}`);
		}
		if (!isLoopbackHostname(parsed.hostname)) {
			throw new FoxProfileConfigError(
				"SecDeck can only auto-launch a local FoxProfile (127.0.0.1 / localhost / ::1).",
			);
		}
		if (!fs.existsSync(cfg.dir) || !fs.statSync(cfg.dir).isDirectory()) {
			throw new FoxProfileConfigError(`FOXPROFILE_DIR does not exist or is not a directory: ${cfg.dir}`);
		}
		await this.stopManagedChild();
		const python = this.pythonCommand(cfg);
		const port = parsed.port || (parsed.protocol === "https:" ? "443" : "80");
		const host = parsed.hostname.replace(/^\[|\]$/g, "");
		const env: NodeJS.ProcessEnv = {
			...this.env,
			PYTHONUNBUFFERED: "1",
			FOXPROFILE_API_HOST: host,
			FOXPROFILE_API_PORT: port,
		};
		this.childOutput = "";
		const child = this.spawnImpl(python, ["-m", "src.server", "--headed"], {
			cwd: cfg.dir,
			env,
			stdio: ["ignore", "pipe", "pipe"],
			windowsHide: true,
		});
		this.child = child;
		this.managedBaseUrl = cfg.url;
		const capture = (chunk: unknown) => {
			this.childOutput = `${this.childOutput}${String(chunk)}`.slice(-4_000);
		};
		child.stdout?.on("data", capture);
		child.stderr?.on("data", capture);
		child.on("error", (err) => {
			this.childOutput = `${this.childOutput}\nspawn error: ${errorMessage(err)}`.slice(-4_000);
		});
		const deadline = this.now() + this.healthWaitTimeoutMs;
		while (this.now() < deadline) {
			if (child.exitCode !== null || child.killed) {
				const detail = this.childOutput.trim();
				await this.stopManagedChild();
				throw new FoxProfileApiError(
					0,
					`FoxProfile process exited before becoming ready${detail ? `: ${detail.slice(-800)}` : ""}`,
				);
			}
			try {
				const info = await this.requestJson<Record<string, unknown>>("GET", "/info", undefined, {
					auth: false,
					timeoutMs: this.healthProbeTimeoutMs,
					config: cfg,
				});
				if (isRecord(info) && String(info.name || "").trim().toLowerCase() === "foxprofile") {
					return this.probeStatus();
				}
			} catch (err) {
				ignoreExpectedError("foxprofile: probe while child still starting", err);
			}
			await this.sleep(this.healthPollIntervalMs);
		}
		const detail = this.childOutput.trim();
		await this.stopManagedChild();
		throw new FoxProfileApiError(
			0,
			`FoxProfile did not become ready within ${this.healthWaitTimeoutMs}ms${detail ? `: ${detail.slice(-800)}` : ""}`,
		);
	}

	async ensureRunning(opts: { autoLaunch?: boolean } = {}): Promise<FoxProfileStatus> {
		const status = await this.probeStatus();
		if (status.reachable) return status;
		const cfg = this.resolveConfig();
		const shouldLaunch = opts.autoLaunch ?? cfg.autoLaunch;
		if (!shouldLaunch) return status;
		if (!this.launchInFlight) {
			this.launchInFlight = this.launchManaged().finally(() => {
				this.launchInFlight = null;
			});
		}
		return this.launchInFlight;
	}

	async shutdown(): Promise<void> {
		if (this.launchInFlight) {
			try {
				await this.launchInFlight;
			} catch (err) {
				ignoreExpectedError("foxprofile: launch in flight during shutdown", err);
			}
		}
		await this.stopManagedChild();
	}

	// ── Human takeover lock ──────────────────────────────────────────────

	getTakeoverLock(profileName: string): HumanTakeoverLock {
		const name = this.requireProfileName(profileName);
		const current = this.locks.get(name);
		return current ? { ...current } : emptyLock();
	}

	setTakeoverLock(profileName: string, locked: boolean, reason?: string): HumanTakeoverLock {
		const name = this.requireProfileName(profileName);
		if (!locked) {
			const next: HumanTakeoverLock = { locked: false, lockedAt: null };
			this.locks.set(name, next);
			return { ...next };
		}
		const existing = this.locks.get(name);
		const cleanReason = typeof reason === "string" && reason.trim() ? reason.trim() : undefined;
		const next: HumanTakeoverLock = {
			locked: true,
			lockedAt: existing?.locked && existing.lockedAt ? existing.lockedAt : this.now(),
			...(cleanReason ? { reason: cleanReason } : {}),
		};
		this.locks.set(name, next);
		return { ...next };
	}

	assertAgentMayMutateProfile(profileName: string): void {
		const name = this.requireProfileName(profileName);
		if (this.locks.get(name)?.locked) {
			throw new FoxProfileHumanTakeoverError(name);
		}
	}

	getSharedBrowserHint(workspaceId: string): string {
		if (!this.lastStatus?.reachable || this.lastStatus.authorized === false) return "";
		let profileName = "";
		try {
			profileName = String(getWorkspaceById(workspaceId)?.foxprofile_name || "").trim();
		} catch {
			return "";
		}
		if (!profileName) return "";
		const safeName = profileName.replace(/[\r\n"]/g, "");
		const lock = this.getTakeoverLock(safeName);
		return `[shared-browser] FoxProfile profile="${safeName}" is online (humanTakeover=${lock.locked ? "on" : "off"}); discover tools via list_mcps -> search_mcp_tools("foxprofile", ...) only when web interaction is needed.`;
	}

	// ── Profile REST proxies ─────────────────────────────────────────────

	listProfiles(): Promise<{ profiles: Array<Record<string, unknown>>; total: number }> {
		return this.requestJson("GET", "/profiles");
	}

	getProfile(name: string): Promise<Record<string, unknown>> {
		return this.requestJson("GET", `/profiles/${encodeURIComponent(this.requireProfileName(name))}`);
	}

	createProfile(
		name: string,
		os_type = "windows",
		engine = "camoufox",
		proxy = "",
		timezone?: string,
		locale?: string,
	): Promise<Record<string, unknown>> {
		return this.requestJson("POST", "/profiles", {
			name: this.requireProfileName(name),
			os_type: os_type || "windows",
			engine: engine || "camoufox",
			proxy: typeof proxy === "string" && proxy.trim() ? proxy.trim() : null,
			timezone: typeof timezone === "string" && timezone.trim() ? timezone.trim() : null,
			locale: typeof locale === "string" && locale.trim() ? locale.trim() : null,
		});
	}

	launchProfile(name: string): Promise<{ success: boolean; message: string }> {
		return this.requestJson(
			"POST",
			`/browser/${encodeURIComponent(this.requireProfileName(name))}/launch`,
			undefined,
			{ timeoutMs: LAUNCH_TIMEOUT_MS },
		);
	}

	stopProfile(name: string): Promise<{ message: string }> {
		return this.requestJson(
			"POST",
			`/browser/${encodeURIComponent(this.requireProfileName(name))}/stop`,
			undefined,
			{ timeoutMs: DEFAULT_API_TIMEOUT_MS },
		);
	}

	runningProfiles(): Promise<{ running: string[]; count: number }> {
		return this.requestJson("GET", "/browser", undefined, {
			timeoutMs: this.healthProbeTimeoutMs,
		});
	}

	private pagePath(profileName: string, suffix: string): string {
		return `/browser/${encodeURIComponent(this.requireProfileName(profileName))}/page/${suffix}`;
	}

	navigate(
		profileName: string,
		url: string,
		waitUntil: "load" | "domcontentloaded" | "networkidle" | "commit" = "load",
	): Promise<Record<string, unknown>> {
		return this.requestJson("POST", this.pagePath(profileName, "navigate"), {
			url,
			wait_until: waitUntil,
		});
	}

	back(profileName: string): Promise<Record<string, unknown>> {
		return this.requestJson("POST", this.pagePath(profileName, "back"));
	}

	snapshot(profileName: string, maxChars = 40_000): Promise<Record<string, unknown>> {
		const query = `?max_chars=${encodeURIComponent(String(maxChars))}`;
		return this.requestJson("GET", this.pagePath(profileName, `snapshot${query}`));
	}

	text(profileName: string, selector = "body", maxChars = 40_000): Promise<Record<string, unknown>> {
		const query = `?selector=${encodeURIComponent(selector)}&max_chars=${encodeURIComponent(String(maxChars))}`;
		return this.requestJson("GET", this.pagePath(profileName, `text${query}`));
	}

	click(profileName: string, selector: string, timeout = 10_000): Promise<Record<string, unknown>> {
		return this.requestJson("POST", this.pagePath(profileName, "click"), { selector, timeout });
	}

	clickAt(profileName: string, x: number, y: number): Promise<Record<string, unknown>> {
		return this.requestJson("POST", this.pagePath(profileName, "click-at"), { x, y });
	}

	type(
		profileName: string,
		selector: string,
		text: string,
		submit = false,
		clear = true,
		timeout = 10_000,
	): Promise<Record<string, unknown>> {
		return this.requestJson("POST", this.pagePath(profileName, "type"), {
			selector,
			text,
			submit,
			clear,
			timeout,
		});
	}

	keyboardType(profileName: string, text: string): Promise<Record<string, unknown>> {
		return this.requestJson("POST", this.pagePath(profileName, "keyboard"), { text });
	}

	press(profileName: string, key: string, selector?: string): Promise<Record<string, unknown>> {
		return this.requestJson("POST", this.pagePath(profileName, "press"), {
			key,
			selector: typeof selector === "string" && selector.trim() ? selector : null,
		});
	}

	waitFor(profileName: string, selector: string, timeout = 15_000): Promise<Record<string, unknown>> {
		return this.requestJson("POST", this.pagePath(profileName, "wait"), { selector, timeout });
	}

	screenshot(profileName: string, fullPage = false): Promise<Record<string, unknown>> {
		const query = `?format=json&full_page=${fullPage ? "true" : "false"}`;
		return this.requestJson("GET", this.pagePath(profileName, `screenshot${query}`), undefined, {
			timeoutMs: 60_000,
		});
	}

	evaluate(profileName: string, script: string): Promise<Record<string, unknown>> {
		return this.requestJson("POST", this.pagePath(profileName, "evaluate"), { script });
	}

	tabs(profileName: string): Promise<{ tabs: FoxProfileTab[] }> {
		return this.requestJson("GET", this.pagePath(profileName, "tabs"));
	}

	tabNew(profileName: string, url?: string): Promise<{ tabs: FoxProfileTab[] }> {
		return this.requestJson("POST", this.pagePath(profileName, "tabs"), {
			url: typeof url === "string" && url.trim() ? url.trim() : null,
		});
	}

	tabSelect(profileName: string, index: number): Promise<{ tabs: FoxProfileTab[] }> {
		return this.requestJson(
			"POST",
			this.pagePath(profileName, `tabs/${encodeURIComponent(String(index))}/select`),
		);
	}

	tabClose(profileName: string, index: number): Promise<{ tabs: FoxProfileTab[] }> {
		return this.requestJson(
			"DELETE",
			this.pagePath(profileName, `tabs/${encodeURIComponent(String(index))}`),
		);
	}

	async getProfileState(profileName: string, withScreenshot = false): Promise<FoxProfileState> {
		const name = this.requireProfileName(profileName);
		const state: FoxProfileState = {
			running: false,
			tabs: [],
			url: "",
			title: "",
			screenshotBase64: null,
			viewport: { width: 0, height: 0 },
			humanTakeoverLock: this.getTakeoverLock(name),
		};
		try {
			const running = await this.runningProfiles();
			state.running = Array.isArray(running.running) && running.running.includes(name);
		} catch (err) {
			state.error = errorMessage(err);
			return state;
		}
		if (!state.running) return state;

		try {
			const tabsRes = await this.tabs(name);
			state.tabs = Array.isArray(tabsRes.tabs) ? tabsRes.tabs : [];
			const active = state.tabs.find((tab) => tab.active) || state.tabs[0];
			if (active) {
				state.url = active.url || "";
				state.title = active.title || "";
			}
		} catch (err) {
			state.error = errorMessage(err);
		}

		if (withScreenshot) {
			try {
				const shot = await this.screenshot(name);
				const png = typeof shot.png_base64 === "string" ? shot.png_base64 : null;
				state.screenshotBase64 = png;
				if (typeof shot.url === "string" && shot.url) state.url = shot.url;
				if (typeof shot.title === "string") state.title = shot.title;
				const viewport = readPngViewport(png ?? undefined);
				if (viewport) state.viewport = viewport;
			} catch (err) {
				state.error = state.error || errorMessage(err);
			}
		}
		return state;
	}
}

export const FOXPROFILE_AGENT_WRITE_ACTIONS = [
	"navigate",
	"back",
	"click",
	"click_at",
	"type",
	"keyboard_type",
	"press",
	"evaluate",
	"tab_new",
	"tab_close",
	"stop_profile",
] as const;

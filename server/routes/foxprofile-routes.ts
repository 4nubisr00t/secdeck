import type { Context, Hono } from "hono";
import {
	getWorkspaceById,
	updateWorkspace,
} from "../db.js";
import {
	FoxProfileApiError,
	FoxProfileConfigError,
	FoxProfileHumanTakeoverError,
	type FoxProfileStatus,
} from "../foxprofile-manager.js";
import type { RouteContext } from "./context.js";

type ErrorStatus = 400 | 401 | 404 | 409 | 422 | 423 | 500 | 502 | 503;

function errorText(err: unknown): string {
	return err instanceof Error ? err.message : String(err);
}

function errorResponse(c: Context, err: unknown) {
	if (err instanceof FoxProfileHumanTakeoverError) {
		return c.json({ error: err.message, code: err.code }, 423);
	}
	if (err instanceof FoxProfileConfigError) {
		return c.json({ error: err.message }, 400);
	}
	if (err instanceof FoxProfileApiError) {
		const status: ErrorStatus =
			err.status === 400 ||
			err.status === 401 ||
			err.status === 404 ||
			err.status === 409 ||
			err.status === 422
				? err.status
				: 502;
		return c.json({ error: err.message }, status);
	}
	return c.json({ error: errorText(err) }, 500);
}

function publicStatusPayload(status: FoxProfileStatus, config: ReturnType<RouteContext["runtime"]["foxProfileManager"]["getPublicConfig"]>) {
	return {
		reachable: status.reachable,
		managedBySecDeck: status.managedBySecDeck,
		runningProfiles: status.runningProfiles,
		baseUrl: status.baseUrl,
		foxprofileDir: status.foxprofileDir,
		error: status.error,
		authRequired: status.authRequired,
		authorized: status.authorized,
		url: config.url,
		dir: config.dir,
		autoLaunch: config.autoLaunch,
		hasToken: config.hasToken,
		tokenMasked: config.tokenMasked,
	};
}

function bodyString(body: Record<string, unknown>, key: string): string | undefined {
	return typeof body[key] === "string" ? (body[key] as string) : undefined;
}

function finiteNumber(value: unknown): number | null {
	const n = typeof value === "number" ? value : Number(value);
	return Number.isFinite(n) ? n : null;
}

export function registerFoxProfileRoutes(app: Hono, ctx: RouteContext): void {
	const manager = () => ctx.runtime.foxProfileManager;

	app.get("/api/foxprofile/status", async (c) => {
		const status = await manager().probeStatus();
		return c.json(publicStatusPayload(status, manager().getPublicConfig()));
	});

	app.post("/api/foxprofile/config", async (c) => {
		const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
		try {
			const config = manager().updateConfig({
				url: bodyString(body, "url"),
				token: bodyString(body, "token"),
				dir: bodyString(body, "dir"),
				autoLaunch: typeof body.autoLaunch === "boolean" ? body.autoLaunch : undefined,
				clearToken: body.clearToken === true,
			});
			const status = await manager().probeStatus();
			return c.json({
				ok: true,
				config,
				status: publicStatusPayload(status, manager().getPublicConfig()),
			});
		} catch (err) {
			return errorResponse(c, err);
		}
	});

	app.post("/api/foxprofile/start", async (c) => {
		const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
		try {
			const autoLaunch = body.autoLaunch === false ? false : true;
			const status = await manager().ensureRunning({ autoLaunch });
			if (!status.reachable) {
				return c.json(
					{
						error: status.error || "FoxProfile is not reachable.",
						status: publicStatusPayload(status, manager().getPublicConfig()),
					},
					502,
				);
			}
			return c.json({
				ok: true,
				status: publicStatusPayload(status, manager().getPublicConfig()),
			});
		} catch (err) {
			return errorResponse(c, err);
		}
	});

	app.get("/api/foxprofile/profiles", async (c) => {
		try {
			return c.json(await manager().listProfiles());
		} catch (err) {
			return errorResponse(c, err);
		}
	});

	app.post("/api/foxprofile/profiles", async (c) => {
		const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
		const name = bodyString(body, "name")?.trim();
		if (!name) return c.json({ error: "name is required" }, 400);
		const osType = bodyString(body, "os_type") || bodyString(body, "osType") || "windows";
		const engine = bodyString(body, "engine") || "camoufox";
		const proxy = bodyString(body, "proxy") || "";
		const timezone = bodyString(body, "timezone");
		const locale = bodyString(body, "locale");
		try {
			return c.json(
				await manager().createProfile(name, osType, engine, proxy, timezone, locale),
				201,
			);
		} catch (err) {
			return errorResponse(c, err);
		}
	});

	app.post("/api/foxprofile/profiles/:name/launch", async (c) => {
		try {
			return c.json(await manager().launchProfile(c.req.param("name")));
		} catch (err) {
			return errorResponse(c, err);
		}
	});

	app.post("/api/foxprofile/profiles/:name/stop", async (c) => {
		try {
			return c.json(await manager().stopProfile(c.req.param("name")));
		} catch (err) {
			return errorResponse(c, err);
		}
	});

	app.post("/api/workspaces/:id/foxprofile/bind", async (c) => {
		const id = c.req.param("id");
		const ws = getWorkspaceById(id);
		if (!ws) return c.json({ error: "Workspace not found" }, 404);
		const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
		const raw =
			body.profileName !== undefined
				? body.profileName
				: body.name !== undefined
					? body.name
					: body.foxprofile_name;
		if (raw === undefined) {
			return c.json({ error: "profileName is required (use null to unbind)" }, 400);
		}
		let profileName: string | null = null;
		if (raw === null || raw === "") {
			profileName = null;
		} else if (typeof raw === "string") {
			profileName = raw.trim() || null;
		} else {
			return c.json({ error: "profileName must be a string or null" }, 400);
		}
		const updated = updateWorkspace(id, { foxprofile_name: profileName });
		if (!updated) return c.json({ error: "Workspace not found" }, 404);
		ctx.runtime.broadcastWorkspaceEvent(id, {
			type: "foxprofile_binding_changed",
			workspaceId: id,
			profileName,
		});
		return c.json({ workspace: updated, foxprofileName: profileName });
	});

	app.post("/api/foxprofile/profiles/:name/takeover", async (c) => {
		const name = c.req.param("name");
		const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
		if (typeof body.locked !== "boolean") {
			return c.json({ error: "locked must be a boolean" }, 400);
		}
		const reason = typeof body.reason === "string" ? body.reason : undefined;
		try {
			const humanTakeoverLock = manager().setTakeoverLock(name, body.locked, reason);
			ctx.runtime.broadcastFoxprofileEvent(name, {
				type: "foxprofile_takeover",
				humanTakeoverLock,
			});
			return c.json({ profileName: name, humanTakeoverLock });
		} catch (err) {
			return errorResponse(c, err);
		}
	});

	app.get("/api/foxprofile/profiles/:name/state", async (c) => {
		const withScreenshotRaw = (c.req.query("withScreenshot") || "").toLowerCase();
		const withScreenshot = withScreenshotRaw === "1" || withScreenshotRaw === "true";
		try {
			return c.json(await manager().getProfileState(c.req.param("name"), withScreenshot));
		} catch (err) {
			return errorResponse(c, err);
		}
	});

	app.post("/api/foxprofile/profiles/:name/page/navigate", async (c) => {
		const name = c.req.param("name");
		const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
		const url = bodyString(body, "url")?.trim();
		if (!url) return c.json({ error: "url is required" }, 400);
		const waitUntil = bodyString(body, "waitUntil") || bodyString(body, "wait_until") || "load";
		if (!["load", "domcontentloaded", "networkidle", "commit"].includes(waitUntil)) {
			return c.json({ error: "waitUntil is invalid" }, 400);
		}
		try {
			return c.json(
				await manager().navigate(
					name,
					url,
					waitUntil as "load" | "domcontentloaded" | "networkidle" | "commit",
				),
			);
		} catch (err) {
			return errorResponse(c, err);
		}
	});

	app.post("/api/foxprofile/profiles/:name/page/back", async (c) => {
		try {
			return c.json(await manager().back(c.req.param("name")));
		} catch (err) {
			return errorResponse(c, err);
		}
	});

	app.post("/api/foxprofile/profiles/:name/page/click-at", async (c) => {
		const name = c.req.param("name");
		const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
		const x = finiteNumber(body.x);
		const y = finiteNumber(body.y);
		if (x === null || y === null || x < 0 || y < 0) {
			return c.json({ error: "x and y must be non-negative numbers" }, 400);
		}
		try {
			return c.json(await manager().clickAt(name, x, y));
		} catch (err) {
			return errorResponse(c, err);
		}
	});

	app.post("/api/foxprofile/profiles/:name/page/keyboard", async (c) => {
		const name = c.req.param("name");
		const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
		if (typeof body.text !== "string") return c.json({ error: "text must be a string" }, 400);
		try {
			return c.json(await manager().keyboardType(name, body.text));
		} catch (err) {
			return errorResponse(c, err);
		}
	});

	app.post("/api/foxprofile/profiles/:name/page/press", async (c) => {
		const name = c.req.param("name");
		const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
		const key = bodyString(body, "key")?.trim();
		if (!key) return c.json({ error: "key is required" }, 400);
		const selector = bodyString(body, "selector");
		try {
			return c.json(await manager().press(name, key, selector));
		} catch (err) {
			return errorResponse(c, err);
		}
	});

	app.post("/api/foxprofile/profiles/:name/page/tab-new", async (c) => {
		const name = c.req.param("name");
		const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
		try {
			return c.json(await manager().tabNew(name, bodyString(body, "url")));
		} catch (err) {
			return errorResponse(c, err);
		}
	});

	app.post("/api/foxprofile/profiles/:name/page/tab-select", async (c) => {
		const name = c.req.param("name");
		const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
		const index = finiteNumber(body.index);
		if (index === null || !Number.isInteger(index) || index < 0) {
			return c.json({ error: "index must be a non-negative integer" }, 400);
		}
		try {
			return c.json(await manager().tabSelect(name, index));
		} catch (err) {
			return errorResponse(c, err);
		}
	});

	app.post("/api/foxprofile/profiles/:name/page/tab-close", async (c) => {
		const name = c.req.param("name");
		const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
		const index = finiteNumber(body.index);
		if (index === null || !Number.isInteger(index) || index < 0) {
			return c.json({ error: "index must be a non-negative integer" }, 400);
		}
		try {
			return c.json(await manager().tabClose(name, index));
		} catch (err) {
			return errorResponse(c, err);
		}
	});
}

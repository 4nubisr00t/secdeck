import type { Hono } from "hono";
import { listWorkspaces } from "../db.js";
import { buildSessionCookie } from "../http-security.js";
import {
	type UserPreferences,
	getUserPreferences,
	updateUserPreferences,
} from "../provider-manager.js";
import type { ProviderModelInput } from "../provider-manager.js";
import type { RouteContext } from "./context.js";

export function registerProviderRoutes(app: Hono, ctx: RouteContext): void {
	const { runtime, getLocalAuthToken } = ctx;

	/** After a provider/model registry edit, hot-refresh loaded Roots + live subagents (never fails the API edit). */
	const refreshLiveSessions = async (providerId: string): Promise<void> => {
		try {
			await runtime.refreshProviderInLiveSessions(providerId);
		} catch (err) {
			console.warn(
				"[providers-routes] hot refresh of live sessions failed",
				err instanceof Error ? err.message : String(err),
			);
		}
	};

	app.get("/api/health", (c) => {
		return c.json({ ok: true, workspaces: listWorkspaces().length });
	});

	app.get("/api/auth/bootstrap", (c) => {
		const token = getLocalAuthToken();
		c.header("Set-Cookie", buildSessionCookie(token));
		c.header("Cache-Control", "no-store");
		return c.json({ token });
	});

	app.get("/api/models", (c) => {
		return c.json({ models: runtime.listModels() });
	});

	app.get("/api/providers", (c) => {
		return c.json({ providers: runtime.providerManager.getProvidersSummary(runtime.modelRegistry) });
	});

	app.get("/api/preferences", (c) => {
		return c.json({ preferences: getUserPreferences() });
	});

	app.put("/api/preferences", async (c) => {
		const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
		const raw =
			body && typeof body.preferences === "object" && body.preferences !== null && !Array.isArray(body.preferences)
				? (body.preferences as Partial<UserPreferences>)
				: (body as Partial<UserPreferences>);
		try {
			const preferences = updateUserPreferences(raw);
			return c.json({ preferences });
		} catch (err) {
			return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
		}
	});

	app.get("/api/providers/:id/api-key", async (c) => {
		const apiKey = await runtime.providerManager.getRawApiKey(
			c.req.param("id"),
			runtime.authStorage,
			runtime.modelRegistry,
		);
		return c.json({ apiKey });
	});

	app.post("/api/providers/test", async (c) => {
		const body = (await c.req.json().catch(() => ({}))) as {
			id?: string;
			baseUrl?: string;
			api?: string;
			apiKey?: string;
			headers?: Record<string, string>;
			modelId?: string;
		};
		const result = await runtime.providerManager.testProviderConnection(
			runtime.authStorage,
			runtime.modelRegistry,
			body,
		);
		return c.json(result);
	});

	app.post("/api/providers/fetch-models", async (c) => {
		const body = (await c.req.json().catch(() => ({}))) as {
			id?: string;
			baseUrl?: string;
			api?: string;
			apiKey?: string;
			headers?: Record<string, string>;
		};
		// Pure read-only discovery: an id is optional so unsaved drafts (baseUrl/api/apiKey) can be probed directly.
		const result = await runtime.providerManager.fetchRemoteModels(
			runtime.authStorage,
			runtime.modelRegistry,
			{
				id: body.id?.trim() || undefined,
				baseUrl: body.baseUrl,
				api: body.api,
				apiKey: body.apiKey,
				headers: body.headers,
			},
		);
		return c.json(result);
	});

	app.post("/api/providers/:id/quick-setup", async (c) => {
		const id = c.req.param("id");
		const body = (await c.req.json().catch(() => ({}))) as {
			displayName?: string;
			baseUrl?: string;
			api?: string;
			apiKey?: string;
			headers?: Record<string, string>;
			autoEnableCount?: number;
		};
		try {
			const result = await runtime.providerManager.quickSetupProvider(
				id,
				{
					displayName: body.displayName,
					baseUrl: body.baseUrl,
					api: body.api,
					apiKey: body.apiKey,
					headers: body.headers,
					autoEnableCount: body.autoEnableCount,
				},
				runtime.authStorage,
				runtime.modelRegistry,
			);
			return c.json(result);
		} catch (err) {
			return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
		}
	});

	app.put("/api/providers/:id", async (c) => {
		const id = c.req.param("id");
		const body = (await c.req.json().catch(() => ({}))) as {
			displayName?: string;
			baseUrl?: string;
			api?: string;
			apiKey?: string;
			clearApiKey?: boolean;
			headers?: Record<string, string>;
			isCustom?: boolean;
			seedDefaultModels?: boolean;
			models?: ProviderModelInput[];
			resetModels?: boolean;
		};
		if (!body.baseUrl?.trim() && !body.resetModels) {
			return c.json({ error: "baseUrl is required" }, 400);
		}
		try {
			runtime.providerManager.upsertProvider(runtime.authStorage, runtime.modelRegistry, {
				id,
				displayName: body.displayName,
				baseUrl: body.baseUrl || "",
				api: body.api || "openai-completions",
				apiKey: body.apiKey,
				clearApiKey: body.clearApiKey,
				headers: body.headers,
				isCustom: body.isCustom,
				seedDefaultModels: body.seedDefaultModels,
				models: body.models,
				resetModels: body.resetModels,
			});
		} catch (err) {
			return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
		}
		await refreshLiveSessions(id);
		return c.json({
			providers: runtime.providerManager.getProvidersSummary(runtime.modelRegistry),
			models: runtime.listModels(),
		});
	});

	app.delete("/api/providers/:id", async (c) => {
		const id = c.req.param("id");
		runtime.providerManager.deleteProvider(runtime.authStorage, runtime.modelRegistry, id);
		await refreshLiveSessions(id);
		return c.json({
			providers: runtime.providerManager.getProvidersSummary(runtime.modelRegistry),
			models: runtime.listModels(),
		});
	});

	app.post("/api/providers/:id/models", async (c) => {
		const provider = c.req.param("id");
		const body = (await c.req.json().catch(() => ({}))) as {
			modelId?: string;
			displayName?: string;
			reasoning?: boolean;
			vision?: boolean;
			contextWindow?: number;
			maxTokens?: number;
			enabled?: boolean;
		};
		if (!body.modelId?.trim()) {
			return c.json({ error: "modelId is required" }, 400);
		}
		runtime.providerManager.addModel(runtime.authStorage, runtime.modelRegistry, {
			provider,
			modelId: body.modelId,
			displayName: body.displayName,
			reasoning: body.reasoning,
			vision: body.vision,
			contextWindow: body.contextWindow,
			maxTokens: body.maxTokens,
			enabled: body.enabled,
		});
		return c.json(
			{
				providers: runtime.providerManager.getProvidersSummary(runtime.modelRegistry),
				models: runtime.listModels(),
			},
			201,
		);
	});

	app.put("/api/providers/:id/models/:modelId", async (c) => {
		const provider = c.req.param("id");
		const modelId = decodeURIComponent(c.req.param("modelId"));
		const body = (await c.req.json().catch(() => ({}))) as {
			displayName?: string;
			reasoning?: boolean;
			vision?: boolean;
			contextWindow?: number;
			maxTokens?: number;
			enabled?: boolean;
		};
		runtime.providerManager.updateModel(runtime.authStorage, runtime.modelRegistry, {
			provider,
			modelId,
			displayName: body.displayName,
			reasoning: body.reasoning,
			vision: body.vision,
			contextWindow: body.contextWindow,
			maxTokens: body.maxTokens,
			enabled: body.enabled,
		});
		await refreshLiveSessions(provider);
		return c.json({
			providers: runtime.providerManager.getProvidersSummary(runtime.modelRegistry),
			models: runtime.listModels(),
		});
	});

	app.patch("/api/models/toggle", async (c) => {
		const body = (await c.req.json().catch(() => ({}))) as {
			provider?: string;
			modelId?: string;
			enabled?: boolean;
		};
		if (!body.provider || !body.modelId) {
			return c.json({ error: "provider and modelId are required" }, 400);
		}
		runtime.providerManager.toggleModel(
			runtime.authStorage,
			runtime.modelRegistry,
			body.provider,
			body.modelId,
			Boolean(body.enabled),
		);
		await refreshLiveSessions(body.provider);
		return c.json({
			providers: runtime.providerManager.getProvidersSummary(runtime.modelRegistry),
			models: runtime.listModels(),
		});
	});

	app.delete("/api/providers/:id/models/:modelId", async (c) => {
		const provider = c.req.param("id");
		runtime.providerManager.removeModel(
			runtime.authStorage,
			runtime.modelRegistry,
			provider,
			decodeURIComponent(c.req.param("modelId")),
		);
		await refreshLiveSessions(provider);
		return c.json({
			providers: runtime.providerManager.getProvidersSummary(runtime.modelRegistry),
			models: runtime.listModels(),
		});
	});
}

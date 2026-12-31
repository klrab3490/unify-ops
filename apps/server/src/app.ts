import { readFileSync } from "node:fs";
import Fastify, { type FastifyInstance } from "fastify";
import cors from "@fastify/cors";
import { timingSafeEqual } from "node:crypto";
import { McpClientManager, UnknownServerError, UnknownToolError } from "@unify-ops/mcp-core";
import { LEGACY_SCOPE, registerLegacyOdoo } from "./legacy.ts";
import { PAGES_SCOPE, TempStore } from "./cache.ts";
import { mcpServerId, registerSources, type testSource } from "./sources.ts";
import { registerSessions } from "./session.ts";
import { registerPages } from "./pages/index.ts";
import { makePageDeps, type OdooPage } from "./pages/odoo.ts";
import type { Settings } from "./settings.ts";
import { LogBuffer, type LogLevel } from "./logs.ts";
import { createWarmer, type Warmer } from "./daily-refresh.ts";
import { LastRefreshStore } from "./last-refresh.ts";

declare module "fastify" {
  interface FastifyInstance {
    /** Fetches every tab's data into temporary storage (Refresh button and the daily auto-fetch). */
    warmer: Warmer;
  }
}

declare const __UNIFY_VERSION__: string | undefined;
/** Set by the build (scripts/build.mjs) from package.json; read from it when running from source. */
export const VERSION: string =
  typeof __UNIFY_VERSION__ === "string" ? __UNIFY_VERSION__ : (JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string }).version;

function tokenMatches(expected: string, header: string | undefined): boolean {
  const given = header?.startsWith("Bearer ") ? header.slice(7) : "";
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export interface AppOverrides {
  /** Replaces the live connection test (tests only). */
  testSource?: typeof testSource;
  /** Replaces the Odoo the ported pages talk to (tests only). */
  pageOdoo?: (serverId: string) => OdooPage;
}

/** MCP servers that belong to a data source (added in Data sources), as opposed to config.json servers. */
function isSourceServer(serverId: string): boolean {
  return serverId.startsWith(mcpServerId(""));
}

export async function buildApp(
  settings: Settings,
  manager = new McpClientManager(settings.config.mcpServers),
  overrides: AppOverrides = {},
): Promise<FastifyInstance> {
  // Every log line also goes to an in-memory buffer the app can show (GET /api/logs).
  const logs = new LogBuffer();
  const app = Fastify({
    logger: {
      level: process.env.LOG_LEVEL ?? "info",
      stream: {
        write(line: string) {
          process.stdout.write(line);
          logs.add(line);
        },
      },
    },
  });

  // A failed request is logged with the reason it gave, so it shows up under Logs.
  app.addHook("onSend", async (req, reply, payload) => {
    if (reply.statusCode >= 400 && !req.url.startsWith("/api/logs")) {
      let detail: unknown;
      if (typeof payload === "string") {
        try {
          const body = JSON.parse(payload) as Record<string, unknown>;
          detail = body.detail ?? body.error ?? body.message;
        } catch {
          // not JSON
        }
      }
      req.log[reply.statusCode >= 500 ? "error" : "warn"](
        { method: req.method, url: req.url.split("?")[0], status: reply.statusCode, ...(typeof detail === "string" ? { detail } : {}) },
        "Request failed",
      );
    }
    return payload;
  });

  if (settings.corsOrigins.length) {
    await app.register(cors, { origin: settings.corsOrigins });
  }

  app.addHook("onRequest", async (req, reply) => {
    if (!settings.apiToken || req.url === "/api/health") return;
    if (!tokenMatches(settings.apiToken, req.headers.authorization)) {
      return reply.code(401).send({ error: "unauthorized" });
    }
  });

  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof UnknownServerError || err instanceof UnknownToolError) {
      return reply.code(404).send({ error: err.message });
    }
    if (err instanceof Error && "validation" in err && err.validation) {
      return reply.code(400).send({ error: err.message });
    }
    app.log.error(err);
    return reply.code(502).send({ error: "upstream call failed" });
  });

  app.addHook("onClose", async () => manager.close());

  app.get("/api/health", async () => ({ status: "ok", version: VERSION }));

  app.get<{ Querystring: { level?: string; limit?: string } }>("/api/logs", async (req) => {
    const level = (["debug", "info", "warn", "error"] as const).find((l) => l === req.query.level) as LogLevel | undefined;
    const limit = Math.min(Math.max(Number(req.query.limit) || 300, 1), 1000);
    return { entries: logs.list({ minLevel: level ?? "info", limit }) };
  });

  await registerSessions(app, { legacyUrl: settings.legacyOdoo?.url, legacyApiKey: settings.legacyOdoo?.apiKey, dataDir: settings.dataDir });

  app.get("/api/connections", async () => ({ connections: manager.list() }));

  app.get<{ Params: { id: string } }>("/api/connections/:id/tools", async (req) => ({
    tools: await manager.listTools(req.params.id),
  }));

  app.post<{ Params: { id: string; tool: string }; Body: { arguments?: Record<string, unknown> } }>(
    "/api/connections/:id/tools/:tool",
    {
      schema: {
        body: {
          type: "object",
          properties: { arguments: { type: "object" } },
          additionalProperties: false,
        },
      },
    },
    async (req, reply) => {
      const tools = await manager.listTools(req.params.id);
      const tool = tools.find((t) => t.name === req.params.tool);
      if (tool && !tool.readOnly) {
        // Data sources (the built-in Odoo server, Zoho…) change data only through the pages,
        // which check what is allowed and keep the stored copies in step.
        if (isSourceServer(req.params.id)) {
          return reply.code(403).send({ error: `"${tool.name}" changes data. Use the page for that change instead.` });
        }
        const result = await manager.callTool(req.params.id, req.params.tool, req.body?.arguments ?? {});
        await pageStore.clearPages(sources.activeOdoo()?.id ?? null);
        return result;
      }
      return manager.callTool(req.params.id, req.params.tool, req.body?.arguments ?? {});
    },
  );

  // One temporary store for the whole server, so clearing a source clears every copy.
  const pageStore = new TempStore(settings.dataDir);
  const sources = await registerSources(app, { manager, dataDir: settings.dataDir, test: overrides.testSource, store: pageStore });

  // Pages ported onto the built-in Odoo MCP server; their routes win over the legacy pass-through.
  await registerPages(app, makePageDeps({ manager, sources, store: pageStore, dataDir: settings.dataDir, odoo: overrides.pageOdoo }));
  // "Refresh balances": drop every stored page copy so all pages read live next.
  app.delete("/api/stored-data", async () => {
    const s = sources.activeOdoo();
    if (s) await pageStore.clearSource(s.id); // summary and company too, not only the page copies
    else await pageStore.clear(LEGACY_SCOPE);
    return { cleared: true };
  });
  // "Refresh": fetch every tab's data together and replace the stored copies. Pages keep
  // showing the previous copy until the new one lands, then read it from storage.
  const lastRefresh = new LastRefreshStore(settings.dataDir);
  const warmer = createWarmer(app, {
    apiToken: settings.apiToken,
    onFinished: async (st) => {
      const active = sources.activeOdoo();
      if (active) await lastRefresh.record(active.id, st);
    },
  });
  app.decorate("warmer", warmer);
  app.post("/api/stored-data/refresh", async (_req, reply) => {
    const s = sources.activeOdoo();
    if (!s) return reply.code(409).send({ detail: "Connect an Odoo data source to fetch all data." });
    if (!warmer.status().running) {
      void warmer.run("manual", { concurrency: 4, retryDelayMs: 2_000 }).then(async (r) => {
        // Only after a complete run, so a failed fetch never leaves a page with nothing.
        if (!r.attempted || r.failed.length) return;
        const before = new Date(r.started).toISOString();
        await pageStore.pruneOlderThan(PAGES_SCOPE(s.id), before);
        await pageStore.pruneOlderThan(s.id, before);
      });
    }
    return reply.code(202).send(warmer.status());
  });
  // The run in progress (if any), plus when every tab's data was last fetched for the source in use.
  app.get("/api/stored-data/refresh", async () => {
    const active = sources.activeOdoo();
    return { ...warmer.status(), last: active ? await lastRefresh.get(active.id) : null };
  });
  await registerLegacyOdoo(app, {
    url: settings.legacyOdoo?.url,
    apiKey: settings.legacyOdoo?.apiKey,
    store: pageStore,
    invalidate: () => pageStore.clearPages(sources.activeOdoo()?.id ?? null),
  });

  return app;
}

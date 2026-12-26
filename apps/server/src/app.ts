import Fastify, { type FastifyInstance } from "fastify";
import cors from "@fastify/cors";
import { timingSafeEqual } from "node:crypto";
import { McpClientManager, UnknownServerError, UnknownToolError } from "@unify-ops/mcp-core";
import type { Settings } from "./settings.ts";

export const VERSION = "0.1.0";

function tokenMatches(expected: string, header: string | undefined): boolean {
  const given = header?.startsWith("Bearer ") ? header.slice(7) : "";
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function buildApp(settings: Settings, manager = new McpClientManager(settings.config.mcpServers)): Promise<FastifyInstance> {
  const app = Fastify({ logger: { level: process.env.LOG_LEVEL ?? "info" } });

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
    async (req) => manager.callTool(req.params.id, req.params.tool, req.body?.arguments ?? {}),
  );

  return app;
}

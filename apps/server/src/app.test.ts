import { readFileSync } from "node:fs";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import assert from "node:assert/strict";
import { McpClientManager } from "@unify-ops/mcp-core";
import { buildApp } from "./app.ts";
import type { Settings } from "./settings.ts";

function settings(overrides: Partial<Settings> = {}): Settings {
  return { host: "127.0.0.1", port: 0, corsOrigins: [], dataDir: mkdtempSync(path.join(tmpdir(), "unify-test-")), config: { mcpServers: [] }, ...overrides };
}

test("health is public and reports the version", async () => {
  const app = await buildApp(settings({ apiToken: "secret" }));
  const res = await app.inject({ method: "GET", url: "/api/health" });
  assert.equal(res.statusCode, 200);
  assert.equal(res.json().status, "ok");
  assert.equal(res.json().version, JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version);
  await app.close();
});

test("API token is required when configured", async () => {
  const app = await buildApp(settings({ apiToken: "secret" }));
  assert.equal((await app.inject({ method: "GET", url: "/api/connections" })).statusCode, 401);
  const ok = await app.inject({ method: "GET", url: "/api/connections", headers: { authorization: "Bearer secret" } });
  assert.equal(ok.statusCode, 200);
  assert.deepEqual(ok.json(), { connections: [] });
  await app.close();
});

test("unknown connection returns 404", async () => {
  const app = await buildApp(settings(), new McpClientManager([]));
  const res = await app.inject({ method: "GET", url: "/api/connections/nope/tools" });
  assert.equal(res.statusCode, 404);
  await app.close();
});

test("fetch-all needs an Odoo source and reports idle status", async () => {
  const app = await buildApp(settings());
  const start = await app.inject({ method: "POST", url: "/api/stored-data/refresh" });
  assert.equal(start.statusCode, 409);
  const status = await app.inject({ method: "GET", url: "/api/stored-data/refresh" });
  assert.equal(status.statusCode, 200);
  assert.equal(status.json().running, false);
  assert.equal(status.json().last, null, "no source, so no last refresh");
  await app.close();
});

test("a failed request shows under Logs with the reason it gave", async () => {
  const app = await buildApp(settings());
  await app.inject({ method: "POST", url: "/api/stored-data/refresh" });
  const res = await app.inject({ method: "GET", url: "/api/logs?level=warn" });
  assert.equal(res.statusCode, 200);
  const hit = res.json().entries.find((e: { url?: string }) => e.url === "/api/stored-data/refresh");
  assert.ok(hit, "the 409 was logged");
  assert.equal(hit.status, 409);
  assert.match(hit.detail, /Connect an Odoo data source/);
  await app.close();
});

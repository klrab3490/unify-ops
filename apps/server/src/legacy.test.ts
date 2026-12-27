import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { buildApp } from "./app.ts";
import type { Settings } from "./settings.ts";

interface Seen {
  method?: string;
  url?: string;
  auth?: string;
  contentType?: string;
  body: string;
}

async function fakeLegacy(): Promise<{ url: string; seen: Seen[]; close: () => Promise<void> }> {
  const seen: Seen[] = [];
  const server = createServer(async (req: IncomingMessage, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    // The sign-in policy check isn't a forwarded call.
    if (req.url !== "/api/v1/setup/config") seen.push({
      method: req.method,
      url: req.url,
      auth: req.headers.authorization,
      contentType: req.headers["content-type"],
      body: Buffer.concat(chunks).toString(),
    });
    if (req.url?.startsWith("/api/v1/setup/version")) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ current_version: "1.0.6", update_available: true, is_windows_app: true }));
      return;
    }
    if (req.url?.startsWith("/api/v1/report.pdf")) {
      res.writeHead(200, { "content-type": "application/pdf", "content-disposition": "inline; filename=r.pdf" });
      res.end(Buffer.from("%PDF-1.4"));
      return;
    }
    res.writeHead(201, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true }));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${port}`, seen, close: () => new Promise((r) => { server.closeAllConnections(); server.close(() => r()); }) };
}

function settings(legacyUrl?: string): Settings {
  return {
    host: "127.0.0.1",
    port: 0,
    apiToken: "unify-token",
    corsOrigins: [],
    dataDir: mkdtempSync(path.join(tmpdir(), "unify-test-")),
    config: { mcpServers: [] },
    legacyOdoo: legacyUrl ? { url: legacyUrl, apiKey: "legacy-key" } : undefined,
  };
}

const auth = { authorization: "Bearer unify-token" };

test("forwards method, path, query and raw body with the legacy API key", async () => {
  const legacy = await fakeLegacy();
  const app = await buildApp(settings(legacy.url));
  const res = await app.inject({
    method: "POST",
    url: "/api/v1/pricelists/create?x=1",
    headers: { ...auth, "content-type": "application/json" },
    payload: '{"name":"A"}',
  });
  assert.equal(res.statusCode, 201);
  assert.deepEqual(res.json(), { ok: true });
  assert.deepEqual(legacy.seen[0], {
    method: "POST",
    url: "/api/v1/pricelists/create?x=1",
    auth: "Bearer legacy-key",
    contentType: "application/json",
    body: '{"name":"A"}',
  });
  await app.close();
  await legacy.close();
});

test("still requires the Unify Ops token", async () => {
  const legacy = await fakeLegacy();
  const app = await buildApp(settings(legacy.url));
  const res = await app.inject({ method: "GET", url: "/api/v1/health" });
  assert.equal(res.statusCode, 401);
  assert.equal(legacy.seen.length, 0);
  await app.close();
  await legacy.close();
});

test("passes binary responses through", async () => {
  const legacy = await fakeLegacy();
  const app = await buildApp(settings(legacy.url));
  const res = await app.inject({ method: "GET", url: "/api/v1/report.pdf", headers: auth });
  assert.equal(res.headers["content-type"], "application/pdf");
  assert.equal(res.headers["content-disposition"], "inline; filename=r.pdf");
  assert.equal(res.body, "%PDF-1.4");
  await app.close();
  await legacy.close();
});

test("blocks the Odoo Ops Suite self-updater and hides its update banner", async () => {
  const legacy = await fakeLegacy();
  const app = await buildApp(settings(legacy.url));
  for (const url of [
    "/api/v1/setup/install-update",
    "/api/v1/setup/install-update/",
    "/api/v1/setup/install%2Dupdate",
    "/api/v1/setup//install-update",
    "/api/v1/setup/INSTALL-UPDATE?x=1",
  ]) {
    const blocked = await app.inject({ method: "POST", url, headers: auth });
    assert.equal(blocked.statusCode, 403, url);
  }
  const version = await app.inject({ method: "GET", url: "/api/v1/setup/version", headers: auth });
  assert.equal(version.json().update_available, false);
  assert.equal(version.json().is_windows_app, false);
  assert.equal(version.json().current_version, "1.0.6");
  assert.ok(!legacy.seen.some((s) => /install/i.test(s.url ?? "")));
  await app.close();
  await legacy.close();
});

test("returns 503 when no legacy backend is configured", async () => {
  const app = await buildApp(settings());
  // A path no ported page handles still goes to the legacy backend.
  const res = await app.inject({ method: "GET", url: "/api/v1/legacy-example", headers: auth });
  assert.equal(res.statusCode, 503);
  await app.close();
});

test("page data is served from temporary storage until a refresh, and any change clears it", async () => {
  const { mkdtemp } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const path = await import("node:path");
  let n = 0;
  const server = createServer((req, res) => {
    res.setHeader("content-type", "application/json");
    if (req.url === "/api/v1/setup/config") return res.end("{}");
    if (req.method === "GET") return res.end(JSON.stringify({ n: ++n, url: req.url }));
    res.end(JSON.stringify({ ok: true }));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const app = await buildApp({ ...settings(url), dataDir: await mkdtemp(path.join(tmpdir(), "unify-legacy-")) });
  const get = (u: string) => app.inject({ method: "GET", url: u, headers: auth });
  try {
    const first = await get("/api/v1/legacy-example?active_only=false");
    assert.equal(first.json().n, 1);
    assert.equal(first.headers["x-unify-cache"], "live");

    const again = await get("/api/v1/legacy-example?active_only=false");
    assert.equal(again.json().n, 1, "served from storage");
    assert.equal(again.headers["x-unify-cache"], "stored");

    const live = await get("/api/v1/legacy-example?active_only=false&refresh=true");
    assert.equal(live.json().n, 2);
    assert.equal((await get("/api/v1/legacy-example?active_only=false")).json().n, 2, "the refresh replaced the stored copy");

    await app.inject({ method: "POST", url: "/api/v1/legacy-example/items", headers: auth, payload: { x: 1 } });
    assert.equal((await get("/api/v1/legacy-example?active_only=false")).json().n, 3, "a change cleared storage");

    await get("/api/v1/setup/version");
    assert.notEqual((await get("/api/v1/setup/version")).headers["x-unify-cache"], "stored", "setup is never stored");
  } finally {
    await app.close();
    server.closeAllConnections();
    server.close();
  }
});

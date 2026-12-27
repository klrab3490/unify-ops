import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { McpClientManager, type McpServerConfig } from "@unify-ops/mcp-core";
import { buildApp } from "./app.ts";
import type { Settings } from "./settings.ts";
import type { DataSource, TestResult } from "./sources.ts";

/** A manager that records configs and answers tool calls from a script instead of the network. */
class FakeManager extends McpClientManager {
  configs: McpServerConfig[] = [];
  calls: { id: string; tool: string; args: Record<string, unknown> }[] = [];
  private answer: (tool: string) => unknown;
  constructor(answer: (tool: string) => unknown = () => ({})) {
    super([]);
    this.answer = answer;
  }
  override async upsertServer(server: McpServerConfig) {
    this.configs = [...this.configs.filter((s) => s.id !== server.id), server];
  }
  localIds: string[] = [];
  override async upsertLocalServer(id: string) {
    this.localIds = [...this.localIds.filter((x) => x !== id), id];
  }
  override async removeServer(id: string) {
    this.localIds = this.localIds.filter((x) => x !== id);
    this.configs = this.configs.filter((s) => s.id !== id);
  }
  override async callTool(id: string, tool: string, args: Record<string, unknown>): ReturnType<McpClientManager["callTool"]> {
    this.calls.push({ id, tool, args });
    return { content: [{ type: "text" as const, text: JSON.stringify(this.answer(tool)) }] };
  }
}

const ok = (summary: boolean): TestResult => ({ ok: true, detail: "fine", capabilities: { summary } });

async function setup(opts: { answer?: (tool: string) => unknown; test?: (s: DataSource) => Promise<TestResult>; dataDir?: string } = {}) {
  const dataDir = opts.dataDir ?? (await mkdtemp(path.join(tmpdir(), "unify-src-")));
  const manager = new FakeManager(opts.answer);
  const settings: Settings = { host: "127.0.0.1", port: 0, corsOrigins: [], dataDir, config: { mcpServers: [] } };
  const app = await buildApp(settings, manager, { testSource: opts.test ?? (async (s) => ok(s.kind.startsWith("odoo"))) });
  return { app, manager, dataDir };
}

test("adding a source tests it first, keeps secrets on the server and makes the first one active", async () => {
  const { app, manager, dataDir } = await setup({
    test: async (s) => {
      if (s.kind === "odoo" && s.apiKey !== "good") throw new Error("401 Unauthorized");
      return ok(true);
    },
  });

  const bad = await app.inject({ method: "POST", url: "/api/sources", payload: { kind: "odoo", url: "acme.odoo.com", db: "acme", login: "a@acme.com", apiKey: "bad" } });
  assert.equal(bad.statusCode, 400);
  assert.match(bad.json().detail, /credentials were rejected/);
  assert.equal((await app.inject({ method: "GET", url: "/api/sources" })).json().sources.length, 0);

  const res = await app.inject({
    method: "POST",
    url: "/api/sources",
    payload: { kind: "odoo", url: "https://acme.odoo.com/odoo", db: "acme", login: "a@acme.com", apiKey: "good" },
  });
  assert.equal(res.statusCode, 200);
  const body = res.json();
  assert.equal(body.source.url, "https://acme.odoo.com");
  assert.equal(body.source.apiKey, undefined, "the key is never sent back");
  assert.deepEqual(body.source.has_secret, { apiKey: true });
  assert.equal(body.active_id, body.source.id);

  assert.deepEqual(manager.localIds, [`source-${body.source.id}`], "Odoo runs on the built-in MCP server");
  assert.equal(manager.configs.length, 0, "no external MCP server is involved");

  const file = path.join(dataDir, "data-sources.json");
  assert.equal((await stat(file)).mode & 0o077, 0, "only the owner can read the sources file");
  assert.equal(JSON.parse(await readFile(file, "utf8")).sources[0].apiKey, "good");
  await app.close();
});

test("every source type validates its fields", async () => {
  const { app } = await setup();
  const add = (payload: Record<string, unknown>) => app.inject({ method: "POST", url: "/api/sources", payload });

  assert.equal((await add({ kind: "zoho_mcp", url: "https://mcp.zoho.com/abc", label: "Zoho Books" })).statusCode, 200);
  assert.match((await add({ kind: "odoo", url: "acme.odoo.com", apiKey: "k" })).json().detail, /database, your email/);
  assert.equal((await add({ kind: "odoo_mcp", url: "https://mcp.example.com/odoo" })).statusCode, 400, "no custom Odoo MCP type");
  assert.equal((await add({ kind: "zoho_mcp", url: "nope" })).statusCode, 400);
  assert.match((await add({ kind: "bigquery", projectId: "p1", credentialsJson: "{}" })).json().detail, /service account key/);
  const key = JSON.stringify({ client_email: "svc@p1.iam.gserviceaccount.com", private_key: "-----BEGIN PRIVATE KEY-----" });
  const bq = await add({ kind: "bigquery", projectId: "p1", credentialsJson: key });
  assert.equal(bq.statusCode, 200);
  assert.equal(bq.json().source.client_email, "svc@p1.iam.gserviceaccount.com");
  assert.equal(bq.json().source.credentialsJson, undefined);
  assert.match((await add({ kind: "postgres", host: "db.local" })).json().detail, /host, database and user/);
  const pg = await add({ kind: "postgres", host: "db.local", database: "erp", user: "ro", password: "pw", port: "6543" });
  assert.equal(pg.statusCode, 200);
  assert.equal(pg.json().source.port, 6543);
  assert.equal(pg.json().source.password, undefined);
  assert.equal(pg.json().source.label, "erp on db.local");

  const list = (await app.inject({ method: "GET", url: "/api/sources" })).json();
  assert.deepEqual(list.sources.map((s: { kind: string }) => s.kind), ["zoho_mcp", "bigquery", "postgres"]);
  await app.close();
});

test("editing keeps a secret left empty only for the same address, and removing the active source picks the next", async () => {
  const seen: DataSource[] = [];
  const { app } = await setup({ test: async (s) => (seen.push(s), ok(false)) });
  const a = (await app.inject({ method: "POST", url: "/api/sources", payload: { kind: "postgres", host: "h", database: "d", user: "u", password: "secret" } })).json().source;
  const b = (await app.inject({ method: "POST", url: "/api/sources", payload: { kind: "zoho_mcp", url: "https://z.example.com/mcp" } })).json().source;

  const rename = await app.inject({ method: "PUT", url: `/api/sources/${a.id}`, payload: { label: "ERP", host: "h", database: "d", user: "u", password: "" } });
  assert.equal(rename.statusCode, 200);
  const kept = seen.at(-1)!;
  assert.ok(kept.kind === "postgres" && kept.password === "secret" && kept.label === "ERP");

  const tests = seen.length;
  const moved = await app.inject({ method: "PUT", url: `/api/sources/${a.id}`, payload: { host: "evil.example.com", database: "d", user: "u", password: "" } });
  assert.equal(moved.statusCode, 400);
  assert.match(moved.json().detail, /address changed, so enter the password again/);
  assert.equal(seen.length, tests, "the saved password is never sent to the new host");

  const retyped = await app.inject({ method: "PUT", url: `/api/sources/${a.id}`, payload: { host: "h2", database: "d", user: "u", password: "new" } });
  assert.equal(retyped.statusCode, 200);

  assert.equal((await app.inject({ method: "POST", url: `/api/sources/${b.id}/activate` })).json().active_id, b.id);
  const after = (await app.inject({ method: "DELETE", url: `/api/sources/${b.id}` })).json();
  assert.equal(after.active_id, a.id);
  assert.equal(after.sources.length, 1);
  await app.close();
});

test("summary reads from temporary storage until refreshed", async () => {
  let sales = 100;
  const { app, manager } = await setup({
    answer: (tool) =>
      tool === "search_records"
        ? { records: [{ currency_id: [1, "AED"] }] }
        : { groups: [{ "invoice_date:month": ["2026-02-01", "February 2026"], move_type: "out_invoice", "amount_untaxed_signed:sum": sales, __count: 1 }] },
  });
  assert.equal((await app.inject({ method: "GET", url: "/api/summary" })).statusCode, 409);

  await app.inject({ method: "POST", url: "/api/sources", payload: { kind: "odoo", url: "acme.odoo.com", db: "acme", login: "a@acme.com", apiKey: "k" } });
  const first = (await app.inject({ method: "GET", url: "/api/summary?granularity=month&year=2026" })).json();
  assert.equal(first.totals.sales, 100);
  assert.equal(first.cache_meta.cached, false);

  sales = 250;
  const stored = (await app.inject({ method: "GET", url: "/api/summary?granularity=month&year=2026" })).json();
  assert.equal(stored.totals.sales, 100, "served from storage");
  assert.equal(stored.cache_meta.cached, true);

  const live = (await app.inject({ method: "GET", url: "/api/summary?granularity=month&year=2026&refresh=1" })).json();
  assert.equal(live.totals.sales, 250);
  assert.equal(live.cache_meta.cached, false);

  const agg = manager.calls.filter((c) => c.tool === "aggregate_records");
  assert.equal(agg.length, 2, "only live reads reach Odoo");
  assert.equal(agg[0]!.args.model, "account.move");
  assert.deepEqual(agg[0]!.args.group_by, ["invoice_date:month", "move_type"]);
  await app.close();
});

test("a damaged sources file stops startup instead of being overwritten", async () => {
  const dataDir = await mkdtemp(path.join(tmpdir(), "unify-src-"));
  const file = path.join(dataDir, "data-sources.json");
  for (const bad of ['{"activeId":"a","sources":[{"id":"a","ki', "{}"]) {
    await writeFile(file, bad);
    await assert.rejects(setup({ dataDir }), /is damaged/);
    assert.equal(await readFile(file, "utf8"), bad, "left untouched");
  }
});

test("Odoo and Zoho sources list their tools with descriptions", async () => {
  const { app, manager } = await setup();
  manager.listTools = async (id) => [{ serverId: id, name: "search_records", description: "Read records", readOnly: true }];
  const odoo = (await app.inject({ method: "POST", url: "/api/sources", payload: { kind: "odoo", url: "acme.odoo.com", db: "acme", login: "a@acme.com", apiKey: "k" } })).json().source;
  const pg = (await app.inject({ method: "POST", url: "/api/sources", payload: { kind: "postgres", host: "h", database: "d", user: "u" } })).json().source;
  assert.deepEqual((await app.inject({ method: "GET", url: `/api/sources/${odoo.id}/tools` })).json().tools, [
    { name: "search_records", description: "Read records", read_only: true },
  ]);
  assert.deepEqual((await app.inject({ method: "GET", url: `/api/sources/${pg.id}/tools` })).json().tools, []);

  // Sync picks up a tool added on the server since the last connect.
  manager.listTools = async (id) => [
    { serverId: id, name: "search_records", description: "Read records", readOnly: true },
    { serverId: id, name: "aggregate_records", description: "Totals", readOnly: true },
  ];
  const synced = await app.inject({ method: "POST", url: `/api/sources/${odoo.id}/tools/sync` });
  assert.equal(synced.statusCode, 200);
  assert.equal(synced.json().tools.length, 2);
  assert.equal(synced.json().source.capabilities.tools, 2);
  assert.equal(synced.json().source.capabilities.summary, true);
  assert.ok(synced.json().synced_at);
  assert.equal((await app.inject({ method: "POST", url: `/api/sources/${pg.id}/tools/sync` })).statusCode, 422);
  await app.close();
});

test("summary explains when a source type can't feed it", async () => {
  const { app } = await setup();
  await app.inject({ method: "POST", url: "/api/sources", payload: { kind: "postgres", host: "h", database: "d", user: "u" } });
  const res = await app.inject({ method: "GET", url: "/api/summary" });
  assert.equal(res.statusCode, 422);
  assert.match(res.json().detail, /Postgres/);
  await app.close();
});

test("Odoo connections saved for the old gateway move to the built-in server", async () => {
  const dataDir = await mkdtemp(path.join(tmpdir(), "unify-src-"));
  await writeFile(path.join(dataDir, "odoo-connection.json"), JSON.stringify({ odoo: "acme.odoo.com", login: "a@acme.com", apiKey: "k" }));
  const { app } = await setup({ dataDir });
  const list = (await app.inject({ method: "GET", url: "/api/sources" })).json();
  assert.equal(list.sources.length, 1);
  assert.equal(list.sources[0].kind, "odoo");
  assert.equal(list.sources[0].url, "https://acme.odoo.com");
  assert.equal(list.sources[0].db, "acme", "Odoo Online database guessed from the subdomain");
  assert.equal(list.active_id, list.sources[0].id);
  await app.close();

  const dir2 = await mkdtemp(path.join(tmpdir(), "unify-src-"));
  await writeFile(
    path.join(dir2, "data-sources.json"),
    JSON.stringify({
      activeId: "g1",
      sources: [
        { id: "g1", kind: "odoo_gateway", label: "Acme", odoo: "acme.odoo.com", db: "acme_prod", login: "a@acme.com", apiKey: "k", capabilities: { summary: true } },
        { id: "c1", kind: "odoo_mcp", label: "Custom", url: "https://x.example.com/mcp" },
      ],
    }),
  );
  const second = await setup({ dataDir: dir2 });
  const moved = (await second.app.inject({ method: "GET", url: "/api/sources" })).json();
  assert.deepEqual(moved.sources.map((s: { id: string; kind: string; db: string }) => [s.id, s.kind, s.db]), [["g1", "odoo", "acme_prod"]]);
  assert.equal(moved.active_id, "g1");
  const stored = JSON.parse(await readFile(path.join(dir2, "data-sources.json"), "utf8"));
  assert.equal(stored.sources[0].apiKey, "k");
  await second.app.close();
});

test("the generic tool route reads from a source but won't change data through it", async () => {
  const { app, manager } = await setup();
  manager.listTools = async (id) => [
    { serverId: id, name: "search_records", description: "Read", readOnly: true },
    { serverId: id, name: "update_records", description: "Write", readOnly: false },
  ];
  const odoo = (await app.inject({ method: "POST", url: "/api/sources", payload: { kind: "odoo", url: "acme.odoo.com", db: "acme", login: "a@acme.com", apiKey: "k" } })).json().source;
  const server = `source-${odoo.id}`;
  const write = await app.inject({ method: "POST", url: `/api/connections/${server}/tools/update_records`, payload: { arguments: { model: "res.partner", ids: [1], values: { email: "x" } } } });
  assert.equal(write.statusCode, 403);
  assert.ok(!manager.calls.some((c) => c.tool === "update_records"), "never reached Odoo");
  const read = await app.inject({ method: "POST", url: `/api/connections/${server}/tools/search_records`, payload: { arguments: { model: "res.partner" } } });
  assert.equal(read.statusCode, 200);
  await app.close();
});

test("editing a source drops its stored page copies too, not only the summary", async () => {
  const { app, dataDir } = await setup();
  const odoo = (await app.inject({ method: "POST", url: "/api/sources", payload: { kind: "odoo", url: "acme.odoo.com", db: "acme", login: "a@acme.com", apiKey: "k" } })).json().source;
  const { TempStore, PAGES_SCOPE, LEGACY_SCOPE } = await import("./cache.ts");
  const before = new TempStore(dataDir);
  await before.set(PAGES_SCOPE(odoo.id), "audit", { rows: ["old database"] });
  await before.set(LEGACY_SCOPE, "x", { rows: ["old"] });
  await before.set(odoo.id, "summary", { rows: ["old"] });
  const edit = await app.inject({ method: "PUT", url: `/api/sources/${odoo.id}`, payload: { kind: "odoo", url: "acme.odoo.com", db: "other", login: "a@acme.com", apiKey: "k" } });
  assert.equal(edit.statusCode, 200);
  const after = new TempStore(dataDir);
  assert.equal(await after.get(PAGES_SCOPE(odoo.id), "audit"), null);
  assert.equal(await after.get(LEGACY_SCOPE, "x"), null);
  assert.equal(await after.get(odoo.id, "summary"), null);
  await app.close();
});

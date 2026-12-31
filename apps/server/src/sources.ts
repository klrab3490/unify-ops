import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import type { McpClientManager, McpServerConfig } from "@unify-ops/mcp-core";
import { TempStore } from "./cache.ts";
import { refreshSourceOf } from "./daily-refresh.ts";
import { OdooToolError, SUMMARY_TOOLS, callOdoo, fetchSummary, type Granularity } from "./odoo.ts";
import { OdooRpc, OdooRpcError, createOdooMcpServer, normalizeOdooUrl } from "./odoo-mcp.ts";

/**
 * Data sources the user connects: Odoo (read through Unify Ops' built-in Odoo MCP
 * server), a Zoho MCP server, BigQuery and Postgres. Kept (secrets included)
 * in <dataDir>/data-sources.json, readable by the server's user only; secrets never
 * leave the server. Every fetched result goes through the temporary store.
 */
export type SourceKind = "odoo" | "zoho_mcp" | "bigquery" | "postgres";

interface Base {
  id: string;
  label: string;
  /** What this source can feed, found when it was last tested. */
  capabilities?: { summary: boolean; tools?: number; synced_at?: string };
}

export type DataSource =
  | (Base & { kind: "odoo"; url: string; db: string; login: string; apiKey: string })
  | (Base & { kind: "zoho_mcp"; url: string; token?: string })
  | (Base & { kind: "bigquery"; projectId: string; location?: string; dataset?: string; credentialsJson: string })
  | (Base & {
      kind: "postgres";
      host: string;
      port: number;
      database: string;
      user: string;
      password: string;
      sslMode: "disable" | "require" | "verify-full";
    });

/** Fields that hold secrets: stripped from every response, kept when an edit leaves them empty. */
const SECRETS: Record<SourceKind, string[]> = {
  odoo: ["apiKey"],
  zoho_mcp: ["token"],
  bigquery: ["credentialsJson"],
  postgres: ["password"],
};

export const KIND_LABELS: Record<SourceKind, string> = {
  odoo: "Odoo",
  zoho_mcp: "Zoho MCP",
  bigquery: "BigQuery",
  postgres: "Postgres",
};

interface StoreFile {
  activeId: string | null;
  sources: DataSource[];
}

export class SourceError extends Error {}

export function publicSource(s: DataSource) {
  const out: Record<string, unknown> = { ...s };
  const secrets: Record<string, boolean> = {};
  for (const key of SECRETS[s.kind]) {
    secrets[key] = Boolean(out[key]);
    delete out[key];
  }
  if (s.kind === "bigquery") {
    try {
      out.client_email = (JSON.parse(s.credentialsJson) as { client_email?: string }).client_email ?? null;
    } catch {
      out.client_email = null;
    }
  }
  return { ...out, has_secret: secrets };
}

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const opt = (v: unknown) => str(v) || undefined;

function httpsUrl(v: unknown, what: string): string {
  let url: URL;
  try {
    url = new URL(str(v));
  } catch {
    throw new SourceError(`Enter the ${what} URL, starting with https://`);
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new SourceError(`The ${what} URL must start with https://`);
  return url.toString();
}

/**
 * Builds a source from user input. On an edit, `prev` supplies secrets the user
 * left empty (the form never receives them back).
 */
export function parseSource(input: Record<string, unknown>, prev?: DataSource): DataSource {
  const next = buildSource(input, prev);
  if (prev) {
    // A saved secret is only reused for the address it was saved for; otherwise an
    // edit could send it to any host just by changing the URL.
    const moved = TARGET[next.kind].some(
      (k) => String((next as unknown as Record<string, unknown>)[k] ?? "") !== String((prev as unknown as Record<string, unknown>)[k] ?? ""),
    );
    const reused = SECRETS[next.kind].filter((k) => !str(input[k]) && str((prev as unknown as Record<string, unknown>)[k]));
    if (moved && reused.length) {
      throw new SourceError(`The address changed, so enter the ${SECRET_NAMES[reused[0]!] ?? reused[0]} again.`);
    }
  }
  return next;
}

/** Fields that say where a secret is sent. */
const TARGET: Record<SourceKind, string[]> = {
  odoo: ["url", "db", "login"],
  zoho_mcp: ["url"],
  bigquery: ["projectId"],
  postgres: ["host", "port", "database", "user"],
};

const SECRET_NAMES: Record<string, string> = {
  apiKey: "API key",
  token: "token",
  credentialsJson: "service account key",
  password: "password",
};

function buildSource(input: Record<string, unknown>, prev?: DataSource): DataSource {
  const kind = str(input.kind) as SourceKind;
  if (!(kind in SECRETS)) throw new SourceError("Choose a source type.");
  if (prev && prev.kind !== kind) throw new SourceError("A source's type can't be changed. Add a new source instead.");
  const keep = (key: string) => str(input[key]) || (prev ? str((prev as unknown as Record<string, unknown>)[key]) : "");
  const id = prev?.id ?? randomUUID().slice(0, 8);
  const label = str(input.label);

  switch (kind) {
    case "odoo": {
      let url: string;
      try {
        url = normalizeOdooUrl(str(input.url));
      } catch (err) {
        throw new SourceError((err as Error).message);
      }
      const db = str(input.db);
      const login = str(input.login);
      const apiKey = keep("apiKey");
      if (!db || !login || !apiKey) throw new SourceError("Enter the Odoo database, your email and your API key.");
      return { id, kind, label: label || new URL(url).host, url, db, login, apiKey };
    }
    case "zoho_mcp": {
      const url = httpsUrl(input.url, "Zoho MCP");
      return { id, kind, label: label || new URL(url).host, url, token: keep("token") || undefined };
    }
    case "bigquery": {
      const projectId = str(input.projectId);
      if (!projectId) throw new SourceError("Enter the Google Cloud project ID.");
      const credentialsJson = keep("credentialsJson");
      if (!credentialsJson) throw new SourceError("Paste the service account key (JSON).");
      try {
        const key = JSON.parse(credentialsJson) as { client_email?: string; private_key?: string };
        if (!key.client_email || !key.private_key) throw new Error();
      } catch {
        throw new SourceError("The service account key must be the JSON file from Google Cloud, with client_email and private_key.");
      }
      return {
        id, kind, label: label || projectId, projectId, credentialsJson,
        location: opt(input.location), dataset: opt(input.dataset),
      };
    }
    case "postgres": {
      const host = str(input.host);
      const database = str(input.database);
      const user = str(input.user);
      if (!host || !database || !user) throw new SourceError("Enter the host, database and user.");
      const port = Number(input.port || 5432);
      if (!Number.isInteger(port) || port < 1 || port > 65535) throw new SourceError("The port must be a number between 1 and 65535.");
      const sslMode = (["disable", "require", "verify-full"] as const).find((m) => m === input.sslMode) ?? "require";
      return {
        id, kind, label: label || `${database} on ${host}`, host, port, database, user,
        password: keep("password"), sslMode,
      };
    }
  }
}

export function mcpServerId(id: string) {
  return `source-${id}`;
}

/** Whether a source is read through MCP (and so has a server in the manager). */
export function isMcpSource(s: DataSource): boolean {
  return s.kind === "odoo" || s.kind === "zoho_mcp";
}

/** Registers a source's MCP server: Odoo runs in-process, Zoho is reached over HTTP. */
export async function connectSource(manager: McpClientManager, s: DataSource): Promise<void> {
  if (s.kind === "odoo") {
    const creds = { url: s.url, db: s.db, login: s.login, apiKey: s.apiKey };
    await manager.upsertLocalServer(mcpServerId(s.id), s.label, () => createOdooMcpServer(new OdooRpc(creds), creds));
    return;
  }
  const cfg = toMcpConfig(s);
  if (cfg) await manager.upsertServer(cfg);
}

export function toMcpConfig(s: DataSource): McpServerConfig | null {
  if (s.kind === "zoho_mcp") {
    return {
      id: mcpServerId(s.id), label: s.label, transport: "http", url: s.url,
      headers: s.token ? { Authorization: `Bearer ${s.token}` } : {},
    };
  }
  return null;
}

export interface TestResult {
  ok: true;
  detail: string;
  capabilities: { summary: boolean; tools?: number };
}

/** Connects to a source once and reports what it offers. Throws with a readable message on failure. */
export async function testSource(s: DataSource, manager: McpClientManager): Promise<TestResult> {
  if (isMcpSource(s)) {
    await connectSource(manager, s);
    const id = mcpServerId(s.id);
    const tools = await manager.listTools(id);
    const names = new Set(tools.map((t) => t.name));
    const summary = s.kind === "odoo" && SUMMARY_TOOLS.every((t) => names.has(t));
    let detail = `${tools.length} tools available`;
    if (s.kind === "odoo") {
      const info = await callOdoo<{ server_version?: string; database?: string }>(manager, id, "server_info", {});
      detail = `Odoo ${info.server_version ?? ""}, database ${info.database}`;
    }
    return { ok: true, detail, capabilities: { summary, tools: tools.length } };
  }

  if (s.kind === "postgres") {
    const { default: pg } = await import("pg");
    const client = new pg.Client({
      host: s.host, port: s.port, database: s.database, user: s.user, password: s.password,
      ssl: s.sslMode === "disable" ? false : { rejectUnauthorized: s.sslMode === "verify-full" },
      connectionTimeoutMillis: 10_000,
      query_timeout: 15_000,
    });
    try {
      await client.connect();
      const res = await client.query<{ version: string }>("select version()");
      const version = res.rows[0]?.version.split(" ").slice(0, 2).join(" ") ?? "Postgres";
      return { ok: true, detail: version, capabilities: { summary: false } };
    } finally {
      await client.end().catch(() => undefined);
    }
  }

  if (s.kind !== "bigquery") throw new SourceError(`Unsupported source type ${s.kind}`);
  // BigQuery: a constant query reads no data, so it costs nothing.
  const { BigQuery } = await import("@google-cloud/bigquery");
  const bq = new BigQuery({ projectId: s.projectId, credentials: JSON.parse(s.credentialsJson), location: s.location });
  await bq.query({ query: "SELECT 1 AS ok", location: s.location, jobTimeoutMs: 15_000 });
  return { ok: true, detail: `Project ${s.projectId}${s.location ? `, ${s.location}` : ""}`, capabilities: { summary: false } };
}

function readable(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  if (err instanceof OdooRpcError || /^Odoo /.test(msg)) return msg;
  if (/401|unauthori[sz]ed|invalid[_ ]grant|authentication failed/i.test(msg)) {
    return "The credentials were rejected. Check the key, token or password.";
  }
  if (/ENOTFOUND|EAI_AGAIN/.test(msg)) return "That host couldn't be found. Check the address.";
  if (/ECONNREFUSED|ETIMEDOUT|timeout/i.test(msg)) return "The source didn't answer in time. Check the address, port and firewall.";
  return msg;
}

export interface SourcesOptions {
  manager: McpClientManager;
  dataDir: string;
  /** Overridable in tests. */
  test?: typeof testSource;
  /** The server's one temporary store, shared with the pages so clearing a source clears everything. */
  store?: TempStore;
}

/** What other modules (the ported pages) need from the sources module. */
export interface SourcesHandle {
  /** The Odoo source in use, or null when the active source isn't Odoo (or there is none). */
  activeOdoo(): { id: string; label: string; serverId: string } | null;
}

export async function registerSources(app: FastifyInstance, opts: SourcesOptions): Promise<SourcesHandle> {
  const { manager, dataDir } = opts;
  const test = opts.test ?? testSource;
  const file = path.join(dataDir, "data-sources.json");
  const store = opts.store ?? new TempStore(dataDir);
  let state: StoreFile = { activeId: null, sources: [] };

  async function save() {
    await mkdir(dataDir, { recursive: true });
    // Write a temp file and rename it over the old one, so a crash never leaves a half-written file.
    const tmp = `${file}.${process.pid}.tmp`;
    await writeFile(tmp, JSON.stringify(state, null, 2), { mode: 0o600 });
    await rename(tmp, file);
  }

  let raw: string | null = null;
  try {
    raw = await readFile(file, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
  }
  if (raw !== null) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      parsed = null;
    }
    const ok =
      parsed && typeof parsed === "object" && Array.isArray((parsed as StoreFile).sources) &&
      (parsed as StoreFile).sources.every((x) => x && typeof x === "object" && typeof x.id === "string" && typeof x.kind === "string");
    if (!ok) {
      // Never start empty over a file we couldn't read: the next save would erase every source.
      throw new Error(`${file} is damaged. Fix or remove it, then start Unify Ops again.`);
    }
    state = parsed as StoreFile;
    const before = JSON.stringify(state);
    state.sources = state.sources.flatMap((raw) => {
      const old = raw as unknown as Record<string, unknown>;
      if (old.kind === "odoo_gateway") {
        // Odoo used to go through a hosted MCP gateway; it now uses the built-in server.
        try {
          return [{ ...parseSource(fromGateway(old)), id: String(old.id), label: String(old.label), capabilities: raw.capabilities }];
        } catch {
          return [];
        }
      }
      return old.kind === "odoo_mcp" ? [] : [raw];
    });
    if (!state.sources.some((s) => s.id === state.activeId)) state.activeId = state.sources[0]?.id ?? null;
    if (JSON.stringify(state) !== before) await save();
  } else {
    // First run on this version: bring over the single Odoo connection, if any.
    try {
      const legacyFile = path.join(dataDir, "odoo-connection.json");
      const old = JSON.parse(await readFile(legacyFile, "utf8")) as Record<string, unknown>;
      const src = parseSource(fromGateway(old));
      state = { activeId: src.id, sources: [{ ...src, capabilities: { summary: true } }] };
      await save();
      await rm(legacyFile, { force: true });
    } catch {
      // nothing to migrate
    }
  }
  for (const s of state.sources) await connectSource(manager, s);

  const listing = () => ({ active_id: state.activeId, sources: state.sources.map(publicSource) });
  const find = (id: string) => state.sources.find((s) => s.id === id);

  async function forget(s: DataSource) {
    await store.clearSource(s.id);
    if (isMcpSource(s)) await manager.removeServer(mcpServerId(s.id));
  }

  app.get("/api/sources", async () => listing());

  // Create or update after a successful connection test; a failed test changes nothing.
  async function upsert(input: Record<string, unknown>, prev: DataSource | undefined) {
    const next = parseSource(input, prev);
    let result: TestResult;
    try {
      result = await test(next, manager);
    } catch (err) {
      if (prev && isMcpSource(prev)) await connectSource(manager, prev);
      else if (!prev && isMcpSource(next)) await manager.removeServer(mcpServerId(next.id));
      throw new SourceError(`Couldn't connect: ${readable(err)}`);
    }
    const saved = { ...next, capabilities: result.capabilities } as DataSource;
    await connectSource(manager, saved);
    if (prev) {
      // Same id, possibly a different database: drop the summary, company and every page copy.
      await store.clearSource(prev.id);
      state.sources = state.sources.map((s) => (s.id === prev.id ? saved : s));
    } else {
      state.sources = [...state.sources, saved];
      if (!state.activeId) state.activeId = saved.id;
    }
    await save();
    return { source: publicSource(saved), test: result, ...listing() };
  }

  const fail = (err: unknown) => ({ detail: err instanceof Error ? err.message : String(err) });

  app.post<{ Body: Record<string, unknown> }>("/api/sources", async (req, reply) => {
    try {
      return await upsert(req.body ?? {}, undefined);
    } catch (err) {
      return reply.code(400).send(fail(err));
    }
  });

  app.put<{ Params: { id: string }; Body: Record<string, unknown> }>("/api/sources/:id", async (req, reply) => {
    const prev = find(req.params.id);
    if (!prev) return reply.code(404).send({ detail: "That data source no longer exists." });
    try {
      return await upsert({ ...req.body, kind: prev.kind }, prev);
    } catch (err) {
      return reply.code(400).send(fail(err));
    }
  });

  app.post<{ Params: { id: string } }>("/api/sources/:id/test", async (req, reply) => {
    const s = find(req.params.id);
    if (!s) return reply.code(404).send({ detail: "That data source no longer exists." });
    try {
      const result = await test(s, manager);
      s.capabilities = result.capabilities;
      await save();
      return result;
    } catch (err) {
      return reply.code(400).send({ detail: `Couldn't connect: ${readable(err)}` });
    }
  });

  // The company the Odoo user is signed in as: name and logo for the navbar. Stored like page data.
  app.get<{ Params: { id: string }; Querystring: { refresh?: string } }>("/api/sources/:id/company", async (req, reply) => {
    const s = find(req.params.id);
    if (!s) return reply.code(404).send({ detail: "That data source no longer exists." });
    if (s.kind !== "odoo") return { company: null };
    try {
      const refresh = req.query.refresh === "1" || req.query.refresh === "true";
      const data = await store.read(s.id, "company-profile", refresh, async () => {
        const c = await callOdoo<{ id: number; name: string; currency: string | null; logo_png_base64: string | null }>(
          manager, mcpServerId(s.id), "company_profile", {},
        );
        return {
          company: {
            id: c.id,
            name: c.name,
            currency: c.currency,
            logo_data_url: c.logo_png_base64 ? `data:${logoType(c.logo_png_base64)};base64,${c.logo_png_base64}` : null,
          },
        };
      });
      return data;
    } catch (err) {
      return reply.code(502).send({ detail: `Couldn't read the company: ${readable(err)}` });
    }
  });

  // What a connected MCP source (Odoo, Zoho) can do: its tools and what each one does.
  app.get<{ Params: { id: string } }>("/api/sources/:id/tools", async (req, reply) => {
    const s = find(req.params.id);
    if (!s) return reply.code(404).send({ detail: "That data source no longer exists." });
    if (!isMcpSource(s)) return { tools: [] };
    try {
      const tools = await manager.listTools(mcpServerId(s.id));
      return { tools: tools.map(({ name, description, readOnly }) => ({ name, description: description ?? "", read_only: readOnly })) };
    } catch (err) {
      return reply.code(502).send({ detail: `Couldn't list the tools: ${readable(err)}` });
    }
  });

  // MCP tools sync: reconnect to the source's MCP server and reload its tool list, so
  // tools added or changed on the server show up without re-entering the connection.
  app.post<{ Params: { id: string } }>("/api/sources/:id/tools/sync", async (req, reply) => {
    const s = find(req.params.id);
    if (!s) return reply.code(404).send({ detail: "That data source no longer exists." });
    if (!isMcpSource(s)) return reply.code(422).send({ detail: `${KIND_LABELS[s.kind]} sources don't use MCP tools.` });
    try {
      await connectSource(manager, s); // drops the old client and its cached tool list
      const tools = await manager.listTools(mcpServerId(s.id));
      const names = new Set(tools.map((t) => t.name));
      const synced_at = new Date().toISOString();
      s.capabilities = {
        ...s.capabilities,
        summary: s.kind === "odoo" && SUMMARY_TOOLS.every((t) => names.has(t)),
        tools: tools.length,
        synced_at,
      };
      await save();
      return {
        synced_at,
        source: publicSource(s),
        tools: tools.map(({ name, description, readOnly }) => ({ name, description: description ?? "", read_only: readOnly })),
      };
    } catch (err) {
      return reply.code(502).send({ detail: `Couldn't sync the tools: ${readable(err)}` });
    }
  });

  app.post<{ Params: { id: string } }>("/api/sources/:id/activate", async (req, reply) => {
    if (!find(req.params.id)) return reply.code(404).send({ detail: "That data source no longer exists." });
    state.activeId = req.params.id;
    await save();
    return listing();
  });

  app.delete<{ Params: { id: string } }>("/api/sources/:id", async (req, reply) => {
    const s = find(req.params.id);
    if (!s) return reply.code(404).send({ detail: "That data source no longer exists." });
    await forget(s);
    state.sources = state.sources.filter((x) => x.id !== s.id);
    if (state.activeId === s.id) state.activeId = state.sources[0]?.id ?? null;
    await save();
    return listing();
  });

  app.get<{ Querystring: { source?: string; granularity?: string; year?: string; refresh?: string; company?: string } }>(
    "/api/summary",
    async (req, reply) => {
      const s = find(req.query.source || state.activeId || "");
      if (!s) return reply.code(409).send({ detail: "Add a data source first." });
      if (!s.capabilities?.summary || s.kind !== "odoo") {
        return reply.code(422).send({
          detail: `The Summary page can't read ${KIND_LABELS[s.kind]} sources yet. Choose an Odoo source.`,
        });
      }
      const granularity: Granularity = req.query.granularity === "year" ? "year" : "month";
      const parsed = Number(req.query.year);
      const year = granularity === "month" ? (Number.isInteger(parsed) && parsed > 1900 ? parsed : new Date().getFullYear()) : null;
      const refresh = req.query.refresh === "1" || req.query.refresh === "true";
      try {
        const company = Number(req.query.company) || null;
        // v2 adds VAT; a copy stored before that would lack it, so it isn't read.
        const data = await store.read(s.id, `summary:v2:${granularity}:${year ?? "all"}:${company ?? "default"}`, refresh, () =>
          fetchSummary(manager, mcpServerId(s.id), granularity, year, company),
          refreshSourceOf(req),
        );
        return { ...data, source: { id: s.id, label: s.label, kind: s.kind } };
      } catch (err) {
        req.log.warn({ err, source: s.id }, "summary failed");
        return reply.code(502).send({ detail: err instanceof OdooToolError ? err.message : readable(err) });
      }
    },
  );

  return {
    activeOdoo() {
      const s = find(state.activeId ?? "");
      return s && s.kind === "odoo" ? { id: s.id, label: s.label, serverId: mcpServerId(s.id) } : null;
    },
  };
}

/** Maps a connection saved for the old hosted MCP gateway onto the built-in Odoo source. */
function fromGateway(old: Record<string, unknown>): Record<string, unknown> {
  const host = str(old.odoo);
  return {
    kind: "odoo",
    url: host,
    // The gateway guessed Odoo Online databases from the subdomain.
    db: str(old.db) || host.split(".")[0],
    login: old.login,
    apiKey: old.apiKey,
  };
}

/** Odoo stores logos as base64 PNG, JPEG or SVG; the first bytes say which. */
function logoType(b64: string): string {
  if (b64.startsWith("/9j/")) return "image/jpeg";
  if (b64.startsWith("PHN2Zy") || b64.startsWith("PD94bWwg")) return "image/svg+xml";
  return "image/png";
}

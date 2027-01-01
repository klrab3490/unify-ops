import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

/**
 * Unify Ops' built-in Odoo MCP server. It runs inside the app server (connected
 * over an in-memory transport), so reading Odoo needs no external service: only
 * the user's Odoo URL, database, email and API key. Every tool is read-only and
 * runs with that user's Odoo access rights.
 */

export interface OdooCredentials {
  url: string;
  db: string;
  login: string;
  apiKey: string;
}

export class OdooRpcError extends Error {
  readonly auth: boolean;
  constructor(message: string, auth = false) {
    super(message);
    this.name = "OdooRpcError";
    this.auth = auth;
  }
}

const TIMEOUT_MS = 30_000;
const CONNECT_FAILURES = new Set(["UND_ERR_CONNECT_TIMEOUT", "ECONNREFUSED", "EHOSTUNREACH", "ENETUNREACH"]);
const causeCode = (err: unknown) => (err as { cause?: { code?: string } }).cause?.code;

/** Talks to Odoo: JSON-RPC (execute_kw) on 17 and 18, the /json/2 API from 19 on. */
export class OdooRpc {
  private readonly creds: OdooCredentials;
  private major?: number;
  private serverVersion?: string;
  private uid?: number;

  constructor(creds: OdooCredentials) {
    this.creds = creds;
  }

  private async post(path: string, body: unknown, headers: Record<string, string> = {}): Promise<Response> {
    const send = () =>
      fetch(new URL(path, this.creds.url), {
        method: "POST",
        headers: { "Content-Type": "application/json", ...headers },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    try {
      try {
        return await send();
      } catch (err) {
        // The connection never opened, so nothing reached Odoo: one retry is safe even for changes.
        if (!CONNECT_FAILURES.has(causeCode(err) ?? "")) throw err;
        return await send();
      }
    } catch (err) {
      const host = new URL(this.creds.url).host;
      const code = causeCode(err);
      if (code === "ENOTFOUND" || code === "EAI_AGAIN") throw new OdooRpcError(`Couldn't find ${host}. Check the Odoo URL.`);
      if (code && CONNECT_FAILURES.has(code)) throw new OdooRpcError(`Couldn't reach ${host} (${code}). Check the address and your network.`);
      throw new OdooRpcError(code ? `${code} ${host}` : `Odoo didn't answer: ${(err as Error).message}`);
    }
  }

  private async jsonrpc<T>(path: string, params: Record<string, unknown>): Promise<T> {
    const res = await this.post(path, { jsonrpc: "2.0", method: "call", params, id: 1 });
    if (!res.ok) throw new OdooRpcError(`Odoo answered HTTP ${res.status} on ${path}`);
    const data = (await res.json()) as { result?: T; error?: { message?: string; data?: { message?: string; name?: string } } };
    if (data.error) {
      const msg = data.error.data?.message || data.error.message || "Odoo error";
      throw new OdooRpcError(msg, /AccessDenied|Access Denied|session/i.test(`${data.error.data?.name} ${msg}`));
    }
    return data.result as T;
  }

  async version(): Promise<{ major: number; server_version: string }> {
    if (this.major === undefined) {
      const info = await this.jsonrpc<{ server_version?: string; server_version_info?: (number | string)[] }>(
        "/web/webclient/version_info",
        {},
      );
      const first = info.server_version_info?.[0];
      // SaaS builds report e.g. "saas~18.2".
      const major = typeof first === "number" ? first : Number(String(first ?? info.server_version ?? "").replace(/^saas~/, "").split(".")[0]);
      // Only remember a version that checked out, so a bad answer fails every call, not just the first.
      if (!Number.isFinite(major) || major < 8) throw new OdooRpcError("That address doesn't look like an Odoo server.");
      this.major = major;
      this.serverVersion = info.server_version ?? String(major);
    }
    return { major: this.major, server_version: this.serverVersion ?? String(this.major) };
  }

  private async login(): Promise<number> {
    if (this.uid) return this.uid;
    const uid = await this.jsonrpc<number | false>("/jsonrpc", {
      service: "common",
      method: "authenticate",
      args: [this.creds.db, this.creds.login, this.creds.apiKey, {}],
    });
    if (!uid) throw new OdooRpcError("Odoo rejected the email or API key.", true);
    this.uid = uid;
    return uid;
  }

  /** Checks the credentials and returns who we are. */
  async verify(): Promise<{ uid: number | null; major: number; server_version: string }> {
    const v = await this.version();
    if (v.major >= 19) {
      await this.call("res.users", "context_get", {});
      return { uid: null, ...v };
    }
    return { uid: await this.login(), ...v };
  }

  async call<T = unknown>(model: string, method: string, kwargs: Record<string, unknown>, ids?: number[]): Promise<T> {
    const clean = Object.fromEntries(Object.entries(kwargs).filter(([, v]) => v !== undefined && v !== null));
    const { major } = await this.version();
    if (major >= 19) {
      const res = await this.post(
        `/json/2/${model}/${method}`,
        ids ? { ...clean, ids } : clean,
        { Authorization: `bearer ${this.creds.apiKey}`, "X-Odoo-Database": this.creds.db },
      );
      if (res.status === 401) throw new OdooRpcError("Odoo rejected the API key.", true);
      const body = (await res.json().catch(() => null)) as { message?: string; name?: string } | T | null;
      if (!res.ok) {
        const err = body as { message?: string; name?: string } | null;
        throw new OdooRpcError(err?.message || err?.name || `Odoo answered HTTP ${res.status}`);
      }
      return body as T;
    }
    const uid = await this.login();
    // Odoo 17/18's call_kw reads create's records from the first positional argument (it
    // checks `args[0]` to decide between one id and a list), so passed only as vals_list=
    // create fails with "tuple index out of range". Send them positionally.
    let positional: unknown[] = ids ? [ids] : [];
    let named = clean;
    if (method === "create" && "vals_list" in clean) {
      const { vals_list, ...rest } = clean;
      positional = [vals_list];
      named = rest;
    }
    return this.jsonrpc<T>("/jsonrpc", {
      service: "object",
      method: "execute_kw",
      args: [this.creds.db, uid, this.creds.apiKey, model, method, positional, named],
    });
  }
}

// ─── Tools ────────────────────────────────────────────────────────────────────
//
// The tool set covers what Unify Ops' pages need: reading any business model,
// grouping and totals, the signed-in company's profile and logo, and the few
// changes pages make (price lists, partner and company details, SOA skip flags,
// payment reconciliation, draft entries, statement emails). Changes are limited
// to the models and methods listed below, and are marked as writes so they are
// never retried automatically.

const MODEL = /^[a-z][a-z0-9_]*(\.[a-z0-9_]+)+$/;
/** Never readable through Unify Ops, whatever the user's Odoo rights. */
const BLOCKED = [/^ir\./, /^res\.users\.apikeys/, /^res\.users\.identitycheck/, /^auth_/, /^base\.module/, /^bus\./];
const GROUP = /^[a-z_][a-z0-9_]*(:(day|week|month|quarter|year))?$/;
const MEASURE = /^[a-z_][a-z0-9_]*:(sum|avg|min|max|count|count_distinct)$/;
const FIELD = /^[a-z_][a-z0-9_]*$/;
const ORDER = /^[a-z_][a-z0-9_]*(:(sum|avg|min|max|count|count_distinct))?( (asc|desc))?(, ?[a-z_][a-z0-9_]*(:(sum|avg|min|max|count|count_distinct))?( (asc|desc))?)*$/i;
const MAX_RECORDS = 200;
/** search_records and read_records may return more per call: Unify Ops' pages page through large sets. */
const MAX_ROWS = 2000;

/** Models pages change, and how. */
export const WRITABLE: Record<string, ("create" | "write" | "unlink")[]> = {
  "product.pricelist": ["create", "write", "unlink"],
  "product.pricelist.item": ["create", "write", "unlink"],
  "res.partner": ["write"],
  "res.company": ["write"],
  "partner.outstanding": ["write"],
  "mail.mail": ["write"],
  "mail.template": ["create", "write"],
  // Draft entries only: Odoo itself refuses to delete posted moves.
  "account.move": ["unlink"],
};

/** Business actions pages run. `ids` says whether the method takes record ids. */
export const ACTIONS: Record<string, Record<string, { ids: boolean; description: string }>> = {
  "account.move.line": { reconcile: { ids: true, description: "Reconcile a payment with invoice lines" } },
  "account.move": {
    button_cancel: { ids: true, description: "Cancel a draft entry" },
    button_draft: { ids: true, description: "Reset an entry to draft" },
  },
  "mail.mail": {
    send: { ids: true, description: "Send queued emails now" },
    process_email_queue: { ids: false, description: "Send everything in the outgoing queue" },
  },
};

function model(name: string): string {
  if (!MODEL.test(name) || BLOCKED.some((re) => re.test(name))) throw new OdooRpcError(`The model ${name} can't be read.`);
  return name;
}

const domainSchema = z
  .array(z.union([z.enum(["&", "|", "!"]), z.tuple([z.string(), z.string(), z.unknown()])]))
  .optional()
  .describe('Odoo domain, e.g. [["state", "=", "posted"], ["partner_id.country_id.code", "=", "AE"]]');

const limit = (v: number | undefined, dflt: number) => Math.max(1, Math.min(MAX_RECORDS, Math.floor(v ?? dflt)));

const ok = (data: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(data) }] });

/** Wraps a tool body so Odoo errors come back as MCP tool errors with a readable message. */
function tool<A>(fn: (args: A) => Promise<unknown>) {
  return async (args: A) => {
    try {
      return ok(await fn(args));
    } catch (err) {
      return { isError: true, content: [{ type: "text" as const, text: err instanceof Error ? err.message : String(err) }] };
    }
  };
}

type FieldMeta = Record<string, { type?: string; relation?: string; string?: string }>;

/**
 * Checks field names. Filters may follow relations ("partner_id.country_id.code"):
 * each step is looked up in Odoo and must lead to a readable model, so a path
 * can't reach a blocked one. Field lists, grouping and sorting take plain names.
 */
class FieldGuard {
  private readonly rpc: OdooRpc;
  private readonly meta = new Map<string, Promise<FieldMeta>>();
  constructor(rpc: OdooRpc) {
    this.rpc = rpc;
  }

  fields(m: string): Promise<FieldMeta> {
    let p = this.meta.get(m);
    if (!p) {
      p = this.rpc.call<FieldMeta>(m, "fields_get", { attributes: ["type", "relation", "string"] });
      p.catch(() => this.meta.delete(m));
      this.meta.set(m, p);
    }
    return p;
  }

  async path(m: string, path: string): Promise<void> {
    const steps = path.split(".");
    if (!steps.every((s) => FIELD.test(s))) throw new OdooRpcError(`"${path}" isn't a field name.`);
    let current = m;
    for (const step of steps.slice(0, -1)) {
      const f = (await this.fields(current))[step];
      if (!f?.relation) throw new OdooRpcError(`"${path}": ${current} has no relation called ${step}.`);
      current = model(f.relation);
    }
  }

  async check(m: string, domain: unknown[] = [], fields: string[] = [], order?: string) {
    for (const leaf of domain) if (Array.isArray(leaf)) await this.path(m, String(leaf[0]));
    for (const f of fields) if (!FIELD.test(f)) throw new OdooRpcError(`"${f}" isn't a plain field name.`);
    if (order && !ORDER.test(order.trim())) throw new OdooRpcError('order looks like "invoice_date desc" or "amount_total:sum desc".');
  }
}

/** Groups records on 17/18 with read_group, and on 19+ with formatted_read_group; rows look the same either way. */
async function group(rpc: OdooRpc, m: string, domain: unknown[], groupBy: string[], measures: string[], order?: string, lim?: number) {
  const { major } = await rpc.version();
  if (major >= 19) {
    const rows = await rpc.call<Record<string, unknown>[]>(m, "formatted_read_group", {
      domain, groupby: groupBy, aggregates: [...measures, "__count"], order, limit: lim,
    });
    return rows.map(({ __extra_domain: _drop, ...r }) => r);
  }
  const fields = measures.map((x) => x.split(":")[0]!);
  if (new Set(fields).size < fields.length) throw new OdooRpcError("Before Odoo 19, each field can carry only one measure per call.");
  const orderby = order?.replace(/\b(\w+):(sum|avg|min|max|count_distinct|count)\b/g, "$1");
  const rows = await rpc.call<Record<string, unknown>[]>(m, "read_group", {
    domain, fields: measures, groupby: groupBy, orderby, limit: lim, lazy: false,
  });
  return rows.map((r) => {
    const range = (r.__range ?? {}) as Record<string, { from?: string } | undefined>;
    const row: Record<string, unknown> = {};
    for (const g of groupBy) {
      const span = range[g];
      row[g] = span?.from ? [span.from, r[g]] : (r[g] ?? false);
    }
    row.__count = r.__count;
    measures.forEach((measure, i) => (row[measure] = r[fields[i]!]));
    return row;
  });
}

function writable(m: string, op: "create" | "write" | "unlink"): string {
  model(m);
  if (!WRITABLE[m]?.includes(op)) {
    const verb = op === "create" ? "create" : op === "write" ? "change" : "delete";
    throw new OdooRpcError(`Unify Ops doesn't ${verb} ${m} records.`);
  }
  return m;
}

function values(v: Record<string, unknown>): Record<string, unknown> {
  const keys = Object.keys(v);
  if (!keys.length) throw new OdooRpcError("Give at least one field to set.");
  for (const k of keys) if (!FIELD.test(k)) throw new OdooRpcError(`"${k}" isn't a plain field name.`);
  return v;
}

const idsSchema = z.array(z.number().int().positive()).min(1).max(MAX_RECORDS);

export function createOdooMcpServer(rpc: OdooRpc, creds: Pick<OdooCredentials, "url" | "db" | "login">): McpServer {
  const server = new McpServer({ name: "unify-ops-odoo", version: "0.2.0" });
  const guard = new FieldGuard(rpc);
  const reads = { readOnlyHint: true, openWorldHint: true } as const;
  const changes = { readOnlyHint: false, destructiveHint: false, openWorldHint: true } as const;
  const deletes = { readOnlyHint: false, destructiveHint: true, openWorldHint: true } as const;

  // ── Reads ──

  server.registerTool(
    "server_info",
    { description: "The connected Odoo: address, database, version and user.", annotations: reads },
    tool(async () => {
      const v = await rpc.verify();
      return { odoo: creds.url, database: creds.db, login: creds.login, version: v.major, server_version: v.server_version, uid: v.uid };
    }),
  );

  server.registerTool(
    "company_profile",
    {
      description: "The signed-in user's company: name, logo (base64 image), currency, tax ID and contact details.",
      inputSchema: { include_logo: z.boolean().optional().describe("Default true") },
      annotations: reads,
    },
    tool(async (a: { include_logo?: boolean }) => {
      const users = await rpc.call<{ company_id?: [number, string] | false }[]>("res.users", "search_read", {
        domain: [["login", "=", creds.login]], fields: ["company_id"], limit: 1,
      });
      const companyId = users[0]?.company_id ? users[0].company_id[0] : undefined;
      const fields = ["name", "currency_id", "vat", "email", "phone", "website", "street", "city", "country_id"];
      if (a.include_logo !== false) fields.push("logo");
      const rows = await rpc.call<Record<string, unknown>[]>("res.company", "search_read", {
        domain: companyId ? [["id", "=", companyId]] : [], fields, limit: 1, order: "sequence, id",
      });
      const c = rows[0];
      if (!c) throw new OdooRpcError("No company is visible to this user.");
      const name = (v: unknown) => (Array.isArray(v) ? v[1] : null);
      return {
        id: c.id, name: c.name, currency: name(c.currency_id), vat: c.vat || null, email: c.email || null,
        phone: c.phone || null, website: c.website || null, street: c.street || null, city: c.city || null,
        country: name(c.country_id), logo_png_base64: typeof c.logo === "string" && c.logo ? c.logo : null,
      };
    }),
  );

  server.registerTool(
    "list_models",
    {
      description: "Business models installed in this Odoo (e.g. sale.order), optionally filtered by name.",
      inputSchema: { query: z.string().optional().describe('e.g. "invoice" or "account."') },
      annotations: reads,
    },
    tool(async (a: { query?: string }) => {
      const q = a.query?.trim();
      const domain: unknown[] = [["transient", "=", false]];
      if (q) domain.push("|", ["model", "ilike", q], ["name", "ilike", q]);
      const rows = await rpc.call<{ model: string; name: string }[]>("ir.model", "search_read", {
        domain, fields: ["model", "name"], order: "model", limit: 500,
      });
      const models = rows.filter((r) => MODEL.test(r.model) && !BLOCKED.some((re) => re.test(r.model)));
      return { count: models.length, models: models.map((r) => ({ model: r.model, description: r.name })) };
    }),
  );

  server.registerTool(
    "describe_model",
    {
      description: "The fields of an Odoo model: label, type, related model and choices.",
      inputSchema: { model: z.string() },
      annotations: reads,
    },
    tool(async (a: { model: string }) => {
      const m = model(a.model);
      const info = await rpc.call<Record<string, Record<string, unknown>>>(m, "fields_get", {
        attributes: ["string", "type", "relation", "selection", "required", "readonly", "help"],
      });
      return { model: m, fields: info };
    }),
  );

  server.registerTool(
    "search_records",
    {
      description: "Read records of an Odoo model matching a domain.",
      inputSchema: {
        model: z.string().describe("e.g. account.move, res.partner"),
        domain: domainSchema,
        fields: z.array(z.string()).optional().describe("Fields to return; keep this short"),
        limit: z.number().int().optional().describe(`At most ${MAX_ROWS}; default 50`),
        offset: z.number().int().optional(),
        order: z.string().optional().describe('e.g. "invoice_date desc"'),
      },
      annotations: reads,
    },
    tool(async (a: { model: string; domain?: unknown[]; fields?: string[]; limit?: number; offset?: number; order?: string }) => {
      const m = model(a.model);
      await guard.check(m, a.domain, a.fields, a.order);
      const rows = await rpc.call<unknown[]>(m, "search_read", {
        domain: a.domain ?? [], fields: a.fields?.length ? a.fields : ["display_name"],
        limit: Math.max(1, Math.min(MAX_ROWS, Math.floor(a.limit ?? 50))), offset: Math.max(0, a.offset ?? 0), order: a.order,
      });
      return { model: m, count: rows.length, records: rows };
    }),
  );

  server.registerTool(
    "read_records",
    {
      description: "Read specific records of an Odoo model by id.",
      inputSchema: { model: z.string(), ids: z.array(z.number().int().positive()).min(1).max(MAX_ROWS), fields: z.array(z.string()).optional() },
      annotations: reads,
    },
    tool(async (a: { model: string; ids: number[]; fields?: string[] }) => {
      const m = model(a.model);
      await guard.check(m, [], a.fields);
      const rows = await rpc.call<unknown[]>(m, "read", { fields: a.fields?.length ? a.fields : ["display_name"] }, a.ids);
      return { model: m, count: rows.length, records: rows };
    }),
  );

  server.registerTool(
    "count_records",
    {
      description: "Count records of an Odoo model matching a domain.",
      inputSchema: { model: z.string(), domain: domainSchema },
      annotations: reads,
    },
    tool(async (a: { model: string; domain?: unknown[] }) => {
      const m = model(a.model);
      await guard.check(m, a.domain);
      return { model: m, count: await rpc.call<number>(m, "search_count", { domain: a.domain ?? [] }) };
    }),
  );

  server.registerTool(
    "aggregate_records",
    {
      description: "Group records of an Odoo model and total them, like a pivot table.",
      inputSchema: {
        model: z.string(),
        group_by: z.array(z.string()).min(1).max(3).describe('e.g. ["invoice_date:month", "move_type"]'),
        measures: z.array(z.string()).max(10).optional().describe('e.g. ["amount_untaxed_signed:sum"]'),
        domain: domainSchema,
        order: z.string().optional(),
        limit: z.number().int().optional(),
      },
      annotations: reads,
    },
    tool(async (a: { model: string; group_by: string[]; measures?: string[]; domain?: unknown[]; order?: string; limit?: number }) => {
      const m = model(a.model);
      await guard.check(m, a.domain, [], a.order);
      if (!a.group_by.every((g) => GROUP.test(g))) throw new OdooRpcError("group_by takes field names, optionally with :day, :week, :month, :quarter or :year.");
      const measures = a.measures ?? [];
      if (!measures.every((x) => MEASURE.test(x))) throw new OdooRpcError("measures look like amount_total:sum (sum, avg, min, max, count, count_distinct).");
      const cap = limit(a.limit, 100);
      const rows = await group(rpc, m, a.domain ?? [], a.group_by, measures, a.order, cap + 1);
      return { model: m, group_by: a.group_by, count: Math.min(rows.length, cap), groups: rows.slice(0, cap), truncated: rows.length > cap };
    }),
  );

  // ── Changes (only the models and methods pages use) ──

  const writableList = Object.entries(WRITABLE).map(([m, ops]) => `${m} (${ops.join(", ")})`).join("; ");

  server.registerTool(
    "create_record",
    {
      description: `Create a record. Allowed: ${writableList}.`,
      inputSchema: { model: z.string(), values: z.record(z.string(), z.unknown()) },
      annotations: changes,
    },
    tool(async (a: { model: string; values: Record<string, unknown> }) => {
      const m = writable(a.model, "create");
      const id = await rpc.call<number>(m, "create", { vals_list: [values(a.values)] });
      return { model: m, id: Array.isArray(id) ? id[0] : id };
    }),
  );

  server.registerTool(
    "update_records",
    {
      description: `Change fields on records. Allowed: ${writableList}.`,
      inputSchema: { model: z.string(), ids: idsSchema, values: z.record(z.string(), z.unknown()) },
      annotations: changes,
    },
    tool(async (a: { model: string; ids: number[]; values: Record<string, unknown> }) => {
      const m = writable(a.model, "write");
      await rpc.call<boolean>(m, "write", { vals: values(a.values) }, a.ids);
      return { model: m, updated: a.ids };
    }),
  );

  server.registerTool(
    "delete_records",
    {
      description: `Delete records. Allowed: ${Object.entries(WRITABLE).filter(([, o]) => o.includes("unlink")).map(([m]) => m).join(", ")}.`,
      inputSchema: { model: z.string(), ids: idsSchema },
      annotations: deletes,
    },
    tool(async (a: { model: string; ids: number[] }) => {
      const m = writable(a.model, "unlink");
      await rpc.call<boolean>(m, "unlink", {}, a.ids);
      return { model: m, deleted: a.ids };
    }),
  );

  const actionList = Object.entries(ACTIONS)
    .flatMap(([m, methods]) => Object.entries(methods).map(([name, x]) => `${m}.${name}: ${x.description}`))
    .join("; ");

  server.registerTool(
    "run_action",
    {
      description: `Run a business action. Allowed: ${actionList}.`,
      inputSchema: { model: z.string(), method: z.string(), ids: z.array(z.number().int().positive()).max(MAX_RECORDS).optional() },
      annotations: changes,
    },
    tool(async (a: { model: string; method: string; ids?: number[] }) => {
      const spec = ACTIONS[a.model]?.[a.method];
      if (!spec) throw new OdooRpcError(`Unify Ops doesn't run ${a.model}.${a.method}.`);
      if (spec.ids && !a.ids?.length) throw new OdooRpcError(`${a.model}.${a.method} needs the record ids.`);
      const result = await rpc.call<unknown>(a.model, a.method, {}, spec.ids ? a.ids : undefined);
      return { model: a.model, method: a.method, ids: a.ids ?? [], result: result ?? null };
    }),
  );

  server.registerTool(
    "write_off_lines",
    {
      description:
        "Write off what is left open on some journal items: posts one balanced entry (Miscellaneous journal) " +
        "moving their open amount to a write-off account, then reconciles it with them. The lines must be posted, " +
        "not yet reconciled, on the same reconcilable account and for the same partner.",
      inputSchema: {
        line_ids: z.array(z.number().int().positive()).min(1).max(50),
        writeoff_account_id: z.number().int().positive(),
        date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe("YYYY-MM-DD; default today"),
        label: z.string().max(200).optional(),
      },
      annotations: changes,
    },
    tool(async (a: { line_ids: number[]; writeoff_account_id: number; date?: string; label?: string }) => {
      const ids = [...new Set(a.line_ids)];
      const lines = await rpc.call<Record<string, unknown>[]>("account.move.line", "read", {
        fields: ["id", "account_id", "partner_id", "parent_state", "reconciled", "amount_residual", "company_id", "move_name"],
      }, ids);
      if (lines.length !== ids.length) throw new OdooRpcError("Some of those journal items don't exist.");
      const one = <T>(pick: (l: Record<string, unknown>) => T, what: string): T => {
        const vals = [...new Set(lines.map((l) => JSON.stringify(pick(l))))];
        if (vals.length !== 1) throw new OdooRpcError(`The lines must all have the same ${what}.`);
        return pick(lines[0]!);
      };
      const m2o = (v: unknown) => (Array.isArray(v) ? (v[0] as number) : null);
      const account = one((l) => m2o(l.account_id), "account");
      const partner = one((l) => m2o(l.partner_id), "partner");
      const company = one((l) => m2o(l.company_id), "company");
      if (account === null) throw new OdooRpcError("The lines have no account.");
      for (const l of lines) {
        if (l.parent_state !== "posted") throw new OdooRpcError(`${String(l.move_name)} isn't posted.`);
        if (l.reconciled) throw new OdooRpcError(`${String(l.move_name)} is already fully reconciled.`);
      }
      const [acc] = await rpc.call<Record<string, unknown>[]>("account.account", "read", { fields: ["reconcile"] }, [account]);
      if (!acc?.reconcile) throw new OdooRpcError("The lines' account can't be reconciled.");
      const [wo] = await rpc.call<Record<string, unknown>[]>("account.account", "read", { fields: ["id", "display_name", "reconcile"] }, [a.writeoff_account_id]);
      if (!wo) throw new OdooRpcError(`Write-off account #${a.writeoff_account_id} not found.`);
      if (a.writeoff_account_id === account) throw new OdooRpcError("The write-off account must differ from the lines' account.");
      const open = Math.round(lines.reduce((s, l) => s + Number(l.amount_residual ?? 0), 0) * 100) / 100;
      if (open === 0) throw new OdooRpcError("Nothing is left open on those lines.");
      // Miscellaneous Operations (MISC), not whichever general journal sorts first (often Tax Adjustments).
      const general = await rpc.call<{ id: number; code: string; name: string }[]>("account.journal", "search_read", {
        domain: [["type", "=", "general"], ...(company !== null ? [["company_id", "=", company]] : [])], fields: ["id", "code", "name"], order: "sequence, id",
      });
      const journals = [
        general.find((j) => j.code === "MISC") ?? general.find((j) => /miscellaneous/i.test(String(j.name))),
      ].filter((j): j is { id: number; code: string; name: string } => !!j);
      if (!journals[0]) throw new OdooRpcError("No Miscellaneous Operations journal found.");
      const label = a.label?.trim() || `Write-off ${lines.map((l) => String(l.move_name)).join(", ")}`;
      const amt = Math.abs(open);
      // Open debit (e.g. an overpaid vendor) is cleared with a credit on the same account, and the reverse.
      const clear = { account_id: account, partner_id: partner || false, name: label, debit: open < 0 ? amt : 0, credit: open > 0 ? amt : 0 };
      const expense = { account_id: a.writeoff_account_id, partner_id: partner || false, name: label, debit: open > 0 ? amt : 0, credit: open < 0 ? amt : 0 };
      const created = await rpc.call<number | number[]>("account.move", "create", {
        vals_list: [{ move_type: "entry", journal_id: journals[0].id, date: a.date, ref: label, line_ids: [[0, 0, clear], [0, 0, expense]] }],
      });
      const moveId = Array.isArray(created) ? created[0]! : created;
      await rpc.call("account.move", "action_post", {}, [moveId]);
      const mine = await rpc.call<{ id: number }[]>("account.move.line", "search_read", {
        domain: [["move_id", "=", moveId], ["account_id", "=", account]], fields: ["id"], limit: 1,
      });
      await rpc.call("account.move.line", "reconcile", {}, [mine[0]!.id, ...ids]);
      const [move] = await rpc.call<Record<string, unknown>[]>("account.move", "read", { fields: ["name", "state"] }, [moveId]);
      const after = await rpc.call<Record<string, unknown>[]>("account.move.line", "read", { fields: ["amount_residual"] }, ids);
      return {
        move_id: moveId, move_name: move?.name, state: move?.state, amount: amt, writeoff_account: wo.display_name,
        remaining_open: Math.round(after.reduce((s, l) => s + Number(l.amount_residual ?? 0), 0) * 100) / 100,
      };
    }),
  );

  /** Creates binary attachments for one outgoing email; ir.attachment is otherwise unreachable. */
  async function attach(files: { name: string; content_base64: string; res_model?: string; res_id?: number }[] = []) {
    const ids: number[] = [];
    for (const f of files) {
      if (f.res_model) model(f.res_model);
      const id = await rpc.call<number | number[]>("ir.attachment", "create", {
        vals_list: [{ name: f.name, datas: f.content_base64, type: "binary", res_model: f.res_model, res_id: f.res_id }],
      });
      ids.push(Array.isArray(id) ? id[0]! : id);
    }
    return ids;
  }

  const attachmentsSchema = z
    .array(z.object({ name: z.string(), content_base64: z.string(), res_model: z.string().optional(), res_id: z.number().int().optional() }))
    .max(10)
    .optional();

  server.registerTool(
    "send_template_email",
    {
      description:
        "Send an email from one of Odoo's email templates: Odoo fills the template for the given record, then it goes to the given To and CC with optional attachments (e.g. a statement PDF).",
      inputSchema: {
        template_id: z.number().int().positive(),
        res_id: z.number().int().positive().describe("The record the template is filled for, e.g. the partner"),
        email_to: z.string().min(3).optional().describe("Overrides the template's recipients; comma-separated"),
        email_cc: z.string().optional(),
        attachments: attachmentsSchema,
      },
      annotations: changes,
    },
    tool(async (a: { template_id: number; res_id: number; email_to?: string; email_cc?: string; attachments?: Parameters<typeof attach>[0] }) => {
      const [tpl] = await rpc.call<{ id: number; model: string }[]>("mail.template", "read", { fields: ["model"] }, [a.template_id]);
      if (!tpl) throw new OdooRpcError(`Email template ${a.template_id} doesn't exist.`);
      model(tpl.model);
      const attachmentIds = await attach(a.attachments);
      const email_values: Record<string, unknown> = {};
      if (a.email_to) {
        email_values.email_to = a.email_to;
        email_values.recipient_ids = []; // the given To replaces the template's partner recipients
      }
      if (a.email_cc !== undefined) email_values.email_cc = a.email_cc;
      if (attachmentIds.length) email_values.attachment_ids = attachmentIds;
      const mailId = await rpc.call<number>("mail.template", "send_mail", { res_id: a.res_id, force_send: true, email_values }, [a.template_id]);
      return { mail_id: mailId, template_id: a.template_id, template_model: tpl.model, attachment_ids: attachmentIds };
    }),
  );

  server.registerTool(
    "send_email",
    {
      description:
        "Send an email through Odoo's outgoing mail server, optionally with attachments (e.g. a statement PDF). " +
        "With scheduled_at, Odoo's mail queue sends it at that time instead of now.",
      inputSchema: {
        subject: z.string().min(1),
        body_html: z.string(),
        email_to: z.string().min(3),
        email_cc: z.string().optional(),
        partner_id: z.number().int().positive().optional(),
        attachments: z
          .array(z.object({ name: z.string(), content_base64: z.string(), res_model: z.string().optional(), res_id: z.number().int().optional() }))
          .max(10)
          .optional(),
        /** Attachments already uploaded with upload_attachments, shared by many emails. */
        attachment_ids: z.array(z.number().int().positive()).max(10).optional(),
        /** The record the email belongs to, so it shows in that record's chatter. */
        model: z.string().optional(),
        res_id: z.number().int().positive().optional(),
        /** ISO 8601 time with a zone, in the future: left in Odoo's queue until then. */
        scheduled_at: z.string().optional(),
      },
      annotations: changes,
    },
    tool(async (a: {
      subject: string; body_html: string; email_to: string; email_cc?: string; partner_id?: number;
      attachments?: { name: string; content_base64: string; res_model?: string; res_id?: number }[];
      attachment_ids?: number[]; model?: string; res_id?: number; scheduled_at?: string;
    }) => {
      const scheduled = a.scheduled_at ? odooDatetime(a.scheduled_at) : null;
      if (a.model) model(a.model);
      const attachmentIds = [...(a.attachment_ids ?? []), ...(await attach(a.attachments))];
      const vals: Record<string, unknown> = { subject: a.subject, body_html: a.body_html, email_to: a.email_to, auto_delete: false };
      if (a.email_cc) vals.email_cc = a.email_cc;
      if (attachmentIds.length) vals.attachment_ids = [[6, 0, attachmentIds]];
      if (a.partner_id) vals.recipient_ids = [[4, a.partner_id]];
      if (a.model && a.res_id) Object.assign(vals, { model: a.model, res_id: a.res_id });
      if (scheduled) vals.scheduled_date = scheduled;
      const created = await rpc.call<number | number[]>("mail.mail", "create", { vals_list: [vals] });
      const mailId = Array.isArray(created) ? created[0]! : created;
      // A scheduled email stays queued; Odoo's mail queue sends it once its time has come.
      if (scheduled) return { mail_id: mailId, attachment_ids: attachmentIds, scheduled_date: scheduled, state: "outgoing" };
      await rpc.call("mail.mail", "send", {}, [mailId]);
      // send() doesn't raise when the mail server refuses: Odoo marks the email "exception" instead.
      const [after] = await rpc
        .call<{ state?: string; failure_reason?: string | false }[]>("mail.mail", "search_read", { domain: [["id", "=", mailId]], fields: ["state", "failure_reason"] })
        .catch(() => []);
      return {
        mail_id: mailId,
        attachment_ids: attachmentIds,
        // Gone after sending means Odoo sent it and deleted it; unreadable, assume sent as before.
        state: after?.state ?? "sent",
        failure_reason: after?.failure_reason || null,
      };
    }),
  );

  server.registerTool(
    "upload_attachments",
    {
      description: "Upload files to Odoo once, to attach to several emails with send_email's attachment_ids.",
      inputSchema: {
        files: z.array(z.object({ name: z.string().min(1), content_base64: z.string().min(1), mimetype: z.string().optional() })).min(1).max(10),
      },
      annotations: changes,
    },
    tool(async (a: { files: { name: string; content_base64: string; mimetype?: string }[] }) => {
      const ids: number[] = [];
      for (const f of a.files) {
        const vals: Record<string, unknown> = { name: f.name, datas: f.content_base64, type: "binary" };
        if (f.mimetype) vals.mimetype = f.mimetype;
        const id = await rpc.call<number | number[]>("ir.attachment", "create", { vals_list: [vals] });
        ids.push(Array.isArray(id) ? id[0]! : id);
      }
      return { attachment_ids: ids };
    }),
  );

  return server;
}

/** An ISO 8601 time with a zone → Odoo's UTC "YYYY-MM-DD HH:MM:SS"; it must be in the future. */
export function odooDatetime(iso: string, now = Date.now()): string {
  if (!/(Z|[+-]\d{2}:?\d{2})$/i.test(iso.trim())) throw new OdooRpcError("Give the scheduled time with its time zone.");
  const t = Date.parse(iso);
  if (Number.isNaN(t)) throw new OdooRpcError("The scheduled time isn't a valid date and time.");
  if (t <= now) throw new OdooRpcError("The scheduled time has already passed.");
  return new Date(t).toISOString().slice(0, 19).replace("T", " ");
}

/** "acme.odoo.com", "https://acme.odoo.com/odoo/action-1" → "https://acme.odoo.com". */
export function normalizeOdooUrl(input: string): string {
  const raw = input.trim();
  if (!raw) throw new OdooRpcError("Enter your Odoo URL.");
  let url: URL;
  try {
    url = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
  } catch {
    throw new OdooRpcError("Enter your Odoo URL, e.g. https://acme.odoo.com");
  }
  if (!url.hostname.includes(".") && url.hostname !== "localhost") throw new OdooRpcError("Enter your Odoo URL, e.g. https://acme.odoo.com");
  return url.origin;
}

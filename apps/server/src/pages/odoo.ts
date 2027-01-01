import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { McpClientManager } from "@unify-ops/mcp-core";
import type { TempStore } from "../cache.ts";
import { OdooToolError, callOdoo } from "../odoo.ts";
import type { SourcesHandle } from "../sources.ts";
import { refreshSourceOf } from "../daily-refresh.ts";

/**
 * Foundation for the pages ported from the Odoo Ops Suite backend onto the
 * built-in Odoo MCP server. Each page module registers the same /api/v1 routes
 * the UI already calls; these take precedence over the legacy pass-through.
 *
 * Page code talks to Odoo only through `OdooPage` (MCP tool calls), so tests can
 * swap in a fake.
 */

export type Domain = unknown[];
export type Rec = Record<string, unknown> & { id: number };

export interface SearchOptions {
  fields?: string[];
  limit?: number;
  offset?: number;
  order?: string;
}

/** Odoo, as page code sees it. Every method is one or more MCP tool calls. */
export interface OdooPage {
  search<T extends Rec = Rec>(model: string, domain: Domain, opts?: SearchOptions): Promise<T[]>;
  /** Like search, but pages through every match (2,000 per call). Use for reports over large sets. */
  searchAll<T extends Rec = Rec>(model: string, domain: Domain, opts?: Omit<SearchOptions, "limit" | "offset">): Promise<T[]>;
  read<T extends Rec = Rec>(model: string, ids: number[], fields?: string[]): Promise<T[]>;
  count(model: string, domain: Domain): Promise<number>;
  group(model: string, groupBy: string[], measures: string[], domain: Domain, opts?: { order?: string; limit?: number }): Promise<Record<string, unknown>[]>;
  fields(model: string): Promise<Record<string, Record<string, unknown>>>;
  company(opts?: { includeLogo?: boolean }): Promise<{ id: number; name: string; currency: string | null; logo_png_base64: string | null; [k: string]: unknown }>;
  create(model: string, values: Record<string, unknown>): Promise<number>;
  update(model: string, ids: number[], values: Record<string, unknown>): Promise<void>;
  remove(model: string, ids: number[]): Promise<void>;
  action(model: string, method: string, ids?: number[]): Promise<unknown>;
  sendEmail(mail: {
    subject: string;
    body_html: string;
    email_to: string;
    email_cc?: string;
    partner_id?: number;
    attachments?: { name: string; content_base64: string; res_model?: string; res_id?: number }[];
    /** Already uploaded with uploadAttachments. */
    attachment_ids?: number[];
    /** The record it belongs to (shows in its chatter). */
    model?: string;
    res_id?: number;
    /** ISO 8601 with a zone: Odoo's mail queue sends it then instead of now. */
    scheduled_at?: string;
  }): Promise<SentEmail>;
  /** Writes off what's left open on journal items: posts a balanced entry and reconciles it with them. */
  writeOff(req: { line_ids: number[]; writeoff_account_id: number; date?: string; label?: string }): Promise<WriteOffResult>;
  /** Uploads files once, to share between emails (sendEmail's attachment_ids). */
  uploadAttachments(files: { name: string; content_base64: string; mimetype?: string }[]): Promise<number[]>;
  /** The connected Odoo's version and signed-in user. */
  serverInfo(): Promise<{ version: number; server_version: string; uid: number; database: string }>;
  /** Sends one of Odoo's email templates, filled by Odoo for `res_id`, to the given To/CC. */
  sendTemplate(mail: {
    template_id: number;
    res_id: number;
    email_to?: string;
    email_cc?: string;
    attachments?: { name: string; content_base64: string; res_model?: string; res_id?: number }[];
  }): Promise<{ mail_id: number; template_id: number; template_model: string; attachment_ids: number[] }>;
}

export interface WriteOffResult {
  move_id: number;
  move_name: string;
  state: string;
  amount: number;
  writeoff_account: string;
  remaining_open: number;
}

/** What sendEmail did. `state` is Odoo's mail.mail state after the send: outgoing (queued or
 * scheduled), sent, or exception (the mail server refused it; see failure_reason). */
export interface SentEmail {
  mail_id: number;
  attachment_ids: number[];
  scheduled_date?: string | null;
  state?: string;
  failure_reason?: string | null;
}

const PAGE = 2000;

/** OdooPage over the built-in Odoo MCP server of one data source. */
export class McpOdooPage implements OdooPage {
  private readonly manager: McpClientManager;
  private readonly serverId: string;
  constructor(manager: McpClientManager, serverId: string) {
    this.manager = manager;
    this.serverId = serverId;
  }
  private call<T>(tool: string, args: Record<string, unknown>) {
    return callOdoo<T>(this.manager, this.serverId, tool, args);
  }
  async search<T extends Rec = Rec>(model: string, domain: Domain, opts: SearchOptions = {}): Promise<T[]> {
    const r = await this.call<{ records: T[] }>("search_records", { model, domain, ...opts, limit: opts.limit ?? PAGE });
    return r.records;
  }
  async searchAll<T extends Rec = Rec>(model: string, domain: Domain, opts: Omit<SearchOptions, "limit" | "offset"> = {}): Promise<T[]> {
    const out: T[] = [];
    for (let offset = 0; ; offset += PAGE) {
      const page = await this.search<T>(model, domain, { ...opts, limit: PAGE, offset, order: opts.order ?? "id" });
      out.push(...page);
      if (page.length < PAGE) return out;
    }
  }
  async read<T extends Rec = Rec>(model: string, ids: number[], fields?: string[]): Promise<T[]> {
    if (!ids.length) return [];
    const out: T[] = [];
    for (let i = 0; i < ids.length; i += PAGE) {
      const r = await this.call<{ records: T[] }>("read_records", { model, ids: ids.slice(i, i + PAGE), fields });
      out.push(...r.records);
    }
    return out;
  }
  async count(model: string, domain: Domain) {
    return (await this.call<{ count: number }>("count_records", { model, domain })).count;
  }
  async group(model: string, groupBy: string[], measures: string[], domain: Domain, opts: { order?: string; limit?: number } = {}) {
    return (await this.call<{ groups: Record<string, unknown>[] }>("aggregate_records", { model, group_by: groupBy, measures, domain, ...opts })).groups;
  }
  async fields(model: string) {
    return (await this.call<{ fields: Record<string, Record<string, unknown>> }>("describe_model", { model })).fields;
  }
  company(opts: { includeLogo?: boolean } = {}) {
    return this.call<{ id: number; name: string; currency: string | null; logo_png_base64: string | null }>("company_profile", {
      include_logo: opts.includeLogo ?? false,
    });
  }
  async create(model: string, values: Record<string, unknown>) {
    return (await this.call<{ id: number }>("create_record", { model, values })).id;
  }
  async update(model: string, ids: number[], values: Record<string, unknown>) {
    if (ids.length) await this.call("update_records", { model, ids, values });
  }
  async remove(model: string, ids: number[]) {
    if (ids.length) await this.call("delete_records", { model, ids });
  }
  async action(model: string, method: string, ids?: number[]) {
    return (await this.call<{ result: unknown }>("run_action", { model, method, ids })).result;
  }
  sendEmail(mail: Parameters<OdooPage["sendEmail"]>[0]) {
    return this.call<SentEmail>("send_email", mail);
  }
  writeOff(req: Parameters<OdooPage["writeOff"]>[0]) {
    return this.call<WriteOffResult>("write_off_lines", req);
  }
  async uploadAttachments(files: { name: string; content_base64: string; mimetype?: string }[]) {
    return (await this.call<{ attachment_ids: number[] }>("upload_attachments", { files })).attachment_ids;
  }
  serverInfo() {
    return this.call<{ version: number; server_version: string; uid: number; database: string }>("server_info", {});
  }
  sendTemplate(mail: Parameters<OdooPage["sendTemplate"]>[0]) {
    return this.call<{ mail_id: number; template_id: number; template_model: string; attachment_ids: number[] }>("send_template_email", mail);
  }
}

/** Everything a page module gets. */
export interface PageDeps {
  /** The Odoo of the source in use; replies 409 (and returns null) when there's none. */
  odoo(req: FastifyRequest, reply: FastifyReply): OdooPage | null;
  /** The id of the source in use (for scoping local data such as skip lists). */
  sourceId(): string | null;
  /**
   * Serves the stored copy of a GET result, or fetches it live when there is none or
   * the request has refresh=true / force_refresh=true. Adds `x-unify-cache` headers.
   */
  cached<T>(req: FastifyRequest, reply: FastifyReply, key: string, fetchLive: () => Promise<T>): Promise<T>;
  /** Call after any change made in Odoo: every stored page copy for the source is dropped. */
  invalidate(): Promise<void>;
  /** Where page modules may keep local files (one JSON file per concern). */
  dataDir: string;
}

export { PAGES_SCOPE } from "../cache.ts";
import { PAGES_SCOPE } from "../cache.ts";

export function wantsRefresh(req: FastifyRequest): boolean {
  const q = req.query as Record<string, unknown> | undefined;
  return ["refresh", "force_refresh"].some((k) => ["true", "1"].includes(String(q?.[k] ?? "").toLowerCase()));
}

export function makePageDeps(opts: {
  manager: McpClientManager;
  sources: SourcesHandle;
  store: TempStore;
  dataDir: string;
  /** Tests inject a fake Odoo here. */
  odoo?: (serverId: string) => OdooPage;
}): PageDeps {
  const pageFor = opts.odoo ?? ((serverId: string) => new McpOdooPage(opts.manager, serverId));
  return {
    dataDir: opts.dataDir,
    sourceId: () => opts.sources.activeOdoo()?.id ?? null,
    odoo(_req, reply) {
      const s = opts.sources.activeOdoo();
      if (!s) {
        void reply.code(409).send({ detail: "Connect an Odoo data source to use this page." });
        return null;
      }
      return pageFor(s.serverId);
    },
    async cached(req, reply, key, fetchLive) {
      const s = opts.sources.activeOdoo();
      // Wrapped, because the store spreads results and responses may be arrays.
      const r = await opts.store.read(PAGES_SCOPE(s?.id ?? "none"), key, wantsRefresh(req), async () => ({ value: await fetchLive() }), refreshSourceOf(req));
      void reply
        .header("x-unify-cache", r.cache_meta.cached ? "stored" : "live")
        .header("x-unify-fetched-at", r.cache_meta.fetched_at)
        .header("x-unify-fetched-by", r.cache_meta.source);
      return r.value;
    },
    async invalidate() {
      await opts.store.clearPages(opts.sources.activeOdoo()?.id ?? null);
    },
  };
}

/** Turns Odoo tool errors into 502s with Odoo's message; everything else is rethrown. */
export function odooError(reply: FastifyReply, err: unknown) {
  if (err instanceof OdooToolError) return reply.code(502).send({ detail: err.message });
  throw err;
}

export type PageModule = (app: FastifyInstance, deps: PageDeps) => void | Promise<void>;

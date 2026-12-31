import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import type { FastifyBaseLogger, FastifyInstance } from "fastify";
import { OdooToolError } from "../odoo.ts";
import { RoleStore, clientEntries, filterByRole, withRoles, type ClientKind, type Role } from "./clients.ts";
import type { OdooPage, PageDeps, Rec } from "./odoo.ts";
import { odooError } from "./odoo.ts";
import { parseEmails } from "./soa.ts";

/**
 * Email every client and/or vendor company: one email per company (To = the company's
 * address, CC = its contact people), with a custom subject, body and attachments. Sent now
 * or scheduled: a scheduled email waits in Odoo's own mail queue, so it goes out at its time
 * even if Unify Ops isn't running. Each email is linked to its company, so it shows in the
 * company's chatter in Odoo. Every send is kept as a campaign with a result per company.
 */

export interface RecipientContact {
  id: number;
  name: string;
  email: string;
  function: string;
}

export interface RecipientCompany {
  id: number;
  name: string;
  role: Role;
  /** The company's own addresses (Odoo's email field may hold several). */
  emails: string[];
  contacts: RecipientContact[];
}

export type ResultStatus = "pending" | "sent" | "scheduled" | "queued" | "failed" | "cancelled";

export interface CampaignResult {
  partner_id: number;
  name: string;
  to: string[];
  cc: string[];
  status: ResultStatus;
  mail_id?: number;
  error?: string;
  /** "sent" was read back from Odoo. Sends before this field existed only asked Odoo to send, and
   * Odoo doesn't report a refused send then, so those are checked once against Odoo. */
  checked?: boolean;
}

export interface Campaign {
  id: string;
  created_at: string;
  /** ISO time it is scheduled for, or null when sent at once. */
  scheduled_at: string | null;
  subject: string;
  attachment_names: string[];
  total: number;
  /** sending: still creating the emails; done: all created; cancelled: a scheduled send called off. */
  state: "sending" | "done" | "cancelled";
  results: CampaignResult[];
}

const MAX_RECIPIENTS = 1000;
const MAX_ATTACHMENTS = 10;
const MAX_FILE_BYTES = 10 * 1024 * 1024;
const MAX_TOTAL_BYTES = 20 * 1024 * 1024;
const KEEP_CAMPAIGNS = 50;
const MAX_SCHEDULE_AHEAD_MS = 366 * 24 * 3600 * 1000;
/** Base64 grows files by a third; leave room for the rest of the request. */
export const BULK_EMAIL_BODY_LIMIT = Math.ceil((MAX_TOTAL_BYTES * 4) / 3) + 2 * 1024 * 1024;

const EMAIL = /^[^\s@<>(),;:"[\]]+@[^\s@<>(),;:"[\]]+\.[^\s@<>(),;:"[\]]+$/;
const text = (v: unknown) => (typeof v === "string" ? v.trim() : "");

const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** {company} in the subject or body becomes the company's name. */
export function personalize(template: string, companyName: string): string {
  return template.replace(/\{company\}/gi, companyName);
}

const WRAP_OPEN = '<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5;color:#1f2937;">';

/** Plain text as typed → simple HTML: blank lines start paragraphs, single line breaks stay. */
function textToHtml(body: string): string {
  return body
    .replace(/\r\n?/g, "\n")
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => `<p>${escapeHtml(p).replace(/\n/g, "<br/>")}</p>`)
    .join("");
}

/** Plain text as typed → the email's HTML, with the company's name in. */
export function bodyHtml(body: string, companyName: string): string {
  return `${WRAP_OPEN}${textToHtml(personalize(body, companyName))}</div>`;
}

/** Formatting the message editor makes; with links, everything an email here may carry. */
const SIMPLE_TAG = /^<(\/?)(p|div|br|strong|b|em|i|u|s|ul|ol|li|blockquote)\s*\/?>$/i;
const LINK_OPEN = /^<a\s+href="((?:https?:\/\/|mailto:)[^"<>\s]+)"\s*>$/i;

/**
 * Keeps only the formatting above. Tags are rebuilt from the allowlist (no attributes but a
 * link's https/mailto href); anything else, tag or not, is shown as text. Entities in text are
 * kept, stray < and > are escaped. Unclosed tags are closed at the end.
 */
export function sanitizeEmailHtml(html: string): string {
  const out: string[] = [];
  const open: string[] = [];
  for (const token of html.split(/(<[^<>]*>)/)) {
    if (!token) continue;
    if (!token.startsWith("<")) {
      out.push(token.replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/&(?!#?[a-z0-9]+;)/gi, "&amp;"));
      continue;
    }
    const simple = SIMPLE_TAG.exec(token);
    const link = LINK_OPEN.exec(token);
    if (simple) {
      const closing = simple[1] === "/";
      const tag = simple[2]!.toLowerCase();
      if (tag === "br") out.push("<br/>");
      else if (!closing) {
        out.push(`<${tag}>`);
        open.push(tag);
      } else if (open.includes(tag)) {
        // Close anything left open inside it first, so the result always nests.
        while (open.length) {
          const t = open.pop()!;
          out.push(`</${t}>`);
          if (t === tag) break;
        }
      }
    } else if (link) {
      out.push(`<a href="${link[1]!.replace(/&(?!amp;)/g, "&amp;")}" target="_blank" rel="noopener">`);
      open.push("a");
    } else if (/^<\/a\s*>$/i.test(token)) {
      if (open.includes("a")) {
        while (open.length) {
          const t = open.pop()!;
          out.push(`</${t}>`);
          if (t === "a") break;
        }
      }
    } else {
      out.push(escapeHtml(token));
    }
  }
  while (open.length) out.push(`</${open.pop()}>`);
  return out.join("");
}

/** Whether formatted HTML has any words in it (not just empty lines and spaces). */
export function htmlHasText(html: string): boolean {
  return html.replace(/<[^>]*>/g, "").replace(/&nbsp;|&#160;|\s/gi, "").length > 0;
}

/** The checked message HTML → the email's HTML, with the company's name (escaped) in. */
export function messageHtml(html: string, companyName: string): string {
  return `${WRAP_OPEN}${html.replace(/\{company\}/gi, () => escapeHtml(companyName))}</div>`;
}

/** Odoo's mail.mail state → what the campaign shows. */
export function statusFromMail(state: unknown, scheduledAt: string | null, now = Date.now()): ResultStatus {
  switch (state) {
    case "sent":
    case "received":
      return "sent";
    case "exception":
      return "failed";
    case "cancel":
      return "cancelled";
    default:
      // outgoing: waiting for its time, or (time passed) for Odoo's mail queue to pick it up.
      return scheduledAt && Date.parse(scheduledAt) > now ? "scheduled" : "queued";
  }
}

/** Every client/vendor company with its addresses and the contact people under it. */
export async function recipientCompanies(odoo: OdooPage, entries: { id: number; name: string; role: Role; email: string }[]): Promise<RecipientCompany[]> {
  const ids = entries.map((e) => e.id);
  const people: Rec[] = ids.length
    ? await odoo.searchAll("res.partner", [["parent_id", "in", ids], ["is_company", "=", false], ["email", "!=", false]], {
        fields: ["name", "email", "parent_id", "function"],
        order: "name, id",
      })
    : [];
  const byCompany = new Map<number, RecipientContact[]>();
  for (const p of people) {
    const parent = Array.isArray(p.parent_id) ? Number(p.parent_id[0]) : 0;
    for (const email of parseEmails(p.email)) {
      const list = byCompany.get(parent) ?? [];
      list.push({ id: p.id, name: text(p.name), email, function: text(p.function) });
      byCompany.set(parent, list);
    }
  }
  return entries.map((e) => ({ id: e.id, name: e.name, role: e.role, emails: parseEmails(e.email), contacts: byCompany.get(e.id) ?? [] }));
}

/** Campaigns per source, newest first, in <dataDir>/bulk-email/<source>/campaigns.json. */
class CampaignStore {
  private readonly file: string;
  private queue: Promise<unknown> = Promise.resolve();
  constructor(dataDir: string, sourceId: string) {
    this.file = path.join(dataDir, "bulk-email", sourceId.replace(/[^\w.-]/g, "_"), "campaigns.json");
  }
  async list(): Promise<Campaign[]> {
    try {
      return JSON.parse(await readFile(this.file, "utf8")) as Campaign[];
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw err;
    }
  }
  /** Inserts or replaces one campaign; writes are serialized and atomic. */
  save(c: Campaign): Promise<void> {
    const run = this.queue.then(async () => {
      const all = (await this.list()).filter((x) => x.id !== c.id);
      all.unshift(c);
      all.sort((a, b) => b.created_at.localeCompare(a.created_at));
      await mkdir(path.dirname(this.file), { recursive: true });
      const tmp = `${this.file}.${randomUUID()}.tmp`;
      await writeFile(tmp, JSON.stringify(all.slice(0, KEEP_CAMPAIGNS), null, 2), { mode: 0o600 });
      await rename(tmp, this.file);
    });
    this.queue = run.catch(() => undefined);
    return run;
  }
}

class BadRequest extends Error {}

interface SendBody {
  subject?: unknown;
  /** Plain text (blank lines start paragraphs). */
  body?: unknown;
  /** Formatted message from the editor; only simple formatting is kept. Used instead of body. */
  body_html?: unknown;
  attachments?: unknown;
  recipients?: unknown;
  confirm_count?: unknown;
  scheduled_at?: unknown;
}

interface ValidSend {
  subject: string;
  /** The message as checked HTML, before {company} is filled in. */
  html: string;
  attachments: { name: string; content_base64: string; mimetype?: string }[];
  recipients: { partner_id: number; to: string[]; cc: string[] }[];
  scheduled_at: string | null;
}

function emails(v: unknown, what: string): string[] {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v)) throw new BadRequest(`${what} must be a list of email addresses.`);
  const out = parseEmails(v.map((x) => String(x)));
  for (const e of out) if (!EMAIL.test(e)) throw new BadRequest(`"${e}" isn't a valid email address.`);
  return out;
}

export function validateSend(b: SendBody, now = Date.now()): ValidSend {
  const subject = text(b.subject);
  if (!subject) throw new BadRequest("Enter a subject.");
  if (subject.length > 250) throw new BadRequest("Keep the subject under 250 characters.");
  const raw = typeof b.body_html === "string" ? b.body_html : typeof b.body === "string" ? b.body : "";
  if (raw.length > 200_000) throw new BadRequest("The message is too long.");
  const html = typeof b.body_html === "string" ? sanitizeEmailHtml(b.body_html) : textToHtml(raw);
  if (!htmlHasText(html)) throw new BadRequest("Write the email's message.");

  if (!Array.isArray(b.recipients) || !b.recipients.length) throw new BadRequest("Choose at least one company to email.");
  if (b.recipients.length > MAX_RECIPIENTS) throw new BadRequest(`Send to at most ${MAX_RECIPIENTS} companies at a time.`);
  const seen = new Set<number>();
  const recipients = b.recipients.map((r: unknown) => {
    const o = (r ?? {}) as Record<string, unknown>;
    const id = Number(o.partner_id);
    if (!Number.isInteger(id) || id <= 0) throw new BadRequest("Each recipient needs its company's id.");
    if (seen.has(id)) throw new BadRequest("A company is listed twice.");
    seen.add(id);
    const to = emails(o.to, "To");
    if (!to.length) throw new BadRequest("Each company needs at least one address to send to.");
    const toSet = new Set(to.map((e) => e.toLowerCase()));
    const cc = emails(o.cc, "CC").filter((e) => !toSet.has(e.toLowerCase()));
    return { partner_id: id, to, cc };
  });
  if (Number(b.confirm_count) !== recipients.length) {
    throw new BadRequest(`To confirm, type the number of companies this goes to (${recipients.length}).`);
  }

  const files = b.attachments ?? [];
  if (!Array.isArray(files)) throw new BadRequest("attachments must be a list.");
  if (files.length > MAX_ATTACHMENTS) throw new BadRequest(`Attach at most ${MAX_ATTACHMENTS} files.`);
  let total = 0;
  const attachments = files.map((f: unknown) => {
    const o = (f ?? {}) as Record<string, unknown>;
    const name = text(o.name).replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_").slice(0, 200);
    const data = typeof o.content_base64 === "string" ? o.content_base64.replace(/\s+/g, "") : "";
    if (!name || !data || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) throw new BadRequest("Each attachment needs a name and its file content.");
    const bytes = Math.floor((data.length * 3) / 4) - (data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0);
    if (bytes > MAX_FILE_BYTES) throw new BadRequest(`"${name}" is larger than 10 MB.`);
    total += bytes;
    const mimetype = text(o.mimetype);
    return { name, content_base64: data, ...(mimetype && /^[\w.+-]+\/[\w.+-]+$/.test(mimetype) ? { mimetype } : {}) };
  });
  if (total > MAX_TOTAL_BYTES) throw new BadRequest("Attachments add up to more than 20 MB.");

  let scheduled_at: string | null = null;
  if (b.scheduled_at !== undefined && b.scheduled_at !== null && b.scheduled_at !== "") {
    const raw = text(b.scheduled_at);
    if (!/(Z|[+-]\d{2}:?\d{2})$/i.test(raw) || Number.isNaN(Date.parse(raw))) throw new BadRequest("The scheduled time isn't a valid date and time.");
    const t = Date.parse(raw);
    if (t <= now + 60_000) throw new BadRequest("Schedule it at least a minute from now, or send it now.");
    if (t > now + MAX_SCHEDULE_AHEAD_MS) throw new BadRequest("Schedule it within the next year.");
    scheduled_at = new Date(t).toISOString();
  }
  return { subject, html, attachments, recipients, scheduled_at };
}

/** Creates one email per company, in order, recording each result as it goes. */
async function runCampaign(odoo: OdooPage, store: CampaignStore, c: Campaign, send: ValidSend, attachmentIds: number[], log: FastifyBaseLogger, invalidate: () => Promise<void>) {
  for (const r of c.results) {
    try {
      const sent = await odoo.sendEmail({
        subject: personalize(send.subject, r.name),
        body_html: messageHtml(send.html, r.name),
        email_to: r.to.join(", "),
        email_cc: r.cc.length ? r.cc.join(", ") : undefined,
        attachment_ids: attachmentIds.length ? attachmentIds : undefined,
        model: "res.partner",
        res_id: r.partner_id,
        scheduled_at: send.scheduled_at ?? undefined,
      });
      r.mail_id = sent.mail_id;
      r.status = send.scheduled_at ? "scheduled" : statusFromMail(sent.state ?? "sent", null);
      r.checked = true;
      if (r.status === "failed") {
        r.error = sent.failure_reason || "Odoo's mail server refused it.";
        log.warn({ campaign: c.id, partner_id: r.partner_id, detail: r.error }, `Bulk email to ${r.name} failed`);
      }
    } catch (err) {
      r.status = "failed";
      r.error = err instanceof Error ? err.message : String(err);
      log.warn({ campaign: c.id, partner_id: r.partner_id, detail: r.error }, `Bulk email to ${r.name} failed`);
    }
    await store.save(c);
  }
  c.state = "done";
  await store.save(c);
  const failed = c.results.filter((r) => r.status === "failed").length;
  log.info(
    { campaign: c.id, total: c.total, failed },
    send.scheduled_at
      ? `Bulk email "${c.subject}" scheduled for ${send.scheduled_at}: ${c.total - failed} of ${c.total} companies`
      : `Bulk email "${c.subject}" sent to ${c.total - failed} of ${c.total} companies`,
  );
  await invalidate().catch(() => undefined);
}

/**
 * Sends these emails through Odoo now, a few at a time: failed ones go back to the queue first.
 * Returns each email's state afterwards. Emails already sent or cancelled are left alone.
 */
export async function sendNow(odoo: OdooPage, ids: number[]): Promise<Map<number, Rec>> {
  const before = await odoo.read("mail.mail", ids, ["state"]);
  const retry = before.filter((m) => m.state === "exception").map((m) => m.id as number);
  if (retry.length) await odoo.update("mail.mail", retry, { state: "outgoing", failure_reason: false });
  const waiting = before.filter((m) => m.state === "outgoing" || m.state === "exception").map((m) => m.id as number);
  for (let i = 0; i < waiting.length; i += 10) await odoo.action("mail.mail", "send", waiting.slice(i, i + 10));
  const after = await odoo.read("mail.mail", ids, ["state", "failure_reason"]);
  return new Map(after.map((m) => [m.id as number, m]));
}

/** A result whose state in Odoo may still change, or was never read back. */
const unsettled = (r: CampaignResult) => !!r.mail_id && (["scheduled", "queued"].includes(r.status) || (r.status === "sent" && !r.checked));

/** Brings campaigns up to date with Odoo's mail queue (sent, failed, cancelled). */
async function refreshStatuses(odoo: OdooPage, store: CampaignStore, campaigns: Campaign[]): Promise<Campaign[]> {
  const live = campaigns.filter((c) => c.state !== "sending" && c.results.some(unsettled));
  const ids = live.flatMap((c) => c.results.filter(unsettled).map((r) => r.mail_id!));
  if (!ids.length) return campaigns;
  let mails: Rec[];
  try {
    mails = await odoo.read("mail.mail", ids, ["state", "failure_reason"]);
  } catch {
    return campaigns; // Odoo unreachable: show what was stored.
  }
  const byId = new Map(mails.map((m) => [m.id, m]));
  for (const c of live) {
    let changed = false;
    for (const r of c.results) {
      if (!unsettled(r)) continue;
      const m = byId.get(r.mail_id!);
      // A mail.mail that's gone was sent and cleaned up by Odoo (or deleted there).
      const status = m ? statusFromMail(m.state, c.scheduled_at) : "sent";
      if (!r.checked) {
        r.checked = true;
        changed = true;
      }
      if (status !== r.status) {
        r.status = status;
        if (status === "failed") r.error = text(m?.failure_reason) || "Odoo couldn't send it.";
        changed = true;
      }
    }
    if (changed) await store.save(c);
  }
  return campaigns;
}

export async function registerBulkEmailPages(app: FastifyInstance, deps: PageDeps): Promise<void> {
  const stores = new Map<string, CampaignStore>();
  const store = (sourceId: string) => {
    let s = stores.get(sourceId);
    if (!s) stores.set(sourceId, (s = new CampaignStore(deps.dataDir, sourceId)));
    return s;
  };

  // Companies (clients, vendors or both) with their addresses and contact people, for picking recipients.
  app.get<{ Querystring: { type?: string; refresh?: string } }>("/api/clients/recipients", async (req, reply) => {
    const kind = (req.query.type ?? "all") as ClientKind;
    if (!["all", "client", "vendor"].includes(kind)) return reply.code(400).send({ detail: "type must be all, client or vendor." });
    const odoo = deps.odoo(req, reply);
    const sourceId = deps.sourceId();
    if (!odoo || !sourceId) return reply;
    try {
      const roles = await new RoleStore(deps.dataDir, sourceId).read();
      const base = await deps.cached(req, reply, "clients:all", () => clientEntries(odoo));
      const all = withRoles(base, roles).map((e) => ({ id: e.id, name: e.row["Company Name"], role: e.row["Client or Vendor"] as Role, email: e.row.Email }));
      const withPeople = await deps.cached(req, reply, "clients:recipients", () => recipientCompanies(odoo, all));
      // Roles may have changed since the stored copy: take them from the list just built.
      const roleOf = new Map(all.map((e) => [e.id, e.role]));
      const companies = withPeople
        .filter((c) => roleOf.has(c.id))
        .map((c) => ({ ...c, role: roleOf.get(c.id)! }))
        .filter((c) => kind === "all" || c.role === (kind === "client" ? "Client" : "Vendor"));
      return { companies };
    } catch (err) {
      return odooError(reply, err);
    }
  });

  // Send (or schedule) one email per company. Answers at once with the campaign; it fills in as emails go out.
  app.post<{ Body: SendBody }>("/api/bulk-email", { bodyLimit: BULK_EMAIL_BODY_LIMIT }, async (req, reply) => {
    const odoo = deps.odoo(req, reply);
    const sourceId = deps.sourceId();
    if (!odoo || !sourceId) return reply;
    let send: ValidSend;
    try {
      send = validateSend(req.body ?? {});
    } catch (err) {
      if (err instanceof BadRequest) return reply.code(400).send({ detail: err.message });
      throw err;
    }
    try {
      // Only companies from the client list, with their current names (for {company}).
      const base = await deps.cached(req, reply, "clients:all", () => clientEntries(odoo));
      const names = new Map(filterByRole(base, "all").map((e) => [e.id, e.row["Company Name"]]));
      const unknown = send.recipients.filter((r) => !names.has(r.partner_id));
      if (unknown.length) return reply.code(400).send({ detail: "Some recipients aren't companies in the client list. Refresh and pick them again." });

      const attachmentIds = send.attachments.length ? await odoo.uploadAttachments(send.attachments) : [];
      const c: Campaign = {
        id: randomUUID(),
        created_at: new Date().toISOString(),
        scheduled_at: send.scheduled_at,
        subject: send.subject,
        attachment_names: send.attachments.map((a) => a.name),
        total: send.recipients.length,
        state: "sending",
        results: send.recipients.map((r) => ({ partner_id: r.partner_id, name: names.get(r.partner_id)!, to: r.to, cc: r.cc, status: "pending" })),
      };
      const s = store(sourceId);
      await s.save(c);
      void runCampaign(odoo, s, c, send, attachmentIds, app.log, () => deps.invalidate()).catch((err) =>
        app.log.error({ campaign: c.id, err }, "Bulk email stopped"),
      );
      return reply.code(202).send({ campaign: c });
    } catch (err) {
      return odooError(reply, err);
    }
  });

  app.get("/api/bulk-email/campaigns", async (req, reply) => {
    const odoo = deps.odoo(req, reply);
    const sourceId = deps.sourceId();
    if (!odoo || !sourceId) return reply;
    const s = store(sourceId);
    return { campaigns: await refreshStatuses(odoo, s, await s.list()) };
  });

  app.get<{ Params: { id: string } }>("/api/bulk-email/campaigns/:id", async (req, reply) => {
    const odoo = deps.odoo(req, reply);
    const sourceId = deps.sourceId();
    if (!odoo || !sourceId) return reply;
    const s = store(sourceId);
    const c = (await s.list()).find((x) => x.id === req.params.id);
    if (!c) return reply.code(404).send({ detail: "That send wasn't found." });
    const [fresh] = await refreshStatuses(odoo, s, [c]);
    return { campaign: fresh };
  });

  // Send now what is still waiting (scheduled or queued) and retry what Odoo's mail server refused.
  app.post<{ Params: { id: string } }>("/api/bulk-email/campaigns/:id/send-now", async (req, reply) => {
    const odoo = deps.odoo(req, reply);
    const sourceId = deps.sourceId();
    if (!odoo || !sourceId) return reply;
    const s = store(sourceId);
    const c = (await s.list()).find((x) => x.id === req.params.id);
    if (!c) return reply.code(404).send({ detail: "That send wasn't found." });
    if (c.state === "sending") return reply.code(409).send({ detail: "It's still being sent. Try again in a moment." });
    const todo = c.results.filter((r) => r.mail_id && ["scheduled", "queued", "failed"].includes(r.status));
    if (!todo.length) return reply.code(409).send({ detail: "Nothing is waiting or failed in this send." });
    try {
      const sent = await sendNow(odoo, todo.map((r) => r.mail_id!));
      for (const r of todo) {
        const m = sent.get(r.mail_id!);
        const status = m ? statusFromMail(m.state, null) : "sent";
        r.status = status;
        r.checked = true;
        r.error = status === "failed" ? text(m?.failure_reason) || "Odoo's mail server refused it." : undefined;
      }
      if (c.state === "cancelled" && todo.some((r) => r.status === "sent")) c.state = "done";
      await s.save(c);
      const failed = todo.filter((r) => r.status === "failed").length;
      req.log.info({ campaign: c.id, sent: todo.length - failed, failed }, `Bulk email "${c.subject}" sent now: ${todo.length - failed} of ${todo.length}`);
      await deps.invalidate();
      return { campaign: c };
    } catch (err) {
      if (err instanceof OdooToolError) return reply.code(502).send({ detail: err.message });
      throw err;
    }
  });

  // Call off a scheduled send: emails still waiting in Odoo's queue are cancelled; ones already sent stay sent.
  app.post<{ Params: { id: string } }>("/api/bulk-email/campaigns/:id/cancel", async (req, reply) => {
    const odoo = deps.odoo(req, reply);
    const sourceId = deps.sourceId();
    if (!odoo || !sourceId) return reply;
    const s = store(sourceId);
    const c = (await s.list()).find((x) => x.id === req.params.id);
    if (!c) return reply.code(404).send({ detail: "That send wasn't found." });
    if (!c.scheduled_at) return reply.code(409).send({ detail: "Only a scheduled send can be cancelled." });
    if (c.state === "sending") return reply.code(409).send({ detail: "It's still being scheduled. Try again in a moment." });
    try {
      const waiting = c.results.filter((r) => r.mail_id && ["scheduled", "queued"].includes(r.status)).map((r) => r.mail_id!);
      const mails = waiting.length ? await odoo.read("mail.mail", waiting, ["state"]) : [];
      const cancellable = mails.filter((m) => m.state === "outgoing").map((m) => m.id);
      if (cancellable.length) await odoo.update("mail.mail", cancellable, { state: "cancel" });
      const cancelled = new Set(cancellable);
      const states = new Map(mails.map((m) => [m.id, m.state]));
      for (const r of c.results) {
        if (!r.mail_id) continue;
        if (cancelled.has(r.mail_id)) r.status = "cancelled";
        else if (states.has(r.mail_id)) r.status = statusFromMail(states.get(r.mail_id), c.scheduled_at);
      }
      c.state = "cancelled";
      await s.save(c);
      req.log.info({ campaign: c.id, cancelled: cancellable.length }, `Scheduled bulk email "${c.subject}" cancelled`);
      await deps.invalidate();
      return { campaign: c };
    } catch (err) {
      if (err instanceof OdooToolError) return reply.code(502).send({ detail: err.message });
      throw err;
    }
  });
}

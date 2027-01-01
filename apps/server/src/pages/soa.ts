import { randomUUID } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { odooError, type OdooPage, type PageDeps, type Rec } from "./odoo.ts";
import { REMINDER_LEVELS, SoaStore, TO_SOURCES, type ReminderLevel, type SoaSettings } from "./soa-store.ts";
import { toneEmail } from "./soa-tones.ts";
import {
  NotFound,
  customersWithBalance,
  daysBetween,
  partnerStatement,
  periodRange,
  statementPdf,
  today,
  type CompanyInfo,
} from "./soa-statement.ts";
import { attachmentDisposition, monthlyStatementCsv, monthlyStatementFilename, monthlyStatementPdf, type MonthlyStatementData } from "./soa-monthly-statement.ts";

/**
 * SOA pages (statements of account, the Companies on credit audit, To/CC routing,
 * skip lists, sends) ported from the legacy backend's routers/email_tracker.py,
 * customers.py and soa.py onto the built-in Odoo MCP server.
 *
 * Statements go out through the user's own Odoo email template (chosen in SOA
 * settings); Unify Ops never creates templates.
 */

class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

type Ctx = { odoo: OdooPage; store: SoaStore; deps: PageDeps };
type Handler = (ctx: Ctx, req: FastifyRequest, reply: FastifyReply) => Promise<unknown>;

/** Templates for statements are filled for a customer (res.partner) or an Outstanding account. */
export const SOA_TEMPLATE_MODELS = ["res.partner", "partner.outstanding"];

const m2oId = (v: unknown) => (Array.isArray(v) && typeof v[0] === "number" ? v[0] : null);
const r2 = (n: number) => Math.round(n * 100) / 100;
const num = (v: unknown) => Number(v ?? 0) || 0;

/** Comma/semicolon/newline separated (or a list) into clean, de-duplicated addresses. */
export function parseEmails(val: unknown): string[] {
  if (!val) return [];
  const raw = (Array.isArray(val) ? val : [val]).flatMap((v) => (typeof v === "string" ? v.split(/[;,\n\r]+/) : []));
  const seen = new Set<string>();
  const out: string[] = [];
  for (const e of raw.map((x) => x.trim())) {
    if (e.includes("@") && !seen.has(e.toLowerCase())) {
      seen.add(e.toLowerCase());
      out.push(e);
    }
  }
  return out;
}

const truthy = (v: unknown) => ["true", "1", "yes"].includes(String(v ?? "").toLowerCase());

// ─── Templates ───────────────────────────────────────────────────────────────

export interface SoaTemplate {
  id: number;
  name: string;
  model: string;
  subject: string | null;
  body_html: string | null;
  email_to: string | null;
  email_cc: string | null;
  partner_to: string | null;
  /** Whether the template attaches a report of its own (e.g. Odoo's statement PDF). */
  has_report: boolean;
}

async function templateFields(odoo: OdooPage): Promise<{ fields: string[]; report: string | null }> {
  const meta = await odoo.fields("mail.template");
  const report = "report_template_ids" in meta ? "report_template_ids" : "report_template" in meta ? "report_template" : null;
  const fields = ["id", "name", "model", "subject", "body_html", "email_to", "email_cc", "partner_to"].filter((f) => f === "id" || f in meta);
  return { fields: report ? [...fields, report] : fields, report };
}

function toTemplate(r: Rec, report: string | null): SoaTemplate {
  const rep = report ? r[report] : null;
  const s = (v: unknown) => (typeof v === "string" && v ? v : null);
  return {
    id: r.id,
    name: String(r.name ?? `Template ${r.id}`),
    model: String(r.model ?? ""),
    subject: s(r.subject),
    body_html: s(r.body_html),
    email_to: s(r.email_to),
    email_cc: s(r.email_cc),
    partner_to: s(r.partner_to),
    has_report: Array.isArray(rep) ? rep.length > 0 && typeof rep[0] === "number" : !!rep,
  };
}

async function listTemplates(odoo: OdooPage, models: string[] | "all") {
  const { fields, report } = await templateFields(odoo);
  const domain: unknown[] = models === "all" ? [] : [["model", "in", models]];
  const rows = await odoo.searchAll("mail.template", domain, { fields, order: "model, name, id" });
  return rows.map((r) => toTemplate(r, report));
}

/**
 * The stored template list plus any selected template it doesn't have yet (e.g. one
 * created in Odoo after the last fetch), read directly so a selection never "disappears".
 */
async function withSelected(odoo: OdooPage, list: SoaTemplate[], settings: SoaSettings, models: string[] | "all"): Promise<SoaTemplate[]> {
  const selected = [settings.template_id, ...Object.values(settings.level_templates)].filter((x): x is number => typeof x === "number");
  const missing = [...new Set(selected)].filter((id) => !list.some((t) => t.id === id));
  if (!missing.length) return list;
  const { fields, report } = await templateFields(odoo);
  const extra = (await odoo.read("mail.template", missing, fields))
    .map((r) => toTemplate(r, report))
    .filter((t) => models === "all" || models.includes(t.model));
  return [...list, ...extra];
}

async function loadTemplate(odoo: OdooPage, id: number): Promise<SoaTemplate> {
  const { fields, report } = await templateFields(odoo);
  const [row] = await odoo.read("mail.template", [id], fields);
  if (!row) throw new HttpError(409, `The SOA email template (#${id}) no longer exists in Odoo. Choose another in SOA settings.`);
  const t = toTemplate(row, report);
  if (!SOA_TEMPLATE_MODELS.includes(t.model)) {
    throw new HttpError(422, `"${t.name}" is a template for ${t.model}. Statements need a Contact (res.partner) or Outstanding (partner.outstanding) template.`);
  }
  return t;
}

function levelOf(level: string | undefined): ReminderLevel | undefined {
  return (level === "urgent" || level === "urgent_payment_reminder" ? "urgent_payment" : level === "pending" || level === "pending_payment_reminder" ? "pending_payment" : level) as ReminderLevel | undefined;
}

/** The Odoo template for a reminder level, or null when none is chosen (Unify Ops' own wording is used then). */
function templateFor(settings: SoaSettings, level: string | undefined): number | null {
  const lvl = levelOf(level);
  return (lvl && settings.level_templates[lvl]) || settings.template_id || null;
}

/**
 * Fills a template's common placeholders for a preview. Odoo's own rendering isn't
 * available over its external API, so anything not recognised stays as [expression].
 */
export function fillPlaceholders(text: string, values: Record<string, string>): string {
  const value = (expr: string) => {
    for (let alt of expr.split(/\s+or\s+/)) {
      alt = alt.trim();
      const lit = alt.match(/^(['"])(.*)\1$/);
      if (lit) return lit[2]!;
      const fmt = alt.match(/^format_amount\(\s*([\w.]+)/);
      if (fmt) alt = fmt[1]!;
      const v = values[alt];
      if (v) return v;
    }
    return `[${expr.trim()}]`;
  };
  return text
    .replace(/<t\s+t-(?:out|esc)="([^"]*)"[^>]*?(?:\/>|>[\s\S]*?<\/t>)/g, (_m, e: string) => value(e.replace(/&quot;/g, '"').replace(/&#39;/g, "'")))
    .replace(/<span\s+t-(?:out|esc)="([^"]*)"[^>]*?>[\s\S]*?<\/span>/g, (_m, e: string) => value(e))
    .replace(/\{\{\s*([\s\S]+?)\s*\}\}/g, (_m, e: string) => value(e))
    .replace(/\$\{([^}]+)\}/g, (_m, e: string) => value(e))
    .replace(/<\/?t\b[^>]*>/g, "");
}

// ─── Records ─────────────────────────────────────────────────────────────────

const OUT_FIELDS = ["id", "name", "partner_id", "email", "outstanding_amount", "overdue_amount", "due_amount", "followup_email"];

async function outstanding(odoo: OdooPage, id: number): Promise<Rec> {
  const [rec] = await odoo.search("partner.outstanding", [["id", "=", id]], { fields: OUT_FIELDS, limit: 1 });
  if (!rec) throw new NotFound(`partner.outstanding ID ${id} not found.`);
  return rec;
}

async function company(odoo: OdooPage): Promise<CompanyInfo> {
  const c = await odoo.company({ includeLogo: false });
  const s = (v: unknown) => (typeof v === "string" && v ? v : null);
  return { name: c.name, currency: c.currency, email: s(c.email), phone: s(c.phone), website: s(c.website), street: s(c.street), city: s(c.city), country: s(c.country), vat: s(c.vat) };
}

// ─── Recipients ──────────────────────────────────────────────────────────────

export interface Recipients {
  to: string[];
  cc: string[];
  /** True when To is left to the template's own partner_to / email_to. */
  template_default: boolean;
  rule: string;
}

/** The cheap part of the To/CC rule (no extra Odoo reads): used for the audit list and as the base for sends. */
function baseRecipients(
  settings: SoaSettings,
  saved: { to_emails: string[]; cc_emails: string[] } | null,
  outstandingEmail: unknown,
  partnerEmail: unknown,
): Recipients {
  const split = (raw: string[]) => (settings.split_extra_to_cc ? { to: raw.slice(0, 1), cc: raw.slice(1) } : { to: raw, cc: [] });
  switch (settings.to_source) {
    case "template_default":
      return { to: [], cc: [], template_default: true, rule: "template_default" };
    case "partner_email":
      return { ...split(parseEmails(partnerEmail)), template_default: false, rule: "partner_email" };
    case "outstanding_email":
      return { ...split(parseEmails(outstandingEmail ?? partnerEmail)), template_default: false, rule: "outstanding_email" };
    default:
      if (saved?.to_emails.length) return { to: saved.to_emails, cc: saved.cc_emails, template_default: false, rule: "saved_routing" };
      return { ...split(parseEmails(outstandingEmail ?? partnerEmail)), template_default: false, rule: "saved_routing:outstanding_email" };
  }
}

async function resolveRecipients(
  ctx: Ctx,
  settings: SoaSettings,
  who: { outstanding_id: number | null; outstanding_email: unknown; partner_id: number | null },
  explicit: { to?: unknown; cc?: unknown; override?: unknown },
): Promise<Recipients> {
  const { odoo, store } = ctx;
  const partner = who.partner_id
    ? (await odoo.search("res.partner", [["id", "=", who.partner_id]], { fields: ["id", "email", "user_id"], limit: 1 }))[0]
    : undefined;
  let r: Recipients;
  if (parseEmails(explicit.to).length) r = { to: parseEmails(explicit.to), cc: [], template_default: false, rule: "explicit" };
  else if (parseEmails(explicit.override).length) r = { to: parseEmails(explicit.override), cc: [], template_default: false, rule: "explicit" };
  else {
    const saved = who.outstanding_id ? await store.getRecipients(who.outstanding_id) : null;
    r = baseRecipients(settings, saved, who.outstanding_email, partner?.email);
  }
  const explicitCc = explicit.cc !== undefined && explicit.cc !== null;
  if (explicitCc) r.cc = parseEmails(explicit.cc);

  if (settings.include_invoice_contacts && who.partner_id) {
    const contacts = await odoo.search("res.partner", [["parent_id", "=", who.partner_id], ["type", "=", "invoice"]], { fields: ["email"], limit: 50 });
    const emails = contacts.flatMap((c) => parseEmails(c.email));
    // With the template's own To, invoice contacts can only ride along in CC.
    if (r.template_default) r.cc.push(...emails);
    else r.to.push(...emails);
  }
  r.cc.push(...settings.cc_fixed.flatMap((e) => parseEmails(e)));
  const salesperson = m2oId(partner?.user_id);
  if (settings.cc_salesperson && salesperson) {
    const [u] = await odoo.read("res.users", [salesperson], ["email"]);
    r.cc.push(...parseEmails(u?.email));
  }
  r.to = parseEmails(r.to);
  const toLower = new Set(r.to.map((e) => e.toLowerCase()));
  r.cc = parseEmails(r.cc).filter((e) => !toLower.has(e.toLowerCase()));
  return r;
}

// ─── Audit (Companies on credit) ─────────────────────────────────────────────

const partnerTypeDomains = new Map<string, unknown[]>();

/**
 * Debtors / Creditors as the user maps them: Odoo's flag (optionally swapped), with
 * clients placed by hand winning over it. A hand-placed client is listed even when
 * Odoo has no flag on its account.
 */
export async function mappedPartnerTypeDomain(odoo: OdooPage, sourceId: string, type: string, settings: SoaSettings): Promise<unknown[]> {
  if (type !== "debtor" && type !== "creditor") return [];
  const odooType = settings.partner_type_swapped ? (type === "debtor" ? "creditor" : "debtor") : type;
  const flag = await partnerTypeDomain(odoo, sourceId, odooType);
  const entries = Object.entries(settings.partner_type_overrides);
  const mine = entries.filter(([, o]) => o.type === type).map(([id]) => Number(id));
  const other = entries.filter(([, o]) => o.type !== type).map(([id]) => Number(id));
  const base: unknown[] = other.length ? ["&", ...andAll(flag), ["partner_id", "not in", other]] : andAll(flag);
  if (!mine.length) return base;
  if (!base.length) return []; // no flag to filter on: everything is listed anyway
  return ["|", ...base, ["partner_id", "in", mine]];
}

/** A domain as one prefix-notation term, so it can be combined with others. */
function andAll(domain: unknown[]): unknown[] {
  const leaves = domain.filter((d) => Array.isArray(d));
  if (leaves.length !== domain.length) return domain; // already uses operators
  return [...Array(Math.max(0, leaves.length - 1)).fill("&"), ...leaves];
}

/**
 * Finds the debtor/creditor flag on partner.outstanding: Odoo's partner_type selection,
 * else any boolean or selection field that names debtors / creditors. Only a definite
 * answer is remembered: if Odoo can't be asked, the error goes to the page instead of
 * silently listing every account.
 */
async function partnerTypeDomain(odoo: OdooPage, sourceId: string, type: string): Promise<unknown[]> {
  if (type === "all") return [];
  const key = `${sourceId}:${type}`;
  const hit = partnerTypeDomains.get(key);
  if (hit) return hit;
  const words = type === "debtor" ? ["debtor", "debitor"] : ["creditor"];
  const has = (v: unknown) => words.some((w) => String(v ?? "").toLowerCase().includes(w));
  const meta = await odoo.fields("partner.outstanding");
  const pick = (name: string, f: Record<string, unknown>): unknown[] | null => {
    if (f.type === "selection" && Array.isArray(f.selection)) {
      const sel = (f.selection as [string, string][]).find(([k, l]) => has(k) || has(l));
      if (sel) return [[name, "=", sel[0]]];
    }
    if (f.type === "boolean" && (has(name) || has(f.string))) return [[name, "=", true]];
    return null;
  };
  let domain: unknown[] = [];
  const preferred = meta.partner_type ? pick("partner_type", meta.partner_type) : null;
  if (preferred) domain = preferred;
  else {
    for (const [name, f] of Object.entries(meta)) {
      const d = pick(name, f);
      if (d) {
        domain = d;
        break;
      }
    }
  }
  partnerTypeDomains.set(key, domain);
  return domain;
}

const SCHEDULE: Record<string, string> = { "1": "Daily (1d)", "7": "Weekly (7d)", "15": "Biweekly (15d)", "30": "Monthly (30d)" };

function terms(rec: Rec, partner: Rec | undefined) {
  const pt = partner?.property_payment_term_id;
  return {
    credit_limit: partner?.credit_limit ? r2(num(partner.credit_limit)) : 0,
    credit_terms: rec.followup_schedule ? (SCHEDULE[String(rec.followup_schedule)] ?? null) : null,
    payment_terms: Array.isArray(pt) && pt.length > 1 ? String(pt[1]) : null,
  };
}

function resolvePeriod(target: string): string {
  const clean = target.trim().toLowerCase();
  if (["all", "all_time", "history"].includes(clean)) return "all";
  if (clean === "today") return "today";
  if (/^\d{4}-\d{2}(-\d{2})?$/.test(clean)) return clean;
  return "this_month";
}

const STATEMENT_SUBJECT: unknown[] = ["|", ["subject", "ilike", "Outstanding"], ["subject", "ilike", "Statement"]];

export async function audit(
  ctx: Ctx,
  opts: { min_balance: number; target: string; min_invoice_age_days: number; partner_type: string },
) {
  const { odoo, store } = ctx;
  const sourceId = ctx.deps.sourceId() ?? "none";
  const period = resolvePeriod(opts.target);
  const typeDomain = await mappedPartnerTypeDomain(odoo, sourceId, opts.partner_type, await store.settings());
  // Odoo keeps what you owe a creditor as a negative balance: creditors (and "all") match it
  // either way. Debtors keep the positive side only, as before.
  const minBalance: unknown[] = opts.partner_type === "debtor" || opts.min_balance <= 0
    ? [["outstanding_amount", ">=", opts.min_balance]]
    : ["|", ["outstanding_amount", ">=", opts.min_balance], ["outstanding_amount", "<=", -opts.min_balance]];
  // Plain conditions are listed as-is (Odoo ANDs them); one with OR is combined explicitly.
  const domain: unknown[] = minBalance.length === 1 && typeDomain.every((d) => Array.isArray(d))
    ? [...minBalance, ...typeDomain]
    : typeDomain.length ? ["&", ...minBalance, ...andAll(typeDomain)] : minBalance;
  const found = await odoo.searchAll("partner.outstanding", domain, {
    fields: ["id", "name", "partner_id", "email", "mobile", "original_amount", "outstanding_amount", "due_amount", "overdue_amount", "outstanding_lines", "followup_email", "followup_schedule"],
    order: "outstanding_amount desc, id asc",
  });
  // Amounts as the size of the balance (what's owed, whichever way), biggest first.
  const recs = found.map(asOwed).sort((a, b) => num(b.outstanding_amount) - num(a.outstanding_amount) || a.id - b.id);
  const ids = recs.map((r) => r.id);
  const partnerIds = [...new Set(recs.map((r) => m2oId(r.partner_id)).filter((x): x is number => x !== null))];
  const outByPartner = new Map<number, number>();
  for (const r of recs) {
    const p = m2oId(r.partner_id);
    if (p !== null && !outByPartner.has(p)) outByPartner.set(p, r.id);
  }

  // Statement emails: on the Outstanding record, or on the contact when the template is a Contact template.
  const msgFields = ["id", "res_id", "model", "subject", "date", "notification_ids"];
  const msgs = [
    ...(ids.length ? await odoo.searchAll("mail.message", [["model", "=", "partner.outstanding"], ["res_id", "in", ids], ...STATEMENT_SUBJECT], { fields: msgFields, order: "date desc, id desc" }) : []),
    ...(partnerIds.length ? await odoo.searchAll("mail.message", [["model", "=", "res.partner"], ["res_id", "in", partnerIds], ...STATEMENT_SUBJECT], { fields: msgFields, order: "date desc, id desc" }) : []),
  ].sort((a, b) => String(b.date ?? "").localeCompare(String(a.date ?? "")) || b.id - a.id);
  const msgsByOut = new Map<number, Rec[]>();
  const notifIds: number[] = [];
  for (const m of msgs) {
    const oid = m.model === "res.partner" ? outByPartner.get(Number(m.res_id)) : Number(m.res_id);
    if (oid === undefined) continue;
    (msgsByOut.get(oid) ?? msgsByOut.set(oid, []).get(oid)!).push(m);
    notifIds.push(...((m.notification_ids as number[]) ?? []));
  }
  const notifs = new Map<number, Rec>();
  for (let i = 0; i < notifIds.length; i += 1000) {
    const chunk = notifIds.slice(i, i + 1000);
    for (const n of await odoo.search("mail.notification", [["id", "in", chunk]], { fields: ["id", "notification_status", "failure_reason", "failure_type"], limit: chunk.length })) notifs.set(n.id, n);
  }
  const failedByOut = new Map<number, Rec>();
  if (ids.length) {
    try {
      for (const fm of await odoo.searchAll("mail.mail", [["model", "=", "partner.outstanding"], ["res_id", "in", ids], ["state", "=", "exception"]], { fields: ["id", "res_id", "failure_reason", "date"], order: "date desc, id desc" })) {
        if (fm.res_id && !failedByOut.has(Number(fm.res_id))) failedByOut.set(Number(fm.res_id), fm);
      }
    } catch {
      // Failure details are a bonus; the audit still works without them.
    }
  }
  const lineIds = recs.flatMap((r) => (r.outstanding_lines as number[]) ?? []);
  const lines = new Map<number, Rec>();
  for (let i = 0; i < lineIds.length; i += 2000) {
    for (const l of await odoo.read("partner.outstanding.line", lineIds.slice(i, i + 2000), ["id", "name", "date", "due_date", "days", "invoice_amount", "outstanding_amount"])) lines.set(l.id, l);
  }
  const partners = new Map<number, Rec>();
  if (partnerIds.length) for (const p of await odoo.read("res.partner", partnerIds, ["id", "credit_limit", "property_payment_term_id"])) partners.set(p.id, p);

  const [settings, saved, skipped] = await Promise.all([store.settings(), store.listRecipients(), store.listSkipped()]);
  const savedById = new Map(saved.map((s) => [s.outstanding_id, s]));

  const now = new Date();
  const todayStr = today();
  // Odoo's message dates are UTC: compare against the period's UTC range, not local dates.
  const range = period === "all" ? null : periodRange(period, now);
  const delivered: Rec[] = [];
  const failed: Rec[] = [];
  const notSent: Rec[] = [];
  const current: Rec[] = [];
  const skippedList: Rec[] = [];
  const age = opts.min_invoice_age_days;

  for (const r of recs) {
    const rid = r.id;
    const custMsgs = msgsByOut.get(rid) ?? [];
    const latestEver = custMsgs[0];
    const partnerId = m2oId(r.partner_id);
    const sv = savedById.get(rid) ?? null;
    const route = baseRecipients(settings.to_source === "template_default" ? { ...settings, to_source: "outstanding_email" } : settings, sv, r.email, null);
    const base = {
      outstanding_id: rid,
      partner_id: partnerId,
      customer_name: r.name,
      email: r.email || null,
      to_emails: route.to,
      cc_emails: route.cc,
      has_custom_routing: !!sv,
      original_amount: r2(num(r.original_amount)),
      outstanding_balance: r2(num(r.outstanding_amount)),
      /** "payable": Odoo's balance is negative, i.e. you owe them (amounts are shown as positive). */
      balance_direction: r.payable ? "payable" : "receivable",
      overdue_amount: r2(num(r.overdue_amount)),
      due_amount: r2(num(r.due_amount)),
      invoices_count: ((r.outstanding_lines as number[]) ?? []).length,
      ...terms(r, partnerId ? partners.get(partnerId) : undefined),
    };
    const lastDate = (latestEver?.date as string) ?? null;
    const lastSubject = (latestEver?.subject as string) ?? null;

    if (SoaStore.isSkipped(skipped, { outstanding_id: rid, partner_id: partnerId, name: r.name as string, followup_email: r.followup_email })) {
      skippedList.push({
        ...base, id: rid, is_delivered: false, status: "skipped", is_skipped: true, has_invoice_over_30_days: false,
        oldest_invoice_date: null, oldest_invoice_age_days: 0, last_email_date: lastDate, last_message_date: lastDate,
        last_message_subject: lastSubject, reason: "SOA skipped for this account (Follow-up email disabled)",
      });
      continue;
    }

    const date = (m: Rec) => String(m.date ?? "");
    const periodMsgs =
      period === "all" ? custMsgs
      : range ? custMsgs.filter((m) => date(m) >= range.from && date(m) < range.to)
      : custMsgs.filter((m) => date(m).startsWith(period));

    let oldestDays = 0;
    let oldestDate: string | null = null;
    let overAge = false;
    for (const lid of (r.outstanding_lines as number[]) ?? []) {
      const line = lines.get(lid);
      if (!line) continue;
      if (typeof line.date === "string" && line.date) {
        const d = line.date.slice(0, 10);
        const a = daysBetween(d, todayStr);
        if (a > oldestDays) {
          oldestDays = a;
          oldestDate = d;
        }
        if (a > age) overAge = true;
      }
      if (typeof line.days === "number" && line.days < 0) overAge = true;
    }
    if (num(r.overdue_amount) > 0.01) {
      overAge = true;
      oldestDays = Math.max(oldestDays, age + 1);
    }

    if (!periodMsgs.length) {
      if (overAge) {
        const last = lastDate ? lastDate.split(" ")[0] : null;
        const reason = !r.email
          ? "Missing email address in Odoo"
          : last
            ? `Invoice > ${age}d old (${oldestDays}d) – Not sent this month (Last: ${last})`
            : `Invoice > ${age}d old (${oldestDays}d) – Never sent`;
        notSent.push({ ...base, id: rid, is_delivered: false, status: "unsent", has_invoice_over_30_days: true, oldest_invoice_date: oldestDate, oldest_invoice_age_days: oldestDays, last_email_date: lastDate, last_message_date: lastDate, last_message_subject: lastSubject, reason });
      } else {
        current.push({ ...base, id: rid, is_delivered: false, status: "current", has_invoice_over_30_days: false, oldest_invoice_date: oldestDate, oldest_invoice_age_days: oldestDays, last_email_date: lastDate, last_message_date: lastDate, last_message_subject: lastSubject, reason: `Within 30-day terms (Oldest invoice: ${oldestDays > 0 ? `${oldestDays}d` : "recent"})` });
      }
      continue;
    }
    const latest = periodMsgs[0]!;
    const nids = (latest.notification_ids as number[]) ?? [];
    const statuses = nids.map((n) => notifs.get(n)?.notification_status).filter(Boolean) as string[];
    const reasons = nids.map((n) => notifs.get(n)?.failure_reason).filter(Boolean) as string[];
    const mailErr = failedByOut.get(rid);
    if (mailErr?.failure_reason && !reasons.length) reasons.push(String(mailErr.failure_reason));
    const isFailed = statuses.some((s) => s === "exception" || s === "bounce") || !!mailErr;
    const item = {
      ...base, id: rid, email: r.email, is_delivered: !isFailed, has_invoice_over_30_days: overAge,
      oldest_invoice_date: oldestDate, oldest_invoice_age_days: oldestDays, last_email_date: latest.date,
      last_message_date: latest.date, subject: latest.subject, last_message_subject: latest.subject,
      status: isFailed ? "failed" : "delivered", failure_reason: reasons[0] ?? null,
    };
    (isFailed ? failed : delivered).push(item);
  }

  const allSent = !failed.length && !notSent.length;
  const monthName = now.toLocaleString("en-US", { month: "long", year: "numeric" });
  const periodLabel = period === "this_month" ? `This Month (${monthName})` : period === "today" ? `Today (${todayStr})` : period === "all" ? "All-Time History" : `Period (${period})`;
  const denom = delivered.length + notSent.length + failed.length;
  return {
    check_timestamp: now.toISOString(),
    target_date: period,
    period,
    period_label: periodLabel,
    min_invoice_age_days: age,
    all_emails_sent: allSent,
    summary: {
      total_outstanding_customers: recs.length,
      successfully_delivered_count: delivered.length,
      failed_bounced_count: failed.length,
      not_sent_count: notSent.length,
      current_within_terms_count: current.length,
      skipped_count: skippedList.length,
      delivery_rate_percentage: denom ? Math.round((delivered.length / denom) * 1000) / 10 : 100,
    },
    status_verdict: allSent
      ? `ALL SENT: Every customer with invoices > ${age}d old was emailed for ${periodLabel}.`
      : `CYCLE STATUS (${periodLabel}): ${delivered.length} delivered, ${notSent.length} unsent (>30d), ${current.length} within terms (<30d), ${skippedList.length} skipped, ${failed.length} failed.`,
    recipient_rule: settings.to_source,
    delivered_customers: delivered,
    failed_customers: failed,
    not_sent_customers: notSent,
    current_customers: current,
    skipped_customers: skippedList,
  };
}

/**
 * An Outstanding record with its amounts as the size of the balance. Odoo keeps what you owe a
 * creditor as negative amounts; the app shows them as positive "to pay" figures, with `payable`.
 */
export function asOwed<T extends Rec>(r: T): T & { payable: boolean } {
  const payable = num(r.outstanding_amount) < 0;
  if (!payable) return { ...r, payable };
  const flip = (v: unknown) => (typeof v === "number" ? -v : v);
  return {
    ...r, payable,
    original_amount: flip(r.original_amount), outstanding_amount: flip(r.outstanding_amount),
    due_amount: flip(r.due_amount), overdue_amount: flip(r.overdue_amount),
  };
}

// ─── Outstanding lines (company detail, monthly breakdown) ───────────────────

export async function outstandingLines(odoo: OdooPage, id: number) {
  const [found] = await odoo.search("partner.outstanding", [["id", "=", id]], {
    fields: ["id", "name", "partner_id", "original_amount", "outstanding_amount", "due_amount", "overdue_amount", "email", "outstanding_lines", "followup_schedule"],
    limit: 1,
  });
  if (!found) throw new NotFound(`partner.outstanding ID ${id} not found.`);
  const rec = asOwed(found);
  const sign = rec.payable ? -1 : 1;
  const pid = m2oId(rec.partner_id);
  let partner: Rec | undefined;
  if (pid) {
    try {
      [partner] = await odoo.read("res.partner", [pid], ["id", "credit_limit", "property_payment_term_id"]);
    } catch {
      partner = undefined;
    }
  }
  const lineIds = (rec.outstanding_lines as number[]) ?? [];
  const invoices: Rec[] = [];
  const payments: Rec[] = [];
  let totalPayments = 0;
  let pending = 0;
  if (lineIds.length) {
    const data = await odoo.search("partner.outstanding.line", [["id", "in", lineIds]], {
      fields: ["id", "name", "date", "due_date", "invoice_amount", "outstanding_amount", "days"],
      order: "due_date asc, id asc",
      limit: 2000,
    });
    for (const ld of data) {
      // On a payable account, bills are negative and payments positive: flip them.
      const inv = num(ld.invoice_amount) * sign;
      const out = num(ld.outstanding_amount) * sign;
      // Odoo keeps fully settled lines (e.g. after a reconcile) at 0 until its next rebuild: nothing is due on them.
      if (Math.abs(out) < 0.005) continue;
      const name = String(ld.name || "");
      const isPayment = inv < 0 || out < 0 || /^(PBNK|PCSH|PAY|BNK|CSH)/.test(name);
      const date = (ld.date as string) || (ld.due_date as string) || "";
      if (isPayment) {
        const amt = Math.abs(out !== 0 ? out : inv);
        totalPayments += amt;
        payments.push({
          id: ld.id, payment_number: name || `PAY#${ld.id}`, payment_date: date, date, amount: r2(amt),
          outstanding_amount: r2(out), days: ld.days || 0,
          method: name.includes("BNK") ? "Bank Transfer" : name.includes("CSH") ? "Cash" : "Payment",
        });
      } else {
        const days = num(ld.days);
        pending += out;
        invoices.push({
          id: ld.id, invoice_number: name || `INV#${ld.id}`, invoice_date: (ld.date as string) || "", due_date: (ld.due_date as string) || "",
          invoice_amount: inv, outstanding_amount: out, is_overdue: days < 0, days_overdue: days < 0 ? Math.abs(days) : 0,
        });
      }
    }
  }
  const total = num(rec.outstanding_amount);
  const months = new Map<string, Record<string, unknown> & { total_pending: number; total_invoiced: number; overdue_pending: number; current_pending: number; invoices_count: number; unpaid_invoices_count: number; invoices: Rec[] }>();
  for (const line of invoices) {
    const raw = String(line.invoice_date || line.due_date || "");
    const key = raw.length >= 7 ? raw.slice(0, 7) : "unknown";
    const label = key === "unknown" ? "Unspecified Date" : new Date(`${key}-01T00:00:00`).toLocaleString("en-US", { month: "long", year: "numeric" });
    const e = months.get(key) ?? { month_key: key, month_label: label, total_pending: 0, total_invoiced: 0, overdue_pending: 0, current_pending: 0, invoices_count: 0, unpaid_invoices_count: 0, invoices: [] };
    const out = num(line.outstanding_amount);
    e.total_pending += out;
    e.total_invoiced += num(line.invoice_amount);
    if (line.is_overdue) e.overdue_pending += out;
    else e.current_pending += out;
    e.invoices_count += 1;
    e.unpaid_invoices_count += 1;
    e.invoices.push(line);
    months.set(key, e);
  }
  const base = pending > 0 ? pending : total > 0 ? total : 1;
  const monthly = [...months.values()]
    .sort((a, b) => String(b.month_key).localeCompare(String(a.month_key)))
    .map((m) => ({
      ...m,
      total_pending: r2(m.total_pending),
      total_invoiced: r2(m.total_invoiced),
      overdue_pending: r2(m.overdue_pending),
      current_pending: r2(m.current_pending),
      percentage_of_total: Math.round((r2(m.total_pending) / base) * 1000) / 10,
    }));
  return {
    outstanding_id: id,
    customer_name: rec.name,
    email: rec.email ?? null,
    original_amount: num(rec.original_amount),
    outstanding_amount: total,
    total_outstanding: total,
    balance_direction: rec.payable ? "payable" : "receivable",
    due_amount: num(rec.due_amount),
    overdue_amount: num(rec.overdue_amount),
    total_overdue: num(rec.overdue_amount),
    invoiced_pending: r2(pending),
    total_payments: r2(totalPayments),
    invoices,
    payments,
    monthly_breakdown: monthly,
    ...terms(rec, partner),
  };
}

// ─── Sending ─────────────────────────────────────────────────────────────────

function placeholderValues(tplModel: string, rec: Rec | null, partnerName: string, company: CompanyInfo, partnerEmail: string | null) {
  const cur = company.currency ?? "";
  const money = (n: unknown) => `${cur ? `${cur} ` : ""}${num(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const v: Record<string, string> = {
    "object.partner_id.name": partnerName,
    "object.partner_id.display_name": partnerName,
    "object.commercial_partner_id.name": partnerName,
    "object.company_id.name": company.name,
    "object.env.company.name": company.name,
    "user.company_id.name": company.name,
    "company.name": company.name,
    "object.currency_id.name": cur,
    "object.currency_id.symbol": cur,
    "object.company_id.currency_id.name": cur,
    "object.company_id.email": company.email ?? "",
    "object.company_id.phone": company.phone ?? "",
    "object.company_id.website": company.website ?? "",
  };
  if (tplModel === "res.partner") {
    v["object.name"] = partnerName;
    v["object.display_name"] = partnerName;
    v["object.email"] = partnerEmail ?? "";
  } else if (rec) {
    v["object.name"] = String(rec.name ?? partnerName);
    v["object.display_name"] = String(rec.name ?? partnerName);
    v["object.email"] = String(rec.email || partnerEmail || "");
    v["object.partner_id.email"] = partnerEmail ?? "";
    v["object.outstanding_amount"] = money(rec.outstanding_amount);
    v["object.overdue_amount"] = money(rec.overdue_amount);
    v["object.due_amount"] = money(rec.due_amount);
  }
  return v;
}

interface SendInput {
  outstanding_id?: number | null;
  partner_id?: number | null;
  reminder_level?: string;
  custom_note?: string | null;
  custom_subject?: string | null;
  to_emails?: unknown;
  cc_emails?: unknown;
  recipient_email_override?: unknown;
  bypass_skip?: boolean;
  attach_pdf?: boolean;
  dry_run?: boolean;
}

/** Everything a send needs, resolved; also what the preview shows. */
async function prepare(ctx: Ctx, input: SendInput) {
  const { odoo, store } = ctx;
  const settings = await store.settings();
  const tplId = templateFor(settings, input.reminder_level);
  // No Odoo template chosen: the tone picked on the SOA page is enough; Unify Ops writes the email.
  const builtin = tplId === null;

  let rec: Rec | null = null;
  if (input.outstanding_id) rec = await outstanding(odoo, input.outstanding_id);
  else if (input.partner_id) [rec = null] = await odoo.search("partner.outstanding", [["partner_id", "=", input.partner_id]], { fields: OUT_FIELDS, limit: 1 });
  const partnerId = input.partner_id ?? m2oId(rec?.partner_id);
  if (!partnerId) throw new HttpError(422, `${rec?.name ?? "This account"} has no customer linked in Odoo.`);
  let tpl: SoaTemplate = tplId
    ? await loadTemplate(odoo, tplId)
    : { id: 0, name: "", model: rec ? "partner.outstanding" : "res.partner", subject: null, body_html: null, email_to: null, email_cc: null, partner_to: null, has_report: false };

  const resId = tpl.model === "res.partner" ? partnerId : rec?.id;
  if (!resId) throw new HttpError(422, `"${tpl.name}" is an Outstanding template, but customer #${partnerId} has no Outstanding record. Choose a Contact template in SOA settings.`);

  const skipped = await store.listSkipped();
  const isSkipped = SoaStore.isSkipped(skipped, { outstanding_id: rec?.id, partner_id: partnerId, name: (rec?.name as string) ?? null, followup_email: rec?.followup_email });

  const resolved = await resolveRecipients(ctx, settings, { outstanding_id: rec?.id ?? null, outstanding_email: rec?.email, partner_id: partnerId }, {
    to: input.to_emails,
    cc: input.cc_emails,
    override: input.recipient_email_override,
  });

  const comp = await company(odoo);
  const statement = await partnerStatement(odoo, partnerId, comp.currency ?? "");
  const attachPdf = input.attach_pdf === false ? false : builtin ? settings.attach_pdf !== "never" : settings.attach_pdf === "always" || (settings.attach_pdf === "auto" && !tpl.has_report);
  const values = placeholderValues(tpl.model, rec, statement.partner_name, comp, statement.partner_email);
  let recipients = resolved;
  if (builtin) {
    const cur = comp.currency ?? "";
    const amount = (n: unknown) => num(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const overdue = rec ? num(rec.overdue_amount) : 0;
    const email = toneEmail(input.reminder_level ? levelOf(input.reminder_level) : undefined, {
      customer: statement.partner_name,
      company: comp.name,
      currency: cur,
      outstanding: amount(rec ? rec.outstanding_amount : statement.total_residual),
      overdue: overdue > 0 ? amount(overdue) : null,
      statementDate: statement.statement_date,
      pdfAttached: attachPdf,
    });
    tpl = { ...tpl, name: `${email.name} (Unify Ops wording)`, subject: email.subject, body_html: email.body_html };
    // There's no template to supply recipients, so fall back to the customer's own address.
    if (!recipients.to.length) {
      recipients = { ...recipients, to: parseEmails(rec?.email ?? statement.partner_email), template_default: false };
    }
  }
  return { settings, tpl, builtin, rec, partnerId, resId, recipients, isSkipped, comp, statement, attachPdf, values };
}

function noteHtml(note: string) {
  const esc = note.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\n/g, "<br/>");
  return `<div style="background-color:#EBF8FF;border-left:4px solid #3182CE;padding:10px 14px;margin:10px 0;font-size:13px;color:#2B6CB0;"><strong>Special note from Accounts:</strong><br/>${esc}</div>`;
}

async function send(ctx: Ctx, input: SendInput) {
  const p = await prepare(ctx, input);
  const name = String(p.rec?.name ?? p.statement.partner_name);
  if (p.isSkipped && !input.bypass_skip) {
    throw new HttpError(409, `Account '${name}' is set to skip SOA. The email wasn't sent.`);
  }
  let to = p.recipients.to;
  if (!to.length && (input.custom_note || input.custom_subject)) {
    // A note means Unify Ops sends the filled template itself, so it needs an address.
    to = parseEmails(p.rec?.email ?? p.statement.partner_email);
  }
  if (!to.length && (p.builtin || !p.recipients.template_default)) throw new HttpError(400, `No recipient email found for ${name}.`);

  const filename = `Statement_${p.partnerId}_${p.statement.statement_date}.pdf`;
  const attachments = p.attachPdf
    ? [{ name: filename, content_base64: (await statementPdf(p.statement, p.comp)).toString("base64"), res_model: p.tpl.model, res_id: p.resId }]
    : undefined;

  let mailId: number;
  let renderedBy: "odoo" | "unify-ops";
  if (input.custom_note || input.custom_subject || p.builtin) {
    // Odoo's template send has no way to add a note, so the template is filled here and the note added.
    // Without an Odoo template, the tone's own wording is sent the same way.
    const subject = input.custom_subject || fillPlaceholders(p.tpl.subject ?? "Statement of Account", p.values);
    const body = fillPlaceholders(p.tpl.body_html ?? "", p.values) + (input.custom_note ? noteHtml(input.custom_note) : "");
    const sent = await ctx.odoo.sendEmail({ subject, body_html: body, email_to: to.join(", "), email_cc: p.recipients.cc.join(", ") || undefined, attachments });
    mailId = sent.mail_id;
    // Link the email to the record so it shows in its chatter and counts as sent in the audit.
    await ctx.odoo.update("mail.mail", [mailId], { model: p.tpl.model, res_id: p.resId });
    renderedBy = "unify-ops";
  } else {
    const sent = await ctx.odoo.sendTemplate({
      template_id: p.tpl.id,
      res_id: p.resId,
      email_to: to.length ? to.join(", ") : undefined,
      email_cc: p.recipients.cc.length ? p.recipients.cc.join(", ") : undefined,
      attachments,
    });
    mailId = sent.mail_id;
    renderedBy = "odoo";
  }
  await ctx.deps.invalidate();
  const summary = to.length ? to.join(", ") + (p.recipients.cc.length ? ` (CC: ${p.recipients.cc.join(", ")})` : "") : "the template's recipients";
  return {
    status: "sent",
    outstanding_id: p.rec?.id ?? null,
    partner_id: p.partnerId,
    customer_name: name,
    recipient_email: to.join(", ") || null,
    to_emails: to,
    cc_emails: p.recipients.cc,
    mail_id: mailId,
    template: { id: p.builtin ? null : p.tpl.id, name: p.tpl.name, model: p.tpl.model, builtin: p.builtin },
    rendered_by: renderedBy,
    statement_pdf_attached: !!attachments,
    reminder_level: input.reminder_level ?? "standard",
    outstanding_balance: p.rec ? num(p.rec.outstanding_amount) : p.statement.total_residual,
    message: `Sent "${p.tpl.name}" to ${name} (${summary}).`,
  };
}

async function preview(ctx: Ctx, input: SendInput) {
  const p = await prepare(ctx, input);
  const subject = input.custom_subject || fillPlaceholders(p.tpl.subject ?? "", p.values);
  const body = fillPlaceholders(p.tpl.body_html ?? "", p.values) + (input.custom_note ? noteHtml(input.custom_note) : "");
  return {
    preview: true,
    note: p.builtin
      ? "No Odoo template is chosen in SOA settings, so this tone's own wording is sent, exactly as shown."
      : "Preview: Unify Ops fills the template's common fields itself. Odoo fills the real email when it's sent, so details may differ. Fields shown as [expression] are filled by Odoo.",
    template: { id: p.builtin ? null : p.tpl.id, name: p.tpl.name, model: p.tpl.model, builtin: p.builtin },
    res_id: p.resId,
    customer_name: String(p.rec?.name ?? p.statement.partner_name),
    subject,
    body_html: body,
    to_emails: p.recipients.to,
    cc_emails: p.recipients.cc,
    to_is_template_default: p.recipients.template_default && !p.recipients.to.length,
    template_recipients: { partner_to: p.tpl.partner_to, email_to: p.tpl.email_to, email_cc: p.tpl.email_cc },
    recipient_rule: p.recipients.rule,
    statement_pdf_attached: p.attachPdf,
    template_attaches_report: p.tpl.has_report,
    is_skipped: p.isSkipped,
    total_due: p.statement.total_residual,
  };
}

// ─── Settings ────────────────────────────────────────────────────────────────

async function validateSettings(odoo: OdooPage, current: SoaSettings, body: Record<string, unknown>): Promise<SoaSettings> {
  const next: SoaSettings = {
    ...current,
    level_templates: { ...current.level_templates },
    partner_type_overrides: { ...current.partner_type_overrides },
  };
  const id = (v: unknown, what: string) => {
    if (v === null) return null;
    if (typeof v !== "number" || !Number.isInteger(v) || v <= 0) throw new HttpError(400, `${what} must be a template id or null.`);
    return v;
  };
  if ("template_id" in body) next.template_id = id(body.template_id, "template_id");
  if ("level_templates" in body) {
    const lt = body.level_templates;
    if (!lt || typeof lt !== "object") throw new HttpError(400, "level_templates must be an object.");
    for (const [k, v] of Object.entries(lt)) {
      if (!REMINDER_LEVELS.includes(k as ReminderLevel)) throw new HttpError(400, `Unknown reminder level "${k}". Use ${REMINDER_LEVELS.join(", ")}.`);
      const t = id(v, `level_templates.${k}`);
      if (t === null) delete next.level_templates[k as ReminderLevel];
      else next.level_templates[k as ReminderLevel] = t;
    }
  }
  if ("to_source" in body) {
    if (!TO_SOURCES.includes(body.to_source as never)) throw new HttpError(400, `to_source must be one of ${TO_SOURCES.join(", ")}.`);
    next.to_source = body.to_source as SoaSettings["to_source"];
  }
  for (const k of ["split_extra_to_cc", "include_invoice_contacts", "cc_salesperson"] as const) {
    if (k in body) {
      if (typeof body[k] !== "boolean") throw new HttpError(400, `${k} must be true or false.`);
      next[k] = body[k] as boolean;
    }
  }
  if ("cc_fixed" in body) {
    const list = parseEmails(body.cc_fixed);
    const raw = Array.isArray(body.cc_fixed) ? body.cc_fixed : typeof body.cc_fixed === "string" ? body.cc_fixed.split(/[;,\n]+/).filter((s) => s.trim()) : null;
    if (!raw || raw.length !== list.length) throw new HttpError(400, "cc_fixed must be a list of email addresses.");
    next.cc_fixed = list;
  }
  if ("attach_pdf" in body) {
    if (!["auto", "always", "never"].includes(String(body.attach_pdf))) throw new HttpError(400, "attach_pdf must be auto, always or never.");
    next.attach_pdf = body.attach_pdf as SoaSettings["attach_pdf"];
  }
  if ("partner_type_swapped" in body) {
    if (typeof body.partner_type_swapped !== "boolean") throw new HttpError(400, "partner_type_swapped must be true or false.");
    next.partner_type_swapped = body.partner_type_swapped;
  }
  if ("partner_type_overrides" in body) {
    const raw = body.partner_type_overrides;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new HttpError(400, "partner_type_overrides must map contact ids to debtor or creditor.");
    const out: SoaSettings["partner_type_overrides"] = {};
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      const type = typeof v === "string" ? v : (v as { type?: unknown } | null)?.type;
      if (!/^[1-9]\d*$/.test(k) || (type !== "debtor" && type !== "creditor")) {
        throw new HttpError(400, "partner_type_overrides must map contact ids to debtor or creditor.");
      }
      out[k] = { type, name: "" };
    }
    // Names come from Odoo, so the list stays readable and unknown ids are refused.
    const ids = Object.keys(out).map(Number);
    if (ids.length) {
      const found = await odoo.read("res.partner", ids, ["name"]);
      const names = new Map(found.map((r) => [String(r.id), String(r.name ?? "")]));
      for (const k of Object.keys(out)) {
        if (!names.has(k)) throw new HttpError(422, `Contact #${k} doesn't exist in Odoo.`);
        out[k]!.name = names.get(k)!;
      }
    }
    next.partner_type_overrides = out;
  }
  const ids = [next.template_id, ...Object.values(next.level_templates)].filter((x): x is number => typeof x === "number");
  for (const t of new Set(ids)) await loadTemplate(odoo, t);
  return next;
}

type TemplateName = { id: number; name: string; model: string };
async function describeSettings(
  odoo: OdooPage,
  s: SoaSettings,
  readNames: (ids: number[]) => Promise<TemplateName[]> = async (ids) =>
    (await odoo.read("mail.template", ids, ["name", "model"])).map((t) => ({ id: t.id, name: String(t.name), model: String(t.model) })),
) {
  const ids = [...new Set([s.template_id, ...Object.values(s.level_templates)].filter((x): x is number => typeof x === "number"))];
  let names = new Map<number, TemplateName>();
  if (ids.length) {
    try {
      names = new Map((await readNames(ids)).map((t) => [t.id, t]));
    } catch {
      // Names are a convenience; the ids are still returned.
    }
  }
  return {
    settings: s,
    template: s.template_id ? (names.get(s.template_id) ?? { id: s.template_id, name: null, model: null }) : null,
    level_templates: Object.fromEntries(REMINDER_LEVELS.map((l) => {
      const t = s.level_templates[l];
      return [l, t ? (names.get(t) ?? { id: t, name: null, model: null }) : null];
    })),
    ready: !!s.template_id,
    options: {
      to_source: TO_SOURCES,
      reminder_levels: REMINDER_LEVELS,
      attach_pdf: ["auto", "always", "never"],
      template_models: SOA_TEMPLATE_MODELS,
    },
  };
}

// ─── Batch jobs ──────────────────────────────────────────────────────────────

interface BatchJob {
  job_id: string;
  status: "queued" | "in_progress" | "completed" | "failed";
  dry_run: boolean;
  result: unknown;
  error: string | null;
}
const jobs = new Map<string, BatchJob>();

async function sendForPartner(ctx: Ctx, partnerId: number, body: Record<string, unknown>) {
  const now = new Date().toISOString();
  const dry = truthy(body.dry_run);
  try {
    const p = await prepare(ctx, {
      partner_id: partnerId,
      recipient_email_override: body.recipient_email,
      cc_emails: body.cc_emails ?? undefined,
      attach_pdf: body.attach_pdf === false ? false : undefined,
    });
    const base = { partner_id: partnerId, partner_name: p.statement.partner_name, total_due: p.statement.total_residual, invoices_count: p.statement.invoices.length, timestamp: now };
    const to = p.recipients.to.join(", ") || null;
    if (!to && !p.recipients.template_default) return { ...base, recipient_email: null, status: "skipped", message: "No email address for this customer in Odoo and none given." };
    if (p.isSkipped) return { ...base, recipient_email: to, status: "skipped", message: `SOA skipped: account '${p.statement.partner_name}' is set to skip SOA.` };
    if (dry) return { ...base, recipient_email: to, status: "simulated", message: `[DRY-RUN] Statement ready. It would go to ${to ?? "the template's recipients"}.` };
    const r = await send(ctx, {
      partner_id: partnerId,
      custom_note: (body.custom_message as string) || null,
      recipient_email_override: body.recipient_email,
      cc_emails: body.cc_emails ?? undefined,
      attach_pdf: body.attach_pdf === false ? false : undefined,
    });
    return { ...base, recipient_email: r.recipient_email, status: "sent", message: `SOA email sent (Odoo mail ${r.mail_id}).` };
  } catch (err) {
    if (err instanceof HttpError && err.status === 409 && err.message.startsWith("Choose")) throw err;
    return { partner_id: partnerId, partner_name: `Partner #${partnerId}`, recipient_email: (body.recipient_email as string) ?? null, status: "failed", total_due: 0, invoices_count: 0, message: `Error: ${(err as Error).message}`, timestamp: now };
  }
}

async function runBatch(ctx: Ctx, body: Record<string, unknown>) {
  let ids = Array.isArray(body.partner_ids) ? (body.partner_ids as unknown[]).map(Number).filter((n) => Number.isInteger(n) && n > 0) : [];
  if (!ids.length) {
    const list = await customersWithBalance(ctx.odoo, {
      min_due: body.min_due_amount === undefined ? 1 : num(body.min_due_amount),
      only_overdue: truthy(body.only_overdue),
      limit: Math.max(1, Math.min(1000, body.limit === undefined ? 50 : num(body.limit))),
    });
    ids = list.map((c) => c.id);
  }
  // Fail fast, before any customer, when there's no template.
  templateFor(await ctx.store.settings(), undefined);
  const single = { attach_pdf: body.attach_pdf, dry_run: body.dry_run };
  const results: Awaited<ReturnType<typeof sendForPartner>>[] = [];
  for (const id of ids) results.push(await sendForPartner(ctx, id, single));
  const count = (...s: string[]) => results.filter((r) => s.includes(r.status)).length;
  return {
    total_requested: ids.length,
    total_processed: results.length,
    successful_count: count("sent", "simulated"),
    failed_count: count("failed"),
    skipped_count: count("skipped"),
    dry_run: truthy(body.dry_run),
    results,
  };
}

// ─── Routes ──────────────────────────────────────────────────────────────────

export async function registerSoaPages(app: FastifyInstance, deps: PageDeps): Promise<void> {
  const handle = (fn: Handler) => async (req: FastifyRequest, reply: FastifyReply) => {
    const odoo = deps.odoo(req, reply);
    if (!odoo) return reply;
    const ctx: Ctx = { odoo, store: new SoaStore(deps.dataDir, deps.sourceId() ?? "none"), deps };
    try {
      return await fn(ctx, req, reply);
    } catch (err) {
      if (err instanceof HttpError) return reply.code(err.status).send({ detail: err.message });
      if (err instanceof NotFound) return reply.code(404).send({ detail: err.message });
      return odooError(reply, err);
    }
  };
  const q = (req: FastifyRequest) => (req.query ?? {}) as Record<string, string | undefined>;
  const p = (req: FastifyRequest) => (req.params ?? {}) as Record<string, string>;
  const b = (req: FastifyRequest) => ((req.body && typeof req.body === "object" ? req.body : {}) as Record<string, unknown>);
  const intParam = (v: string | undefined, what = "id") => {
    const n = Number(v);
    if (!Number.isInteger(n) || n <= 0) throw new HttpError(400, `${what} must be a positive whole number.`);
    return n;
  };

  const auditOpts = (query: Record<string, string | undefined>) => {
    const date = query.date?.trim();
    const target = date && !["none", "null", "undefined"].includes(date.toLowerCase()) ? date : query.period?.trim() || "this_month";
    const type = query.debitor_only === "false" ? "all" : query.partner_type ?? "debtor";
    if (!["debtor", "creditor", "all"].includes(type)) throw new HttpError(400, "partner_type must be debtor, creditor or all.");
    return {
      min_balance: query.min_balance === undefined || query.min_balance === "" ? 0.01 : num(query.min_balance),
      target,
      min_invoice_age_days: query.min_invoice_age_days === undefined ? 30 : Math.trunc(num(query.min_invoice_age_days)),
      partner_type: type,
    };
  };
  const periodKey = (t: string) => {
    const period = resolvePeriod(t);
    return period === "this_month" ? today().slice(0, 7) : period === "today" ? today() : period;
  };

  // ── SOA settings and templates (new) ──

  // Template lists and names come from temporary storage like every page; ?refresh=true goes live.
  const templatesFor = (odoo: OdooPage, req: FastifyRequest, reply: FastifyReply, models: string[] | "all") =>
    deps.cached(req, reply, `soa-templates:${models === "all" ? "all" : [...models].sort().join(",")}`, () => listTemplates(odoo, models));

  app.get("/api/soa/settings", handle(async ({ odoo, store }, req, reply) =>
    describeSettings(odoo, await store.settings(), async (ids) => {
      const all = await templatesFor(odoo, req, reply, "all");
      const known = all.filter((t) => ids.includes(t.id)).map((t) => ({ id: t.id, name: String(t.name), model: String(t.model) }));
      // A template outside the stored list (e.g. made after the last refresh) is read directly.
      const missing = ids.filter((id) => !known.some((t) => t.id === id));
      if (!missing.length) return known;
      const extra = (await odoo.read("mail.template", missing, ["name", "model"])).map((t) => ({ id: t.id, name: String(t.name), model: String(t.model) }));
      return [...known, ...extra];
    })));

  app.put("/api/soa/settings", handle(async ({ odoo, store }, req) => {
    const next = await validateSettings(odoo, await store.settings(), b(req));
    await store.saveSettings(next);
    await deps.invalidate(); // the audit's To/CC columns follow the rule
    return describeSettings(odoo, next);
  }));

  app.get("/api/soa/templates", handle(async ({ odoo, store }, req, reply) => {
    const m = q(req).models?.trim();
    const models = m === "all" ? "all" : m ? m.split(",").map((s) => s.trim()).filter(Boolean) : SOA_TEMPLATE_MODELS;
    const [stored, settings] = await Promise.all([templatesFor(odoo, req, reply, models), store.settings()]);
    const templates = await withSelected(odoo, stored, settings, models);
    return {
      models,
      selected_template_id: settings.template_id,
      templates: templates.map(({ body_html: _b, ...t }) => ({ ...t, usable_for_soa: SOA_TEMPLATE_MODELS.includes(t.model) })),
    };
  }));

  app.get("/api/soa/preview", handle(async (ctx, req) => {
    const query = q(req);
    if (!query.outstanding_id && !query.partner_id) throw new HttpError(400, "Give outstanding_id or partner_id.");
    return preview(ctx, {
      outstanding_id: query.outstanding_id ? intParam(query.outstanding_id, "outstanding_id") : null,
      partner_id: query.partner_id ? intParam(query.partner_id, "partner_id") : null,
      reminder_level: query.reminder_level,
      custom_note: query.custom_note || null,
    });
  }));

  // ── /api/v1/emails (legacy routers/email_tracker.py) ──

  app.get("/api/v1/emails/audit-outstanding", handle(async (ctx, req, reply) => {
    const o = auditOpts(q(req));
    const key = `audit:${o.min_balance}:${periodKey(o.target)}:${o.min_invoice_age_days}:${o.partner_type}`;
    const data = await deps.cached(req, reply, key, () => audit(ctx, o));
    return {
      ...data,
      cache_meta: {
        cached: reply.getHeader("x-unify-cache") === "stored",
        updated_at: String(reply.getHeader("x-unify-fetched-at") ?? new Date().toISOString()),
        // "scheduled" shows as "8:00 AM sync" in the SOA header.
        source: String(reply.getHeader("x-unify-fetched-by") ?? "manual"),
      },
    };
  }));

  app.get("/api/v1/emails/outstanding-lines/:id", handle(async ({ odoo }, req, reply) => {
    const id = intParam(p(req).id);
    return deps.cached(req, reply, `outstanding-lines:${id}`, () => outstandingLines(odoo, id));
  }));

  app.get("/api/v1/emails/monthly-pending/:id", handle(async ({ odoo }, req, reply) => {
    const id = intParam(p(req).id);
    const d = await deps.cached(req, reply, `outstanding-lines:${id}`, () => outstandingLines(odoo, id));
    return {
      outstanding_id: d.outstanding_id, customer_name: d.customer_name, email: d.email,
      outstanding_amount: d.outstanding_amount, total_outstanding: d.outstanding_amount, balance_direction: d.balance_direction,
      overdue_amount: d.overdue_amount, total_overdue: d.overdue_amount, original_amount: d.original_amount,
      invoiced_pending: d.invoiced_pending, total_payments: d.total_payments, monthly_breakdown: d.monthly_breakdown,
      invoices: d.invoices, payments: d.payments, credit_limit: d.credit_limit, credit_terms: d.credit_terms, payment_terms: d.payment_terms,
    };
  }));

  // The Monthly Breakdown tab's statement as a file: ?format=pdf (default) or csv (opens in Excel).
  app.get("/api/v1/emails/monthly-pending/:id/statement", handle(async ({ odoo }, req, reply) => {
    const id = intParam(p(req).id);
    const format = q(req).format ?? "pdf";
    if (format !== "pdf" && format !== "csv") throw new HttpError(400, "format must be pdf or csv.");
    const d = await deps.cached(req, reply, `outstanding-lines:${id}`, () => outstandingLines(odoo, id));
    const comp = await company(odoo);
    const data = d as unknown as MonthlyStatementData;
    const name = monthlyStatementFilename(data, format);
    const body = format === "pdf" ? await monthlyStatementPdf(data, comp) : monthlyStatementCsv(data, comp.currency);
    return reply
      .header("content-type", format === "pdf" ? "application/pdf" : "text/csv; charset=utf-8")
      .header("content-disposition", attachmentDisposition(name))
      .send(body);
  }));

  app.get("/api/v1/emails/check-all-sent", handle(async (ctx, req, reply) => {
    const o = auditOpts({ min_balance: q(req).min_balance });
    const key = `audit:${o.min_balance}:${periodKey(o.target)}:${o.min_invoice_age_days}:${o.partner_type}`;
    const a = await deps.cached(req, reply, key, () => audit(ctx, o));
    return { all_emails_sent: a.all_emails_sent, status_verdict: a.status_verdict, summary: a.summary, not_sent_count: a.not_sent_customers.length, failed_count: a.failed_customers.length };
  }));

  // Lists the user's existing templates and which one each reminder level uses. Nothing is created.
  app.get("/api/v1/emails/reminder-templates", handle(async ({ odoo, store }, req, reply) => {
    const [settings, stored] = await Promise.all([store.settings(), templatesFor(odoo, req, reply, SOA_TEMPLATE_MODELS)]);
    const templates = await withSelected(odoo, stored, settings, SOA_TEMPLATE_MODELS);
    const byId = new Map(templates.map((t) => [t.id, t]));
    const pick = (id: number | null | undefined) => {
      const t = id ? byId.get(id) : undefined;
      return t ? { template_id: t.id, name: t.name, subject: t.subject, model: t.model } : null;
    };
    return {
      available_levels: [...REMINDER_LEVELS],
      templates: Object.fromEntries(REMINDER_LEVELS.map((l) => [l, pick(settings.level_templates[l] ?? settings.template_id)])),
      odoo_templates: templates.map(({ body_html: _b, ...t }) => t),
    };
  }));

  app.post("/api/v1/emails/send-customized-statement", handle(async (ctx, req) => {
    const body = b(req);
    const r = await send(ctx, {
      outstanding_id: intParam(String(body.outstanding_id ?? ""), "outstanding_id"),
      reminder_level: typeof body.reminder_level === "string" ? body.reminder_level : "standard",
      custom_subject: (body.custom_subject as string) || null,
      custom_note: (body.custom_note as string) || null,
      recipient_email_override: body.recipient_email_override,
      to_emails: body.to_emails,
      cc_emails: body.cc_emails,
      bypass_skip: body.bypass_skip === true,
    });
    req.log.info({ detail: `${r.customer_name} (account #${r.outstanding_id ?? "?"}, mail #${r.mail_id})` }, "Statement sent");
    return r;
  }));

  app.put("/api/v1/emails/:id/emails", handle(async ({ odoo, store }, req) => {
    const id = intParam(p(req).id);
    const body = b(req);
    const rec = await outstanding(odoo, id);
    const to = parseEmails(body.to_emails);
    const toLower = new Set(to.map((e) => e.toLowerCase()));
    const cc = parseEmails(body.cc_emails ?? []).filter((e) => !toLower.has(e.toLowerCase()));
    const combined = [...to, ...cc].join(";");
    const partnerId = m2oId(rec.partner_id);
    await store.saveRecipients({ outstanding_id: id, partner_id: partnerId, customer_name: String(rec.name), to_emails: to, cc_emails: cc });
    await odoo.update("partner.outstanding", [id], { email: combined });
    let partnerSaved = true;
    if (partnerId) {
      try {
        await odoo.update("res.partner", [partnerId], { email: combined });
      } catch {
        partnerSaved = false;
      }
    }
    await deps.invalidate();
    return {
      success: true, outstanding_id: id, customer_name: rec.name, email: combined, to_emails: to, cc_emails: cc,
      sql_saved: true, odoo_saved: true, partner_saved: partnerSaved,
      message: `Saved for ${rec.name} (${to.length} To, ${cc.length} CC).`,
    };
  }));

  app.get("/api/v1/emails/recipients/sql", handle(async ({ store }) => store.listRecipients()));

  app.get("/api/v1/emails/recipients/sql/itemized", handle(async ({ store }, req) => {
    const role = q(req).role;
    const rows = (await store.listRecipients()).flatMap((r) => [
      ...r.to_emails.map((email, i) => ({ outstanding_id: r.outstanding_id, partner_id: r.partner_id, customer_name: r.customer_name, email, role: "to", sort_order: i, updated_at: r.updated_at })),
      ...r.cc_emails.map((email, i) => ({ outstanding_id: r.outstanding_id, partner_id: r.partner_id, customer_name: r.customer_name, email, role: "cc", sort_order: i, updated_at: r.updated_at })),
    ]);
    return role ? rows.filter((r) => r.role === role) : rows;
  }));

  app.get("/api/v1/emails/:id/recipients", handle(async ({ store }, req) => {
    const id = intParam(p(req).id);
    const r = await store.getRecipients(id);
    if (!r) throw new HttpError(404, `No saved To/CC for account #${id}.`);
    return r;
  }));

  // Templates already exist in the user's Odoo; nothing is created. Reports what statements use.
  app.post("/api/v1/emails/register-odoo-templates", handle(async ({ odoo, store }) => {
    const s = await store.settings();
    if (!s.template_id) {
      return { status: "needs_template", message: "Unify Ops uses your existing Odoo email templates. Choose the SOA template in SOA settings.", templates: [] };
    }
    const t = await loadTemplate(odoo, s.template_id);
    return { status: "success", message: `Statements are sent with your Odoo template "${t.name}".`, templates: [{ level: "standard", id: t.id, name: t.name, model: t.model, status: "selected" }] };
  }));

  app.post("/api/v1/emails/retry-failed", handle(async ({ odoo }) => {
    const ids = (await odoo.search("mail.mail", [["state", "=", "exception"]], { fields: ["id"], limit: 200 })).map((r) => r.id);
    if (!ids.length) return { status: "success", retried_count: 0, message: "No failed emails found." };
    await odoo.update("mail.mail", ids, { state: "outgoing", failure_reason: false });
    await odoo.action("mail.mail", "send", ids);
    await deps.invalidate();
    return { status: "success", retried_count: ids.length, mail_ids: ids, message: `Retried ${ids.length} emails.` };
  }));

  app.post("/api/v1/emails/flush-queue", handle(async ({ odoo }) => {
    let message: string;
    try {
      await odoo.action("mail.mail", "process_email_queue");
      message = "Odoo is sending the outgoing mail queue.";
    } catch {
      const ids = (await odoo.search("mail.mail", [["state", "=", "outgoing"]], { fields: ["id"], limit: 100 })).map((r) => r.id);
      if (ids.length) await odoo.action("mail.mail", "send", ids);
      message = ids.length ? `Sent ${ids.length} outgoing emails.` : "No outgoing emails waiting.";
    }
    await deps.invalidate();
    return { status: "success", success: true, message };
  }));

  app.get("/api/v1/emails/skipped-accounts", handle(async ({ odoo, store }, req, reply) => {
    const local = await store.listSkipped();
    const seen = new Set(local.map((a) => a.outstanding_id));
    const out = [...local];
    try {
      const off = await deps.cached(req, reply, "skipped-in-odoo", () =>
        odoo.search("partner.outstanding", [["followup_email", "=", false], "|", ["outstanding_amount", ">=", 0.01], ["outstanding_amount", "<=", -0.01]], { fields: ["id", "name", "partner_id", "email"], limit: 500 }));
      for (const r of off) {
        if (seen.has(r.id)) continue;
        seen.add(r.id);
        out.push({ outstanding_id: r.id, partner_id: m2oId(r.partner_id), name: String(r.name), email: (r.email as string) || null, reason: "Send Email turned off in Odoo (followup_email)", skipped_at: null });
      }
    } catch {
      // The local list is still useful when Odoo can't be read.
    }
    return out;
  }));

  const toggleSkip = async ({ odoo, store }: Ctx, id: number, skip: boolean, reason?: string | null) => {
    if (skip) {
      const rec = await outstanding(odoo, id);
      await odoo.update("partner.outstanding", [id], { followup_email: false });
      const entry = await store.skip({
        outstanding_id: id, partner_id: m2oId(rec.partner_id), name: String(rec.name ?? `Account #${id}`),
        email: (rec.email as string) || null, reason: reason || "Manually excluded from automated SOA dispatch",
      });
      await deps.invalidate();
      return { outstanding_id: id, skip: true, status: "skipped", message: `SOA skipped for account #${id} (${entry.name}).` };
    }
    await odoo.update("partner.outstanding", [id], { followup_email: true });
    await store.unskip(id);
    await deps.invalidate();
    return { outstanding_id: id, skip: false, status: "active", message: `SOA turned back on for account #${id}.` };
  };

  app.post("/api/v1/emails/skip-soa", handle(async (ctx, req) => {
    const body = b(req);
    return toggleSkip(ctx, intParam(String(body.outstanding_id ?? ""), "outstanding_id"), body.skip !== false, (body.reason as string) ?? null);
  }));

  app.post("/api/v1/emails/skip-soa/:id", handle(async (ctx, req) => {
    const query = q(req);
    return toggleSkip(ctx, intParam(p(req).id), query.skip === undefined ? true : truthy(query.skip), query.reason ?? null);
  }));

  // ── /api/v1/customers (legacy routers/customers.py) ──

  app.get("/api/v1/customers", handle(async ({ odoo }, req, reply) => {
    const query = q(req);
    const opts = {
      min_due: query.min_due === undefined ? 0.01 : num(query.min_due),
      only_overdue: truthy(query.only_overdue),
      search: query.search || undefined,
      limit: Math.max(1, Math.min(1000, query.limit === undefined ? 100 : Math.trunc(num(query.limit)))),
    };
    return deps.cached(req, reply, `customers:${JSON.stringify(opts)}`, () => customersWithBalance(odoo, opts));
  }));

  app.get("/api/v1/customers/:id/statement", handle(async ({ odoo }, req, reply) => {
    const id = intParam(p(req).id);
    return deps.cached(req, reply, `statement:${id}`, async () => partnerStatement(odoo, id, (await odoo.company()).currency ?? ""));
  }));

  app.get("/api/v1/customers/:id/statement/pdf", handle(async ({ odoo }, req, reply) => {
    const id = intParam(p(req).id);
    const comp = await company(odoo);
    const s = await deps.cached(req, reply, `statement:${id}`, () => partnerStatement(odoo, id, comp.currency ?? ""));
    const pdf = await statementPdf(s, comp);
    return reply
      .header("content-type", "application/pdf")
      .header("content-disposition", `inline; filename="Statement_${id}_${s.statement_date}.pdf"`)
      .send(pdf);
  }));

  // Preview of the statement email: JSON with ?format=json, otherwise an HTML page marked as a preview.
  app.get("/api/v1/customers/:id/statement/email-preview", handle(async (ctx, req, reply) => {
    const query = q(req);
    const pv = await preview(ctx, { partner_id: intParam(p(req).id), reminder_level: query.reminder_level, custom_note: query.custom_message || null });
    if (query.format === "json") return pv;
    const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    const to = pv.to_emails.length ? pv.to_emails.join(", ") : `Template default (${pv.template_recipients.partner_to || pv.template_recipients.email_to || "the template's recipients"})`;
    const html = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Preview: ${esc(pv.subject)}</title></head>
<body style="font-family:system-ui,sans-serif;background:#f1f5f9;margin:0;padding:24px">
<div style="max-width:720px;margin:0 auto;background:#fff;border-radius:10px;overflow:hidden;border:1px solid #e2e8f0">
<div style="background:#fffbeb;border-bottom:1px solid #fde68a;padding:10px 16px;font-size:12.5px;color:#92400e">${esc(pv.note)}</div>
<div style="padding:14px 16px;font-size:13px;color:#334155;border-bottom:1px solid #e2e8f0;line-height:1.6">
<div><b>Template:</b> ${esc(pv.template.name)}</div><div><b>To:</b> ${esc(to)}</div><div><b>CC:</b> ${esc(pv.cc_emails.join(", ") || "None")}</div>
<div><b>Subject:</b> ${esc(pv.subject)}</div><div><b>Statement PDF:</b> ${pv.statement_pdf_attached ? "attached by Unify Ops" : pv.template_attaches_report ? "attached by the template's report" : "not attached"}</div></div>
<div style="padding:16px">${pv.body_html}</div></div></body></html>`;
    return reply.header("content-type", "text/html; charset=utf-8").send(html);
  }));

  // ── /api/v1/soa (legacy routers/soa.py) ──

  app.post("/api/v1/soa/send/:partnerId", handle(async (ctx, req) => {
    const r = await sendForPartner(ctx, intParam(p(req).partnerId, "partner_id"), b(req));
    if (r.status === "failed") throw new HttpError(500, r.message);
    return r;
  }));

  app.post("/api/v1/soa/send-batch", handle(async (ctx, req) => runBatch(ctx, b(req))));

  app.post("/api/v1/soa/send-batch/background", handle(async (ctx, req, reply) => {
    const body = b(req);
    templateFor(await ctx.store.settings(), undefined);
    const job: BatchJob = { job_id: randomUUID(), status: "queued", dry_run: truthy(body.dry_run), result: null, error: null };
    jobs.set(job.job_id, job);
    void (async () => {
      job.status = "in_progress";
      try {
        job.result = await runBatch(ctx, body);
        job.status = "completed";
      } catch (err) {
        job.status = "failed";
        job.error = (err as Error).message;
      }
    })();
    return reply.code(202).send({ job_id: job.job_id, status: "queued", check_status_url: `/api/v1/soa/batch-jobs/${job.job_id}` });
  }));

  app.get("/api/v1/soa/batch-jobs/:jobId", async (req, reply) => {
    const job = jobs.get(p(req).jobId!);
    if (!job) return reply.code(404).send({ detail: "Batch job not found." });
    return job;
  });
}

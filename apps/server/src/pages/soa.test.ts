import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import Fastify from "fastify";
import { TempStore } from "../cache.ts";
import { makePageDeps, type Domain, type OdooPage, type Rec } from "./odoo.ts";
import { registerSoaPages, fillPlaceholders } from "./soa.ts";
import { attachmentDisposition } from "./soa-monthly-statement.ts";
import { odooUtc, periodRange } from "./soa-statement.ts";

type Call = { op: string; model?: string; ids?: number[]; values?: Record<string, unknown>; args?: unknown };

/** Just enough Odoo for the SOA pages: a few records and a domain matcher. */
class FakeOdoo implements OdooPage {
  calls: Call[] = [];
  data: Record<string, Rec[]>;
  constructor(data: Record<string, Rec[]>) {
    this.data = data;
  }
  private match(rec: Rec, domain: Domain): boolean {
    // Supports AND of leaves plus a leading "|" pair (the subject filter).
    const items = [...domain];
    const leaf = (l: unknown) => {
      const [f, op, v] = l as [string, string, unknown];
      const x = rec[f];
      const id = Array.isArray(x) ? x[0] : x;
      switch (op) {
        case "=": return id === v || (v === false && (x === false || x === undefined));
        case ">=": return Number(x) >= Number(v);
        case "<=": return Number(x) <= Number(v);
        case "<": return String(x) < String(v);
        case "in": return (v as unknown[]).includes(id);
        case "ilike": return String(x ?? "").toLowerCase().includes(String(v).toLowerCase());
        default: throw new Error(`fake: op ${op}`);
      }
    };
    while (items.length) {
      const it = items.shift();
      if (it === "&") continue; // AND is the default
      if (it === "|") {
        const a = items.shift();
        const b = items.shift();
        if (!leaf(a) && !leaf(b)) return false;
      } else if (!leaf(it)) return false;
    }
    return true;
  }
  async search<T extends Rec = Rec>(model: string, domain: Domain, opts: { limit?: number } = {}): Promise<T[]> {
    this.calls.push({ op: "search", model, args: domain });
    return (this.data[model] ?? []).filter((r) => this.match(r, domain)).slice(0, opts.limit ?? 2000) as T[];
  }
  searchAll<T extends Rec = Rec>(model: string, domain: Domain): Promise<T[]> {
    return this.search<T>(model, domain);
  }
  async read<T extends Rec = Rec>(model: string, ids: number[]): Promise<T[]> {
    return (this.data[model] ?? []).filter((r) => ids.includes(r.id)) as T[];
  }
  async count(model: string, domain: Domain) {
    return (await this.search(model, domain)).length;
  }
  async group(): Promise<Record<string, unknown>[]> {
    throw new Error("fake: group");
  }
  async fields(model: string): Promise<Record<string, Record<string, unknown>>> {
    if (model === "mail.template") return { name: {}, model: {}, subject: {}, body_html: {}, email_to: {}, email_cc: {}, partner_to: {}, report_template_ids: {} };
    if (model === "partner.outstanding") return { is_debtor: { type: "boolean", string: "Debtor" } };
    return {};
  }
  async serverInfo() {
    return { version: 18, server_version: "18.0", uid: 2, database: "test" };
  }
  async company() {
    return { id: 1, name: "Acme Gases LLC", currency: "AED", logo_png_base64: null, email: "accounts@acme.test" };
  }
  async create(model: string, values: Record<string, unknown>) {
    this.calls.push({ op: "create", model, values });
    return 99;
  }
  async update(model: string, ids: number[], values: Record<string, unknown>) {
    this.calls.push({ op: "update", model, ids, values });
    for (const r of this.data[model] ?? []) if (ids.includes(r.id)) Object.assign(r, values);
  }
  async remove(model: string, ids: number[]) {
    this.calls.push({ op: "remove", model, ids });
  }
  async action(model: string, method: string, ids?: number[]) {
    this.calls.push({ op: "action", model, ids, args: method });
    return true;
  }
  async sendEmail(mail: Parameters<OdooPage["sendEmail"]>[0]) {
    this.calls.push({ op: "sendEmail", args: mail });
    return { mail_id: 501, attachment_ids: (mail.attachments ?? []).map((_, i) => 600 + i) };
  }
  async writeOff(): Promise<never> {
    throw new Error("not used");
  }
  async uploadAttachments(files: { name: string }[]) {
    this.calls.push({ op: "uploadAttachments", args: files });
    return files.map((_, i) => 800 + i);
  }
  async sendTemplate(mail: Parameters<OdooPage["sendTemplate"]>[0]) {
    this.calls.push({ op: "sendTemplate", args: mail });
    return { mail_id: 502, template_id: mail.template_id, template_model: "res.partner", attachment_ids: (mail.attachments ?? []).map((_, i) => 700 + i) };
  }
}

function fixture() {
  const today = new Date();
  const ymd = (d: Date) => d.toISOString().slice(0, 10);
  // Mid-bucket (31–60 days), so the UTC date here vs the local date in the app can't shift it.
  const old = ymd(new Date(today.getTime() - 45 * 86_400_000));
  return new FakeOdoo({
    "partner.outstanding": [
      { id: 10, name: "Alpha Trading", partner_id: [100, "Alpha Trading"], email: "ap@alpha.test;boss@alpha.test", is_debtor: true, original_amount: 500, outstanding_amount: 400, due_amount: 0, overdue_amount: 400, outstanding_lines: [1, 2], followup_email: true, followup_schedule: "30" },
      { id: 11, name: "Beta Foods", partner_id: [101, "Beta Foods"], email: "pay@beta.test", is_debtor: true, original_amount: 90, outstanding_amount: 90, due_amount: 90, overdue_amount: 0, outstanding_lines: [3], followup_email: true },
      { id: 12, name: "Vendor Co", partner_id: [102, "Vendor Co"], email: "v@vendor.test", is_debtor: false, original_amount: 50, outstanding_amount: 50, overdue_amount: 0, outstanding_lines: [], followup_email: true },
      // What you owe a vendor: Odoo keeps it negative.
      { id: 13, name: "Gas Supplier", partner_id: [104, "Gas Supplier"], email: "ar@supplier.test", is_debtor: false, original_amount: -1000, outstanding_amount: -700, due_amount: -200, overdue_amount: -500, outstanding_lines: [4, 5, 6, 7, 8], followup_email: true },
    ],
    "partner.outstanding.line": [
      { id: 1, name: "INV/2026/0001", date: old, due_date: old, days: -30, invoice_amount: 500, outstanding_amount: 500 },
      { id: 2, name: "PBNK1/2026/0001", date: old, due_date: old, days: 0, invoice_amount: -100, outstanding_amount: -100 },
      { id: 3, name: "INV/2026/0002", date: ymd(today), due_date: ymd(today), days: 20, invoice_amount: 90, outstanding_amount: 90 },
      { id: 4, name: "BILL/2026/0001", date: old, due_date: old, days: -15, invoice_amount: -800, outstanding_amount: -800 },
      { id: 5, name: "BILL/2026/0002", date: ymd(today), due_date: ymd(today), days: 30, invoice_amount: -200, outstanding_amount: -200 },
      { id: 6, name: "PBNK1/2026/0002", date: old, due_date: old, days: 0, invoice_amount: 300, outstanding_amount: 300 },
      // Reconciled already: Odoo keeps them at 0 until its next rebuild.
      { id: 7, name: "PBNK1/2026/0003", date: old, due_date: old, days: 0, invoice_amount: 2646.26, outstanding_amount: 0 },
      { id: 8, name: "MISC/2026/08/0008", date: old, due_date: old, days: 0, invoice_amount: -113.59, outstanding_amount: 0 },
    ],
    "res.partner": [
      { id: 100, name: "Alpha Trading", email: "ap@alpha.test", user_id: [7, "Sam"], credit_limit: 1000, property_payment_term_id: [3, "30 Days"], street: "1 Road", city: "Dubai", country_id: [2, "UAE"], vat: "100" },
      { id: 101, name: "Beta Foods", email: "pay@beta.test", user_id: false },
      { id: 103, name: "Alpha Billing", email: "billing@alpha.test", parent_id: [100, "Alpha Trading"], type: "invoice" },
    ],
    "res.users": [{ id: 7, email: "sam@acme.test" }],
    "account.move": [
      { id: 900, partner_id: [100, "Alpha Trading"], name: "INV/2026/0001", invoice_date: old, invoice_date_due: old, amount_total: 500, amount_residual: 400, currency_id: [130, "AED"], state: "posted", payment_state: "partial", move_type: "out_invoice" },
    ],
    "mail.message": [
      // Odoo's datetimes are UTC: "now" is in this month and today on this machine's calendar, whatever its time zone.
      { id: 50, model: "partner.outstanding", res_id: 11, subject: "Outstanding Statement of Account", date: odooUtc(today), notification_ids: [70] },
    ],
    "mail.notification": [{ id: 70, notification_status: "sent" }],
    "mail.mail": [{ id: 80, state: "exception", model: "res.partner", res_id: 1 }],
    "mail.template": [
      { id: 35, name: "Customer Statement", model: "res.partner", subject: "Statement for {{ object.name }}", body_html: '<p>Dear <t t-out="object.name or \'\'"/>, from <t t-out="object.company_id.name"/>. <t t-out="object.mystery"/></p>', partner_to: "{{ object.id }}", report_template_ids: [] },
      { id: 25, name: "Partner Outstanding: Sending", model: "partner.outstanding", subject: "Outstanding Statement", body_html: "<p>${object.partner_id.name} owes ${object.outstanding_amount}</p>", email_to: "${object.email or object.partner_id.email}", report_template_ids: [627] },
      { id: 40, name: "Invoice", model: "account.move", subject: "Invoice", body_html: "", report_template_ids: [] },
    ],
  });
}

async function setup(odoo = fixture()) {
  const dir = await mkdtemp(path.join(tmpdir(), "soa-test-"));
  const app = Fastify();
  const store = new TempStore(dir);
  const deps = makePageDeps({
    manager: {} as never,
    sources: { activeOdoo: () => ({ id: "src1", label: "Odoo", serverId: "mcp-src1" }) },
    store,
    dataDir: dir,
    odoo: () => odoo,
  });
  await registerSoaPages(app, deps);
  await app.ready();
  return { app, odoo, dir, close: async () => { await app.close(); await rm(dir, { recursive: true, force: true }); } };
}

test("audit-outstanding sorts accounts into delivered, unsent and current, and stores the result", async () => {
  const t = await setup();
  try {
    const res = await t.app.inject({ url: "/api/v1/emails/audit-outstanding?partner_type=debtor&period=this_month&min_invoice_age_days=30" });
    assert.equal(res.statusCode, 200);
    const a = res.json();
    assert.equal(a.summary.total_outstanding_customers, 2, "the vendor is filtered out by the debtor flag");
    assert.deepEqual(a.delivered_customers.map((c: Rec) => c.outstanding_id), [11]);
    assert.deepEqual(a.not_sent_customers.map((c: Rec) => c.outstanding_id), [10]);
    const alpha = a.not_sent_customers[0];
    assert.deepEqual([alpha.to_emails, alpha.cc_emails], [["ap@alpha.test"], ["boss@alpha.test"]], "first address in To, the rest in CC");
    assert.equal(alpha.credit_limit, 1000);
    assert.equal(alpha.payment_terms, "30 Days");
    assert.equal(alpha.credit_terms, "Monthly (30d)");
    assert.equal(a.cache_meta.cached, false);
    assert.ok(a.status_verdict.startsWith("CYCLE STATUS"));

    const again = (await t.app.inject({ url: "/api/v1/emails/audit-outstanding?partner_type=debtor&period=this_month&min_invoice_age_days=30" })).json();
    assert.equal(again.cache_meta.cached, true, "second read comes from temporary storage");
  } finally {
    await t.close();
  }
});

test("outstanding lines split invoices from payments and group by month", async () => {
  const t = await setup();
  try {
    const d = (await t.app.inject({ url: "/api/v1/emails/monthly-pending/10" })).json();
    assert.equal(d.invoices.length, 1);
    assert.equal(d.payments.length, 1);
    assert.equal(d.payments[0].method, "Bank Transfer");
    assert.equal(d.total_payments, 100);
    assert.equal(d.monthly_breakdown[0].total_pending, 500);
    assert.equal(d.monthly_breakdown[0].percentage_of_total, 100);
    assert.equal((await t.app.inject({ url: "/api/v1/emails/outstanding-lines/999" })).statusCode, 404);
  } finally {
    await t.close();
  }
});

test("creditors: what you owe (negative in Odoo) is listed, as a positive amount to pay", async () => {
  const t = await setup();
  try {
    const a = (await t.app.inject({ url: "/api/v1/emails/audit-outstanding?partner_type=creditor&period=this_month&min_invoice_age_days=30" })).json();
    const all = [...a.delivered_customers, ...a.failed_customers, ...a.not_sent_customers, ...a.current_customers, ...a.skipped_customers];
    // This fake Odoo has only a debtor flag, so "creditor" can't narrow the list: check the accounts themselves.
    assert.ok(all.some((c: Rec) => c.outstanding_id === 13), "the negative balance isn't dropped");
    assert.deepEqual(a.not_sent_customers.map((c: Rec) => c.outstanding_id), [13, 10], "biggest balance first, whichever way it's owed");
    const supplier = all.find((c: Rec) => c.outstanding_id === 13);
    assert.deepEqual([supplier.outstanding_balance, supplier.overdue_amount, supplier.due_amount, supplier.balance_direction], [700, 500, 200, "payable"]);
    assert.equal(supplier.status, "unsent", "overdue bills count as overdue");
    assert.equal(all.find((c: Rec) => c.outstanding_id === 12).balance_direction, "receivable");

    const debtors = (await t.app.inject({ url: "/api/v1/emails/audit-outstanding?partner_type=debtor&period=this_month&min_invoice_age_days=30" })).json();
    assert.equal(debtors.summary.total_outstanding_customers, 2, "debtors unchanged");

    const d = (await t.app.inject({ url: "/api/v1/emails/monthly-pending/13" })).json();
    assert.deepEqual(d.invoices.map((i: Rec) => [i.invoice_number, i.outstanding_amount]), [["BILL/2026/0001", 800], ["BILL/2026/0002", 200]], "bills are the invoices; settled lines are left out");
    assert.deepEqual(d.payments.map((p: Rec) => [p.payment_number, p.amount]), [["PBNK1/2026/0002", 300]]);
    assert.equal(d.outstanding_amount, 700);
    assert.equal(d.balance_direction, "payable");
    assert.equal(d.monthly_breakdown.reduce((s: number, m: Rec) => s + Number(m.total_pending), 0), 1000);
  } finally {
    await t.close();
  }
});

test("monthly statement downloads as a PDF or a CSV split by month", async () => {
  const t = await setup();
  try {
    const pdf = await t.app.inject({ url: "/api/v1/emails/monthly-pending/10/statement" });
    assert.equal(pdf.statusCode, 200);
    assert.equal(pdf.headers["content-type"], "application/pdf");
    assert.match(String(pdf.headers["content-disposition"]), /^attachment; filename="Monthly_Statement_Alpha_Trading_10_\d{4}-\d{2}-\d{2}\.pdf"; filename\*=UTF-8''Monthly_Statement_Alpha_Trading_10_\d{4}-\d{2}-\d{2}\.pdf$/);
    assert.equal(pdf.rawPayload.subarray(0, 5).toString(), "%PDF-");

    const csv = await t.app.inject({ url: "/api/v1/emails/monthly-pending/10/statement?format=csv" });
    assert.equal(csv.statusCode, 200);
    assert.match(String(csv.headers["content-type"]), /^text\/csv/);
    const lines = csv.body.replace(/^\uFEFF/, "").split("\r\n");
    assert.ok(lines.includes("Customer,Alpha Trading"));
    assert.ok(lines.includes("Currency,AED"));
    assert.ok(lines.some((l) => /^[A-Z][a-z]+ \d{4},INV\/2026\/0001,.*,Overdue \(30d\),500\.00,500\.00,500\.00,500\.00$/.test(l)), "invoice row under its month");
    assert.ok(lines.some((l) => /^[A-Z][a-z]+ \d{4} total,1 invoice,,,,500\.00,500\.00,500\.00,500\.00$/.test(l)), "month subtotal");
    assert.ok(lines.includes("Total,,,,,500.00,500.00,500.00,500.00"));
    assert.ok(lines.some((l) => l.startsWith("PBNK1/2026/0001,") && l.endsWith(",Bank Transfer,100.00")), "payments listed");

    assert.equal((await t.app.inject({ url: "/api/v1/emails/monthly-pending/10/statement?format=xlsx" })).statusCode, 400);
    assert.equal((await t.app.inject({ url: "/api/v1/emails/monthly-pending/999/statement" })).statusCode, 404);
  } finally {
    await t.close();
  }
});

test("periods follow this machine's calendar, as UTC ranges for Odoo's datetimes", () => {
  // Just after midnight on 1 January, local time: in UTC+4 that's still 31 December in Odoo.
  const now = new Date(2027, 0, 1, 0, 30);
  const jan = periodRange("this_month", now)!;
  assert.deepEqual(jan, { from: odooUtc(new Date(2027, 0, 1)), to: odooUtc(new Date(2027, 1, 1)) });
  const sentNow = odooUtc(now);
  assert.ok(sentNow >= jan.from && sentNow < jan.to, "an email sent now counts in this month");
  const dec31 = odooUtc(new Date(2026, 11, 31, 23, 0));
  assert.ok(!(dec31 >= jan.from), "one sent the evening before doesn't");
  assert.deepEqual(periodRange("today", now), { from: odooUtc(new Date(2027, 0, 1)), to: odooUtc(new Date(2027, 0, 2)) });
  assert.deepEqual(periodRange("2026-12", now), { from: odooUtc(new Date(2026, 11, 1)), to: odooUtc(new Date(2027, 0, 1)) });
  assert.deepEqual(periodRange("2026-12-31", now), { from: odooUtc(new Date(2026, 11, 31)), to: odooUtc(new Date(2027, 0, 1)) });
  assert.deepEqual(periodRange("2026", now), { from: odooUtc(new Date(2026, 0, 1)), to: odooUtc(new Date(2027, 0, 1)) });
  assert.equal(periodRange("all", now), null);
});

test("download names in Arabic are sent safely and kept for the browser", () => {
  const name = "Monthly_Statement_شركة_الأمل_10_2026-12-31.pdf";
  const header = attachmentDisposition(name);
  assert.match(header, /^[\x20-\x7e]+$/, "header is ASCII only");
  assert.ok(header.startsWith('attachment; filename="Monthly_Statement_10_2026-12-31.pdf"; '));
  assert.equal(decodeURIComponent(/filename\*=UTF-8''(.+)$/.exec(header)![1]!), name);
  assert.equal(attachmentDisposition('a"b\\c.pdf'), `attachment; filename="abc.pdf"; filename*=UTF-8''a%22b%5Cc.pdf`);
});

test("customer statement reads open invoices with aging, and renders a PDF", async () => {
  const t = await setup();
  try {
    const s = (await t.app.inject({ url: "/api/v1/customers/100/statement" })).json();
    assert.equal(s.partner_name, "Alpha Trading");
    assert.equal(s.total_residual, 400);
    assert.equal(s.aging.days_31_60, 400);
    assert.equal(s.currency_code, "AED");
    const pdf = await t.app.inject({ url: "/api/v1/customers/100/statement/pdf" });
    assert.equal(pdf.headers["content-type"], "application/pdf");
    assert.equal(pdf.rawPayload.subarray(0, 5).toString(), "%PDF-");
  } finally {
    await t.close();
  }
});

test("skip-soa turns off Odoo's flag, persists locally, and drops stored pages", async () => {
  const t = await setup();
  try {
    await t.app.inject({ url: "/api/v1/emails/audit-outstanding" }); // stored
    const res = await t.app.inject({ method: "POST", url: "/api/v1/emails/skip-soa", payload: { outstanding_id: 10, skip: true, reason: "Legal case" } });
    assert.equal(res.statusCode, 200);
    assert.equal(res.json().status, "skipped");
    const write = t.odoo.calls.find((c) => c.op === "update" && c.model === "partner.outstanding")!;
    assert.deepEqual(write.values, { followup_email: false });
    const file = JSON.parse(await readFile(path.join(t.dir, "soa", "src1", "skipped-accounts.json"), "utf8"));
    assert.equal(file[0].reason, "Legal case");

    const a = (await t.app.inject({ url: "/api/v1/emails/audit-outstanding" })).json();
    assert.equal(a.cache_meta.cached, false, "the change dropped the stored audit");
    assert.deepEqual(a.skipped_customers.map((c: Rec) => c.outstanding_id), [10]);
    const listed = (await t.app.inject({ url: "/api/v1/emails/skipped-accounts" })).json();
    assert.deepEqual(listed.map((s: Rec) => s.outstanding_id), [10]);

    await t.app.inject({ method: "POST", url: "/api/v1/emails/skip-soa", payload: { outstanding_id: 10, skip: false } });
    assert.deepEqual((await t.app.inject({ url: "/api/v1/emails/skipped-accounts" })).json(), []);
  } finally {
    await t.close();
  }
});

test("with no Odoo template chosen, the tone picked on the page is sent in Unify Ops' own wording", async () => {
  const t = await setup();
  try {
    const pre = (await t.app.inject({ url: "/api/soa/preview?outstanding_id=10&reminder_level=urgent_payment" })).json();
    assert.equal(pre.template.builtin, true);
    assert.match(pre.subject, /Urgent Payment Reminder/);
    assert.match(pre.subject, /Statement of Account/, "the audit recognises statement emails by subject");
    assert.match(pre.body_html, /URGENT REMINDER/);

    const res = await t.app.inject({ method: "POST", url: "/api/v1/emails/send-customized-statement", payload: { outstanding_id: 10, reminder_level: "urgent_payment" } });
    assert.equal(res.statusCode, 200, res.body);
    assert.equal(res.json().rendered_by, "unify-ops");
    assert.equal(t.odoo.calls.some((c) => c.op === "sendTemplate"), false, "no Odoo template involved");
    const sent = t.odoo.calls.find((c) => c.op === "sendEmail")!.args as Parameters<OdooPage["sendEmail"]>[0];
    assert.match(sent.subject, /^Urgent Payment Reminder – Overdue Invoices – Statement of Account$/);
    assert.ok(sent.email_to, "goes to the customer's own address");
    assert.equal(sent.attachments?.length, 1, "statement PDF attached");
    const link = t.odoo.calls.find((c) => c.op === "update" && c.model === "mail.mail")!;
    assert.deepEqual(link.values, { model: "partner.outstanding", res_id: 10 }, "linked to the account so the audit counts it as sent");
  } finally {
    await t.close();
  }
});

test("settings only accept statement templates", async () => {
  const t = await setup();
  try {

    const templates = (await t.app.inject({ url: "/api/soa/templates" })).json();
    assert.deepEqual(templates.templates.map((x: Rec) => x.id).sort(), [25, 35], "account.move templates are left out by default");
    assert.equal((await t.app.inject({ url: "/api/soa/templates?models=all" })).json().templates.length, 3);

    const bad = await t.app.inject({ method: "PUT", url: "/api/soa/settings", payload: { template_id: 40 } });
    assert.equal(bad.statusCode, 422);
    const ok = await t.app.inject({ method: "PUT", url: "/api/soa/settings", payload: { template_id: 35, cc_fixed: ["finance@acme.test"], cc_salesperson: true, include_invoice_contacts: true } });
    assert.equal(ok.statusCode, 200);
    assert.equal(ok.json().template.name, "Customer Statement");
    assert.equal(ok.json().ready, true);
  } finally {
    await t.close();
  }
});

test("send-customized-statement sends the Odoo template to the partner with the statement PDF and the To/CC rule", async () => {
  const t = await setup();
  try {
    await t.app.inject({ method: "PUT", url: "/api/soa/settings", payload: { template_id: 35, cc_fixed: ["finance@acme.test"], cc_salesperson: true, include_invoice_contacts: true } });
    await t.app.inject({ url: "/api/v1/emails/audit-outstanding" }); // stored
    const res = await t.app.inject({ method: "POST", url: "/api/v1/emails/send-customized-statement", payload: { outstanding_id: 10, reminder_level: "standard" } });
    assert.equal(res.statusCode, 200, res.body);
    const sent = t.odoo.calls.find((c) => c.op === "sendTemplate")!.args as Parameters<OdooPage["sendTemplate"]>[0];
    assert.equal(sent.template_id, 35);
    assert.equal(sent.res_id, 100, "a Contact template is filled for the partner");
    assert.equal(sent.email_to, "ap@alpha.test, billing@alpha.test");
    assert.equal(sent.email_cc, "boss@alpha.test, finance@acme.test, sam@acme.test");
    assert.equal(sent.attachments?.length, 1);
    assert.equal(Buffer.from(sent.attachments![0]!.content_base64, "base64").subarray(0, 5).toString(), "%PDF-");
    assert.equal(res.json().rendered_by, "odoo");
    const a = (await t.app.inject({ url: "/api/v1/emails/audit-outstanding" })).json();
    assert.equal(a.cache_meta.cached, false, "the send dropped the stored audit");
  } finally {
    await t.close();
  }
});

test("an Outstanding template with its own report gets no extra PDF, and the template's own To can apply", async () => {
  const t = await setup();
  try {
    await t.app.inject({ method: "PUT", url: "/api/soa/settings", payload: { template_id: 25, to_source: "template_default" } });
    const res = await t.app.inject({ method: "POST", url: "/api/v1/emails/send-customized-statement", payload: { outstanding_id: 11, reminder_level: "standard" } });
    assert.equal(res.statusCode, 200, res.body);
    const sent = t.odoo.calls.find((c) => c.op === "sendTemplate")!.args as Parameters<OdooPage["sendTemplate"]>[0];
    assert.equal(sent.res_id, 11, "an Outstanding template is filled for the outstanding record");
    assert.equal(sent.email_to, undefined, "no To given, so the template's email_to applies");
    assert.equal(sent.attachments, undefined, "the template attaches its own report");
  } finally {
    await t.close();
  }
});

test("a note means Unify Ops fills the template, sends it with the PDF and links it to the record", async () => {
  const t = await setup();
  try {
    await t.app.inject({ method: "PUT", url: "/api/soa/settings", payload: { template_id: 35 } });
    const res = await t.app.inject({ method: "POST", url: "/api/v1/emails/send-customized-statement", payload: { outstanding_id: 10, reminder_level: "urgent_payment", custom_note: "Please pay <today>", to_emails: ["x@alpha.test"], cc_emails: [] } });
    assert.equal(res.statusCode, 200, res.body);
    const mail = t.odoo.calls.find((c) => c.op === "sendEmail")!.args as Parameters<OdooPage["sendEmail"]>[0];
    assert.equal(mail.subject, "Statement for Alpha Trading");
    assert.match(mail.body_html, /Dear Alpha Trading, from Acme Gases LLC/);
    assert.match(mail.body_html, /Please pay &lt;today&gt;/);
    assert.equal(mail.email_to, "x@alpha.test");
    assert.equal(mail.attachments?.length, 1);
    const link = t.odoo.calls.find((c) => c.op === "update" && c.model === "mail.mail")!;
    assert.deepEqual(link.values, { model: "res.partner", res_id: 100 });
  } finally {
    await t.close();
  }
});

test("skipped accounts aren't sent to unless bypassed", async () => {
  const t = await setup();
  try {
    await t.app.inject({ method: "PUT", url: "/api/soa/settings", payload: { template_id: 35 } });
    await t.app.inject({ method: "POST", url: "/api/v1/emails/skip-soa/10?skip=true" });
    const res = await t.app.inject({ method: "POST", url: "/api/v1/emails/send-customized-statement", payload: { outstanding_id: 10, reminder_level: "standard" } });
    assert.equal(res.statusCode, 409);
    assert.ok(!t.odoo.calls.some((c) => c.op === "sendTemplate"));
  } finally {
    await t.close();
  }
});

test("saving To/CC writes Odoo and is used for the next send", async () => {
  const t = await setup();
  try {
    const res = await t.app.inject({ method: "PUT", url: "/api/v1/emails/10/emails", payload: { to_emails: ["new@alpha.test"], cc_emails: ["new@alpha.test", "cc@alpha.test"] } });
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.json().cc_emails, ["cc@alpha.test"], "an address can't be in both");
    assert.ok(t.odoo.calls.some((c) => c.op === "update" && c.model === "res.partner"));
    assert.deepEqual((await t.app.inject({ url: "/api/v1/emails/10/recipients" })).json().to_emails, ["new@alpha.test"]);
    await t.app.inject({ method: "PUT", url: "/api/soa/settings", payload: { template_id: 35 } });
    const pv = (await t.app.inject({ url: "/api/soa/preview?outstanding_id=10" })).json();
    assert.equal(pv.preview, true);
    assert.deepEqual([pv.to_emails, pv.cc_emails], [["new@alpha.test"], ["cc@alpha.test"]]);
    assert.match(pv.body_html, /\[object\.mystery\]/, "unknown fields are left for Odoo, marked");
  } finally {
    await t.close();
  }
});

test("retry-failed and flush-queue use the allowed mail actions", async () => {
  const t = await setup();
  try {
    const r = (await t.app.inject({ method: "POST", url: "/api/v1/emails/retry-failed" })).json();
    assert.equal(r.retried_count, 1);
    assert.ok(t.odoo.calls.some((c) => c.op === "action" && c.args === "send"));
    const f = (await t.app.inject({ method: "POST", url: "/api/v1/emails/flush-queue" })).json();
    assert.equal(f.status, "success");
    assert.ok(t.odoo.calls.some((c) => c.op === "action" && c.args === "process_email_queue"));
  } finally {
    await t.close();
  }
});

test("placeholders: QWeb t-out, inline {{ }} and ${} with or-fallbacks", () => {
  const v = { "object.name": "Alpha", "object.partner_id.email": "a@x.test" };
  assert.equal(fillPlaceholders('<t t-out="object.name or \'\'"/>!', v), "Alpha!");
  assert.equal(fillPlaceholders("{{ object.name }} ${object.email or object.partner_id.email}", v), "Alpha a@x.test");
  assert.equal(fillPlaceholders("<t t-if=\"x\">hi</t>", v), "hi");
});

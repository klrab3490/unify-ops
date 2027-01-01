import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import Fastify from "fastify";
import { McpClientManager } from "@unify-ops/mcp-core";
import { TempStore } from "../cache.ts";
import { OdooToolError } from "../odoo.ts";
import { makePageDeps, type Domain, type OdooPage, type Rec } from "./odoo.ts";
import { registerPaymentsReportCompanyPages } from "./payments.ts";
import { resolveRange } from "./report-product.ts";

type Call = { op: string; model: string; args: unknown };

/** An in-memory Odoo: records per model, a tiny domain matcher, and a log of calls. */
// Partial: other page groups may add methods this group never calls.
class FakeOdoo implements Partial<OdooPage> {
  calls: Call[] = [];
  db: Record<string, Rec[]>;
  failUnlink = false;
  constructor(db: Record<string, Rec[]>) {
    this.db = db;
  }
  private match(r: Rec, domain: Domain): boolean {
    return domain.every((leaf) => {
      if (!Array.isArray(leaf)) return true; // "|" etc.: the fake ANDs everything
      const [f, op, v] = leaf as [string, string, unknown];
      if (f.includes(".")) return true;
      const raw = r[f];
      if (raw === undefined) return true; // fields a seed record leaves out don't filter
      const val = Array.isArray(raw) ? raw[0] : raw;
      if (op === "=") return val === v;
      if (op === "in") return (v as unknown[]).includes(val);
      return true;
    });
  }
  async search<T extends Rec = Rec>(model: string, domain: Domain, opts: { limit?: number } = {}) {
    this.calls.push({ op: "search", model, args: domain });
    return (this.db[model] ?? []).filter((r) => this.match(r, domain)).slice(0, opts.limit ?? 2000) as T[];
  }
  async searchAll<T extends Rec = Rec>(model: string, domain: Domain) {
    return this.search<T>(model, domain);
  }
  async read<T extends Rec = Rec>(model: string, ids: number[]) {
    this.calls.push({ op: "read", model, args: ids });
    return (this.db[model] ?? []).filter((r) => ids.includes(r.id)) as T[];
  }
  async count(model: string, domain: Domain) {
    return (await this.search(model, domain)).length;
  }
  async group() {
    return [];
  }
  async fields(model: string) {
    this.calls.push({ op: "fields", model, args: null });
    // This Odoo has no `mobile` on companies.
    return Object.fromEntries(["name", "email", "phone", "website", "vat", "company_registry", "street", "street2", "city", "zip", "state_id", "country_id", "currency_id"].map((f) => [f, {}]));
  }
  async serverInfo() {
    return { version: 18, server_version: "18.0", uid: 7, database: "acme" };
  }
  async company(opts: { includeLogo?: boolean } = {}) {
    this.calls.push({ op: "company", model: "res.company", args: opts });
    return { id: 1, name: "Acme Gases", currency: "AED", logo_png_base64: opts.includeLogo ? "/9j/4AAQ" : null };
  }
  async create() {
    return 1;
  }
  async update(model: string, ids: number[], values: Record<string, unknown>) {
    this.calls.push({ op: "update", model, args: { ids, values } });
    for (const r of this.db[model] ?? []) if (ids.includes(r.id)) Object.assign(r, values);
  }
  async remove(model: string, ids: number[]) {
    this.calls.push({ op: "remove", model, args: ids });
    if (this.failUnlink) throw new OdooToolError("You cannot delete an entry which has been posted once.");
  }
  async action(model: string, method: string, ids?: number[]) {
    this.calls.push({ op: `action:${method}`, model, args: ids });
    if (method === "reconcile") for (const r of this.db["account.move.line"]!) if (r.id === 10) r.amount_residual = -50;
    return true;
  }
  async sendEmail() {
    return { mail_id: 1, attachment_ids: [] };
  }
  async writeOff(req: Parameters<OdooPage["writeOff"]>[0]) {
    this.calls.push({ op: "writeOff", model: "account.move", args: req });
    return { move_id: 700, move_name: "MISC/2027/01/0001", state: "posted", amount: 1124.79, writeoff_account: "400035 Write Off", remaining_open: 0 };
  }
}

function seed(): Record<string, Rec[]> {
  return {
    "account.move.line": [
      { id: 10, name: "PBNK/1", payment_id: [5, "PAY/1"], move_id: [20, "PBNK/2026/1"], partner_id: [7, "Client A"], credit: 300, debit: 0, amount_residual: -300, date: "2026-12-01", parent_state: "posted", ref: false, journal_id: [3, "Bank"], currency_id: [130, "AED"], reconciled: false, product_id: false },
      { id: 11, name: "INV/1", move_id: [21, "INV/2026/1"], partner_id: [7, "Client A"], credit: 0, debit: 250, amount_residual: 250, date: "2026-11-01", parent_state: "posted", currency_id: [130, "AED"], reconciled: false, product_id: false },
      { id: 12, name: "INV/9", move_id: [22, "INV/2026/9"], partner_id: [8, "Client B"], credit: 0, debit: 90, amount_residual: 90, date: "2026-11-02", parent_state: "posted", currency_id: [130, "AED"], reconciled: false, product_id: false },
    ],
    "res.partner": [{ id: 7, name: "Client A", email: "ap@a.com", city: false }],
    "account.move": [
      { id: 21, name: "INV/2026/1", invoice_date: "2026-11-01", amount_total: 250, amount_residual: 250, payment_state: "not_paid", state: "posted", move_type: "out_invoice" },
      { id: 30, name: "/", state: "draft", move_type: "entry", partner_id: false },
      { id: 31, name: "MISC/1", state: "posted", move_type: "entry", partner_id: false },
    ],
    "product.product": [{ id: 4, name: "CO2 cylinder", default_code: "CGR05", uom_id: [1, "Units"], list_price: 50, standard_price: 30, categ_id: [1, "Gases"], sale_ok: true, purchase_ok: true, active: true }],
    "account.move.line#product": [],
    "res.company": [{ id: 1, name: "Acme Gases", email: "hi@acme.ae", phone: false, website: false, vat: "100", company_registry: false, street: false, street2: false, city: "Dubai", zip: false, state_id: false, country_id: [2, "UAE"], currency_id: [130, "AED"] }],
    "res.country": [{ id: 2, name: "United Arab Emirates", code: "AE" }],
    "account.account": [{ id: 88, code: "400035", name: "Write Off" }],
    "res.country.state": [{ id: 9, name: "Dubai", code: "DU", country_id: [2, "UAE"] }],
  };
}

async function setup(opts: { connected?: boolean } = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), "unify-pages-"));
  const odoo = new FakeOdoo(seed());
  const connected = opts.connected ?? true;
  const app = Fastify();
  const deps = makePageDeps({
    manager: new McpClientManager([]),
    sources: { activeOdoo: () => (connected ? { id: "s1", label: "acme.odoo.com", serverId: "source-s1" } : null) },
    store: new TempStore(dir),
    dataDir: dir,
    odoo: () => odoo as unknown as OdooPage,
  });
  await registerPaymentsReportCompanyPages(app, deps);
  return { app, odoo, close: async () => { await app.close(); await rm(dir, { recursive: true, force: true }); } };
}

test("unmapped payments: list shape, candidates and stored copies", async () => {
  const { app, odoo, close } = await setup();
  try {
    const res = await app.inject({ method: "GET", url: "/api/v1/payments/unmapped" });
    assert.equal(res.statusCode, 200);
    assert.equal(res.headers["x-unify-cache"], "live");
    const body = res.json();
    // The fake doesn't filter on credit/debit, so every receivable line shows; check the payment.
    const pay = body.payments.find((p: { id: number }) => p.id === 10);
    assert.equal(pay.unmapped_amount, 300);
    assert.equal(pay.partner_email, "ap@a.com");
    assert.equal(pay.partner_city, null);
    assert.equal(pay.payment_name, "PAY/1");
    assert.ok(pay.has_candidate_invoices);
    const cand = pay.candidate_invoices.find((c: { debit_line_id: number }) => c.debit_line_id === 11);
    assert.deepEqual([cand.id, cand.name, cand.amount_total, cand.currency_name], [21, "INV/2026/1", 250, "AED"]);
    assert.deepEqual(Object.keys(body.summary).sort(), ["customers_with_unmapped", "payments_with_open_invoices_count", "total_received_amount", "total_unmapped_amount", "total_unmapped_count"]);

    const n = odoo.calls.length;
    const again = await app.inject({ method: "GET", url: "/api/v1/payments/unmapped" });
    assert.equal(again.headers["x-unify-cache"], "stored");
    assert.equal(odoo.calls.length, n, "the stored copy doesn't touch Odoo");
    const live = await app.inject({ method: "GET", url: "/api/v1/payments/unmapped?refresh=true" });
    assert.equal(live.headers["x-unify-cache"], "live");
  } finally {
    await close();
  }
});

test("reconcile checks the lines, runs Odoo's reconcile and drops stored copies", async () => {
  const { app, odoo, close } = await setup();
  try {
    await app.inject({ method: "GET", url: "/api/v1/payments/unmapped" });
    const bad = await app.inject({ method: "POST", url: "/api/v1/payments/reconcile", payload: { payment_move_line_id: 10, invoice_move_line_ids: [12] } });
    assert.equal(bad.statusCode, 400);
    assert.match(bad.json().detail, /different customer/);
    assert.equal((await app.inject({ method: "POST", url: "/api/v1/payments/reconcile", payload: { payment_move_line_id: 10, invoice_move_line_ids: [] } })).statusCode, 400);
    assert.equal((await app.inject({ method: "POST", url: "/api/v1/payments/reconcile", payload: { payment_move_line_id: 10, invoice_move_line_ids: [99] } })).statusCode, 404);
    assert.ok(!odoo.calls.some((c) => c.op === "action:reconcile"), "refused requests never reconcile");

    const ok = await app.inject({ method: "POST", url: "/api/v1/payments/reconcile", payload: { payment_move_line_id: 10, invoice_move_line_ids: [11, 11] } });
    assert.equal(ok.statusCode, 200);
    assert.deepEqual(ok.json(), { success: true, message: "Successfully mapped payment to 1 invoice(s).", reconciled_pairs_count: 1, remaining_unmapped_amount: 50 });
    const call = odoo.calls.find((c) => c.op === "action:reconcile")!;
    assert.deepEqual([call.model, call.args], ["account.move.line", [10, 11]]);
    const after = await app.inject({ method: "GET", url: "/api/v1/payments/unmapped" });
    assert.equal(after.headers["x-unify-cache"], "live", "stored copies were dropped");
  } finally {
    await close();
  }
});

test("draft entries are deleted, or cancelled when Odoo refuses", async () => {
  const { app, odoo, close } = await setup();
  try {
    const del = await app.inject({ method: "DELETE", url: "/api/v1/payments/draft-entry/30" });
    assert.equal(del.json().action, "deleted");
    assert.deepEqual(odoo.calls.find((c) => c.op === "remove")?.args, [30]);
    odoo.failUnlink = true;
    const cancel = await app.inject({ method: "DELETE", url: "/api/v1/payments/draft-entry/30" });
    assert.equal(cancel.json().action, "canceled");
    assert.ok(odoo.calls.some((c) => c.op === "action:button_cancel" && c.model === "account.move"));
    const posted = await app.inject({ method: "DELETE", url: "/api/v1/payments/draft-entry/31" });
    assert.equal(posted.statusCode, 400);
    assert.equal((await app.inject({ method: "DELETE", url: "/api/v1/payments/draft-entry/404" })).statusCode, 404);
  } finally {
    await close();
  }
});

test("product report: products search and report shape", async () => {
  const { app, odoo, close } = await setup();
  odoo.db["account.move.line"]!.push(
    { id: 50, move_id: [60, "BILL/1"], move_type: "in_invoice", partner_id: [8, "Supplier"], name: "CO2", quantity: 10, price_unit: 30, discount: 0, price_subtotal: 300, product_uom_id: false, date: "2026-11-03", currency_id: [130, "AED"], product_id: [4, "CO2"] },
    { id: 51, move_id: [61, "INV/5"], move_type: "out_invoice", partner_id: [7, "Client A"], name: "CO2", quantity: 4, price_unit: 50, discount: 0, price_subtotal: 200, product_uom_id: [1, "Units"], date: "2026-12-03", currency_id: [130, "AED"], product_id: [4, "CO2"] },
    { id: 52, move_id: [62, "RINV/1"], move_type: "out_refund", partner_id: [7, "Client A"], name: "CO2", quantity: 1, price_unit: 50, discount: 0, price_subtotal: 50, product_uom_id: [1, "Units"], date: "2026-12-04", currency_id: [130, "AED"], product_id: [4, "CO2"] },
  );
  try {
    const products = await app.inject({ method: "GET", url: "/api/v1/summary/products?search=CGR&limit=5" });
    assert.equal(products.json()[0].uom_name, "Units");
    assert.equal(products.json()[0].default_code, "CGR05");

    assert.equal((await app.inject({ method: "GET", url: "/api/v1/summary/product-report" })).statusCode, 400);
    assert.equal((await app.inject({ method: "GET", url: "/api/v1/summary/product-report?product_id=4&month=2026-13" })).statusCode, 400);
    assert.equal((await app.inject({ method: "GET", url: "/api/v1/summary/product-report?product_id=99" })).statusCode, 404);

    const res = await app.inject({ method: "GET", url: "/api/v1/summary/product-report?product_id=4&year=2026" });
    assert.equal(res.statusCode, 200);
    const r = res.json();
    assert.deepEqual([r.source, r.period_label, r.date_from, r.date_to, r.currency], ["invoices", "Year 2026", "2026-01-01", "2026-12-31", "AED"]);
    assert.equal(r.product.name, "CO2 cylinder");
    assert.equal(r.metrics.purchased_qty, 10);
    assert.equal(r.metrics.sold_qty, 3, "refunds subtract");
    assert.equal(r.metrics.sold_amount, 150);
    assert.equal(r.metrics.avg_sale_price, 50);
    assert.equal(r.metrics.net_qty, 7);
    assert.deepEqual(r.monthly_breakdown.map((m: { month_label: string }) => m.month_label), ["Nov 2026", "Dec 2026"]);
    assert.deepEqual(r.lines.map((l: { line_id: number }) => l.line_id), [52, 51, 50], "newest first");
    assert.equal(r.lines[2].uom_name, "Units", "falls back to the product's unit");
    assert.equal(r.warning, null);
    // The invoice-date filter goes through a related field.
    const dom = odoo.calls.find((c) => c.op === "search" && c.model === "account.move.line")!.args as unknown[];
    assert.ok(dom.some((l) => Array.isArray(l) && l[0] === "move_id.invoice_date"));
  } finally {
    await close();
  }
});

test("date ranges match the old backend", () => {
  assert.deepEqual(resolveRange({ month: "2024-02" }), ["2024-02-01", "2024-02-29", "February 2024"]);
  assert.deepEqual(resolveRange({ date_from: "2026-01-05" }), ["2026-01-05", null, "From 2026-01-05"]);
  assert.deepEqual(resolveRange({}), [null, null, "All time"]);
});

test("companies: list, logo, locations, get and update", async () => {
  const { app, odoo, close } = await setup();
  try {
    const list = await app.inject({ method: "GET", url: "/api/v1/companies" });
    const c = list.json()[0];
    assert.equal(c.name, "Acme Gases");
    assert.equal(c.mobile, null, "fields this Odoo lacks come back null");
    assert.equal(c.phone, null);
    assert.deepEqual(c.country_id, [2, "UAE"]);
    const searched = odoo.calls.find((x) => x.op === "search" && x.model === "res.company");
    assert.ok(searched);

    const logo = await app.inject({ method: "GET", url: "/api/v1/companies/logo" });
    assert.deepEqual(logo.json(), { company_name: "Acme Gases", logo_data_url: "data:image/jpeg;base64,/9j/4AAQ" });

    const loc = await app.inject({ method: "GET", url: "/api/v1/companies/metadata/locations?country_id=2" });
    assert.deepEqual(loc.json(), { countries: [{ id: 2, name: "United Arab Emirates", code: "AE" }], states: [{ id: 9, name: "Dubai", code: "DU" }] });

    assert.equal((await app.inject({ method: "GET", url: "/api/v1/companies/1" })).json().city, "Dubai");
    assert.equal((await app.inject({ method: "GET", url: "/api/v1/companies/5" })).statusCode, 404);

    assert.equal((await app.inject({ method: "PUT", url: "/api/v1/companies/1", payload: { name: " " } })).statusCode, 400);
    assert.equal((await app.inject({ method: "PUT", url: "/api/v1/companies/1", payload: { currency_id: 3 } })).statusCode, 422);
    const put = await app.inject({ method: "PUT", url: "/api/v1/companies/1", payload: { phone: "+971 4", city: null } });
    assert.equal(put.statusCode, 200);
    assert.deepEqual(odoo.calls.find((x) => x.op === "update")?.args, { ids: [1], values: { phone: "+971 4", city: false } });
    assert.equal(put.json().phone, "+971 4");
    assert.equal(put.json().city, null);
    const fresh = await app.inject({ method: "GET", url: "/api/v1/companies" });
    assert.equal(fresh.headers["x-unify-cache"], "live", "the update dropped stored copies");
  } finally {
    await close();
  }
});

test("health reports the Odoo source in use, and no source", async () => {
  const a = await setup();
  try {
    const res = await a.app.inject({ method: "GET", url: "/api/v1/health" });
    assert.equal(res.json().status, "online");
    assert.equal(res.json().odoo.status, "connected");
    assert.deepEqual([res.json().odoo.server_version, res.json().odoo.authenticated_uid], ["18.0", 7]);
  } finally {
    await a.close();
  }
  const b = await setup({ connected: false });
  try {
    const res = await b.app.inject({ method: "GET", url: "/api/v1/health" });
    assert.equal(res.statusCode, 200);
    assert.equal(res.json().odoo.status, "disconnected");
    assert.equal((await b.app.inject({ method: "GET", url: "/api/v1/payments/unmapped" })).statusCode, 409);
    assert.deepEqual((await b.app.inject({ method: "GET", url: "/api/v1/companies/logo" })).json(), { company_name: null, logo_data_url: null });
  } finally {
    await b.close();
  }
});

test("write-off: account by code, checked input, stored pages dropped", async () => {
  const { app, odoo, close } = await setup();
  try {
    const res = await app.inject({ method: "POST", url: "/api/v1/payments/write-off", payload: { line_ids: [27522, 29935], writeoff_account_code: "400035", date: "2027-01-01", label: "Write-off" } });
    assert.equal(res.statusCode, 200);
    assert.deepEqual([res.json().success, res.json().move_name, res.json().remaining_open], [true, "MISC/2027/01/0001", 0]);
    const call = odoo.calls.find((c) => c.op === "writeOff")!;
    assert.deepEqual(call.args, { line_ids: [27522, 29935], writeoff_account_id: 88, date: "2027-01-01", label: "Write-off" });
    assert.equal((await app.inject({ method: "POST", url: "/api/v1/payments/write-off", payload: { line_ids: [], writeoff_account_id: 88 } })).statusCode, 422);
    assert.equal((await app.inject({ method: "POST", url: "/api/v1/payments/write-off", payload: { line_ids: [1], writeoff_account_code: "999" } })).statusCode, 404);
    assert.equal((await app.inject({ method: "POST", url: "/api/v1/payments/write-off", payload: { line_ids: [1], writeoff_account_id: 88, date: "01/01/2027" } })).statusCode, 422);
  } finally {
    await close();
  }
});

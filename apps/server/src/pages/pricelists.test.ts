import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import { McpClientManager } from "@unify-ops/mcp-core";
import { TempStore } from "../cache.ts";
import { OdooToolError } from "../odoo.ts";
import { makePageDeps, type Domain, type OdooPage, type Rec, type SearchOptions } from "./odoo.ts";
import { extractNameCode, registerPricelistPages } from "./pricelists.ts";

// ─── A small in-memory Odoo ──────────────────────────────────────────────────

type Tables = Record<string, Rec[]>;

function valueAt(tables: Tables, rec: Rec, fieldPath: string): unknown {
  const [head, ...rest] = fieldPath.split(".");
  const v = rec[head!];
  if (!rest.length) return Array.isArray(v) && v.length === 2 && typeof v[1] === "string" ? v[0] : v;
  // Follow a many2one: name from the pair, other fields from the related table.
  if (!Array.isArray(v)) return false;
  if (rest.join(".") === "name") return v[1];
  const related = Object.values(tables).flat().find((r) => r.id === v[0] && rest[0]! in r);
  return related ? valueAt(tables, related, rest.join(".")) : false;
}

function leafMatches(tables: Tables, rec: Rec, [f, op, val]: [string, string, unknown]): boolean {
  const v = valueAt(tables, rec, f);
  switch (op) {
    case "=": return v === val || (val === false && (v === undefined || v === null));
    case "!=": return !(v === val || (val === false && (v === undefined || v === null || v === false)));
    case "in": return (val as unknown[]).includes(v ?? false);
    case ">=": return String(v) >= String(val);
    case "<=": return String(v) <= String(val);
    case "ilike": return String(v || "").toLowerCase().includes(String(val).toLowerCase());
    default: throw new Error(`fake odoo: no operator ${op}`);
  }
}

/** Evaluates a prefix-notation domain (implicit AND, "|" and "&" prefixes). */
function matches(tables: Tables, rec: Rec, domain: Domain): boolean {
  let i = 0;
  const one = (): boolean => {
    const t = domain[i++];
    if (t === "|") { const a = one(); const b = one(); return a || b; }
    if (t === "&") { const a = one(); const b = one(); return a && b; }
    if (t === "!") return !one();
    return leafMatches(tables, rec, t as [string, string, unknown]);
  };
  let ok = true;
  while (i < domain.length) ok = one() && ok;
  return ok;
}

/** Implements the OdooPage methods price lists use (cast below, so new interface methods don't break it). */
class FakeOdoo implements Partial<OdooPage> {
  tables: Tables;
  calls: { op: string; model: string; ids?: number[]; values?: Record<string, unknown> }[] = [];
  private nextId = 1000;
  constructor(tables: Tables) {
    this.tables = tables;
  }
  private rows(model: string) {
    return (this.tables[model] ??= []);
  }
  private pick(r: Rec, fields?: string[]): Rec {
    if (!fields?.length) return { ...r };
    const out: Rec = { id: r.id };
    for (const f of fields) out[f] = f in r ? r[f] : false;
    return out;
  }
  async search<T extends Rec = Rec>(model: string, domain: Domain, opts: SearchOptions = {}): Promise<T[]> {
    this.calls.push({ op: "search", model });
    const all = this.rows(model).filter((r) => matches(this.tables, r, domain));
    return all.slice(opts.offset ?? 0, (opts.offset ?? 0) + (opts.limit ?? 2000)).map((r) => this.pick(r, opts.fields)) as T[];
  }
  searchAll<T extends Rec = Rec>(model: string, domain: Domain, opts: SearchOptions = {}) {
    return this.search<T>(model, domain, { ...opts, limit: 1e9 });
  }
  async read<T extends Rec = Rec>(model: string, ids: number[], fields?: string[]): Promise<T[]> {
    return this.rows(model).filter((r) => ids.includes(r.id)).map((r) => this.pick(r, fields)) as T[];
  }
  async count(model: string, domain: Domain) {
    return (await this.search(model, domain)).length;
  }
  async group(): Promise<Record<string, unknown>[]> {
    throw new Error("not used");
  }
  async fields() {
    return {};
  }
  async company() {
    return { id: 1, name: "Acme", currency: "AED", logo_png_base64: null };
  }
  async create(model: string, values: Record<string, unknown>) {
    const id = this.nextId++;
    this.calls.push({ op: "create", model, values });
    const rec: Rec = { id, ...values };
    // Many2one ids come back as [id, name] pairs, like Odoo.
    for (const [k, v] of Object.entries(values)) {
      if (k.endsWith("_id") && typeof v === "number") {
        const target = Object.values(this.tables).flat().find((r) => r.id === v);
        rec[k] = [v, String(target?.name ?? target?.display_name ?? `#${v}`)];
      }
    }
    this.rows(model).push(rec);
    return id;
  }
  async update(model: string, ids: number[], values: Record<string, unknown>) {
    this.calls.push({ op: "update", model, ids, values });
    for (const r of this.rows(model)) {
      if (!ids.includes(r.id)) continue;
      for (const [k, v] of Object.entries(values)) {
        if (k === "specific_property_product_pricelist" && typeof v === "number") {
          const pl = this.rows("product.pricelist").find((p) => p.id === v);
          r[k] = [v, String(pl?.name ?? v)];
        } else r[k] = v;
      }
    }
  }
  async remove(model: string, ids: number[]) {
    this.calls.push({ op: "remove", model, ids });
    this.tables[model] = this.rows(model).filter((r) => !ids.includes(r.id));
  }
  async action() {
    return null;
  }
  async sendEmail() {
    return { mail_id: 1, attachment_ids: [] };
  }
}

// ─── Fixture ─────────────────────────────────────────────────────────────────

const today = new Date();
const thisMonth = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-01`;

function fixture(): Tables {
  return {
    "res.currency": [{ id: 130, name: "AED", symbol: "AED", active: true }],
    "res.company": [{ id: 1, name: "Acme", currency_id: [130, "AED"] }],
    "product.pricelist": [
      { id: 10, name: "Gulf Steel (AED)", active: true, currency_id: [130, "AED"], company_id: false, item_ids: [100, 101] },
      { id: 11, name: "Blue Labs (AED)", active: true, currency_id: [130, "AED"], company_id: false, item_ids: [] },
    ],
    "product.pricelist.item": [
      {
        id: 100, pricelist_id: [10, "Gulf Steel (AED)"], applied_on: "0_product_variant", product_tmpl_id: [50, "[OX] Oxygen"],
        product_id: [500, "[OX] Oxygen"], categ_id: false, min_quantity: 0, compute_price: "fixed", fixed_price: 40,
        percent_price: 0, price_discount: 0, date_start: false, date_end: false, display_name: "[OX] Oxygen",
      },
      {
        id: 101, pricelist_id: [10, "Gulf Steel (AED)"], applied_on: "1_product", product_tmpl_id: [51, "Argon"],
        product_id: false, categ_id: false, min_quantity: 1, compute_price: "fixed", fixed_price: 90,
        percent_price: 0, price_discount: 0, date_start: false, date_end: false, display_name: "Argon",
      },
    ],
    "res.partner": [
      {
        id: 7, name: "Gulf Steel", is_company: true, email: "ap@gulf.test", phone: false, mobile: false, street: false,
        street2: false, city: "Dubai", zip: false, state_id: false, country_id: [2, "United Arab Emirates"],
        specific_property_product_pricelist: [10, "Gulf Steel (AED)"], property_product_pricelist: [10, "Gulf Steel (AED)"],
      },
      // No specific list, but a list named after it.
      {
        id: 8, name: "Blue Labs", is_company: true, email: false, phone: false, mobile: false, street: false, street2: false,
        city: false, zip: false, state_id: false, country_id: false, specific_property_product_pricelist: false, property_product_pricelist: false,
      },
      {
        id: 9, name: "Nomad Trading", is_company: true, email: false, phone: false, mobile: false, street: false, street2: false,
        city: false, zip: false, state_id: false, country_id: false, specific_property_product_pricelist: false, property_product_pricelist: false,
      },
    ],
    "product.product": [
      { id: 500, name: "Oxygen", default_code: "OX", list_price: 50, product_tmpl_id: [50, "[OX] Oxygen"], categ_id: [3, "Gas"], uom_id: [1, "Units"], sale_ok: true },
      { id: 501, name: "Argon", default_code: false, list_price: 100, product_tmpl_id: [51, "Argon"], categ_id: [3, "Gas"], uom_id: [1, "Units"], sale_ok: true },
      { id: 502, name: "Helium", default_code: "HE", list_price: 70, product_tmpl_id: [52, "Helium"], categ_id: [3, "Gas"], uom_id: [1, "Units"], sale_ok: true },
    ],
    "account.move": [
      { id: 300, name: "INV/0300", move_type: "out_invoice", state: "posted", invoice_date: thisMonth, partner_id: [7, "Gulf Steel"], amount_total: 220 },
    ],
    "account.move.line": [
      // Oxygen at the list price: matches.
      { id: 3001, move_id: [300, "INV/0300"], partner_id: [7, "Gulf Steel"], product_id: [500, "[OX] Oxygen"], display_type: "product", quantity: 2, price_unit: 40, discount: 0, price_subtotal: 80, name: "Oxygen" },
      // Argon 10% off 100 = 90, matches the template rule; then charged 95: overcharge.
      { id: 3002, move_id: [300, "INV/0300"], partner_id: [7, "Gulf Steel"], product_id: [501, "Argon"], display_type: "product", quantity: 1, price_unit: 95, discount: 0, price_subtotal: 95, name: "Argon" },
      // Helium has no rule.
      { id: 3003, move_id: [300, "INV/0300"], partner_id: [7, "Gulf Steel"], product_id: [502, "[HE] Helium"], display_type: "product", quantity: 1, price_unit: 45, discount: 0, price_subtotal: 45, name: "Helium" },
    ],
    "mail.template": [],
  };
}

async function setup(tables = fixture()) {
  const dir = await mkdtemp(path.join(tmpdir(), "unify-pl-"));
  const odoo = new FakeOdoo(tables);
  let activeOdoo: { id: string; label: string; serverId: string } | null = { id: "src1", label: "Odoo", serverId: "mcp-src1" };
  const deps = makePageDeps({
    manager: new McpClientManager([]),
    sources: { activeOdoo: () => activeOdoo },
    store: new TempStore(dir),
    dataDir: dir,
    odoo: () => odoo as unknown as OdooPage,
  });
  const app: FastifyInstance = Fastify();
  await registerPricelistPages(app, deps);
  await app.ready();
  return {
    app,
    odoo,
    disconnect: () => (activeOdoo = null),
    async close() {
      await app.close();
      await rm(dir, { recursive: true, force: true });
    },
  };
}

// ─── Tests ───────────────────────────────────────────────────────────────────

test("extractNameCode splits Odoo's [CODE] Name", () => {
  assert.deepEqual(extractNameCode("[OX] Oxygen 40L"), ["Oxygen 40L", "OX"]);
  assert.deepEqual(extractNameCode("Argon"), ["Argon", null]);
  assert.deepEqual(extractNameCode(null), [null, null]);
});

test("price list list, detail, options and stored copies", async () => {
  const t = await setup();
  try {
    const list = await t.app.inject({ url: "/api/v1/pricelists" });
    assert.equal(list.statusCode, 200);
    assert.equal(list.headers["x-unify-cache"], "live");
    const gulf = list.json().find((p: { id: number }) => p.id === 10);
    assert.deepEqual(gulf, {
      id: 10, name: "Gulf Steel (AED)", active: true, currency_id: [130, "AED"], company_id: null, items_count: 2,
      partner_name: "Gulf Steel", partner_email: "ap@gulf.test", partner_city: "Dubai",
    });

    // Second read is the stored copy; refresh=true goes live again.
    const before = t.odoo.calls.length;
    const again = await t.app.inject({ url: "/api/v1/pricelists" });
    assert.equal(again.headers["x-unify-cache"], "stored");
    assert.equal(t.odoo.calls.length, before, "stored copy doesn't call Odoo");
    assert.equal((await t.app.inject({ url: "/api/v1/pricelists?refresh=true" })).headers["x-unify-cache"], "live");

    const detail = (await t.app.inject({ url: "/api/v1/pricelists/10" })).json();
    assert.equal(detail.items.length, 2);
    assert.equal(detail.partner.name, "Gulf Steel");
    assert.equal(detail.partner.country_id[1], "United Arab Emirates");

    // Not linked: found by the list's name.
    assert.equal((await t.app.inject({ url: "/api/v1/pricelists/11" })).json().partner.name, "Blue Labs");
    assert.equal((await t.app.inject({ url: "/api/v1/pricelists/99" })).statusCode, 404);

    const products = (await t.app.inject({ url: "/api/v1/pricelists/products/options?search=ox" })).json();
    assert.deepEqual(products, [
      { id: 500, name: "Oxygen", default_code: "OX", list_price: 50, product_tmpl_id: 50, product_tmpl_name: "[OX] Oxygen", uom_name: "Units" },
    ]);
    assert.equal((await t.app.inject({ url: "/api/v1/pricelists/customers/options?search=blue" })).json()[0].id, 8);
    assert.deepEqual((await t.app.inject({ url: "/api/v1/pricelists/currencies/options" })).json(), [{ id: 130, name: "AED", symbol: "AED" }]);
  } finally {
    await t.close();
  }
});

test("items/all searches rules by product, through the template relation", async () => {
  const t = await setup();
  try {
    const all = (await t.app.inject({ url: "/api/v1/pricelists/items/all" })).json();
    assert.equal(all.length, 2);
    const ox = (await t.app.inject({ url: "/api/v1/pricelists/items/all?search=oxygen" })).json();
    assert.deepEqual(
      ox.map((i: { id: number; product_name: string; product_code: string; min_quantity: number }) => [i.id, i.product_name, i.product_code, i.min_quantity]),
      [[100, "Oxygen", "OX", 1]],
    );
    assert.equal((await t.app.inject({ url: "/api/v1/pricelists/items/all?pricelist_id=11" })).json().length, 0);
  } finally {
    await t.close();
  }
});

test("companies overview maps lists, deliveries and price conflicts", async () => {
  const t = await setup();
  try {
    const res = await t.app.inject({ url: "/api/v1/pricelists/companies-overview" });
    assert.equal(res.statusCode, 200);
    const o = res.json();
    assert.equal(o.total_companies, 3);
    assert.equal(o.companies_with_pricelist, 2);
    assert.equal(o.companies_with_deliveries_this_month, 1);
    assert.equal(o.companies_with_conflicts_this_month, 1);
    const [first, second, third] = o.companies;
    assert.equal(first.partner_name, "Gulf Steel", "conflicts first");
    assert.equal(first.has_price_conflict_this_month, true);
    assert.equal(first.conflict_count, 2, "Argon overcharge and Helium missing");
    assert.equal(first.conflict_summary, "1 price discrepancy line & 1 product not in template");
    assert.equal(first.total_invoiced_this_month, 220);
    assert.equal(second.partner_name, "Blue Labs");
    assert.equal(second.pricelist_id, 11, "matched by name");
    assert.equal(third.has_pricelist, false);
  } finally {
    await t.close();
  }
});

test("creating and updating rules writes to Odoo and drops stored copies", async () => {
  const t = await setup();
  try {
    await t.app.inject({ url: "/api/v1/pricelists/10" });
    assert.equal((await t.app.inject({ url: "/api/v1/pricelists/10" })).headers["x-unify-cache"], "stored");

    const created = await t.app.inject({
      method: "POST", url: "/api/v1/pricelists/items",
      payload: { pricelist_id: 10, product_id: 502, fixed_price: 60, min_quantity: 2.4 },
    });
    assert.equal(created.statusCode, 200);
    const item = created.json();
    assert.equal(item.applied_on, "0_product_variant");
    assert.equal(item.fixed_price, 60);
    assert.equal(item.min_quantity, 2);
    const write = t.odoo.calls.find((c) => c.op === "create" && c.model === "product.pricelist.item")!;
    assert.equal(write.values!.min_quantity, 2);

    const after = await t.app.inject({ url: "/api/v1/pricelists/10" });
    assert.equal(after.headers["x-unify-cache"], "live", "the change dropped the stored detail");
    assert.equal(after.json().items.length, 3);

    const updated = await t.app.inject({ method: "PUT", url: `/api/v1/pricelists/items/${item.id}`, payload: { fixed_price: 65, date_end: "" } });
    assert.equal(updated.json().fixed_price, 65);
    assert.deepEqual(t.odoo.calls.at(-2)!.values, { fixed_price: 65, date_end: false });

    const del = await t.app.inject({ method: "DELETE", url: `/api/v1/pricelists/items/${item.id}` });
    assert.equal(del.json().success, true);
    assert.equal((await t.app.inject({ method: "PUT", url: `/api/v1/pricelists/items/${item.id}`, payload: {} })).statusCode, 404);
  } finally {
    await t.close();
  }
});

test("price list create, update, partner link and delete", async () => {
  const t = await setup();
  try {
    const made = (await t.app.inject({ method: "POST", url: "/api/v1/pricelists", payload: { name: " Nomad ", currency_id: 130, partner_id: 9 } })).json();
    assert.equal(made.name, "Nomad");
    assert.equal(made.partner_name, "Nomad Trading");
    assert.equal(made.items_count, 0);

    const renamed = (await t.app.inject({ method: "PUT", url: `/api/v1/pricelists/${made.id}`, payload: { name: "Nomad (AED)", active: true } })).json();
    assert.equal(renamed.name, "Nomad (AED)");

    const partner = (await t.app.inject({
      method: "PUT", url: `/api/v1/pricelists/${made.id}/partner`, payload: { email: "buy@nomad.test", city: "", country_id: 2 },
    })).json();
    assert.equal(partner.id, 9);
    assert.equal(partner.email, "buy@nomad.test");
    const pw = t.odoo.calls.filter((c) => c.op === "update" && c.model === "res.partner").at(-1)!;
    assert.deepEqual(pw.values, { email: "buy@nomad.test", city: false, country_id: 2, specific_property_product_pricelist: made.id });

    const linked = (await t.app.inject({ method: "POST", url: `/api/v1/pricelists/${made.id}/link-partner`, payload: { partner_id: 8 } })).json();
    assert.equal(linked.name, "Blue Labs");

    const gone = (await t.app.inject({ method: "DELETE", url: `/api/v1/pricelists/${made.id}` })).json();
    assert.equal(gone.success, true);
    assert.ok(t.odoo.tables["res.partner"]!.every((p) => !Array.isArray(p.specific_property_product_pricelist) || p.specific_property_product_pricelist[0] !== made.id));
    assert.equal((await t.app.inject({ method: "DELETE", url: `/api/v1/pricelists/${made.id}` })).statusCode, 404);
  } finally {
    await t.close();
  }
});

test("apply invoice price updates the variant rule, or creates the list and rule", async () => {
  const t = await setup();
  try {
    // Existing undated variant rule for Oxygen on list 10.
    const updated = (await t.app.inject({
      method: "POST", url: "/api/v1/pricelists/apply-invoice-price", payload: { pricelist_id: 10, product_id: 500, new_price: 42 },
    })).json();
    assert.deepEqual([updated.id, updated.fixed_price], [100, 42]);

    // Nomad has no list: one is created in AED, linked, and the rule added.
    const res = await t.app.inject({
      method: "POST", url: "/api/v1/pricelists/apply-invoice-price", payload: { partner_id: 9, product_id: 502, product_tmpl_id: 52, new_price: 70 },
    });
    assert.equal(res.statusCode, 200);
    const pl = t.odoo.calls.find((c) => c.op === "create" && c.model === "product.pricelist")!;
    assert.deepEqual(pl.values, { name: "Nomad Trading (AED)", currency_id: 130 });
    const nomad = t.odoo.tables["res.partner"]!.find((p) => p.id === 9)!;
    assert.ok(Array.isArray(nomad.specific_property_product_pricelist));
    assert.equal(res.json().applied_on, "0_product_variant");

    const missing = await t.app.inject({ method: "POST", url: "/api/v1/pricelists/apply-invoice-price", payload: { product_id: 500, new_price: 1 } });
    assert.equal(missing.statusCode, 400);
    assert.equal((await t.app.inject({ method: "POST", url: "/api/v1/pricelists/apply-invoice-price", payload: {} })).statusCode, 422);

    const batch = (await t.app.inject({
      method: "POST", url: "/api/v1/pricelists/batch-apply-invoice-price",
      payload: { items: [{ pricelist_id: 10, product_id: 500, new_price: 43 }, { rule_id: 999, product_id: 500, new_price: 1 }] },
    })).json();
    assert.deepEqual(batch, { success: true, applied_count: 1, failed_count: 1, errors: ["404: Price list rule ID 999 not found."] });
  } finally {
    await t.close();
  }
});

test("compare routes audit invoice lines against the list", async () => {
  const t = await setup();
  try {
    const res = await t.app.inject({ url: "/api/v1/pricelists/10/compare-invoices" });
    assert.equal(res.statusCode, 200);
    const c = res.json();
    assert.equal(c.partner_name, "Gulf Steel");
    assert.equal(c.currency_symbol, "AED");
    assert.deepEqual(c.summary, {
      total_lines: 3, matched_lines: 1, discrepancy_lines: 1, overcharged_lines: 1, undercharged_lines: 0, not_in_pricelist_lines: 1,
      match_rate_percentage: 33.3, total_invoiced_amount: 220, net_variance_amount: 5, invoices_audited_count: 1,
      invoices_with_discrepancies_count: 1,
    });
    const argon = c.lines.find((l: { product_id: number }) => l.product_id === 501);
    assert.deepEqual(
      [argon.status, argon.pricelist_unit_price, argon.price_diff, argon.price_diff_percent, argon.note],
      ["overcharge", 90, 5, 5.6, "Charged 5.00 AED above template price."],
    );

    const only = (await t.app.inject({ url: "/api/v1/pricelists/10/compare-invoices?discrepancy_only=true" })).json();
    assert.equal(only.lines.length, 2);

    const byInvoice = (await t.app.inject({ url: "/api/v1/pricelists/compare/invoice/300" })).json();
    assert.equal(byInvoice.pricelist_id, 10, "the customer's own list");
    assert.equal(byInvoice.summary.total_lines, 3);

    const byPartner = (await t.app.inject({ url: "/api/v1/pricelists/compare/partner/7?date_filter=last_month" })).json();
    assert.equal(byPartner.summary.total_lines, 0, "nothing invoiced last month");
    assert.equal(byPartner.date_filter, "last_month");
    assert.equal((await t.app.inject({ url: "/api/v1/pricelists/compare/partner/404" })).statusCode, 404);
  } finally {
    await t.close();
  }
});

test("mail template reads, errors and no Odoo source", async () => {
  const t = await setup();
  try {
    assert.equal((await t.app.inject({ url: "/api/v1/pricelists/quotation-template" })).statusCode, 404);
    t.odoo.tables["mail.template"]!.push({ id: 5, name: "Sales: Quote Request", model: "sale.order", subject: "Quote" });
    assert.equal((await t.app.inject({ url: "/api/v1/pricelists/quote-request-template" })).json().id, 5);

    t.odoo.search = async () => {
      throw new OdooToolError("Access denied on product.pricelist");
    };
    const failed = await t.app.inject({ url: "/api/v1/pricelists?refresh=true" });
    assert.equal(failed.statusCode, 502);
    assert.match(failed.json().detail, /Access denied/);

    t.disconnect();
    assert.equal((await t.app.inject({ url: "/api/v1/pricelists/products/options" })).statusCode, 409);
  } finally {
    await t.close();
  }
});

import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { Domain, OdooPage, PageDeps, Rec } from "./odoo.ts";
import { odooError } from "./odoo.ts";

/**
 * Price lists page, ported from the Odoo Ops Suite backend (routers/pricelists.py)
 * onto the built-in Odoo MCP server. Same /api/v1/pricelists routes and response
 * shapes, so the UI is unchanged. Odoo is reached only through OdooPage tool calls.
 */

const BASE = "/api/v1/pricelists";

const PRICELIST_FIELDS = ["id", "name", "active", "currency_id", "company_id", "item_ids"];
const ITEM_FIELDS = [
  "id", "pricelist_id", "applied_on", "product_tmpl_id", "product_id", "categ_id", "min_quantity",
  "compute_price", "fixed_price", "percent_price", "price_discount", "date_start", "date_end", "display_name",
];
const PARTNER_FIELDS = [
  "id", "name", "is_company", "parent_id", "email", "phone", "mobile", "street", "street2", "city", "zip", "state_id", "country_id",
];
/** Odoo's own ordering of price rules; overview lookups keep the last rule per key, as the old backend did. */
const ITEM_ORDER = "applied_on, min_quantity desc, categ_id desc, id desc";
/** update_records / delete_records take at most 200 ids per call. */
const ID_CHUNK = 200;

// ─── Helpers ────────────────────────────────────────────────────────────────

class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

type M2O = [number, string];
const m2o = (v: unknown): M2O | null => (Array.isArray(v) && typeof v[0] === "number" ? (v as M2O) : null);
const m2oId = (v: unknown): number | null => m2o(v)?.[0] ?? null;
/** Odoo sends false for empty values; the API sends null. */
const nul = <T>(v: T): Exclude<T, false> | null => (v === false || v === undefined ? null : (v as Exclude<T, false>));
const str = (v: unknown): string | null => (typeof v === "string" && v ? v : null);
const num = (v: unknown): number => (typeof v === "number" ? v : Number(v) || 0);
const round2 = (x: number) => Math.round((x + Math.sign(x) * Number.EPSILON) * 100) / 100;
const round1 = (x: number) => Math.round((x + Math.sign(x) * Number.EPSILON) * 10) / 10;
const lower = (s: string) => s.toLowerCase();
const cleanAed = (name: string) => name.replace(/\(aed\)/gi, "").trim().toLowerCase();

function intParam(v: unknown, dflt: number, min: number, max: number): number {
  const n = Number.parseInt(String(v ?? ""), 10);
  return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : dflt;
}
const optInt = (v: unknown): number | null => {
  const n = Number.parseInt(String(v ?? ""), 10);
  return Number.isFinite(n) && n > 0 ? n : null;
};
const boolParam = (v: unknown) => ["true", "1"].includes(String(v ?? "").toLowerCase());
function idParam(v: string, what: string): number {
  if (!/^\d+$/.test(v)) throw new HttpError(404, `${what} ${v} not found.`);
  return Number(v);
}

function chunks<T>(xs: T[], n = ID_CHUNK): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += n) out.push(xs.slice(i, i + n));
  return out;
}

/** "[CODE] Name" → ["Name", "CODE"]. */
export function extractNameCode(display: string | null | undefined): [string | null, string | null] {
  if (!display) return [null, null];
  const m = /^\[(.*?)\]\s*(.*)$/s.exec(display);
  return m ? [m[2]!.trim(), m[1]!.trim()] : [display.trim(), null];
}

/** The server's local calendar date as YYYY-MM-DD, like Python's date.today(). */
const isoDate = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

function monthBounds(today = new Date()) {
  const firstThis = new Date(today.getFullYear(), today.getMonth(), 1);
  const prevEnd = new Date(today.getFullYear(), today.getMonth(), 0);
  const firstPrev = new Date(prevEnd.getFullYear(), prevEnd.getMonth(), 1);
  return { firstThis: isoDate(firstThis), prevEnd: isoDate(prevEnd), firstPrev: isoDate(firstPrev) };
}

function formatItem(rec: Rec) {
  const target =
    m2o(rec.product_tmpl_id)?.[1] ?? m2o(rec.product_id)?.[1] ?? (typeof rec.display_name === "string" ? rec.display_name : null);
  const [name, code] = extractNameCode(target);
  // Shown as a whole number, at least 1, like the old backend.
  const minQty = Math.max(1, Math.round(num(rec.min_quantity)));
  return {
    id: rec.id,
    pricelist_id: nul(rec.pricelist_id) ?? null,
    applied_on: str(rec.applied_on) ?? "1_product",
    product_tmpl_id: nul(rec.product_tmpl_id) ?? null,
    product_id: nul(rec.product_id) ?? null,
    categ_id: nul(rec.categ_id) ?? null,
    min_quantity: minQty,
    compute_price: str(rec.compute_price) ?? "fixed",
    fixed_price: num(rec.fixed_price),
    percent_price: num(rec.percent_price),
    price_discount: num(rec.price_discount),
    date_start: str(rec.date_start),
    date_end: str(rec.date_end),
    display_name: str(rec.display_name),
    product_name: name || str(rec.display_name) || "Unnamed Item",
    product_code: code,
  };
}

function formatPartner(rec: Rec) {
  return {
    id: rec.id,
    name: String(rec.name ?? ""),
    is_company: rec.is_company === undefined ? true : Boolean(rec.is_company),
    email: str(rec.email),
    phone: str(rec.phone),
    mobile: str(rec.mobile),
    street: str(rec.street),
    street2: str(rec.street2),
    city: str(rec.city),
    zip: str(rec.zip),
    state_id: m2o(rec.state_id),
    country_id: m2o(rec.country_id),
  };
}

function summaryOf(r: Rec, partner?: Rec | null) {
  return {
    id: r.id,
    name: String(r.name ?? ""),
    active: r.active === undefined ? true : Boolean(r.active),
    currency_id: m2o(r.currency_id),
    company_id: m2o(r.company_id),
    items_count: Array.isArray(r.item_ids) ? r.item_ids.length : 0,
    partner_name: partner ? str(partner.name) : null,
    partner_email: partner ? str(partner.email) : null,
    partner_city: partner ? str(partner.city) : null,
  };
}

async function readItem(o: OdooPage, id: number) {
  const [rec] = await o.search("product.pricelist.item", [["id", "=", id]], { fields: ITEM_FIELDS, limit: 1 });
  if (!rec) throw new HttpError(404, `Pricing rule ${id} not found.`);
  return formatItem(rec);
}

async function readPartner(o: OdooPage, id: number) {
  const [rec] = await o.search("res.partner", [["id", "=", id]], { fields: PARTNER_FIELDS, limit: 1 });
  if (!rec) throw new HttpError(404, `Customer with ID ${id} not found.`);
  return formatPartner(rec);
}

/** ID of the currency with this ISO code (IDs differ per database), else the company currency. */
async function resolveCurrencyId(o: OdooPage, code = "AED"): Promise<number> {
  const [cur] = await o.search("res.currency", [["name", "=", code], ["active", "in", [true, false]]], { fields: ["id"], limit: 1 });
  if (cur) return cur.id;
  const [company] = await o.search("res.company", [], { fields: ["currency_id"], limit: 1 });
  const id = m2oId(company?.currency_id);
  if (id) return id;
  throw new HttpError(400, `Currency ${code} not found in this Odoo database.`);
}

// ─── Price list detail ───────────────────────────────────────────────────────

async function pricelistDetail(o: OdooPage, id: number) {
  const [pl] = await o.search("product.pricelist", [["id", "=", id]], { fields: PRICELIST_FIELDS, limit: 1 });
  if (!pl) throw new HttpError(404, `Price list with ID ${id} not found.`);
  const [items, linked] = await Promise.all([
    o.searchAll("product.pricelist.item", [["pricelist_id", "=", id]], { fields: ITEM_FIELDS, order: "id desc" }),
    o.searchAll("res.partner", [["specific_property_product_pricelist", "=", id]], { fields: PARTNER_FIELDS, order: "is_company desc, id asc" }),
  ]);
  let partners = linked;
  if (!partners.length) {
    // Not linked: look for a customer named like the list ("Acme (AED)" → "Acme").
    const clean = String(pl.name ?? "").replace("(AED)", "").trim();
    if (clean && clean.toLowerCase() !== "default") {
      partners = await o.search("res.partner", [["name", "ilike", clean]], { fields: PARTNER_FIELDS, order: "is_company desc, id asc", limit: 5 });
    }
  }
  const formatted = partners.map(formatPartner);
  return {
    id: pl.id,
    name: String(pl.name ?? ""),
    active: pl.active === undefined ? true : Boolean(pl.active),
    currency_id: m2o(pl.currency_id),
    company_id: m2o(pl.company_id),
    items: items.map(formatItem),
    partner: formatted[0] ?? null,
    partners: formatted,
  };
}

// ─── Companies overview ──────────────────────────────────────────────────────

interface Conflict {
  type: "not_in_template" | "price_diff";
  invoiced_price: number;
  template_price: number | null;
  diff?: number;
}

async function companiesOverview(o: OdooPage, today = new Date()) {
  const { firstPrev } = monthBounds(today);
  const [companies, pricelists, invoices] = await Promise.all([
    o.searchAll("res.partner", [["is_company", "=", true]], {
      fields: [
        "id", "name", "email", "phone", "mobile", "street", "street2", "city", "zip", "state_id", "country_id",
        "specific_property_product_pricelist", "property_product_pricelist",
      ],
      order: "name asc",
    }),
    o.searchAll("product.pricelist", [["active", "=", true]], { fields: ["id", "name", "currency_id", "item_ids"], order: "name asc" }),
    o.searchAll(
      "account.move",
      [["move_type", "in", ["out_invoice", "out_refund"]], ["state", "=", "posted"], ["invoice_date", ">=", firstPrev]],
      { fields: ["id", "partner_id", "amount_total", "invoice_date"] },
    ),
  ]);

  const plById = new Map(pricelists.map((p) => [p.id, p]));
  const plByCleanName = new Map<string, Rec>();
  for (const p of pricelists) {
    const clean = cleanAed(String(p.name ?? ""));
    if (clean) plByCleanName.set(clean, p);
  }

  const invCounts = new Map<number, number>();
  const invTotals = new Map<number, number>();
  const invIds: number[] = [];
  for (const inv of invoices) {
    invIds.push(inv.id);
    const pid = m2oId(inv.partner_id);
    if (pid == null) continue;
    invCounts.set(pid, (invCounts.get(pid) ?? 0) + 1);
    invTotals.set(pid, (invTotals.get(pid) ?? 0) + num(inv.amount_total));
  }

  // Each company's list: its own specific list, else a list named after it.
  const partnerToPl = new Map<number, number>();
  const relevantPl = new Set<number>();
  for (const c of companies) {
    let matched: number | null = null;
    const spec = m2oId(c.specific_property_product_pricelist);
    if (spec != null && plById.has(spec)) matched = spec;
    else if (typeof c.name === "string" && c.name) matched = plByCleanName.get(cleanAed(c.name))?.id ?? null;
    if (matched != null) {
      partnerToPl.set(c.id, matched);
      if (invCounts.has(c.id)) relevantPl.add(matched);
    }
  }

  // Rules only for lists whose customers were invoiced in the period.
  const byProd = new Map<string, Rec>();
  const byTmpl = new Map<string, Rec>();
  const byCateg = new Map<string, Rec>();
  const byGlobal = new Map<number, Rec>();
  if (relevantPl.size) {
    const items = await o.searchAll("product.pricelist.item", [["pricelist_id", "in", [...relevantPl]]], {
      fields: ["id", "pricelist_id", "applied_on", "product_tmpl_id", "product_id", "categ_id", "fixed_price", "compute_price", "percent_price"],
      order: ITEM_ORDER,
    });
    for (const it of items) {
      const plId = m2oId(it.pricelist_id) ?? Number(it.pricelist_id);
      const prod = m2oId(it.product_id);
      const tmpl = m2oId(it.product_tmpl_id);
      const categ = m2oId(it.categ_id);
      if (prod != null) byProd.set(`${plId}:${prod}`, it);
      if (tmpl != null) byTmpl.set(`${plId}:${tmpl}`, it);
      if (categ != null) byCateg.set(`${plId}:${categ}`, it);
      if (it.applied_on === "3_global") byGlobal.set(plId, it);
    }
  }

  // Compare invoiced prices with the rules.
  const conflicts = new Map<number, Conflict[]>();
  if (invIds.length) {
    const lines = await o.searchAll("account.move.line", [["move_id", "in", invIds], ["display_type", "=", "product"]], {
      fields: ["id", "move_id", "partner_id", "product_id", "price_unit", "discount"],
    });
    const prodIds = [...new Set(lines.map((l) => m2oId(l.product_id)).filter((x): x is number => x != null))];
    const prodInfo = new Map<number, Rec>();
    if (prodIds.length) {
      try {
        for (const p of await o.read("product.product", prodIds, ["id", "product_tmpl_id", "categ_id", "list_price"])) prodInfo.set(p.id, p);
      } catch {
        // Product details only refine rule matching; carry on without them.
      }
    }
    for (const l of lines) {
      const pid = m2oId(l.partner_id);
      const prodId = m2oId(l.product_id);
      if (pid == null || prodId == null) continue;
      const plId = partnerToPl.get(pid);
      if (!plId) continue;
      const eff = round2(num(l.price_unit) * (1 - num(l.discount) / 100));
      const info = prodInfo.get(prodId);
      const tmpl = m2oId(info?.product_tmpl_id);
      const categ = m2oId(info?.categ_id);
      // Variant, then template, then category, then global.
      const rule =
        byProd.get(`${plId}:${prodId}`) ??
        (tmpl != null ? byTmpl.get(`${plId}:${tmpl}`) : undefined) ??
        (categ != null ? byCateg.get(`${plId}:${categ}`) : undefined) ??
        byGlobal.get(plId);
      const list = conflicts.get(pid) ?? [];
      if (!rule) {
        list.push({ type: "not_in_template", invoiced_price: eff, template_price: null });
      } else {
        const template =
          (str(rule.compute_price) ?? "fixed") === "percentage"
            ? round2(num(info?.list_price) * (1 - num(rule.percent_price) / 100))
            : round2(num(rule.fixed_price));
        const diff = round2(eff - template);
        if (Math.abs(diff) > 0.01) list.push({ type: "price_diff", invoiced_price: eff, template_price: template, diff });
      }
      if (list.length) conflicts.set(pid, list);
    }
  }

  const nameOf = (c: Rec) => (String(c.name || c.display_name || `Company #${c.id}`)).trim();
  const plToCompanies = new Map<number, string[]>();
  for (const c of companies) {
    const plId = partnerToPl.get(c.id);
    if (plId) plToCompanies.set(plId, [...(plToCompanies.get(plId) ?? []), nameOf(c)]);
  }

  const items = companies.map((c) => {
    const name = nameOf(c);
    const plId = partnerToPl.get(c.id) ?? null;
    const pl = plId ? plById.get(plId) : undefined;
    const sharing = plId ? plToCompanies.get(plId) ?? [] : [];
    const invCount = invCounts.get(c.id) ?? 0;
    const cs = conflicts.get(c.id) ?? [];
    const diffCount = cs.filter((x) => x.type === "price_diff").length;
    const missingCount = cs.filter((x) => x.type === "not_in_template").length;
    // Only actual price differences count as conflicts.
    const hasConflict = diffCount > 0;
    let summary: string | null = null;
    if (hasConflict) {
      const parts = [`${diffCount} price discrepancy line${diffCount > 1 ? "s" : ""}`];
      if (missingCount) parts.push(`${missingCount} product${missingCount > 1 ? "s" : ""} not in template`);
      summary = parts.join(" & ");
    }
    return {
      partner_id: c.id,
      partner_name: name,
      email: str(c.email),
      phone: str(c.phone),
      mobile: str(c.mobile),
      street: str(c.street),
      street2: str(c.street2),
      city: str(c.city),
      zip: str(c.zip),
      state_id: m2o(c.state_id),
      country_id: m2o(c.country_id),
      pricelist_id: plId,
      pricelist_name: pl ? str(pl.name) : null,
      currency_id: pl ? m2o(pl.currency_id) : null,
      items_count: pl && Array.isArray(pl.item_ids) ? pl.item_ids.length : 0,
      has_pricelist: Boolean(plId),
      shared_companies_count: sharing.length,
      shared_with_company_names: sharing.filter((n) => n !== name),
      has_delivery_this_month: invCount > 0,
      invoices_this_month_count: invCount,
      has_price_conflict_this_month: hasConflict,
      conflict_count: cs.length,
      conflict_summary: summary,
      total_invoiced_this_month: round2(invTotals.get(c.id) ?? 0),
    };
  });

  // Conflicts first, then delivered, then with a list; most conflicts / invoices first; then by name.
  const bucket = (x: (typeof items)[number]) =>
    x.has_price_conflict_this_month ? 0 : x.has_delivery_this_month ? 1 : x.has_pricelist ? 2 : 3;
  items.sort((a, b) => {
    const d = bucket(a) - bucket(b) || b.conflict_count - a.conflict_count || b.invoices_this_month_count - a.invoices_this_month_count;
    if (d) return d;
    const an = lower(a.partner_name);
    const bn = lower(b.partner_name);
    return an < bn ? -1 : an > bn ? 1 : 0;
  });

  return {
    total_companies: items.length,
    companies_with_pricelist: items.filter((c) => c.has_pricelist).length,
    companies_without_pricelist: items.filter((c) => !c.has_pricelist).length,
    companies_with_deliveries_this_month: items.filter((c) => c.has_delivery_this_month).length,
    companies_with_conflicts_this_month: items.filter((c) => c.has_price_conflict_this_month).length,
    companies: items,
  };
}

// ─── Apply an invoiced price to a list ───────────────────────────────────────

interface ApplyRequest {
  pricelist_id?: number | null;
  partner_id?: number | null;
  product_id: number;
  product_tmpl_id?: number | null;
  rule_id?: number | null;
  new_price: number;
  min_quantity?: number | null;
}

function parseApply(body: unknown): ApplyRequest {
  const b = (body ?? {}) as Record<string, unknown>;
  if (typeof b.product_id !== "number" || typeof b.new_price !== "number") {
    throw new HttpError(422, "product_id and new_price are required numbers.");
  }
  return b as unknown as ApplyRequest;
}

async function applyInvoicePrice(o: OdooPage, p: ApplyRequest) {
  const fixed = { fixed_price: p.new_price, compute_price: "fixed" };
  if (p.rule_id) {
    const [rule] = await o.search("product.pricelist.item", [["id", "=", p.rule_id]], { fields: ["id", "pricelist_id"], limit: 1 });
    if (!rule) throw new HttpError(404, `Price list rule ID ${p.rule_id} not found.`);
    await o.update("product.pricelist.item", [p.rule_id], fixed);
    return readItem(o, p.rule_id);
  }

  let plId = p.pricelist_id ?? null;
  if (!plId && p.partner_id) {
    const [partner] = await o.search("res.partner", [["id", "=", p.partner_id]], {
      fields: ["id", "name", "specific_property_product_pricelist"],
      limit: 1,
    });
    if (partner) {
      plId = m2oId(partner.specific_property_product_pricelist);
      if (!plId) {
        // The customer has no list yet: create one and link it.
        plId = await o.create("product.pricelist", { name: `${partner.name} (AED)`, currency_id: await resolveCurrencyId(o, "AED") });
        await o.update("res.partner", [p.partner_id], { specific_property_product_pricelist: plId });
      }
    }
  }
  if (!plId) throw new HttpError(400, "Missing pricelist_id or partner_id to apply price rule.");

  // Update the undated variant rule for this quantity tier, never a volume-break or dated one.
  const minQty = p.min_quantity || 1;
  const [existing] = await o.search(
    "product.pricelist.item",
    [
      ["pricelist_id", "=", plId],
      ["applied_on", "=", "0_product_variant"],
      ["product_id", "=", p.product_id],
      ["min_quantity", "in", minQty <= 1 ? [minQty, 0] : [minQty]],
      ["date_start", "=", false],
      ["date_end", "=", false],
    ],
    { fields: ["id"], order: "min_quantity desc, id asc", limit: 1 },
  );
  if (existing) {
    await o.update("product.pricelist.item", [existing.id], fixed);
    return readItem(o, existing.id);
  }
  const vals: Record<string, unknown> = {
    pricelist_id: plId,
    applied_on: "0_product_variant",
    product_id: p.product_id,
    compute_price: "fixed",
    fixed_price: p.new_price,
    min_quantity: minQty,
  };
  if (p.product_tmpl_id) vals.product_tmpl_id = p.product_tmpl_id;
  return readItem(o, await o.create("product.pricelist.item", vals));
}

// ─── Compare invoices with a list ────────────────────────────────────────────

interface AuditOptions {
  pricelistId: number;
  partnerId?: number | null;
  invoiceId?: number | null;
  limit?: number;
  state?: string | null;
  discrepancyOnly?: boolean;
  dateFilter?: string | null;
  today?: Date;
}

const emptySummary = (invoicesAudited = 0) => ({
  total_lines: 0,
  matched_lines: 0,
  discrepancy_lines: 0,
  overcharged_lines: 0,
  undercharged_lines: 0,
  not_in_pricelist_lines: 0,
  match_rate_percentage: 100,
  total_invoiced_amount: 0,
  net_variance_amount: 0,
  invoices_audited_count: invoicesAudited,
  invoices_with_discrepancies_count: 0,
});

export async function auditInvoices(o: OdooPage, a: AuditOptions) {
  const dateFilter = a.dateFilter === undefined ? "this_or_last_month" : a.dateFilter;
  const [pl] = await o.search("product.pricelist", [["id", "=", a.pricelistId]], { fields: ["id", "name", "currency_id"], limit: 1 });
  if (!pl) throw new HttpError(404, `Price list with ID ${a.pricelistId} not found.`);
  const currency = m2o(pl.currency_id)?.[1] ?? "AED";

  const rules = await o.searchAll("product.pricelist.item", [["pricelist_id", "=", a.pricelistId]], {
    fields: ["id", "applied_on", "product_tmpl_id", "product_id", "categ_id", "min_quantity", "compute_price", "fixed_price", "percent_price", "date_start", "date_end"],
    order: "id desc",
  });

  let partnerId = a.partnerId ?? null;
  let partnerName: string | null = null;
  if (!partnerId && !a.invoiceId) {
    const [linked] = await o.search("res.partner", [["specific_property_product_pricelist", "=", a.pricelistId]], {
      fields: ["id", "name"],
      order: "is_company desc, id asc",
      limit: 1,
    });
    if (linked) {
      partnerId = linked.id;
      partnerName = str(linked.name);
    } else {
      const clean = String(pl.name ?? "").replace("(AED)", "").trim();
      if (clean && clean.toLowerCase() !== "default") {
        const [fallback] = await o.search("res.partner", [["name", "ilike", clean]], { fields: ["id", "name"], limit: 1 });
        if (fallback) {
          partnerId = fallback.id;
          partnerName = str(fallback.name);
        }
      }
    }
  } else if (partnerId) {
    const [p] = await o.search("res.partner", [["id", "=", partnerId]], { fields: ["id", "name"], limit: 1 });
    if (p) partnerName = str(p.name);
  }

  const domain: Domain = [["move_type", "in", ["out_invoice", "out_refund"]]];
  if (a.invoiceId) {
    domain.push(["id", "=", a.invoiceId]);
  } else {
    domain.push(["state", "!=", "cancel"]);
    if (partnerId) domain.push(["partner_id", "=", partnerId]);
    if (a.state) domain.push(["state", "=", a.state]);
    const { firstThis, prevEnd, firstPrev } = monthBounds(a.today);
    if (dateFilter === "this_month") domain.push(["invoice_date", ">=", firstThis]);
    else if (dateFilter === "last_month") domain.push(["invoice_date", ">=", firstPrev], ["invoice_date", "<=", prevEnd]);
    else if (dateFilter == null || ["this_or_last_month", "recent"].includes(dateFilter)) domain.push(["invoice_date", ">=", firstPrev]);
    // "all": no date limit
  }
  const invoices = await o.search("account.move", domain, {
    fields: ["id", "name", "invoice_date", "state", "partner_id"],
    order: "invoice_date desc, id desc",
    limit: a.limit ?? 50,
  });

  const base = { pricelist_id: pl.id, pricelist_name: String(pl.name ?? ""), currency_symbol: currency };
  if (!invoices.length) {
    return { ...base, partner_id: partnerId, partner_name: partnerName, date_filter: dateFilter, summary: emptySummary(), lines: [] };
  }
  const firstPartner = m2o(invoices[0]!.partner_id);
  if (!partnerName && firstPartner) [partnerId, partnerName] = firstPartner;

  const invoiceMap = new Map(invoices.map((i) => [i.id, i]));
  const lines = await o.searchAll(
    "account.move.line",
    [["move_id", "in", invoices.map((i) => i.id)], ["display_type", "in", ["product", false]], ["product_id", "!=", false]],
    { fields: ["id", "move_id", "product_id", "quantity", "price_unit", "discount", "price_subtotal", "name"], order: "id desc" },
  );
  if (!lines.length) {
    return {
      ...base, partner_id: partnerId, partner_name: partnerName, date_filter: dateFilter,
      summary: emptySummary(invoices.length), lines: [],
    };
  }

  const prodIds = [...new Set(lines.map((l) => m2oId(l.product_id)).filter((x): x is number => x != null))];
  const prodMap = new Map(
    (await o.read("product.product", prodIds, ["id", "name", "default_code", "product_tmpl_id", "categ_id", "list_price"])).map((p) => [p.id, p]),
  );

  const out = lines.map((ld) => {
    const move = m2o(ld.move_id);
    const moveId = move?.[0] ?? ld.id;
    const inv = invoiceMap.get(moveId);
    const invNumber = str(inv?.name) ?? move?.[1] ?? `INV#${moveId}`;
    const invDate = str(inv?.invoice_date) ?? "";
    const invPartner = m2o(inv?.partner_id);
    const prod = m2o(ld.product_id);
    const pId = prod?.[0] ?? 0;
    const info = prodMap.get(pId);
    const rawName = str(info?.name) ?? prod?.[1] ?? str(ld.name) ?? "Product";
    const [cleanName, extractedCode] = extractNameCode(rawName);
    const tmplId = m2oId(info?.product_tmpl_id);
    const categId = m2oId(info?.categ_id);
    const qty = num(ld.quantity);
    const unit = num(ld.price_unit);
    const discount = num(ld.discount);
    const eff = round2(unit * (1 - discount / 100));
    const subtotal = round2(ld.price_subtotal ? num(ld.price_subtotal) : qty * eff);

    // Rules in force on the invoice date and for this quantity.
    const valid = rules.filter((r) => {
      const ds = str(r.date_start);
      const de = str(r.date_end);
      if (invDate && ds && ds > invDate) return false;
      if (invDate && de && de < invDate) return false;
      return num(r.min_quantity) <= Math.abs(qty);
    });
    const matched =
      valid.find((r) => m2oId(r.product_id) === pId) ??
      (tmplId ? valid.find((r) => m2oId(r.product_tmpl_id) === tmplId) : undefined) ??
      (categId ? valid.find((r) => m2oId(r.categ_id) === categId) : undefined) ??
      valid.find((r) => r.applied_on === "3_global");

    let expected: number | null = null;
    if (matched) {
      expected =
        (str(matched.compute_price) ?? "fixed") === "percentage"
          ? round2(num(info?.list_price) * (1 - num(matched.percent_price) / 100))
          : round2(num(matched.fixed_price));
    }

    let status: "match" | "overcharge" | "undercharge" | "not_in_pricelist";
    let diff = 0;
    let diffPct = 0;
    let variance = 0;
    let note: string;
    if (expected == null) {
      status = "not_in_pricelist";
      note = "Product not found in this price list template.";
    } else {
      diff = round2(eff - expected);
      diffPct = expected > 0 ? round1((diff / expected) * 100) : 0;
      variance = round2(diff * qty);
      if (Math.abs(diff) < 0.01) {
        status = "match";
        note = "Price matches template rule.";
      } else if (diff > 0) {
        status = "overcharge";
        note = `Charged ${diff.toFixed(2)} ${currency} above template price.`;
      } else {
        status = "undercharge";
        note = `Charged ${Math.abs(diff).toFixed(2)} ${currency} below template price.`;
      }
    }

    return {
      id: ld.id,
      move_id: moveId,
      invoice_number: invNumber,
      invoice_date: invDate || null,
      invoice_state: str(inv?.state) ?? "posted",
      partner_id: invPartner?.[0] ?? partnerId ?? 0,
      partner_name: invPartner?.[1] ?? partnerName ?? "Unknown",
      product_id: pId,
      product_name: cleanName || rawName,
      product_code: str(info?.default_code) ?? extractedCode,
      product_tmpl_id: tmplId,
      quantity: qty,
      invoiced_unit_price: unit,
      discount,
      effective_unit_price: eff,
      pricelist_unit_price: expected,
      pricelist_rule_id: matched?.id ?? null,
      price_diff: diff,
      price_diff_percent: diffPct,
      line_subtotal: subtotal,
      line_variance: variance,
      status,
      note,
    };
  });

  const count = (s: string) => out.filter((l) => l.status === s).length;
  const total = out.length;
  const matchedN = count("match");
  const over = count("overcharge");
  const under = count("undercharge");
  const summary = {
    total_lines: total,
    matched_lines: matchedN,
    discrepancy_lines: over + under,
    overcharged_lines: over,
    undercharged_lines: under,
    not_in_pricelist_lines: count("not_in_pricelist"),
    match_rate_percentage: total ? round1((matchedN / total) * 100) : 100,
    total_invoiced_amount: round2(out.reduce((s, l) => s + l.line_subtotal, 0)),
    net_variance_amount: round2(out.reduce((s, l) => s + l.line_variance, 0)),
    invoices_audited_count: new Set(out.map((l) => l.move_id)).size,
    invoices_with_discrepancies_count: new Set(out.filter((l) => l.status === "overcharge" || l.status === "undercharge").map((l) => l.move_id)).size,
  };

  return {
    ...base,
    partner_id: partnerId,
    partner_name: partnerName,
    date_filter: dateFilter,
    summary,
    lines: a.discrepancyOnly ? out.filter((l) => l.status !== "match") : out,
  };
}

/** A customer's list: their own or assigned one, else one named after them, else the first active list. */
async function partnerPricelistId(o: OdooPage, partner: Rec, byName: boolean): Promise<number> {
  const own = m2oId(partner.specific_property_product_pricelist) ?? m2oId(partner.property_product_pricelist);
  if (own) return own;
  if (byName) {
    const clean = String(partner.name ?? "").replace("(AED)", "").trim();
    const [match] = await o.search("product.pricelist", [["name", "ilike", clean]], { fields: ["id"], limit: 1 });
    if (match) return match.id;
  }
  const [dflt] = await o.search("product.pricelist", [["active", "=", true]], { fields: ["id"], limit: 1 });
  if (dflt) return dflt.id;
  throw new HttpError(404, byName ? "No price list found for customer." : "No price list found to compare against.");
}

// ─── Mail templates ──────────────────────────────────────────────────────────

async function mailTemplate(o: OdooPage, name: string, label: string) {
  const [tpl] = await o.search("mail.template", [["name", "=", name], ["model", "=", "sale.order"]], {
    fields: ["id", "name", "model", "model_id", "subject", "report_template_ids", "email_from", "partner_to", "write_date"],
    limit: 1,
  });
  if (!tpl) throw new HttpError(404, `${label} template not found in Odoo.`);
  return tpl;
}

// ─── Routes ──────────────────────────────────────────────────────────────────

type Req = FastifyRequest<{ Params: Record<string, string>; Querystring: Record<string, string | undefined>; Body: unknown }>;

export async function registerPricelistPages(app: FastifyInstance, deps: PageDeps): Promise<void> {
  /** Runs a handler against the source's Odoo; HttpError becomes its status, Odoo errors a 502. */
  const handle =
    (fn: (o: OdooPage, req: Req, reply: FastifyReply) => Promise<unknown>, opts: { changes?: boolean } = {}) =>
    async (req: Req, reply: FastifyReply) => {
      const o = deps.odoo(req, reply);
      if (!o) return reply;
      try {
        return await fn(o, req, reply);
      } catch (err) {
        if (err instanceof HttpError) return reply.code(err.status).send({ detail: err.message });
        return odooError(reply, err);
      } finally {
        // A failure may follow a partial write, so stored copies are dropped either way.
        if (opts.changes) await deps.invalidate();
      }
    };
  const get = (url: string, key: (req: Req) => string, fn: (o: OdooPage, req: Req) => Promise<unknown>) =>
    app.get(BASE + url, handle((o, req, reply) => deps.cached(req, reply, `pricelists:${key(req)}`, () => fn(o, req))));
  const change = (method: "post" | "put" | "delete", url: string, fn: (o: OdooPage, req: Req) => Promise<unknown>) =>
    app[method](BASE + url, handle((o, req) => fn(o, req), { changes: true }));

  // ── Reads ──

  get(
    "",
    (r) => `list:${r.query.search ?? ""}:${boolParam(r.query.active_only)}:${intParam(r.query.limit, 250, 1, 1000)}`,
    async (o, req) => {
      const domain: Domain = [];
      if (boolParam(req.query.active_only)) domain.push(["active", "=", true]);
      if (req.query.search) domain.push(["name", "ilike", req.query.search]);
      const [records, linked] = await Promise.all([
        o.search("product.pricelist", domain, { fields: PRICELIST_FIELDS, order: "name asc", limit: intParam(req.query.limit, 250, 1, 1000) }),
        o
          .searchAll("res.partner", [["specific_property_product_pricelist", "!=", false]], {
            fields: ["id", "name", "email", "city", "specific_property_product_pricelist", "is_company"],
            order: "is_company desc, id asc",
          })
          .catch(() => [] as Rec[]),
      ]);
      // First partner per list, companies first.
      const partnerFor = new Map<number, Rec>();
      for (const p of linked) {
        const plId = m2oId(p.specific_property_product_pricelist);
        if (plId != null && !partnerFor.has(plId)) partnerFor.set(plId, p);
      }
      return records.map((r) => summaryOf(r, partnerFor.get(r.id)));
    },
  );

  get(
    "/products/options",
    (r) => `products:${r.query.search ?? ""}:${intParam(r.query.limit, 150, 1, 500)}`,
    async (o, req) => {
      const domain: Domain = [["sale_ok", "=", true]];
      if (req.query.search) domain.push("|", ["name", "ilike", req.query.search], ["default_code", "ilike", req.query.search]);
      const rows = await o.search("product.product", domain, {
        fields: ["id", "name", "default_code", "list_price", "product_tmpl_id", "uom_id"],
        order: "name asc",
        limit: intParam(req.query.limit, 150, 1, 500),
      });
      return rows.map((r) => ({
        id: r.id,
        name: String(r.name ?? ""),
        default_code: str(r.default_code),
        list_price: num(r.list_price),
        product_tmpl_id: m2oId(r.product_tmpl_id),
        product_tmpl_name: m2o(r.product_tmpl_id)?.[1] ?? null,
        uom_name: m2o(r.uom_id)?.[1] ?? null,
      }));
    },
  );

  get(
    "/customers/options",
    (r) => `customers:${r.query.search ?? ""}:${intParam(r.query.limit, 100, 1, 300)}`,
    async (o, req) => {
      const domain: Domain = [];
      if (req.query.search) domain.push("|", ["name", "ilike", req.query.search], ["email", "ilike", req.query.search]);
      const rows = await o.search("res.partner", domain, {
        fields: ["id", "name", "email", "phone", "city", "street"],
        order: "name asc",
        limit: intParam(req.query.limit, 100, 1, 300),
      });
      return rows.map((r) => ({
        id: r.id,
        name: String(r.name ?? ""),
        email: str(r.email),
        phone: str(r.phone),
        city: str(r.city),
        street: str(r.street),
      }));
    },
  );

  get("/currencies/options", () => "currencies", (o) =>
    o.searchAll("res.currency", [["active", "=", true]], { fields: ["id", "name", "symbol"], order: "name asc" }),
  );

  get(
    "/items/all",
    (r) =>
      `items:${optInt(r.query.pricelist_id) ?? ""}:${r.query.search ?? ""}:${intParam(r.query.limit, 100, 1, 500)}:${intParam(r.query.offset, 0, 0, 1e9)}`,
    async (o, req) => {
      const domain: Domain = [];
      const plId = optInt(req.query.pricelist_id);
      if (plId) domain.push(["pricelist_id", "=", plId]);
      if (req.query.search) {
        domain.push("|", ["product_tmpl_id.name", "ilike", req.query.search], ["product_tmpl_id.default_code", "ilike", req.query.search]);
      }
      const rows = await o.search("product.pricelist.item", domain, {
        fields: ITEM_FIELDS,
        order: "pricelist_id asc, id desc",
        offset: intParam(req.query.offset, 0, 0, 1e9),
        limit: intParam(req.query.limit, 100, 1, 500),
      });
      return rows.map(formatItem);
    },
  );

  get("/companies-overview", () => "companies-overview", (o) => companiesOverview(o));

  get("/quotation-template", () => "quotation-template", (o) => mailTemplate(o, "Sales: Price Change Notice", "Price Change Notice"));
  get("/quote-request-template", () => "quote-request-template", (o) => mailTemplate(o, "Sales: Quote Request", "Quote Request"));

  get("/:pricelist_id", (r) => `detail:${r.params.pricelist_id}`, (o, req) =>
    pricelistDetail(o, idParam(req.params.pricelist_id!, "Price list with ID")),
  );

  get(
    "/:pricelist_id/compare-invoices",
    (r) =>
      `compare:pl:${r.params.pricelist_id}:${JSON.stringify([r.query.partner_id, r.query.invoice_id, r.query.limit, r.query.state, r.query.discrepancy_only, r.query.date_filter])}`,
    (o, req) =>
      auditInvoices(o, {
        pricelistId: idParam(req.params.pricelist_id!, "Price list with ID"),
        partnerId: optInt(req.query.partner_id),
        invoiceId: optInt(req.query.invoice_id),
        limit: intParam(req.query.limit, 50, 1, 100),
        state: req.query.state || null,
        discrepancyOnly: boolParam(req.query.discrepancy_only),
        dateFilter: req.query.date_filter ?? "this_or_last_month",
      }),
  );

  get(
    "/compare/invoice/:invoice_id",
    (r) => `compare:inv:${r.params.invoice_id}:${r.query.pricelist_id ?? ""}`,
    async (o, req) => {
      const invoiceId = idParam(req.params.invoice_id!, "Invoice ID");
      let plId = optInt(req.query.pricelist_id);
      if (!plId) {
        const [inv] = await o.search("account.move", [["id", "=", invoiceId]], { fields: ["id", "partner_id"], limit: 1 });
        if (!inv) throw new HttpError(404, `Invoice ID ${invoiceId} not found.`);
        const partnerId = m2oId(inv.partner_id);
        if (!partnerId) throw new HttpError(400, "Invoice has no customer assigned.");
        const [partner] = await o.search("res.partner", [["id", "=", partnerId]], {
          fields: ["id", "name", "specific_property_product_pricelist", "property_product_pricelist"],
          limit: 1,
        });
        plId = await partnerPricelistId(o, partner ?? { id: partnerId }, false);
      }
      return auditInvoices(o, { pricelistId: plId, invoiceId });
    },
  );

  get(
    "/compare/partner/:partner_id",
    (r) => `compare:partner:${r.params.partner_id}:${JSON.stringify([r.query.limit, r.query.discrepancy_only, r.query.date_filter])}`,
    async (o, req) => {
      const partnerId = idParam(req.params.partner_id!, "Customer ID");
      const [partner] = await o.search("res.partner", [["id", "=", partnerId]], {
        fields: ["id", "name", "specific_property_product_pricelist", "property_product_pricelist"],
        limit: 1,
      });
      if (!partner) throw new HttpError(404, `Customer ID ${partnerId} not found.`);
      return auditInvoices(o, {
        pricelistId: await partnerPricelistId(o, partner, true),
        partnerId,
        limit: intParam(req.query.limit, 50, 1, 100),
        discrepancyOnly: boolParam(req.query.discrepancy_only),
        dateFilter: req.query.date_filter ?? "this_or_last_month",
      });
    },
  );

  // ── Changes ──

  change("post", "/apply-invoice-price", (o, req) => applyInvoicePrice(o, parseApply(req.body)));

  change("post", "/batch-apply-invoice-price", async (o, req) => {
    const items = ((req.body ?? {}) as { items?: unknown[] }).items;
    if (!Array.isArray(items)) throw new HttpError(422, "items must be a list.");
    let applied = 0;
    const errors: string[] = [];
    for (const item of items) {
      try {
        await applyInvoicePrice(o, parseApply(item));
        applied++;
      } catch (err) {
        errors.push(err instanceof HttpError ? `${err.status}: ${err.message}` : err instanceof Error ? err.message : String(err));
      }
    }
    return { success: true, applied_count: applied, failed_count: errors.length, errors };
  });

  change("post", "/create-for-partner/:partner_id", async (o, req) => {
    const partnerId = idParam(req.params.partner_id!, "Customer ID");
    const [p] = await o.search("res.partner", [["id", "=", partnerId]], {
      fields: [...PARTNER_FIELDS, "specific_property_product_pricelist"],
      limit: 1,
    });
    if (!p) throw new HttpError(404, `Customer ID ${partnerId} not found.`);
    // Reuse only this customer's own list; matching by name could link another customer's.
    const own = m2oId(p.specific_property_product_pricelist);
    if (own) return pricelistDetail(o, own);
    const plId = await o.create("product.pricelist", {
      name: `${p.name} (AED)`,
      currency_id: optInt(req.query.currency_id) ?? (await resolveCurrencyId(o, "AED")),
    });
    await o.update("res.partner", [partnerId], { specific_property_product_pricelist: plId });
    return pricelistDetail(o, plId);
  });

  change("post", "", async (o, req) => {
    const b = (req.body ?? {}) as { name?: unknown; currency_id?: number | null; partner_id?: number | null };
    if (typeof b.name !== "string" || !b.name.trim()) throw new HttpError(422, "name is required.");
    const vals: Record<string, unknown> = { name: b.name.trim() };
    if (b.currency_id) vals.currency_id = b.currency_id;
    const id = await o.create("product.pricelist", vals);
    let partner: Rec | null = null;
    if (b.partner_id) {
      await o.update("res.partner", [b.partner_id], { specific_property_product_pricelist: id });
      [partner = null] = await o.search("res.partner", [["id", "=", b.partner_id]], { fields: ["id", "name", "email", "city"], limit: 1 });
    }
    const [rec] = await o.search("product.pricelist", [["id", "=", id]], { fields: PRICELIST_FIELDS, limit: 1 });
    if (!rec) throw new HttpError(404, `Price list with ID ${id} not found.`);
    return { ...summaryOf(rec, partner), items_count: 0 };
  });

  change("put", "/items/:item_id", async (o, req) => {
    const id = idParam(req.params.item_id!, "Pricing rule");
    const b = (req.body ?? {}) as Record<string, unknown>;
    const vals: Record<string, unknown> = {};
    if (b.fixed_price != null) vals.fixed_price = b.fixed_price;
    if (b.min_quantity != null) vals.min_quantity = Math.max(1, Math.round(num(b.min_quantity)));
    if (b.compute_price != null) vals.compute_price = b.compute_price;
    if (b.percent_price != null) vals.percent_price = b.percent_price;
    if (b.date_start != null) vals.date_start = b.date_start || false;
    if (b.date_end != null) vals.date_end = b.date_end || false;
    if (Object.keys(vals).length) await o.update("product.pricelist.item", [id], vals);
    return readItem(o, id);
  });

  change("put", "/:pricelist_id/partner", async (o, req) => {
    const plId = idParam(req.params.pricelist_id!, "Price list with ID");
    const b = (req.body ?? {}) as Record<string, unknown>;
    let partnerId = typeof b.partner_id === "number" && b.partner_id ? b.partner_id : null;
    if (!partnerId) {
      const [existing] = await o.search("res.partner", [["specific_property_product_pricelist", "=", plId]], {
        fields: ["id"],
        order: "is_company desc, id asc",
        limit: 1,
      });
      partnerId = existing?.id ?? null;
    }
    if (!partnerId) {
      throw new HttpError(400, "No customer is currently linked to this price list. Please select or provide a customer ID.");
    }
    const vals: Record<string, unknown> = {};
    if (typeof b.name === "string") vals.name = b.name.trim();
    for (const k of ["email", "phone", "mobile", "street", "street2", "city", "zip"]) {
      if (b[k] != null) vals[k] = typeof b[k] === "string" && (b[k] as string) ? (b[k] as string).trim() : false;
    }
    for (const k of ["state_id", "country_id"]) if (b[k] != null) vals[k] = b[k] || false;
    vals.specific_property_product_pricelist = plId;
    await o.update("res.partner", [partnerId], vals);
    return readPartner(o, partnerId);
  });

  change("post", "/:pricelist_id/link-partner", async (o, req) => {
    const plId = idParam(req.params.pricelist_id!, "Price list with ID");
    const partnerId = ((req.body ?? {}) as { partner_id?: unknown }).partner_id;
    if (typeof partnerId !== "number") throw new HttpError(422, "partner_id is required.");
    await readPartner(o, partnerId);
    await o.update("res.partner", [partnerId], { specific_property_product_pricelist: plId });
    return readPartner(o, partnerId);
  });

  change("put", "/:pricelist_id", async (o, req) => {
    const id = idParam(req.params.pricelist_id!, "Price list with ID");
    const b = (req.body ?? {}) as Record<string, unknown>;
    const vals: Record<string, unknown> = {};
    if (typeof b.name === "string") vals.name = b.name.trim();
    if (b.active != null) vals.active = b.active;
    if (b.currency_id != null) vals.currency_id = b.currency_id;
    if (Object.keys(vals).length) await o.update("product.pricelist", [id], vals);
    if (typeof b.partner_id === "number") await o.update("res.partner", [b.partner_id], { specific_property_product_pricelist: id });
    const [rec] = await o.search("product.pricelist", [["id", "=", id]], { fields: PRICELIST_FIELDS, limit: 1 });
    if (!rec) throw new HttpError(404, `Price list with ID ${id} not found.`);
    return summaryOf(rec);
  });

  change("delete", "/:pricelist_id", async (o, req) => {
    const id = idParam(req.params.pricelist_id!, "Price list with ID");
    const [pl] = await o.search("product.pricelist", [["id", "=", id]], { fields: ["id", "name"], limit: 1 });
    if (!pl) throw new HttpError(404, `Price list with ID ${id} not found.`);
    // Unlink customers and delete the rules first; failures there don't stop the delete.
    try {
      const partners = await o.searchAll("res.partner", [["specific_property_product_pricelist", "=", id]], { fields: ["id"] });
      for (const ids of chunks(partners.map((p) => p.id))) {
        await o.update("res.partner", ids, { specific_property_product_pricelist: false });
      }
    } catch (err) {
      req.log.warn({ err, pricelist: id }, "unlinking customers before delete failed");
    }
    try {
      const items = await o.searchAll("product.pricelist.item", [["pricelist_id", "=", id]], { fields: ["id"] });
      for (const ids of chunks(items.map((i) => i.id))) await o.remove("product.pricelist.item", ids);
    } catch (err) {
      req.log.warn({ err, pricelist: id }, "deleting rules before delete failed");
    }
    await o.remove("product.pricelist", [id]);
    return { success: true, message: `Price list '${pl.name}' (ID ${id}) was successfully deleted.`, deleted_id: id };
  });

  change("post", "/items", async (o, req) => {
    const b = (req.body ?? {}) as Record<string, unknown>;
    if (typeof b.pricelist_id !== "number") throw new HttpError(422, "pricelist_id is required.");
    const vals: Record<string, unknown> = {
      pricelist_id: b.pricelist_id,
      applied_on: str(b.applied_on) ?? "1_product",
      min_quantity: Math.max(1, Math.round(b.min_quantity == null ? 1 : num(b.min_quantity) || 1)),
      compute_price: str(b.compute_price) ?? "fixed",
      fixed_price: b.fixed_price == null ? 0 : num(b.fixed_price),
      percent_price: b.percent_price == null ? 0 : num(b.percent_price),
    };
    if (b.product_tmpl_id) {
      vals.product_tmpl_id = b.product_tmpl_id;
      vals.applied_on = "1_product";
    } else if (b.product_id) {
      vals.product_id = b.product_id;
      vals.applied_on = "0_product_variant";
    }
    if (b.date_start) vals.date_start = b.date_start;
    if (b.date_end) vals.date_end = b.date_end;
    return readItem(o, await o.create("product.pricelist.item", vals));
  });

  change("delete", "/items/:item_id", async (o, req) => {
    const id = idParam(req.params.item_id!, "Pricing rule");
    await o.remove("product.pricelist.item", [id]);
    return { success: true, message: `Pricing rule ${id} deleted successfully.` };
  });
}

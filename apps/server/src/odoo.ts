import type { McpClientManager } from "@unify-ops/mcp-core";

/** Odoo helpers for the Summary page, read through the built-in Odoo MCP server (odoo-mcp.ts). */
export class OdooToolError extends Error {}

/** Calls an MCP tool and returns its JSON result; tool errors become OdooToolError. */
export async function callOdoo<T>(
  manager: McpClientManager,
  serverId: string,
  tool: string,
  args: Record<string, unknown>,
): Promise<T> {
  const result = (await manager.callTool(serverId, tool, args)) as {
    isError?: boolean;
    content?: { type: string; text?: string }[];
    structuredContent?: unknown;
  };
  const text = (result.content ?? []).find((c) => c.type === "text")?.text ?? "";
  if (result.isError) throw new OdooToolError(text || `Odoo call ${tool} failed`);
  if (result.structuredContent && typeof result.structuredContent === "object") return result.structuredContent as T;
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new OdooToolError(`Odoo call ${tool} returned an unreadable answer`);
  }
}

// ─── Sales & purchase summary ────────────────────────────────────────────────

/** MCP tools a source needs for the Summary page. */
export const SUMMARY_TOOLS = ["aggregate_records"];

export type Granularity = "month" | "year";

export interface SummaryPeriod {
  key: string; // "2026-03" or "2026"
  label: string; // "Mar 2026" or "2026"
  /** Before VAT (untaxed), net of credit notes and refunds. */
  sales: number;
  purchase: number;
  net: number;
  /** VAT on those invoices and bills; net_vat is output VAT less input VAT (what's payable). */
  sales_vat: number;
  purchase_vat: number;
  net_vat: number;
  /** Including VAT: the untaxed amount plus its VAT. */
  sales_total: number;
  purchase_total: number;
  net_total: number;
  sales_count: number;
  purchase_count: number;
}

const ZERO_PERIOD = {
  sales: 0, purchase: 0, net: 0, sales_vat: 0, purchase_vat: 0, net_vat: 0,
  sales_total: 0, purchase_total: 0, net_total: 0, sales_count: 0, purchase_count: 0,
};

/** Rounds the amounts and fills in the nets and the with-VAT totals from sales, purchase and VAT. */
function finishPeriod<T extends typeof ZERO_PERIOD>(p: T): T {
  const sales = round2(p.sales);
  const purchase = round2(p.purchase);
  const salesVat = round2(p.sales_vat);
  const purchaseVat = round2(p.purchase_vat);
  return {
    ...p,
    sales,
    purchase,
    net: round2(sales - purchase),
    sales_vat: salesVat,
    purchase_vat: purchaseVat,
    net_vat: round2(salesVat - purchaseVat),
    sales_total: round2(sales + salesVat),
    purchase_total: round2(purchase + purchaseVat),
    net_total: round2(sales + salesVat - purchase - purchaseVat),
  };
}

export interface SalesPurchaseSummary {
  /** Set when companies use different currencies and the summary covers only this one. */
  company?: { id: number; name: string } | null;
  /** Every company, listed only when their currencies differ (to choose from). */
  companies?: SummaryCompany[];
  granularity: Granularity;
  year: number | null;
  currency: string | null;
  totals: Omit<SummaryPeriod, "key" | "label">;
  periods: SummaryPeriod[];
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const SALES_TYPES = new Set(["out_invoice", "out_refund"]);
const PURCHASE_TYPES = new Set(["in_invoice", "in_refund"]);

/**
 * Turns a date group value into "YYYY-MM" / "YYYY". Odoo 17/18 (via the gateway)
 * gives [rangeStart, label]; Odoo 19 gives [value, label] or a plain value.
 */
export function periodKey(value: unknown, granularity: Granularity): string | null {
  const candidates = (Array.isArray(value) ? value : [value]).filter((v): v is string => typeof v === "string");
  for (const v of candidates) {
    const m = /^(\d{4})-(\d{2})/.exec(v);
    if (m) return granularity === "month" ? `${m[1]}-${m[2]}` : m[1]!;
    const y = /^(\d{4})$/.exec(v.trim());
    if (y && granularity === "year") return y[1]!;
  }
  for (const v of candidates) {
    // Labels such as "January 2026" or "W01 2026"; only month labels are parsed.
    const m = /^([A-Za-z]+)\s+(\d{4})$/.exec(v.trim());
    if (m) {
      const idx = MONTHS.findIndex((name) => m[1]!.toLowerCase().startsWith(name.toLowerCase()));
      if (idx >= 0) return granularity === "month" ? `${m[2]}-${String(idx + 1).padStart(2, "0")}` : m[2]!;
    }
  }
  return null;
}

function labelFor(key: string, granularity: Granularity): string {
  if (granularity === "year") return key;
  const [y, m] = key.split("-");
  return `${MONTHS[Number(m) - 1]} ${y}`;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * Builds the summary from account.move groups (invoice_date:<granularity>, move_type).
 * amount_untaxed_signed is in company currency and signed by direction: customer
 * invoices positive and credit notes negative; vendor bills negative and refunds
 * positive, so purchases are negated to show as a positive spend.
 */
export function buildSummary(
  groups: Record<string, unknown>[],
  granularity: Granularity,
  year: number | null,
  currency: string | null,
): SalesPurchaseSummary {
  const dateField = `invoice_date:${granularity}`;
  const byKey = new Map<string, SummaryPeriod>();
  const bucket = (key: string) => {
    let p = byKey.get(key);
    if (!p) {
      p = { key, label: labelFor(key, granularity), ...ZERO_PERIOD };
      byKey.set(key, p);
    }
    return p;
  };

  if (granularity === "month" && year) {
    for (let m = 1; m <= 12; m++) bucket(`${year}-${String(m).padStart(2, "0")}`);
  }

  for (const g of groups) {
    const key = periodKey(g[dateField], granularity);
    const type = typeof g.move_type === "string" ? g.move_type : Array.isArray(g.move_type) ? g.move_type[0] : null;
    if (!key || typeof type !== "string") continue;
    const amount = Number(g["amount_untaxed_signed:sum"] ?? 0) || 0;
    const vat = Number(g["amount_tax_signed:sum"] ?? 0) || 0;
    const count = Number(g.__count ?? 0) || 0;
    const p = bucket(key);
    // Signed amounts: invoices and vendor refunds are positive, credit notes and bills negative.
    if (SALES_TYPES.has(type)) {
      p.sales += amount;
      p.sales_vat += vat;
      if (type === "out_invoice") p.sales_count += count;
    } else if (PURCHASE_TYPES.has(type)) {
      p.purchase -= amount;
      p.purchase_vat -= vat;
      if (type === "in_invoice") p.purchase_count += count;
    }
  }

  const periods = [...byKey.values()].sort((a, b) => a.key.localeCompare(b.key)).map(finishPeriod);

  const sum = { ...ZERO_PERIOD };
  for (const p of periods) {
    sum.sales += p.sales;
    sum.purchase += p.purchase;
    sum.sales_vat += p.sales_vat;
    sum.purchase_vat += p.purchase_vat;
    sum.sales_count += p.sales_count;
    sum.purchase_count += p.purchase_count;
  }
  const totals = finishPeriod(sum);

  return { granularity, year, currency, totals, periods };
}

export interface SummaryCompany {
  id: number;
  name: string;
  currency: string | null;
}

/** The user's companies with their currencies (Odoo record rules limit the list to what they can see). */
async function companies(manager: McpClientManager, serverId: string): Promise<SummaryCompany[]> {
  const res = await callOdoo<{ records?: { id?: number; name?: string; currency_id?: unknown }[] }>(manager, serverId, "search_records", {
    model: "res.company",
    fields: ["name", "currency_id"],
    order: "sequence, id",
    limit: 50,
  });
  return (res.records ?? []).map((r) => ({
    id: Number(r.id ?? 0),
    name: String(r.name ?? ""),
    currency: Array.isArray(r.currency_id) && typeof r.currency_id[1] === "string" ? r.currency_id[1] : null,
  }));
}

export async function fetchSummary(
  manager: McpClientManager,
  serverId: string,
  granularity: Granularity,
  year: number | null,
  companyId?: number | null,
): Promise<SalesPurchaseSummary> {
  const domain: unknown[] = [
    ["state", "=", "posted"],
    ["move_type", "in", ["out_invoice", "out_refund", "in_invoice", "in_refund"]],
  ];
  if (granularity === "month" && year) {
    domain.push(["invoice_date", ">=", `${year}-01-01`], ["invoice_date", "<=", `${year}-12-31`]);
  }
  // amount_untaxed_signed and amount_tax_signed are in each company's own currency. Companies sharing one
  // currency can be added up; when currencies differ, the summary covers one company.
  const all = await companies(manager, serverId);
  const currencies = new Set(all.map((c) => c.currency));
  let company: SummaryCompany | null = null;
  if (currencies.size > 1) {
    company = all.find((c) => c.id === companyId) ?? all[0]!;
    domain.push(["company_id", "=", company.id]);
  }
  const currency = company?.currency ?? all[0]?.currency ?? null;
  const agg = await callOdoo<{ groups?: Record<string, unknown>[]; truncated?: boolean }>(manager, serverId, "aggregate_records", {
    model: "account.move",
    group_by: [`invoice_date:${granularity}`, "move_type"],
    measures: ["amount_untaxed_signed:sum", "amount_tax_signed:sum"],
    domain,
    limit: 200,
  });
  const summary = buildSummary(agg.groups ?? [], granularity, year, currency);
  return {
    ...summary,
    company: company ? { id: company.id, name: company.name } : null,
    companies: currencies.size > 1 ? all : [],
  };
}

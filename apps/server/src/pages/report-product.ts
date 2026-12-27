import type { FastifyInstance } from "fastify";
import type { Domain, OdooPage, PageDeps, Rec } from "./odoo.ts";
import { odooError } from "./odoo.ts";
import { PageError, m2oId, m2oName, num, queryKey, round2, str } from "./payments-shared.ts";

// Product report: purchases and sales of one product, from posted invoices or confirmed orders.
// Ported from the Odoo Ops Suite routers/summary.py.

const PRODUCT_FIELDS = ["id", "name", "default_code", "uom_id", "list_price", "standard_price", "categ_id", "sale_ok", "purchase_ok", "active"];
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

interface Line {
  line_id: number;
  move_id: number;
  document_number: string;
  date: string;
  direction: "purchased" | "sold";
  move_type: string;
  is_refund: boolean;
  partner_id: number | null;
  partner_name: string;
  description: string;
  quantity: number;
  uom_name: string | null;
  price_unit: number;
  discount: number;
  subtotal: number;
  currency: string;
}

function formatProduct(r: Rec) {
  return {
    id: r.id,
    name: str(r.name) ?? "Unnamed Product",
    default_code: str(r.default_code),
    uom_name: m2oName(r.uom_id),
    list_price: num(r.list_price),
    standard_price: num(r.standard_price),
    categ_name: m2oName(r.categ_id),
    sale_ok: r.sale_ok !== false,
    purchase_ok: r.purchase_ok !== false,
    active: r.active !== false,
  };
}

const isDate = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`));

export function resolveRange(q: { month?: string; year?: string; date_from?: string; date_to?: string }): [string | null, string | null, string] {
  const { date_from: from, date_to: to } = q;
  if (from || to) {
    for (const [label, v] of [["date_from", from], ["date_to", to]] as const) {
      if (v && !isDate(v)) throw new PageError(400, `Invalid ${label} format '${v}'. Expected YYYY-MM-DD.`);
    }
    if (from && to) return [from, to, `${from} to ${to}`];
    return from ? [from, null, `From ${from}`] : [null, to!, `Up to ${to}`];
  }
  if (q.month) {
    const m = /^(\d{4})-(\d{1,2})$/.exec(q.month.trim());
    const y = Number(m?.[1]);
    const mo = Number(m?.[2]);
    if (!m || mo < 1 || mo > 12) throw new PageError(400, `Invalid month value '${q.month}'. Expected YYYY-MM.`);
    const last = new Date(Date.UTC(y, mo, 0)).getUTCDate();
    const mm = String(mo).padStart(2, "0");
    return [`${y}-${mm}-01`, `${y}-${mm}-${last}`, `${MONTHS[mo - 1]} ${y}`];
  }
  if (q.year) {
    const y = Number(q.year);
    if (!Number.isInteger(y) || y < 1900 || y > 2100) throw new PageError(400, "Invalid year.");
    return [`${y}-01-01`, `${y}-12-31`, `Year ${y}`];
  }
  return [null, null, "All time"];
}

async function invoiceLines(odoo: OdooPage, productId: number, uom: string | null, from: string | null, to: string | null) {
  const domain: Domain = [
    ["product_id", "=", productId],
    ["parent_state", "=", "posted"],
    ["move_type", "in", ["out_invoice", "out_refund", "in_invoice", "in_refund"]],
    ["display_type", "in", ["product", false]],
  ];
  if (from) domain.push(["move_id.invoice_date", ">=", from]);
  if (to) domain.push(["move_id.invoice_date", "<=", to]);
  const raw = await odoo.searchAll("account.move.line", domain, {
    fields: ["id", "move_id", "move_type", "partner_id", "name", "quantity", "price_unit", "discount", "price_subtotal", "product_uom_id", "date", "currency_id"],
    order: "date desc, id desc",
  });
  const moveIds = [...new Set(raw.map((r) => m2oId(r.move_id)).filter((x): x is number => x !== null))];
  const moves = new Map((await odoo.read("account.move", moveIds, ["name", "invoice_date", "date", "partner_id", "move_type", "currency_id"])).map((m) => [m.id, m]));

  let currency = "AED";
  const lines: Line[] = raw.map((r) => {
    const moveId = m2oId(r.move_id) ?? 0;
    const move = moves.get(moveId) ?? ({} as Partial<Rec>);
    const moveType = str(r.move_type) ?? str(move.move_type) ?? "out_invoice";
    const lineCurrency = m2oName(r.currency_id) ?? m2oName(move.currency_id) ?? "AED";
    currency = lineCurrency;
    return {
      line_id: r.id,
      move_id: moveId,
      document_number: str(move.name) ?? m2oName(r.move_id) ?? `MOVE#${moveId}`,
      date: (str(move.invoice_date) ?? str(r.date) ?? str(move.date) ?? "").slice(0, 10),
      direction: moveType === "in_invoice" || moveType === "in_refund" ? "purchased" : "sold",
      move_type: moveType,
      is_refund: moveType === "in_refund" || moveType === "out_refund",
      partner_id: m2oId(r.partner_id) ?? m2oId(move.partner_id),
      partner_name: m2oName(r.partner_id) ?? m2oName(move.partner_id) ?? "Unknown",
      description: str(r.name) ?? "",
      quantity: num(r.quantity),
      uom_name: m2oName(r.product_uom_id) ?? uom,
      price_unit: num(r.price_unit),
      discount: num(r.discount),
      subtotal: num(r.price_subtotal),
      currency: lineCurrency,
    };
  });
  return { lines, currency, warning: null as string | null };
}

const ORDER_CONFIGS = [
  {
    line: "purchase.order.line", order: "purchase.order", direction: "purchased" as const, states: ["purchase", "done"],
    qty: "product_qty", partner: "partner_id",
    fields: ["id", "order_id", "partner_id", "name", "product_qty", "price_unit", "price_subtotal", "product_uom", "currency_id"],
  },
  {
    line: "sale.order.line", order: "sale.order", direction: "sold" as const, states: ["sale", "done"],
    qty: "product_uom_qty", partner: "order_partner_id",
    fields: ["id", "order_id", "order_partner_id", "name", "product_uom_qty", "price_unit", "discount", "price_subtotal", "product_uom", "currency_id"],
  },
];

async function orderLines(odoo: OdooPage, productId: number, uom: string | null, from: string | null, to: string | null) {
  const lines: Line[] = [];
  const warnings: string[] = [];
  let currency = "AED";
  for (const cfg of ORDER_CONFIGS) {
    const domain: Domain = [["product_id", "=", productId], ["state", "in", cfg.states]];
    if (from) domain.push(["order_id.date_order", ">=", `${from} 00:00:00`]);
    if (to) domain.push(["order_id.date_order", "<=", `${to} 23:59:59`]);
    let raw: Rec[];
    try {
      raw = await odoo.searchAll(cfg.line, domain, { fields: cfg.fields, order: "id desc" });
    } catch {
      // Purchase or Sales may not be installed.
      warnings.push(`${cfg.order} unavailable in Odoo`);
      continue;
    }
    const orderIds = [...new Set(raw.map((r) => m2oId(r.order_id)).filter((x): x is number => x !== null))];
    const orders = new Map((await odoo.read(cfg.order, orderIds, ["name", "date_order", "partner_id", "currency_id"])).map((o) => [o.id, o]));
    for (const r of raw) {
      const orderId = m2oId(r.order_id) ?? 0;
      const o = orders.get(orderId) ?? ({} as Partial<Rec>);
      const lineCurrency = m2oName(r.currency_id) ?? m2oName(o.currency_id) ?? "AED";
      currency = lineCurrency;
      lines.push({
        line_id: r.id,
        move_id: orderId,
        document_number: str(o.name) ?? m2oName(r.order_id) ?? `ORD#${orderId}`,
        date: (str(o.date_order) ?? "").slice(0, 10),
        direction: cfg.direction,
        move_type: cfg.order,
        is_refund: false,
        partner_id: m2oId(r[cfg.partner]) ?? m2oId(o.partner_id),
        partner_name: m2oName(r[cfg.partner]) ?? m2oName(o.partner_id) ?? "Unknown",
        description: str(r.name) ?? "",
        quantity: num(r[cfg.qty]),
        uom_name: m2oName(r.product_uom) ?? uom,
        price_unit: num(r.price_unit),
        discount: num(r.discount),
        subtotal: num(r.price_subtotal),
        currency: lineCurrency,
      });
    }
  }
  return { lines, currency, warning: warnings.length ? warnings.join("; ") : null };
}

export function aggregate(lines: Line[]) {
  const t = { pq: 0, pl: 0, pa: 0, sq: 0, sl: 0, sa: 0 };
  const pDocs = new Set<number>();
  const sDocs = new Set<number>();
  const monthly = new Map<string, { pq: number; pl: number; pa: number; sq: number; sl: number; sa: number }>();
  for (const l of lines) {
    const sign = l.is_refund ? -1 : 1;
    const key = l.date.length >= 7 ? l.date.slice(0, 7) : "Unknown";
    const m = monthly.get(key) ?? { pq: 0, pl: 0, pa: 0, sq: 0, sl: 0, sa: 0 };
    monthly.set(key, m);
    if (l.direction === "purchased") {
      t.pq += l.quantity * sign; t.pl += 1; t.pa += l.subtotal * sign; pDocs.add(l.move_id);
      m.pq += l.quantity * sign; m.pl += 1; m.pa += l.subtotal * sign;
    } else {
      t.sq += l.quantity * sign; t.sl += 1; t.sa += l.subtotal * sign; sDocs.add(l.move_id);
      m.sq += l.quantity * sign; m.sl += 1; m.sa += l.subtotal * sign;
    }
  }
  const metrics = {
    purchased_qty: round2(t.pq), purchased_lines: t.pl, purchased_documents: pDocs.size, purchased_amount: round2(t.pa),
    avg_purchase_price: t.pq > 0 ? round2(t.pa / t.pq) : 0,
    sold_qty: round2(t.sq), sold_lines: t.sl, sold_documents: sDocs.size, sold_amount: round2(t.sa),
    avg_sale_price: t.sq > 0 ? round2(t.sa / t.sq) : 0,
    total_times_used: t.pl + t.sl, total_documents: pDocs.size + sDocs.size, net_qty: round2(t.pq - t.sq),
  };
  const monthly_breakdown = [...monthly.keys()].sort().map((key) => {
    const m = monthly.get(key)!;
    const ym = /^(\d{4})-(\d{2})$/.exec(key);
    const label = ym ? `${MONTHS[Number(ym[2]) - 1]!.slice(0, 3)} ${ym[1]}` : key;
    return {
      month: key, month_label: label,
      purchased_qty: round2(m.pq), purchased_lines: m.pl, purchased_amount: round2(m.pa),
      sold_qty: round2(m.sq), sold_lines: m.sl, sold_amount: round2(m.sa), total_lines: m.pl + m.sl,
    };
  });
  return { metrics, monthly_breakdown };
}

type ReportQuery = { product_id?: string; product_code?: string; month?: string; year?: string; date_from?: string; date_to?: string; source?: string };

export function registerProductReport(app: FastifyInstance, deps: PageDeps) {
  app.get<{ Querystring: { search?: string; limit?: string } }>("/api/v1/summary/products", async (req, reply) => {
    const odoo = deps.odoo(req, reply);
    if (!odoo) return reply;
    const limit = Math.max(1, Math.min(200, Math.floor(Number(req.query.limit ?? 50)) || 50));
    const term = req.query.search?.trim();
    const domain: Domain = term ? ["|", "|", ["name", "ilike", term], ["default_code", "ilike", term], ["barcode", "ilike", term]] : [];
    try {
      return await deps.cached(req, reply, queryKey("summary/products", req), async () =>
        (await odoo.search("product.product", domain, { fields: PRODUCT_FIELDS, order: "name asc", limit })).map(formatProduct),
      );
    } catch (err) {
      return odooError(reply, err);
    }
  });

  app.get<{ Querystring: ReportQuery }>("/api/v1/summary/product-report", async (req, reply) => {
    const q = req.query;
    const productId = q.product_id !== undefined && q.product_id !== "" ? Number(q.product_id) : null;
    const code = q.product_code?.trim();
    if (productId === null && !code) return reply.code(400).send({ detail: "Provide either product_id or product_code." });
    if (productId !== null && !Number.isInteger(productId)) return reply.code(400).send({ detail: "product_id must be a number." });
    const source = q.source ?? "invoices";
    if (source !== "invoices" && source !== "orders") return reply.code(400).send({ detail: "source is 'invoices' or 'orders'." });
    let range: ReturnType<typeof resolveRange>;
    try {
      range = resolveRange(q);
    } catch (err) {
      if (err instanceof PageError) return reply.code(err.status).send({ detail: err.message });
      throw err;
    }
    const [from, to, periodLabel] = range;
    const odoo = deps.odoo(req, reply);
    if (!odoo) return reply;
    try {
      return await deps.cached(req, reply, queryKey("summary/product-report", req), async () => {
        const domain: Domain = productId !== null ? [["id", "=", productId]] : [["default_code", "=ilike", code]];
        const found = await odoo.search("product.product", domain, { fields: PRODUCT_FIELDS, limit: 1 });
        if (!found[0]) throw new PageError(404, "Product not found in Odoo.");
        const product = formatProduct(found[0]);
        const r = source === "invoices"
          ? await invoiceLines(odoo, product.id, product.uom_name, from, to)
          : await orderLines(odoo, product.id, product.uom_name, from, to);
        r.lines.sort((a, b) => (b.date || "").localeCompare(a.date || "") || b.line_id - a.line_id);
        return {
          product, source, period_label: periodLabel, date_from: from, date_to: to, currency: r.currency,
          ...aggregate(r.lines), lines: r.lines, warning: r.warning,
        };
      });
    } catch (err) {
      if (err instanceof PageError) return reply.code(err.status).send({ detail: err.message });
      return odooError(reply, err);
    }
  });
}

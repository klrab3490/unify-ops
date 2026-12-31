import PDFDocument from "pdfkit";
type PDFDocumentType = typeof PDFDocument;

/**
 * The production build swaps "pdfkit" for its self-contained build (standard fonts
 * embedded; see scripts/build.mjs), because the regular builds read font files from
 * disk, which a single-file server bundle doesn't ship.
 */
function loadPdfkit(): PDFDocumentType {
  return PDFDocument;
}
import type { OdooPage, Rec } from "./odoo.ts";

/** Ported from legacy odoo/statement.py and services/pdf_generator.py. */

export interface InvoiceItem {
  id: number;
  name: string;
  invoice_date: string | null;
  invoice_date_due: string | null;
  amount_total: number;
  amount_residual: number;
  amount_paid: number;
  currency: string;
  state: string;
  payment_state: string;
  days_overdue: number;
  is_overdue: boolean;
}

export interface StatementData {
  partner_id: number;
  partner_name: string;
  partner_email: string | null;
  partner_phone: string | null;
  partner_street: string | null;
  partner_city: string | null;
  partner_country: string | null;
  partner_vat: string | null;
  currency_symbol: string;
  currency_code: string;
  statement_date: string;
  invoices: InvoiceItem[];
  aging: { current: number; days_1_30: number; days_31_60: number; days_61_90: number; days_90_plus: number; total_due: number };
  total_invoiced: number;
  total_paid: number;
  total_residual: number;
}

export interface CompanyInfo {
  name: string;
  currency: string | null;
  email?: string | null;
  phone?: string | null;
  website?: string | null;
  street?: string | null;
  city?: string | null;
  country?: string | null;
  vat?: string | null;
}

export class NotFound extends Error {}

const r2 = (n: number) => Math.round(n * 100) / 100;
const str = (v: unknown) => (typeof v === "string" && v ? v : null);
const m2oName = (v: unknown) => (Array.isArray(v) ? String(v[1]) : null);
export const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
/** A time as Odoo stores datetimes: UTC, "YYYY-MM-DD HH:MM:SS". */
export const odooUtc = (d: Date) => d.toISOString().slice(0, 19).replace("T", " ");

/**
 * A period on this machine's calendar ("this_month", "today", "2026-12", "2026-12-31", "2026") as a
 * UTC range [from, to) to compare with Odoo datetimes. Comparing local dates with Odoo's UTC text
 * put an email sent just after midnight on the 1st (local) in the month before. Null for "all" or
 * anything unrecognised.
 */
export function periodRange(period: string, now = new Date()): { from: string; to: string } | null {
  const y = now.getFullYear(), m = now.getMonth(), d = now.getDate();
  let start: Date, end: Date;
  const ym = /^(\d{4})-(\d{2})$/.exec(period);
  const ymd = /^(\d{4})-(\d{2})-(\d{2})$/.exec(period);
  if (period === "this_month") [start, end] = [new Date(y, m, 1), new Date(y, m + 1, 1)];
  else if (period === "today") [start, end] = [new Date(y, m, d), new Date(y, m, d + 1)];
  else if (ymd) [start, end] = [new Date(+ymd[1]!, +ymd[2]! - 1, +ymd[3]!), new Date(+ymd[1]!, +ymd[2]! - 1, +ymd[3]! + 1)];
  else if (ym) [start, end] = [new Date(+ym[1]!, +ym[2]! - 1, 1), new Date(+ym[1]!, +ym[2]!, 1)];
  else if (/^\d{4}$/.test(period)) [start, end] = [new Date(+period, 0, 1), new Date(+period + 1, 0, 1)];
  else return null;
  return { from: odooUtc(start), to: odooUtc(end) };
}

export const daysBetween = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from.slice(0, 10))) / 86_400_000);

const OPEN_INVOICES = [
  ["move_type", "in", ["out_invoice", "out_refund"]],
  ["state", "=", "posted"],
  ["payment_state", "in", ["not_paid", "partial"]],
];

export async function customersWithBalance(
  odoo: OdooPage,
  opts: { min_due: number; only_overdue: boolean; search?: string; limit: number },
) {
  const domain: unknown[] = [...OPEN_INVOICES];
  if (opts.only_overdue) domain.push(["invoice_date_due", "<", today()]);
  const invoices = await odoo.searchAll("account.move", domain, {
    fields: ["partner_id", "amount_residual", "invoice_date_due", "move_type"],
  });
  const agg = new Map<number, { total_due: number; count: number }>();
  for (const inv of invoices) {
    const p = inv.partner_id as [number, string] | false;
    if (!p) continue;
    let residual = Number(inv.amount_residual ?? 0);
    if (inv.move_type === "out_refund") residual = -Math.abs(residual);
    const a = agg.get(p[0]) ?? { total_due: 0, count: 0 };
    a.total_due += residual;
    a.count += 1;
    agg.set(p[0], a);
  }
  const ids = [...agg].filter(([, a]) => a.total_due >= opts.min_due).map(([id]) => id);
  if (!ids.length) return [];
  const pd: unknown[] = [["id", "in", ids]];
  if (opts.search) pd.push("|", ["name", "ilike", opts.search], ["email", "ilike", opts.search]);
  const partners = await odoo.search("res.partner", pd, { fields: ["id", "name", "email", "phone", "country_id", "vat"], limit: opts.limit });
  return partners
    .map((p) => {
      const a = agg.get(p.id) ?? { total_due: 0, count: 0 };
      return {
        id: p.id,
        name: String(p.name),
        email: str(p.email),
        phone: str(p.phone),
        total_due: r2(a.total_due),
        open_invoices_count: a.count,
        country: m2oName(p.country_id),
        vat: str(p.vat),
      };
    })
    .sort((a, b) => b.total_due - a.total_due);
}

export async function partnerStatement(odoo: OdooPage, partnerId: number, currencyFallback = ""): Promise<StatementData> {
  const [partner] = await odoo.search("res.partner", [["id", "=", partnerId]], {
    fields: ["id", "name", "email", "phone", "street", "city", "country_id", "vat"],
    limit: 1,
  });
  if (!partner) throw new NotFound(`Partner ID ${partnerId} not found in Odoo.`);
  const rows = await odoo.searchAll("account.move", [["partner_id", "=", partnerId], ...OPEN_INVOICES], {
    fields: ["id", "name", "invoice_date", "invoice_date_due", "amount_total", "amount_residual", "currency_id", "state", "payment_state", "move_type"],
    order: "invoice_date asc, id asc",
  });
  const now = today();
  let currency = currencyFallback;
  const aging = { current: 0, days_1_30: 0, days_31_60: 0, days_61_90: 0, days_90_plus: 0, total_due: 0 };
  let totalInvoiced = 0;
  let totalResidual = 0;
  let totalPaid = 0;
  const invoices: InvoiceItem[] = rows.map((inv: Rec) => {
    const invDate = str(inv.invoice_date) ?? "";
    const due = str(inv.invoice_date_due) ?? invDate;
    let total = Number(inv.amount_total ?? 0);
    let residual = Number(inv.amount_residual ?? 0);
    if (inv.move_type === "out_refund") {
      total = -Math.abs(total);
      residual = -Math.abs(residual);
    }
    const paid = total - residual;
    if (Array.isArray(inv.currency_id)) currency = String(inv.currency_id[1]);
    const diff = due ? daysBetween(due, now) : 0;
    const overdue = diff > 0;
    if (!overdue) aging.current += residual;
    else if (diff <= 30) aging.days_1_30 += residual;
    else if (diff <= 60) aging.days_31_60 += residual;
    else if (diff <= 90) aging.days_61_90 += residual;
    else aging.days_90_plus += residual;
    totalInvoiced += total;
    totalResidual += residual;
    totalPaid += paid;
    return {
      id: inv.id,
      name: str(inv.name) ?? `INV#${inv.id}`,
      invoice_date: invDate,
      invoice_date_due: due,
      amount_total: r2(total),
      amount_residual: r2(residual),
      amount_paid: r2(paid),
      currency,
      state: str(inv.state) ?? "posted",
      payment_state: str(inv.payment_state) ?? "not_paid",
      days_overdue: overdue ? diff : 0,
      is_overdue: overdue,
    };
  });
  for (const k of Object.keys(aging) as (keyof typeof aging)[]) aging[k] = r2(aging[k]);
  aging.total_due = r2(totalResidual);
  return {
    partner_id: partnerId,
    partner_name: String(partner.name),
    partner_email: str(partner.email),
    partner_phone: str(partner.phone),
    partner_street: str(partner.street),
    partner_city: str(partner.city),
    partner_country: m2oName(partner.country_id),
    partner_vat: str(partner.vat),
    currency_symbol: currency ? `${currency} ` : "",
    currency_code: currency,
    statement_date: now,
    invoices,
    aging,
    total_invoiced: r2(totalInvoiced),
    total_paid: r2(totalPaid),
    total_residual: r2(totalResidual),
  };
}

// ── PDF ──────────────────────────────────────────────────────────────────────

const NAVY = "#1A365D";
const BLUE = "#2B6CB0";
const INK = "#2D3748";
const MUTED = "#718096";
const LINE = "#E2E8F0";
const RED = "#C53030";

const money = (sym: string, n: number) => `${sym}${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** Statement of Account PDF, laid out like the legacy ReportLab statement. */
/** A letter-size PDF and the promise of its bytes once doc.end() is called. */
export function newStatementDoc(title: string) {
  const PDFDocument = loadPdfkit();
  const doc = new PDFDocument({ size: "LETTER", margin: 36, info: { Title: title } });
  const chunks: Buffer[] = [];
  doc.on("data", (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
  });
  return { doc, done };
}
export type StatementDoc = ReturnType<typeof newStatementDoc>["doc"];

/** Title left, company block right, then a rule. Returns the y below it. */
export function drawStatementHeader(doc: StatementDoc, title: string, company: CompanyInfo): number {
  const left = 36;
  const width = doc.page.width - 72;
  doc.font("Helvetica-Bold").fontSize(20).fillColor(NAVY).text(title, left, 40, { width: 280 });
  const titleBottom = doc.y;
  const companyLines = [
    company.street,
    [company.city, company.country].filter(Boolean).join(", ") || null,
    company.email ? `Email: ${company.email}` : null,
    company.phone ? `Phone: ${company.phone}` : null,
    company.vat ? `TRN / VAT: ${company.vat}` : null,
  ].filter(Boolean) as string[];
  doc.font("Helvetica-Bold").fontSize(9).fillColor(INK).text(company.name, left + 280, 40, { width: width - 280, align: "right" });
  doc.font("Helvetica").text(companyLines.join("\n"), { width: width - 280, align: "right" });
  const y = Math.max(doc.y, titleBottom, 80) + 8;
  doc.moveTo(left, y).lineTo(left + width, y).lineWidth(1.5).strokeColor("#CBD5E0").stroke();
  return y + 14;
}

export const STATEMENT_COLORS = { NAVY, BLUE, INK, MUTED, LINE, RED };
export { money as statementMoney };

export function statementPdf(s: StatementData, company: CompanyInfo): Promise<Buffer> {
  const { doc, done } = newStatementDoc(`Statement of Account ${s.partner_name}`);

  const left = 36;
  const width = doc.page.width - 72;
  const sym = s.currency_symbol;

  // 1. Header: title left, company right.
  let y = drawStatementHeader(doc, "STATEMENT OF ACCOUNT", company);

  // 2. Bill to + summary box.
  doc.font("Helvetica-Bold").fontSize(9).fillColor(INK).text("Bill To:", left, y);
  doc.text(s.partner_name);
  doc.font("Helvetica").text(
    [
      s.partner_street ?? "",
      `${s.partner_city ?? ""} ${s.partner_country ?? ""}`.trim(),
      `Email: ${s.partner_email ?? "N/A"}`,
      `Tax ID / VAT: ${s.partner_vat ?? "N/A"}`,
    ].join("\n"),
    { width: 290 },
  );
  const billBottom = doc.y;
  const boxX = left + 300;
  const boxW = width - 300;
  const summary: [string, string, string?][] = [
    ["Statement Date:", s.statement_date],
    ["Customer ID:", `#${s.partner_id}`],
    ["Currency:", s.currency_code || "-"],
    ["Total Invoiced:", money(sym, s.total_invoiced)],
    ["Total Paid:", money(sym, s.total_paid)],
    ["Total Outstanding:", money(sym, s.total_residual), RED],
  ];
  const boxH = summary.length * 13 + 14;
  doc.rect(boxX, y, boxW, boxH).fillAndStroke("#F7FAFC", LINE);
  summary.forEach(([k, v, color], i) => {
    const ry = y + 8 + i * 13;
    doc.font("Helvetica-Bold").fontSize(9).fillColor(color ?? INK).text(k, boxX + 8, ry, { continued: true });
    doc.font("Helvetica").text(` ${v}`);
  });
  y = Math.max(billBottom, y + boxH) + 20;

  // 3. Invoices table.
  doc.font("Helvetica-Bold").fontSize(11).fillColor(NAVY).text("Outstanding Invoices & Transactions", left, y);
  y = doc.y + 6;
  const cols = [110, 65, 65, 75, 75, 75, 75];
  const scale = width / cols.reduce((a, b) => a + b, 0);
  const w = cols.map((c) => c * scale);
  const right = [false, false, false, false, true, true, true];
  const row = (cells: string[], opts: { header?: boolean; bold?: boolean; fill?: string; colors?: (string | undefined)[] } = {}) => {
    const h = 18;
    if (y + h > doc.page.height - 60) {
      doc.addPage();
      y = 40;
    }
    if (opts.fill) doc.rect(left, y, width, h).fill(opts.fill);
    let x = left;
    cells.forEach((c, i) => {
      doc
        .font(opts.header || opts.bold ? "Helvetica-Bold" : "Helvetica")
        .fontSize(8)
        .fillColor(opts.header ? "#FFFFFF" : (opts.colors?.[i] ?? INK))
        .text(c, x + 4, y + 5, { width: w[i]! - 8, align: right[i] ? "right" : "left", lineBreak: false, ellipsis: true });
      x += w[i]!;
    });
    if (!opts.header) doc.moveTo(left, y + h).lineTo(left + width, y + h).lineWidth(0.5).strokeColor(LINE).stroke();
    y += h;
  };
  const header = ["Invoice / Ref", "Date", "Due Date", "Status", "Amount", "Paid", "Balance Due"];
  row(header, { header: true, fill: NAVY });
  if (!s.invoices.length) {
    row(["No outstanding invoices found. Account is fully settled.", "", "", "", "", "", money(sym, 0)]);
  }
  for (const inv of s.invoices) {
    row(
      [
        inv.name,
        inv.invoice_date || "-",
        inv.invoice_date_due || "-",
        inv.is_overdue ? `Overdue (${inv.days_overdue}d)` : "Current",
        money(sym, inv.amount_total),
        money(sym, inv.amount_paid),
        money(sym, inv.amount_residual),
      ],
      { colors: [undefined, undefined, undefined, inv.is_overdue ? RED : BLUE] },
    );
  }
  doc.moveTo(left, y).lineTo(left + width, y).lineWidth(1.5).strokeColor(BLUE).stroke();
  row(["TOTAL OUTSTANDING", "", "", "", money(sym, s.total_invoiced), money(sym, s.total_paid), money(sym, s.total_residual)], {
    bold: true,
    fill: "#EDF2F7",
  });
  y += 16;

  // 4. Aging.
  if (y + 70 > doc.page.height - 60) {
    doc.addPage();
    y = 40;
  }
  doc.font("Helvetica-Bold").fontSize(11).fillColor(NAVY).text("Aging Analysis", left, y);
  y = doc.y + 6;
  const ag = s.aging;
  const labels = ["Current", "1 - 30 Days", "31 - 60 Days", "61 - 90 Days", "90+ Days", "Total Balance"];
  const vals = [ag.current, ag.days_1_30, ag.days_31_60, ag.days_61_90, ag.days_90_plus, ag.total_due];
  const cw = width / 6;
  doc.rect(left, y, width, 18).fill(BLUE);
  doc.rect(left, y + 18, width, 18).fill("#F7FAFC");
  labels.forEach((l, i) => {
    doc.font("Helvetica-Bold").fontSize(8).fillColor("#FFFFFF").text(l, left + i * cw, y + 5, { width: cw, align: "center" });
    doc
      .font(i === 5 ? "Helvetica-Bold" : "Helvetica")
      .fillColor(INK)
      .text(money(sym, vals[i]!), left + i * cw, y + 23, { width: cw, align: "center" });
  });
  doc.rect(left, y, width, 36).lineWidth(1).strokeColor("#CBD5E0").stroke();
  y += 52;

  // 5. Footer.
  doc.moveTo(left, y).lineTo(left + width, y).lineWidth(1).strokeColor("#CBD5E0").stroke();
  doc
    .font("Helvetica-Oblique")
    .fontSize(8.5)
    .fillColor(MUTED)
    .text(
      `Please quote your Customer ID and invoice numbers when making payment.${company.email ? ` For billing inquiries, contact us at ${company.email}.` : ""} Thank you for your business!`,
      left,
      y + 8,
      { width },
    );

  doc.end();
  return done;
}

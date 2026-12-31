import { neutralizeFormula } from "./clients.ts";
import { drawStatementHeader, newStatementDoc, STATEMENT_COLORS, statementMoney, today, type CompanyInfo } from "./soa-statement.ts";

/**
 * Statement of an Outstanding account split month by month: a summary of every month,
 * then each month's open invoices with a subtotal, then payments and credits. Built from
 * the same data as the Monthly Breakdown tab (outstandingLines), so the two always agree.
 */

export interface MonthlyStatementInvoice {
  invoice_number?: unknown;
  invoice_date?: unknown;
  due_date?: unknown;
  invoice_amount?: unknown;
  outstanding_amount?: unknown;
  is_overdue?: unknown;
  days_overdue?: unknown;
}

export interface MonthlyStatementData {
  outstanding_id: number;
  customer_name: unknown;
  email: unknown;
  outstanding_amount: number;
  overdue_amount: number;
  total_payments: number;
  payment_terms?: string | null;
  monthly_breakdown: {
    month_key: unknown;
    month_label: unknown;
    total_pending: number;
    total_invoiced: number;
    overdue_pending: number;
    invoices: MonthlyStatementInvoice[];
  }[];
  payments: { payment_number?: unknown; payment_date?: unknown; method?: unknown; amount?: unknown }[];
}

const s = (v: unknown) => (v === null || v === undefined || v === false ? "" : String(v));
const n = (v: unknown) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const r2 = (x: number) => Math.round(x * 100) / 100;
const fixed = (x: number) => r2(x).toFixed(2);

/** Oldest month first, as a statement reads; "unknown" (no date) goes last. */
function monthsOldestFirst(d: MonthlyStatementData) {
  return [...d.monthly_breakdown].sort((a, b) => {
    const x = s(a.month_key);
    const y = s(b.month_key);
    if (x === "unknown") return 1;
    if (y === "unknown") return -1;
    return x.localeCompare(y);
  });
}

const status = (inv: MonthlyStatementInvoice) =>
  inv.is_overdue ? (n(inv.days_overdue) ? `Overdue (${n(inv.days_overdue)}d)` : "Overdue") : "Current";

/** Safe as a download name on every OS. */
export function monthlyStatementFilename(d: MonthlyStatementData, ext: "pdf" | "csv"): string {
  const name = s(d.customer_name).replace(/[^\p{L}\p{N}]+/gu, "_").replace(/^_+|_+$/g, "").slice(0, 60) || "Account";
  return `Monthly_Statement_${name}_${d.outstanding_id}_${today()}.${ext}`;
}

/**
 * Content-Disposition for a download. Header values must be ASCII (Node throws on anything else),
 * so `filename` gets an ASCII stand-in and `filename*` (RFC 5987) carries the real name, which
 * browsers prefer: an Arabic customer name still downloads under that name.
 */
export function attachmentDisposition(filename: string): string {
  const ascii = filename.normalize("NFKD").replace(/[^\x20-\x7e]/g, "").replace(/["\\]/g, "").replace(/_{2,}/g, "_") || "download";
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename).replace(/['()*]/g, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`)}`;
}

// ── CSV ──────────────────────────────────────────────────────────────────────

export function monthlyStatementCsv(d: MonthlyStatementData, currency: string | null): string {
  const cur = currency || "";
  const cell = (raw: string) => {
    const v = neutralizeFormula(raw);
    return /[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
  };
  const rows: string[][] = [
    ["Monthly Statement of Account"],
    ["Customer", s(d.customer_name)],
    ["Account", String(d.outstanding_id)],
    ["Statement date", today()],
    ["Currency", cur],
    ["Outstanding", fixed(d.outstanding_amount)],
    ["Overdue", fixed(d.overdue_amount)],
    ["Payments received", fixed(d.total_payments)],
    [],
    ["Month", "Invoice", "Invoice date", "Due date", "Status", "Invoice amount", "Balance due", "Overdue", "Running total"],
  ];
  let running = 0;
  let invoiced = 0;
  let pending = 0;
  let overdue = 0;
  for (const m of monthsOldestFirst(d)) {
    const label = s(m.month_label);
    for (const inv of m.invoices) {
      const left = n(inv.outstanding_amount);
      running += left;
      rows.push([
        label, s(inv.invoice_number), s(inv.invoice_date), s(inv.due_date), status(inv),
        fixed(n(inv.invoice_amount)), fixed(left), fixed(inv.is_overdue ? left : 0), fixed(running),
      ]);
    }
    rows.push([`${label} total`, `${m.invoices.length} invoice${m.invoices.length === 1 ? "" : "s"}`, "", "", "", fixed(m.total_invoiced), fixed(m.total_pending), fixed(m.overdue_pending), fixed(running)]);
    invoiced += m.total_invoiced;
    pending += m.total_pending;
    overdue += m.overdue_pending;
  }
  rows.push(["Total", "", "", "", "", fixed(invoiced), fixed(pending), fixed(overdue), fixed(running)]);
  if (d.payments.length) {
    rows.push([], ["Payments and credits"], ["Reference", "Date", "Method", "Amount"]);
    for (const p of d.payments) rows.push([s(p.payment_number), s(p.payment_date), s(p.method), fixed(n(p.amount))]);
    rows.push(["Total applied", "", "", fixed(d.total_payments)]);
  }
  return "\uFEFF" + rows.map((r) => r.map(cell).join(",")).join("\r\n") + "\r\n";
}

// ── PDF ──────────────────────────────────────────────────────────────────────

export function monthlyStatementPdf(d: MonthlyStatementData, company: CompanyInfo): Promise<Buffer> {
  const { NAVY, BLUE, INK, MUTED, LINE, RED } = STATEMENT_COLORS;
  const { doc, done } = newStatementDoc(`Monthly Statement of Account ${s(d.customer_name)}`);
  const left = 36;
  const width = doc.page.width - 72;
  const bottom = () => doc.page.height - 60;
  const sym = company.currency ? `${company.currency} ` : "";
  const money = (x: number) => statementMoney(sym, x);
  const months = monthsOldestFirst(d);

  let y = drawStatementHeader(doc, "MONTHLY STATEMENT OF ACCOUNT", company);

  // Bill to + summary box.
  doc.font("Helvetica-Bold").fontSize(9).fillColor(INK).text("Bill To:", left, y);
  doc.text(s(d.customer_name));
  doc.font("Helvetica").text([`Email: ${s(d.email) || "N/A"}`, d.payment_terms ? `Payment terms: ${d.payment_terms}` : ""].filter(Boolean).join("\n"), { width: 290 });
  const billBottom = doc.y;
  const boxX = left + 300;
  const boxW = width - 300;
  const summary: [string, string, string?][] = [
    ["Statement Date:", today()],
    ["Account:", `#${d.outstanding_id}`],
    ["Currency:", company.currency || "-"],
    ["Months with open dues:", String(months.length)],
    ["Payments Received:", money(d.total_payments)],
    ["Overdue:", money(d.overdue_amount), d.overdue_amount > 0 ? RED : undefined],
    ["Total Outstanding:", money(d.outstanding_amount), RED],
  ];
  const boxH = summary.length * 13 + 14;
  doc.rect(boxX, y, boxW, boxH).fillAndStroke("#F7FAFC", LINE);
  summary.forEach(([k, v, color], i) => {
    const ry = y + 8 + i * 13;
    doc.font("Helvetica-Bold").fontSize(9).fillColor(color ?? INK).text(k, boxX + 8, ry, { continued: true });
    doc.font("Helvetica").text(` ${v}`);
  });
  y = Math.max(billBottom, y + boxH) + 20;

  // A table writer: fixed column widths, new page (with the header repeated) when full.
  type RowOpts = { header?: boolean; bold?: boolean; fill?: string; colors?: (string | undefined)[]; indent?: boolean };
  const table = (cols: number[], right: boolean[], header: string[]) => {
    const scale = width / cols.reduce((a, b) => a + b, 0);
    const w = cols.map((c) => c * scale);
    const row = (cells: string[], o: RowOpts = {}) => {
      const h = 18;
      if (y + h > bottom()) {
        doc.addPage();
        y = 40;
        if (!o.header) row(header, { header: true, fill: NAVY });
      }
      if (o.fill) doc.rect(left, y, width, h).fill(o.fill);
      let x = left;
      cells.forEach((c, i) => {
        const pad = o.indent && i === 0 ? 14 : 4;
        doc
          .font(o.header || o.bold ? "Helvetica-Bold" : "Helvetica")
          .fontSize(8)
          .fillColor(o.header ? "#FFFFFF" : (o.colors?.[i] ?? INK))
          .text(c, x + pad, y + 5, { width: w[i]! - pad - 4, align: right[i] ? "right" : "left", lineBreak: false, ellipsis: true });
        x += w[i]!;
      });
      if (!o.header) doc.moveTo(left, y + h).lineTo(left + width, y + h).lineWidth(0.5).strokeColor(LINE).stroke();
      y += h;
    };
    row(header, { header: true, fill: NAVY });
    return row;
  };
  const heading = (text: string, need = 60) => {
    if (y + need > bottom()) {
      doc.addPage();
      y = 40;
    }
    doc.font("Helvetica-Bold").fontSize(11).fillColor(NAVY).text(text, left, y);
    y = doc.y + 6;
  };
  const totalRule = () => doc.moveTo(left, y).lineTo(left + width, y).lineWidth(1.5).strokeColor(BLUE).stroke();

  // 1. Month-by-month summary.
  heading("Summary by Month");
  const sumRow = table([110, 55, 85, 85, 85, 90], [false, true, true, true, true, true], ["Month", "Invoices", "Invoiced", "Balance Due", "Overdue", "Running Total"]);
  let running = 0;
  const totals = { count: 0, invoiced: 0, pending: 0, overdue: 0 };
  if (!months.length) sumRow(["No open invoices. Account has no dues by month.", "", "", "", "", money(0)]);
  for (const m of months) {
    running += m.total_pending;
    totals.count += m.invoices.length;
    totals.invoiced += m.total_invoiced;
    totals.pending += m.total_pending;
    totals.overdue += m.overdue_pending;
    sumRow(
      [s(m.month_label), String(m.invoices.length), money(m.total_invoiced), money(m.total_pending), money(m.overdue_pending), money(running)],
      { colors: [undefined, undefined, undefined, undefined, m.overdue_pending > 0 ? RED : MUTED] },
    );
  }
  totalRule();
  sumRow(["TOTAL", String(totals.count), money(totals.invoiced), money(totals.pending), money(totals.overdue), money(running)], { bold: true, fill: "#EDF2F7" });
  y += 16;

  // 2. Each month's invoices with a subtotal.
  if (months.length) {
    heading("Invoices by Month", 80);
    const header = ["Invoice / Ref", "Date", "Due Date", "Status", "Amount", "Balance Due"];
    const invRow = table([125, 70, 70, 85, 80, 80], [false, false, false, false, true, true], header);
    for (const m of months) {
      // Keep a month's title with at least its first invoice.
      if (y + 36 > bottom()) {
        doc.addPage();
        y = 40;
        invRow(header, { header: true, fill: NAVY });
      }
      invRow([s(m.month_label), "", "", "", "", ""], { bold: true, fill: "#EBF4FF", colors: [NAVY] });
      for (const inv of m.invoices) {
        invRow(
          [s(inv.invoice_number) || "Invoice", s(inv.invoice_date) || "-", s(inv.due_date) || "-", status(inv), money(n(inv.invoice_amount)), money(n(inv.outstanding_amount))],
          { indent: true, colors: [undefined, undefined, undefined, inv.is_overdue ? RED : BLUE] },
        );
      }
      invRow([`${s(m.month_label)} subtotal`, "", "", "", money(m.total_invoiced), money(m.total_pending)], { bold: true, fill: "#F7FAFC" });
    }
    totalRule();
    invRow(["TOTAL BALANCE DUE", "", "", "", money(totals.invoiced), money(totals.pending)], { bold: true, fill: "#EDF2F7" });
    y += 16;
  }

  // 3. Payments and credits on file.
  if (d.payments.length) {
    heading("Payments & Credits Received", 80);
    const payRow = table([160, 100, 140, 110], [false, false, false, true], ["Reference", "Date", "Method", "Amount"]);
    for (const p of d.payments) payRow([s(p.payment_number), s(p.payment_date) || "-", s(p.method) || "Payment", `-${money(n(p.amount))}`], { colors: [undefined, undefined, undefined, "#2F855A"] });
    totalRule();
    payRow(["TOTAL APPLIED", "", "", `-${money(d.total_payments)}`], { bold: true, fill: "#EDF2F7" });
    y += 16;
  }

  // Footer: only to a new page when its own lines don't fit above the page margin.
  const note = `Net outstanding on the account is ${money(d.outstanding_amount)}. Please quote your account number and invoice numbers when making payment.${company.email ? ` For billing inquiries, contact us at ${company.email}.` : ""} Thank you for your business!`;
  doc.font("Helvetica-Oblique").fontSize(8.5);
  if (y + 8 + doc.heightOfString(note, { width }) > doc.page.height - doc.page.margins.bottom) {
    doc.addPage();
    y = 40;
  }
  doc.moveTo(left, y).lineTo(left + width, y).lineWidth(1).strokeColor("#CBD5E0").stroke();
  doc
    .font("Helvetica-Oblique")
    .fontSize(8.5)
    .fillColor(MUTED)
    .text(note, left, y + 8, { width });

  doc.end();
  return done;
}

import { test } from "node:test";
import assert from "node:assert/strict";
import { buildSummary, periodKey } from "./odoo.ts";
import { normalizeOdooUrl } from "./odoo-mcp.ts";

test("Odoo URLs are reduced to their origin", () => {
  assert.equal(normalizeOdooUrl("https://Acme.odoo.com/odoo/action-12"), "https://acme.odoo.com");
  assert.equal(normalizeOdooUrl("erp.acme.com:8443"), "https://erp.acme.com:8443");
  assert.equal(normalizeOdooUrl("http://localhost:8069/web"), "http://localhost:8069");
  assert.throws(() => normalizeOdooUrl("  "));
  assert.throws(() => normalizeOdooUrl("acme"));
});

test("period keys come from range starts, values or month labels", () => {
  assert.equal(periodKey(["2026-03-01", "March 2026"], "month"), "2026-03");
  assert.equal(periodKey(["2026-01-01 00:00:00", "2026"], "year"), "2026");
  assert.equal(periodKey("2025", "year"), "2025");
  assert.equal(periodKey("February 2026", "month"), "2026-02");
  assert.equal(periodKey(false, "month"), null);
});

test("summary nets refunds and shows purchases as positive spend", () => {
  const s = buildSummary(
    [
      { "invoice_date:month": ["2026-01-01", "January 2026"], move_type: "out_invoice", "amount_untaxed_signed:sum": 1000, __count: 4 },
      { "invoice_date:month": ["2026-01-01", "January 2026"], move_type: "out_refund", "amount_untaxed_signed:sum": -100, __count: 1 },
      { "invoice_date:month": ["2026-01-01", "January 2026"], move_type: "in_invoice", "amount_untaxed_signed:sum": -600, __count: 2 },
      { "invoice_date:month": ["2026-01-01", "January 2026"], move_type: "in_refund", "amount_untaxed_signed:sum": 50, __count: 1 },
      { "invoice_date:month": ["2026-03-01", "March 2026"], move_type: "out_invoice", "amount_untaxed_signed:sum": 200.125, __count: 1 },
    ],
    "month",
    2026,
    "AED",
  );
  assert.equal(s.periods.length, 12, "every month of the year is listed");
  const jan = s.periods[0]!;
  assert.deepEqual(
    { key: jan.key, label: jan.label, sales: jan.sales, purchase: jan.purchase, net: jan.net },
    { key: "2026-01", label: "Jan 2026", sales: 900, purchase: 550, net: 350 },
  );
  assert.equal(jan.sales_count, 4);
  assert.equal(jan.purchase_count, 2);
  assert.equal(s.periods[1]!.sales, 0);
  assert.deepEqual(s.totals, { sales: 1100.13, purchase: 550, net: 550.13, sales_count: 5, purchase_count: 2 });
  assert.equal(s.currency, "AED");
});

test("yearly summary lists only years with documents", () => {
  const s = buildSummary(
    [
      { "invoice_date:year": ["2025-01-01", "2025"], move_type: "out_invoice", "amount_untaxed_signed:sum": 10, __count: 1 },
      { "invoice_date:year": ["2024-01-01", "2024"], move_type: "in_invoice", "amount_untaxed_signed:sum": -5, __count: 1 },
    ],
    "year",
    null,
    null,
  );
  assert.deepEqual(
    s.periods.map((p) => [p.key, p.sales, p.purchase]),
    [
      ["2024", 0, 5],
      ["2025", 10, 0],
    ],
  );
});

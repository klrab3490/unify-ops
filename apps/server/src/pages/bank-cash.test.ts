import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import Fastify from "fastify";
import { McpClientManager } from "@unify-ops/mcp-core";
import { TempStore } from "../cache.ts";
import { makePageDeps, type Domain, type OdooPage, type Rec } from "./odoo.ts";
import { registerBankCashPages } from "./bank-cash.ts";

const RECONCILABLE = new Set([101, 102, 201]); // bank, cash, outstanding receipts
const ACCOUNT_TYPE: Record<number, string> = { 101: "asset_cash", 102: "asset_cash", 201: "asset_current", 301: "asset_receivable", 401: "liability_payable", 501: "expense", 601: "equity" };

/** An in-memory Odoo that applies the domain operators the ledger uses. */
class FakeOdoo implements Partial<OdooPage> {
  db: Record<string, Rec[]>;
  constructor(db: Record<string, Rec[]>) {
    this.db = db;
  }
  private value(r: Rec, f: string): unknown {
    if (f === "account_id.reconcile") return RECONCILABLE.has(m2o(r.account_id) ?? -1);
    if (f === "account_type") return ACCOUNT_TYPE[m2o(r.account_id) ?? -1];
    const raw = r[f];
    return Array.isArray(raw) ? raw[0] : raw;
  }
  private match(r: Rec, domain: Domain) {
    return domain.every((leaf) => {
      if (!Array.isArray(leaf)) return true;
      const [f, op, v] = leaf as [string, string, unknown];
      const val = this.value(r, f);
      switch (op) {
        case "=": return val === v || (v === false && (val === undefined || val === false));
        case "!=": return v === false ? val !== undefined && val !== false : val !== v;
        case "in": return (v as unknown[]).includes(val);
        case "not in": return !(v as unknown[]).includes(val);
        case "<": return String(val) < String(v);
        case "<=": return String(val) <= String(v);
        case ">=": return String(val) >= String(v);
        default: throw new Error(`fake: ${op}`);
      }
    });
  }
  async search<T extends Rec = Rec>(model: string, domain: Domain) {
    return (this.db[model] ?? []).filter((r) => this.match(r, domain)) as T[];
  }
  async searchAll<T extends Rec = Rec>(model: string, domain: Domain) {
    return this.search<T>(model, domain);
  }
  async group(model: string, groupBy: string[], measures: string[], domain: Domain) {
    const out = new Map<unknown, Record<string, unknown>>();
    for (const r of await this.search(model, domain)) {
      const key = this.value(r, groupBy[0]!);
      const g = out.get(key) ?? { [groupBy[0]!]: r[groupBy[0]!] };
      out.set(key, g);
      for (const m of measures) {
        const [f, agg] = m.split(":") as [string, string];
        const v = r[f];
        if (agg === "sum") g[m] = Number(g[m] ?? 0) + Number(v ?? 0);
        if (agg === "max") g[m] = g[m] === undefined || String(v) > String(g[m]) ? v : g[m];
      }
    }
    return [...out.values()];
  }
  async company() {
    return { id: 1, name: "Acme", currency: "AED", logo_png_base64: null };
  }
}

const m2o = (v: unknown) => (Array.isArray(v) ? (v[0] as number) : null);

function line(id: number, move: number, account: number, journal: number, date: string, balance: number, extra: Partial<Rec> = {}): Rec {
  return {
    id, move_id: [move, `MOVE/${move}`], account_id: [account, `Acc ${account}`], journal_id: [journal, `J${journal}`], date,
    balance, debit: Math.max(0, balance), credit: Math.max(0, -balance), amount_residual: balance, amount_currency: balance,
    currency_id: [130, "AED"], parent_state: "posted", reconciled: false, payment_id: false, partner_id: false, name: `line ${id}`, ref: false,
    ...extra,
  };
}

function seed(): Record<string, Rec[]> {
  return {
    "account.journal": [
      { id: 1, name: "Bank", code: "BNK1", type: "bank", currency_id: false, default_account_id: [101, "Bank"], bank_account_id: [9, "AE07 0331"] },
      { id: 2, name: "Cash", code: "CSH1", type: "cash", currency_id: false, default_account_id: [102, "Cash"], bank_account_id: false },
      { id: 3, name: "Sales", code: "INV", type: "sale", currency_id: false, default_account_id: [700, "Sales"] },
    ],
    "account.move.line": [
      // Opening balance, posted in Miscellaneous to the bank account.
      line(1, 10, 101, 9, "2026-11-30", 1000), line(2, 10, 601, 9, "2026-11-30", -1000),
      // A customer receipt on a statement line (Dec).
      line(3, 11, 101, 1, "2026-12-05", 500, { partner_id: [7, "Client A"], name: "Receipt INV/1" }), line(4, 11, 301, 1, "2026-12-05", -500, { partner_id: [7, "Client A"] }),
      // Rent paid in cash; partner only on the expense line.
      line(5, 12, 102, 2, "2026-12-10", -200), line(6, 12, 501, 2, "2026-12-10", 200, { partner_id: [8, "Landlord"] }),
      // A registered payment not yet on a statement: sits on outstanding receipts.
      line(7, 13, 201, 1, "2026-12-20", 300, { payment_id: [5, "PBNK1/2026/5"], partner_id: [7, "Client A"] }), line(8, 13, 301, 1, "2026-12-20", -300, { partner_id: [7, "Client A"] }),
      // A matched payment: its outstanding line is reconciled, the statement line carries the money.
      line(9, 14, 201, 1, "2026-12-03", 50, { payment_id: [6, "PBNK1/2026/6"], reconciled: true, amount_residual: 0 }),
      // A draft entry doesn't count.
      line(11, 15, 101, 1, "2026-12-25", 9999, { parent_state: "draft" }),
      // Next year.
      line(12, 16, 101, 1, "2027-01-02", -100, { partner_id: [8, "Landlord"] }), line(13, 16, 401, 1, "2027-01-02", 100),
    ],
  };
}

async function setup() {
  const dir = await mkdtemp(path.join(tmpdir(), "unify-bank-"));
  const odoo = new FakeOdoo(seed());
  const app = Fastify();
  const deps = makePageDeps({
    manager: new McpClientManager([]),
    sources: { activeOdoo: () => ({ id: "s1", label: "acme.odoo.com", serverId: "source-s1" }) },
    store: new TempStore(dir),
    dataDir: dir,
    odoo: () => odoo as unknown as OdooPage,
  });
  registerBankCashPages(app, deps);
  return { app, close: async () => { await app.close(); await rm(dir, { recursive: true, force: true }); } };
}

test("bank & cash accounts: balances include unmatched payments, not drafts", async () => {
  const { app, close } = await setup();
  try {
    const res = await app.inject({ method: "GET", url: "/api/v1/bank-cash/accounts" });
    assert.equal(res.statusCode, 200);
    const body = res.json();
    assert.equal(body.currency, "AED");
    assert.deepEqual(body.accounts.map((a: { name: string }) => a.name), ["Bank", "Cash"], "sales journal left out");
    const bank = body.accounts[0];
    assert.equal(bank.statement_balance, 1400); // 1000 + 500 - 100
    assert.equal(bank.outstanding_balance, 300);
    assert.equal(bank.current_balance, 1700);
    assert.equal(bank.bank_account, "AE07 0331");
    assert.equal(bank.last_transaction_date, "2027-01-02");
    assert.equal(body.accounts[1].current_balance, -200);
    assert.deepEqual(body.totals, { bank: 1700, cash: -200, all: 1500 });
  } finally {
    await close();
  }
});

test("bank & cash ledger: opening balance, in/out, running balance and who it was with", async () => {
  const { app, close } = await setup();
  try {
    const res = await app.inject({ method: "GET", url: "/api/v1/bank-cash/ledger?month=2026-12" });
    assert.equal(res.statusCode, 200);
    const body = res.json();
    assert.equal(body.period_label, "December 2026");
    assert.equal(body.summary.opening_balance, 1000);
    assert.equal(body.summary.total_in, 800);
    assert.equal(body.summary.total_out, 200);
    assert.equal(body.summary.closing_balance, 1600);
    assert.equal(body.summary.not_on_statement_count, 1);
    assert.deepEqual(body.lines.map((l: { id: number }) => l.id), [3, 5, 7], "reconciled outstanding and drafts left out");
    const [receipt, rent, pending] = body.lines;
    assert.deepEqual([receipt.partner_name, receipt.money_in, receipt.balance, receipt.counterpart, receipt.journal_name], ["Client A", 500, 1500, "Acc 301", "Bank"]);
    assert.deepEqual([rent.partner_name, rent.money_out, rent.balance, rent.journal_type], ["Landlord", 200, 1300, "cash"]);
    assert.deepEqual([pending.on_statement, pending.payment_name, pending.balance], [false, "PBNK1/2026/5", 1600]);
  } finally {
    await close();
  }
});

test("bank & cash ledger: one journal, by type, and bad input", async () => {
  const { app, close } = await setup();
  try {
    const cash = (await app.inject({ method: "GET", url: "/api/v1/bank-cash/ledger?type=cash&year=2026" })).json();
    assert.deepEqual(cash.lines.map((l: { id: number }) => l.id), [5]);
    assert.equal(cash.summary.closing_balance, -200);

    const bank = (await app.inject({ method: "GET", url: "/api/v1/bank-cash/ledger?journal_id=1&date_from=2027-01-01" })).json();
    assert.equal(bank.summary.opening_balance, 1800); // 1000 + 500 + 300 unmatched
    assert.equal(bank.summary.closing_balance, 1700);
    assert.equal(bank.lines[0].partner_name, "Landlord");

    assert.equal((await app.inject({ method: "GET", url: "/api/v1/bank-cash/ledger?journal_id=3" })).statusCode, 404);
    assert.equal((await app.inject({ method: "GET", url: "/api/v1/bank-cash/ledger?type=card" })).statusCode, 422);
    assert.equal((await app.inject({ method: "GET", url: "/api/v1/bank-cash/ledger?month=2026-13" })).statusCode, 400);
  } finally {
    await close();
  }
});

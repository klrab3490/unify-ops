import type { FastifyInstance } from "fastify";
import type { Domain, OdooPage, PageDeps, Rec } from "./odoo.ts";
import { odooError } from "./odoo.ts";
import { resolveRange } from "./report-product.ts";
import { PageError, m2oId, m2oName, num, queryKey, round2, str } from "./payments-shared.ts";

/**
 * Bank & Cash: each bank and cash journal's balance, and a ledger of every amount in and out.
 *
 * What counts as money in a journal:
 *  - every posted line on the journal's own account (its default_account_id), whichever journal
 *    posted it (opening balances and transfers are often entered in Miscellaneous);
 *  - payments registered on the journal that still sit on an outstanding receipts/payments
 *    account because no bank statement line has been matched to them yet. Only the part not yet
 *    matched counts, so a payment isn't counted twice once its statement line is reconciled.
 */

const JOURNAL_FIELDS = ["id", "name", "code", "type", "currency_id", "default_account_id", "bank_account_id", "company_id", "active"];
const LINE_FIELDS = [
  "id", "date", "move_id", "journal_id", "account_id", "partner_id", "name", "ref", "debit", "credit",
  "balance", "amount_residual", "amount_currency", "currency_id", "payment_id", "reconciled",
];

export type JournalType = "bank" | "cash";

interface Journal {
  id: number;
  name: string;
  code: string | null;
  type: JournalType;
  currency: string | null;
  account_id: number | null;
  account_name: string | null;
  bank_account: string | null;
}

export interface LedgerLine {
  id: number;
  date: string;
  move_id: number | null;
  move_name: string;
  journal_id: number | null;
  journal_name: string | null;
  journal_type: JournalType | null;
  partner_id: number | null;
  partner_name: string | null;
  counterpart: string | null;
  label: string | null;
  reference: string | null;
  payment_name: string | null;
  money_in: number;
  money_out: number;
  amount_currency: number | null;
  currency: string | null;
  balance: number;
  /** false: a registered payment not yet matched to a bank statement line. */
  on_statement: boolean;
}

function toJournal(r: Rec): Journal | null {
  const type = str(r.type);
  if (type !== "bank" && type !== "cash") return null;
  return {
    id: r.id,
    name: str(r.name) ?? `Journal #${r.id}`,
    code: str(r.code),
    type,
    currency: m2oName(r.currency_id),
    account_id: m2oId(r.default_account_id),
    account_name: m2oName(r.default_account_id),
    bank_account: m2oName(r.bank_account_id),
  };
}

async function loadJournals(odoo: OdooPage): Promise<Journal[]> {
  const rows = await odoo.search("account.journal", [["type", "in", ["bank", "cash"]]], { fields: JOURNAL_FIELDS, order: "type asc, sequence asc, id asc" });
  return rows.map(toJournal).filter((j): j is Journal => j !== null);
}

/** Lines on the journals' own accounts. */
function accountDomain(accountIds: number[]): Domain {
  return [["account_id", "in", accountIds], ["parent_state", "=", "posted"]];
}

/** Payments on the journals still waiting on an outstanding account for a statement line. */
function outstandingDomain(journalIds: number[], accountIds: number[]): Domain {
  return [
    ["journal_id", "in", journalIds],
    ["parent_state", "=", "posted"],
    ["payment_id", "!=", false],
    ["account_id", "not in", accountIds],
    ["account_id.reconcile", "=", true],
    ["account_type", "not in", ["asset_receivable", "liability_payable"]],
    ["reconciled", "=", false],
  ];
}

const sumOf = (rows: Record<string, unknown>[], measure: string) => rows.reduce((s, r) => s + num(r[measure]), 0);

/** Balance per journal: own account + unmatched outstanding payments, optionally before a date. */
async function balances(odoo: OdooPage, journals: Journal[], before?: string | null) {
  const accountIds = [...new Set(journals.map((j) => j.account_id).filter((x): x is number => x !== null))];
  const journalIds = journals.map((j) => j.id);
  const dated = (d: Domain): Domain => (before ? [...d, ["date", "<", before]] : d);
  const [byAccount, byJournal] = await Promise.all([
    accountIds.length ? odoo.group("account.move.line", ["account_id"], ["balance:sum", "amount_currency:sum"], dated(accountDomain(accountIds)), { limit: 1000 }) : [],
    journalIds.length ? odoo.group("account.move.line", ["journal_id"], ["amount_residual:sum"], dated(outstandingDomain(journalIds, accountIds)), { limit: 1000 }) : [],
  ]);
  const own = new Map<number, { balance: number; currency: number }>();
  for (const g of byAccount) {
    const id = m2oId(g.account_id);
    if (id !== null) own.set(id, { balance: num(g["balance:sum"]), currency: num(g["amount_currency:sum"]) });
  }
  const pending = new Map<number, number>();
  for (const g of byJournal) {
    const id = m2oId(g.journal_id);
    if (id !== null) pending.set(id, num(g["amount_residual:sum"]));
  }
  // Two journals sharing one account would count it twice; the first one keeps it.
  const claimed = new Set<number>();
  return new Map(
    journals.map((j) => {
      const a = j.account_id !== null && !claimed.has(j.account_id) ? own.get(j.account_id) : undefined;
      if (j.account_id !== null) claimed.add(j.account_id);
      const statement = a?.balance ?? 0;
      const outstanding = pending.get(j.id) ?? 0;
      return [j.id, { statement, outstanding, total: statement + outstanding, currencyAmount: a?.currency ?? 0 }];
    }),
  );
}

/** Which journals a request covers: one id, a type, or all of them. */
function pick(journals: Journal[], q: { journal_id?: string; type?: string }): Journal[] {
  if (q.journal_id !== undefined && q.journal_id !== "" && q.journal_id !== "all") {
    const id = Number(q.journal_id);
    if (!Number.isInteger(id) || id <= 0) throw new PageError(422, "journal_id must be a journal id.");
    const j = journals.find((x) => x.id === id);
    if (!j) throw new PageError(404, `Bank or cash journal #${id} not found.`);
    return [j];
  }
  const type = q.type ?? "all";
  if (type !== "all" && type !== "bank" && type !== "cash") throw new PageError(422, "type is bank, cash or all.");
  return type === "all" ? journals : journals.filter((j) => j.type === type);
}

async function companyCurrency(odoo: OdooPage): Promise<string> {
  try {
    return (await odoo.company()).currency ?? "AED";
  } catch {
    return "AED";
  }
}

type LedgerQuery = { journal_id?: string; type?: string; month?: string; year?: string; date_from?: string; date_to?: string };

export function registerBankCashPages(app: FastifyInstance, deps: PageDeps) {
  // Every bank and cash journal with its balance today.
  app.get("/api/v1/bank-cash/accounts", async (req, reply) => {
    const odoo = deps.odoo(req, reply);
    if (!odoo) return reply;
    try {
      return await deps.cached(req, reply, "bank-cash/accounts", async () => {
        const [journals, currency] = await Promise.all([loadJournals(odoo), companyCurrency(odoo)]);
        const bal = await balances(odoo, journals);
        const lastDates = journals.length
          ? await odoo.group("account.move.line", ["journal_id"], ["date:max"], [["journal_id", "in", journals.map((j) => j.id)], ["parent_state", "=", "posted"]], { limit: 1000 })
          : [];
        const last = new Map(lastDates.map((g) => [m2oId(g.journal_id), str(g["date:max"])]));
        const accounts = journals.map((j) => {
          const b = bal.get(j.id)!;
          const foreign = j.currency !== null && j.currency !== currency;
          return {
            ...j,
            statement_balance: round2(b.statement),
            outstanding_balance: round2(b.outstanding),
            current_balance: round2(b.total),
            balance_in_journal_currency: foreign ? round2(b.currencyAmount) : null,
            last_transaction_date: last.get(j.id) ?? null,
          };
        });
        const total = (t: JournalType) => round2(accounts.filter((a) => a.type === t).reduce((s, a) => s + a.current_balance, 0));
        return {
          currency,
          accounts,
          totals: { bank: total("bank"), cash: total("cash"), all: round2(accounts.reduce((s, a) => s + a.current_balance, 0)) },
        };
      });
    } catch (err) {
      return odooError(reply, err);
    }
  });

  // The ledger: opening balance, every amount in and out with who it was from or to, and the running balance.
  app.get<{ Querystring: LedgerQuery }>("/api/v1/bank-cash/ledger", async (req, reply) => {
    let range: ReturnType<typeof resolveRange>;
    try {
      range = resolveRange(req.query);
    } catch (err) {
      if (err instanceof PageError) return reply.code(err.status).send({ detail: err.message });
      throw err;
    }
    const [from, to, periodLabel] = range;
    const odoo = deps.odoo(req, reply);
    if (!odoo) return reply;
    try {
      return await deps.cached(req, reply, queryKey("bank-cash/ledger", req), async () => {
        const [all, currency] = await Promise.all([loadJournals(odoo), companyCurrency(odoo)]);
        const journals = pick(all, req.query);
        const accountIds = [...new Set(journals.map((j) => j.account_id).filter((x): x is number => x !== null))];
        const journalIds = journals.map((j) => j.id);
        const byAccount = new Map(journals.filter((j) => j.account_id !== null).map((j) => [j.account_id!, j]));
        const byId = new Map(all.map((j) => [j.id, j]));

        const period = (d: Domain): Domain => {
          const out = [...d];
          if (from) out.push(["date", ">=", from]);
          if (to) out.push(["date", "<=", to]);
          return out;
        };
        const [opening, own, pending] = await Promise.all([
          from ? balances(odoo, journals, from) : null,
          accountIds.length ? odoo.searchAll("account.move.line", period(accountDomain(accountIds)), { fields: LINE_FIELDS, order: "date asc, id asc" }) : [],
          journalIds.length ? odoo.searchAll("account.move.line", period(outstandingDomain(journalIds, accountIds)), { fields: LINE_FIELDS, order: "date asc, id asc" }) : [],
        ]);
        const openingBalance = opening ? [...opening.values()].reduce((s, b) => s + b.total, 0) : 0;

        // Who or what each entry was with: the other lines of the same entry.
        const moveIds = [...new Set([...own, ...pending].map((l) => m2oId(l.move_id)).filter((x): x is number => x !== null))];
        const others = moveIds.length
          ? await odoo.searchAll("account.move.line", [["move_id", "in", moveIds]], { fields: ["id", "move_id", "account_id", "partner_id"] })
          : [];
        const ownIds = new Set([...own, ...pending].map((l) => l.id));
        const counterparts = new Map<number, { accounts: Set<string>; partner: [number, string] | null }>();
        for (const o of others) {
          if (ownIds.has(o.id)) continue;
          const mid = m2oId(o.move_id);
          if (mid === null) continue;
          const c = counterparts.get(mid) ?? { accounts: new Set<string>(), partner: null };
          counterparts.set(mid, c);
          const acc = m2oName(o.account_id);
          if (acc) c.accounts.add(acc);
          const pid = m2oId(o.partner_id);
          if (!c.partner && pid !== null) c.partner = [pid, m2oName(o.partner_id) ?? ""];
        }

        const rows = [
          ...own.map((l) => ({ l, amount: num(l.balance), onStatement: true })),
          ...pending.map((l) => ({ l, amount: num(l.amount_residual), onStatement: false })),
        ].filter((r) => r.amount !== 0);
        rows.sort((a, b) => String(a.l.date ?? "").localeCompare(String(b.l.date ?? "")) || a.l.id - b.l.id);

        let running = openingBalance;
        let totalIn = 0;
        let totalOut = 0;
        const partners = new Set<string>();
        const lines: LedgerLine[] = rows.map(({ l, amount, onStatement }) => {
          running += amount;
          if (amount > 0) totalIn += amount;
          else totalOut -= amount;
          const mid = m2oId(l.move_id);
          const c = mid !== null ? counterparts.get(mid) : undefined;
          const accountJournal = byAccount.get(m2oId(l.account_id) ?? -1);
          const journal = onStatement && accountJournal ? accountJournal : (byId.get(m2oId(l.journal_id) ?? -1) ?? accountJournal);
          const partnerId = m2oId(l.partner_id) ?? c?.partner?.[0] ?? null;
          const partnerName = m2oName(l.partner_id) ?? c?.partner?.[1] ?? null;
          if (partnerName) partners.add(partnerName);
          const foreign = m2oName(l.currency_id);
          return {
            id: l.id,
            date: str(l.date) ?? "",
            move_id: mid,
            move_name: m2oName(l.move_id) ?? `Entry #${mid ?? l.id}`,
            journal_id: journal?.id ?? m2oId(l.journal_id),
            journal_name: journal?.name ?? m2oName(l.journal_id),
            journal_type: journal?.type ?? null,
            partner_id: partnerId,
            partner_name: partnerName,
            counterpart: c && c.accounts.size ? [...c.accounts].join(", ") : null,
            label: str(l.name),
            reference: str(l.ref),
            payment_name: m2oName(l.payment_id),
            money_in: round2(Math.max(0, amount)),
            money_out: round2(Math.max(0, -amount)),
            amount_currency: foreign && foreign !== currency ? round2(num(l.amount_currency)) : null,
            currency: foreign && foreign !== currency ? foreign : null,
            balance: round2(running),
            on_statement: onStatement,
          };
        });

        return {
          currency,
          period_label: periodLabel,
          date_from: from,
          date_to: to,
          journals: journals.map((j) => ({ id: j.id, name: j.name, type: j.type })),
          summary: {
            opening_balance: round2(openingBalance),
            total_in: round2(totalIn),
            total_out: round2(totalOut),
            net_change: round2(totalIn - totalOut),
            closing_balance: round2(running),
            transactions: lines.length,
            incoming_count: lines.filter((l) => l.money_in > 0).length,
            outgoing_count: lines.filter((l) => l.money_out > 0).length,
            not_on_statement_count: lines.filter((l) => !l.on_statement).length,
            partners: partners.size,
          },
          lines,
        };
      });
    } catch (err) {
      if (err instanceof PageError) return reply.code(err.status).send({ detail: err.message });
      return odooError(reply, err);
    }
  });
}

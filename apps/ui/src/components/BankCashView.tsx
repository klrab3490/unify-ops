"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  ArrowDownLeft,
  ArrowUpRight,
  Banknote,
  Calendar,
  ChevronLeft,
  ChevronRight,
  Clock,
  Download,
  Landmark,
  Loader2,
  RefreshCw,
  Search,
  Wallet,
  X,
} from "lucide-react";
import { fetchBankCashAccounts, fetchBankCashLedger } from "@/lib/api";
import { formatAmount } from "@/lib/format";
import type { BankCashAccount, BankCashAccountsResponse, BankCashLedgerResponse } from "@/types/bank-cash";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";

const CARD = "bg-white rounded-xl ring-1 ring-slate-200/80 shadow-[0_1px_2px_rgb(15_23_42/0.04)]";
const FIELD = "rounded-lg bg-slate-50 border-slate-200 shadow-none placeholder:text-slate-400 focus-visible:bg-white";
const SELECT = "bg-slate-50 border-slate-200 shadow-none text-[13px] font-medium text-slate-800";
const SEGMENTS = "w-full p-0.5 rounded-lg bg-slate-100 ring-1 ring-inset ring-slate-200/80 gap-0";
const SEGMENT =
  "flex-1 h-auto px-2.5 py-1.5 rounded-md text-[12.5px] font-medium text-slate-600 hover:bg-transparent hover:text-slate-900 data-[state=on]:bg-white data-[state=on]:text-slate-900 data-[state=on]:shadow-xs";
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

type Scope = number | "all" | "bank" | "cash";
type FilterMode = "month" | "year" | "range" | "all";

const signed = (n: number) => (n < 0 ? `−${formatAmount(Math.abs(n))}` : formatAmount(n));
const tone = (n: number) => (n < 0 ? "text-rose-700" : "text-slate-900");

function scopeKey(s: Scope): string {
  return typeof s === "number" ? String(s) : s;
}

interface BankCashViewProps {
  onToast: (msg: string, type: "success" | "error" | "info") => void;
}

export function BankCashView({ onToast }: BankCashViewProps) {
  const now = useMemo(() => new Date(), []);
  const currentYear = now.getFullYear();
  const currentMonth = now.getMonth() + 1;

  const [accounts, setAccounts] = useState<BankCashAccountsResponse | null>(null);
  const [ledger, setLedger] = useState<BankCashLedgerResponse | null>(null);
  const [loadingAccounts, setLoadingAccounts] = useState(true);
  /** The query the shown ledger (or its failure) answered; loading while it differs from the current one. */
  const [answeredKey, setAnsweredKey] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const [scope, setScope] = useState<Scope>("all");
  const [mode, setMode] = useState<FilterMode>("month");
  const [year, setYear] = useState(currentYear);
  const [month, setMonth] = useState(currentMonth);
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");

  const [direction, setDirection] = useState<"all" | "in" | "out">("all");
  const [search, setSearch] = useState("");

  const years = useMemo(() => Array.from({ length: 8 }, (_, i) => currentYear + 1 - i), [currentYear]);
  const currency = accounts?.currency ?? ledger?.currency ?? "AED";

  const loadAccounts = useCallback(
    (refresh = false) =>
      fetchBankCashAccounts(refresh)
        .then(setAccounts)
        .catch((err) => onToast(`Couldn't load bank & cash balances: ${err instanceof Error ? err.message : String(err)}`, "error"))
        .finally(() => setLoadingAccounts(false)),
    [onToast],
  );

  const ledgerQuery = useMemo(() => {
    if (mode === "range" && !dateFrom && !dateTo) return null;
    return {
      scope,
      month: mode === "month" ? `${year}-${String(month).padStart(2, "0")}` : undefined,
      year: mode === "year" ? year : undefined,
      dateFrom: mode === "range" && dateFrom ? dateFrom : undefined,
      dateTo: mode === "range" && dateTo ? dateTo : undefined,
    };
  }, [scope, mode, year, month, dateFrom, dateTo]);

  const queryKey = ledgerQuery ? JSON.stringify(ledgerQuery) : null;
  const loadingLedger = refreshing || (queryKey !== null && answeredKey !== queryKey);

  useEffect(() => {
    void loadAccounts();
  }, [loadAccounts]);

  useEffect(() => {
    if (!ledgerQuery || !queryKey) return;
    let cancelled = false;
    fetchBankCashLedger(ledgerQuery)
      .then((data) => !cancelled && setLedger(data))
      .catch((err) => !cancelled && onToast(`Couldn't load the ledger: ${err instanceof Error ? err.message : String(err)}`, "error"))
      .finally(() => !cancelled && setAnsweredKey(queryKey));
    return () => {
      cancelled = true;
    };
  }, [ledgerQuery, queryKey, onToast]);

  const refreshAll = () => {
    setLoadingAccounts(true);
    setRefreshing(true);
    void loadAccounts(true);
    const q = ledgerQuery;
    (q ? fetchBankCashLedger({ ...q, refresh: true }).then(setLedger) : Promise.resolve())
      .catch((err) => onToast(`Couldn't load the ledger: ${err instanceof Error ? err.message : String(err)}`, "error"))
      .finally(() => setRefreshing(false));
  };

  const stepMonth = (delta: number) => {
    let m = month + delta;
    let y = year;
    if (m < 1) [m, y] = [12, y - 1];
    if (m > 12) [m, y] = [1, y + 1];
    setMonth(m);
    setYear(y);
  };

  const lines = useMemo(() => {
    if (!ledger) return [];
    const q = search.trim().toLowerCase();
    return ledger.lines.filter((l) => {
      if (direction === "in" && l.money_in <= 0) return false;
      if (direction === "out" && l.money_out <= 0) return false;
      if (!q) return true;
      return [l.partner_name, l.move_name, l.label, l.reference, l.counterpart, l.payment_name, l.journal_name, l.date]
        .some((v) => v?.toLowerCase().includes(q));
    });
  }, [ledger, direction, search]);

  const filteredIn = lines.reduce((s, l) => s + l.money_in, 0);
  const filteredOut = lines.reduce((s, l) => s + l.money_out, 0);
  const showJournal = !ledger || ledger.journals.length > 1;
  const banks = accounts?.accounts.filter((a) => a.type === "bank") ?? [];
  const cashes = accounts?.accounts.filter((a) => a.type === "cash") ?? [];

  const exportCsv = () => {
    if (!ledger) return;
    const esc = (v: unknown) => {
      const s = String(v ?? "");
      return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const head = ["Date", "Entry", "Journal", "Paid to / received from", "Description", "Reference", "Counterpart account", "Money in", "Money out", "Balance", "Foreign amount", "Foreign currency", "On bank statement"];
    const rows = [
      ["", "", "", "Opening balance", "", "", "", "", "", ledger.summary.opening_balance, "", "", ""],
      ...lines.map((l) => [
        l.date, l.move_name, l.journal_name, l.partner_name, l.label, l.reference, l.counterpart,
        l.money_in || "", l.money_out || "", l.balance, l.amount_currency ?? "", l.currency ?? "", l.on_statement ? "Yes" : "Not yet",
      ]),
    ];
    const csv = [head, ...rows].map((r) => r.map(esc).join(",")).join("\n");
    const url = URL.createObjectURL(new Blob(["\ufeff" + csv], { type: "text/csv;charset=utf-8;" }));
    const a = document.createElement("a");
    const who = typeof scope === "number" ? (accounts?.accounts.find((x) => x.id === scope)?.name ?? `journal-${scope}`) : scope;
    a.href = url;
    a.download = `bank-cash-ledger-${who}-${ledger.period_label}.csv`.toLowerCase().replace(/\s+/g, "-");
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-6">
      {/* Balances */}
      <section className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <TotalCard label="Total bank & cash" amount={accounts?.totals.all} currency={currency} loading={loadingAccounts} Icon={Wallet} accent="bg-teal-50 text-teal-700"
          active={scope === "all"} onClick={() => setScope("all")} note={accounts ? `${accounts.accounts.length} account${accounts.accounts.length === 1 ? "" : "s"}` : undefined} />
        <TotalCard label="Bank balance" amount={accounts?.totals.bank} currency={currency} loading={loadingAccounts} Icon={Landmark} accent="bg-sky-50 text-sky-700"
          active={scope === "bank"} onClick={() => setScope("bank")} note={`${banks.length} bank account${banks.length === 1 ? "" : "s"}`} />
        <TotalCard label="Cash in hand" amount={accounts?.totals.cash} currency={currency} loading={loadingAccounts} Icon={Banknote} accent="bg-emerald-50 text-emerald-700"
          active={scope === "cash"} onClick={() => setScope("cash")} note={`${cashes.length} cash account${cashes.length === 1 ? "" : "s"}`} />
      </section>

      {accounts && accounts.accounts.length > 0 && (
        <section className={`${CARD} overflow-hidden`}>
          <div className="px-5 py-3.5 border-b border-slate-100 flex items-center justify-between gap-3">
            <div>
              <h3 className="text-[14px] font-semibold text-slate-900">Accounts</h3>
              <p className="text-[12px] text-slate-500">Current balance of every bank and cash journal in Odoo · click one to see its ledger</p>
            </div>
            <Button variant="outline" size="sm" onClick={refreshAll} disabled={loadingAccounts || loadingLedger}>
              <RefreshCw className={`w-3.5 h-3.5 ${loadingAccounts || loadingLedger ? "animate-spin" : ""}`} />
              Refresh from Odoo
            </Button>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3 p-4">
            {accounts.accounts.map((a) => (
              <AccountTile key={a.id} account={a} currency={currency} active={scope === a.id} onClick={() => setScope(a.id)} />
            ))}
          </div>
        </section>
      )}

      {accounts && accounts.accounts.length === 0 && !loadingAccounts && (
        <div className={`${CARD} p-10 text-center text-[13px] text-slate-500`}>No bank or cash journals were found in Odoo.</div>
      )}

      {/* Filters */}
      <section className={`${CARD} p-4 sm:p-5 space-y-4`}>
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-end">
          <div className="lg:col-span-5">
            <span className="block text-[12.5px] font-medium text-slate-700 mb-1.5">Account</span>
            <Select value={scopeKey(scope)} onValueChange={(v) => setScope(v === "all" || v === "bank" || v === "cash" ? v : Number(v))}>
              <SelectTrigger aria-label="Account" className={`${SELECT} w-full`}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all" className="text-[13px]">All bank & cash accounts</SelectItem>
                <SelectItem value="bank" className="text-[13px]">All bank accounts</SelectItem>
                <SelectItem value="cash" className="text-[13px]">All cash accounts</SelectItem>
                {banks.length > 0 && (
                  <SelectGroup>
                    <SelectLabel className="text-[11.5px]">Bank</SelectLabel>
                    {banks.map((a) => <SelectItem key={a.id} value={String(a.id)} className="text-[13px]">{a.name}</SelectItem>)}
                  </SelectGroup>
                )}
                {cashes.length > 0 && (
                  <SelectGroup>
                    <SelectLabel className="text-[11.5px]">Cash</SelectLabel>
                    {cashes.map((a) => <SelectItem key={a.id} value={String(a.id)} className="text-[13px]">{a.name}</SelectItem>)}
                  </SelectGroup>
                )}
              </SelectContent>
            </Select>
          </div>
          <div className="lg:col-span-7">
            <span className="block text-[12.5px] font-medium text-slate-700 mb-1.5">Period</span>
            <ToggleGroup type="single" spacing={1} value={mode} onValueChange={(v) => v && setMode(v as FilterMode)} aria-label="Period" className={SEGMENTS}>
              {([["month", "Month"], ["year", "Year"], ["range", "Custom"], ["all", "All time"]] as const).map(([id, label]) => (
                <ToggleGroupItem key={id} value={id} className={SEGMENT}>{label}</ToggleGroupItem>
              ))}
            </ToggleGroup>
          </div>
        </div>

        {mode !== "all" && (
          <div className="pt-3 border-t border-slate-100 flex flex-wrap items-center gap-2">
            <Calendar className="w-4 h-4 text-slate-400" />
            {mode === "month" && (
              <>
                <Button variant="secondary" size="icon-sm" onClick={() => stepMonth(-1)} aria-label="Previous month"><ChevronLeft className="w-4 h-4" /></Button>
                <Select value={String(month)} onValueChange={(v) => setMonth(Number(v))}>
                  <SelectTrigger size="sm" aria-label="Month" className={SELECT}><SelectValue /></SelectTrigger>
                  <SelectContent>{MONTHS.map((m, i) => <SelectItem key={m} value={String(i + 1)} className="text-[13px]">{m}</SelectItem>)}</SelectContent>
                </Select>
                <YearPicker value={year} years={years} onChange={setYear} />
                <Button variant="secondary" size="icon-sm" onClick={() => stepMonth(1)} aria-label="Next month"><ChevronRight className="w-4 h-4" /></Button>
                <Button variant="ghost" size="sm" onClick={() => { setYear(currentYear); setMonth(currentMonth); }} className="ml-1 text-[12px] text-teal-700 hover:bg-teal-50 hover:text-teal-800">This month</Button>
              </>
            )}
            {mode === "year" && <YearPicker value={year} years={years} onChange={setYear} />}
            {mode === "range" && (
              <>
                <Label className="flex items-center gap-1.5 text-[12.5px] font-normal text-slate-600">
                  From <Input type="date" value={dateFrom} onChange={(e) => setDateFrom(e.target.value)} className={`${FIELD} h-8 w-auto px-2.5 text-[13px] md:text-[13px]`} />
                </Label>
                <Label className="flex items-center gap-1.5 text-[12.5px] font-normal text-slate-600">
                  To <Input type="date" value={dateTo} onChange={(e) => setDateTo(e.target.value)} className={`${FIELD} h-8 w-auto px-2.5 text-[13px] md:text-[13px]`} />
                </Label>
                {!dateFrom && !dateTo && <span className="text-[12px] text-slate-400">Pick a start or end date</span>}
              </>
            )}
          </div>
        )}
      </section>

      {/* Ledger summary */}
      {ledger && (
        <section className="grid grid-cols-2 xl:grid-cols-4 gap-4">
          <Figure label="Opening balance" value={ledger.summary.opening_balance} currency={currency} hint={ledger.date_from ? `Before ${ledger.date_from}` : "Start of records"} />
          <Figure label="Money in" value={ledger.summary.total_in} currency={currency} hint={`${ledger.summary.incoming_count} receipt${ledger.summary.incoming_count === 1 ? "" : "s"}`} className="text-emerald-700" Icon={ArrowDownLeft} />
          <Figure label="Money out" value={ledger.summary.total_out} currency={currency} hint={`${ledger.summary.outgoing_count} payment${ledger.summary.outgoing_count === 1 ? "" : "s"}`} className="text-rose-700" Icon={ArrowUpRight} />
          <Figure label="Closing balance" value={ledger.summary.closing_balance} currency={currency} hint={`Net ${ledger.summary.net_change >= 0 ? "+" : "−"}${formatAmount(Math.abs(ledger.summary.net_change))} · ${ledger.period_label}`} />
        </section>
      )}

      {/* Ledger */}
      <section className={`${CARD} overflow-hidden`}>
        <div className="px-5 py-3.5 border-b border-slate-100 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div>
            <h3 className="text-[14px] font-semibold text-slate-900">Ledger{ledger ? ` · ${ledger.period_label}` : ""}</h3>
            <p className="text-[12px] text-slate-500">
              Every amount in and out, who it was paid to or received from, and the balance after each one
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <ToggleGroup type="single" spacing={1} value={direction} onValueChange={(v) => v && setDirection(v as typeof direction)} aria-label="Direction" className="p-0.5 rounded-lg bg-slate-100 ring-1 ring-inset ring-slate-200/80 gap-0">
              {([["all", "All"], ["in", "Money in"], ["out", "Money out"]] as const).map(([id, label]) => (
                <ToggleGroupItem key={id} value={id} className={`${SEGMENT} flex-none`}>{label}</ToggleGroupItem>
              ))}
            </ToggleGroup>
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search partner, entry, reference…" aria-label="Search the ledger"
                className={`${FIELD} h-8 w-64 pl-8 pr-7 text-[13px] md:text-[13px]`} />
              {search && (
                <button type="button" onClick={() => setSearch("")} aria-label="Clear search" className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700">
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
            <Button variant="outline" size="sm" onClick={exportCsv} disabled={!ledger || lines.length === 0}>
              <Download className="w-3.5 h-3.5" /> Export CSV
            </Button>
          </div>
        </div>

        {loadingLedger && !ledger ? (
          <div className="p-12 flex flex-col items-center gap-3 text-slate-500">
            <Loader2 className="w-6 h-6 animate-spin text-teal-700" />
            <span className="text-[13px]">Reading bank & cash entries from Odoo…</span>
          </div>
        ) : !ledger ? (
          <div className="p-12 text-center text-[13px] text-slate-500">Pick a period to see the ledger.</div>
        ) : (
          <div className={`overflow-x-auto transition-opacity ${loadingLedger ? "opacity-60" : ""}`}>
            <Table className="w-full text-left border-collapse text-[13px]">
              <TableHeader>
                <TableRow className="bg-slate-50/80 border-b border-slate-200/70 text-[12px] hover:bg-slate-50/80 [&_th]:h-auto [&_th]:text-slate-500">
                  <TableHead className="py-2.5 px-4">Date</TableHead>
                  <TableHead className="py-2.5 px-4">Entry</TableHead>
                  {showJournal && <TableHead className="py-2.5 px-4">Account</TableHead>}
                  <TableHead className="py-2.5 px-4">Paid to / received from</TableHead>
                  <TableHead className="py-2.5 px-4">Details</TableHead>
                  <TableHead className="py-2.5 px-4 text-right">Money in ({currency})</TableHead>
                  <TableHead className="py-2.5 px-4 text-right">Money out ({currency})</TableHead>
                  <TableHead className="py-2.5 px-4 text-right">Balance ({currency})</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                <TableRow className="bg-slate-50/40 hover:bg-slate-50/40">
                  <TableCell className="py-2.5 px-4 text-slate-500 tabular">{ledger.date_from ?? "—"}</TableCell>
                  <TableCell colSpan={showJournal ? 6 : 5} className="py-2.5 px-4 font-medium text-slate-600">Opening balance</TableCell>
                  <TableCell className={`py-2.5 px-4 text-right font-semibold tabular ${tone(ledger.summary.opening_balance)}`}>{signed(ledger.summary.opening_balance)}</TableCell>
                </TableRow>
                {lines.length === 0 ? (
                  <TableRow className="hover:bg-transparent">
                    <TableCell colSpan={showJournal ? 8 : 7} className="py-10 text-center text-slate-500">
                      {ledger.lines.length === 0 ? "No money came in or went out in this period." : "No entries match these filters."}
                    </TableCell>
                  </TableRow>
                ) : (
                  lines.map((l) => (
                    <TableRow key={`${l.id}-${l.on_statement}`} className="border-b border-slate-100 align-top">
                      <TableCell className="py-2.5 px-4 whitespace-nowrap text-slate-700 tabular">{l.date}</TableCell>
                      <TableCell className="py-2.5 px-4 whitespace-nowrap">
                        <div className="font-medium text-slate-800">{l.move_name}</div>
                        {l.payment_name && l.payment_name !== l.move_name && <div className="text-[11.5px] text-slate-500">{l.payment_name}</div>}
                      </TableCell>
                      {showJournal && (
                        <TableCell className="py-2.5 px-4 whitespace-nowrap">
                          <span className="inline-flex items-center gap-1.5 text-slate-700">
                            {l.journal_type === "cash" ? <Banknote className="w-3.5 h-3.5 text-emerald-600" /> : <Landmark className="w-3.5 h-3.5 text-sky-600" />}
                            {l.journal_name ?? "—"}
                          </span>
                        </TableCell>
                      )}
                      <TableCell className="py-2.5 px-4">
                        <div className="font-medium text-slate-900">{l.partner_name ?? <span className="text-slate-400 font-normal">No partner</span>}</div>
                        {l.counterpart && <div className="text-[11.5px] text-slate-500">{l.counterpart}</div>}
                      </TableCell>
                      <TableCell className="py-2.5 px-4 max-w-[340px]">
                        <div className="text-slate-700 break-words">{l.label ?? "—"}</div>
                        <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11.5px] text-slate-500">
                          {l.reference && <span>Ref: {l.reference}</span>}
                          {l.amount_currency !== null && <span className="tabular">{l.currency} {signed(l.amount_currency)}</span>}
                          {!l.on_statement && (
                            <Badge variant="outline" className="px-1.5 py-0 rounded text-[10.5px] font-medium bg-amber-50 text-amber-800 border-amber-600/20" title="Payment registered in Odoo but not yet matched to a bank statement line">
                              <Clock className="w-3 h-3" /> Not on statement yet
                            </Badge>
                          )}
                        </div>
                      </TableCell>
                      <TableCell className="py-2.5 px-4 text-right tabular font-medium text-emerald-700">{l.money_in ? formatAmount(l.money_in) : ""}</TableCell>
                      <TableCell className="py-2.5 px-4 text-right tabular font-medium text-rose-700">{l.money_out ? formatAmount(l.money_out) : ""}</TableCell>
                      <TableCell className={`py-2.5 px-4 text-right tabular font-semibold ${tone(l.balance)}`}>{signed(l.balance)}</TableCell>
                    </TableRow>
                  ))
                )}
              </TableBody>
              {lines.length > 0 && (
                <tfoot>
                  <tr className="bg-slate-50/80 border-t border-slate-200 text-[12.5px]">
                    <td colSpan={showJournal ? 5 : 4} className="py-2.5 px-4 font-medium text-slate-600">
                      {lines.length === ledger.lines.length ? `${lines.length} transaction${lines.length === 1 ? "" : "s"}` : `${lines.length} of ${ledger.lines.length} transactions shown`}
                    </td>
                    <td className="py-2.5 px-4 text-right tabular font-semibold text-emerald-700">{formatAmount(filteredIn)}</td>
                    <td className="py-2.5 px-4 text-right tabular font-semibold text-rose-700">{formatAmount(filteredOut)}</td>
                    <td className={`py-2.5 px-4 text-right tabular font-semibold ${tone(ledger.summary.closing_balance)}`}>{signed(ledger.summary.closing_balance)}</td>
                  </tr>
                </tfoot>
              )}
            </Table>
          </div>
        )}
      </section>
    </div>
  );
}

function YearPicker({ value, years, onChange }: { value: number; years: number[]; onChange: (y: number) => void }) {
  return (
    <Select value={String(value)} onValueChange={(v) => onChange(Number(v))}>
      <SelectTrigger size="sm" aria-label="Year" className={SELECT}><SelectValue /></SelectTrigger>
      <SelectContent>{years.map((y) => <SelectItem key={y} value={String(y)} className="text-[13px] tabular">{y}</SelectItem>)}</SelectContent>
    </Select>
  );
}

function TotalCard(props: {
  label: string;
  amount: number | undefined;
  currency: string;
  loading: boolean;
  Icon: React.ComponentType<{ className?: string }>;
  accent: string;
  active: boolean;
  onClick: () => void;
  note?: string;
}) {
  const { label, amount, currency, loading, Icon, accent, active, onClick, note } = props;
  return (
    <button type="button" onClick={onClick} aria-pressed={active}
      className={`${CARD} p-4 text-left transition hover:ring-slate-300 ${active ? "ring-2 ring-teal-600/70 hover:ring-teal-600/70" : ""}`}>
      <div className="flex items-center justify-between">
        <span className="text-[12.5px] font-medium text-slate-500">{label}</span>
        <span className={`w-8 h-8 rounded-lg flex items-center justify-center ${accent}`}><Icon className="w-4 h-4" /></span>
      </div>
      <div className="mt-2 flex items-baseline gap-1.5">
        <span className="text-[13px] text-slate-500">{currency}</span>
        {loading && amount === undefined ? (
          <span className="h-7 w-32 rounded bg-slate-100 animate-pulse" />
        ) : (
          <span className={`text-[26px] font-semibold tracking-tight tabular ${tone(amount ?? 0)}`}>{signed(amount ?? 0)}</span>
        )}
      </div>
      {note && <div className="mt-2 pt-2 border-t border-slate-100 text-[12px] text-slate-500">{note}</div>}
    </button>
  );
}

function AccountTile({ account: a, currency, active, onClick }: { account: BankCashAccount; currency: string; active: boolean; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} aria-pressed={active}
      className={`flex flex-col justify-start rounded-lg p-3.5 text-left ring-1 transition ${active ? "ring-2 ring-teal-600/70 bg-teal-50/40" : "ring-slate-200 hover:ring-slate-300 hover:bg-slate-50/60"}`}>
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5 text-[13px] font-semibold text-slate-900">
            {a.type === "cash" ? <Banknote className="w-3.5 h-3.5 text-emerald-600 shrink-0" /> : <Landmark className="w-3.5 h-3.5 text-sky-600 shrink-0" />}
            <span className="truncate">{a.name}</span>
          </div>
          <div className="mt-0.5 text-[11.5px] text-slate-500 truncate">{a.bank_account ?? a.account_name ?? (a.type === "cash" ? "Cash" : "Bank")}</div>
        </div>
        {a.code && <Badge variant="outline" className="px-1.5 py-0 text-[10.5px] font-mono bg-slate-50 text-slate-600 border-slate-200">{a.code}</Badge>}
      </div>
      <div className={`mt-2.5 text-[18px] font-semibold tabular ${tone(a.current_balance)}`}>
        <span className="text-[12px] font-normal text-slate-500 mr-1">{currency}</span>
        {signed(a.current_balance)}
      </div>
      {a.balance_in_journal_currency !== null && a.currency && (
        <div className="text-[11.5px] text-slate-500 tabular">{a.currency} {signed(a.balance_in_journal_currency)}</div>
      )}
      <div className="mt-1.5 space-y-0.5 text-[11.5px] text-slate-500">
        {a.outstanding_balance !== 0 && (
          <div className="flex justify-between gap-2">
            <span title="Registered payments not yet matched to a bank statement line">Not on statement yet</span>
            <span className="tabular text-amber-700">{signed(a.outstanding_balance)}</span>
          </div>
        )}
        <div className="flex justify-between gap-2">
          <span>Last entry</span>
          <span className="tabular">{a.last_transaction_date ?? "—"}</span>
        </div>
      </div>
    </button>
  );
}

function Figure(props: { label: string; value: number; currency: string; hint: string; className?: string; Icon?: React.ComponentType<{ className?: string }> }) {
  const { label, value, currency, hint, className, Icon } = props;
  return (
    <div className={`${CARD} p-4`}>
      <div className="flex items-center gap-1.5 text-[12.5px] font-medium text-slate-500">
        {Icon && <Icon className={`w-3.5 h-3.5 ${className ?? ""}`} />}
        {label}
      </div>
      <div className={`mt-1.5 text-[20px] font-semibold tracking-tight tabular ${className ?? tone(value)}`}>
        <span className="text-[12px] font-normal text-slate-500 mr-1">{currency}</span>
        {signed(value)}
      </div>
      <div className="mt-1 text-[12px] text-slate-500 truncate">{hint}</div>
    </div>
  );
}

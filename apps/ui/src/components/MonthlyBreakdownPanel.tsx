"use client";

import React, { useState, useEffect, useMemo } from "react";
import { ArrowDown, ArrowUp, ArrowUpDown, CalendarRange, CheckSquare, ChevronDown, ChevronRight, Download, FileSpreadsheet, FileText, Loader2, Search, Calendar, Receipt } from "lucide-react";
import { CustomerAuditItem, CustomerDetailResponse, InvoiceItem, MonthlyBreakdownItem } from "@/types/odoo";
import { downloadMonthlyStatement, fetchMonthlyPending } from "@/lib/api";
import { formatAmount } from "@/lib/format";
import { CreditBar, creditNote } from "./CustomerCard";
import { Badge } from "@/components/ui/badge";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";

/** The API sends each month's open invoices with it; the shared type doesn't list them yet. */
type MonthInvoice = Partial<InvoiceItem> & { id?: number };
function monthInvoices(m: MonthlyBreakdownItem): MonthInvoice[] {
  const list = (m as MonthlyBreakdownItem & { invoices?: MonthInvoice[] }).invoices;
  return Array.isArray(list) ? list : [];
}

type SortKey = "month" | "pending" | "overdue" | "unpaid";
type Sort = { key: SortKey; dir: "asc" | "desc" };
const SORT_VALUE: Record<SortKey, (m: MonthlyBreakdownItem) => number | string> = {
  month: (m) => m.month_key,
  pending: (m) => m.total_pending || 0,
  overdue: (m) => m.overdue_pending || 0,
  unpaid: (m) => m.unpaid_invoices_count || 0,
};

/** A table header that sorts its column; clicking again flips the direction. */
function SortHead({ label, k, sort, onSort, align = "right", className = "", title }: {
  label: string; k: SortKey; sort: Sort; onSort: (k: SortKey) => void; align?: "left" | "right"; className?: string; title?: string;
}) {
  const active = sort.key === k;
  const Icon = !active ? ArrowUpDown : sort.dir === "asc" ? ArrowUp : ArrowDown;
  return (
    <TableHead aria-sort={active ? (sort.dir === "asc" ? "ascending" : "descending") : "none"} className={`py-1.5 font-medium ${align === "right" ? "text-right" : "text-left"} ${className}`} title={title}>
      <Button
        variant="ghost"
        size="xs"
        onClick={() => onSort(k)}
        className={`-mx-2 h-7 px-2 text-[12px] font-medium ${align === "right" ? "flex-row-reverse" : ""} ${active ? "text-slate-900" : "text-slate-500"}`}
      >
        {label}
        <Icon className={`size-3 ${active ? "text-teal-700" : "text-slate-300"}`} />
      </Button>
    </TableHead>
  );
}

const HEAD = "text-[12px] bg-slate-50/60 [&_tr]:border-slate-100 [&_tr]:hover:bg-transparent [&_th]:h-auto [&_th]:text-slate-500";

interface MonthlyBreakdownPanelProps {
  customers: CustomerAuditItem[];
  selectedCustomerId: number | null;
  onSelectCustomer: (id: number | null) => void;
  onSelectForSOA: (id: number) => void;
  onError: (msg: string) => void;
}

export function MonthlyBreakdownPanel({
  customers,
  selectedCustomerId,
  onSelectCustomer,
  onSelectForSOA,
  onError,
}: MonthlyBreakdownPanelProps) {
  const [fetchedDetail, setFetchedDetail] = useState<CustomerDetailResponse | null>(null);
  const [searchTerm, setSearchTerm] = useState("");
  const [filterMode, setFilterMode] = useState<"all" | "overdue" | "top">("all");
  // Invoice sub-rows under each month: the switch opens all, a row's chevron opens one.
  const [showInvoices, setShowInvoices] = useState(false);
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  // Newest month first by default; numbers sort largest first on the first click.
  const [sort, setSort] = useState<Sort>({ key: "month", dir: "desc" });
  const onSort = (key: SortKey) => setSort((s) => (s.key === key ? { key, dir: s.dir === "asc" ? "desc" : "asc" } : { key, dir: "desc" }));

  const [downloading, setDownloading] = useState<"pdf" | "csv" | null>(null);
  const downloadStatement = async (id: number, format: "pdf" | "csv") => {
    setDownloading(format);
    try {
      await downloadMonthlyStatement(id, format);
    } catch (err) {
      onError("Failed to download the monthly statement: " + (err as Error).message);
    } finally {
      setDownloading(null);
    }
  };

  const detail = fetchedDetail?.outstanding_id === selectedCustomerId ? fetchedDetail : null;
  const isLoading = Boolean(selectedCustomerId) && !detail;

  // Auto-select first company with balance if none selected initially
  useEffect(() => {
    if (!selectedCustomerId && customers.length > 0) {
      onSelectCustomer(customers[0].outstanding_id);
    }
  }, [selectedCustomerId, customers, onSelectCustomer]);

  // Fetch breakdown when selectedCustomerId changes
  useEffect(() => {
    if (!selectedCustomerId) return;

    let isMounted = true;

    fetchMonthlyPending(selectedCustomerId)
      .then((data) => {
        if (isMounted) {
          setFetchedDetail(data);
        }
      })
      .catch((err) => {
        if (isMounted) {
          onError("Failed to fetch monthly breakdown: " + err.message);
        }
      });

    return () => {
      isMounted = false;
    };
  }, [selectedCustomerId, onError]);

  // Filtered customer selector list
  const filteredCompanyList = useMemo(() => {
    let list = customers.filter((c) => {
      const term = searchTerm.toLowerCase();
      return (
        c.customer_name.toLowerCase().includes(term) ||
        (c.email && c.email.toLowerCase().includes(term)) ||
        c.outstanding_id.toString().includes(term)
      );
    });

    // Highest balance first (so "Largest 12" really is the 12 largest).
    list = [...list].sort((a, b) => (b.outstanding_balance || 0) - (a.outstanding_balance || 0));

    if (filterMode === "overdue") {
      list = list.filter((c) => (c.overdue_amount || 0) > 0);
    } else if (filterMode === "top") {
      list = list.slice(0, 12);
    }

    return list;
  }, [customers, searchTerm, filterMode]);

  const filterOptions = [
    { id: "all" as const, label: "All", count: customers.length },
    { id: "overdue" as const, label: "Overdue", count: customers.filter((c) => (c.overdue_amount || 0) > 0).length },
    { id: "top" as const, label: "Largest 12" },
  ];

  const sortedMonths = [...(detail?.monthly_breakdown ?? [])].sort((a, b) => {
    const x = SORT_VALUE[sort.key](a);
    const y = SORT_VALUE[sort.key](b);
    const c = x < y ? -1 : x > y ? 1 : a.month_key < b.month_key ? 1 : -1;
    return sort.dir === "asc" ? c : -c;
  });
  const monthTotals = (detail?.monthly_breakdown ?? []).reduce(
    (t, m) => ({
      pending: t.pending + (m.total_pending || 0),
      overdue: t.overdue + (m.overdue_pending || 0),
      unpaid: t.unpaid + (m.unpaid_invoices_count || 0),
    }),
    { pending: 0, overdue: 0, unpaid: 0 }
  );

  const toggleMonth = (key: string) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  const maxMonthPending = detail
    ? Math.max(...detail.monthly_breakdown.map((m) => m.total_pending || 0), 1)
    : 1;

  return (
    <div className="grid grid-cols-1 lg:grid-cols-[320px_minmax(0,1fr)] gap-4 items-start">
      {/* ─── Company picker ─── */}
      <aside className="bg-white rounded-xl ring-1 ring-slate-200/80 shadow-[0_1px_2px_rgb(15_23_42/0.04)] lg:sticky lg:top-20 overflow-hidden">
        <div className="p-3 space-y-2 border-b border-slate-100">
          <div className="relative">
            <Search className="w-4 h-4 absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" />
            <Input
              type="search"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              placeholder="Search company or account"
              aria-label="Search company"
              className="h-9 text-[13px] md:text-[13px] pl-8 rounded-lg bg-slate-50 border-slate-200 shadow-none placeholder:text-slate-400 focus-visible:bg-white"
            />
          </div>
          <ToggleGroup
            type="single"
            spacing={1}
            value={filterMode}
            onValueChange={(v) => v && setFilterMode(v as typeof filterMode)}
            aria-label="Filter companies"
            className="w-full p-0.5 rounded-lg bg-slate-100 gap-0"
          >
            {filterOptions.map((f) => (
              <ToggleGroupItem
                key={f.id}
                value={f.id}
                className="flex-1 h-auto px-2 py-1 rounded-md text-[12.5px] font-medium text-slate-500 hover:bg-transparent hover:text-slate-800 data-[state=on]:bg-white data-[state=on]:text-slate-900 data-[state=on]:shadow-[0_1px_2px_rgb(15_23_42/0.1)]"
              >
                {f.label}
                {typeof f.count === "number" && <span className="ml-1 text-slate-400 tabular">{f.count}</span>}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        </div>

        <ul className="max-h-[60dvh] lg:max-h-[calc(100dvh-14rem)] overflow-y-auto scroll-quiet p-1.5 space-y-0.5">
          {filteredCompanyList.length === 0 && (
            <li className="px-3 py-8 text-center text-[13px] text-slate-500">No companies match this search.</li>
          )}
          {filteredCompanyList.map((c) => {
            const isSelected = selectedCustomerId === c.outstanding_id;
            const isOverdue = (c.overdue_amount || 0) > 0;

            return (
              <li key={c.outstanding_id}>
                <Button
                  variant="ghost"
                  onClick={() => onSelectCustomer(c.outstanding_id)}
                  aria-current={isSelected ? "true" : undefined}
                  className={`relative block w-full h-auto text-left font-normal whitespace-normal px-3 py-2.5 rounded-lg active:translate-y-0 ${
                    isSelected ? "bg-teal-50/80 hover:bg-teal-50/80 ring-1 ring-inset ring-teal-600/25" : "hover:bg-slate-50"
                  }`}
                >
                  {isSelected && <span className="absolute left-0 top-2 bottom-2 w-[3px] rounded-r-full bg-teal-600" aria-hidden />}
                  <span className="flex items-baseline justify-between gap-3">
                    <span className={`min-w-0 truncate text-[13px] ${isSelected ? "font-semibold text-teal-950" : "font-medium text-slate-800"}`}>
                      {c.customer_name}
                    </span>
                    <span className="text-[12.5px] font-semibold text-slate-900 tabular whitespace-nowrap">
                      {formatAmount(c.outstanding_balance, 0)}
                      {c.balance_direction === "payable" && <span className="ml-1.5 align-middle rounded px-1 py-px text-[10px] font-medium bg-amber-50 text-amber-800 ring-1 ring-inset ring-amber-600/20" title="Negative balance in Odoo: you owe this account">You owe</span>}
                    </span>
                  </span>
                  <span className="mt-1 flex items-baseline justify-between gap-3 text-[11.5px]">
                    <span className="text-slate-400 tabular">Account {c.outstanding_id}</span>
                    {isOverdue ? (
                      <span className="text-rose-700 tabular whitespace-nowrap">{formatAmount(c.overdue_amount, 0)} overdue</span>
                    ) : (
                      <span className="text-emerald-700">Within terms</span>
                    )}
                  </span>
                  <span className="mt-1.5 block">
                    <CreditBar customer={c} compact />
                  </span>
                </Button>
              </li>
            );
          })}
        </ul>
      </aside>

      {/* ─── Selected company breakdown ─── */}
      <section className="space-y-4 min-w-0">
        {isLoading && (
          <div className="bg-white rounded-xl ring-1 ring-slate-200/80 p-5 space-y-4" aria-busy="true">
            <Skeleton className="h-6 w-1/3" />
            <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-3">
              {Array.from({ length: 3 }).map((_, i) => (
                <Skeleton key={i} className="h-24 rounded-lg" />
              ))}
            </div>
            <Skeleton className="h-40 rounded-lg" />
          </div>
        )}

        {!isLoading && !detail && (
          <div className="bg-white rounded-xl ring-1 ring-slate-200/80 py-16 flex flex-col items-center text-center">
            <div className="w-10 h-10 rounded-xl bg-slate-100 text-slate-400 flex items-center justify-center">
              <CalendarRange className="w-5 h-5" />
            </div>
            <p className="mt-3 text-[14px] font-medium text-slate-800">Pick a company</p>
            <p className="mt-1 text-[13px] text-slate-500">Its open dues will be split month by month here.</p>
          </div>
        )}

        {!isLoading && detail && (
          <div className="space-y-4 animate-fade-up">
            {/* Summary */}
            {(() => {
              const outstanding = detail.outstanding_amount ?? detail.total_outstanding ?? 0;
              const overdue = detail.overdue_amount ?? detail.total_overdue ?? 0;
              const hasPayments = Boolean(detail.payments && detail.payments.length > 0 && typeof detail.total_payments === "number");
              const asCustomer = {
                ...(customers.find((c) => c.outstanding_id === detail.outstanding_id) ?? ({} as CustomerAuditItem)),
                outstanding_balance: outstanding,
                overdue_amount: overdue,
                credit_limit: detail.credit_limit,
              } as CustomerAuditItem;
              const credit = creditNote(asCustomer);
              return (
                <div className="bg-white rounded-xl ring-1 ring-slate-200/80 shadow-[0_1px_2px_rgb(15_23_42/0.04)]">
                  <div className="px-5 pt-5 pb-4 flex flex-wrap items-start justify-between gap-4">
                    <div className="min-w-0">
                      <h2 className="text-[18px] font-semibold tracking-tight text-slate-900">{detail.customer_name}</h2>
                      <p className="mt-0.5 text-[12.5px] text-slate-500 break-all">
                        <span className="tabular text-slate-400">Account {detail.outstanding_id}</span>
                        <span className="mx-2 text-slate-300" aria-hidden>
                          /
                        </span>
                        {detail.email || <span className="text-rose-700">No email in Odoo</span>}
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button variant="outline" disabled={downloading !== null}>
                            {downloading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Download className="w-3.5 h-3.5" />}
                            Download statement
                            <ChevronDown className="w-3.5 h-3.5 text-slate-400" />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end" className="w-64">
                          <DropdownMenuLabel className="text-[12px] text-slate-500 font-normal">Split by month, with payments and credits</DropdownMenuLabel>
                          <DropdownMenuItem onSelect={() => void downloadStatement(detail.outstanding_id, "pdf")}>
                            <FileText className="w-3.5 h-3.5" />
                            PDF
                          </DropdownMenuItem>
                          <DropdownMenuItem onSelect={() => void downloadStatement(detail.outstanding_id, "csv")}>
                            <FileSpreadsheet className="w-3.5 h-3.5" />
                            Excel (CSV)
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                      <Button onClick={() => onSelectForSOA(detail.outstanding_id)}>
                        <CheckSquare className="w-3.5 h-3.5" />
                        Select for SOA
                      </Button>
                    </div>
                  </div>

                  <div className="px-5 pb-5">
                    <dl className="flex flex-wrap items-end gap-x-10 gap-y-3">
                      <div>
                        <dt className="text-[12px] text-slate-500">{hasPayments ? "Net outstanding" : "Outstanding"}</dt>
                        <dd className="mt-0.5 text-[26px] leading-tight font-semibold tracking-tight text-slate-900 tabular">
                          <span className="text-[12px] font-medium text-slate-400 mr-1.5">AED</span>
                          {formatAmount(outstanding)}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-[12px] text-slate-500">Overdue</dt>
                        <dd className={`mt-0.5 text-[17px] font-semibold tabular ${overdue > 0 ? "text-rose-700" : "text-slate-400"}`}>
                          {formatAmount(overdue)}
                        </dd>
                      </div>
                      {hasPayments && (
                        <>
                          <div>
                            <dt className="text-[12px] text-slate-500">Payments received</dt>
                            <dd className="mt-0.5 text-[17px] font-semibold text-emerald-700 tabular">
                              −{formatAmount(detail.total_payments)}
                            </dd>
                          </div>
                        </>
                      )}
                    </dl>
                    <div className="mt-4 max-w-2xl">
                      <CreditBar customer={asCustomer} />
                      <div className="mt-1.5 flex items-center justify-between gap-3 text-[12px]">
                        <span className={credit.tone}>{credit.text}</span>
                        <span className={detail.payment_terms ? "text-slate-600" : "text-slate-400"}>
                          {detail.payment_terms ? `${detail.payment_terms} terms` : "No payment terms"}
                        </span>
                      </div>
                    </div>
                  </div>
                </div>
              );
            })()}

            {/* Month bars (Invoices only) */}
            <div className="bg-white rounded-xl ring-1 ring-slate-200/80 shadow-[0_1px_2px_rgb(15_23_42/0.04)] overflow-hidden">
              <div className="px-5 py-3 border-b border-slate-100 flex items-center justify-between gap-3">
                <h3 className="flex items-center gap-2 text-[14px] font-semibold tracking-tight text-slate-900">
                  <Calendar className="w-4 h-4 text-slate-400" />
                  Open dues by month
                  <span className="font-normal text-slate-400 tabular">{detail.monthly_breakdown.length}</span>
                </h3>
                <div className="flex items-center gap-4 text-[12px] text-slate-500">
                  {detail.monthly_breakdown.length > 0 && (
                    <div className="flex items-center gap-2">
                      <Switch id="show-month-invoices" checked={showInvoices} onCheckedChange={setShowInvoices} />
                      <Label htmlFor="show-month-invoices" className="text-[12.5px] font-medium text-slate-700 cursor-pointer">
                        Show invoices
                      </Label>
                    </div>
                  )}
                  <span className="flex items-center gap-1.5">
                    <span className="w-2 h-2 rounded-[3px] bg-rose-600" /> Overdue
                  </span>
                  <span className="flex items-center gap-1.5">
                    <span className="w-2 h-2 rounded-[3px] bg-teal-600/70" /> Within terms
                  </span>
                </div>
              </div>

              {detail.monthly_breakdown.length === 0 ? (
                <div className="px-5 py-10 text-center text-[13px] text-slate-500">
                  No unpaid invoices in any month.
                  {detail.payments && detail.payments.length > 0 && " Payments on file are listed below."}
                </div>
              ) : (
                <Table className="min-w-full text-[13px]">
                    <TableHeader className={HEAD}>
                      <TableRow>
                        <SortHead label="Month" k="month" sort={sort} onSort={onSort} align="left" className="pl-5 pr-3" />
                        <SortHead label="Share of debt" k="pending" sort={sort} onSort={onSort} align="left" className="px-3 w-[28%]" />
                        <SortHead label="Pending (AED)" k="pending" sort={sort} onSort={onSort} className="px-3" />
                        <SortHead label="Overdue (AED)" k="overdue" sort={sort} onSort={onSort} className="px-3" />
                        <TableHead className="py-2.5 px-3 text-right font-medium" title="This row's pending plus every row above it, in the order shown">Running total (AED)</TableHead>
                        <SortHead label="Unpaid" k="unpaid" sort={sort} onSort={onSort} className="pl-3 pr-5" />
                      </TableRow>
                    </TableHeader>
                    <TableBody className="[&_tr]:border-slate-100">
                      {sortedMonths.map((m, idx) => {
                        const pending = m.total_pending || 0;
                        const running = sortedMonths.slice(0, idx + 1).reduce((sum, x) => sum + (x.total_pending || 0), 0);
                        const overdue = m.overdue_pending || 0;
                        const width = (pending / maxMonthPending) * 100;
                        const overdueWidth = pending > 0 ? (Math.min(overdue, pending) / pending) * 100 : 0;
                        const invoices = monthInvoices(m);
                        const rowKey = `${detail.outstanding_id}:${m.month_key}`;
                        const open = invoices.length > 0 && (showInvoices || expanded.has(rowKey));
                        return (
                          <React.Fragment key={m.month_key}>
                            <TableRow className="hover:bg-slate-50/70 transition-colors">
                              <TableCell className="py-2 pl-3 pr-3 font-medium text-slate-900 whitespace-nowrap">
                                <span className="flex items-center gap-1">
                                  <Button
                                    variant="ghost"
                                    size="icon-xs"
                                    className="text-slate-400 disabled:opacity-0"
                                    disabled={invoices.length === 0 || showInvoices}
                                    aria-expanded={open}
                                    aria-label={`${open ? "Hide" : "Show"} invoices for ${m.month_label}`}
                                    onClick={() => toggleMonth(rowKey)}
                                  >
                                    <ChevronRight className={`transition-transform ${open ? "rotate-90" : ""}`} />
                                  </Button>
                                  {m.month_label}
                                </span>
                              </TableCell>
                              <TableCell className="py-2.5 px-3">
                                <div className="flex items-center gap-2.5">
                                  <div className="flex-1 h-2 rounded-full bg-slate-100 overflow-hidden">
                                    <div className="h-full flex rounded-full overflow-hidden" style={{ width: `${width}%` }}>
                                      <div className="h-full bg-rose-600" style={{ width: `${overdueWidth}%` }} />
                                      <div className="h-full bg-teal-600/70 flex-1" />
                                    </div>
                                  </div>
                                  <span className="w-10 text-right text-[12px] text-slate-500 tabular">{m.percentage_of_total}%</span>
                                </div>
                              </TableCell>
                              <TableCell className="py-2.5 px-3 text-right font-medium text-slate-900 tabular">{formatAmount(pending)}</TableCell>
                              <TableCell className="py-2.5 px-3 text-right tabular">
                                {overdue > 0 ? (
                                  <span className="font-medium text-rose-700">{formatAmount(overdue)}</span>
                                ) : (
                                  <span className="text-slate-300">0.00</span>
                                )}
                              </TableCell>
                              <TableCell className="py-2.5 px-3 text-right text-slate-700 tabular">{formatAmount(running)}</TableCell>
                              <TableCell className="py-2.5 pl-3 pr-5 text-right text-slate-600 tabular">{m.unpaid_invoices_count || 0}</TableCell>
                            </TableRow>
                            {open &&
                              invoices.map((inv, i) => {
                                const left = inv.outstanding_amount ?? 0;
                                return (
                                  <TableRow key={`${m.month_key}-${inv.invoice_id ?? inv.id ?? i}`} className="bg-slate-50/50 hover:bg-slate-50 text-[12.5px]">
                                    <TableCell className="py-1.5 pl-12 pr-3 whitespace-nowrap">
                                      <span className="flex items-center gap-2">
                                        <span className="font-mono text-[12px] font-medium text-slate-800">{inv.invoice_number || "Invoice"}</span>
                                        {inv.invoice_date && <span className="text-slate-400 tabular">{inv.invoice_date}</span>}
                                        {inv.is_overdue && (
                                          <Badge variant="outline" className="px-1.5 py-0 text-[11px] font-medium text-rose-700 border-rose-600/25 bg-rose-50">
                                            {inv.days_overdue ? `${inv.days_overdue} days overdue` : "Overdue"}
                                          </Badge>
                                        )}
                                      </span>
                                    </TableCell>
                                    <TableCell className="py-1.5 px-3 text-slate-500 tabular">
                                      Amount {formatAmount(inv.invoice_amount ?? 0)}
                                      {inv.due_date && <span className="text-slate-400">, due {inv.due_date}</span>}
                                    </TableCell>
                                    <TableCell className="py-1.5 px-3 text-right text-slate-800 tabular">{formatAmount(left)}</TableCell>
                                    <TableCell className="py-1.5 px-3 text-right tabular">
                                      {inv.is_overdue ? (
                                        <span className="text-rose-700">{formatAmount(left)}</span>
                                      ) : (
                                        <span className="text-slate-300">0.00</span>
                                      )}
                                    </TableCell>
                                    <TableCell className="py-1.5 px-3" />
                                    <TableCell className="py-1.5 pl-3 pr-5" />
                                  </TableRow>
                                );
                              })}
                          </React.Fragment>
                        );
                      })}
                    </TableBody>
                    <TableFooter className="border-slate-200 bg-slate-50/80 [&_tr]:hover:bg-transparent">
                      <TableRow>
                        <TableCell className="py-2.5 pl-5 pr-3 font-semibold text-slate-900">Total</TableCell>
                        <TableCell className="py-2.5 px-3" />
                        <TableCell className="py-2.5 px-3 text-right font-semibold text-slate-900 tabular">{formatAmount(monthTotals.pending)}</TableCell>
                        <TableCell className={`py-2.5 px-3 text-right font-semibold tabular ${monthTotals.overdue > 0 ? "text-rose-700" : "text-slate-400"}`}>
                          {formatAmount(monthTotals.overdue)}
                        </TableCell>
                        <TableCell className="py-2.5 px-3 text-right font-semibold text-slate-900 tabular">{formatAmount(monthTotals.pending)}</TableCell>
                        <TableCell className="py-2.5 pl-3 pr-5 text-right font-semibold text-slate-900 tabular">{monthTotals.unpaid}</TableCell>
                      </TableRow>
                    </TableFooter>
                </Table>
              )}
            </div>

            {/* Payments & Credits Made by User (Statement Part) */}
            {detail.payments && detail.payments.length > 0 && (
              <div className="bg-white rounded-xl ring-1 ring-slate-200/80 shadow-[0_1px_2px_rgb(15_23_42/0.04)] overflow-hidden">
                <div className="px-5 py-3 border-b border-slate-100 flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2">
                    <Receipt className="w-4 h-4 text-emerald-700" />
                    <h3 className="text-[14px] font-semibold tracking-tight text-slate-900">
                      Payments and credits
                    </h3>
                    <span className="font-normal text-slate-400 tabular text-[14px]">{detail.payments.length}</span>
                  </div>
                  <span className="text-[12px] text-slate-500">
                    Shown on the statement, not in the months above
                  </span>
                </div>

                <Table className="min-w-full text-[13px]">
                    <TableHeader className={HEAD}>
                      <TableRow>
                        <TableHead className="py-2.5 pl-5 pr-3 text-left font-medium">Reference</TableHead>
                        <TableHead className="py-2.5 px-3 text-left font-medium">Date</TableHead>
                        <TableHead className="py-2.5 px-3 text-left font-medium">Method</TableHead>
                        <TableHead className="py-2.5 px-3 text-right font-medium">Amount (AED)</TableHead>
                        <TableHead className="py-2.5 pl-3 pr-5 text-left font-medium">Status</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody className="[&_tr]:border-slate-100">
                      {detail.payments.map((p) => (
                        <TableRow key={p.id} className="hover:bg-slate-50/70 transition-colors">
                          <TableCell className="py-2.5 pl-5 pr-3 font-medium text-slate-900 tabular">
                            {p.payment_number}
                          </TableCell>
                          <TableCell className="py-2.5 px-3 text-slate-600 tabular">
                            {p.payment_date || p.date || "—"}
                          </TableCell>
                          <TableCell className="py-2.5 px-3 text-slate-700">
                            {p.method || "Bank transfer"}
                          </TableCell>
                          <TableCell className="py-2.5 px-3 text-right font-semibold text-emerald-700 tabular">
                            −{formatAmount(p.amount)}
                          </TableCell>
                          <TableCell className="py-2.5 pl-3 pr-5">
                            <Badge variant="outline" className="text-[11.5px] font-medium text-emerald-700 border-emerald-600/25 bg-emerald-50">
                              Applied
                            </Badge>
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                    <TableFooter className="border-slate-200 bg-slate-50/80 font-medium [&_tr]:hover:bg-transparent">
                      <TableRow>
                        <TableCell colSpan={3} className="py-2.5 pl-5 pr-3 text-slate-700 font-semibold">
                          Total applied
                        </TableCell>
                        <TableCell className="py-2.5 px-3 text-right font-bold text-emerald-800 tabular">
                          −{formatAmount(detail.total_payments ?? 0)}
                        </TableCell>
                        <TableCell className="py-2.5 pl-3 pr-5"></TableCell>
                      </TableRow>
                    </TableFooter>
                </Table>
              </div>
            )}
          </div>
        )}
      </section>
    </div>
  );
}

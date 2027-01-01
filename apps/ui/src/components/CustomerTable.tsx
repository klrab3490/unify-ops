"use client";

import React, { useState, useMemo } from "react";
import { Search, AlertCircle, LayoutGrid, Rows3, X, SearchX } from "lucide-react";
import { CustomerAuditItem } from "@/types/odoo";
import { CustomerCard, CreditBar, creditNote, routedEmails } from "./CustomerCard";
import { StatusBadge, getDeliveryState } from "./StatusBadge";
import { parseEmailList } from "@/lib/email-utils";
import { formatAmount } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";

interface CustomerTableProps {
  customers: CustomerAuditItem[];
  isLoading: boolean;
  selectedIds: Set<number>;
  periodLabel?: string;
  onToggleCustomer: (id: number) => void;
  onSetSelection?: (ids: number[]) => void;
  onSelectAllFiltered: (filteredIds: number[]) => void;
  onClearSelection: () => void;
  onViewInvoices: (id: number) => void;
  onViewMonthly: (id: number) => void;
  onPreviewEmail: (id: number) => void;
}

type StatusFilter = "all" | "unsent" | "current" | "overdue" | "delivered" | "no-email" | "failed" | "skipped";

const isSkipped = (c: CustomerAuditItem) => c.status === "skipped" || Boolean(c.is_skipped);
const isUnsent = (c: CustomerAuditItem) => c.status === "unsent" && Boolean(c.email) && !isSkipped(c);

export function CustomerTable({
  customers,
  isLoading,
  selectedIds,
  periodLabel,
  onToggleCustomer,
  onSetSelection,
  onSelectAllFiltered,
  onClearSelection,
  onViewInvoices,
  onViewMonthly,
  onPreviewEmail,
}: CustomerTableProps) {
  const [searchTerm, setSearchTerm] = useState("");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [viewMode, setViewMode] = useState<"cards" | "table">("cards");

  const counts = useMemo(
    () => ({
      all: customers.length,
      unsent: customers.filter(isUnsent).length,
      current: customers.filter((c) => c.status === "current" && !isSkipped(c)).length,
      overdue: customers.filter((c) => (c.overdue_amount || 0) > 0 && !isSkipped(c)).length,
      delivered: customers.filter((c) => c.is_delivered && !isSkipped(c)).length,
      "no-email": customers.filter((c) => !c.email && !isSkipped(c)).length,
      failed: customers.filter((c) => c.status === "failed" && !isSkipped(c)).length,
      skipped: customers.filter(isSkipped).length,
    }),
    [customers]
  );

  // Filtering & sorting (unsent customers always first, skipped customers kept neatly at end)
  const filteredCustomers = useMemo(() => {
    const term = searchTerm.toLowerCase();
    return customers
      .filter((c) => {
        const matchesSearch =
          c.customer_name.toLowerCase().includes(term) ||
          (c.email && c.email.toLowerCase().includes(term)) ||
          c.outstanding_id.toString().includes(term);

        let matchesStatus = true;
        if (statusFilter === "overdue") matchesStatus = (c.overdue_amount || 0) > 0 && !isSkipped(c);
        else if (statusFilter === "unsent") matchesStatus = isUnsent(c);
        else if (statusFilter === "current") matchesStatus = c.status === "current" && !isSkipped(c);
        else if (statusFilter === "delivered") matchesStatus = c.is_delivered && !isSkipped(c);
        else if (statusFilter === "no-email") matchesStatus = !c.email && !isSkipped(c);
        else if (statusFilter === "failed") matchesStatus = c.status === "failed" && !isSkipped(c);
        else if (statusFilter === "skipped") matchesStatus = isSkipped(c);

        return matchesSearch && matchesStatus;
      })
      .sort((a, b) => {
        const aSkipped = isSkipped(a) ? 1 : 0;
        const bSkipped = isSkipped(b) ? 1 : 0;
        if (aSkipped !== bSkipped) return aSkipped - bSkipped;
        const aUnsent = isUnsent(a) ? 1 : 0;
        const bUnsent = isUnsent(b) ? 1 : 0;
        if (aUnsent !== bUnsent) return bUnsent - aUnsent;
        return (b.outstanding_balance || 0) - (a.outstanding_balance || 0);
      });
  }, [customers, searchTerm, statusFilter]);

  const { unsentCustomers, otherCustomers } = useMemo(() => {
    const unsent: CustomerAuditItem[] = [];
    const others: CustomerAuditItem[] = [];
    filteredCustomers.forEach((c) => (isUnsent(c) ? unsent : others).push(c));
    return { unsentCustomers: unsent, otherCustomers: others };
  }, [filteredCustomers]);

  const allFilteredSelected = useMemo(() => {
    const selectable = filteredCustomers.filter((c) => c.email && !isSkipped(c));
    if (selectable.length === 0) return false;
    return selectable.every((c) => selectedIds.has(c.outstanding_id));
  }, [filteredCustomers, selectedIds]);

  const applySelection = (ids: number[]) => {
    if (onSetSelection) onSetSelection(ids);
    else onSelectAllFiltered(ids);
  };

  const selectFiltered = () =>
    applySelection(
      filteredCustomers
        .filter((c) => Boolean(c.email) && !isSkipped(c))
        .map((c) => c.outstanding_id)
    );

  const handleMasterCheckbox = () => {
    if (allFilteredSelected) onClearSelection();
    else selectFiltered();
  };

  const handleSelectOverdueOnly = () =>
    applySelection(
      customers
        .filter((c) => (c.overdue_amount || 0) > 0 && Boolean(c.email) && !isSkipped(c))
        .map((c) => c.outstanding_id)
    );

  const handleSelectUnsentOnly = () =>
    applySelection(customers.filter(isUnsent).map((c) => c.outstanding_id));

  const filters: { id: StatusFilter; label: string; dot?: string }[] = [
    { id: "all", label: "All" },
    { id: "unsent", label: "Not sent", dot: "bg-amber-400" },
    { id: "overdue", label: "Overdue", dot: "bg-rose-600" },
    { id: "current", label: "Under 30 days", dot: "bg-slate-400" },
    { id: "delivered", label: "Delivered", dot: "bg-emerald-500" },
    { id: "skipped", label: "Skipped", dot: "bg-violet-400" },
    { id: "no-email", label: "No email", dot: "bg-slate-300" },
    { id: "failed", label: "Bounced", dot: "bg-rose-500" },
  ];

  const renderCard = (c: CustomerAuditItem) => (
    <CustomerCard
      key={c.outstanding_id}
      customer={c}
      isSelected={selectedIds.has(c.outstanding_id)}
      onToggle={onToggleCustomer}
      onViewInvoices={onViewInvoices}
      onViewMonthly={onViewMonthly}
      onPreviewEmail={onPreviewEmail}
    />
  );

  const gridClass = "grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4 gap-3";
  const showPinnedUnsent = statusFilter === "all" && unsentCustomers.length > 0;

  return (
    <section className="space-y-4" aria-labelledby="companies-heading">
      {/* Toolbar */}
      <div className="bg-white rounded-xl ring-1 ring-slate-200/80 shadow-[0_1px_2px_rgb(15_23_42/0.04)]">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 px-4 py-3">
          <div className="flex items-baseline gap-2.5">
            <h2 id="companies-heading" className="text-[15px] font-semibold tracking-tight text-slate-900">
              Companies on credit
            </h2>
            <span className="text-[13px] text-slate-400 tabular">
              {filteredCustomers.length}
              {filteredCustomers.length !== customers.length && ` of ${customers.length}`}
            </span>
          </div>

          <div className="flex items-center gap-2">
            <div className="relative flex-1 lg:flex-none">
              <Search className="w-4 h-4 absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" />
              <Input
                type="search"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                placeholder="Search company, email or account #"
                aria-label="Search companies"
                className="w-full lg:w-72 h-auto text-[13px] pl-8 pr-3 py-2 rounded-lg bg-slate-50 border-slate-200 shadow-none placeholder:text-slate-400 focus-visible:bg-white"
              />
            </div>

            <ToggleGroup
              type="single"
              value={viewMode}
              onValueChange={(v) => v && setViewMode(v as typeof viewMode)}
              aria-label="View mode"
              className="p-0.5 rounded-lg bg-slate-100 gap-0"
            >
              {(
                [
                  { id: "cards", label: "Cards", Icon: LayoutGrid },
                  { id: "table", label: "Table", Icon: Rows3 },
                ] as const
              ).map(({ id, label, Icon }) => (
                <ToggleGroupItem
                  key={id}
                  value={id}
                  title={`${label} view`}
                  aria-label={`${label} view`}
                  className="h-auto min-w-0 flex-none gap-1.5 px-2.5 py-1.5 rounded-md! text-[12.5px] font-medium text-slate-500 hover:text-slate-800 hover:bg-transparent data-[state=on]:bg-white data-[state=on]:text-slate-900 data-[state=on]:shadow-[0_1px_2px_rgb(15_23_42/0.1)]"
                >
                  <Icon className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">{label}</span>
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
          </div>
        </div>

        <div className="flex flex-col md:flex-row md:items-center justify-between gap-2 px-4 py-2.5 border-t border-slate-100">
          {/* Status filters */}
          <Tabs value={statusFilter} onValueChange={(v) => setStatusFilter(v as typeof statusFilter)} className="max-w-full min-w-0">
          <TabsList aria-label="Filter by status" className="h-auto justify-start gap-0.5 p-0.5 rounded-lg bg-slate-100 overflow-x-auto overflow-y-hidden scroll-quiet max-w-full">
            {filters.map((f) => {
              const active = statusFilter === f.id;
              const count = counts[f.id];
              if (count === 0 && f.id !== "all" && !active && (f.id === "failed" || f.id === "no-email")) return null;
              return (
                <TabsTrigger
                  key={f.id}
                  value={f.id}
                  className="flex-none h-auto gap-1.5 px-2.5 py-1.5 rounded-md border-0 text-[12.5px] font-medium text-slate-600 hover:text-slate-900 data-[state=active]:bg-white data-[state=active]:text-slate-900 data-[state=active]:shadow-[0_1px_2px_rgb(15_23_42/0.12)]"
                >
                  {f.dot && <span className={`w-2 h-2 rounded-[3px] ${f.dot}`} />}
                  {f.label}
                  <span className={`tabular ${active ? "text-slate-500" : "text-slate-400"}`}>{count}</span>
                </TabsTrigger>
              );
            })}
          </TabsList>
          </Tabs>

          {/* Quick select */}
          <div className="flex items-center gap-1 text-[12.5px] text-slate-500 whitespace-nowrap">
            <span className="mr-1 text-slate-400">Select</span>
            <QuickSelect onClick={selectFiltered}>Filtered</QuickSelect>
            <QuickSelect onClick={handleSelectOverdueOnly}>Overdue</QuickSelect>
            <QuickSelect onClick={handleSelectUnsentOnly}>Unsent</QuickSelect>
            {selectedIds.size > 0 && (
              <>
                <span className="mx-1 h-3.5 w-px bg-slate-200" />
                <QuickSelect onClick={onClearSelection}>
                  Clear <span className="tabular">({selectedIds.size})</span>
                </QuickSelect>
              </>
            )}
          </div>
        </div>
      </div>

      {/* Loading skeleton */}
      {isLoading && (
        <div className={gridClass} aria-busy="true" aria-label="Loading accounts from Odoo">
          {Array.from({ length: 8 }).map((_, i) => (
            <div key={i} className="bg-white rounded-xl ring-1 ring-slate-200/80 p-4 space-y-3">
              <div className="flex items-start gap-3">
                <Skeleton className="w-4 h-4 rounded bg-slate-200/70" />
                <div className="flex-1 space-y-1.5">
                  <Skeleton className="h-4 w-3/4 rounded bg-slate-200/70" />
                  <Skeleton className="h-3 w-1/3 rounded bg-slate-100" />
                </div>
                <Skeleton className="h-5 w-16 rounded bg-slate-100" />
              </div>
              <Skeleton className="h-14 rounded-lg bg-slate-100" />
              <Skeleton className="h-3 w-2/3 rounded bg-slate-100" />
              <Skeleton className="h-3 w-1/2 rounded bg-slate-100" />
            </div>
          ))}
        </div>
      )}

      {/* Empty state */}
      {!isLoading && filteredCustomers.length === 0 && (
        <div className="py-16 flex flex-col items-center text-center bg-white rounded-xl ring-1 ring-slate-200/80">
          <div className="w-10 h-10 rounded-xl bg-slate-100 text-slate-400 flex items-center justify-center">
            <SearchX className="w-5 h-5" />
          </div>
          <p className="mt-3 text-[14px] font-medium text-slate-800">No companies match</p>
          <p className="mt-1 text-[13px] text-slate-500 max-w-sm">
            {customers.length === 0
              ? "Odoo returned no accounts with an outstanding balance for this cycle."
              : "Try a different search term or status filter."}
          </p>
          {(searchTerm || statusFilter !== "all") && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                setSearchTerm("");
                setStatusFilter("all");
              }}
              className="mt-4"
            >
              <X className="w-3.5 h-3.5" />
              Clear filters
            </Button>
          )}
        </div>
      )}

      {/* Cards view */}
      {!isLoading && viewMode === "cards" && filteredCustomers.length > 0 && (
        <div className="space-y-6">
          {showPinnedUnsent && (
            <div className="space-y-3 animate-fade-up">
              <SectionHeader
                dot="bg-amber-400"
                title="Ready to send"
                count={unsentCustomers.length}
                subtitle={`They have invoices older than 30 days and no statement for ${periodLabel || "this month"} yet.`}
                action={
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={handleSelectUnsentOnly}
                    className="border-0 text-[12.5px] text-amber-900 bg-amber-100/80 hover:bg-amber-100 hover:text-amber-900 ring-1 ring-inset ring-amber-600/20"
                  >
                    Select all <span className="tabular">{unsentCustomers.length}</span>
                  </Button>
                }
              />
              <div className={gridClass}>{unsentCustomers.map(renderCard)}</div>
            </div>
          )}

          {showPinnedUnsent ? (
            otherCustomers.length > 0 && (
              <div className="space-y-3">
                <SectionHeader dot="bg-slate-300" title="Everyone else" count={otherCustomers.length} />
                <div className={gridClass}>{otherCustomers.map(renderCard)}</div>
              </div>
            )
          ) : (
            <div className={gridClass}>{filteredCustomers.map(renderCard)}</div>
          )}
        </div>
      )}

      {/* Table view */}
      {!isLoading && viewMode === "table" && filteredCustomers.length > 0 && (
        <div className="bg-white rounded-xl ring-1 ring-slate-200/80 shadow-[0_1px_2px_rgb(15_23_42/0.04)] overflow-hidden">
          <div tabIndex={0} role="region" aria-label="Companies on credit" className="overflow-x-auto">
            <Table containerClassName="overflow-visible" className="min-w-full text-[13px]">
              <TableHeader className="bg-slate-50/80 text-[12px] text-slate-500 [&_tr]:border-slate-200">
                <TableRow className="hover:bg-transparent">
                  <TableHead scope="col" className="h-auto text-slate-500 py-2.5 pl-4 pr-2 w-10 text-left">
                    <Checkbox
                      checked={allFilteredSelected}
                      onCheckedChange={handleMasterCheckbox}
                      aria-label="Select all filtered companies"
                      className="border-slate-300"
                    />
                  </TableHead>
                  <TableHead scope="col" className="h-auto text-slate-500 py-2.5 px-3 text-left font-medium">Company</TableHead>
                  <TableHead scope="col" className="h-auto text-slate-500 py-2.5 px-3 text-left font-medium min-w-[220px]">Balance (AED)</TableHead>
                  <TableHead scope="col" className="h-auto text-slate-500 py-2.5 px-3 text-right font-medium">Overdue</TableHead>
                  <TableHead scope="col" className="h-auto text-slate-500 py-2.5 px-3 text-left font-medium">Terms</TableHead>
                  <TableHead scope="col" className="h-auto text-slate-500 py-2.5 px-3 text-left font-medium">Recipients</TableHead>
                  <TableHead scope="col" className="h-auto text-slate-500 py-2.5 px-3 text-left font-medium">Statement</TableHead>
                  <TableHead scope="col" className="h-auto text-slate-500 py-2.5 pl-3 pr-4 text-right font-medium">
                    <span className="sr-only">Actions</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody className="[&_tr]:border-slate-100">
                {filteredCustomers.map((c, idx) => {
                  const isSelected = selectedIds.has(c.outstanding_id);
                  const isOverdue = (c.overdue_amount || 0) > 0;
                  const emails = parseEmailList(c.email);
                  const state = getDeliveryState(c, emails.length > 0);
                  const isSkippedCustomer = isSkipped(c);
                  const canSelectCustomer = emails.length > 0 && !isSkippedCustomer;
                  const isFirstOther =
                    showPinnedUnsent && idx === unsentCustomers.length && otherCustomers.length > 0;

                  return (
                    <React.Fragment key={c.outstanding_id}>
                      {showPinnedUnsent && idx === 0 && (
                        <GroupRow dot="bg-amber-400" label="Ready to send" count={unsentCustomers.length} />
                      )}
                      {isFirstOther && (
                        <GroupRow dot="bg-slate-300" label="Everyone else" count={otherCustomers.length} />
                      )}
                      <TableRow
                        onClick={() => canSelectCustomer && onToggleCustomer(c.outstanding_id)}
                        className={`transition-colors ${canSelectCustomer ? "cursor-pointer" : "cursor-default"} ${
                          isSelected ? "bg-teal-50/60" : isSkippedCustomer ? "bg-slate-50/60" : "hover:bg-slate-50/70"
                        }`}
                      >
                        <TableCell className="whitespace-normal py-3 pl-4 pr-2" onClick={(e) => e.stopPropagation()}>
                          <Checkbox
                            checked={isSelected}
                            disabled={!canSelectCustomer}
                            title={isSkippedCustomer ? "SOA skipped for this account" : emails.length === 0 ? "Missing email in Odoo" : undefined}
                            onCheckedChange={() => canSelectCustomer && onToggleCustomer(c.outstanding_id)}
                            aria-label={`Select ${c.customer_name}`}
                            className="border-slate-300 disabled:opacity-30 cursor-pointer"
                          />
                        </TableCell>
                        <TableCell className="whitespace-normal py-3 px-3">
                          <div className={`font-medium ${isSkippedCustomer ? "text-slate-500" : "text-slate-900"}`}>{c.customer_name}</div>
                          <div className="text-[11.5px] text-slate-400 tabular">Account {c.outstanding_id}</div>
                        </TableCell>
                        <TableCell className="whitespace-normal py-3 px-3">
                          <div className="font-semibold text-slate-900 tabular whitespace-nowrap">{formatAmount(c.outstanding_balance)}{c.balance_direction === "payable" && <span className="ml-1.5 align-middle rounded px-1 py-px text-[10px] font-medium bg-amber-50 text-amber-800 ring-1 ring-inset ring-amber-600/20" title="Negative balance in Odoo: you owe this account">You owe</span>}</div>
                          <div className="mt-1.5 w-full max-w-[200px]">
                            <CreditBar customer={c} compact />
                          </div>
                          <div className={`mt-1 text-[11px] whitespace-nowrap ${creditNote(c).tone}`}>{creditNote(c).text}</div>
                        </TableCell>
                        <TableCell className="whitespace-normal py-3 px-3 text-right tabular whitespace-nowrap">
                          {isOverdue ? (
                            <span className="font-medium text-rose-700">{formatAmount(c.overdue_amount)}</span>
                          ) : (
                            <span className="text-[12px] text-emerald-700">Within terms</span>
                          )}
                        </TableCell>
                        <TableCell className="whitespace-normal py-3 px-3 whitespace-nowrap text-[12px]">
                          <span className={c.payment_terms ? "text-slate-700" : "text-slate-400"}>
                            {c.payment_terms || "Not set"}
                          </span>
                        </TableCell>
                        <TableCell className="whitespace-normal py-3 px-3 text-[12px] text-slate-700">
                          {emails.length === 0 ? (
                            <span className="flex items-center gap-1 text-rose-700 whitespace-nowrap">
                              <AlertCircle className="w-3.5 h-3.5 flex-shrink-0" />
                              No email in Odoo
                            </span>
                          ) : (
                            (() => {
                              const recipients = routedEmails(c, emails);
                              return (
                                <div className="max-w-[240px]">
                                  <div className="truncate" title={recipients.map((r) => r.email).join("\n")}>
                                    {recipients[0]?.email}
                                  </div>
                                  {recipients.length > 1 && (
                                    <div className="text-[11px] text-slate-400">and {recipients.length - 1} more</div>
                                  )}
                                </div>
                              );
                            })()
                          )}
                        </TableCell>
                        <TableCell className="whitespace-normal py-3 px-3">
                          <div className="flex flex-col items-start gap-0.5">
                            <StatusBadge state={state} />
                            {state === "delivered" && c.last_email_date ? (
                              <span className="text-[11px] text-slate-400 tabular">{c.last_email_date.split(" ")[0]}</span>
                            ) : (state === "unsent" || state === "current") &&
                              typeof c.oldest_invoice_age_days === "number" &&
                              c.oldest_invoice_age_days > 0 ? (
                              <span className="text-[11px] text-slate-400 tabular">
                                oldest {c.oldest_invoice_age_days}d
                              </span>
                            ) : null}
                          </div>
                        </TableCell>
                        <TableCell className="whitespace-normal py-3 pl-3 pr-4" onClick={(e) => e.stopPropagation()}>
                          <div className="flex items-center justify-end gap-0.5">
                            <RowAction onClick={() => onViewInvoices(c.outstanding_id)}>Invoices</RowAction>
                            <RowAction onClick={() => onPreviewEmail(c.outstanding_id)}>Preview email</RowAction>
                          </div>
                        </TableCell>
                      </TableRow>
                    </React.Fragment>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        </div>
      )}
    </section>
  );
}

function QuickSelect({ onClick, children }: { onClick: () => void; children: React.ReactNode }) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="xs"
      onClick={onClick}
      className="h-auto px-2 py-1 rounded-md text-[12.5px] text-slate-700 hover:text-teal-800 hover:bg-teal-50 active:translate-y-0"
    >
      {children}
    </Button>
  );
}

function RowAction({ onClick, children }: { onClick: () => void; children: React.ReactNode }) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="xs"
      onClick={onClick}
      className="h-auto px-2 py-1 rounded-md text-[12px] text-slate-600 hover:text-teal-800 hover:bg-teal-50 active:translate-y-0"
    >
      {children}
    </Button>
  );
}

function SectionHeader({
  dot,
  title,
  count,
  subtitle,
  action,
}: {
  dot: string;
  title: string;
  count: number;
  subtitle?: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-3 px-1">
      <div>
        <h3 className="flex items-center gap-2 text-[14px] font-semibold tracking-tight text-slate-900">
          <span className={`w-2 h-2 rounded-full ${dot}`} />
          {title}
          <span className="text-slate-400 font-normal tabular">{count}</span>
        </h3>
        {subtitle && <p className="mt-0.5 ml-4 text-[12.5px] text-slate-500">{subtitle}</p>}
      </div>
      {action}
    </div>
  );
}

function GroupRow({ dot, label, count }: { dot: string; label: string; count: number }) {
  return (
    <TableRow className="bg-slate-50/60 hover:bg-slate-50/60">
      <TableCell colSpan={8} className="whitespace-normal py-1.5 px-4">
        <span className="flex items-center gap-2 text-[12px] font-medium text-slate-600">
          <span className={`w-1.5 h-1.5 rounded-full ${dot}`} />
          {label}
          <span className="text-slate-400 tabular">{count}</span>
        </span>
      </TableCell>
    </TableRow>
  );
}

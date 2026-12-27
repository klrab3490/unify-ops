"use client";

import React from "react";
import { AuditSummary, CustomerAuditItem } from "@/types/odoo";
import { formatAmount } from "@/lib/format";
import { Skeleton as ShadSkeleton } from "@/components/ui/skeleton";
import { Badge } from "@/components/ui/badge";

interface StatsCardsProps {
  summary: AuditSummary | null;
  customers: CustomerAuditItem[];
  isLoading: boolean;
  /** Label for the balance, e.g. "To pay" for creditors. */
  amountLabel?: string;
  /** Accessible name for the section, e.g. "Sales overview". */
  label?: string;
}

function Skeleton({ className = "" }: { className?: string }) {
  return <ShadSkeleton className={`rounded-md bg-slate-200/70 ${className}`} />;
}

interface Segment {
  key: string;
  label: string;
  value: number;
  bar: string;
  text: string;
  detail?: React.ReactNode;
}

/** One horizontal bar split into proportional segments, with an empty track when the total is 0. */
function SegmentBar({ segments, label }: { segments: Segment[]; label: string }) {
  const total = segments.reduce((s, x) => s + Math.max(0, x.value), 0);
  return (
    <div role="img" aria-label={label} className="flex h-2.5 w-full gap-[2px] rounded-full bg-slate-100 overflow-hidden">
      {total > 0 &&
        segments
          .filter((s) => s.value > 0)
          .map((s) => (
            <span
              key={s.key}
              className={`h-full first:rounded-l-full last:rounded-r-full ${s.bar}`}
              style={{ width: `${(s.value / total) * 100}%` }}
            />
          ))}
    </div>
  );
}

function Legend({ segments, format }: { segments: Segment[]; format: (n: number) => string }) {
  return (
    <ul className="mt-3 flex flex-wrap gap-x-6 gap-y-2">
      {segments.map((s) => (
        <li key={s.key} className="flex items-baseline gap-2 text-[12.5px]">
          <span className={`w-2 h-2 rounded-[3px] translate-y-[-1px] ${s.bar}`} aria-hidden />
          <span className="text-slate-500">{s.label}</span>
          <span className={`font-semibold tabular ${s.text}`}>{format(s.value)}</span>
          {s.detail && <span className="text-slate-400">{s.detail}</span>}
        </li>
      ))}
    </ul>
  );
}

/**
 * SOA overview: what is owed (split into overdue and within terms) and how far
 * this cycle's statements have got, as one panel with two halves.
 */
export function StatsCards({ summary, customers, isLoading, amountLabel = "To collect", label = "Statement overview" }: StatsCardsProps) {
  const totalCustomers = summary?.total_outstanding_customers ?? summary?.total_customers ?? customers.length;
  const deliveredCount =
    summary?.successfully_delivered_count ?? summary?.delivered_count ?? customers.filter((c) => c.is_delivered).length;
  const failedCount = summary?.failed_bounced_count ?? summary?.failed_count ?? 0;
  const unsentCount =
    summary?.not_sent_count ?? summary?.unsent_count ?? customers.filter((c) => c.status === "unsent" && c.email).length;
  const missingEmailCount = summary?.missing_email_count ?? customers.filter((c) => !c.email).length;
  const skippedCount =
    summary?.skipped_count ?? customers.filter((c) => c.status === "skipped" || c.is_skipped).length;

  const totalOutstanding =
    summary?.total_outstanding_amount ?? customers.reduce((sum, c) => sum + (c.outstanding_balance || 0), 0);
  const totalOverdue = summary?.total_overdue_amount ?? customers.reduce((sum, c) => sum + (c.overdue_amount || 0), 0);
  const withinTerms = Math.max(0, totalOutstanding - totalOverdue);
  const overdueCount = customers.filter((c) => (c.overdue_amount || 0) > 0).length;

  const deliveryRate =
    summary?.delivery_rate_percentage ?? (totalCustomers > 0 ? Math.round((deliveredCount / totalCustomers) * 100) : 0);

  const money: Segment[] = [
    {
      key: "overdue",
      label: "Overdue",
      value: totalOverdue,
      bar: "bg-rose-600",
      text: "text-rose-700",
      detail: overdueCount > 0 ? `in ${overdueCount} account${overdueCount === 1 ? "" : "s"}` : undefined,
    },
    { key: "terms", label: "Within terms", value: withinTerms, bar: "bg-teal-600/70", text: "text-slate-900" },
  ];

  const statements: Segment[] = [
    { key: "delivered", label: "Delivered", value: deliveredCount, bar: "bg-emerald-500", text: "text-emerald-700" },
    { key: "failed", label: "Bounced", value: failedCount, bar: "bg-rose-500", text: "text-rose-700" },
    { key: "unsent", label: "Not sent", value: unsentCount, bar: "bg-amber-400", text: "text-amber-700" },
    { key: "noemail", label: "No email", value: missingEmailCount, bar: "bg-slate-300", text: "text-slate-700" },
    { key: "skipped", label: "Skipped", value: skippedCount, bar: "bg-violet-400", text: "text-violet-700" },
  ];
  // Delivered and Not sent always show; the rest only when they happen.
  const statementLegend = statements.filter((s) => s.value > 0 || s.key === "delivered" || s.key === "unsent");

  return (
    <section
      aria-label={label}
      className="bg-white rounded-xl ring-1 ring-slate-200/80 shadow-[0_1px_2px_rgb(15_23_42/0.04)] grid grid-cols-1 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]"
    >
      {/* What is owed */}
      <div className="px-5 sm:px-6 py-5">
        <h2 className="text-[13px] font-medium text-slate-500">{amountLabel}</h2>
        {isLoading ? (
          <div className="mt-2 space-y-4">
            <Skeleton className="h-8 w-64" />
            <Skeleton className="h-2.5 w-full" />
            <Skeleton className="h-3.5 w-72" />
          </div>
        ) : (
          <>
            <p className="mt-1 flex flex-wrap items-baseline gap-x-2.5">
              <span className="text-[14px] font-medium text-slate-400">AED</span>
              <span className="text-[32px] leading-tight font-semibold tracking-tight text-slate-900 tabular">
                {formatAmount(totalOutstanding)}
              </span>
              <span className="text-[13px] text-slate-500">
                from <span className="font-medium text-slate-800 tabular">{totalCustomers}</span>{" "}
                {totalCustomers === 1 ? "company" : "companies"}
              </span>
            </p>
            <div className="mt-4">
              <SegmentBar
                segments={money}
                label={`AED ${formatAmount(totalOverdue)} overdue of AED ${formatAmount(totalOutstanding)}`}
              />
              <Legend segments={money} format={(n) => `AED ${formatAmount(n)}`} />
            </div>
          </>
        )}
      </div>

      {/* Where this cycle's statements are */}
      <div className="px-5 sm:px-6 py-5 border-t lg:border-t-0 lg:border-l border-slate-100">
        <div className="flex items-baseline justify-between gap-3">
          <h2 className="text-[13px] font-medium text-slate-500">Statements this cycle</h2>
          {!isLoading && unsentCount > 0 && (
            <Badge variant="outline" className="text-[11.5px] font-medium px-1.5 py-0.5 rounded border-0 bg-amber-50 text-amber-800 ring-1 ring-inset ring-amber-600/20">
              {unsentCount} to send
            </Badge>
          )}
        </div>
        {isLoading ? (
          <div className="mt-2 space-y-4">
            <Skeleton className="h-8 w-48" />
            <Skeleton className="h-2.5 w-full" />
            <Skeleton className="h-3.5 w-56" />
          </div>
        ) : (
          <>
            <p className="mt-1 flex items-baseline justify-between gap-3">
              <span className="flex items-baseline gap-2">
                <span className="text-[32px] leading-tight font-semibold tracking-tight text-slate-900 tabular">
                  {deliveredCount}
                </span>
                <span className="text-[13px] text-slate-500">
                  of <span className="tabular">{totalCustomers}</span> delivered
                </span>
              </span>
              <span className="text-[13px] font-semibold text-emerald-700 tabular">{deliveryRate}%</span>
            </p>
            <div className="mt-4">
              <SegmentBar segments={statements} label={`${deliveredCount} of ${totalCustomers} statements delivered`} />
              <Legend segments={statementLegend} format={(n) => n.toLocaleString()} />
            </div>
          </>
        )}
      </div>
    </section>
  );
}

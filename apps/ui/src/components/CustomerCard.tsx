"use client";

import React from "react";
import { FileText, CalendarRange, Eye, AlertCircle, Copy, Check, Clock, CheckCircle2 } from "lucide-react";
import { CustomerAuditItem } from "@/types/odoo";
import { parseEmailList } from "@/lib/email-utils";
import { formatAmount } from "@/lib/format";
import { StatusBadge, getDeliveryState } from "./StatusBadge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";

interface CustomerCardProps {
  customer: CustomerAuditItem;
  isSelected: boolean;
  onToggle: (id: number) => void;
  onViewInvoices: (id: number) => void;
  onViewMonthly: (id: number) => void;
  onPreviewEmail: (id: number) => void;
}

export interface RoutedEmail {
  email: string;
  role: "to" | "cc";
}

export function routedEmails(customer: CustomerAuditItem, emails: string[]): RoutedEmail[] {
  if (customer.to_emails && customer.to_emails.length > 0) {
    return [
      ...customer.to_emails.map((e) => ({ email: e, role: "to" as const })),
      ...(customer.cc_emails || []).map((e) => ({ email: e, role: "cc" as const })),
    ];
  }
  return emails.map((em, idx) => ({ email: em, role: idx === 0 ? ("to" as const) : ("cc" as const) }));
}

/**
 * Balance against the credit limit: the filled part is the balance (overdue in
 * rose, the rest in teal), the track is the limit. Over the limit, the track
 * stretches to the balance and a mark shows where the limit sits.
 */
export function CreditBar({ customer, compact = false }: { customer: CustomerAuditItem; compact?: boolean }) {
  const balance = Math.max(0, customer.outstanding_balance || 0);
  const overdue = Math.min(balance, Math.max(0, customer.overdue_amount || 0));
  const limit = customer.credit_limit && customer.credit_limit > 0 ? customer.credit_limit : null;
  const scale = Math.max(limit ?? 0, balance) || 1;
  const overLimit = limit !== null && balance > limit;

  const label = [
    `AED ${formatAmount(balance)} balance`,
    overdue > 0 ? `AED ${formatAmount(overdue)} overdue` : "within terms",
    limit ? `limit AED ${formatAmount(limit)}` : "no credit limit",
  ].join(", ");

  return (
    <div
      role="img"
      aria-label={label}
      className={`relative flex w-full rounded-full overflow-hidden ${compact ? "h-1.5" : "h-2"} ${
        limit ? "bg-slate-100" : "bg-transparent"
      }`}
    >
      {overdue > 0 && <span className="h-full bg-rose-600" style={{ width: `${(overdue / scale) * 100}%` }} />}
      <span
        className={`h-full ${overdue > 0 ? "ml-[2px]" : ""} ${limit ? "bg-teal-600/70" : "bg-slate-300"}`}
        style={{ width: `${((balance - overdue) / scale) * 100}%` }}
      />
      {overLimit && (
        <span
          className="absolute top-0 bottom-0 w-[2px] bg-slate-900"
          style={{ left: `calc(${(limit! / scale) * 100}% - 1px)` }}
          aria-hidden
        />
      )}
    </div>
  );
}

export function creditNote(customer: CustomerAuditItem): { text: string; tone: string } {
  const limit = customer.credit_limit && customer.credit_limit > 0 ? customer.credit_limit : null;
  const balance = customer.outstanding_balance || 0;
  if (!limit) return { text: "No credit limit", tone: "text-slate-400" };
  if (balance > limit) return { text: `Over limit by ${formatAmount(balance - limit, 0)}`, tone: "text-rose-700 font-medium" };
  return { text: `${Math.round((balance / limit) * 100)}% of ${formatAmount(limit, 0)} limit`, tone: "text-slate-500" };
}

export function CustomerCard({
  customer,
  isSelected,
  onToggle,
  onViewInvoices,
  onViewMonthly,
  onPreviewEmail,
}: CustomerCardProps) {
  const [copied, setCopied] = React.useState(false);
  const emails = parseEmailList(customer.email);
  const hasEmail = emails.length > 0;
  const overdue = customer.overdue_amount || 0;
  const state = getDeliveryState(customer, hasEmail);
  const isSkipped = state === "skipped";
  const canSelect = hasEmail && !isSkipped;
  const invoiceCount = customer.invoice_count ?? customer.invoices_count ?? 0;
  const recipients = routedEmails(customer, emails);
  const credit = creditNote(customer);

  const handleCopyEmails = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!hasEmail) return;
    navigator.clipboard.writeText(emails.map((em) => `${em};`).join("\n"));
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const toggle = () => {
    if (canSelect) onToggle(customer.outstanding_id);
  };

  // One line that says where this account's statement stands.
  const statusLine = isSkipped
    ? { Icon: Clock, text: customer.reason || "Statements are skipped for this account", tone: "text-violet-700" }
    : customer.is_delivered && customer.last_email_date
    ? { Icon: CheckCircle2, text: `Statement sent ${customer.last_email_date.split(" ")[0]}`, tone: "text-emerald-700" }
    : customer.reason
    ? { Icon: Clock, text: customer.reason, tone: customer.status === "current" ? "text-slate-500" : "text-amber-800" }
    : null;

  return (
    <article
      onClick={toggle}
      className={`relative rounded-xl bg-white flex flex-col transition-shadow ${canSelect ? "cursor-pointer" : "cursor-default"} ${
        isSelected
          ? "ring-2 ring-teal-600 shadow-[0_4px_16px_-8px_rgb(13_148_136/0.45)]"
          : isSkipped
          ? "ring-1 ring-slate-200/80 bg-slate-50/60"
          : "ring-1 ring-slate-200/90 hover:ring-slate-300"
      }`}
    >
      <div className="p-4 pb-3.5 flex-1">
        {/* Who */}
        <div className="flex items-start gap-3">
          <Checkbox
            checked={isSelected}
            disabled={!canSelect}
            title={isSkipped ? "Statements are skipped for this account" : !hasEmail ? "No email in Odoo" : undefined}
            aria-label={`Select ${customer.customer_name}`}
            onClick={(e) => e.stopPropagation()}
            onCheckedChange={() => toggle()}
            className="mt-[3px] border-slate-300 disabled:opacity-30 flex-shrink-0 cursor-pointer"
          />
          <div className="min-w-0 flex-1">
            <h3
              className={`text-[14px] font-semibold leading-snug tracking-tight line-clamp-2 ${
                isSkipped ? "text-slate-500" : "text-slate-900"
              }`}
            >
              {customer.customer_name}
            </h3>
            <p className="mt-0.5 text-[11.5px] text-slate-400 tabular">Account {customer.outstanding_id}</p>
          </div>
          <StatusBadge state={state} />
        </div>

        {/* Money */}
        <div className="mt-4 pl-7">
          <div className="flex items-baseline justify-between gap-3">
            <p className="text-[20px] leading-none font-semibold tracking-tight text-slate-900 tabular truncate">
              <span className="text-[11.5px] font-medium text-slate-400 mr-1">AED</span>
              {formatAmount(customer.outstanding_balance)}
              {customer.balance_direction === "payable" && <span className="ml-1.5 align-middle rounded px-1 py-px text-[10px] font-medium bg-amber-50 text-amber-800 ring-1 ring-inset ring-amber-600/20" title="Negative balance in Odoo: you owe this account">You owe</span>}
            </p>
            {overdue > 0 ? (
              <p className="text-[12px] text-rose-700 tabular whitespace-nowrap">
                <span className="font-semibold">{formatAmount(overdue)}</span> overdue
              </p>
            ) : (
              <p className="text-[12px] text-emerald-700 whitespace-nowrap">Within terms</p>
            )}
          </div>
          <div className="mt-2.5">
            <CreditBar customer={customer} />
          </div>
          <div className="mt-1.5 flex items-center justify-between gap-3 text-[11.5px]">
            <span className={credit.tone}>{credit.text}</span>
            <span className="text-slate-500 truncate" title={customer.payment_terms || undefined}>
              {customer.payment_terms || "No payment terms"}
            </span>
          </div>
        </div>

        {/* Statement & recipients */}
        <div className="mt-4 pl-7 space-y-2 text-[12px]">
          {statusLine && (
            <p className={`flex items-center gap-1.5 ${statusLine.tone}`} title={statusLine.text}>
              <statusLine.Icon className="w-3.5 h-3.5 flex-shrink-0 opacity-80" />
              <span className="truncate">{statusLine.text}</span>
            </p>
          )}

          {!hasEmail ? (
            <p className="flex items-center gap-1.5 text-rose-700">
              <AlertCircle className="w-3.5 h-3.5 flex-shrink-0" />
              No email in Odoo, so no statement can be sent
            </p>
          ) : (
            <div className="flex items-start gap-2">
              <ul onClick={(e) => e.stopPropagation()} className="min-w-0 flex-1 space-y-0.5 cursor-text">
                {recipients.slice(0, 2).map((r) => (
                  <li key={`${r.role}-${r.email}`} className="flex items-center gap-1.5 min-w-0">
                    <span className={`w-5 flex-shrink-0 text-[11px] ${r.role === "to" ? "text-slate-500" : "text-slate-400"}`}>
                      {r.role === "to" ? "To" : "Cc"}
                    </span>
                    <span className="truncate text-slate-700" title={r.email}>
                      {r.email}
                    </span>
                  </li>
                ))}
                {recipients.length > 2 && (
                  <li
                    className="pl-[26px] text-slate-400"
                    title={recipients.slice(2).map((r) => `${r.role === "to" ? "To" : "Cc"}: ${r.email}`).join("\n")}
                  >
                    and {recipients.length - 2} more
                  </li>
                )}
              </ul>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                onClick={handleCopyEmails}
                className="flex-shrink-0 -m-1 rounded text-slate-400 hover:text-teal-700 hover:bg-teal-50"
                title="Copy all emails, separated by semicolons"
                aria-label={copied ? "Emails copied" : "Copy all emails"}
              >
                {copied ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
              </Button>
            </div>
          )}
        </div>
      </div>

      {/* Actions */}
      <div onClick={(e) => e.stopPropagation()} className="px-2.5 py-1.5 border-t border-slate-100 flex items-center gap-0.5">
        <CardAction onClick={() => onViewInvoices(customer.outstanding_id)} icon={<FileText className="w-3.5 h-3.5" />}>
          {invoiceCount > 0 ? (
            <>
              <span className="tabular">{invoiceCount}</span> {invoiceCount === 1 ? "invoice" : "invoices"}
            </>
          ) : (
            "Invoices"
          )}
        </CardAction>
        <CardAction onClick={() => onViewMonthly(customer.outstanding_id)} icon={<CalendarRange className="w-3.5 h-3.5" />}>
          Monthly
        </CardAction>
        <span className="flex-1" />
        <CardAction onClick={() => onPreviewEmail(customer.outstanding_id)} icon={<Eye className="w-3.5 h-3.5" />}>
          Preview email
        </CardAction>
      </div>
    </article>
  );
}

function CardAction({
  onClick,
  icon,
  children,
}: {
  onClick: () => void;
  icon: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
      className="h-auto px-2 py-1.5 has-[>svg]:px-2 rounded-md text-[12px] text-slate-600 hover:text-teal-800 hover:bg-teal-50"
    >
      <span className="text-slate-400">{icon}</span>
      {children}
    </Button>
  );
}

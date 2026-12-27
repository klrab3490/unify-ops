import React from "react";
import { CustomerAuditItem } from "@/types/odoo";
import { Badge } from "@/components/ui/badge";

export type DeliveryState = "delivered" | "no-email" | "failed" | "current" | "unsent" | "skipped";

export function getDeliveryState(customer: CustomerAuditItem, hasEmail: boolean): DeliveryState {
  if (customer.status === "skipped" || customer.is_skipped) return "skipped";
  if (customer.is_delivered) return "delivered";
  if (!hasEmail) return "no-email";
  if (customer.status === "failed") return "failed";
  if (customer.status === "current") return "current";
  return "unsent";
}

const STYLES: Record<DeliveryState, { label: string; className: string; dot: string }> = {
  skipped: {
    label: "Skipped",
    className: "bg-violet-50 text-violet-700 ring-violet-600/20",
    dot: "bg-violet-400",
  },
  delivered: {
    label: "Delivered",
    className: "bg-emerald-50 text-emerald-700 ring-emerald-600/15",
    dot: "bg-emerald-500",
  },
  "no-email": {
    label: "No email",
    className: "bg-rose-50 text-rose-700 ring-rose-600/15",
    dot: "bg-rose-500",
  },
  failed: {
    label: "Bounced",
    className: "bg-rose-50 text-rose-700 ring-rose-600/20",
    dot: "bg-rose-500",
  },
  current: {
    label: "Under 30 days",
    className: "bg-slate-100 text-slate-600 ring-slate-500/15",
    dot: "bg-slate-400",
  },
  unsent: {
    label: "Not sent",
    className: "bg-amber-50 text-amber-800 ring-amber-600/20",
    dot: "bg-amber-500",
  },
};

export function StatusBadge({ state }: { state: DeliveryState }) {
  const s = STYLES[state];
  return (
    <Badge variant="outline" className={`gap-1.5 px-2 py-0.5 rounded-md border-0 text-[11px] font-medium ring-1 ring-inset ${s.className}`}>
      <span className={`w-1.5 h-1.5 rounded-full ${s.dot}`} />
      {s.label}
    </Badge>
  );
}

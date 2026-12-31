"use client";

import React, { useCallback, useEffect, useState } from "react";
import { CalendarClock, ChevronDown, ChevronRight, Loader2, RefreshCw, RotateCw, Send } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { BulkCampaign, BulkResultStatus, cancelBulkCampaign, fetchBulkCampaigns, sendBulkCampaignNow } from "@/lib/api";

const STATUS_LABEL: Record<BulkResultStatus, string> = {
  pending: "Waiting",
  sent: "Sent",
  scheduled: "Scheduled",
  queued: "In Odoo's queue",
  failed: "Failed",
  cancelled: "Cancelled",
};
const STATUS_CLASS: Record<BulkResultStatus, string> = {
  pending: "bg-slate-100 text-slate-700",
  sent: "bg-teal-50 text-teal-800",
  scheduled: "bg-sky-50 text-sky-800",
  queued: "bg-sky-50 text-sky-800",
  failed: "bg-rose-50 text-rose-800",
  cancelled: "bg-slate-100 text-slate-600",
};

const fmt = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

function counts(c: BulkCampaign) {
  const n: Partial<Record<BulkResultStatus, number>> = {};
  for (const r of c.results) n[r.status] = (n[r.status] ?? 0) + 1;
  return n;
}

/** Can still be called off: scheduled, and some emails are still waiting in Odoo's queue. */
const cancellable = (c: BulkCampaign) => !!c.scheduled_at && c.state === "done" && c.results.some((r) => r.status === "scheduled" || r.status === "queued");

/** Emails still in Odoo's queue (scheduled, or due and waiting for Odoo's mail queue). */
const waitingCount = (c: BulkCampaign) => (c.state === "sending" ? 0 : c.results.filter((r) => r.mail_id && (r.status === "scheduled" || r.status === "queued")).length);
/** Emails Odoo's mail server refused; they can be sent again. */
const retryableCount = (c: BulkCampaign) => (c.state === "sending" ? 0 : c.results.filter((r) => r.mail_id && r.status === "failed").length);

type Confirming = { campaign: BulkCampaign; action: "cancel" | "send" };

/** Bulk emails sent and scheduled from Unify Ops, with each company's result. */
export function BulkEmailHistory({
  open,
  onOpenChange,
  onError,
  onNotify,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onError: (msg: string) => void;
  onNotify: (msg: string) => void;
}) {
  const [campaigns, setCampaigns] = useState<BulkCampaign[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<Confirming | null>(null);
  const [working, setWorking] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setCampaigns(await fetchBulkCampaigns());
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [onError]);

  // The parent mounts a fresh list each time it opens; load it once here.
  useEffect(() => {
    if (!open) return;
    let ignore = false;
    fetchBulkCampaigns()
      .then((c) => !ignore && setCampaigns(c))
      .catch((e: unknown) => !ignore && onError(e instanceof Error ? e.message : String(e)));
    return () => {
      ignore = true;
    };
  }, [open, onError]);

  const run = async ({ campaign: c, action }: Confirming) => {
    setWorking(true);
    try {
      if (action === "cancel") {
        const after = await cancelBulkCampaign(c.id);
        const n = after.results.filter((r) => r.status === "cancelled").length;
        onNotify(`Cancelled ${n} scheduled email${n === 1 ? "" : "s"}.`);
        setCampaigns((list) => list?.map((x) => (x.id === after.id ? after : x)) ?? null);
      } else {
        const ids = new Set(c.results.filter((r) => r.mail_id && ["scheduled", "queued", "failed"].includes(r.status)).map((r) => r.partner_id));
        const after = await sendBulkCampaignNow(c.id);
        const done = after.results.filter((r) => ids.has(r.partner_id));
        const failed = done.filter((r) => r.status === "failed").length;
        const sent = done.length - failed;
        if (failed) onError(`Sent ${sent} of ${done.length}. ${failed} still failed: open the send to see Odoo's reason.`);
        else onNotify(`Sent ${sent} email${sent === 1 ? "" : "s"}.`);
        setCampaigns((list) => list?.map((x) => (x.id === after.id ? after : x)) ?? null);
        setExpanded(failed ? after.id : null);
      }
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e));
    } finally {
      setWorking(false);
      setConfirming(null);
    }
  };

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="sm:max-w-[820px] max-h-[88vh] flex flex-col gap-0 p-0 overflow-hidden">
          <DialogHeader className="px-6 pt-5 pb-3 border-b border-slate-100">
            <div className="flex items-center gap-3 pr-8">
              <DialogTitle className="text-[16px]">Sent &amp; scheduled emails</DialogTitle>
              <Button variant="ghost" size="sm" className="ml-auto" onClick={() => void load()} disabled={loading}>
                <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} /> Refresh
              </Button>
            </div>
            <DialogDescription className="text-[12.5px]">The last 50 emails to clients and vendors, with what happened for each company.</DialogDescription>
          </DialogHeader>
          <div className="overflow-auto scroll-quiet flex-1">
            {!campaigns ? (
              <div className="p-10 flex justify-center text-slate-400">
                <Loader2 className="w-5 h-5 animate-spin" />
              </div>
            ) : campaigns.length === 0 ? (
              <p className="px-6 py-8 text-[13px] text-slate-500">Nothing sent yet. Use “Send email” on the Customers tab.</p>
            ) : (
              <ul className="divide-y divide-slate-100">
                {campaigns.map((c) => {
                  const n = counts(c);
                  const open = expanded === c.id;
                  return (
                    <li key={c.id} className="px-6 py-3">
                      <div className="flex items-start gap-3">
                        <button type="button" onClick={() => setExpanded(open ? null : c.id)} className="mt-0.5 text-slate-400 hover:text-slate-700" aria-label={open ? "Hide companies" : "Show companies"} aria-expanded={open}>
                          {open ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
                        </button>
                        <div className="min-w-0 flex-1">
                          <p className="text-[13.5px] font-medium text-slate-900 truncate">{c.subject}</p>
                          <p className="text-[12px] text-slate-500 flex items-center gap-1.5 flex-wrap">
                            {c.scheduled_at ? <CalendarClock className="w-3.5 h-3.5" /> : <Send className="w-3.5 h-3.5" />}
                            {c.scheduled_at ? `Scheduled for ${fmt(c.scheduled_at)}` : `Sent ${fmt(c.created_at)}`}
                            <span>· {c.total} companies</span>
                            {c.attachment_names.length > 0 && <span>· {c.attachment_names.length} attachment{c.attachment_names.length === 1 ? "" : "s"}</span>}
                            {c.state === "cancelled" && <span>· cancelled</span>}
                          </p>
                          <div className="mt-1.5 flex flex-wrap gap-1.5">
                            {(Object.keys(n) as BulkResultStatus[]).map((s) => (
                              <span key={s} className={`text-[11px] px-1.5 py-px rounded ${STATUS_CLASS[s]}`}>
                                {STATUS_LABEL[s]}: {n[s]}
                              </span>
                            ))}
                          </div>
                        </div>
                        <div className="flex shrink-0 gap-2">
                          {waitingCount(c) + retryableCount(c) > 0 && (
                            <Button variant="outline" size="sm" onClick={() => setConfirming({ campaign: c, action: "send" })}>
                              {retryableCount(c) && !waitingCount(c) ? <RotateCw className="w-3.5 h-3.5" /> : <Send className="w-3.5 h-3.5" />}
                              {retryableCount(c) && !waitingCount(c) ? `Retry failed (${retryableCount(c)})` : "Send now"}
                            </Button>
                          )}
                          {cancellable(c) && (
                            <Button variant="outline" size="sm" onClick={() => setConfirming({ campaign: c, action: "cancel" })}>
                              Cancel send
                            </Button>
                          )}
                        </div>
                      </div>
                      {open && (
                        <ul className="mt-2 ml-7 space-y-1">
                          {c.results.map((r) => (
                            <li key={r.partner_id} className="text-[12.5px] flex items-start gap-2">
                              <span className={`shrink-0 text-[11px] px-1.5 py-px rounded ${STATUS_CLASS[r.status]}`}>{STATUS_LABEL[r.status]}</span>
                              <span className="min-w-0">
                                <span className="font-medium text-slate-800">{r.name}</span>
                                <span className="text-slate-500"> · {r.to.join(", ")}{r.cc.length ? ` (CC ${r.cc.join(", ")})` : ""}</span>
                                {r.error && <span className="block text-rose-700">{r.error}</span>}
                              </span>
                            </li>
                          ))}
                        </ul>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </DialogContent>
      </Dialog>

      <AlertDialog open={!!confirming} onOpenChange={(o) => !o && !working && setConfirming(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            {confirming?.action === "send" ? (
              <>
                <AlertDialogTitle>Send {waitingCount(confirming.campaign) + retryableCount(confirming.campaign)} emails now?</AlertDialogTitle>
                <AlertDialogDescription>
                  “{confirming.campaign.subject}”
                  {waitingCount(confirming.campaign) > 0 && <> goes to the {waitingCount(confirming.campaign)} companies still waiting in Odoo&apos;s queue</>}
                  {waitingCount(confirming.campaign) > 0 && retryableCount(confirming.campaign) > 0 && <>, and</>}
                  {retryableCount(confirming.campaign) > 0 && <> is sent again to the {retryableCount(confirming.campaign)} companies Odoo&apos;s mail server refused</>}
                  . Companies that already got it aren&apos;t emailed again.
                </AlertDialogDescription>
              </>
            ) : (
              <>
                <AlertDialogTitle>Cancel this scheduled email?</AlertDialogTitle>
                <AlertDialogDescription>
                  “{confirming?.campaign.subject}” won&apos;t go to the companies still waiting. Any that Odoo already sent stay sent.
                </AlertDialogDescription>
              </>
            )}
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={working}>{confirming?.action === "send" ? "Not now" : "Keep it"}</AlertDialogCancel>
            <AlertDialogAction
              disabled={working}
              onClick={(e) => {
                e.preventDefault();
                if (confirming) void run(confirming);
              }}
            >
              {working && <Loader2 className="w-3.5 h-3.5 animate-spin" />} {confirming?.action === "send" ? "Send now" : "Cancel send"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

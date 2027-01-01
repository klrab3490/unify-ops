"use client";

import React, { useState, useEffect, useCallback, useMemo } from "react";
import { Navbar } from "@/components/Navbar";
import { StatsCards } from "@/components/StatsCards";
import { CustomerTable } from "@/components/CustomerTable";
import { MonthlyBreakdownPanel } from "@/components/MonthlyBreakdownPanel";
import { InvoicesModal } from "@/components/InvoicesModal";
import { EmailPreviewModal } from "@/components/EmailPreviewModal";
import { CompanyView } from "@/components/CompanyView";
import { PriceListsView } from "@/components/PriceListsView";
import { UnmappedPaymentsView } from "@/components/UnmappedPaymentsView";
import { ProductReportView } from "@/components/ProductReportView";
import { BankCashView } from "@/components/BankCashView";
import { SummaryView } from "@/components/SummaryView";
import { DataSourcesDialog } from "@/components/DataSourcesDialog";
import { SetupGate } from "@/components/SetupFlow";
import { DataSourcesProvider } from "@/lib/data-sources";
import { toast } from "sonner";
import type { ToastType } from "@/types/toast";
import { AuditResponse, CustomerAuditItem, ReminderLevel } from "@/types/odoo";
import { SetupUserPublic } from "@/types/setup";
import { REMINDER_TEMPLATES } from "@/lib/templates";
import {
  fetchAuditData,
  ApiError,
  flushOutgoingMailQueue,
  retryFailedEmails,
  sendCustomizedStatement,
  updateCustomerEmails,
  verifySetupLogin,
  fetchSession,
  refreshAllStoredData,
  startFetchAll,
  fetchLogs,
  fetchFetchAllStatus,
  type FetchAllStatus,
  signOut,
  fetchSoaSettings,
  SoaSettingsResponse,
} from "@/lib/api";
import { SoaEmailSettingsDialog } from "@/components/SoaEmailSettingsDialog";
import { PartnerTypeMappingDialog } from "@/components/PartnerTypeMappingDialog";
import { CustomersView } from "@/components/CustomersView";
import { LogsView } from "@/components/LogsView";
import {
  Send,
  CalendarRange,
  ShieldCheck,
  Building2,
  Tag,
  CreditCard,
  Landmark,
  MessageSquareQuote,
  Mail,
  CheckCircle2,
  AlertCircle,
  AlertTriangle,
  Loader2,
  X,
  LayoutGrid,
  RotateCcw,
  BarChart3,
  Lock,
  Settings2,
  ArrowLeftRight,
  Users,
  ScrollText,
} from "lucide-react";
import { parseEmailList } from "@/lib/email-utils";
import { formatAmount } from "@/lib/format";
import { Dialog } from "@/components/Dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";

const TEMPLATE_SEVERITY: Record<ReminderLevel, string> = {
  standard: "bg-teal-500",
  pending_payment: "bg-sky-500",
  credit_exceeded: "bg-amber-500",
  urgent_payment: "bg-orange-500",
  urgent_supply_hold: "bg-rose-600",
};

const PERIODS = [
  { id: "this_month", label: "This month" },
  { id: "today", label: "Today" },
  { id: "all", label: "All time" },
];

/** Every account in an audit response once, with a balance. */
function customersOf(audit: AuditResponse): CustomerAuditItem[] {
  const list: CustomerAuditItem[] = [];
  const seen = new Set<number>();
  for (const group of [audit.delivered_customers, audit.failed_customers, audit.not_sent_customers, audit.current_customers, audit.skipped_customers]) {
    for (const item of group || []) {
      if (!seen.has(item.outstanding_id)) {
        seen.add(item.outstanding_id);
        list.push(item);
      }
    }
  }
  return list.filter((customer) => (customer.outstanding_balance || 0) > 0);
}

export default function DashboardPage() {
  // Main Data States
  const [auditData, setAuditData] = useState<AuditResponse | null>(null);
  const [isLoading, setIsLoading] = useState(true);

  // Active Main Tab
  const [activeTab, setActiveTab] = useState<
    "summary" | "dispatcher" | "monthly" | "audit" | "company" | "pricelists" | "unmapped_payments" | "bank_cash" | "product_report" | "customers" | "logs"
  >("summary");

  // Template and Customization
  const [selectedTemplate, setSelectedTemplate] = useState<ReminderLevel>("standard");
  const [soaSettings, setSoaSettings] = useState<SoaSettingsResponse | null>(null);
  const [showSoaSettings, setShowSoaSettings] = useState(false);
  const [showTypeMapping, setShowTypeMapping] = useState(false);
  const [customNote, setCustomNote] = useState("");
  const [showNoteInput, setShowNoteInput] = useState(false);

  // Customer Selection
  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set());

  // Modals & Panels
  const [monthlyCustomerId, setMonthlyCustomerId] = useState<number | null>(null);
  const [invoicesCustomerId, setInvoicesCustomerId] = useState<number | null>(null);
  const [previewCustomerId, setPreviewCustomerId] = useState<number | null>(null);

  // Action Status
  const [isSending, setIsSending] = useState(false);
  const [sendingProgress, setSendingProgress] = useState<{ current: number; total: number } | null>(null);
  const [isFlushing, setIsFlushing] = useState(false);
  const [isRetrying, setIsRetrying] = useState(false);
  const [retryingId, setRetryingId] = useState<number | null>(null);
  const [auditFilter, setAuditFilter] = useState<"all" | "failed" | "unsent" | "delivered" | "current">("all");
  const [confirmOpen, setConfirmOpen] = useState(false);

  // Sign-in: nothing loads until the server says whether a session is needed (and we have one).
  const [sessionReady, setSessionReady] = useState(false);
  const [loginRequired, setLoginRequired] = useState<boolean>(false);
  const [signInUnavailable, setSignInUnavailable] = useState(false);
  const [signedInUser, setSignedInUser] = useState<SetupUserPublic | null>(null);
  const [loginUsername, setLoginUsername] = useState("");
  const [loginPassword, setLoginPassword] = useState("");
  const [isLoggingIn, setIsLoggingIn] = useState(false);

  // Notifications (shadcn/ui Sonner)
  const addToast = useCallback((message: string, type: ToastType = "info") => {
    toast[type](message);
  }, []);

  // Statement Cycle / Audit Period ('this_month' | 'today' | 'all') & Partner Type
  const [period, setPeriod] = useState<string>("this_month");
  const [partnerType, setPartnerType] = useState<"debtor" | "creditor" | "all">("debtor");

  // Under "All", the overview is split into Sales (debtors) and Purchase (creditors).
  const [splitAudit, setSplitAudit] = useState<{ sales: AuditResponse; purchase: AuditResponse } | null>(null);
  const fetchSplit = useCallback(
    async (forceRefresh: boolean) => {
      const [sales, purchase] = await Promise.all([
        fetchAuditData(0.01, undefined, period, 30, "debtor", forceRefresh),
        fetchAuditData(0.01, undefined, period, 30, "creditor", forceRefresh),
      ]);
      return { sales, purchase };
    },
    [period]
  );

  // Load Audit Data (reads from temporary storage by default; pass forceRefresh=true on explicit Refresh)
  const loadData = useCallback(
    async (forceRefresh: boolean = false) => {
      setIsLoading(true);
      try {
        const [data, split] = await Promise.all([
          fetchAuditData(0.01, undefined, period, 30, partnerType, forceRefresh),
          partnerType === "all" ? fetchSplit(forceRefresh) : Promise.resolve(null),
        ]);
        setAuditData(data);
        setSplitAudit(split);
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        addToast(`Error loading Odoo balances: ${msg}`, "error");
      } finally {
        setIsLoading(false);
      }
    },
    [period, partnerType, addToast, fetchSplit]
  );

  const canLoad = sessionReady && (!loginRequired || signedInUser !== null);

  // Refresh fetches every tab's data together on the server. Tabs keep showing the stored
  // copy meanwhile; when it finishes, dataVersion remounts them so they read the new copy.
  // Errors since the app started, for the red dot on the Logs tab.
  const [logErrors, setLogErrors] = useState(0);
  useEffect(() => {
    if (!canLoad) return;
    let ignore = false;
    const check = () =>
      fetchLogs("warn", 1000)
        .then((list) => !ignore && setLogErrors(list.length))
        .catch(() => undefined);
    void check();
    const timer = setInterval(check, 15_000);
    return () => {
      ignore = true;
      clearInterval(timer);
    };
  }, [canLoad]);

  const [fetchAll, setFetchAll] = useState<FetchAllStatus | null>(null);
  const [dataVersion, setDataVersion] = useState(0);
  const followFetchAll = useCallback(
    async (first: FetchAllStatus) => {
      let st = first;
      setFetchAll(st);
      while (st.running) {
        await new Promise((r) => setTimeout(r, 1000));
        try {
          st = await fetchFetchAllStatus();
        } catch {
          continue; // a dropped poll; the run carries on server-side
        }
        setFetchAll(st);
      }
      setFetchAll(null);
      setDataVersion((v) => v + 1);
      await loadData(false);
      if (st.failed.length) addToast(`Couldn't fetch ${st.failed.length} item(s); those pages show their previous copy.`, "error");
      else addToast(`All data fetched (${st.ok} items).`, "success");
    },
    [loadData, addToast]
  );
  const refreshEverything = useCallback(async () => {
    const st = await startFetchAll().catch(() => null);
    if (st) return followFetchAll(st);
    // No Odoo source (legacy backend): drop the stored copies so every page reads live.
    await refreshAllStoredData().catch(() => undefined);
    await loadData(true);
  }, [followFetchAll, loadData]);

  // A run may already be going (the daily auto-fetch, or Refresh in another window).
  useEffect(() => {
    if (!canLoad) return;
    let ignore = false;
    fetchFetchAllStatus()
      .then((st) => {
        if (!ignore && st.running) void followFetchAll(st);
      })
      .catch(() => undefined);
    return () => {
      ignore = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per sign-in, not on every filter change
  }, [canLoad]);

  useEffect(() => {
    if (!canLoad) return;
    let ignore = false;
    async function syncData() {
      try {
        const [data, split] = await Promise.all([
          fetchAuditData(0.01, undefined, period, 30, partnerType, false),
          partnerType === "all" ? fetchSplit(false) : Promise.resolve(null),
        ]);
        if (!ignore) {
          setAuditData(data);
          setSplitAudit(split);
        }
      } catch (err: unknown) {
        if (!ignore) {
          const msg = err instanceof Error ? err.message : String(err);
          addToast(`Error loading Odoo balances: ${msg}`, "error");
        }
      } finally {
        if (!ignore) {
          setIsLoading(false);
        }
      }
    }
    syncData();
    return () => {
      ignore = true;
    };
  }, [period, partnerType, addToast, canLoad, fetchSplit]);

  // Which Odoo template statements use, so the SOA page can show it and warn when none is chosen.
  useEffect(() => {
    if (!canLoad) return;
    let ignore = false;
    fetchSoaSettings()
      .then((r) => !ignore && setSoaSettings(r))
      .catch(() => undefined);
    return () => {
      ignore = true;
    };
  }, [canLoad]);

  // Ask the server whether sign-in is required, and restore this tab's session if it has one.
  useEffect(() => {
    let ignore = false;
    fetchSession()
      .then((session) => {
        if (ignore) return;
        setLoginRequired(session.login_required);
        setSignInUnavailable(Boolean(session.sign_in_unavailable));
        setSignedInUser(session.user);
      })
      .catch(() => undefined)
      .finally(() => !ignore && setSessionReady(true));
    return () => {
      ignore = true;
    };
  }, []);

  const handleLoginSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsLoggingIn(true);
    try {
      const res = await verifySetupLogin(loginUsername, loginPassword);
      setSignedInUser(res.user);
      setLoginPassword("");
      addToast(res.message, "success");
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      addToast(msg, "error");
    } finally {
      setIsLoggingIn(false);
    }
  };

  // Combined List of Customers
  const allCustomers = useMemo(() => {
    if (!auditData) return [];
    return customersOf(auditData).sort((a, b) => {
      // Prioritize unsent customers (> 30 days) with email to top
      const aUnsent = a.status === "unsent" && Boolean(a.email) ? 1 : 0;
      const bUnsent = b.status === "unsent" && Boolean(b.email) ? 1 : 0;
      if (aUnsent !== bUnsent) return bUnsent - aUnsent;
      return (b.outstanding_balance || 0) - (a.outstanding_balance || 0);
      });
  }, [auditData]);

  // Selection Handlers
  const handleToggleCustomer = useCallback((id: number) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const handleSetSelection = useCallback((ids: number[]) => {
    setSelectedIds(new Set(ids));
  }, []);

  const handleSelectAllFiltered = useCallback((filteredIds: number[]) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      filteredIds.forEach((id) => next.add(id));
      return next;
    });
  }, []);

  const handleClearSelection = useCallback(() => {
    setSelectedIds(new Set());
  }, []);

  // Quick Select from Monthly panel into SOA Dispatcher
  const handleSelectForSOA = useCallback((id: number) => {
    setSelectedIds((prev) => new Set(prev).add(id));
    setActiveTab("dispatcher");
    addToast(`Account #${id} selected in dispatch table`, "info");
  }, [addToast]);

  // Dispatch SOA Statements
  const handleSendSelected = () => {
    if (selectedIds.size === 0) return;
    setConfirmOpen(true);
  };

  const confirmAndSend = async () => {
    const count = selectedIds.size;
    if (count === 0) return;
    setConfirmOpen(false);

    setIsSending(true);
    setSendingProgress({ current: 0, total: count });

    let successCount = 0;
    let failCount = 0;
    const reasons = new Map<string, number>();
    const ids = Array.from(selectedIds);

    for (let i = 0; i < ids.length; i++) {
      const id = ids[i];
      setSendingProgress({ current: i + 1, total: count });
      try {
        // To and CC come from the statement email settings on the server.
        await sendCustomizedStatement({
          outstanding_id: id,
          reminder_level: selectedTemplate,
          custom_note: customNote.trim() || null,
          to_emails: null,
          cc_emails: null,
          force_send: true,
        });
        successCount++;
      } catch (e) {
        // Shown in the toast and under Logs; a warning, so the dev overlay doesn't treat it as a crash.
        console.warn(`Failed to send SOA for account #${id}`, e);
        failCount++;
        const reason = e instanceof Error ? e.message : String(e);
        reasons.set(reason, (reasons.get(reason) ?? 0) + 1);
        // A setup problem (no template chosen) fails every send the same way: stop instead of repeating it.
        if (e instanceof ApiError && e.status === 409 && /template/i.test(reason) && successCount === 0) {
          failCount += ids.length - i - 1;
          reasons.set(reason, (reasons.get(reason) ?? 0) + ids.length - i - 1);
          break;
        }
      }
    }

    setIsSending(false);
    setSendingProgress(null);
    handleClearSelection();

    if (failCount === 0) {
      addToast(`Sent ${successCount} statement${successCount === 1 ? "" : "s"}.`, "success");
    } else {
      const why = [...reasons].slice(0, 2).map(([r, n]) => (reasons.size > 1 || n > 1 ? `${r} (${n})` : r)).join(" ");
      addToast(
        `${successCount} sent, ${failCount} failed. ${why}${reasons.size > 2 ? " More under Logs." : ""}`,
        successCount > 0 ? "info" : "error"
      );
    }

    await loadData();
  };

  // Flush Mail Queue
  const handleFlushQueue = async () => {
    setIsFlushing(true);
    try {
      const res = await flushOutgoingMailQueue();
      addToast(res.message || "Outgoing mail queue flushed successfully", "success");
      await loadData();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      addToast(`Failed to flush mail queue: ${msg}`, "error");
    } finally {
      setIsFlushing(false);
    }
  };

  // Retry Failed
  const handleRetryFailed = async () => {
    setIsRetrying(true);
    try {
      const res = await retryFailedEmails();
      addToast(res.message || "Failed emails reset to outgoing", "success");
      await loadData();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      addToast(`Failed to retry emails: ${msg}`, "error");
    } finally {
      setIsRetrying(false);
    }
  };

  // Retry or Dispatch Single Customer
  const handleRetrySingle = async (outstandingId: number) => {
    setRetryingId(outstandingId);
    try {
      // To and CC come from the statement email settings on the server.
      await sendCustomizedStatement({
        outstanding_id: outstandingId,
        reminder_level: selectedTemplate,
        custom_note: customNote.trim() || null,
        to_emails: null,
        cc_emails: null,
        force_send: true,
      });
      addToast("Statement dispatched successfully to customer!", "success");
      await loadData();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      addToast(`Failed to dispatch statement: ${msg}`, "error");
    } finally {
      setRetryingId(null);
    }
  };

  const previewCustomer = useMemo(() => {
    if (!previewCustomerId) return null;
    return allCustomers.find((c) => c.outstanding_id === previewCustomerId) || null;
  }, [previewCustomerId, allCustomers]);

  const selectedTemplateInfo = REMINDER_TEMPLATES[selectedTemplate];

  const selectedTotal = useMemo(
    () =>
      allCustomers
        .filter((c) => selectedIds.has(c.outstanding_id))
        .reduce((sum, c) => sum + (c.outstanding_balance || 0), 0),
    [allCustomers, selectedIds]
  );

  const tabs = [
    { id: "summary" as const, label: "Summary", Icon: LayoutGrid },
    { id: "dispatcher" as const, label: "SOA", Icon: Send, badge: allCustomers.length },
    { id: "monthly" as const, label: "Monthly breakdown", Icon: CalendarRange },
    { id: "audit" as const, label: "Delivery audit", Icon: ShieldCheck, dot: auditData?.all_emails_sent ? "bg-emerald-500" : "bg-amber-500" },
    { id: "unmapped_payments" as const, label: "Unmapped payments", Icon: CreditCard },
    { id: "bank_cash" as const, label: "Bank & cash", Icon: Landmark },
    { id: "product_report" as const, label: "Product report", Icon: BarChart3 },
    { id: "pricelists" as const, label: "Price lists", Icon: Tag },
    { id: "customers" as const, label: "Customers", Icon: Users },
    { id: "company" as const, label: "Company data", Icon: Building2 },
    { id: "logs" as const, label: "Logs", Icon: ScrollText, dot: logErrors > 0 ? "bg-rose-500" : undefined },
  ];

  const showDispatchBar = activeTab === "dispatcher" && (selectedIds.size > 0 || isSending);

  if (!sessionReady) {
    return (
      <div className="min-h-dvh flex items-center justify-center text-slate-400">
        <Loader2 className="w-5 h-5 animate-spin" />
      </div>
    );
  }

  if (loginRequired && !signedInUser) {
    return (
      <div className="min-h-dvh bg-slate-50 flex items-center justify-center p-4">
        <div className="w-full max-w-sm bg-white rounded-2xl ring-1 ring-slate-200 shadow-sm p-6 space-y-5">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-teal-50 text-teal-700 flex items-center justify-center">
              <Lock className="w-5 h-5" />
            </div>
            <div>
              <h1 className="text-[16px] font-semibold text-slate-900">Sign in required</h1>
              <p className="text-[12.5px] text-slate-500">Enter your configured user login</p>
            </div>
          </div>
          {signInUnavailable && (
            <p role="alert" className="mb-3 rounded-lg bg-amber-50 px-3 py-2 text-[12.5px] text-amber-900 ring-1 ring-amber-600/20">
              The sign-in service isn&apos;t reachable right now, so signing in will fail. Start it, or ask your administrator, then reload.
            </p>
          )}
          <form onSubmit={handleLoginSubmit} className="space-y-3">
            <div>
              <Label htmlFor="login-username" className="block text-[12.5px] font-medium text-slate-700 mb-1">Username</Label>
              <Input
                id="login-username"
                type="text"
                value={loginUsername}
                onChange={(e) => setLoginUsername(e.target.value)}
                required
                className="h-auto px-3 py-2 text-[13px] rounded-lg bg-slate-50 border-slate-200 shadow-none focus-visible:bg-white"
              />
            </div>
            <div>
              <Label htmlFor="login-password" className="block text-[12.5px] font-medium text-slate-700 mb-1">Password</Label>
              <Input
                id="login-password"
                type="password"
                value={loginPassword}
                onChange={(e) => setLoginPassword(e.target.value)}
                required
                className="h-auto px-3 py-2 text-[13px] rounded-lg bg-slate-50 border-slate-200 shadow-none focus-visible:bg-white"
              />
            </div>
            <Button type="submit" disabled={isLoggingIn} className="w-full justify-center">
              {isLoggingIn ? <Loader2 className="w-4 h-4 animate-spin" /> : "Sign in"}
            </Button>
          </form>
        </div>
      </div>
    );
  }

  return (
    <DataSourcesProvider>
    <SetupGate>
    <div className="min-h-dvh">
      <Navbar
        onRefresh={() => void refreshEverything()}
        refreshLabel={fetchAll ? (fetchAll.total ? `Fetching ${Math.min(fetchAll.done, fetchAll.total)} of ${fetchAll.total}…` : "Fetching…") : null}
        refreshVersion={dataVersion}
        onFlushQueue={handleFlushQueue}
        onRetryFailed={handleRetryFailed}
        signedInUser={loginRequired ? signedInUser : null}
        onSignOut={async () => {
          await signOut();
          setSignedInUser(null);
        }}
        isLoading={isLoading}
        isFlushing={isFlushing}
        isRetrying={isRetrying}
        failedCount={auditData?.summary.failed_bounced_count || auditData?.summary.failed_count || 0}
      />

      {/* Room at the bottom for the floating dispatch bar; Customers fills the window and scrolls its table instead. */}
      <main className={`mx-auto max-w-[1600px] px-4 sm:px-6 lg:px-8 pt-7 space-y-6 ${activeTab === "customers" ? "pb-6" : "pb-32"}`}>
        {/* Page title + tabs stay pinned under the navbar while the content scrolls */}
        <div className="sm:sticky sm:top-16 z-20 -mx-4 sm:-mx-6 lg:-mx-8 px-4 sm:px-6 lg:px-8 pt-3 bg-[var(--background)] space-y-5">
          {/* Page header */}
          <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
            <div>
              <h1 className="text-[24px] font-semibold tracking-tight text-slate-900 leading-tight">
                {activeTab === "summary"
                  ? "Sales & purchase summary"
                  : activeTab === "company"
                  ? "Company profile & details"
                  : activeTab === "pricelists"
                  ? "Price lists & product rates"
                  : activeTab === "unmapped_payments"
                  ? "Unmapped customer receipts"
                  : activeTab === "bank_cash"
                  ? "Bank & cash ledger"
                  : activeTab === "product_report"
                  ? "Product report"
                  : activeTab === "customers"
                  ? "Customers"
                  : activeTab === "logs"
                  ? "Logs"
                  : "Statements of account"}
              </h1>
              <p className="mt-1 text-[13.5px] text-slate-500">
                {activeTab === "summary"
                  ? "Total sales and purchases from posted invoices and bills, by month or by year"
                  : activeTab === "company"
                  ? "View and edit your company information, TRN, contact, and legal address directly in Odoo"
                  : activeTab === "pricelists"
                  ? "View, edit, and add custom customer price lists and product rates directly in Odoo"
                  : activeTab === "unmapped_payments"
                  ? "Payments received from customers that haven't been allocated to open invoices yet"
                  : activeTab === "bank_cash"
                  ? "Current balance of every bank and cash account, and every amount in and out with who it was paid to or received from"
                  : activeTab === "product_report"
                  ? "Track how many units of a product were purchased, sold, and how many times the product line was used"
                  : activeTab === "customers"
                  ? "Every company in your Odoo contacts, ready to export"
                  : activeTab === "logs"
                  ? "Errors and activity from the server, with the reason each failure gave"
                  : auditData?.period_label ? (
                  <>
                    Statement cycle: <span className="text-slate-700 font-medium">{auditData.period_label}</span>
                    {auditData.cache_meta?.updated_at && (
                      <span className="ml-2 text-slate-400">
                        · {auditData.cache_meta.cached ? "Stored" : "Live"} (
                        {auditData.cache_meta.source === "scheduled"
                          ? "8:00 AM sync"
                          : auditData.cache_meta.source === "startup_catchup"
                          ? "Catch-up sync"
                          : "Manual refresh"}
                        {" · "}
                        {new Date(auditData.cache_meta.updated_at).toLocaleString([], {
                          month: "short",
                          day: "numeric",
                          hour: "2-digit",
                          minute: "2-digit",
                        })}
                        )
                      </span>
                    )}
                  </>
                ) : (
                  "Customer balances and statement delivery, live from Odoo"
                )}
              </p>
            </div>

            {(activeTab === "dispatcher" || activeTab === "monthly" || activeTab === "audit") && (
              <div className="flex flex-wrap items-center gap-2 self-start sm:self-auto">
                <div className="flex items-center p-0.5 rounded-lg bg-slate-200/60">
                  <ToggleGroup
                    type="single"
                    value={partnerType}
                    onValueChange={(v) => v && setPartnerType(v as typeof partnerType)}
                    aria-label="Partner type"
                    className="gap-0"
                  >
                  {(
                    [
                      { id: "debtor", label: "Debtors" },
                      { id: "creditor", label: "Creditors" },
                      { id: "all", label: "All" },
                    ] as const
                  ).map((pt) => (
                    <ToggleGroupItem key={pt.id} value={pt.id} className="h-auto min-w-0 flex-none px-3 py-1.5 rounded-md! text-[13px] font-medium text-slate-600 hover:text-slate-900 hover:bg-transparent data-[state=on]:bg-white data-[state=on]:text-slate-900 data-[state=on]:shadow-[0_1px_2px_rgb(15_23_42/0.12)]">
                      {pt.label}
                    </ToggleGroupItem>
                  ))}
                  </ToggleGroup>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    onClick={() => setShowTypeMapping(true)}
                    aria-label="Debtors and creditors mapping"
                    title="Which accounts appear under Debtors and Creditors"
                    className="h-auto w-auto px-2 py-1.5 rounded-md text-slate-500 hover:text-slate-900 hover:bg-white/70"
                  >
                    <ArrowLeftRight className="w-3.5 h-3.5" />
                  </Button>
                </div>

                <ToggleGroup
                  type="single"
                  value={period}
                  onValueChange={(v) => v && setPeriod(v as typeof period)}
                  aria-label="Statement cycle"
                  className="gap-0 p-0.5 rounded-lg bg-slate-200/60"
                >
                  {PERIODS.map((p) => (
                    <ToggleGroupItem key={p.id} value={p.id} className="h-auto min-w-0 flex-none px-3 py-1.5 rounded-md! text-[13px] font-medium text-slate-600 hover:text-slate-900 hover:bg-transparent data-[state=on]:bg-white data-[state=on]:text-slate-900 data-[state=on]:shadow-[0_1px_2px_rgb(15_23_42/0.12)]">
                      {p.label}
                    </ToggleGroupItem>
                  ))}
                </ToggleGroup>
              </div>
            )}
          </div>

          {/* Tabs */}
          <Tabs value={activeTab} onValueChange={(v) => setActiveTab(v as typeof activeTab)} className="border-b border-slate-200 gap-0">
            <TabsList variant="line" aria-label="Workspace" className="h-auto w-full justify-start gap-1 rounded-none bg-transparent p-0 overflow-x-auto overflow-y-hidden scroll-quiet">
              {tabs.map(({ id, label, Icon, badge, dot }) => {
                const active = activeTab === id;
                return (
                  <TabsTrigger
                    key={id}
                    value={id}
                    className="flex-none h-auto gap-2 px-3.5 py-2.5 rounded-none border-0 border-b-2 border-transparent text-[13.5px] font-medium text-slate-500 shadow-none hover:text-slate-800 data-[state=active]:border-teal-600 data-[state=active]:text-teal-700 data-[state=active]:bg-transparent data-[state=active]:shadow-none after:hidden"
                  >
                    <Icon className={`w-4 h-4 ${active ? "text-teal-700" : "text-slate-400"}`} />
                    {label}
                    {typeof badge === "number" && (
                      <Badge
                        variant="secondary"
                        className={`px-1.5 py-px rounded text-[11.5px] font-normal tabular ${
                          active ? "bg-teal-50 text-teal-800" : "bg-slate-100 text-slate-500"
                        }`}
                      >
                        {badge}
                      </Badge>
                    )}
                    {dot && <span className={`w-1.5 h-1.5 rounded-full ${dot}`} />}
                  </TabsTrigger>
                );
              })}
            </TabsList>
          </Tabs>
        </div>

        {(activeTab === "dispatcher" || activeTab === "audit") &&
          (partnerType === "all" && splitAudit ? (
            <div className="space-y-4">
              {(
                [
                  { key: "sales", title: "Sales", hint: "Debtors: what customers owe you", amountLabel: "To collect", audit: splitAudit.sales },
                  { key: "purchase", title: "Purchase", hint: "Creditors: what you owe vendors", amountLabel: "To pay", audit: splitAudit.purchase },
                ] as const
              ).map((set) => (
                <div key={set.key} className="space-y-2">
                  <div className="flex items-baseline gap-2 px-1">
                    <h2 className="text-[15px] font-semibold tracking-tight text-slate-900">{set.title}</h2>
                    <p className="text-[12.5px] text-slate-500">{set.hint}</p>
                  </div>
                  <StatsCards
                    summary={set.audit.summary || null}
                    customers={customersOf(set.audit)}
                    isLoading={isLoading}
                    amountLabel={set.amountLabel}
                    label={`${set.title} overview`}
                  />
                </div>
              ))}
            </div>
          ) : (
            <StatsCards summary={auditData?.summary || null} customers={allCustomers} isLoading={isLoading} />
          ))}

        {/* TAB 1: DISPATCH */}
        {activeTab === "dispatcher" && (
          <div className="space-y-4 animate-fade-up">
            {soaSettings && !soaSettings.ready && (
              <div role="status" className="flex items-center justify-between gap-3 rounded-xl bg-sky-50 ring-1 ring-sky-600/15 px-4 py-3">
                <p className="text-[13px] text-sky-950">
                  Statements are written in the wording of the tone you pick below, with the statement PDF attached. To send one of your Odoo email templates instead, choose it in settings.
                </p>
                <Button type="button" onClick={() => setShowSoaSettings(true)} variant="outline" className="py-1.5 shrink-0">
                  Use an Odoo template
                </Button>
              </div>
            )}
            {/* Template picker */}
            <section
              aria-labelledby="template-heading"
              className="bg-white rounded-xl ring-1 ring-slate-200/80 shadow-[0_1px_2px_rgb(15_23_42/0.04)] px-4 py-3.5"
            >
              <div className="flex flex-col xl:flex-row xl:items-center gap-3">
                <div className="xl:w-56 flex-shrink-0">
                  <h2 id="template-heading" className="text-[14px] font-semibold tracking-tight text-slate-900">
                    Email template
                  </h2>
                  <p className="text-[12.5px] text-slate-500">Tone used for the selected companies</p>
                  <Button
                    type="button"
                    variant="link"
                    onClick={() => setShowSoaSettings(true)}
                    className="mt-1 h-auto p-0 has-[>svg]:px-0 gap-1 text-[12.5px] text-teal-700 hover:text-teal-900 hover:no-underline"
                  >
                    <Settings2 className="w-3.5 h-3.5" />
                    Template and recipients
                  </Button>
                </div>

                <div className="flex items-center flex-wrap gap-1.5">
                  <ToggleGroup
                    type="single"
                    value={selectedTemplate}
                    onValueChange={(v) => v && setSelectedTemplate(v as typeof selectedTemplate)}
                    aria-label="Email template"
                    className="flex-wrap gap-1.5"
                  >
                  {Object.values(REMINDER_TEMPLATES).map((tmpl) => {
                    const isSelected = selectedTemplate === tmpl.id;
                    return (
                      <ToggleGroupItem
                        key={tmpl.id}
                        value={tmpl.id}
                        title={tmpl.description}
                        className="h-auto min-w-0 flex-none gap-2 pl-2.5 pr-2 py-1.5 rounded-lg! text-[13px] font-medium active:translate-y-px bg-white text-slate-700 ring-1 ring-inset ring-slate-200 hover:ring-slate-300 hover:bg-slate-50 hover:text-slate-700 data-[state=on]:bg-slate-900 data-[state=on]:text-white data-[state=on]:ring-0 data-[state=on]:shadow-[0_2px_6px_-1px_rgb(15_23_42/0.3)]"
                      >
                        <span className={`w-2 h-2 rounded-full ${TEMPLATE_SEVERITY[tmpl.id]}`} />
                        {tmpl.name}
                        {(() => {
                          const mapped = soaSettings?.level_templates[tmpl.id] ?? soaSettings?.template;
                          return mapped ? (
                            <span className={`text-[11px] ${isSelected ? "text-white/60" : "text-slate-400"}`} title={mapped.name}>
                              {mapped.id}
                            </span>
                          ) : null;
                        })()}
                      </ToggleGroupItem>
                    );
                  })}
                  </ToggleGroup>

                  <span className="mx-1 h-5 w-px bg-slate-200 hidden sm:block" />

                  <Button
                    type="button"
                    variant="ghost"
                    onClick={() => setShowNoteInput((prev) => !prev)}
                    aria-expanded={showNoteInput}
                    className={`h-auto px-2.5 py-1.5 has-[>svg]:px-2.5 ${
                      customNote.trim()
                        ? "text-teal-800 bg-teal-50 ring-1 ring-inset ring-teal-600/20"
                        : "text-slate-600 hover:text-slate-900 hover:bg-slate-100"
                    }`}
                  >
                    <MessageSquareQuote className="w-4 h-4" />
                    {customNote.trim() ? "Edit note" : "Add a note"}
                  </Button>
                </div>
              </div>

              <p className="mt-2.5 xl:ml-59 text-[12.5px] text-slate-500">
                <span className="text-slate-700">{selectedTemplateInfo.subject}</span>
                <span className="text-slate-400"> — {selectedTemplateInfo.description}</span>
              </p>

              {showNoteInput && (
                <div className="mt-3 pt-3 border-t border-slate-100 animate-fade-up">
                  <Label htmlFor="custom-note" className="block text-[12.5px] font-medium text-slate-700 mb-1.5">
                    Note from accounts <span className="font-normal text-slate-400">· added to the email body</span>
                  </Label>
                  <div className="flex items-center gap-2">
                    <Input
                      id="custom-note"
                      type="text"
                      value={customNote}
                      onChange={(e) => setCustomNote(e.target.value)}
                      placeholder="e.g. Please arrange payment before Thursday to avoid holds on upcoming gas deliveries."
                      className="flex-1 h-auto text-[13px] px-3 py-2 rounded-lg bg-slate-50 border-slate-200 shadow-none placeholder:text-slate-400 focus-visible:bg-white"
                    />
                    {customNote.trim() && (
                      <Button type="button" onClick={() => setCustomNote("")} variant="ghost" size="sm">
                        Clear
                      </Button>
                    )}
                  </div>
                </div>
              )}
            </section>

            <CustomerTable
              customers={allCustomers}
              isLoading={isLoading}
              selectedIds={selectedIds}
              periodLabel={auditData?.period_label}
              onToggleCustomer={handleToggleCustomer}
              onSetSelection={handleSetSelection}
              onSelectAllFiltered={handleSelectAllFiltered}
              onClearSelection={handleClearSelection}
              onViewInvoices={(id) => setInvoicesCustomerId(id)}
              onViewMonthly={(id) => {
                setMonthlyCustomerId(id);
                setActiveTab("monthly");
              }}
              onPreviewEmail={(id) => setPreviewCustomerId(id)}
            />
          </div>
        )}

        {/* TAB 2: MONTHLY BREAKDOWN */}
        {activeTab === "monthly" && (
          <div className="animate-fade-up">
            <MonthlyBreakdownPanel
              customers={allCustomers}
              selectedCustomerId={monthlyCustomerId}
              onSelectCustomer={setMonthlyCustomerId}
              onSelectForSOA={handleSelectForSOA}
              onError={(msg) => addToast(msg, "error")}
            />
          </div>
        )}

        {/* TAB 3: DELIVERY AUDIT */}
        {activeTab === "audit" && (
          <div className="space-y-6 animate-fade-up">
            {/* Verdict */}
            <div
              className={`rounded-xl p-4 flex flex-col md:flex-row md:items-center justify-between gap-4 ring-1 ring-inset ${
                auditData?.all_emails_sent ? "bg-emerald-50/70 ring-emerald-600/15" : "bg-amber-50/70 ring-amber-600/20"
              }`}
            >
              <div className="flex items-start gap-3">
                <div
                  className={`w-9 h-9 rounded-lg flex items-center justify-center flex-shrink-0 ${
                    auditData?.all_emails_sent ? "bg-emerald-100 text-emerald-700" : "bg-amber-100 text-amber-700"
                  }`}
                >
                  {auditData?.all_emails_sent ? <CheckCircle2 className="w-5 h-5" /> : <AlertTriangle className="w-5 h-5" />}
                </div>
                <div>
                  <h2
                    className={`text-[14px] font-semibold tracking-tight ${
                      auditData?.all_emails_sent ? "text-emerald-900" : "text-amber-900"
                    }`}
                  >
                    {auditData?.all_emails_sent ? "Every statement has been sent" : "Some statements still need to go out"}
                  </h2>
                  <p className={`mt-0.5 text-[13px] ${auditData?.all_emails_sent ? "text-emerald-800/80" : "text-amber-800/80"}`}>
                    {auditData?.status_verdict || "Checking Odoo chatter and the mail queue…"}
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2 flex-shrink-0">
                <Button type="button" onClick={handleFlushQueue} disabled={isFlushing} variant="outline">
                  {isFlushing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
                  Flush outgoing queue
                </Button>
                <Button type="button" onClick={handleRetryFailed} disabled={isRetrying} variant="outline">
                  {isRetrying ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RotateCcw className="w-3.5 h-3.5" />}
                  Retry failed
                </Button>
              </div>
            </div>

            {/* Cycle Status Filter Chips */}
            <ToggleGroup
              type="single"
              value={auditFilter}
              onValueChange={(v) => v && setAuditFilter(v as typeof auditFilter)}
              aria-label="Filter by delivery status"
              className="flex-wrap justify-start gap-2 pt-1 pb-1"
            >
              <ToggleGroupItem
                value="all"
                className="h-auto min-w-0 flex-none inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg! text-xs font-semibold transition-all bg-white text-slate-600 hover:bg-slate-100 ring-1 ring-slate-200 data-[state=on]:bg-slate-900 data-[state=on]:text-white data-[state=on]:shadow-xs"
              >
                All Companies
                <span className={`px-1.5 py-0.2 rounded-full text-[11px] font-mono ${auditFilter === "all" ? "bg-slate-800 text-slate-200" : "bg-slate-100 text-slate-600"}`}>
                  {(auditData?.delivered_customers?.length || 0) + (auditData?.not_sent_customers?.length || 0) + (auditData?.failed_customers?.length || 0) + (auditData?.current_customers?.length || 0)}
                </span>
              </ToggleGroupItem>

              <ToggleGroupItem
                value="failed"
                className="h-auto min-w-0 flex-none inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg! text-xs font-semibold transition-all bg-white text-slate-700 hover:bg-rose-50/60 ring-1 ring-slate-200 data-[state=on]:bg-rose-700 data-[state=on]:text-white data-[state=on]:shadow-xs"
              >
                <span className="w-2 h-2 rounded-full bg-rose-500 shrink-0" />
                Email failed
                <span className={`px-1.5 py-0.2 rounded-full text-[11px] font-mono ${
                  auditFilter === "failed"
                    ? "bg-rose-800 text-white"
                    : (auditData?.failed_customers?.length || 0) > 0
                    ? "bg-rose-100 text-rose-800 font-bold"
                    : "bg-slate-100 text-slate-500"
                }`}>
                  {auditData?.failed_customers?.length || 0}
                </span>
              </ToggleGroupItem>

              <ToggleGroupItem
                value="unsent"
                className="h-auto min-w-0 flex-none inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg! text-xs font-semibold transition-all bg-white text-slate-700 hover:bg-amber-50/60 ring-1 ring-slate-200 data-[state=on]:bg-amber-600 data-[state=on]:text-white data-[state=on]:shadow-xs"
              >
                <span className="w-2 h-2 rounded-full bg-amber-500 shrink-0" />
                Unsent (&gt;30d)
                <span className={`px-1.5 py-0.2 rounded-full text-[11px] font-mono ${auditFilter === "unsent" ? "bg-amber-700 text-white" : "bg-amber-100 text-amber-800"}`}>
                  {auditData?.not_sent_customers?.length || 0}
                </span>
              </ToggleGroupItem>

              <ToggleGroupItem
                value="delivered"
                className="h-auto min-w-0 flex-none inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg! text-xs font-semibold transition-all bg-white text-slate-700 hover:bg-emerald-50/60 ring-1 ring-slate-200 data-[state=on]:bg-emerald-700 data-[state=on]:text-white data-[state=on]:shadow-xs"
              >
                <span className="w-2 h-2 rounded-full bg-emerald-500 shrink-0" />
                Delivered
                <span className={`px-1.5 py-0.2 rounded-full text-[11px] font-mono ${auditFilter === "delivered" ? "bg-emerald-800 text-white" : "bg-emerald-100 text-emerald-800"}`}>
                  {auditData?.delivered_customers?.length || 0}
                </span>
              </ToggleGroupItem>

              <ToggleGroupItem
                value="current"
                className="h-auto min-w-0 flex-none inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg! text-xs font-semibold transition-all bg-white text-slate-700 hover:bg-slate-100 ring-1 ring-slate-200 data-[state=on]:bg-slate-700 data-[state=on]:text-white data-[state=on]:shadow-xs"
              >
                <span className="w-2 h-2 rounded-full bg-slate-400 shrink-0" />
                Within terms (&lt;30d)
                <span className={`px-1.5 py-0.2 rounded-full text-[11px] font-mono ${auditFilter === "current" ? "bg-slate-800 text-white" : "bg-slate-100 text-slate-600"}`}>
                  {auditData?.current_customers?.length || 0}
                </span>
              </ToggleGroupItem>
            </ToggleGroup>

            {/* SECTION 1: FAILED EMAILS LIST */}
            {(auditFilter === "all" || auditFilter === "failed") && (
              <section className="space-y-3">
                <AuditHeading
                  dot="bg-rose-500"
                  title="Email delivery failed"
                  count={auditData?.failed_customers?.length || 0}
                  note="Bounced, SMTP exceptions, or rejected recipients"
                />

                {(auditData?.failed_customers || []).length === 0 ? (
                  <div className="p-4 rounded-xl bg-white border border-slate-200/90 shadow-xs flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                    <div className="flex items-start sm:items-center gap-3">
                      <div className="w-8 h-8 rounded-lg bg-emerald-50 border border-emerald-200/60 text-emerald-600 flex items-center justify-center shrink-0">
                        <CheckCircle2 className="w-4 h-4" />
                      </div>
                      <div>
                        <p className="text-xs font-semibold text-slate-900">0 Email Delivery Failures</p>
                        <p className="text-[12px] text-slate-500">
                          All statements dispatched in this billing cycle reached customer mailboxes without bounces or SMTP errors.
                        </p>
                      </div>
                    </div>
                    <Button
                      type="button"
                      onClick={handleRetryFailed}
                      disabled={isRetrying}
                      variant="outline" className="text-xs py-1.5 shrink-0 self-start sm:self-center"
                    >
                      {isRetrying ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RotateCcw className="w-3.5 h-3.5" />}
                      Check & retry failed in queue
                    </Button>
                  </div>
                ) : (
                  <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4 gap-3">
                    {(auditData?.failed_customers || []).map((c) => {
                      const emails = parseEmailList(c.email);
                      const isRetryingThis = retryingId === c.outstanding_id;
                      return (
                        <article
                          key={c.outstanding_id}
                          className="bg-white rounded-xl border border-rose-300 shadow-sm p-4 flex flex-col ring-1 ring-rose-500/10"
                        >
                          <AuditCardHeader
                            name={c.customer_name}
                            meta={`#${c.outstanding_id} · partner ${c.partner_id}`}
                          />
                          <div className="mt-3 text-[16px] font-semibold tracking-tight text-slate-900 tabular">
                            <span className="text-[11px] font-medium text-slate-400 mr-1">AED</span>
                            {formatAmount(c.outstanding_balance)}
                            <span className="ml-1.5 text-[12px] font-normal text-rose-600 font-medium">delivery failed</span>
                          </div>

                          <div className="mt-3 flex-1 space-y-2.5">
                            {emails.length === 0 ? (
                              <p className="flex items-center gap-1.5 rounded-lg bg-rose-50/70 px-2.5 py-2 text-[12px] text-rose-700">
                                <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                                No email address in Odoo
                              </p>
                            ) : (
                              <EmailList emails={emails} />
                            )}

                            {/* Failure reason card */}
                            <div className="p-2.5 rounded-lg bg-rose-50 border border-rose-200/80 text-[11.5px] text-rose-800 space-y-1">
                              <div className="flex items-center gap-1.5 font-semibold text-rose-900">
                                <AlertTriangle className="w-3.5 h-3.5 text-rose-600 shrink-0" />
                                Failure Reason
                              </div>
                              <p className="text-[11px] leading-relaxed break-words font-mono text-rose-700">
                                {c.failure_reason || c.error_reason || c.reason || "SMTP transmission error or rejected by server"}
                              </p>
                            </div>
                          </div>

                          <div className="mt-4 pt-3 border-t border-slate-100 flex flex-col gap-2">
                            <Button
                              type="button"
                              onClick={() => handleRetrySingle(c.outstanding_id)}
                              disabled={isRetryingThis || emails.length === 0}
                              className="w-full text-xs py-1.5 justify-center"
                            >
                              {isRetryingThis ? (
                                <>
                                  <Loader2 className="w-3.5 h-3.5 animate-spin" /> Retrying…
                                </>
                              ) : (
                                <>
                                  <RotateCcw className="w-3.5 h-3.5" /> Retry sending now
                                </>
                              )}
                            </Button>
                            <div className="flex items-center justify-between">
                              <Button
                                type="button"
                                onClick={() => setInvoicesCustomerId(c.outstanding_id)}
                                variant="ghost" size="sm"
                              >
                                Invoices
                              </Button>
                              <Button
                                type="button"
                                onClick={() => handleSelectForSOA(c.outstanding_id)}
                                variant="ghost" size="sm"
                              >
                                Select for dispatch
                              </Button>
                            </div>
                          </div>
                        </article>
                      );
                    })}
                  </div>
                )}
              </section>
            )}

            {/* SECTION 2: UNSENT (>30d overdue) */}
            {(auditFilter === "all" || auditFilter === "unsent") && (auditData?.not_sent_customers || []).length > 0 && (
              <section className="space-y-3">
                <AuditHeading
                  dot="bg-amber-500"
                  title="Not sent yet (>30d overdue)"
                  count={auditData?.not_sent_customers?.length || 0}
                  note="Overdue invoices requiring statement dispatch"
                />
                <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4 gap-3">
                  {(auditData?.not_sent_customers || []).map((c) => {
                    const emails = parseEmailList(c.email);
                    const isRetryingThis = retryingId === c.outstanding_id;
                    return (
                      <article
                        key={c.outstanding_id}
                        className="bg-white rounded-xl ring-1 ring-slate-200/90 shadow-[0_1px_2px_rgb(15_23_42/0.04)] p-4 flex flex-col"
                      >
                        <AuditCardHeader name={c.customer_name} meta={`#${c.outstanding_id}`} />
                        <div className="mt-3 text-[16px] font-semibold tracking-tight text-slate-900 tabular">
                          <span className="text-[11px] font-medium text-slate-400 mr-1">AED</span>
                          {formatAmount(c.outstanding_balance)}
                          <span className="ml-1.5 text-[12px] font-normal text-slate-500">balance due</span>
                        </div>
                        <div className="mt-3 flex-1">
                          {emails.length === 0 ? (
                            <p className="flex items-center gap-1.5 rounded-lg bg-rose-50/70 px-2.5 py-2 text-[12px] text-rose-700">
                              <AlertCircle className="w-3.5 h-3.5 flex-shrink-0" />
                              No email in Odoo
                            </p>
                          ) : (
                            <EmailList emails={emails} />
                          )}
                        </div>
                        <div className="mt-4 pt-3 border-t border-slate-100 flex flex-col gap-2">
                          <Button
                            type="button"
                            onClick={() => handleRetrySingle(c.outstanding_id)}
                            disabled={isRetryingThis || emails.length === 0}
                            variant="outline" className="w-full text-xs justify-center"
                          >
                            {isRetryingThis ? (
                              <>
                                <Loader2 className="w-3.5 h-3.5 animate-spin" /> Dispatching…
                              </>
                            ) : (
                              <>
                                <Send className="w-3.5 h-3.5" /> Send statement now
                              </>
                            )}
                          </Button>
                          <div className="flex items-center justify-between">
                            <Button
                              type="button"
                              onClick={() => setInvoicesCustomerId(c.outstanding_id)}
                              variant="ghost" size="sm"
                            >
                              Invoices
                            </Button>
                            <Button
                              type="button"
                              onClick={() => handleSelectForSOA(c.outstanding_id)}
                              variant="ghost" size="sm"
                            >
                              Select for dispatch
                            </Button>
                          </div>
                        </div>
                      </article>
                    );
                  })}
                </div>
              </section>
            )}

            {/* SECTION 3: WITHIN TERMS (<30d) */}
            {(auditFilter === "all" || auditFilter === "current") && (auditData?.current_customers || []).length > 0 && (
              <section className="space-y-3">
                <AuditHeading
                  dot="bg-slate-400"
                  title="Within credit terms (<30d)"
                  count={auditData?.current_customers?.length || 0}
                  note="Recent invoices within standard payment terms"
                />
                <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4 gap-3">
                  {(auditData?.current_customers || []).map((c) => {
                    const emails = parseEmailList(c.email);
                    return (
                      <article
                        key={c.outstanding_id}
                        className="bg-white rounded-xl ring-1 ring-slate-200/90 shadow-[0_1px_2px_rgb(15_23_42/0.04)] p-4 flex flex-col"
                      >
                        <AuditCardHeader
                          name={c.customer_name}
                          meta={`#${c.outstanding_id} · partner ${c.partner_id}`}
                        />
                        <div className="mt-3 text-[16px] font-semibold tracking-tight text-slate-900 tabular">
                          <span className="text-[11px] font-medium text-slate-400 mr-1">AED</span>
                          {formatAmount(c.outstanding_balance)}
                          <span className="ml-1.5 text-[12px] font-normal text-slate-500">within terms</span>
                        </div>
                        <div className="mt-3 flex-1">
                          <EmailList emails={emails} />
                        </div>
                        <div className="mt-3 -mx-1.5 -mb-1.5 pt-2 border-t border-slate-100 flex items-center justify-between">
                          <Button type="button" onClick={() => setInvoicesCustomerId(c.outstanding_id)} variant="ghost" size="sm">
                            Invoices
                          </Button>
                          <Button type="button" onClick={() => handleSelectForSOA(c.outstanding_id)} variant="ghost" size="sm">
                            Select for dispatch
                          </Button>
                        </div>
                      </article>
                    );
                  })}
                </div>
              </section>
            )}

            {/* SECTION 4: DELIVERED */}
            {(auditFilter === "all" || auditFilter === "delivered") && (
              <section className="space-y-3">
                <AuditHeading
                  dot="bg-emerald-500"
                  title="Delivered"
                  count={auditData?.delivered_customers?.length || 0}
                  note="Verified in Odoo chatter"
                />
                {(auditData?.delivered_customers || []).length === 0 ? (
                  <div className="py-12 flex flex-col items-center text-center bg-white rounded-xl ring-1 ring-slate-200/80">
                    <div className="w-10 h-10 rounded-xl bg-slate-100 text-slate-400 flex items-center justify-center">
                      <LayoutGrid className="w-5 h-5" />
                    </div>
                    <p className="mt-3 text-[14px] font-medium text-slate-800">
                      {isLoading ? "Loading delivery records…" : "Nothing delivered in this cycle yet"}
                    </p>
                    {!isLoading && (
                      <p className="mt-1 text-[13px] text-slate-500">
                        Statements show up here once Odoo logs them in the customer&apos;s chatter.
                      </p>
                    )}
                  </div>
                ) : (
                  <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4 gap-3">
                    {(auditData?.delivered_customers || []).map((c) => {
                      const emails = parseEmailList(c.email);
                      return (
                        <article
                          key={c.outstanding_id}
                          className="bg-white rounded-xl ring-1 ring-slate-200/90 shadow-[0_1px_2px_rgb(15_23_42/0.04)] p-4 flex flex-col"
                        >
                          <AuditCardHeader
                            name={c.customer_name}
                            meta={`#${c.outstanding_id} · partner ${c.partner_id}`}
                            sent={c.last_message_date ? c.last_message_date.split(" ")[0] : "Verified"}
                          />
                          <div className="mt-3 text-[16px] font-semibold tracking-tight text-slate-900 tabular">
                            <span className="text-[11px] font-medium text-slate-400 mr-1">AED</span>
                            {formatAmount(c.outstanding_balance)}
                          </div>
                          <div className="mt-3 flex-1">
                            <EmailList emails={emails} />
                          </div>
                          <div className="mt-3 -mx-1.5 -mb-1.5 pt-2 border-t border-slate-100 flex items-center justify-between">
                            <Button type="button" onClick={() => setInvoicesCustomerId(c.outstanding_id)} variant="ghost" size="sm">
                              Invoices
                            </Button>
                            <Button type="button" onClick={() => setPreviewCustomerId(c.outstanding_id)} variant="ghost" size="sm">
                              Preview email
                            </Button>
                          </div>
                        </article>
                      );
                    })}
                  </div>
                )}
              </section>
            )}
          </div>
        )}

        {/* TAB 4: UNMAPPED PAYMENTS */}
        {activeTab === "unmapped_payments" && (
          <div className="animate-fade-up">
            <UnmappedPaymentsView key={dataVersion} onToast={addToast} />
          </div>
        )}

        {/* BANK & CASH: balances and the ledger of money in and out */}
        {activeTab === "bank_cash" && (
          <div className="animate-fade-up">
            <BankCashView key={dataVersion} onToast={addToast} />
          </div>
        )}

        {/* TAB 5: PRICE LISTS */}
        {activeTab === "pricelists" && (
          <div className="animate-fade-up">
            <PriceListsView key={dataVersion} onToast={addToast} />
          </div>
        )}

        {/* CUSTOMERS: company contacts and the client export */}
        {activeTab === "customers" && (
          <div className="animate-fade-up">
            <CustomersView key={dataVersion} onError={(m) => addToast(m, "error")} onNotify={(m) => addToast(m, "success")} />
          </div>
        )}

        {/* TAB 6: COMPANY PROFILE */}
        {activeTab === "company" && (
          <div className="animate-fade-up">
            <CompanyView key={dataVersion} onToast={addToast} />
          </div>
        )}

        {/* SUMMARY: company-wide sales & purchase totals */}
        {activeTab === "summary" && (
          <div className="animate-fade-up">
            <SummaryView key={dataVersion} onToast={addToast} />
          </div>
        )}

        {/* LOGS: activity and errors, with the reason each failure gave */}
        {activeTab === "logs" && (
          <div className="animate-fade-up">
            <LogsView key={dataVersion} />
          </div>
        )}

        {/* TAB 7: PRODUCT REPORT */}
        {activeTab === "product_report" && (
          <div className="animate-fade-up">
            <ProductReportView key={dataVersion} onToast={addToast} />
          </div>
        )}
      </main>

      {/* Floating dispatch bar */}
      {showDispatchBar && (
        <div className="fixed inset-x-0 bottom-4 z-40 px-4 pointer-events-none">
          <div
            role="region"
            aria-label="Dispatch selected statements"
            className="pointer-events-auto mx-auto max-w-3xl flex flex-col sm:flex-row sm:items-center gap-3 rounded-2xl bg-slate-900 text-white pl-5 pr-2.5 py-2.5 shadow-[0_20px_48px_-12px_rgb(15_23_42/0.55)] ring-1 ring-white/10 animate-pop-in"
          >
            <div className="flex-1 min-w-0">
              <div className="text-[14px] font-medium">
                {isSending && sendingProgress ? (
                  <>
                    Sending <span className="tabular">{sendingProgress.current}</span> of{" "}
                    <span className="tabular">{sendingProgress.total}</span>…
                  </>
                ) : (
                  <>
                    <span className="tabular">{selectedIds.size}</span> selected
                    <span className="text-white/50"> · </span>
                    <span className="tabular text-white/80">AED {formatAmount(selectedTotal)}</span>
                  </>
                )}
              </div>
              {isSending && sendingProgress ? (
                <div className="mt-1.5 h-1 rounded-full bg-white/10 overflow-hidden">
                  <div
                    className="h-full bg-teal-400 transition-[width] duration-300"
                    style={{ width: `${(sendingProgress.current / sendingProgress.total) * 100}%` }}
                  />
                </div>
              ) : (
                <div className="mt-0.5 flex items-center gap-1.5 text-[12.5px] text-white/60 truncate">
                  <span className={`w-1.5 h-1.5 rounded-full flex-shrink-0 ${TEMPLATE_SEVERITY[selectedTemplate]}`} />
                  <span className="truncate">
                    {selectedTemplateInfo.name}
                    {customNote.trim() ? " · with note" : ""}
                  </span>
                </div>
              )}
            </div>

            <div className="flex items-center gap-1.5">
              {!isSending && (
                <Button
                  type="button"
                  variant="ghost"
                  onClick={handleClearSelection}
                  className="text-white/70 hover:text-white hover:bg-white/10"
                >
                  <X className="w-3.5 h-3.5" />
                  Clear
                </Button>
              )}
              <Button
                type="button"
                onClick={handleSendSelected}
                disabled={selectedIds.size === 0 || isSending}
                className="gap-2 px-4 bg-teal-500 hover:bg-teal-400 disabled:opacity-60 text-slate-950 font-semibold shadow-none focus-visible:ring-teal-300"
              >
                {isSending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
                {isSending ? "Sending" : "Send statements"}
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Send confirmation */}
      <Dialog
        open={confirmOpen}
        onClose={() => setConfirmOpen(false)}
        size="max-w-md"
        icon={<Mail className="w-[18px] h-[18px]" />}
        title={`Send ${selectedIds.size} statement${selectedIds.size === 1 ? "" : "s"}?`}
        description="Each company gets the email with the official statement PDF attached, and it is logged in Odoo."
        footer={
          <>
            <Button type="button" onClick={() => setConfirmOpen(false)} variant="outline">
              Cancel
            </Button>
            <Button type="button" onClick={confirmAndSend}  autoFocus>
              <Send className="w-3.5 h-3.5" />
              Send now
            </Button>
          </>
        }
      >
        <dl className="px-6 py-4 text-[13px] space-y-2">
          <div className="flex justify-between gap-4">
            <dt className="text-slate-500">Template</dt>
            <dd className="flex items-center gap-1.5 font-medium text-slate-900 text-right">
              <span className={`w-2 h-2 rounded-full ${TEMPLATE_SEVERITY[selectedTemplate]}`} />
              {selectedTemplateInfo.name}
              <span className="text-[11.5px] font-normal text-slate-500">
                {(() => {
                  const mapped = soaSettings?.level_templates[selectedTemplate] ?? soaSettings?.template;
                  return mapped ? `Odoo template #${mapped.id}` : "Unify Ops wording";
                })()}
              </span>
            </dd>
          </div>
          <div className="flex justify-between gap-4">
            <dt className="text-slate-500">Companies</dt>
            <dd className="font-medium text-slate-900 tabular">{selectedIds.size}</dd>
          </div>
          <div className="flex justify-between gap-4">
            <dt className="text-slate-500">Combined balance</dt>
            <dd className="font-medium text-slate-900 tabular">AED {formatAmount(selectedTotal)}</dd>
          </div>
          {customNote.trim() && (
            <div className="pt-2 border-t border-slate-100">
              <dt className="text-slate-500">Note</dt>
              <dd className="mt-0.5 text-slate-700">{customNote.trim()}</dd>
            </div>
          )}
        </dl>
      </Dialog>

      <InvoicesModal
        outstandingId={invoicesCustomerId}
        partnerId={allCustomers.find((c) => c.outstanding_id === invoicesCustomerId)?.partner_id}
        onClose={() => setInvoicesCustomerId(null)}
        onError={(msg) => addToast(msg, "error")}
        onOpenPricelist={() => {
          setInvoicesCustomerId(null);
          setActiveTab("pricelists");
        }}
      />

      <PartnerTypeMappingDialog open={showTypeMapping} onClose={() => setShowTypeMapping(false)} onSaved={() => loadData(true)} />

      <SoaEmailSettingsDialog open={showSoaSettings} onClose={() => setShowSoaSettings(false)} onSaved={setSoaSettings} />

      <EmailPreviewModal
        onSettingsSaved={setSoaSettings}
        key={previewCustomer?.outstanding_id ?? "none"}
        customer={previewCustomer}
        template={selectedTemplate}
        customNote={customNote}
        onClose={() => setPreviewCustomerId(null)}
        onSend={async (outstandingId, toEmails, ccEmails) => {
          await sendCustomizedStatement({
            outstanding_id: outstandingId,
            reminder_level: selectedTemplate,
            custom_note: customNote.trim() || null,
            // Empty means "use the template's own recipients" when the settings say so.
            to_emails: toEmails.length ? toEmails : null,
            cc_emails: toEmails.length || ccEmails.length ? ccEmails : null,
            force_send: true,
          });
          addToast("Statement dispatched successfully to customer!", "success");
          setPreviewCustomerId(null);
          await loadData();
        }}
        onSaveToOdoo={async (outstandingId, toEmails, ccEmails) => {
          await updateCustomerEmails(outstandingId, toEmails, ccEmails);
          addToast("Recipient order and roles saved to Odoo!", "success");
          await loadData();
        }}
      />

      <DataSourcesDialog />
    </div>
    </SetupGate>
    </DataSourcesProvider>
  );
}

function AuditHeading({ dot, title, count, note }: { dot: string; title: string; count: number; note?: string }) {
  return (
    <div className="flex items-center justify-between gap-3 px-1">
      <h3 className="flex items-center gap-2 text-[14px] font-semibold tracking-tight text-slate-900">
        <span className={`w-2 h-2 rounded-full ${dot}`} />
        {title}
        <span className="font-normal text-slate-400 tabular">{count}</span>
      </h3>
      {note && <span className="text-[12.5px] text-slate-500">{note}</span>}
    </div>
  );
}

function AuditCardHeader({ name, meta, sent }: { name: string; meta: string; sent?: string }) {
  return (
    <div className="flex items-start justify-between gap-3">
      <div className="min-w-0">
        <h4 className="text-[14px] font-semibold leading-snug tracking-tight text-slate-900 line-clamp-2">{name}</h4>
        <p className="mt-0.5 text-[11.5px] text-slate-400 font-mono">{meta}</p>
      </div>
      {sent && (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-medium bg-emerald-50 text-emerald-700 ring-1 ring-inset ring-emerald-600/15 whitespace-nowrap tabular">
          <CheckCircle2 className="w-3 h-3" />
          {sent}
        </span>
      )}
    </div>
  );
}

function EmailList({ emails }: { emails: string[] }) {
  return (
    <div>
      <div className="flex items-center gap-1.5 mb-1 text-[12px] font-medium text-slate-600">
        <Mail className="w-3.5 h-3.5 text-slate-400" />
        Recipients <span className="text-slate-400 tabular">{emails.length}</span>
      </div>
      <ul className="scroll-quiet max-h-28 overflow-y-auto space-y-0.5 font-mono text-[11.5px] text-slate-700">
        {emails.map((em, idx) => (
          <li key={idx} className="break-all leading-relaxed">
            {em}
            <span className="text-teal-600">;</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

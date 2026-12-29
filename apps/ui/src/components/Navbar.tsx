"use client";

import React, { useState, useEffect } from "react";
import { RefreshCw, Send, RotateCcw, Database, LogOut } from "lucide-react";
import { ThemeToggle } from "@/components/ThemeToggle";
import { fetchFetchAllStatus, fetchSourceCompany, type LastRefresh } from "@/lib/api";
import { useDataSources } from "@/lib/data-sources";
import { SetupUserPublic } from "@/types/setup";
import { SourceCompany } from "@/types/data-sources";
import { Button } from "@/components/ui/button";
import { KINDS } from "./DataSourcesDialog";

interface NavbarProps {
  onRefresh: () => void;
  onFlushQueue: () => void;
  onRetryFailed: () => void;
  signedInUser?: SetupUserPublic | null;
  onSignOut?: () => void;
  isLoading: boolean;
  isFlushing: boolean;
  isRetrying: boolean;
  failedCount?: number;
  /** Shown on the Refresh button while every tab's data is being fetched, e.g. "Fetching 7 of 23…". */
  refreshLabel?: string | null;
  /** Goes up each time a fetch-everything run finishes, so the "last refreshed" time is read again. */
  refreshVersion?: number;
}

/** "just now", "12 min ago", "today, 10:42", "yesterday, 08:00", "27 Dec, 08:00". */
export function formatLastRefresh(iso: string, now: number): string {
  const t = new Date(iso);
  const mins = Math.floor((now - t.getTime()) / 60_000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins} min ago`;
  const time = t.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
  const day = new Date(now);
  day.setHours(0, 0, 0, 0);
  const dayOf = new Date(t);
  dayOf.setHours(0, 0, 0, 0);
  const days = Math.round((day.getTime() - dayOf.getTime()) / 86_400_000);
  if (days === 0) return `today, ${time}`;
  if (days === 1) return `yesterday, ${time}`;
  const date = t.toLocaleDateString(undefined, { day: "numeric", month: "short", ...(t.getFullYear() !== day.getFullYear() ? { year: "numeric" } : {}) });
  return `${date}, ${time}`;
}

function lastRefreshTitle(last: LastRefresh): string {
  const how = last.source === "manual" ? "Refresh all data" : "the daily auto-fetch";
  const when = new Date(last.finished_at).toLocaleString(undefined, { dateStyle: "full", timeStyle: "short" });
  const items = `${last.ok} item${last.ok === 1 ? "" : "s"} fetched`;
  return `Last fetched ${when} by ${how}: ${items}${last.failed ? `, ${last.failed} couldn't be fetched (those pages show their previous copy)` : ""}.`;
}

export function Navbar({
  onRefresh,
  onFlushQueue,
  onRetryFailed,
  signedInUser,
  onSignOut,
  isLoading,
  isFlushing,
  isRetrying,
  failedCount = 0,
  refreshLabel = null,
  refreshVersion = 0,
}: NavbarProps) {
  const { active, sources, loaded, openDialog } = useDataSources();
  // The company the connected Odoo account belongs to (its name and logo from Odoo).
  const [company, setCompany] = useState<SourceCompany | null>(null);
  const activeId = active?.kind === "odoo" ? active.id : null;

  useEffect(() => {
    if (!activeId) return;
    let ignore = false;
    fetchSourceCompany(activeId)
      .then((r) => !ignore && setCompany(r.company))
      .catch(() => !ignore && setCompany(null));
    return () => {
      ignore = true;
    };
  }, [activeId]);
  const shownCompany = activeId ? company : null;

  // When every tab's data was last fetched for this source; read again after each run.
  const [last, setLast] = useState<{ sourceId: string; value: LastRefresh | null } | null>(null);
  useEffect(() => {
    if (!activeId) return;
    let ignore = false;
    fetchFetchAllStatus()
      .then((st) => !ignore && setLast({ sourceId: activeId, value: st.last ?? null }))
      .catch(() => undefined);
    return () => {
      ignore = true;
    };
  }, [activeId, refreshVersion]);
  const shownLast = activeId && last?.sourceId === activeId ? last : null;
  // Keeps "12 min ago" current.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);

  return (
    <header className="sticky top-0 z-30 bg-white/85 backdrop-blur-md border-b border-slate-200/80">
      <div className="mx-auto max-w-[1600px] px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between gap-4">
        {/* Brand: Platform Logo + Live Odoo Company Logo */}
        <div className="flex items-center gap-3.5 min-w-0">
          <div className="flex items-center gap-2.5 flex-shrink-0">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src="/logo.svg"
              alt="Unify Ops"
              className="h-8 w-8 object-contain rounded-lg flex-shrink-0"
            />
            <div className="min-w-0">
              <div className="text-[14px] font-semibold tracking-tight text-slate-900 leading-tight">
                Unify Ops
              </div>
              <Button
                type="button"
                variant="link"
                size="xs"
                onClick={() => openDialog()}
                className="h-auto p-0 has-[>svg]:px-0 gap-1.5 text-[11.5px] font-normal leading-tight mt-0.5 text-slate-500 hover:text-slate-800 hover:no-underline active:translate-y-0"
                title={active ? `Reading from ${active.label}` : "Connect a data source"}
              >
                {!loaded ? (
                  <>
                    <span className="w-1.5 h-1.5 rounded-full bg-slate-300 animate-pulse" />
                    <span>Checking sources…</span>
                  </>
                ) : active ? (
                  <>
                    <span>{KINDS[active.kind].name} connected</span>
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" aria-hidden />
                  </>
                ) : (
                  <span className="flex items-center gap-1.5 text-amber-700">
                    <span className="w-1.5 h-1.5 rounded-full bg-amber-500" />
                    {sources.length ? "No source in use" : "No data source yet"}
                  </span>
                )}
              </Button>
            </div>
          </div>

          {shownCompany && (
            <>
              <div className="hidden sm:block h-7 w-px bg-slate-200" />
              <div className="hidden sm:flex items-center gap-2.5 min-w-0" title={`Signed in to Odoo as ${shownCompany.name}`}>
                {shownCompany.logo_data_url ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={shownCompany.logo_data_url}
                    alt={shownCompany.name}
                    className="h-9 max-w-[150px] w-auto object-contain flex-shrink-0"
                  />
                ) : null}
                <span className="hidden lg:block min-w-0 text-[12.5px] font-medium text-slate-700 truncate max-w-[200px]">
                  {shownCompany.name}
                </span>
              </div>
            </>
          )}
        </div>

        {/* Actions */}
        <nav className="flex items-center gap-1.5" aria-label="Global actions">
          {failedCount > 0 && (
            <Button
              type="button"
              variant="outline"
              onClick={onRetryFailed}
              disabled={isRetrying}
              className="border-0 text-rose-700 bg-rose-50 hover:bg-rose-100 hover:text-rose-800 ring-1 ring-inset ring-rose-600/15"
              title="Re-queue failed emails in Odoo"
            >
              <RotateCcw className={`w-3.5 h-3.5 ${isRetrying ? "animate-spin" : ""}`} />
              <span>
                Retry <span className="tabular">{failedCount}</span> failed
              </span>
            </Button>
          )}

          <Button
            type="button"
            variant="ghost"
            onClick={onFlushQueue}
            disabled={isFlushing}
            title="Force Odoo to send all queued outgoing emails now"
          >
            <Send className={`w-3.5 h-3.5 ${isFlushing ? "animate-pulse" : ""}`} />
            <span className="hidden md:inline">{isFlushing ? "Flushing…" : "Flush queue"}</span>
          </Button>

          <Button
            type="button"
            variant="ghost"
            onClick={() => openDialog()}
            title={active ? `Pages read from ${active.label}. Add or switch data sources.` : "Connect Odoo, Zoho, BigQuery or Postgres"}
          >
            <Database className="w-3.5 h-3.5" />
            <span className="hidden md:inline max-w-[160px] truncate">
              {active ? active.label : sources.length ? "Data sources" : "Add a data source"}
            </span>
            {active && <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" aria-hidden />}
          </Button>

          {signedInUser && onSignOut && (
            <Button
              type="button"
              variant="ghost"
              onClick={onSignOut}
              title={`Signed in as ${signedInUser.display_name}`}
            >
              <LogOut className="w-3.5 h-3.5" />
              <span className="hidden lg:inline">Sign out</span>
            </Button>
          )}

          <ThemeToggle />

          <Button
            type="button"
            onClick={onRefresh}
            disabled={isLoading || !!refreshLabel}
            className="ml-1 h-auto min-h-9 py-1.5 disabled:opacity-80"
            title={`Fetch every tab's data from Odoo${shownLast ? `\n\n${shownLast.value ? lastRefreshTitle(shownLast.value) : "Not fetched yet."}` : ""}`}
          >
            <RefreshCw className={`w-3.5 h-3.5 shrink-0 ${isLoading || refreshLabel ? "animate-spin" : ""}`} />
            <span className="hidden sm:flex flex-col items-start text-left leading-tight">
              <span aria-live="polite">{refreshLabel ?? (isLoading ? "Refreshing…" : "Refresh all data")}</span>
              {shownLast && (
                <span className="text-[10.5px] font-normal opacity-80 whitespace-nowrap">
                  {shownLast.value ? (
                    <>
                      Last: {formatLastRefresh(shownLast.value.finished_at, now)}
                      {shownLast.value.failed ? (
                        <span className="text-[#fde68a]"> · {shownLast.value.failed} failed</span>
                      ) : null}
                    </>
                  ) : (
                    "Not refreshed yet"
                  )}
                </span>
              )}
            </span>
          </Button>
        </nav>
      </div>
    </header>
  );
}

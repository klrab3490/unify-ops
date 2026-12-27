"use client";

import React, { useEffect, useRef, useState } from "react";
import {
  ChevronLeft,
  ChevronRight,
  Loader2,
  Database,
  RefreshCw,
  ShoppingCart,
  TrendingUp,
  Scale,
  AlertCircle,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectSeparator, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Skeleton } from "@/components/ui/skeleton";
import type { ToastType } from "@/types/toast";
import { fetchSalesPurchaseSummary } from "@/lib/api";
import { useDataSources } from "@/lib/data-sources";
import { formatAmount } from "@/lib/format";
import { SalesPurchaseSummary, SummaryGranularity } from "@/types/data-sources";

interface SummaryViewProps {
  onToast: (message: string, type?: ToastType) => void;
}

const CURRENT_YEAR = new Date().getFullYear();
const CELL = "px-3 sm:px-5 py-2.5";
const SEGMENT =
  "h-auto px-3 py-1.5 rounded-md text-[13px] font-medium text-slate-600 hover:bg-transparent hover:text-slate-900 data-[state=on]:bg-white data-[state=on]:text-slate-900 data-[state=on]:shadow-[0_1px_2px_rgb(15_23_42/0.12)]";

/**
 * Company-wide sales and purchase totals from posted invoices and bills (untaxed,
 * net of credit notes), month by month for a year or year by year.
 */
export function SummaryView({ onToast }: SummaryViewProps) {
  const { sources, activeId, loaded, error: sourcesError, activate, openDialog } = useDataSources();
  const [granularity, setGranularity] = useState<SummaryGranularity>("month");
  const [year, setYear] = useState(CURRENT_YEAR);
  // Only used when the source's companies keep their books in different currencies.
  const [companyId, setCompanyId] = useState<number | null>(null);
  const [data, setData] = useState<SalesPurchaseSummary | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [refreshToken, setRefreshToken] = useState(0);
  const consumedRefresh = useRef(0);

  const usable = sources.filter((s) => s.capabilities?.summary);
  const source = usable.find((s) => s.id === activeId) ?? null;
  const sourceId = source?.id ?? null;

  useEffect(() => {
    if (!sourceId) return;
    let ignore = false;
    // Loading state is set here, just before the request, so a stale result is never shown as current.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setIsLoading(true);
    setError(null);
    // Only the Refresh button fetches live; everything else reads the stored copy.
    const refresh = refreshToken !== consumedRefresh.current;
    consumedRefresh.current = refreshToken;
    fetchSalesPurchaseSummary({ granularity, year, sourceId, refresh, companyId })
      .then((d) => !ignore && setData(d))
      .catch((err: unknown) => {
        if (ignore) return;
        const msg = err instanceof Error ? err.message : String(err);
        setError(msg);
        onToast(`Couldn't load the summary: ${msg}`, "error");
      })
      .finally(() => !ignore && setIsLoading(false));
    return () => {
      ignore = true;
    };
  }, [sourceId, granularity, year, refreshToken, companyId, onToast]);

  if (!loaded) {
    return (
      <div className="bg-white rounded-xl ring-1 ring-slate-200/80 p-12 flex items-center justify-center text-slate-500">
        <Loader2 className="w-5 h-5 animate-spin" />
      </div>
    );
  }

  if (!source) {
    const others = sources.length > 0;
    return (
      <div className="bg-white rounded-xl ring-1 ring-slate-200/80 p-12 text-center">
        <div className="mx-auto w-11 h-11 rounded-xl bg-teal-50 text-teal-700 flex items-center justify-center">
          <Database className="w-5 h-5" />
        </div>
        <h3 className="mt-4 text-[15px] font-semibold text-slate-900">
          {usable.length > 0 ? "Choose a source for the summary" : "Connect a source to see sales and purchases"}
        </h3>
        <p className="mt-1 text-[13px] text-slate-500 max-w-md mx-auto">
          {usable.length > 0
            ? "The source in use can't feed this page. Pick one of your Odoo sources."
            : others
            ? "The Summary page reads posted invoices and bills from Odoo. Add an Odoo source; your other sources stay connected."
            : "The Summary page reads posted invoices and bills from Odoo. Connect it with your Odoo URL, database, email and API key."}
        </p>
        {(sourcesError || error) && <p className="mt-3 text-[12.5px] text-rose-700">{sourcesError || error}</p>}
        <div className="mt-5 flex justify-center gap-2">
          {usable.map((s) => (
            <Button key={s.id} variant="outline" onClick={() => activate(s.id)}>
              Use {s.label}
            </Button>
          ))}
          <Button onClick={() => openDialog()}>
            <Database className="w-4 h-4" />
            {usable.length > 0 ? "Data sources" : "Add a source"}
          </Button>
        </div>
      </div>
    );
  }

  const currency = data?.currency ?? "";
  const totals = data?.totals;
  const periods = data?.periods ?? [];
  const max = Math.max(1, ...periods.flatMap((p) => [p.sales, p.purchase]));
  const showSkeleton = isLoading && !data;

  return (
    <div className="space-y-6">
      {/* Controls */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <ToggleGroup
            type="single"
            spacing={1}
            value={granularity}
            onValueChange={(v) => v && setGranularity(v as SummaryGranularity)}
            aria-label="Report by"
            className="p-0.5 rounded-lg bg-slate-200/60 gap-0"
          >
            {(
              [
                { id: "month", label: "Monthly" },
                { id: "year", label: "Yearly" },
              ] as const
            ).map((g) => (
              <ToggleGroupItem key={g.id} value={g.id} className={SEGMENT}>
                {g.label}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>

          {granularity === "month" && (
            <div className="flex items-center gap-1 rounded-lg bg-white ring-1 ring-slate-200 p-0.5" aria-label="Year">
              <Button variant="ghost" size="icon-sm" className="size-7 text-slate-500" onClick={() => setYear((y) => y - 1)} aria-label="Previous year">
                <ChevronLeft className="w-4 h-4" />
              </Button>
              <span className="px-2 text-[13px] font-medium text-slate-900 tabular">{year}</span>
              <Button
                variant="ghost"
                size="icon-sm"
                className="size-7 text-slate-500 disabled:opacity-30"
                onClick={() => setYear((y) => Math.min(CURRENT_YEAR, y + 1))}
                disabled={year >= CURRENT_YEAR}
                aria-label="Next year"
              >
                <ChevronRight className="w-4 h-4" />
              </Button>
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {data?.cache_meta && (
            <span className="text-[12px] text-slate-500" title={new Date(data.cache_meta.fetched_at).toLocaleString()}>
              {data.cache_meta.cached ? "Stored copy from " : "Fetched live at "}
              {new Date(data.cache_meta.fetched_at).toLocaleString([], {
                month: "short",
                day: "numeric",
                hour: "2-digit",
                minute: "2-digit",
              })}
            </span>
          )}
          {data?.companies && data.companies.length > 1 && (
            <Select value={data.company ? String(data.company.id) : undefined} onValueChange={(v) => setCompanyId(Number(v))}>
              <SelectTrigger
                size="sm"
                aria-label="Company"
                title="These companies use different currencies, so the summary shows one at a time"
                className="bg-white text-[13px] font-medium text-slate-800 max-w-[260px]"
              >
                <span className="text-slate-500 font-normal">Company</span>
                <SelectValue placeholder="Choose" />
              </SelectTrigger>
              <SelectContent>
                {data.companies.map((c) => (
                  <SelectItem key={c.id} value={String(c.id)} className="text-[13px]">
                    {c.name}
                    {c.currency ? ` (${c.currency})` : ""}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
          <Select
            value={source.id}
            onValueChange={(v) => {
              if (v === "__manage") return openDialog();
              setCompanyId(null);
              void activate(v);
            }}
          >
            <SelectTrigger size="sm" aria-label="Data source" className="bg-white text-[13px] font-medium text-slate-800 max-w-[240px]">
              <Database className="w-3.5 h-3.5 text-slate-400" />
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {usable.map((s) => (
                <SelectItem key={s.id} value={s.id} className="text-[13px]">
                  {s.label}
                </SelectItem>
              ))}
              <SelectSeparator />
              <SelectItem value="__manage" className="text-[13px]">
                Manage data sources…
              </SelectItem>
            </SelectContent>
          </Select>
          <Button
            variant="outline"
            onClick={() => setRefreshToken((k) => k + 1)}
            disabled={isLoading}
            title="Fetch live from the source and replace the stored copy"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? "animate-spin" : ""}`} />
            Refresh
          </Button>
        </div>
      </div>

      {/* Totals */}
      <section aria-label="Totals" className="grid grid-cols-1 md:grid-cols-3 gap-3">
        <StatCard
          label="Total sales"
          Icon={TrendingUp}
          tone="text-teal-700 bg-teal-50"
          value={totals?.sales}
          currency={currency}
          loading={showSkeleton}
          hint={totals ? `${totals.sales_count.toLocaleString()} customer invoices` : undefined}
        />
        <StatCard
          label="Total purchase"
          Icon={ShoppingCart}
          tone="text-amber-700 bg-amber-50"
          value={totals?.purchase}
          currency={currency}
          loading={showSkeleton}
          hint={totals ? `${totals.purchase_count.toLocaleString()} vendor bills` : undefined}
        />
        <StatCard
          label="Net (sales − purchase)"
          Icon={Scale}
          tone="text-slate-700 bg-slate-100"
          value={totals?.net}
          currency={currency}
          loading={showSkeleton}
          negative={(totals?.net ?? 0) < 0}
          hint="Untaxed, net of credit notes and refunds"
        />
      </section>

      {error && !isLoading && (
        <Alert variant="destructive" className="rounded-xl bg-rose-50 border-rose-600/20 text-rose-800">
          <AlertCircle className="w-4 h-4" />
          <AlertDescription className="text-[13px] text-rose-800">{error}</AlertDescription>
        </Alert>
      )}

      {/* Chart + table */}
      <section className="bg-white rounded-xl ring-1 ring-slate-200/80 shadow-[0_1px_2px_rgb(15_23_42/0.04)] overflow-hidden">
        <div className="px-5 py-4 flex items-center justify-between gap-4 border-b border-slate-100">
          <h2 className="text-[14px] font-semibold text-slate-900">
            {granularity === "month" ? `Month by month, ${year}` : "Year by year"}
          </h2>
          <div className="flex items-center gap-4 text-[12px] text-slate-500">
            <span className="flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-sm bg-teal-600" /> Sales
            </span>
            <span className="flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-sm bg-amber-400" /> Purchase
            </span>
            {isLoading && data && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
          </div>
        </div>

        {showSkeleton ? (
          <div className="h-64 flex items-center justify-center text-slate-400">
            <Loader2 className="w-5 h-5 animate-spin" />
          </div>
        ) : periods.length === 0 ? (
          <div className="h-48 flex items-center justify-center text-[13px] text-slate-500">
            No posted invoices or bills yet.
          </div>
        ) : (
          <>
            <div className="px-5 pt-6 pb-3 overflow-x-auto scroll-quiet">
              <div className="flex items-end gap-2 h-52 min-w-[480px]">
                {periods.map((p) => (
                  <div key={p.key} className="flex-1 min-w-0 flex flex-col items-center gap-2 h-full">
                    <div
                      className="flex-1 w-full flex items-end justify-center gap-0.5"
                      title={`${p.label}\nSales: ${currency} ${formatAmount(p.sales)}\nPurchase: ${currency} ${formatAmount(p.purchase)}`}
                    >
                      <div
                        className="w-full max-w-[18px] rounded-t bg-teal-600 transition-[height]"
                        style={{ height: `${(Math.max(0, p.sales) / max) * 100}%` }}
                      />
                      <div
                        className="w-full max-w-[18px] rounded-t bg-amber-400 transition-[height]"
                        style={{ height: `${(Math.max(0, p.purchase) / max) * 100}%` }}
                      />
                    </div>
                    <span className="text-[11px] text-slate-500 tabular whitespace-nowrap">
                      {granularity === "month" ? p.label.split(" ")[0] : p.label}
                    </span>
                  </div>
                ))}
              </div>
            </div>

            <Table className="text-[13px]">
              <TableHeader>
                <TableRow className="border-y border-slate-100 bg-slate-50/60 hover:bg-slate-50/60">
                  <TableHead className={`${CELL} h-auto text-[12px] text-slate-500`}>{granularity === "month" ? "Month" : "Year"}</TableHead>
                  <TableHead className={`${CELL} h-auto text-[12px] text-slate-500 text-right`}>Sales</TableHead>
                  <TableHead className={`${CELL} h-auto text-[12px] text-slate-500 text-right`}>Purchase</TableHead>
                  <TableHead className={`${CELL} h-auto text-[12px] text-slate-500 text-right`}>Net</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {periods.map((p) => (
                  <TableRow key={p.key} className="border-slate-100 hover:bg-slate-50/60">
                    <TableCell className={`${CELL} text-slate-700`}>{p.label}</TableCell>
                    <TableCell className={`${CELL} text-right font-mono text-slate-900`}>{formatAmount(p.sales)}</TableCell>
                    <TableCell className={`${CELL} text-right font-mono text-slate-900`}>{formatAmount(p.purchase)}</TableCell>
                    <TableCell className={`${CELL} text-right font-mono ${p.net < 0 ? "text-rose-700" : "text-slate-900"}`}>{formatAmount(p.net)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
              {totals && (
                <TableFooter className="border-slate-200 bg-slate-50/60 font-semibold text-slate-900">
                  <TableRow className="hover:bg-transparent">
                    <TableCell className={CELL}>Total{currency ? ` (${currency})` : ""}</TableCell>
                    <TableCell className={`${CELL} text-right font-mono`}>{formatAmount(totals.sales)}</TableCell>
                    <TableCell className={`${CELL} text-right font-mono`}>{formatAmount(totals.purchase)}</TableCell>
                    <TableCell className={`${CELL} text-right font-mono ${totals.net < 0 ? "text-rose-700" : ""}`}>{formatAmount(totals.net)}</TableCell>
                  </TableRow>
                </TableFooter>
              )}
            </Table>
          </>
        )}
      </section>

    </div>
  );
}

function StatCard({
  label,
  Icon,
  tone,
  value,
  currency,
  loading,
  hint,
  negative,
}: {
  label: string;
  Icon: React.ComponentType<{ className?: string }>;
  tone: string;
  value: number | undefined;
  currency: string;
  loading: boolean;
  hint?: string;
  negative?: boolean;
}) {
  return (
    <div className="bg-white rounded-xl ring-1 ring-slate-200/80 shadow-[0_1px_2px_rgb(15_23_42/0.04)] p-4 sm:p-5">
      <div className="flex items-center justify-between">
        <span className="text-[12.5px] font-medium text-slate-500">{label}</span>
        <span className={`w-8 h-8 rounded-lg flex items-center justify-center ${tone}`}>
          <Icon className="w-4 h-4" />
        </span>
      </div>
      <div className={`mt-2 text-[24px] font-semibold tracking-tight tabular ${negative ? "text-rose-700" : "text-slate-900"}`}>
        {loading || value === undefined ? (
          <Skeleton className="inline-block h-7 w-36 align-middle" />
        ) : (
          <>
            {currency && <span className="text-[14px] font-medium text-slate-400 mr-1.5">{currency}</span>}
            {formatAmount(value)}
          </>
        )}
      </div>
      {hint && <p className="mt-1 text-[12px] text-slate-500">{hint}</p>}
    </div>
  );
}

"use client";

import React, { useCallback, useEffect, useState } from "react";
import { Copy, RefreshCw, ScrollText } from "lucide-react";
import { Dialog } from "@/components/Dialog";
import { Button } from "@/components/ui/button";
import { fetchLogs, type LogEntry } from "@/lib/api";

const LEVEL_STYLE: Record<LogEntry["level"], string> = {
  error: "bg-rose-50 text-rose-700 ring-rose-200",
  warn: "bg-amber-50 text-amber-800 ring-amber-200",
  info: "bg-slate-50 text-slate-600 ring-slate-200",
  debug: "bg-slate-50 text-slate-500 ring-slate-200",
};
const LEVEL_LABEL: Record<LogEntry["level"], string> = { error: "Error", warn: "Failed", info: "Info", debug: "Debug" };

function line(e: LogEntry): string {
  const where = e.url ? ` ${e.method ?? ""} ${e.url}${e.status ? ` → ${e.status}` : ""}` : "";
  return `${e.time} ${e.level.toUpperCase()} ${e.msg}${where}${e.detail ? ` — ${e.detail}` : ""}`;
}

/** Recent server activity since the app started: failed requests with their reason, sends, data refreshes. */
export function LogsDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [level, setLevel] = useState<"warn" | "info">("warn");
  const [entries, setEntries] = useState<LogEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [copied, setCopied] = useState(false);

  // Bumped by Reload; the effect below fetches whenever it, the filter or `open` changes.
  const [reloads, setReloads] = useState(0);
  const load = useCallback(() => {
    setLoading(true);
    setReloads((n) => n + 1);
  }, []);

  useEffect(() => {
    if (!open) return;
    let ignore = false;
    fetchLogs(level)
      .then((list) => {
        if (ignore) return;
        setEntries(list);
        setError(null);
      })
      .catch((e: unknown) => {
        if (!ignore) setError(e instanceof Error ? e.message : String(e));
      })
      .finally(() => {
        if (!ignore) setLoading(false);
      });
    return () => {
      ignore = true;
    };
  }, [open, level, reloads]);

  const copy = async () => {
    await navigator.clipboard.writeText((entries ?? []).map(line).join("\n"));
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      size="max-w-4xl"
      icon={<ScrollText className="w-4 h-4" />}
      title="Logs"
      description="What the app did since it started: failed requests with the reason, statements sent and data refreshes. Newest first."
      footer={
        <>
          <Button type="button" variant="ghost" onClick={copy} disabled={!entries?.length}>
            <Copy className="w-3.5 h-3.5" />
            {copied ? "Copied" : "Copy all"}
          </Button>
          <Button type="button" variant="outline" onClick={load} disabled={loading}>
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
            Reload
          </Button>
        </>
      }
    >
      <div className="px-6 pt-4 flex items-center gap-1" role="radiogroup" aria-label="Which entries to show">
        {(
          [
            ["warn", "Problems only"],
            ["info", "Everything"],
          ] as const
        ).map(([v, label]) => (
          <button
            key={v}
            type="button"
            role="radio"
            aria-checked={level === v}
            onClick={() => setLevel(v)}
            className={`px-3 py-1.5 rounded-lg text-[13px] font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-400 ${
              level === v ? "bg-slate-900 text-white" : "text-slate-600 hover:bg-slate-100"
            }`}
          >
            {label}
          </button>
        ))}
      </div>
      <div className="px-6 py-4 overflow-y-auto min-h-[200px]">
        {error ? (
          <p className="text-[13px] text-rose-700">Couldn&apos;t load the logs: {error}</p>
        ) : entries === null ? (
          <p className="text-[13px] text-slate-500">Loading…</p>
        ) : entries.length === 0 ? (
          <p className="text-[13px] text-slate-500">
            {level === "warn" ? "No problems since the app started." : "Nothing logged yet."}
          </p>
        ) : (
          <ol className="divide-y divide-slate-100">
            {entries.map((e, i) => (
              <li key={`${e.time}-${i}`} className="py-2.5 grid grid-cols-[auto_auto_1fr] gap-x-3 items-baseline">
                <time className="text-[12px] tabular-nums text-slate-500 whitespace-nowrap" dateTime={e.time}>
                  {new Date(e.time).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", second: "2-digit" })}
                </time>
                <span className={`text-[11px] font-medium px-1.5 py-0.5 rounded ring-1 ${LEVEL_STYLE[e.level]}`}>{LEVEL_LABEL[e.level]}</span>
                <div className="min-w-0">
                  <p className="text-[13px] text-slate-900 break-words">{e.detail ?? e.msg}</p>
                  {(e.url || e.detail) && (
                    <p className="text-[12px] text-slate-500 break-all">
                      {e.detail ? e.msg : null}
                      {e.url ? `${e.detail ? " · " : ""}${e.method ?? ""} ${e.url}${e.status ? ` (${e.status})` : ""}` : null}
                    </p>
                  )}
                </div>
              </li>
            ))}
          </ol>
        )}
      </div>
    </Dialog>
  );
}

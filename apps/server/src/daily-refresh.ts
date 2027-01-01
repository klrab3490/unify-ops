import { randomBytes, timingSafeEqual } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { FastifyInstance, FastifyRequest } from "fastify";

/**
 * Daily auto-fetch: at a set local time (default 08:00) the server re-fetches every
 * tab's data from Odoo and replaces the copies in temporary storage, so the first
 * person to open Unify Ops in the morning sees fresh data without waiting.
 *
 * Runs inside the server through app.inject(), so it goes through exactly the same
 * routes, caching and permission checks as the UI. If the server was off at the set
 * time (e.g. the desktop app was closed), it catches up shortly after it next starts.
 */

export type RefreshSource = "scheduled" | "startup_catchup";
export const INTERNAL_HEADER = "x-unify-internal";
export const SOURCE_HEADER = "x-unify-refresh-source";

const SECRET = randomBytes(24).toString("base64url");

/** True only for requests this process made to itself. */
export function isInternal(req: FastifyRequest): boolean {
  const v = req.headers[INTERNAL_HEADER];
  if (typeof v !== "string" || v.length !== SECRET.length) return false;
  return timingSafeEqual(Buffer.from(v), Buffer.from(SECRET));
}

/** What fetched this data: the daily run, its startup catch-up, or a person ("manual"). */
export function refreshSourceOf(req: FastifyRequest): RefreshSource | "manual" {
  if (!isInternal(req)) return "manual";
  const v = req.headers[SOURCE_HEADER];
  return v === "scheduled" || v === "startup_catchup" ? v : "manual";
}

/** "08:00" → { h: 8, m: 0 }; anything else (or "off") → null. */
export function parseTime(value: string | undefined): { h: number; m: number } | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec((value ?? "").trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  return h < 24 && min < 60 ? { h, m: min } : null;
}

/** The most recent slot at or before `now`, in the server's local time zone. */
export function lastSlot(at: { h: number; m: number }, now: Date): Date {
  const d = new Date(now);
  d.setHours(at.h, at.m, 0, 0);
  if (d > now) d.setDate(d.getDate() - 1);
  return d;
}

export function nextSlot(at: { h: number; m: number }, now: Date): Date {
  const d = lastSlot(at, now);
  d.setDate(d.getDate() + 1);
  return d;
}

interface RunState {
  /** Last attempt, successful or not. */
  last_run: string | null;
  /** Last run that refreshed everything it could; this is what "done for today" means. */
  last_success: string | null;
  last_source: RefreshSource | null;
  ok: number;
  /** Server or network errors (still stale). */
  failed: string[];
  /** Pages that answered 4xx (e.g. not available for this source); not retried. */
  skipped: string[];
  next_run: string | null;
}

/** A run counts as done when it reached Odoo and nothing failed for server/network reasons. */
export function runSucceeded(r: { ok: number; failed: string[] }): boolean {
  return r.ok > 0 && r.failed.length === 0;
}

/**
 * Whether a run should start now. Due once `now` has passed today's slot and no run has
 * succeeded since; after a failed attempt, waits `retryEveryMs` before trying again.
 */
export function shouldRun(
  at: { h: number; m: number },
  now: Date,
  state: Pick<RunState, "last_run" | "last_success"> | null,
  retryEveryMs: number,
): boolean {
  const due = lastSlot(at, now);
  if (state?.last_success && new Date(state.last_success) >= due) return false;
  if (state?.last_run && new Date(state.last_run) >= due && now.getTime() - new Date(state.last_run).getTime() < retryEveryMs) return false;
  return true;
}

/** Every URL a tab reads on open, with refresh so each one fetches live and is stored again. */
async function urlsToWarm(get: (url: string) => Promise<unknown>): Promise<string[]> {
  const sources = (await get("/api/sources")) as { active_id?: string | null; sources?: { id: string; kind: string }[] };
  const active = sources.sources?.find((s) => s.id === sources.active_id && s.kind === "odoo");
  if (!active) return [];
  const now = new Date();
  const year = now.getFullYear();
  const month = `${year}-${String(now.getMonth() + 1).padStart(2, "0")}`;
  const audits = ["debtor", "creditor", "all"].map(
    (t) => `/api/v1/emails/audit-outstanding?min_balance=0.01&period=this_month&min_invoice_age_days=30&partner_type=${t}`,
  );
  return [
    `/api/sources/${encodeURIComponent(active.id)}/company`,
    `/api/summary?granularity=month&year=${year}`,
    `/api/summary?granularity=year`,
    ...audits,
    "/api/v1/customers",
    "/api/v1/emails/reminder-templates",
    "/api/v1/emails/skipped-accounts",
    "/api/soa/templates",
    "/api/v1/payments/unmapped",
    "/api/v1/bank-cash/accounts",
    `/api/v1/bank-cash/ledger?type=all&month=${month}`,
    "/api/v1/pricelists",
    "/api/v1/pricelists/companies-overview",
    "/api/v1/pricelists/items/all",
    "/api/v1/pricelists/currencies/options",
    "/api/v1/pricelists/products/options",
    "/api/v1/pricelists/customers/options",
    "/api/v1/companies",
    "/api/v1/companies/logo",
    "/api/v1/companies/metadata/locations",
    "/api/v1/summary/products?limit=60",
    "/api/clients/export?format=json",
  ];
}

/** Progress of a fetch-everything run, for the Refresh button. */
export interface WarmStatus {
  running: boolean;
  source: FetchKind | null;
  started_at: string | null;
  finished_at: string | null;
  done: number;
  total: number;
  ok: number;
  failed: string[];
  skipped: string[];
}

export type FetchKind = RefreshSource | "manual";

export interface WarmResult {
  started: number;
  ok: number;
  failed: string[];
  skipped: string[];
  /** False when there was nothing to fetch (no active Odoo source). */
  attempted: boolean;
}

export interface Warmer {
  /** Fetches every tab's data live and stores it. Joins the run already going, if any. */
  run(source: FetchKind, opts?: { concurrency?: number; retryDelayMs?: number }): Promise<WarmResult>;
  status(): WarmStatus;
}

/** Runs requests through app.inject() as this server, so they take the same routes, caching and checks as the UI. */
export function createWarmer(
  app: FastifyInstance,
  opts: {
    apiToken?: string;
    /** Called when a run that had something to fetch ends, before the status shows it finished. */
    onFinished?: (status: WarmStatus) => Promise<void> | void;
  } = {},
): Warmer {
  const headers = (source: FetchKind): Record<string, string> => ({
    [INTERNAL_HEADER]: SECRET,
    [SOURCE_HEADER]: source,
    ...(opts.apiToken ? { authorization: `Bearer ${opts.apiToken}` } : {}),
  });
  let current: Promise<WarmResult> | null = null;
  let status: WarmStatus = { running: false, source: null, started_at: null, finished_at: null, done: 0, total: 0, ok: 0, failed: [], skipped: [] };

  const work = async (source: FetchKind, concurrency: number, retryDelayMs: number): Promise<WarmResult> => {
    const started = Date.now();
    status = { running: true, source, started_at: new Date(started).toISOString(), finished_at: null, done: 0, total: 0, ok: 0, failed: [], skipped: [] };
    const failed: string[] = [];
    const skipped: string[] = [];
    const retry: string[] = [];
    // A 4xx means the page isn't available for this source (or the request is wrong): retrying won't help.
    const isPermanent = (err: unknown) => {
      const st = (err as { status?: number }).status;
      return typeof st === "number" && st < 500;
    };
    let ok = 0;
    let urls: string[] = [];
    const get = async (url: string, refresh = false) => {
      const full = refresh ? `${url}${url.includes("?") ? "&" : "?"}refresh=true` : url;
      const res = await app.inject({ method: "GET", url: full, headers: headers(source) });
      if (res.statusCode >= 400) throw Object.assign(new Error(`${res.statusCode}`), { status: res.statusCode });
      return res.json() as unknown;
    };
    const pool = async (items: string[], each: (url: string) => Promise<void>) => {
      let next = 0;
      const lane = async () => {
        while (next < items.length) await each(items[next++]!);
      };
      await Promise.all(Array.from({ length: Math.max(1, Math.min(concurrency, items.length)) }, lane));
    };
    const attempt = async (url: string, onBody?: (body: Record<string, unknown>) => void) => {
      try {
        const body = (await get(url, true)) as Record<string, unknown>;
        ok++;
        onBody?.(body);
      } catch (err) {
        if (isPermanent(err)) skipped.push(`${url.split("?")[0]} (${(err as Error).message})`);
        else retry.push(url);
      } finally {
        status = { ...status, done: status.done + 1, ok, skipped: [...skipped] };
      }
    };
    try {
      urls = await urlsToWarm(get);
      status = { ...status, total: urls.length };
      const outstandingIds = new Set<number>();
      const pricelistIds = new Set<number>();
      await pool(urls, (url) =>
        attempt(url, (body) => {
          if (url === "/api/v1/pricelists" && Array.isArray(body)) {
            for (const p of body as { id?: number }[]) if (typeof p.id === "number") pricelistIds.add(p.id);
            return;
          }
          if (!url.includes("audit-outstanding")) return;
          for (const k of ["delivered_customers", "failed_customers", "not_sent_customers", "current_customers", "skipped_customers"]) {
            for (const c of (body[k] as { outstanding_id?: number }[] | undefined) ?? []) {
              if (typeof c.outstanding_id === "number") outstandingIds.add(c.outstanding_id);
            }
          }
        }),
      );
      // Opened per item: each company's monthly breakdown and each price list's detail.
      const perItem = [
        ...[...outstandingIds].map((id) => `/api/v1/emails/monthly-pending/${id}`),
        ...[...pricelistIds].map((id) => `/api/v1/pricelists/${id}`),
      ];
      status = { ...status, total: status.total + perItem.length };
      await pool(perItem, (url) => attempt(url));
      // Brief network drops are common; try anything that failed once more. A failure
      // leaves the previous stored copy in place, so pages still open.
      if (retry.length) await new Promise((r) => setTimeout(r, retryDelayMs));
      for (const url of retry.splice(0)) {
        try {
          await get(url, true);
          ok++;
        } catch (err) {
          failed.push(`${url.split("?")[0]} (${err instanceof Error ? err.message : String(err)})`);
        }
      }
      if (!urls.length) app.log.info(`Fetch-all (${source}) skipped: no active Odoo source`);
      else app.log.info({ ok, failed: failed.length, ms: Date.now() - started, source }, "Fetch-all finished");
    } catch (err) {
      failed.push(err instanceof Error ? err.message : String(err));
      app.log.warn({ err, source }, "Fetch-all failed");
    }
    const finished: WarmStatus = { ...status, running: false, finished_at: new Date().toISOString(), ok, failed: failed.slice(0, 50), skipped: skipped.slice(0, 50) };
    if (urls.length && opts.onFinished) {
      try {
        await opts.onFinished(finished);
      } catch (err) {
        app.log.warn({ err }, "Couldn't record when data was last fetched");
      }
    }
    status = finished;
    return { started, ok, failed, skipped, attempted: urls.length > 0 };
  };

  return {
    run(source, runOpts = {}) {
      current ??= work(source, runOpts.concurrency ?? 1, runOpts.retryDelayMs ?? 15_000).finally(() => {
        current = null;
      });
      return current;
    },
    status: () => status,
  };
}

export function startDailyRefresh(
  app: FastifyInstance,
  opts: {
    at: string | undefined;
    dataDir: string;
    apiToken?: string;
    /** First check after start (gives the server a moment to settle). */
    catchUpDelayMs?: number;
    retryDelayMs?: number;
    /** How often to check whether a run is due. Short, so sleep/wake can't push 8:00 back. */
    checkEveryMs?: number;
    /** Wait this long after a failed run before trying again. */
    retryEveryMs?: number;
    /** Shared with the Refresh button, so the two never fetch at the same time. */
    warmer?: Warmer;
  },
): { stop: () => void } {
  const at = parseTime(opts.at);
  if (!at) {
    app.log.info(`Daily auto-fetch is off (UNIFY_DAILY_REFRESH=${opts.at ?? ""})`);
    return { stop: () => {} };
  }
  const stateFile = path.join(opts.dataDir, "daily-refresh.json");
  const warmer = opts.warmer ?? createWarmer(app, { apiToken: opts.apiToken });
  let running = false;

  const readState = async (): Promise<RunState | null> => {
    try {
      return JSON.parse(await readFile(stateFile, "utf8")) as RunState;
    } catch {
      return null;
    }
  };
  const writeState = async (s: RunState) => {
    await mkdir(opts.dataDir, { recursive: true });
    await writeFile(stateFile, JSON.stringify(s, null, 2), { mode: 0o600 });
  };

  const run = async (source: RefreshSource) => {
    if (running) return;
    running = true;
    try {
      // One at a time: gentle on Odoo, and the morning run isn't in a hurry.
      const r = await warmer.run(source, { concurrency: 1, retryDelayMs: opts.retryDelayMs ?? 15_000 });
      const success = runSucceeded(r);
      const prev = await readState();
      state = {
        last_run: new Date(r.started).toISOString(),
        last_success: success ? new Date(r.started).toISOString() : (prev?.last_success ?? null),
        last_source: source,
        ok: r.ok,
        failed: r.failed.slice(0, 50),
        skipped: r.skipped.slice(0, 50),
        next_run: (success ? nextSlot(at, new Date()) : new Date(Date.now() + retryEveryMs)).toISOString(),
      };
      await writeState(state).catch(() => {});
      if (!success) app.log.warn({ failed: r.failed.length }, "Daily auto-fetch incomplete; will try again");
    } finally {
      running = false;
    }
  };

  // Check every minute instead of one long timer: Node timers stop while a laptop
  // sleeps, so a single 14-hour timer would fire hours late after a night with the lid shut.
  const retryEveryMs = opts.retryEveryMs ?? 15 * 60_000;
  let state: RunState | null = null;
  let loaded = false;
  const tick = async () => {
    if (running) return;
    if (!loaded) {
      state = await readState();
      loaded = true;
    }
    const now = new Date();
    if (!shouldRun(at, now, state, retryEveryMs)) return;
    // On time (within a few minutes of the slot) vs. catching up on a missed one.
    const late = now.getTime() - lastSlot(at, now).getTime() > 5 * 60_000;
    await run(late ? "startup_catchup" : "scheduled");
  };
  const first = setTimeout(() => void tick(), opts.catchUpDelayMs ?? 20_000);
  first.unref();
  const timer = setInterval(() => void tick(), opts.checkEveryMs ?? 60_000);
  timer.unref();
  app.log.info(`Daily auto-fetch at ${String(at.h).padStart(2, "0")}:${String(at.m).padStart(2, "0")} server time; next ${nextSlot(at, new Date()).toString()}`);

  return {
    stop: () => {
      clearTimeout(first);
      clearInterval(timer);
    },
  };
}

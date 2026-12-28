/**
 * Recent server log lines, kept in memory so the app can show them (Logs in the navbar).
 * Fastify's logger writes each line here as well as to stdout. Routine request lines are
 * left out; failed requests are logged with their reason by the hook in app.ts.
 */
export type LogLevel = "debug" | "info" | "warn" | "error";

export interface LogEntry {
  time: string;
  level: LogLevel;
  msg: string;
  method?: string;
  url?: string;
  status?: number;
  detail?: string;
}

const LEVELS: Record<number, LogLevel> = { 10: "debug", 20: "debug", 30: "info", 40: "warn", 50: "error", 60: "error" };
const RANK: Record<LogLevel, number> = { debug: 0, info: 1, warn: 2, error: 3 };
const ROUTINE = new Set(["incoming request", "request completed"]);

export class LogBuffer {
  private readonly entries: LogEntry[] = [];
  private readonly max: number;

  constructor(max = 1000) {
    this.max = max;
  }

  /** One line from the logger (pino JSON). Anything unreadable is ignored. */
  add(line: string): void {
    let raw: Record<string, unknown>;
    try {
      raw = JSON.parse(line) as Record<string, unknown>;
    } catch {
      return;
    }
    const msg = typeof raw.msg === "string" ? raw.msg : "";
    if (ROUTINE.has(msg)) return;
    const err = raw.err as { message?: unknown } | undefined;
    const detail = typeof raw.detail === "string" ? raw.detail : typeof err?.message === "string" ? err.message : undefined;
    this.entries.push({
      time: new Date(typeof raw.time === "number" ? raw.time : Date.now()).toISOString(),
      level: LEVELS[typeof raw.level === "number" ? raw.level : 30] ?? "info",
      msg,
      ...(typeof raw.method === "string" ? { method: raw.method } : {}),
      ...(typeof raw.url === "string" ? { url: raw.url } : {}),
      ...(typeof raw.status === "number" ? { status: raw.status } : {}),
      ...(detail ? { detail: detail.slice(0, 1000) } : {}),
    });
    if (this.entries.length > this.max) this.entries.splice(0, this.entries.length - this.max);
  }

  /** Newest first. */
  list(opts: { minLevel?: LogLevel; limit?: number } = {}): LogEntry[] {
    const min = RANK[opts.minLevel ?? "debug"];
    const out: LogEntry[] = [];
    for (let i = this.entries.length - 1; i >= 0 && out.length < (opts.limit ?? 300); i--) {
      if (RANK[this.entries[i]!.level] >= min) out.push(this.entries[i]!);
    }
    return out;
  }
}

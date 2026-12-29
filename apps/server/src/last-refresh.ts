import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import type { FetchKind, WarmStatus } from "./daily-refresh.ts";

/** The last time every tab's data was fetched for a source (Refresh all data or the daily auto-fetch). */
export interface LastRefresh {
  finished_at: string;
  started_at: string | null;
  /** manual = the Refresh button; scheduled / startup_catchup = the daily auto-fetch. */
  source: FetchKind | null;
  ok: number;
  failed: number;
}

/**
 * Kept per source in <dataDir>/cache/last-refresh.json, so it survives restarts (the desktop
 * app starts a fresh server every launch, and the in-memory run status starts empty).
 */
export class LastRefreshStore {
  private readonly file: string;
  private queue: Promise<unknown> = Promise.resolve();
  constructor(dataDir: string) {
    this.file = path.join(dataDir, "cache", "last-refresh.json");
  }
  private async all(): Promise<Record<string, LastRefresh>> {
    try {
      return JSON.parse(await readFile(this.file, "utf8")) as Record<string, LastRefresh>;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT" || err instanceof SyntaxError) return {};
      throw err;
    }
  }
  async get(sourceId: string): Promise<LastRefresh | null> {
    return (await this.all())[sourceId] ?? null;
  }
  record(sourceId: string, s: WarmStatus): Promise<void> {
    const run = this.queue.then(async () => {
      const all = await this.all();
      all[sourceId] = { finished_at: s.finished_at ?? new Date().toISOString(), started_at: s.started_at, source: s.source, ok: s.ok, failed: s.failed.length };
      await mkdir(path.dirname(this.file), { recursive: true });
      const tmp = `${this.file}.${randomUUID()}.tmp`;
      await writeFile(tmp, JSON.stringify(all, null, 2), { mode: 0o600 });
      await rename(tmp, this.file);
    });
    this.queue = run.catch(() => undefined);
    return run;
  }
}

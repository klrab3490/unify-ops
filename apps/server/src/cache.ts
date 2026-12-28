import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";

/**
 * Temporary storage for data fetched from a source (Odoo, Zoho, BigQuery, Postgres).
 * Pages read the stored copy; a refresh fetches live and replaces it. Entries are
 * plain JSON files under <dataDir>/cache, grouped by source so a source's data can
 * be dropped when it is edited or removed.
 */
/** Who fetched the data: a person ("manual"), the daily auto-fetch, or its catch-up after a restart. */
export type FetchSource = "manual" | "scheduled" | "startup_catchup";

export interface Stored<T> {
  data: T;
  fetched_at: string;
  source?: FetchSource;
}

export interface CacheMeta {
  cached: boolean;
  fetched_at: string;
  source: FetchSource;
}

/** Stored copies of the pages served by the built-in Odoo MCP server, per source. */
export const PAGES_SCOPE = (sourceId: string) => `pages-${sourceId}`;
/** Stored copies of routes still answered by the legacy Python backend. */
export const LEGACY_SCOPE = "legacy";

export class TempStore {
  private readonly dir: string;
  private readonly memory = new Map<string, Stored<unknown>>();
  /** Bumped by clear(); a live fetch that started under an older generation is not stored. */
  private readonly generation = new Map<string, number>();

  constructor(dataDir: string) {
    this.dir = path.join(dataDir, "cache");
  }

  private file(scope: string, key: string): string {
    const name = createHash("sha256").update(key).digest("hex").slice(0, 32);
    return path.join(this.dir, scope.replace(/[^a-zA-Z0-9_-]/g, "_"), `${name}.json`);
  }

  async get<T>(scope: string, key: string): Promise<Stored<T> | null> {
    const id = `${scope}\u0000${key}`;
    const hit = this.memory.get(id);
    if (hit) return hit as Stored<T>;
    try {
      const stored = JSON.parse(await readFile(this.file(scope, key), "utf8")) as Stored<T>;
      this.memory.set(id, stored);
      return stored;
    } catch {
      return null;
    }
  }

  async set<T>(scope: string, key: string, data: T, source: FetchSource = "manual"): Promise<Stored<T>> {
    const stored: Stored<T> = { data, fetched_at: new Date().toISOString(), source };
    const file = this.file(scope, key);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, JSON.stringify(stored), { mode: 0o600 });
    this.memory.set(`${scope}\u0000${key}`, stored);
    return stored;
  }

  /** Returns the stored copy unless `refresh` is set or there is none; then fetches live and stores it. */
  async read<T>(
    scope: string,
    key: string,
    refresh: boolean,
    fetchLive: () => Promise<T>,
    source: FetchSource = "manual",
  ): Promise<T & { cache_meta: CacheMeta }> {
    if (!refresh) {
      const hit = await this.get<T>(scope, key);
      if (hit) return { ...hit.data, cache_meta: { cached: true, fetched_at: hit.fetched_at, source: hit.source ?? "manual" } };
    }
    const started = this.generation.get(scope) ?? 0;
    const data = await fetchLive();
    if ((this.generation.get(scope) ?? 0) !== started) {
      // The source was edited or removed while this fetch ran: answer, but don't store old data under it.
      return { ...data, cache_meta: { cached: false, fetched_at: new Date().toISOString(), source } };
    }
    const stored = await this.setIfCurrent(scope, key, data, started, source);
    if (!stored) return { ...data, cache_meta: { cached: false, fetched_at: new Date().toISOString(), source } };
    return { ...stored.data, cache_meta: { cached: false, fetched_at: stored.fetched_at, source } };
  }

  generationOf(scope: string): number {
    return this.generation.get(scope) ?? 0;
  }

  /**
   * Stores only if nothing cleared the scope since `generation` was read. A clear can
   * also land while the file is being written, so the generation is checked again
   * afterwards and the write is undone if it changed.
   */
  async setIfCurrent<T>(scope: string, key: string, data: T, generation: number, source: FetchSource = "manual"): Promise<Stored<T> | null> {
    if (this.generationOf(scope) !== generation) return null;
    const stored = await this.set(scope, key, data, source);
    if (this.generationOf(scope) !== generation) {
      this.memory.delete(`${scope}\u0000${key}`);
      await rm(this.file(scope, key), { force: true });
      return null;
    }
    return stored;
  }

  async clear(scope: string): Promise<void> {
    this.generation.set(scope, (this.generation.get(scope) ?? 0) + 1);
    const prefix = `${scope}\u0000`;
    for (const k of [...this.memory.keys()]) if (k.startsWith(prefix)) this.memory.delete(k);
    await rm(path.dirname(this.file(scope, "x")), { recursive: true, force: true });
  }

  /** Drops everything stored for a source: its own scope (summary, company), its pages, and legacy copies. */
  async clearSource(sourceId: string): Promise<void> {
    await this.clear(sourceId);
    await this.clear(PAGES_SCOPE(sourceId));
    await this.clear(LEGACY_SCOPE);
  }

  /** After a change in Odoo: drop the page copies (ported and legacy) that could now be out of date. */
  async clearPages(sourceId: string | null): Promise<void> {
    await this.clear(LEGACY_SCOPE);
    if (sourceId) await this.clear(PAGES_SCOPE(sourceId));
  }

  /**
   * Drops copies stored before `before` (ISO time). After a full refresh this removes
   * the copies it didn't re-fetch (a customer's statement, a search), so they read live
   * next instead of showing data older than everything around them.
   */
  async pruneOlderThan(scope: string, before: string): Promise<number> {
    const dir = path.dirname(this.file(scope, "x"));
    const prefix = `${scope}\u0000`;
    for (const [k, v] of [...this.memory]) if (k.startsWith(prefix) && v.fetched_at < before) this.memory.delete(k);
    let names: string[];
    try {
      names = await readdir(dir);
    } catch {
      return 0;
    }
    let dropped = 0;
    for (const name of names) {
      const file = path.join(dir, name);
      try {
        const { fetched_at } = JSON.parse(await readFile(file, "utf8")) as Stored<unknown>;
        if (fetched_at >= before) continue;
      } catch {
        // unreadable: drop it
      }
      await rm(file, { force: true });
      dropped++;
    }
    return dropped;
  }

  async scopes(): Promise<string[]> {
    try {
      return await readdir(this.dir);
    } catch {
      return [];
    }
  }
}

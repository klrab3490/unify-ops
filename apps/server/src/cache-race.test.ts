import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { TempStore } from "./cache.ts";

test("a clear that lands while a fetched copy is being written wins: the old copy isn't kept", async () => {
  const store = new TempStore(await mkdtemp(path.join(tmpdir(), "unify-race-")));
  const set = store.set.bind(store);
  // Simulate "Refresh balances" / a source edit happening during the file write.
  store.set = (async (...args: Parameters<TempStore["set"]>) => {
    const r = await set(...args);
    await store.clear("s");
    return r;
  }) as TempStore["set"];
  const r = await store.read("s", "audit", true, async () => ({ rows: ["old"] }));
  assert.equal(r.cache_meta.cached, false);
  store.set = set;
  assert.equal(await store.get("s", "audit"), null, "nothing stored under the cleared scope");
  assert.equal(await new TempStore((store as unknown as { dir: string }).dir.replace(/[\\/]cache$/, "")).get("s", "audit"), null, "nor on disk");
});

test("after a full refresh, copies it didn't re-fetch are dropped and the rest stay", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "unify-prune-"));
  const store = new TempStore(dir);
  await store.set("pages-s1", "statement:7", { old: true });
  await new Promise((r) => setTimeout(r, 5));
  const before = new Date().toISOString();
  await new Promise((r) => setTimeout(r, 5));
  await store.set("pages-s1", "audit", { fresh: true });
  assert.equal(await store.pruneOlderThan("pages-s1", before), 1);
  assert.equal(await store.get("pages-s1", "statement:7"), null);
  assert.deepEqual((await store.get("pages-s1", "audit"))?.data, { fresh: true });
  const reopened = new TempStore(dir);
  assert.equal(await reopened.get("pages-s1", "statement:7"), null, "gone from disk too");
  assert.ok(await reopened.get("pages-s1", "audit"));
  assert.equal(await store.pruneOlderThan("missing", before), 0);
});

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

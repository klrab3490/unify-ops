import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { LastRefreshStore } from "./last-refresh.ts";
import type { WarmStatus } from "./daily-refresh.ts";

const run = (over: Partial<WarmStatus> = {}): WarmStatus => ({
  running: false, source: "manual", started_at: "2026-12-29T06:00:00.000Z", finished_at: "2026-12-29T06:01:30.000Z",
  done: 40, total: 40, ok: 38, failed: ["/api/v1/a (boom)", "/api/v1/b (boom)"], skipped: [], ...over,
});

test("the last refresh is kept per source and survives a restart", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "last-refresh-"));
  try {
    const a = new LastRefreshStore(dir);
    assert.equal(await a.get("src1"), null, "nothing before the first run");
    await a.record("src1", run());
    await a.record("src2", run({ source: "scheduled", finished_at: "2026-12-29T04:00:05.000Z", ok: 40, failed: [] }));
    const b = new LastRefreshStore(dir); // a new server process
    assert.deepEqual(await b.get("src1"), { finished_at: "2026-12-29T06:01:30.000Z", started_at: "2026-12-29T06:00:00.000Z", source: "manual", ok: 38, failed: 2 });
    assert.equal((await b.get("src2"))?.source, "scheduled");
    await b.record("src1", run({ finished_at: "2026-12-29T09:00:00.000Z", failed: [] }));
    assert.deepEqual([(await b.get("src1"))?.finished_at, (await b.get("src1"))?.failed], ["2026-12-29T09:00:00.000Z", 0], "the newest run wins");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a damaged file reads as no refresh yet", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "last-refresh-"));
  try {
    await mkdir(path.join(dir, "cache"), { recursive: true });
    await writeFile(path.join(dir, "cache", "last-refresh.json"), "{not json");
    assert.equal(await new LastRefreshStore(dir).get("src1"), null);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

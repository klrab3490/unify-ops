import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import Fastify from "fastify";
import { INTERNAL_HEADER, SOURCE_HEADER, createWarmer, lastSlot, nextSlot, parseTime, refreshSourceOf, runSucceeded, shouldRun, startDailyRefresh } from "./daily-refresh.ts";

test("parses HH:MM and treats anything else as off", () => {
  assert.deepEqual(parseTime("08:00"), { h: 8, m: 0 });
  assert.deepEqual(parseTime("7:30"), { h: 7, m: 30 });
  assert.equal(parseTime("off"), null);
  assert.equal(parseTime("25:00"), null);
  assert.equal(parseTime(undefined), null);
});

test("slots: before 8:00 the last run was yesterday's, after 8:00 it is today's", () => {
  const at = { h: 8, m: 0 };
  const early = new Date(2026, 11, 27, 7, 59);
  const late = new Date(2026, 11, 27, 8, 1);
  assert.equal(lastSlot(at, early).getDate(), 26);
  assert.equal(nextSlot(at, early).getDate(), 27);
  assert.equal(lastSlot(at, late).getDate(), 27);
  assert.equal(nextSlot(at, late).getDate(), 28);
  assert.equal(nextSlot(at, late).getHours(), 8);
});

test("due after 8:00 until a run succeeds; after a failure, waits before retrying", () => {
  const at = { h: 8, m: 0 };
  const t = (h: number, m = 0) => new Date(2026, 11, 28, h, m);
  const iso = (d: Date) => d.toISOString();
  const retry = 15 * 60_000;
  assert.equal(shouldRun(at, t(7, 59), { last_run: null, last_success: iso(new Date(2026, 11, 27, 8, 1)) }, retry), false, "yesterday's run still counts before 8:00");
  assert.equal(shouldRun(at, t(8, 0), { last_run: null, last_success: iso(new Date(2026, 11, 27, 8, 1)) }, retry), true, "due at 8:00");
  // Laptop slept through 8:00 and woke at 9:30: the next minute check runs it.
  assert.equal(shouldRun(at, t(9, 30), { last_run: iso(new Date(2026, 11, 27, 8, 1)), last_success: iso(new Date(2026, 11, 27, 8, 1)) }, retry), true);
  assert.equal(shouldRun(at, t(8, 5), { last_run: iso(t(8, 1)), last_success: iso(t(8, 1)) }, retry), false, "done for today");
  assert.equal(shouldRun(at, t(8, 5), { last_run: iso(t(8, 1)), last_success: null }, retry), false, "failed at 8:01, wait");
  assert.equal(shouldRun(at, t(8, 17), { last_run: iso(t(8, 1)), last_success: null }, retry), true, "retry 15 minutes later");
  assert.equal(runSucceeded({ ok: 0, failed: [] }), false, "nothing reached Odoo");
  assert.equal(runSucceeded({ ok: 70, failed: ["/x (502)"] }), false);
  assert.equal(runSucceeded({ ok: 70, failed: [] }), true);
});

test("only this server's own requests can claim to be the daily run", async () => {
  const app = Fastify();
  app.get("/who", async (req) => ({ source: refreshSourceOf(req) }));
  const forged = await app.inject({ url: "/who", headers: { [INTERNAL_HEADER]: "guess", [SOURCE_HEADER]: "scheduled" } });
  assert.equal(forged.json().source, "manual");
  await app.close();
});

test("catches up after a restart: refreshes every tab's data and records the run", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "unify-daily-"));
  const app = Fastify();
  const seen: { url: string; source: string }[] = [];
  app.get("/api/sources", async () => ({ active_id: "s1", sources: [{ id: "s1", kind: "odoo" }] }));
  app.get("/api/v1/emails/audit-outstanding", async (req) => {
    seen.push({ url: req.url, source: refreshSourceOf(req) });
    return { delivered_customers: [{ outstanding_id: 112 }], not_sent_customers: [{ outstanding_id: 292 }] };
  });
  let flaky = 0;
  app.get("/api/v1/payments/unmapped", async (req, reply) => {
    seen.push({ url: req.url, source: refreshSourceOf(req) });
    if (flaky++ === 0) return reply.code(502).send({ detail: "connect timeout" });
    return {};
  });
  app.get("/api/summary", async (req, reply) => {
    seen.push({ url: req.url, source: refreshSourceOf(req) });
    return reply.code(422).send({ detail: "not for this source" });
  });
  app.get("/*", async (req) => {
    seen.push({ url: req.url, source: refreshSourceOf(req) });
    return {};
  });
  const handle = startDailyRefresh(app, { at: "08:00", dataDir: dir, catchUpDelayMs: 1, retryDelayMs: 1, checkEveryMs: 60_000 });
  try {
    let state: { last_source?: string; ok?: number; failed?: string[]; skipped?: string[]; last_success?: string | null } | null = null;
    for (let i = 0; i < 100 && !state; i++) {
      await new Promise((r) => setTimeout(r, 20));
      state = await readFile(path.join(dir, "daily-refresh.json"), "utf8").then(JSON.parse, () => null);
    }
    assert.ok(state, "the run was recorded");
    assert.ok(state.last_source === "startup_catchup" || state.last_source === "scheduled");
    assert.ok(state.last_success, "a complete run counts as done for today");
    assert.ok(state.skipped?.some((x) => x.startsWith("/api/summary")), "a 4xx page is skipped, not retried");
    assert.deepEqual(state.failed, [], "a brief failure is retried");
    assert.ok(seen.every((s) => s.url.includes("refresh=true")), "every fetch goes live");
    assert.ok(seen.every((s) => s.source === state.last_source));
    const urls = seen.map((s) => s.url.split("?")[0]);
    for (const u of ["/api/summary", "/api/v1/payments/unmapped", "/api/v1/pricelists", "/api/v1/companies", "/api/clients/export", "/api/sources/s1/company"]) {
      assert.ok(urls.includes(u), `refreshes ${u}`);
    }
    assert.equal(urls.filter((u) => u === "/api/v1/emails/audit-outstanding").length, 3, "debtors, creditors and all");
    assert.ok(urls.includes("/api/v1/emails/monthly-pending/112") && urls.includes("/api/v1/emails/monthly-pending/292"), "each company's monthly breakdown");
  } finally {
    handle.stop();
    await app.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("Refresh fetches every tab together, reports progress and joins a run already going", async () => {
  const app = Fastify();
  let inFlight = 0;
  let peak = 0;
  const seen: string[] = [];
  app.get("/api/sources", async () => ({ active_id: "s1", sources: [{ id: "s1", kind: "odoo" }] }));
  app.get("/api/v1/emails/audit-outstanding", async () => ({ not_sent_customers: [{ outstanding_id: 5 }] }));
  app.get("/api/v1/pricelists", async () => [{ id: 43 }, { id: 44 }]);
  app.get("/*", async (req) => {
    inFlight++;
    peak = Math.max(peak, inFlight);
    await new Promise((r) => setTimeout(r, 5));
    inFlight--;
    seen.push(`${req.url.split("?")[0]} ${refreshSourceOf(req)}`);
    return {};
  });
  const finished: { finished_at: string | null; ok: number; source: string | null; stillRunning: boolean }[] = [];
  const warmer: ReturnType<typeof createWarmer> = createWarmer(app, {
    onFinished: (st) => {
      finished.push({ finished_at: st.finished_at, ok: st.ok, source: st.source, stillRunning: warmer.status().running });
    },
  });
  try {
    const a = warmer.run("manual", { concurrency: 4, retryDelayMs: 1 });
    const b = warmer.run("scheduled", { concurrency: 1 });
    assert.equal(warmer.status().running, true);
    const [ra, rb] = await Promise.all([a, b]);
    assert.equal(ra, rb, "the second caller joins the first run");
    assert.ok(peak > 1 && peak <= 4, `ran up to 4 at once (peak ${peak})`);
    const st = warmer.status();
    assert.equal(st.running, false);
    assert.equal(st.done, st.total);
    assert.equal(st.failed.length, 0);
    assert.equal(finished.length, 1, "told once per run");
    assert.deepEqual(finished[0], { finished_at: st.finished_at, ok: st.ok, source: "manual", stillRunning: true }, "recorded before the status shows it finished");
    assert.ok(seen.includes("/api/v1/emails/monthly-pending/5 manual"), "per-company breakdowns too, fetched as manual");
    assert.ok(seen.includes("/api/v1/pricelists/currencies/options manual"), "option lists the tabs load on open");
    assert.ok(seen.includes("/api/v1/pricelists/43 manual") && seen.includes("/api/v1/pricelists/44 manual"), "each price list's detail");
  } finally {
    await app.close();
  }
});

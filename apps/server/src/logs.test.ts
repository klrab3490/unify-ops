import { test } from "node:test";
import assert from "node:assert/strict";
import { LogBuffer } from "./logs.ts";

test("keeps recent lines newest first, skips routine request lines, and caps its size", () => {
  const logs = new LogBuffer(3);
  logs.add(JSON.stringify({ level: 30, time: 1, msg: "incoming request" }));
  logs.add("not json");
  for (let i = 1; i <= 4; i++) logs.add(JSON.stringify({ level: i % 2 ? 40 : 30, time: i, msg: `m${i}` }));
  assert.deepEqual(logs.list().map((e) => e.msg), ["m4", "m3", "m2"]);
  assert.deepEqual(logs.list({ minLevel: "warn" }).map((e) => e.msg), ["m3"]);
  logs.add(JSON.stringify({ level: 50, msg: "boom", err: { message: "socket hang up" } }));
  assert.equal(logs.list({ minLevel: "error" })[0]?.detail, "socket hang up");
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { withRetry } from "./safety.ts";
import { parseServerConfig } from "./config.ts";

test("writes are attempted exactly once, even with a retry policy", async () => {
  let calls = 0;
  await assert.rejects(
    withRetry(
      "write",
      async () => {
        calls++;
        throw new Error("timeout");
      },
      { attempts: 5, backoffMs: 0 },
    ),
  );
  assert.equal(calls, 1);
});

test("reads retry until they succeed", async () => {
  let calls = 0;
  const value = await withRetry(
    "read",
    async () => {
      calls++;
      if (calls < 3) throw new Error("flaky");
      return "ok";
    },
    { attempts: 3, backoffMs: 0 },
  );
  assert.equal(value, "ok");
  assert.equal(calls, 3);
});

test("server config validates MCP server entries", () => {
  assert.deepEqual(parseServerConfig({}).mcpServers, []);
  assert.throws(() => parseServerConfig({ mcpServers: [{ id: "x", label: "X", transport: "http", url: "nope" }] }));
  const cfg = parseServerConfig({
    mcpServers: [{ id: "odoo", label: "Odoo", transport: "stdio", command: "python" }],
  });
  assert.equal(cfg.mcpServers[0]?.id, "odoo");
});

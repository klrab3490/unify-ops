import assert from "node:assert/strict";
import { test } from "node:test";
import { isCrossSiteWrite } from "./same-origin.ts";

const h = (o: Record<string, string>) => new Headers(o);

test("another website can't make the proxy send a write", () => {
  assert.equal(isCrossSiteWrite("POST", h({ host: "127.0.0.1:5000", origin: "https://evil.example" })), true);
  assert.equal(isCrossSiteWrite("POST", h({ host: "127.0.0.1:5000", "sec-fetch-site": "cross-site" })), true);
  assert.equal(isCrossSiteWrite("DELETE", h({ host: "127.0.0.1:5000", "sec-fetch-site": "same-site", origin: "http://127.0.0.1:6000" })), true);
  assert.equal(isCrossSiteWrite("POST", h({ host: "127.0.0.1:5000", origin: "null" })), true);
  assert.equal(isCrossSiteWrite("POST", h({ origin: "http://127.0.0.1:5000" })), true, "no host to compare against");
});

test("the app's own pages, reads and non-browser clients still work", () => {
  assert.equal(isCrossSiteWrite("POST", h({ host: "127.0.0.1:5000", origin: "http://127.0.0.1:5000", "sec-fetch-site": "same-origin" })), false);
  assert.equal(isCrossSiteWrite("PUT", h({ host: "internal:3000", "x-forwarded-host": "ops.example.com", origin: "https://ops.example.com" })), false);
  assert.equal(isCrossSiteWrite("GET", h({ host: "127.0.0.1:5000", origin: "https://evil.example" })), false);
  assert.equal(isCrossSiteWrite("POST", h({ host: "127.0.0.1:5000" })), false, "curl sends neither header");
});

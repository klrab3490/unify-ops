import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { buildApp } from "./app.ts";
import { TempStore } from "./cache.ts";
import { canonicalPath } from "./legacy.ts";

/** An Odoo Ops backend with "require login" on and one user. */
async function backend(requireLogin: boolean) {
  const server = createServer(async (req, res) => {
    let raw = "";
    for await (const c of req) raw += c;
    res.setHeader("content-type", "application/json");
    if (req.url === "/api/v1/setup/config") return res.end(JSON.stringify({ require_login: requireLogin, users: [{ username: "sam" }] }));
    if (req.url === "/api/v1/setup/login") {
      const { username, password } = JSON.parse(raw) as { username: string; password: string };
      if (username === "sam" && password === "pw") {
        return res.end(JSON.stringify({ authenticated: true, user: { username: "sam", display_name: "Sam", role: "admin" }, message: "Signed in as Sam" }));
      }
      res.statusCode = 401;
      return res.end(JSON.stringify({ detail: "Invalid username or password." }));
    }
    res.end(JSON.stringify({ customers: ["secret balances"] }));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, close: () => { server.closeAllConnections(); server.close(); } };
}

async function app(legacyUrl: string, dir?: string) {
  const dataDir = dir ?? (await mkdtemp(path.join(tmpdir(), "unify-sess-")));
  return buildApp({ host: "127.0.0.1", port: 0, corsOrigins: [], dataDir, config: { mcpServers: [] }, legacyOdoo: { url: legacyUrl, apiKey: "k" } });
}

test("with login required, no data is served until the user signs in", async () => {
  const be = await backend(true);
  const a = await app(be.url);
  try {
    for (const url of ["/api/v1/emails/audit-outstanding", "/api/sources", "/api/summary", "/api/v1/setup/config"]) {
      const res = await a.inject({ method: "GET", url });
      assert.equal(res.statusCode, 401, url);
      assert.doesNotMatch(res.body, /secret balances/);
    }
    assert.equal((await a.inject({ method: "GET", url: "/api/health" })).statusCode, 200);
    assert.deepEqual((await a.inject({ method: "GET", url: "/api/session" })).json(), { login_required: true, user: null, sign_in_unavailable: false });

    assert.equal((await a.inject({ method: "POST", url: "/api/session", payload: { username: "sam", password: "no" } })).statusCode, 401);
    const signin = (await a.inject({ method: "POST", url: "/api/session", payload: { username: "sam", password: "pw" } })).json();
    assert.equal(signin.user.username, "sam");
    const headers = { "x-unify-session": signin.session_token };

    assert.equal((await a.inject({ method: "GET", url: "/api/session", headers })).json().user.display_name, "Sam");
    const data = await a.inject({ method: "GET", url: "/api/v1/legacy-example", headers });
    assert.equal(data.statusCode, 200);
    assert.match(data.body, /secret balances/);
    assert.equal((await a.inject({ method: "GET", url: "/api/v1/legacy-example", headers: { "x-unify-session": "made-up" } })).statusCode, 401);

    await a.inject({ method: "DELETE", url: "/api/session", headers });
    assert.equal((await a.inject({ method: "GET", url: "/api/sources", headers })).statusCode, 401, "signed out");
  } finally {
    await a.close();
    be.close();
  }
});

test("without login required, pages load as before", async () => {
  const be = await backend(false);
  const a = await app(be.url);
  try {
    assert.equal((await a.inject({ method: "GET", url: "/api/sources" })).statusCode, 200);
    assert.deepEqual((await a.inject({ method: "GET", url: "/api/session" })).json(), { login_required: false, user: null, sign_in_unavailable: false });
  } finally {
    await a.close();
    be.close();
  }
});

test("legacy paths are compared the way the backend routes them", () => {
  assert.equal(canonicalPath("/api/v1/setup/install%2Dupdate/"), "/api/v1/setup/install-update");
  assert.equal(canonicalPath("/API/v1//setup/%2569nstall-update"), "/api/v1/setup/install-update");
});

test("a fetch that started before its source was edited isn't stored", async () => {
  const store = new TempStore(await mkdtemp(path.join(tmpdir(), "unify-cache-")));
  let release!: () => void;
  const slow = store.read("src", "k", true, () => new Promise<{ v: string }>((r) => (release = () => r({ v: "old db" }))));
  await new Promise((r) => setImmediate(r));
  await store.clear("src");
  release();
  assert.equal((await slow).v, "old db", "the caller still gets its answer");
  assert.equal(await store.get("src", "k"), null, "but it isn't stored for the edited source");
  const fresh = await store.read("src", "k", false, async () => ({ v: "new db" }));
  assert.equal(fresh.v, "new db");
});

test("an encoded or doubled-slash path can't skip sign-in", async () => {
  const be = await backend(true);
  const a = await app(be.url);
  try {
    for (const url of ["/%61pi/v1/legacy-example", "/api/v1/%6cegacy-example", "//api/v1/legacy-example", "/api/./v1/legacy-example", "/API/v1/legacy-example"]) {
      const res = await a.inject({ method: "GET", url });
      assert.notEqual(res.statusCode, 200, url);
      assert.doesNotMatch(res.body, /secret balances/, url);
    }
    assert.equal((await a.inject({ method: "GET", url: "/api/v1/%E0%A4%A" })).statusCode, 400, "undecodable");
  } finally {
    await a.close();
    be.close();
  }
});

test("while the sign-in backend is down, the last policy it confirmed stays; if it never answered, nobody is locked out", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "unify-sess-"));
  const be = await backend(true);
  const first = await app(be.url, dir);
  await first.inject({ method: "GET", url: "/api/session" }); // the backend confirms: sign-in required
  await first.close();
  be.close();

  const down = "http://127.0.0.1:9"; // nothing listens here
  const later = await app(down, dir);
  try {
    const s = (await later.inject({ method: "GET", url: "/api/session" })).json();
    assert.equal(s.login_required, true, "still required");
    assert.equal(s.sign_in_unavailable, true, "and the UI can say why sign-in fails");
    assert.equal((await later.inject({ method: "GET", url: "/api/sources" })).statusCode, 401);
  } finally {
    await later.close();
  }

  const fresh = await app(down);
  try {
    assert.equal((await fresh.inject({ method: "GET", url: "/api/session" })).json().login_required, false);
    assert.equal((await fresh.inject({ method: "GET", url: "/api/sources" })).statusCode, 200, "the Odoo pages still work");
  } finally {
    await fresh.close();
  }
});

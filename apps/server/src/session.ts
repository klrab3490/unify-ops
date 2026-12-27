import { randomBytes } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { isInternal } from "./daily-refresh.ts";

/**
 * Sign-in for Unify Ops' own screens. When the Odoo Ops backend has "require login"
 * on (and at least one user), every /api route needs a session token issued here
 * after that backend accepts the username and password. Before, the login screen
 * only hid the page in the browser while the data was still served to anyone.
 *
 * The token travels in the x-unify-session header (the UI proxy strips cookies and
 * Authorization), lives in memory and expires after SESSION_TTL_MS.
 */
export const SESSION_HEADER = "x-unify-session";
const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const POLICY_TTL_MS = 30_000;

/** Reachable without a session; everything else under /api needs one when login is required. */
const PUBLIC = new Set(["/api/health", "/api/session", "/api/v1/health", "/api/v1/setup/version"]);

export interface SignedInUser {
  username: string;
  display_name: string;
  role: string;
  created_at?: string;
}

export interface SessionOptions {
  legacyUrl?: string;
  legacyApiKey?: string;
  /** Where the last sign-in policy the backend confirmed is kept, so a restart while it's down keeps it. */
  dataDir?: string;
}

/**
 * The path Fastify will actually route: percent-decoded, with duplicate slashes and
 * dot segments resolved. null when it can't be decoded (the request is refused).
 */
export function routedPath(url: string): string | null {
  const raw = url.split("?")[0] ?? "";
  let decoded: string;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    return null;
  }
  return new URL(decoded.replace(/\\/g, "/").replace(/\/{2,}/g, "/"), "http://x").pathname;
}

export async function registerSessions(app: FastifyInstance, opts: SessionOptions): Promise<void> {
  const sessions = new Map<string, { user: SignedInUser; expires: number }>();
  let policy: { required: boolean; at: number } | null = null;
  const policyFile = opts.dataDir ? path.join(opts.dataDir, "sign-in-policy.json") : null;
  /** Last answer the backend actually gave (survives restarts); null if it never answered. */
  let confirmed: boolean | null = null;
  if (policyFile) {
    try {
      confirmed = Boolean((JSON.parse(await readFile(policyFile, "utf8")) as { required?: boolean }).required);
    } catch {
      confirmed = null;
    }
  }
  let backendReachable = true;

  const legacy = (path: string, init: RequestInit = {}) =>
    fetch(new URL(path, opts.legacyUrl), {
      ...init,
      redirect: "manual",
      headers: {
        "content-type": "application/json",
        ...(opts.legacyApiKey ? { authorization: `Bearer ${opts.legacyApiKey}` } : {}),
      },
      signal: AbortSignal.timeout(15_000),
    });

  /**
   * Whether sign-in is required. While the backend can't be asked, the last policy it
   * confirmed stays in force; if it has never answered, nothing requires sign-in, since
   * no sign-in could succeed anyway and the Odoo pages don't depend on that backend.
   */
  async function loginRequired(): Promise<boolean> {
    if (!opts.legacyUrl) return false;
    if (policy && Date.now() - policy.at < POLICY_TTL_MS) return policy.required;
    let required = confirmed ?? false;
    try {
      const res = await legacy("/api/v1/setup/config");
      if (res.ok) {
        const cfg = (await res.json()) as { require_login?: boolean; users?: unknown[] };
        required = Boolean(cfg.require_login) && (cfg.users?.length ?? 0) > 0;
        backendReachable = true;
        if (required !== confirmed) {
          confirmed = required;
          if (policyFile) {
            await mkdir(path.dirname(policyFile), { recursive: true });
            await writeFile(policyFile, JSON.stringify({ required }), { mode: 0o600 }).catch(() => {});
          }
        }
      } else {
        backendReachable = false;
      }
    } catch {
      backendReachable = false;
    }
    policy = { required, at: Date.now() };
    return required;
  }

  function userFor(req: FastifyRequest): SignedInUser | null {
    const token = req.headers[SESSION_HEADER];
    if (typeof token !== "string" || !token) return null;
    const s = sessions.get(token);
    if (!s) return null;
    if (s.expires < Date.now()) {
      sessions.delete(token);
      return null;
    }
    return s.user;
  }

  app.addHook("onRequest", async (req, reply) => {
    // Judge the path Fastify will route, not the raw URL: "/%61pi/v1/…" is "/api/v1/…".
    const routed = routedPath(req.url);
    if (routed === null) return reply.code(400).send({ detail: "Malformed URL." });
    if (PUBLIC.has(routed)) return;
    if (isInternal(req)) return; // the daily auto-fetch, made by this server to itself
    if (!(await loginRequired())) return;
    if (!userFor(req)) return reply.code(401).send({ detail: "Sign in to continue.", login_required: true });
  });

  app.get("/api/session", async (req) => {
    const required = await loginRequired();
    return { login_required: required, user: required ? userFor(req) : null, sign_in_unavailable: required && !backendReachable };
  });

  app.post<{ Body: { username?: string; password?: string } }>("/api/session", async (req, reply) => {
    if (!opts.legacyUrl) return reply.code(404).send({ detail: "Sign-in isn't set up on this server." });
    const res = await legacy("/api/v1/setup/login", {
      method: "POST",
      body: JSON.stringify({ username: req.body?.username ?? "", password: req.body?.password ?? "" }),
    }).catch(() => null);
    if (!res) return reply.code(502).send({ detail: "The sign-in service is unreachable." });
    const data = (await res.json().catch(() => ({}))) as { user?: SignedInUser; message?: string; detail?: string };
    if (!res.ok || !data.user) return reply.code(401).send({ detail: data.detail || "Invalid username or password." });
    const token = randomBytes(32).toString("base64url");
    sessions.set(token, { user: data.user, expires: Date.now() + SESSION_TTL_MS });
    return { authenticated: true, user: data.user, message: data.message ?? `Signed in as ${data.user.display_name}`, session_token: token };
  });

  app.delete("/api/session", async (req) => {
    const token = req.headers[SESSION_HEADER];
    if (typeof token === "string") sessions.delete(token);
    return { signed_out: true };
  });

  // Login verification goes through POST /api/session so a token can be issued.
  app.post("/api/v1/setup/login", async (_req, reply) => reply.code(404).send({ detail: "Use /api/session to sign in." }));
}

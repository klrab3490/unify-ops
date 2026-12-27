import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { TempStore } from "./cache.ts";

/**
 * Pass-through for the dashboard's /api/v1/* routes to the Odoo Ops Suite backend
 * (Python). It keeps the ported screens working while their data moves to MCP.
 *
 * - The request body is forwarded as raw bytes (JSON, form data, anything).
 * - The caller's Authorization header is replaced with the legacy backend's API key.
 * - Odoo Ops Suite's own self-updater is blocked; Unify Ops ships its own updates.
 * - GET data goes through the temporary store like every other page: the stored copy
 *   is served until a request asks for refresh=true, and any change (POST, PUT,
 *   PATCH, DELETE) clears it.
 */
export { LEGACY_SCOPE } from "./cache.ts";
import { LEGACY_SCOPE } from "./cache.ts";
/** Never stored: settings, health and version answers must always be current. */
const UNCACHED = [/^\/api\/v1\/setup(\/|$)/, /^\/api\/v1\/health$/];
const BLOCKED_PREFIXES = ["/api/v1/setup/install-update"];

/**
 * The path as the Python backend will route it: decoded, slashes collapsed, no
 * trailing slash, lower-cased. Blocking on the raw path missed "install-update/"
 * and "install%2Dupdate".
 */
export function canonicalPath(rawPath: string): string {
  let p = rawPath;
  for (let i = 0; i < 3; i++) {
    try {
      const next = decodeURIComponent(p);
      if (next === p) break;
      p = next;
    } catch {
      break;
    }
  }
  return p.replace(/\\/g, "/").replace(/\/{2,}/g, "/").replace(/\/+$/, "").toLowerCase() || "/";
}

function blocked(rawPath: string): boolean {
  const p = canonicalPath(rawPath);
  return BLOCKED_PREFIXES.some((b) => p === b || p.startsWith(`${b}/`));
}
const VERSION_PATH = "/api/v1/setup/version";
const FORWARD_REQUEST_HEADERS = ["accept", "content-type", "accept-language"];
const FORWARD_RESPONSE_HEADERS = ["content-type", "content-disposition", "cache-control"];

export interface LegacyOdooOptions {
  url?: string;
  apiKey?: string;
  timeoutMs?: number;
  store?: TempStore;
  /** Called after a successful change, to drop every page copy (ported pages too) that may now be stale. */
  invalidate?: () => Promise<void>;
}

function wantsRefresh(query: URLSearchParams): boolean {
  return ["refresh", "force_refresh"].some((k) => ["true", "1"].includes((query.get(k) ?? "").toLowerCase()));
}

/** Path plus query without the refresh flags, so a refresh replaces the copy normal reads use. */
function storeKey(path: string, query: URLSearchParams): string {
  const q = new URLSearchParams([...query].filter(([k]) => k !== "refresh" && k !== "force_refresh").sort(([a], [b]) => a.localeCompare(b)));
  return `${path}?${q.toString()}`;
}

export async function registerLegacyOdoo(app: FastifyInstance, opts: LegacyOdooOptions): Promise<void> {
  await app.register(async (scope) => {
    // Keep bodies as raw bytes in this scope so they are forwarded untouched.
    scope.removeAllContentTypeParsers();
    scope.addContentTypeParser("*", { parseAs: "buffer", bodyLimit: 25 * 1024 * 1024 }, (_req, body, done) => {
      done(null, body);
    });

    scope.all("/api/v1/*", async (req: FastifyRequest, reply: FastifyReply) => {
      const path = req.url.split("?")[0] ?? "";
      if (!opts.url) {
        return reply.code(503).send({ detail: "The Odoo backend is not configured for this Unify Ops server." });
      }
      if (blocked(path)) {
        return reply.code(403).send({ detail: "Updates are handled by Unify Ops itself." });
      }

      const target = new URL(req.url, opts.url);
      const canonical = canonicalPath(path);
      const cacheable = req.method === "GET" && opts.store && !UNCACHED.some((re) => re.test(canonical));
      const key = storeKey(canonical, target.searchParams);
      if (cacheable && !wantsRefresh(target.searchParams)) {
        const hit = await opts.store!.get<{ body: string; type: string }>(LEGACY_SCOPE, key);
        if (hit) {
          return reply
            .code(200)
            .header("content-type", hit.data.type)
            .header("x-unify-cache", "stored")
            .header("x-unify-fetched-at", hit.fetched_at)
            .send(hit.data.body);
        }
      }
      const headers = new Headers();
      for (const name of FORWARD_REQUEST_HEADERS) {
        const value = req.headers[name];
        if (typeof value === "string") headers.set(name, value);
      }
      if (opts.apiKey) headers.set("authorization", `Bearer ${opts.apiKey}`);

      const hasBody = req.method !== "GET" && req.method !== "HEAD" && Buffer.isBuffer(req.body);
      const generation = opts.store?.generationOf(LEGACY_SCOPE) ?? 0;
      let upstream: Response;
      try {
        upstream = await fetch(target, {
          method: req.method,
          headers,
          // A followed redirect would replay the request (with the API key) to a path we never checked.
          redirect: "manual",
          body: hasBody ? new Uint8Array(req.body as Buffer) : undefined,
          signal: AbortSignal.timeout(opts.timeoutMs ?? 120_000),
        });
      } catch (err) {
        req.log.warn({ err, target: target.origin }, "legacy Odoo backend unreachable");
        return reply.code(502).send({ detail: "The Odoo backend is unreachable." });
      }

      for (const name of FORWARD_RESPONSE_HEADERS) {
        const value = upstream.headers.get(name);
        if (value) reply.header(name, value);
      }
      reply.code(upstream.status);

      // A change made through any page makes every stored copy suspect.
      if (req.method !== "GET" && req.method !== "HEAD" && upstream.ok) await (opts.invalidate ? opts.invalidate() : opts.store?.clear(LEGACY_SCOPE));

      const type = upstream.headers.get("content-type") ?? "";
      if (cacheable && upstream.status === 200 && type.includes("application/json")) {
        const body = await upstream.text();
        const stored = await opts.store!.setIfCurrent(LEGACY_SCOPE, key, { body, type }, generation);
        reply.header("x-unify-cache", "live");
        if (stored) reply.header("x-unify-fetched-at", stored.fetched_at);
        return reply.send(body);
      }

      if (canonicalPath(path) === VERSION_PATH && upstream.ok) {
        // Hide Odoo Ops Suite's update banner inside Unify Ops.
        const data = (await upstream.json()) as Record<string, unknown>;
        return { ...data, update_available: false, is_windows_app: false, update_check_enabled: false };
      }
      return reply.send(Buffer.from(await upstream.arrayBuffer()));
    });
  });
}

import type { NextRequest } from "next/server";
import { isCrossSiteWrite } from "@/lib/same-origin";

/**
 * Forwards /api/* to the dedicated Unify Ops server (apps/server).
 * BACKEND_URL and UNIFY_API_TOKEN are read at request time, so one build works
 * against a local server (desktop) or a remote one (website / shared server),
 * and the token is added here on the server, never exposed to the browser.
 */
const HOP_BY_HOP = new Set(["connection", "keep-alive", "transfer-encoding", "upgrade", "host", "content-length"]);

async function proxy(req: NextRequest, ctx: RouteContext<"/api/[...path]">): Promise<Response> {
  const backend = process.env.BACKEND_URL;
  if (!backend) {
    return Response.json({ error: "BACKEND_URL is not configured" }, { status: 503 });
  }
  if (isCrossSiteWrite(req.method, req.headers)) {
    return Response.json({ error: "Cross-site request refused" }, { status: 403 });
  }
  const { path } = await ctx.params;
  const target = new URL(`/api/${path.map(encodeURIComponent).join("/")}`, backend);
  target.search = req.nextUrl.search;

  const headers = new Headers();
  req.headers.forEach((value, key) => {
    if (!HOP_BY_HOP.has(key) && key !== "authorization" && key !== "cookie") headers.set(key, value);
  });
  if (process.env.UNIFY_API_TOKEN) headers.set("authorization", `Bearer ${process.env.UNIFY_API_TOKEN}`);

  const hasBody = req.method !== "GET" && req.method !== "HEAD";
  try {
    const res = await fetch(target, {
      method: req.method,
      headers,
      body: hasBody ? await req.arrayBuffer() : undefined,
      cache: "no-store",
    });
    const out = new Headers(res.headers);
    for (const h of HOP_BY_HOP) out.delete(h);
    out.delete("content-encoding");
    return new Response(res.body, { status: res.status, headers: out });
  } catch {
    return Response.json({ error: "Unify Ops server is unreachable" }, { status: 502 });
  }
}

export { proxy as GET, proxy as POST, proxy as PUT, proxy as PATCH, proxy as DELETE };

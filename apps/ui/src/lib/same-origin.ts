/**
 * CSRF guard for the /api proxy. The proxy adds the server's API token to what it forwards, so a
 * request that changes something must come from this app's own pages, not from another website
 * open in the same browser.
 *
 * Browsers send `Sec-Fetch-Site` and/or `Origin` on cross-site POST/PUT/PATCH/DELETE and a page
 * can't forge them. A request with neither comes from a non-browser client (curl, the server's
 * own scripts), which can't be driven by another website, so it is let through.
 */
const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

export function isCrossSiteWrite(method: string, headers: Headers): boolean {
  if (SAFE_METHODS.has(method.toUpperCase())) return false;

  const site = headers.get("sec-fetch-site");
  if (site && site !== "same-origin" && site !== "none") return true;

  const origin = headers.get("origin");
  if (!origin) return false;
  if (origin === "null") return true;
  const host = headers.get("x-forwarded-host")?.split(",")[0]?.trim() || headers.get("host");
  try {
    return !host || new URL(origin).host.toLowerCase() !== host.toLowerCase();
  } catch {
    return true;
  }
}

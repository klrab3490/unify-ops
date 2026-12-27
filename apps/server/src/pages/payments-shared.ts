import type { FastifyRequest } from "fastify";

/** Odoo many2one values come back as [id, name] or false. */
export const m2oId = (v: unknown): number | null => (Array.isArray(v) && typeof v[0] === "number" ? v[0] : null);
export const m2oName = (v: unknown): string | null => (Array.isArray(v) && v.length >= 2 ? String(v[1]) : null);
export const num = (v: unknown): number => (typeof v === "number" ? v : Number(v) || 0);
export const str = (v: unknown): string | null => (typeof v === "string" && v ? v : null);
export const round2 = (n: number) => Math.round(n * 100) / 100;

/** A stable cache key from the request's query string, ignoring refresh flags. */
export function queryKey(prefix: string, req: FastifyRequest): string {
  const q = Object.entries((req.query ?? {}) as Record<string, unknown>)
    .filter(([k, v]) => k !== "refresh" && k !== "force_refresh" && v !== undefined && v !== "")
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${k}=${String(v)}`)
    .join("&");
  return `${prefix}?${q}`;
}

/** A request error the route turns into a 4xx with this message. */
export class PageError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

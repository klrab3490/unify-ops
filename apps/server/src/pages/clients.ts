import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { OdooPage, PageDeps, Rec } from "./odoo.ts";
import { odooError } from "./odoo.ts";

/**
 * Client list export: one row per company contact (clients and vendors), in the
 * column order the user's address book uses.
 */

export const CLIENT_COLUMNS = [
  "Company Name",
  "Address Line 1",
  "Address Line 2",
  "City",
  "Emirate",
  "PO Box",
  "Country",
  "VAT",
  "Email",
  "Mobile",
  "Client or Vendor",
] as const;

export type ClientRow = Record<(typeof CLIENT_COLUMNS)[number], string>;
export type ClientKind = "all" | "client" | "vendor";
export const ROLES = ["Client", "Vendor"] as const;
export type Role = (typeof ROLES)[number];
/** A row with its Odoo contact id, and whether Client or Vendor was set in Unify Ops. */
export type ClientEntry = { id: number; row: ClientRow; odoo_role: Role; role_set: boolean };

const FIELDS = ["name", "street", "street2", "city", "state_id", "zip", "country_id", "vat", "email", "mobile", "phone"];

const text = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const label = (v: unknown) => (Array.isArray(v) && typeof v[1] === "string" ? v[1] : "");

/** Odoo names UAE emirates like "Ajman (AE)"; the export wants "Ajman". */
function emirate(state: unknown): string {
  return label(state).replace(/\s*\([A-Z]{2}\)$/, "");
}

/**
 * Every company is either a client or a vendor: a vendor is a company you have vendor
 * bills from (Odoo's Bills, any state, grouped by company); everyone else is a client.
 */
async function vendorIds(odoo: OdooPage): Promise<Set<number>> {
  const groups = await odoo.group("account.move", ["commercial_partner_id"], [], [["move_type", "=", "in_invoice"]], { limit: 5000 });
  const ids = new Set<number>();
  for (const g of groups) {
    const p = g.commercial_partner_id;
    if (Array.isArray(p) && typeof p[0] === "number") ids.add(p[0]);
  }
  return ids;
}

/** Companies only (Odoo's "Is a Company"), never individual people. */
const COMPANIES: unknown[] = [["is_company", "=", true]];

export function toClientRow(r: Rec, role: Role = "Client"): ClientRow {
  return {
    "Company Name": text(r.name),
    "Address Line 1": text(r.street),
    "Address Line 2": text(r.street2),
    City: text(r.city),
    Emirate: emirate(r.state_id),
    "PO Box": text(r.zip),
    Country: label(r.country_id),
    VAT: text(r.vat),
    Email: text(r.email),
    // Many contacts keep their mobile number in Phone; use it when Mobile is empty.
    Mobile: text(r.mobile) || text(r.phone),
    "Client or Vendor": role,
  };
}

/** Every client and vendor, with Client or Vendor as set in Unify Ops where it was. */
export async function clientEntries(odoo: OdooPage, roles: Record<string, Role> = {}): Promise<ClientEntry[]> {
  const [recs, vendors] = await Promise.all([
    odoo.searchAll("res.partner", COMPANIES, { fields: FIELDS, order: "name, id" }),
    vendorIds(odoo),
  ]);
  return recs.map((r) => {
    const odooRole: Role = vendors.has(r.id) ? "Vendor" : "Client";
    // Only Client or Vendor counts; anything else saved earlier is ignored.
    const set = ROLES.includes(roles[String(r.id)] as Role) ? roles[String(r.id)] : undefined;
    return { id: r.id, row: toClientRow(r, set ?? odooRole), odoo_role: odooRole, role_set: !!set };
  });
}

/** Applies Client or Vendor as set in Unify Ops on top of what Odoo says. */
export function withRoles(entries: ClientEntry[], roles: Record<string, Role>): ClientEntry[] {
  return entries.map((e) => {
    const set = ROLES.includes(roles[String(e.id)] as Role) ? roles[String(e.id)] : undefined;
    return set
      ? { ...e, row: { ...e.row, "Client or Vendor": set }, role_set: true }
      : { ...e, row: { ...e.row, "Client or Vendor": e.odoo_role }, role_set: false };
  });
}

export function filterByRole(entries: ClientEntry[], kind: ClientKind): ClientEntry[] {
  if (kind === "all") return entries;
  const want = kind === "client" ? "Client" : "Vendor";
  return entries.filter((e) => e.row["Client or Vendor"] === want);
}

/** Kept for callers that only need rows. */
export async function clientRows(odoo: OdooPage, kind: ClientKind, roles: Record<string, Role> = {}): Promise<ClientRow[]> {
  return filterByRole(await clientEntries(odoo, roles), kind).map((e) => e.row);
}

/** Client or Vendor as set in Unify Ops, per source; Odoo isn't changed. */
export class RoleStore {
  private readonly file: string;
  private queue: Promise<unknown> = Promise.resolve();
  constructor(dataDir: string, sourceId: string) {
    this.file = path.join(dataDir, "clients", sourceId.replace(/[^\w.-]/g, "_"), "roles.json");
  }
  async read(): Promise<Record<string, Role>> {
    try {
      return JSON.parse(await readFile(this.file, "utf8")) as Record<string, Role>;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return {};
      throw err;
    }
  }
  update(fn: (roles: Record<string, Role>) => void): Promise<Record<string, Role>> {
    const run = this.queue.then(async () => {
      const roles = await this.read();
      fn(roles);
      await mkdir(path.dirname(this.file), { recursive: true });
      const tmp = `${this.file}.${randomUUID()}.tmp`;
      await writeFile(tmp, JSON.stringify(roles, null, 2), { mode: 0o600 });
      await rename(tmp, this.file);
      return roles;
    });
    this.queue = run.catch(() => undefined);
    return run;
  }
}

/** RFC 4180 CSV with a BOM, so Excel opens Arabic names and accents correctly. */
/**
 * Spreadsheets run a cell that starts with = + - @ (or a tab/CR) as a formula, so a contact
 * named "=HYPERLINK(…)" would execute when the CSV is opened. Such cells get a leading
 * apostrophe. Phone numbers and plain numbers ("+971 56 …", "-120.50") can't hold a formula
 * and are left as they are.
 */
export function neutralizeFormula(v: string): string {
  if (!/^[=+\-@\t\r]/.test(v)) return v;
  if (/^[+-]?[\d\s().-]+$/.test(v)) return v;
  return `'${v}`;
}

export function toCsv(rows: ClientRow[]): string {
  const cell = (raw: string) => {
    const v = neutralizeFormula(raw);
    return /[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
  };
  const lines = [CLIENT_COLUMNS.join(","), ...rows.map((r) => CLIENT_COLUMNS.map((c) => cell(r[c])).join(","))];
  return "\uFEFF" + lines.join("\r\n") + "\r\n";
}

export async function registerClientPages(app: FastifyInstance, deps: PageDeps): Promise<void> {
  // Find a client or vendor by name, email or VAT (for placing clients in Debtors / Creditors).
  app.get<{ Querystring: { q?: string } }>("/api/clients/search", async (req, reply) => {
    const q = (req.query.q ?? "").trim();
    if (q.length < 2) return { clients: [] };
    const odoo = deps.odoo(req, reply);
    if (!odoo) return reply;
    try {
      const rows = await deps.cached(req, reply, `client-search:${q.toLowerCase()}`, () =>
        odoo.search(
          "res.partner",
          [...COMPANIES, "|", "|", ["name", "ilike", q], ["email", "ilike", q], ["vat", "ilike", q]],
          { fields: ["name", "email"], limit: 20, order: "name" },
        ));
      return { clients: rows.map((r) => ({ id: r.id, name: text(r.name), email: text(r.email), role: "" })) };
    } catch (err) {
      return odooError(reply, err);
    }
  });

  const roleStores = new Map<string, RoleStore>();
  const roleStore = (sourceId: string) => {
    let r = roleStores.get(sourceId);
    if (!r) roleStores.set(sourceId, (r = new RoleStore(deps.dataDir, sourceId)));
    return r;
  };

  // Set Client or Vendor for clients: { roles: { "<contact id>": "Client" | "Vendor" | null } }.
  // null goes back to what Odoo says.
  app.put<{ Body: { roles?: Record<string, unknown> } }>("/api/clients/roles", async (req, reply) => {
    const sourceId = deps.sourceId();
    if (!deps.odoo(req, reply) || !sourceId) return reply;
    const body = req.body?.roles;
    if (!body || typeof body !== "object" || Array.isArray(body)) return reply.code(400).send({ detail: "roles must map contact ids to Client or Vendor." });
    for (const [k, v] of Object.entries(body)) {
      if (!/^[1-9]\d*$/.test(k) || (v !== null && !ROLES.includes(v as Role))) {
        return reply.code(400).send({ detail: "roles must map contact ids to Client, Vendor, or null." });
      }
    }
    const roles = await roleStore(sourceId).update((r) => {
      for (const [k, v] of Object.entries(body)) {
        if (v === null) delete r[k];
        else r[k] = v as Role;
      }
    });
    return { roles };
  });

  app.get<{ Querystring: { type?: string; format?: string; limit?: string; refresh?: string } }>("/api/clients/export", async (req, reply) => {
    const kind = (req.query.type ?? "all") as ClientKind;
    if (!["all", "client", "vendor"].includes(kind)) return reply.code(400).send({ detail: "type must be all, client or vendor." });
    const format = req.query.format ?? "csv";
    if (!["csv", "json"].includes(format)) return reply.code(400).send({ detail: "format must be csv or json." });
    const odoo = deps.odoo(req, reply);
    const sourceId = deps.sourceId();
    if (!odoo || !sourceId) return reply;
    try {
      // Odoo's data is stored like other pages; roles set here are applied on top, so they show at once.
      const roles = await roleStore(sourceId).read();
      const base = await deps.cached(req, reply, "clients:all", () => clientEntries(odoo));
      const entries = filterByRole(withRoles(base, roles), kind);
      if (format === "json") {
        const limit = req.query.limit ? Math.max(1, Number(req.query.limit) || 0) : entries.length;
        return { columns: CLIENT_COLUMNS, roles: ROLES, total: entries.length, rows: entries.slice(0, limit) };
      }
      const stamp = new Date().toISOString().slice(0, 10);
      const name = kind === "all" ? "clients-and-vendors" : kind === "client" ? "clients" : "vendors";
      return reply
        .header("content-type", "text/csv; charset=utf-8")
        .header("content-disposition", `attachment; filename="${name}-${stamp}.csv"`)
        .send(toCsv(entries.map((e) => e.row)));
    } catch (err) {
      return odooError(reply, err);
    }
  });
}

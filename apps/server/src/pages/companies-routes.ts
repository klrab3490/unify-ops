import type { FastifyInstance } from "fastify";
import type { OdooPage, PageDeps, Rec } from "./odoo.ts";
import { odooError } from "./odoo.ts";

// Company details (Odoo Ops Suite routers/companies.py).

const COMPANY_FIELDS = [
  "id", "name", "email", "phone", "mobile", "website", "vat", "company_registry",
  "street", "street2", "city", "zip", "state_id", "country_id", "currency_id",
];
/** What the company form may change. */
const EDITABLE = new Set(COMPANY_FIELDS.filter((f) => f !== "id" && f !== "currency_id"));

/** Odoo versions differ (e.g. `mobile`); ask only for fields this Odoo has and report the rest as null. */
async function companyFields(odoo: OdooPage): Promise<string[]> {
  const known = await odoo.fields("res.company");
  return COMPANY_FIELDS.filter((f) => f === "id" || f in known);
}

function clean(rec: Rec): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const f of COMPANY_FIELDS) out[f] = rec[f] === false || rec[f] === undefined ? null : rec[f];
  return out;
}

function logoMime(b64: string): string {
  if (b64.startsWith("/9j/")) return "image/jpeg";
  if (b64.startsWith("PHN2") || b64.startsWith("PD94bWwg")) return "image/svg+xml";
  if (b64.startsWith("UklGR")) return "image/webp";
  return "image/png";
}

export function registerCompanies(app: FastifyInstance, deps: PageDeps) {
  app.get("/api/v1/companies", async (req, reply) => {
    const odoo = deps.odoo(req, reply);
    if (!odoo) return reply;
    try {
      return await deps.cached(req, reply, "companies", async () => {
        const rows = await odoo.search("res.company", [], { fields: await companyFields(odoo), order: "id asc", limit: 200 });
        return rows.map(clean);
      });
    } catch (err) {
      return odooError(reply, err);
    }
  });

  // The signed-in user's company logo. Never fails: the navbar just shows no logo.
  app.get("/api/v1/companies/logo", async (req, reply) => {
    const none = { company_name: null, logo_data_url: null };
    if (!deps.sourceId()) return none;
    const odoo = deps.odoo(req, reply);
    if (!odoo) return reply;
    try {
      return await deps.cached(req, reply, "companies/logo", async () => {
        const c = await odoo.company({ includeLogo: true });
        const logo = c.logo_png_base64;
        return { company_name: c.name || null, logo_data_url: logo ? `data:${logoMime(logo)};base64,${logo}` : null };
      });
    } catch (err) {
      req.log.debug({ err }, "company logo unavailable");
      return none;
    }
  });

  app.get<{ Querystring: { country_id?: string } }>("/api/v1/companies/metadata/locations", async (req, reply) => {
    const odoo = deps.odoo(req, reply);
    if (!odoo) return reply;
    const countryId = Number(req.query.country_id);
    try {
      return await deps.cached(req, reply, `companies/locations?${Number.isInteger(countryId) && countryId > 0 ? countryId : ""}`, async () => {
        const [countries, states] = await Promise.all([
          odoo.search("res.country", [], { fields: ["id", "name", "code"], order: "name asc", limit: 250 }),
          odoo.search("res.country.state", Number.isInteger(countryId) && countryId > 0 ? [["country_id", "=", countryId]] : [], {
            fields: ["id", "name", "code"], order: "name asc", limit: 300,
          }),
        ]);
        const item = (r: Rec) => ({ id: r.id, name: String(r.name ?? ""), code: typeof r.code === "string" && r.code ? r.code : null });
        return { countries: countries.map(item), states: states.map(item) };
      });
    } catch (err) {
      return odooError(reply, err);
    }
  });

  app.get<{ Params: { company_id: string } }>("/api/v1/companies/:company_id", async (req, reply) => {
    const id = Number(req.params.company_id);
    if (!Number.isInteger(id) || id <= 0) return reply.code(422).send({ detail: "company_id must be a positive number." });
    const odoo = deps.odoo(req, reply);
    if (!odoo) return reply;
    try {
      const rec = await deps.cached(req, reply, `companies/${id}`, async () => {
        const rows = await odoo.search("res.company", [["id", "=", id]], { fields: await companyFields(odoo), limit: 1 });
        return rows[0] ? clean(rows[0]) : null;
      });
      return rec ?? reply.code(404).send({ detail: `Company with ID ${id} not found.` });
    } catch (err) {
      return odooError(reply, err);
    }
  });

  app.put<{ Params: { company_id: string }; Body: Record<string, unknown> }>("/api/v1/companies/:company_id", async (req, reply) => {
    const id = Number(req.params.company_id);
    if (!Number.isInteger(id) || id <= 0) return reply.code(422).send({ detail: "company_id must be a positive number." });
    const body = req.body && typeof req.body === "object" ? req.body : {};
    const unknown = Object.keys(body).filter((k) => !EDITABLE.has(k));
    if (unknown.length) return reply.code(422).send({ detail: `These fields can't be changed: ${unknown.join(", ")}.` });
    if ("name" in body && !String(body.name ?? "").trim()) return reply.code(400).send({ detail: "Company name cannot be empty." });
    const odoo = deps.odoo(req, reply);
    if (!odoo) return reply;
    try {
      const fields = await companyFields(odoo);
      if (!(await odoo.search("res.company", [["id", "=", id]], { fields: ["id"], limit: 1 })).length) {
        return reply.code(404).send({ detail: `Company with ID ${id} not found.` });
      }
      // Odoo clears a field with false, not null.
      const vals = Object.fromEntries(Object.entries(body).filter(([k]) => fields.includes(k)).map(([k, v]) => [k, v ?? false]));
      if (Object.keys(vals).length) {
        await odoo.update("res.company", [id], vals);
        await deps.invalidate();
      }
      const rows = await odoo.search("res.company", [["id", "=", id]], { fields, limit: 1 });
      return clean(rows[0]!);
    } catch (err) {
      return odooError(reply, err);
    }
  });
}

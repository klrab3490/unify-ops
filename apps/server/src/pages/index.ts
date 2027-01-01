import type { FastifyInstance } from "fastify";
import type { PageDeps, PageModule } from "./odoo.ts";
import { registerSoaPages } from "./soa.ts";
import { registerPricelistPages } from "./pricelists.ts";
import { registerPaymentsReportCompanyPages } from "./payments.ts";
import { registerClientPages } from "./clients.ts";
import { registerBulkEmailPages } from "./bulk-email.ts";
import { registerBankCashPages } from "./bank-cash.ts";

/** The pages ported from the Odoo Ops Suite backend, now served from the built-in Odoo MCP server. */
const MODULES: PageModule[] = [registerSoaPages, registerPricelistPages, registerPaymentsReportCompanyPages, registerClientPages, registerBulkEmailPages, registerBankCashPages];

export async function registerPages(app: FastifyInstance, deps: PageDeps): Promise<void> {
  for (const register of MODULES) await register(app, deps);
}

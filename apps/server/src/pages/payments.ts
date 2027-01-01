import type { FastifyInstance } from "fastify";
import type { PageDeps, Rec } from "./odoo.ts";
import { odooError } from "./odoo.ts";
import { registerCompanies } from "./companies-routes.ts";
import { registerProductReport } from "./report-product.ts";
import { m2oId, m2oName, num, round2, str } from "./payments-shared.ts";

/**
 * Unmapped payments, product report, company details and backend health, served from
 * the built-in Odoo MCP server (ported from the Odoo Ops Suite backend).
 */
export async function registerPaymentsReportCompanyPages(app: FastifyInstance, deps: PageDeps): Promise<void> {
  registerUnmappedPayments(app, deps);
  registerProductReport(app, deps);
  registerCompanies(app, deps);
  registerHealth(app, deps);
}

// ─── Unmapped payments (routers/unmapped_payments.py) ─────────────────────────

function registerUnmappedPayments(app: FastifyInstance, deps: PageDeps) {
  // Customer payments and credits on receivable accounts not yet matched to invoices.
  app.get("/api/v1/payments/unmapped", async (req, reply) => {
    const odoo = deps.odoo(req, reply);
    if (!odoo) return reply;
    try {
      return await deps.cached(req, reply, "payments/unmapped", async () => {
        // Every unreconciled credit and every open invoice line: totals must cover all of them.
        const credits = await odoo.searchAll(
          "account.move.line",
          [
            ["account_type", "=", "asset_receivable"],
            ["credit", ">", 0],
            ["parent_state", "!=", "cancel"],
            "|", ["amount_residual", "!=", 0], ["reconciled", "=", false],
          ],
          {
            fields: ["id", "name", "payment_id", "move_id", "partner_id", "credit", "amount_residual", "date", "parent_state", "ref", "journal_id", "currency_id"],
            order: "date desc",
          },
        );
        const partnerIds = [...new Set(credits.map((c) => m2oId(c.partner_id)).filter((x): x is number => x !== null))];
        const [partners, openLines] = partnerIds.length
          ? await Promise.all([
              odoo.read("res.partner", partnerIds, ["name", "email", "city"]),
              odoo.searchAll(
                "account.move.line",
                [
                  ["partner_id", "in", partnerIds],
                  ["account_type", "=", "asset_receivable"],
                  ["debit", ">", 0],
                  ["parent_state", "=", "posted"],
                  ["reconciled", "=", false],
                ],
                { fields: ["id", "move_id", "partner_id", "name", "date", "debit", "amount_residual", "ref", "currency_id"], order: "date asc" },
              ),
            ])
          : [[], []];
        const partnerMap = new Map(partners.map((p) => [p.id, p]));
        const moveIds = [...new Set(openLines.map((l) => m2oId(l.move_id)).filter((x): x is number => x !== null))];
        const moves = new Map(
          (await odoo.read("account.move", moveIds, ["name", "invoice_date", "amount_total", "amount_residual", "payment_state"])).map((m) => [m.id, m]),
        );

        const candidates = new Map<number, unknown[]>(partnerIds.map((id) => [id, []]));
        for (const l of openLines) {
          const pid = m2oId(l.partner_id);
          if (pid === null || !candidates.has(pid)) continue;
          const mid = m2oId(l.move_id) ?? 0;
          const m = moves.get(mid) ?? ({} as Partial<Rec>);
          candidates.get(pid)!.push({
            id: mid,
            name: str(m.name) ?? m2oName(l.move_id) ?? str(l.name),
            invoice_date: str(m.invoice_date) ?? str(l.date),
            amount_total: num(m.amount_total) || num(l.debit),
            amount_residual: num(m.amount_residual) || num(l.amount_residual),
            payment_state: str(m.payment_state) ?? "not_paid",
            currency_id: m2oId(l.currency_id) ?? 128,
            currency_name: m2oName(l.currency_id) ?? "AED",
            debit_line_id: l.id,
          });
        }

        let unmappedTotal = 0;
        let receivedTotal = 0;
        let withCandidates = 0;
        const seen = new Set<number>();
        const payments = credits.map((c) => {
          const total = num(c.credit);
          const residual = num(c.amount_residual);
          const unmapped = residual !== 0 ? Math.abs(residual) : total;
          const pid = m2oId(c.partner_id);
          const p = pid !== null ? partnerMap.get(pid) : undefined;
          const cands = pid !== null ? (candidates.get(pid) ?? []) : [];
          if (cands.length) withCandidates += 1;
          if (pid !== null) seen.add(pid);
          unmappedTotal += unmapped;
          receivedTotal += total;
          return {
            id: c.id,
            payment_id: m2oId(c.payment_id),
            payment_name: m2oName(c.payment_id),
            move_id: m2oId(c.move_id) ?? c.id,
            move_name: m2oName(c.move_id) ?? str(c.name) ?? "Journal Entry",
            date: str(c.date) ?? "",
            partner_id: pid,
            partner_name: m2oName(c.partner_id) ?? "Unassigned Customer",
            partner_email: str(p?.email),
            partner_city: str(p?.city),
            total_amount: round2(total),
            unmapped_amount: round2(unmapped),
            allocated_amount: round2(Math.max(0, total - unmapped)),
            journal_id: m2oId(c.journal_id),
            journal_name: m2oName(c.journal_id),
            currency_id: m2oId(c.currency_id) ?? 128,
            currency_name: m2oName(c.currency_id) ?? "AED",
            reference: str(c.ref),
            state: str(c.parent_state) ?? "posted",
            has_candidate_invoices: cands.length > 0,
            candidate_invoices: cands,
          };
        });
        return {
          summary: {
            total_unmapped_count: payments.length,
            total_unmapped_amount: round2(unmappedTotal),
            total_received_amount: round2(receivedTotal),
            customers_with_unmapped: seen.size,
            payments_with_open_invoices_count: withCandidates,
          },
          payments,
        };
      });
    } catch (err) {
      return odooError(reply, err);
    }
  });

  app.post<{ Body: { payment_move_line_id?: unknown; invoice_move_line_ids?: unknown } }>("/api/v1/payments/reconcile", async (req, reply) => {
    const paymentId = Number(req.body?.payment_move_line_id);
    const rawIds = Array.isArray(req.body?.invoice_move_line_ids) ? req.body.invoice_move_line_ids : [];
    if (!Number.isInteger(paymentId) || paymentId <= 0) return reply.code(422).send({ detail: "payment_move_line_id must be a line id." });
    const ids = [...new Set(rawIds.map(Number))];
    if (!ids.length) return reply.code(400).send({ detail: "At least one target invoice move line ID must be provided." });
    if (!ids.every((i) => Number.isInteger(i) && i > 0)) return reply.code(422).send({ detail: "invoice_move_line_ids must be line ids." });
    const odoo = deps.odoo(req, reply);
    if (!odoo) return reply;
    const fields = ["id", "name", "credit", "debit", "amount_residual", "reconciled", "move_id", "partner_id"];
    try {
      const [payment] = await odoo.search("account.move.line", [["id", "=", paymentId]], { fields, limit: 1 });
      if (!payment) return reply.code(404).send({ detail: `Payment move line #${paymentId} not found.` });
      const debits = await odoo.search("account.move.line", [["id", "in", ids]], { fields, limit: ids.length });
      if (!debits.length) return reply.code(404).send({ detail: "None of the specified invoice move lines were found." });
      const found = new Set(debits.map((d) => d.id));
      const missing = ids.filter((i) => !found.has(i)).sort((a, b) => a - b);
      if (missing.length) return reply.code(404).send({ detail: `Invoice move line(s) not found: [${missing.join(", ")}].` });
      // Odoo only checks the accounts match; guard against another customer's or settled lines.
      if (payment.reconciled) return reply.code(400).send({ detail: `Payment move line #${paymentId} is already fully reconciled.` });
      const settled = debits.filter((d) => d.reconciled).map((d) => d.id);
      if (settled.length) return reply.code(400).send({ detail: `Invoice move line(s) already fully reconciled: [${settled.join(", ")}].` });
      const partner = m2oId(payment.partner_id);
      if (partner === null) return reply.code(400).send({ detail: "The payment line has no customer; assign a partner in Odoo before mapping it." });
      const foreign = debits.filter((d) => m2oId(d.partner_id) !== partner).map((d) => d.id);
      if (foreign.length) return reply.code(400).send({ detail: `Invoice move line(s) [${foreign.join(", ")}] belong to a different customer than the payment.` });

      await odoo.action("account.move.line", "reconcile", [paymentId, ...debits.map((d) => d.id)]);
      await deps.invalidate();
      const [after] = await odoo.search("account.move.line", [["id", "=", paymentId]], { fields: ["id", "amount_residual", "reconciled"], limit: 1 });
      return {
        success: true,
        message: `Successfully mapped payment to ${debits.length} invoice(s).`,
        reconciled_pairs_count: debits.length,
        remaining_unmapped_amount: round2(Math.abs(num(after?.amount_residual))),
      };
    } catch (err) {
      return odooError(reply, err);
    }
  });

  // Writes off what's left open on journal items (same partner and account): one posted entry to a
  // write-off account, reconciled with them. Give the account by id or by code.
  app.post<{ Body: { line_ids?: unknown; writeoff_account_id?: unknown; writeoff_account_code?: unknown; date?: unknown; label?: unknown } }>(
    "/api/v1/payments/write-off",
    async (req, reply) => {
      const b = req.body ?? {};
      const ids = Array.isArray(b.line_ids) ? [...new Set(b.line_ids.map(Number))] : [];
      if (!ids.length || !ids.every((i) => Number.isInteger(i) && i > 0)) return reply.code(422).send({ detail: "line_ids must be journal item ids." });
      if (b.date !== undefined && (typeof b.date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(b.date))) return reply.code(422).send({ detail: "date is YYYY-MM-DD." });
      if (b.label !== undefined && typeof b.label !== "string") return reply.code(422).send({ detail: "label must be text." });
      const odoo = deps.odoo(req, reply);
      if (!odoo) return reply;
      try {
        let accountId = Number(b.writeoff_account_id);
        if (!Number.isInteger(accountId) || accountId <= 0) {
          const code = typeof b.writeoff_account_code === "string" ? b.writeoff_account_code.trim() : "";
          if (!code) return reply.code(422).send({ detail: "Give writeoff_account_id or writeoff_account_code." });
          const [acc] = await odoo.search("account.account", [["code", "=", code]], { fields: ["id"], limit: 1 });
          if (!acc) return reply.code(404).send({ detail: `No account with code ${code}.` });
          accountId = acc.id;
        }
        const result = await odoo.writeOff({ line_ids: ids, writeoff_account_id: accountId, date: b.date as string | undefined, label: b.label as string | undefined });
        await deps.invalidate();
        return { success: true, ...result };
      } catch (err) {
        return odooError(reply, err);
      }
    },
  );

  // Deletes a draft entry, or cancels it when Odoo won't delete it (e.g. it already has a number).
  app.delete<{ Params: { move_id: string } }>("/api/v1/payments/draft-entry/:move_id", async (req, reply) => {
    const id = Number(req.params.move_id);
    if (!Number.isInteger(id) || id <= 0) return reply.code(422).send({ detail: "move_id must be a positive number." });
    const odoo = deps.odoo(req, reply);
    if (!odoo) return reply;
    try {
      const [move] = await odoo.search("account.move", [["id", "=", id]], { fields: ["id", "name", "state", "move_type", "partner_id"], limit: 1 });
      if (!move) return reply.code(404).send({ detail: `Journal entry #${id} not found in Odoo.` });
      if (move.state !== "draft" && move.state !== "cancel") {
        return reply.code(400).send({ detail: `Only draft entries can be deleted or canceled. Entry #${id} is '${String(move.state)}'.` });
      }
      const name = str(move.name) ?? "";
      try {
        await odoo.remove("account.move", [id]);
        await deps.invalidate();
        return { success: true, action: "deleted", message: `Draft entry #${id} (${name}) was permanently deleted from Odoo.` };
      } catch (unlinkErr) {
        req.log.info({ err: unlinkErr, id }, "delete refused, cancelling the draft instead");
        await odoo.action("account.move", "button_cancel", [id]);
        await deps.invalidate();
        return { success: true, action: "canceled", message: `Draft entry #${id} (${name}) has been canceled and voided in Odoo.` };
      }
    } catch (err) {
      return odooError(reply, err);
    }
  });
}

// ─── Health (routers/health.py) ────────────────────────────────────────────────

function registerHealth(app: FastifyInstance, deps: PageDeps) {
  // Live check of the Odoo source in use; never stored.
  app.get("/api/v1/health", async (req, reply) => {
    const base = { status: "online" as const, app_name: "Unify Ops" };
    if (!deps.sourceId()) {
      return { ...base, odoo: { status: "disconnected", server_version: null, authenticated_uid: null, error: "No Odoo data source is connected." } };
    }
    const odoo = deps.odoo(req, reply);
    if (!odoo) return reply;
    try {
      const [info, company] = await Promise.all([odoo.serverInfo(), odoo.company({ includeLogo: false })]);
      return {
        ...base,
        odoo: { status: "connected", company: company.name, server_version: info.server_version, authenticated_uid: info.uid, error: null },
      };
    } catch (err) {
      return { ...base, odoo: { status: "disconnected", server_version: null, authenticated_uid: null, error: err instanceof Error ? err.message : String(err) } };
    }
  });
}

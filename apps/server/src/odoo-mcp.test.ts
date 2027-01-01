import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { McpClientManager } from "@unify-ops/mcp-core";
import { OdooRpc, createOdooMcpServer } from "./odoo-mcp.ts";
import { callOdoo, fetchSummary } from "./odoo.ts";

/** A tiny Odoo 18 that answers JSON-RPC the way a real one does. */
async function fakeOdoo(): Promise<{ url: string; server: Server; calls: { model: string; method: string; kwargs: Record<string, unknown> }[] }> {
  const calls: { model: string; method: string; kwargs: Record<string, unknown> }[] = [];
  const server = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const { params } = JSON.parse(raw) as { params: { service?: string; method?: string; args?: unknown[] } };
    const reply = (result: unknown) => res.end(JSON.stringify({ jsonrpc: "2.0", id: 1, result }));
    if (req.url === "/web/webclient/version_info") return reply({ server_version: "18.0+e", server_version_info: [18, 0, 0, "final", 0, "e"] });
    if (params.service === "common") {
      const [db, login, key] = params.args as string[];
      return reply(db === "acme" && login === "a@acme.com" && key === "good" ? 7 : false);
    }
    const [, uid, , model, method, args, rawKwargs] = params.args as [string, number, string, string, string, unknown[], Record<string, unknown>];
    assert.equal(uid, 7);
    // Like Odoo 17/18's call_kw: create reads its records from the first positional argument
    // (`args[0]`), so records passed only as vals_list= fail with Python's IndexError.
    if (method === "create" && !args.length) {
      return res.end(JSON.stringify({ jsonrpc: "2.0", id: 1, error: { message: "Odoo Server Error", data: { name: "builtins.IndexError", message: "tuple index out of range" } } }));
    }
    const kwargs = method === "create" ? { vals_list: args[0], ...rawKwargs } : rawKwargs;
    calls.push({ model, method, kwargs });
    if (method === "fields_get") {
      const meta: Record<string, Record<string, { relation?: string }>> = {
        "res.partner": { user_ids: { relation: "res.users" }, country_id: { relation: "res.country" } },
        "res.users": { api_key_ids: { relation: "res.users.apikeys" } },
        "res.country": { code: {} },
      };
      return reply(meta[model] ?? {});
    }
    if (method === "search_read" && model === "res.users") return reply([{ id: 7, company_id: [3, "Acme Gases"] }]);
    if (method === "search_read" && model === "res.company") {
      return reply([{ id: 3, name: "Acme Gases", currency_id: [130, "AED"], vat: "100", logo: "iVBORw0KGgo=", country_id: [2, "UAE"] }]);
    }
    if (method === "search_read" && model === "mail.mail") return reply([{ id: 55, state: "exception", failure_reason: "Connection unexpectedly closed" }]);
    if (method === "search_read") return reply([{ id: 1, currency_id: [130, "AED"] }]);
    if (method === "search_count") return reply(4);
    if (method === "read" && model === "mail.template") return reply([{ id: 12, model: "res.partner" }]);
    if (method === "send_mail") return reply(88);
    if (["create", "write", "unlink", "reconcile", "send"].includes(method)) return reply(method === "create" ? 55 : true);
    if (method === "read_group") {
      return reply([
        { "invoice_date:month": "February 2026", move_type: "out_invoice", amount_untaxed_signed: 1200, amount_tax_signed: 60, __count: 3,
          __range: { "invoice_date:month": { from: "2026-02-01", to: "2026-03-01" } } },
        { "invoice_date:month": "February 2026", move_type: "in_invoice", amount_untaxed_signed: -500, amount_tax_signed: -25, __count: 2,
          __range: { "invoice_date:month": { from: "2026-02-01", to: "2026-03-01" } } },
      ]);
    }
    res.end(JSON.stringify({ jsonrpc: "2.0", id: 1, error: { message: "Odoo Server Error", data: { message: `no ${method}` } } }));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, server, calls };
}

async function connect(url: string, apiKey: string) {
  const creds = { url, db: "acme", login: "a@acme.com", apiKey };
  const manager = new McpClientManager([]);
  await manager.upsertLocalServer("odoo", "Odoo", () => createOdooMcpServer(new OdooRpc(creds), creds));
  return manager;
}

test("the built-in Odoo MCP server offers read-only tools and reads Odoo 18", async () => {
  const odoo = await fakeOdoo();
  const manager = await connect(odoo.url, "good");
  try {
    const tools = await manager.listTools("odoo");
    const reads = ["aggregate_records", "company_profile", "count_records", "describe_model", "list_models", "read_records", "search_records", "server_info"];
    const changes = ["create_record", "delete_records", "run_action", "send_email", "send_template_email", "update_records", "upload_attachments", "write_off_lines"];
    assert.deepEqual(tools.filter((t) => t.readOnly).map((t) => t.name).sort(), reads);
    assert.deepEqual(tools.filter((t) => !t.readOnly).map((t) => t.name).sort(), changes, "changes are never marked read-only");
    assert.ok(tools.every((t) => t.description), "every tool says what it does");

    const company = await callOdoo<{ id: number; name: string; logo_png_base64: string; currency: string }>(manager, "odoo", "company_profile", {});
    assert.deepEqual([company.id, company.name, company.currency, company.logo_png_base64], [3, "Acme Gases", "AED", "iVBORw0KGgo="]);

    // Filters may follow relations to readable models.
    await callOdoo(manager, "odoo", "count_records", { model: "res.partner", domain: [["country_id.code", "=", "AE"]] });

    const info = await callOdoo<{ version: number; database: string }>(manager, "odoo", "server_info", {});
    assert.equal(info.version, 18);
    assert.equal(info.database, "acme");

    const summary = await fetchSummary(manager, "odoo", "month", 2026);
    assert.equal(summary.currency, "AED");
    assert.equal(summary.totals.sales, 1200);
    assert.equal(summary.totals.purchase, 500);
    assert.deepEqual([summary.totals.sales_vat, summary.totals.purchase_vat, summary.totals.net_vat], [60, 25, 35]);
    assert.deepEqual([summary.totals.sales_total, summary.totals.purchase_total, summary.totals.net_total], [1260, 525, 735]);
    assert.equal(summary.periods.find((p) => p.key === "2026-02")?.sales_count, 3);
    const group = odoo.calls.find((c) => c.method === "read_group")!;
    assert.equal(group.model, "account.move");
    assert.equal(group.kwargs.lazy, false);
    assert.deepEqual(group.kwargs.fields, ["amount_untaxed_signed:sum", "amount_tax_signed:sum"]);
  } finally {
    await manager.close();
    odoo.server.closeAllConnections();
    odoo.server.close();
  }
});

test("a wrong API key and blocked models come back as readable errors", async () => {
  const odoo = await fakeOdoo();
  const bad = await connect(odoo.url, "nope");
  const good = await connect(odoo.url, "good");
  try {
    await assert.rejects(callOdoo(bad, "odoo", "server_info", {}), /rejected the email or API key/);
    await assert.rejects(callOdoo(good, "odoo", "search_records", { model: "res.users.apikeys" }), /can't be read/);
    await assert.rejects(callOdoo(good, "odoo", "search_records", { model: "ir.config_parameter" }), /can't be read/);
    await assert.rejects(
      callOdoo(good, "odoo", "count_records", { model: "res.partner", domain: [["user_ids.api_key_ids.name", "ilike", "a"]] }),
      /res\.users\.apikeys can't be read/,
    );
    await assert.rejects(callOdoo(good, "odoo", "search_records", { model: "res.partner", fields: ["user_ids.login"] }), /plain field/);
    assert.ok(!odoo.calls.some((c) => c.method !== "fields_get"), "blocked models and paths never reach a search");
  } finally {
    await bad.close();
    await good.close();
    odoo.server.closeAllConnections();
    odoo.server.close();
  }
});

test("an address that isn't Odoo keeps failing, not just the first time", async () => {
  const server = createServer((_req, res) => res.end(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { server_version: "nginx" } })));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const rpc = new OdooRpc({ url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, db: "x", login: "y", apiKey: "z" });
  try {
    await assert.rejects(rpc.version(), /doesn't look like an Odoo server/);
    await assert.rejects(rpc.call("res.partner", "search_count", {}), /doesn't look like an Odoo server/);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test("changes are limited to what pages need", async () => {
  const odoo = await fakeOdoo();
  const manager = await connect(odoo.url, "good");
  try {
    const created = await callOdoo<{ id: number }>(manager, "odoo", "create_record", {
      model: "product.pricelist.item", values: { pricelist_id: 4, fixed_price: 12.5 },
    });
    assert.equal(created.id, 55);
    await callOdoo(manager, "odoo", "update_records", { model: "partner.outstanding", ids: [9], values: { followup_email: false } });
    await callOdoo(manager, "odoo", "run_action", { model: "account.move.line", method: "reconcile", ids: [1, 2] });
    const sent = await callOdoo<{ mail_id: number; attachment_ids: number[] }>(manager, "odoo", "send_email", {
      subject: "Statement", body_html: "<p>Hi</p>", email_to: "ap@client.com",
      attachments: [{ name: "soa.pdf", content_base64: "JVBERi0=", res_model: "res.partner", res_id: 9 }],
    });
    // Odoo's send() doesn't raise when the mail server refuses; the state read afterwards says so.
    assert.deepEqual(sent, { mail_id: 55, attachment_ids: [55], state: "exception", failure_reason: "Connection unexpectedly closed" });
    const tpl = await callOdoo<{ mail_id: number }>(manager, "odoo", "send_template_email", {
      template_id: 12, res_id: 9, email_to: "ap@client.com", email_cc: "sales@acme.com",
      attachments: [{ name: "soa.pdf", content_base64: "JVBERi0=" }],
    });
    assert.equal(tpl.mail_id, 88);
    const sendMail = odoo.calls.find((c) => c.method === "send_mail")!;
    assert.deepEqual(sendMail.kwargs, {
      res_id: 9, force_send: true,
      email_values: { email_to: "ap@client.com", recipient_ids: [], email_cc: "sales@acme.com", attachment_ids: [55] },
    });
    const write = odoo.calls.find((c) => c.method === "write")!;
    assert.deepEqual([write.model, write.kwargs.vals], ["partner.outstanding", { followup_email: false }]);
    assert.ok(odoo.calls.some((c) => c.model === "mail.mail" && c.method === "send"));

    // Scheduled: queued in Odoo with its UTC time and linked to the company, not sent now.
    const sendsBefore = odoo.calls.filter((c) => c.model === "mail.mail" && c.method === "send").length;
    const upload = await callOdoo<{ attachment_ids: number[] }>(manager, "odoo", "upload_attachments", {
      files: [{ name: "rates.pdf", content_base64: "JVBERi0=", mimetype: "application/pdf" }],
    });
    assert.deepEqual(upload.attachment_ids, [55]);
    const when = new Date(Date.now() + 2 * 3600 * 1000);
    const later = await callOdoo<{ scheduled_date: string }>(manager, "odoo", "send_email", {
      subject: "Holiday hours", body_html: "<p>Hi</p>", email_to: "info@client.com",
      attachment_ids: [55], model: "res.partner", res_id: 9, scheduled_at: when.toISOString(),
    });
    const queued = odoo.calls.filter((c) => c.model === "mail.mail" && c.method === "create").at(-1)!;
    const vals = (queued.kwargs.vals_list as Record<string, unknown>[])[0]!;
    assert.equal(later.scheduled_date, when.toISOString().slice(0, 19).replace("T", " "));
    assert.deepEqual([vals.scheduled_date, vals.model, vals.res_id, vals.attachment_ids], [later.scheduled_date, "res.partner", 9, [[6, 0, [55]]]]);
    assert.equal(odoo.calls.filter((c) => c.model === "mail.mail" && c.method === "send").length, sendsBefore, "not sent now");
    await assert.rejects(
      callOdoo(manager, "odoo", "send_email", { subject: "x", body_html: "", email_to: "a@b.co", scheduled_at: "2020-01-01T00:00:00Z" }),
      /already passed/,
    );
    await assert.rejects(
      callOdoo(manager, "odoo", "send_email", { subject: "x", body_html: "", email_to: "a@b.co", scheduled_at: "2099-01-01 09:00" }),
      /time zone/,
    );

    await assert.rejects(callOdoo(manager, "odoo", "update_records", { model: "res.users", ids: [7], values: { login: "x" } }), /doesn't change res\.users/);
    await assert.rejects(callOdoo(manager, "odoo", "delete_records", { model: "res.partner", ids: [9] }), /doesn't delete res\.partner/);
    await assert.rejects(callOdoo(manager, "odoo", "create_record", { model: "ir.config_parameter", values: { key: "x" } }), /can't be read/);
    await assert.rejects(callOdoo(manager, "odoo", "run_action", { model: "res.partner", method: "unlink", ids: [9] }), /doesn't run res\.partner\.unlink/);
    await assert.rejects(callOdoo(manager, "odoo", "update_records", { model: "res.partner", ids: [9], values: { "parent_id.name": "x" } }), /plain field/);
  } finally {
    await manager.close();
    odoo.server.closeAllConnections();
    odoo.server.close();
  }
});

test("write_off_lines posts one balanced entry and reconciles it with the open lines", async () => {
  const calls: { model: string; method: string; args: unknown[]; kwargs: Record<string, unknown> }[] = [];
  let residuals: Record<number, number> = { 21: 0.01, 22: 1124.78, 31: 50 };
  const lines: Record<number, Record<string, unknown>> = {
    21: { id: 21, account_id: [5, "201002 Payables"], partner_id: [9, "Gas Co"], company_id: [1, "Acme"], parent_state: "posted", reconciled: false, move_name: "PBNK1/2026/00309" },
    22: { id: 22, account_id: [5, "201002 Payables"], partner_id: [9, "Gas Co"], company_id: [1, "Acme"], parent_state: "posted", reconciled: false, move_name: "PBNK1/2026/00403" },
    31: { id: 31, account_id: [5, "201002 Payables"], partner_id: [10, "Other"], company_id: [1, "Acme"], parent_state: "posted", reconciled: false, move_name: "PBNK1/2026/00500" },
  };
  const server = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const { params } = JSON.parse(raw) as { params: { service?: string; args?: unknown[] } };
    const reply = (result: unknown) => res.end(JSON.stringify({ jsonrpc: "2.0", id: 1, result }));
    if (req.url === "/web/webclient/version_info") return reply({ server_version: "18.0", server_version_info: [18, 0, 0, "final", 0, ""] });
    if (params.service === "common") return reply(7);
    const [, , , model, method, args, kwargs] = params.args as [string, number, string, string, string, unknown[], Record<string, unknown>];
    calls.push({ model, method, args, kwargs });
    const ids = (args[0] ?? []) as number[];
    if (model === "account.move.line" && method === "read") return reply(ids.filter((i) => lines[i]).map((i) => ({ ...lines[i], amount_residual: residuals[i] ?? 0 })));
    if (model === "account.account" && method === "read") return reply(ids.map((i) => ({ id: i, display_name: i === 5 ? "201002 Payables" : "400035 Write Off", reconcile: i === 5 })));
    // Tax Adjustments sorts first in a real Odoo; the write-off must still go to Miscellaneous.
    if (model === "account.journal") return reply([{ id: 8, code: "TA", name: "Tax Adjustments" }, { id: 3, code: "MISC", name: "Miscellaneous Operations" }]);
    if (model === "account.move" && method === "create") return reply([700]);
    if (model === "account.move" && method === "action_post") return reply(true);
    if (model === "account.move.line" && method === "search_read") return reply([{ id: 701 }]);
    if (model === "account.move.line" && method === "reconcile") {
      residuals = { ...residuals, 21: 0, 22: 0 };
      return reply(true);
    }
    if (model === "account.move" && method === "read") return reply([{ id: 700, name: "MISC/2027/01/0001", state: "posted" }]);
    res.end(JSON.stringify({ jsonrpc: "2.0", id: 1, error: { message: "Odoo Server Error", data: { message: `no ${model}.${method}` } } }));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const manager = await connect(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, "good");
  try {
    const r = await callOdoo<Record<string, unknown>>(manager, "odoo", "write_off_lines", { line_ids: [21, 22], writeoff_account_id: 88, date: "2027-01-01" });
    assert.deepEqual(r, { move_id: 700, move_name: "MISC/2027/01/0001", state: "posted", amount: 1124.79, writeoff_account: "400035 Write Off", remaining_open: 0 });
    const create = calls.find((c) => c.model === "account.move" && c.method === "create")!;
    const vals = (create.args[0] as Record<string, unknown>[])[0]!;
    assert.deepEqual([vals.move_type, vals.journal_id, vals.date], ["entry", 3, "2027-01-01"]);
    const [[, , clear], [, , expense]] = vals.line_ids as [number, number, Record<string, unknown>][];
    // An open debit on payables (overpaid vendor) is cleared by a credit there and a debit to the write-off account.
    assert.deepEqual([clear.account_id, clear.partner_id, clear.debit, clear.credit], [5, 9, 0, 1124.79]);
    assert.deepEqual([expense.account_id, expense.debit, expense.credit], [88, 1124.79, 0]);
    assert.deepEqual(calls.find((c) => c.method === "action_post")!.args[0], [700]);
    assert.deepEqual(calls.find((c) => c.method === "reconcile")!.args[0], [701, 21, 22]);

    const creates = calls.filter((c) => c.method === "create").length;
    await assert.rejects(callOdoo(manager, "odoo", "write_off_lines", { line_ids: [21, 31], writeoff_account_id: 88 }), /same partner/);
    await assert.rejects(callOdoo(manager, "odoo", "write_off_lines", { line_ids: [21], writeoff_account_id: 88 }), /Nothing is left open/);
    await assert.rejects(callOdoo(manager, "odoo", "write_off_lines", { line_ids: [21, 99], writeoff_account_id: 88 }), /don't exist/);
    assert.equal(calls.filter((c) => c.method === "create").length, creates, "nothing created when a check fails");
  } finally {
    await manager.close();
    server.closeAllConnections();
    server.close();
  }
});

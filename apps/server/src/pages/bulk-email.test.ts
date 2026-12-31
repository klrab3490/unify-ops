import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import Fastify from "fastify";
import { TempStore } from "../cache.ts";
import { makePageDeps, type OdooPage, type Rec } from "./odoo.ts";
import { bodyHtml, messageHtml, registerBulkEmailPages, sanitizeEmailHtml, statusFromMail, validateSend, type Campaign } from "./bulk-email.ts";

const companies: Rec[] = [
  { id: 10, name: "Seaview Hotel FZE", email: "accounts@seaview.example; ap@seaview.example" },
  { id: 20, name: "Northwind Trading", email: "info@northwind.example" },
  { id: 30, name: "No Email LLC", email: false },
];
const people: Rec[] = [
  { id: 101, name: "Asha", email: "asha@seaview.example", parent_id: [10, "Seaview Hotel FZE"], function: "Accountant" },
  { id: 201, name: "Omar", email: "omar@northwind.example", parent_id: [20, "Northwind Trading"], function: false },
];

class FakeOdoo {
  calls: { op: string; args: unknown }[] = [];
  mails = new Map<number, { state: string; failure_reason?: string }>();
  failFor = new Set<number>();
  /** Companies whose email Odoo's mail server refuses (Odoo marks it "exception", send() doesn't throw). */
  refuseFor = new Set<number>();
  /** While true, the mail server refuses every send, including retries. */
  serverDown = false;
  private next = 900;
  async searchAll(model: string, domain: unknown[]) {
    this.calls.push({ op: "searchAll", args: [model, domain] });
    return JSON.stringify(domain).includes("parent_id") ? people : companies;
  }
  async group() {
    return [{ commercial_partner_id: [20, "Northwind Trading"], __count: 2 }];
  }
  async uploadAttachments(files: { name: string }[]) {
    this.calls.push({ op: "uploadAttachments", args: files });
    return files.map((_, i) => 500 + i);
  }
  async sendEmail(mail: Parameters<OdooPage["sendEmail"]>[0]) {
    this.calls.push({ op: "sendEmail", args: mail });
    if (this.failFor.has(mail.res_id!)) throw new Error("SMTP refused");
    const id = this.next++;
    const refused = !mail.scheduled_at && (this.serverDown || this.refuseFor.has(mail.res_id!));
    this.mails.set(id, mail.scheduled_at ? { state: "outgoing" } : refused ? { state: "exception", failure_reason: "Connection unexpectedly closed" } : { state: "sent" });
    const m = this.mails.get(id)!;
    return { mail_id: id, attachment_ids: mail.attachment_ids ?? [], ...(mail.scheduled_at ? {} : { state: m.state, failure_reason: m.failure_reason ?? null }) };
  }
  async action(model: string, method: string, ids: number[] = []) {
    this.calls.push({ op: "action", args: [model, method, ids] });
    assert.deepEqual([model, method], ["mail.mail", "send"]);
    for (const id of ids) {
      if (this.mails.get(id)?.state !== "outgoing") continue;
      this.mails.set(id, this.serverDown ? { state: "exception", failure_reason: "Connection unexpectedly closed" } : { state: "sent" });
    }
    return true;
  }
  reads = 0;
  async read(model: string, ids: number[]) {
    assert.equal(model, "mail.mail");
    this.reads++;
    return ids.filter((id) => this.mails.has(id)).map((id) => ({ id, ...this.mails.get(id)! }));
  }
  async update(model: string, ids: number[], values: Record<string, unknown>) {
    this.calls.push({ op: "update", args: [model, ids, values] });
    for (const id of ids) this.mails.set(id, { state: String(values.state) });
    for (const id of ids) if (values.failure_reason === false) delete this.mails.get(id)!.failure_reason;
  }
}

async function setup(odoo = new FakeOdoo()) {
  const dir = await mkdtemp(path.join(tmpdir(), "bulk-email-test-"));
  const app = Fastify();
  const deps = makePageDeps({
    manager: {} as never,
    sources: { activeOdoo: () => ({ id: "src1", label: "Odoo", serverId: "mcp-src1" }) },
    store: new TempStore(dir),
    dataDir: dir,
    odoo: () => odoo as unknown as OdooPage,
  });
  await registerBulkEmailPages(app, deps);
  await app.ready();
  return { app, odoo, dir, close: async () => { await app.close(); await rm(dir, { recursive: true, force: true }); } };
}

async function finished(app: Awaited<ReturnType<typeof setup>>["app"], id: string): Promise<Campaign> {
  for (let i = 0; i < 50; i++) {
    const c = (await app.inject({ url: `/api/bulk-email/campaigns/${id}` })).json().campaign as Campaign;
    if (c.state !== "sending") return c;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error("campaign never finished");
}

const send = (over: Record<string, unknown> = {}) => ({
  subject: "Holiday hours for {company}",
  body: "Dear {company},\n\nWe close on Friday.\nThanks",
  recipients: [
    { partner_id: 10, to: ["accounts@seaview.example"], cc: ["asha@seaview.example", "accounts@seaview.example"] },
    { partner_id: 20, to: ["info@northwind.example"] },
  ],
  confirm_count: 2,
  ...over,
});

test("the message becomes simple HTML with the company's name, escaped", () => {
  assert.equal(
    bodyHtml("Hi {company},\n\nLine one\nline <two>", "A & B"),
    '<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5;color:#1f2937;"><p>Hi A &amp; B,</p><p>Line one<br/>line &lt;two&gt;</p></div>',
  );
});

test("a formatted message keeps bold, italic, lists and links, and nothing else", () => {
  assert.equal(
    sanitizeEmailHtml('<div>Dear <b>{company}</b>,</div><div><br></div><div><i>Closed</i> on <u>1 Jan</u> &amp; <s>2</s></div><ul><li>One</li><li><strong>Two</strong></li></ul><ol><li><em>x</em></li></ol><p>See <a href="https://obaidgases.com/x?a=1&b=2">site</a> or <a href="mailto:info@x.com">mail</a></p>'),
    '<div>Dear <b>{company}</b>,</div><div><br/></div><div><i>Closed</i> on <u>1 Jan</u> &amp; <s>2</s></div><ul><li>One</li><li><strong>Two</strong></li></ul><ol><li><em>x</em></li></ol><p>See <a href="https://obaidgases.com/x?a=1&amp;b=2" target="_blank" rel="noopener">site</a> or <a href="mailto:info@x.com" target="_blank" rel="noopener">mail</a></p>',
  );
  // Scripts, handlers, styles, other tags and javascript: links come out as harmless text.
  const evil = sanitizeEmailHtml('<script>alert(1)</script><b onclick="x()">hi</b><img src=x onerror=alert(1)><a href="javascript:alert(1)">l</a><span style="color:red">s</span><iframe src="//e"></iframe>');
  assert.ok(!/<(script|img|iframe|span)\b/i.test(evil), evil);
  assert.ok(!/<b\s/i.test(evil) && !/href="javascript/i.test(evil), evil);
  assert.ok(evil.includes("&lt;script&gt;alert(1)&lt;/script&gt;"), "shown as text, not dropped silently");
  // Always nests: stray closers ignored, unclosed tags closed, a stray < is text.
  assert.equal(sanitizeEmailHtml("<b>bold <i>both</b> plain</i> 1 < 2"), "<b>bold <i>both</i></b> plain 1 &lt; 2");
  assert.equal(sanitizeEmailHtml("<ul><li>open"), "<ul><li>open</li></ul>");
});

test("the company's name goes into a formatted message escaped", () => {
  assert.equal(
    messageHtml("<p>Dear <b>{company}</b>,</p>", "A & <B>"),
    '<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5;color:#1f2937;"><p>Dear <b>A &amp; &lt;B&gt;</b>,</p></div>',
  );
});

test("a formatted message must have words in it", () => {
  assert.throws(() => validateSend(send({ body: undefined, body_html: "<div><br></div><p>&nbsp; </p>" })), /Write the email's message/);
  assert.equal(validateSend(send({ body: undefined, body_html: "<p><b>Hi</b><script>x</script></p>" })).html, "<p><b>Hi</b>&lt;script&gt;x&lt;/script&gt;</p>");
  assert.equal(validateSend(send({ body: "Hi\n\nthere" })).html, "<p>Hi</p><p>there</p>", "plain text still works");
});

test("Odoo's mail states map to what a send shows", () => {
  const now = Date.parse("2027-01-01T10:00:00Z");
  assert.equal(statusFromMail("sent", null, now), "sent");
  assert.equal(statusFromMail("exception", null, now), "failed");
  assert.equal(statusFromMail("cancel", null, now), "cancelled");
  assert.equal(statusFromMail("outgoing", "2027-01-02T10:00:00Z", now), "scheduled");
  assert.equal(statusFromMail("outgoing", "2026-12-31T10:00:00Z", now), "queued");
});

test("sends are checked before anything goes out", () => {
  const now = Date.parse("2027-01-01T10:00:00Z");
  const bad = (over: Record<string, unknown>, msg: RegExp) => assert.throws(() => validateSend(send(over), now), msg);
  bad({ subject: " " }, /subject/);
  bad({ body: "" }, /message/);
  bad({ recipients: [] }, /at least one company/);
  bad({ confirm_count: 3 }, /type the number of companies this goes to \(2\)/);
  bad({ recipients: [{ partner_id: 10, to: ["not-an-email@"] }], confirm_count: 1 }, /isn't a valid email|at least one address/);
  bad({ recipients: [{ partner_id: 10, to: [] }], confirm_count: 1 }, /at least one address/);
  bad({ recipients: [{ partner_id: 10, to: ["a@b.co"] }, { partner_id: 10, to: ["c@d.co"] }], confirm_count: 2 }, /listed twice/);
  bad({ scheduled_at: "2027-01-01T10:00:30Z" }, /at least a minute/);
  bad({ scheduled_at: "2027-01-05 09:00" }, /valid date/);
  bad({ scheduled_at: "2028-06-01T10:00:00Z" }, /within the next year/);
  bad({ attachments: [{ name: "x.pdf", content_base64: "not base64!" }] }, /name and its file content/);
  bad({ attachments: Array.from({ length: 11 }, (_, i) => ({ name: `${i}.txt`, content_base64: "aGk=" })) }, /at most 10/);
  const ok = validateSend(send({ scheduled_at: "2027-01-05T09:00:00+04:00" }), now);
  assert.equal(ok.scheduled_at, "2027-01-05T05:00:00.000Z");
  assert.deepEqual(ok.recipients[0]!.cc, ["asha@seaview.example"], "an address already in To isn't CC'd too");
});

test("recipients: companies with their addresses and contact people, filtered by role", async () => {
  const { app, close } = await setup();
  try {
    const all = (await app.inject({ url: "/api/clients/recipients?type=all" })).json().companies;
    assert.deepEqual(all.map((c: { id: number }) => c.id), [10, 20, 30]);
    assert.deepEqual(all[0].emails, ["accounts@seaview.example", "ap@seaview.example"]);
    assert.deepEqual(all[0].contacts, [{ id: 101, name: "Asha", email: "asha@seaview.example", function: "Accountant" }]);
    assert.deepEqual(all[2].emails, [], "a company without email is listed, with none");
    const vendors = (await app.inject({ url: "/api/clients/recipients?type=vendor" })).json().companies;
    assert.deepEqual(vendors.map((c: { name: string }) => c.name), ["Northwind Trading"]);
  } finally {
    await close();
  }
});

test("send now: one email per company, linked to it, with shared attachments; a failure is recorded", async () => {
  const odoo = new FakeOdoo();
  odoo.failFor.add(20);
  const { app, close } = await setup(odoo);
  try {
    const big = Buffer.alloc(2 * 1024 * 1024, 7).toString("base64"); // over Fastify's 1 MB default
    const res = await app.inject({ method: "POST", url: "/api/bulk-email", payload: send({ attachments: [{ name: "rates.pdf", content_base64: big, mimetype: "application/pdf" }] }) });
    assert.equal(res.statusCode, 202, res.body);
    const c = await finished(app, res.json().campaign.id);
    assert.equal(odoo.calls.filter((x) => x.op === "uploadAttachments").length, 1, "attachments uploaded once");
    const mails = odoo.calls.filter((x) => x.op === "sendEmail").map((x) => x.args as Parameters<OdooPage["sendEmail"]>[0]);
    assert.equal(mails.length, 2);
    assert.equal(mails[0]!.subject, "Holiday hours for Seaview Hotel FZE");
    assert.equal(mails[0]!.email_to, "accounts@seaview.example");
    assert.equal(mails[0]!.email_cc, "asha@seaview.example");
    assert.deepEqual([mails[0]!.model, mails[0]!.res_id, mails[0]!.attachment_ids, mails[0]!.scheduled_at], ["res.partner", 10, [500], undefined]);
    assert.match(mails[0]!.body_html, /Dear Seaview Hotel FZE,/);
    assert.deepEqual(c.results.map((r) => [r.name, r.status]), [["Seaview Hotel FZE", "sent"], ["Northwind Trading", "failed"]]);
    assert.equal(c.results[1]!.error, "SMTP refused");
    assert.deepEqual(c.attachment_names, ["rates.pdf"]);
  } finally {
    await close();
  }
});

test("a wrong confirmation count or an unknown company sends nothing", async () => {
  const { app, odoo, close } = await setup();
  try {
    const wrong = await app.inject({ method: "POST", url: "/api/bulk-email", payload: send({ confirm_count: 1 }) });
    assert.equal(wrong.statusCode, 400);
    const stranger = await app.inject({ method: "POST", url: "/api/bulk-email", payload: send({ recipients: [{ partner_id: 999, to: ["x@y.co"] }], confirm_count: 1 }) });
    assert.equal(stranger.statusCode, 400);
    assert.match(stranger.json().detail, /aren't companies in the client list/);
    assert.equal(odoo.calls.filter((x) => x.op === "sendEmail" || x.op === "uploadAttachments").length, 0);
  } finally {
    await close();
  }
});

test("scheduled: emails wait in Odoo's queue, show their status, and can be cancelled", async () => {
  const { app, odoo, close } = await setup();
  try {
    const when = new Date(Date.now() + 3 * 3600 * 1000).toISOString();
    const res = await app.inject({ method: "POST", url: "/api/bulk-email", payload: send({ scheduled_at: when }) });
    assert.equal(res.statusCode, 202, res.body);
    const c = await finished(app, res.json().campaign.id);
    const mails = odoo.calls.filter((x) => x.op === "sendEmail").map((x) => x.args as { scheduled_at?: string });
    assert.ok(mails.every((m) => m.scheduled_at === when));
    assert.deepEqual(c.results.map((r) => r.status), ["scheduled", "scheduled"]);

    // Odoo sends one before the user cancels: that one stays sent.
    odoo.mails.set(c.results[0]!.mail_id!, { state: "sent" });
    const list = (await app.inject({ url: "/api/bulk-email/campaigns" })).json().campaigns as Campaign[];
    assert.deepEqual(list[0]!.results.map((r) => r.status), ["sent", "scheduled"]);

    const cancelled = await app.inject({ method: "POST", url: `/api/bulk-email/campaigns/${c.id}/cancel` });
    assert.equal(cancelled.statusCode, 200, cancelled.body);
    const after = cancelled.json().campaign as Campaign;
    assert.equal(after.state, "cancelled");
    assert.deepEqual(after.results.map((r) => r.status), ["sent", "cancelled"]);
    const upd = odoo.calls.find((x) => x.op === "update")!.args as unknown[];
    assert.deepEqual(upd, ["mail.mail", [c.results[1]!.mail_id], { state: "cancel" }]);
  } finally {
    await close();
  }
});

test("a send that went out at once can't be cancelled", async () => {
  const { app, close } = await setup();
  try {
    const res = await app.inject({ method: "POST", url: "/api/bulk-email", payload: send() });
    const c = await finished(app, res.json().campaign.id);
    const r = await app.inject({ method: "POST", url: `/api/bulk-email/campaigns/${c.id}/cancel` });
    assert.equal(r.statusCode, 409);
  } finally {
    await close();
  }
});

test("a send the mail server refused shows as failed with Odoo's reason, and can be retried", async () => {
  const odoo = new FakeOdoo();
  odoo.refuseFor.add(20);
  const { app, close } = await setup(odoo);
  try {
    const res = await app.inject({ method: "POST", url: "/api/bulk-email", payload: send() });
    const c = await finished(app, res.json().campaign.id);
    assert.deepEqual(c.results.map((r) => [r.status, r.error ?? null]), [["sent", null], ["failed", "Connection unexpectedly closed"]]);

    odoo.serverDown = true;
    const still = (await app.inject({ method: "POST", url: `/api/bulk-email/campaigns/${c.id}/send-now` })).json().campaign as Campaign;
    assert.deepEqual(still.results.map((r) => r.status), ["sent", "failed"], "a retry that fails again stays failed");

    odoo.serverDown = false;
    const retried = await app.inject({ method: "POST", url: `/api/bulk-email/campaigns/${c.id}/send-now` });
    assert.equal(retried.statusCode, 200, retried.body);
    const after = retried.json().campaign as Campaign;
    assert.deepEqual(after.results.map((r) => [r.status, r.error ?? null]), [["sent", null], ["sent", null]]);
    const sends = odoo.calls.filter((x) => x.op === "action").map((x) => (x.args as unknown[])[2]);
    assert.deepEqual(sends, [[c.results[1]!.mail_id], [c.results[1]!.mail_id]], "only the failed email is re-sent");
    assert.equal((await app.inject({ method: "POST", url: `/api/bulk-email/campaigns/${c.id}/send-now` })).statusCode, 409, "nothing left to send");
  } finally {
    await close();
  }
});

test("send now: a scheduled send goes out at once", async () => {
  const { app, odoo, close } = await setup();
  try {
    const when = new Date(Date.now() + 3 * 3600 * 1000).toISOString();
    const c = await finished(app, (await app.inject({ method: "POST", url: "/api/bulk-email", payload: send({ scheduled_at: when }) })).json().campaign.id);
    assert.deepEqual(c.results.map((r) => r.status), ["scheduled", "scheduled"]);
    const now = (await app.inject({ method: "POST", url: `/api/bulk-email/campaigns/${c.id}/send-now` })).json().campaign as Campaign;
    assert.deepEqual(now.results.map((r) => r.status), ["sent", "sent"]);
    assert.ok([...odoo.mails.values()].every((m) => m.state === "sent"));
  } finally {
    await close();
  }
});

test("sends recorded as sent before read-back are checked against Odoo once", async () => {
  const { app, odoo, dir, close } = await setup();
  try {
    const c = await finished(app, (await app.inject({ method: "POST", url: "/api/bulk-email", payload: send() })).json().campaign.id);
    assert.ok(c.results.every((r) => r.checked), "new sends are read back");

    // As an older version stored it: "sent" without reading Odoo's state, and Odoo actually refused one.
    const file = path.join(dir, "bulk-email", "src1", "campaigns.json");
    const old = (JSON.parse(await readFile(file, "utf8")) as Campaign[]).map((x) => ({ ...x, results: x.results.map(({ checked: _, ...r }) => r) }));
    await writeFile(file, JSON.stringify(old));
    odoo.mails.set(c.results[1]!.mail_id!, { state: "exception", failure_reason: "Connection unexpectedly closed" });

    const fixed = (await app.inject({ url: "/api/bulk-email/campaigns" })).json().campaigns as Campaign[];
    assert.deepEqual(fixed[0]!.results.map((r) => [r.status, r.error ?? null, r.checked]), [["sent", null, true], ["failed", "Connection unexpectedly closed", true]]);
    const reads = odoo.reads;
    await app.inject({ url: "/api/bulk-email/campaigns" });
    assert.equal(odoo.reads, reads, "settled results aren't read again");
  } finally {
    await close();
  }
});

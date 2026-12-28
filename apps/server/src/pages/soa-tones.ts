import type { ReminderLevel } from "./soa-store.ts";

/**
 * Unify Ops' own wording for each reminder tone, used when no Odoo email template is
 * chosen in SOA settings. Picking the tone on the SOA page is then enough to send.
 * The wording matches the tones shown on the page (apps/ui/src/lib/templates.ts).
 */
interface Tone {
  name: string;
  subject: string;
  intro: string;
  notice?: string;
}

export const TONES: Record<ReminderLevel, Tone> = {
  standard: {
    name: "Standard Statement",
    subject: "Outstanding Statement of Account",
    intro:
      "Please find attached the Outstanding Statement of Account (SOA) as on date, for your kind reference. We kindly request you to review the statement and arrange for the settlement of any pending dues at your earliest convenience.",
  },
  pending_payment: {
    name: "Pending Payment Reminder",
    subject: "Payment Reminder – Pending Invoices",
    intro:
      "We hope this email finds you well. This is a gentle reminder regarding the pending payment on your account as per the attached Statement of Account (SOA). We kindly request you to review the statement and arrange for settlement at your earliest convenience.",
    notice: "REMINDER: Pending Invoices Due for Settlement",
  },
  credit_exceeded: {
    name: "Credit Period Exceeded",
    subject: "Payment Reminder – Invoices Exceeding Credit Period",
    intro:
      "Our records indicate that your account has outstanding invoices that have exceeded the agreed credit period. We kindly request you to review the attached Statement of Account (SOA) and arrange for payment at your earliest convenience to maintain your credit facility in good standing.",
    notice: "NOTICE: Payment Past Due Credit Terms",
  },
  urgent_payment: {
    name: "Urgent Payment Reminder",
    subject: "Urgent Payment Reminder – Overdue Invoices",
    intro:
      "This is an urgent reminder regarding outstanding invoices on your account that remain unpaid past their due dates. We kindly request your prompt attention and immediate arrangement for settlement to bring your account up to date and avoid further credit action.",
    notice: "URGENT REMINDER: Immediate Payment Required for Overdue Invoices",
  },
  urgent_supply_hold: {
    name: "Urgent: Supply Hold Warning",
    subject: "Urgent Payment Reminder – Overdue Account",
    intro:
      "This is an urgent reminder regarding overdue invoices on your account that are significantly past the agreed credit terms. We kindly request you to arrange payment immediately to prevent any interruption to your account and to ensure the continuous supply of products and services.",
    notice: "CRITICAL: Immediate Payment Required to Avoid Supply Suspension",
  },
};

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export function toneFor(level: string | undefined): { level: ReminderLevel; tone: Tone } {
  const l = (level && level in TONES ? level : "standard") as ReminderLevel;
  return { level: l, tone: TONES[l] };
}

/**
 * Subject and HTML body for a tone. The subject always names the Statement of Account,
 * which is also how the delivery audit recognises a statement email.
 */
export function toneEmail(
  level: string | undefined,
  v: { customer: string; company: string; currency: string; outstanding: string; overdue: string | null; statementDate: string; pdfAttached: boolean },
): { name: string; subject: string; body_html: string } {
  const { tone } = toneFor(level);
  const subject = /statement|outstanding/i.test(tone.subject) ? tone.subject : `${tone.subject} – Statement of Account`;
  const row = (label: string, value: string, strong = false) =>
    `<tr><td style="padding:6px 12px 6px 0;color:#475569;">${esc(label)}</td><td style="padding:6px 0;text-align:right;${strong ? "font-weight:600;color:#0f172a;" : "color:#0f172a;"}">${esc(value)}</td></tr>`;
  const body = [
    `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.55;color:#1e293b;max-width:640px;">`,
    tone.notice
      ? `<p style="margin:0 0 16px;padding:10px 14px;border-left:4px solid #b91c1c;background:#fef2f2;color:#991b1b;font-weight:600;">${esc(tone.notice)}</p>`
      : "",
    `<p style="margin:0 0 12px;">Dear ${esc(v.customer)},</p>`,
    `<p style="margin:0 0 16px;">${esc(tone.intro)}</p>`,
    `<table role="presentation" style="border-collapse:collapse;margin:0 0 16px;min-width:280px;">`,
    row("Statement date", v.statementDate),
    row("Total outstanding", `${v.currency} ${v.outstanding}`.trim(), true),
    v.overdue ? row("Overdue", `${v.currency} ${v.overdue}`.trim(), true) : "",
    `</table>`,
    v.pdfAttached ? `<p style="margin:0 0 12px;">The full statement is attached as a PDF.</p>` : "",
    `<p style="margin:0 0 12px;">If you have already made this payment, please share the remittance details so we can update your account.</p>`,
    `<p style="margin:0;">Kind regards,<br/>Accounts Department<br/>${esc(v.company)}</p>`,
    `</div>`,
  ].join("");
  return { name: tone.name, subject, body_html: body };
}

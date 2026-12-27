import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";

/**
 * Local SOA state, one JSON file per concern and per data source (outstanding and
 * partner ids repeat across Odoo databases). Replaces the legacy skipped_accounts.json
 * registry, the SQLite recipient routing table and the hard-coded template ids.
 */

export interface SkippedAccount {
  outstanding_id: number;
  partner_id: number | null;
  name: string;
  email: string | null;
  reason: string;
  skipped_at: string | null;
}

export interface SavedRecipients {
  outstanding_id: number;
  partner_id: number | null;
  customer_name: string;
  to_emails: string[];
  cc_emails: string[];
  updated_at: string;
}

export const REMINDER_LEVELS = ["standard", "pending_payment", "credit_exceeded", "urgent_payment", "urgent_supply_hold"] as const;
export type ReminderLevel = (typeof REMINDER_LEVELS)[number];

export const TO_SOURCES = ["template_default", "saved_routing", "outstanding_email", "partner_email"] as const;

/** How statements are sent: which of the user's own Odoo templates, and who gets them. */
export interface SoaSettings {
  /** The Odoo mail.template used for statements (model res.partner or partner.outstanding). Sends refuse until one is chosen. */
  template_id: number | null;
  /** Optional reminder templates per reminder level (the SOA page's template picker); a level without one uses template_id. */
  level_templates: Partial<Record<ReminderLevel, number | null>>;
  /**
   * Where To comes from when the request doesn't name recipients:
   * - template_default: nothing is passed, so the template's own recipients (partner_to / email_to) apply
   * - saved_routing: the To/CC saved for the account (PUT /api/v1/emails/{id}/emails), else the
   *   account's email on the Outstanding screen (the legacy behaviour)
   * - outstanding_email: the account's email on the Outstanding screen (partner.outstanding.email)
   * - partner_email: the email on the customer's contact (res.partner.email)
   */
  to_source: (typeof TO_SOURCES)[number];
  /** When the source holds several addresses: first goes in To, the rest in CC. Otherwise all go in To. */
  split_extra_to_cc: boolean;
  /** Also send to the customer's invoice address contacts (child contacts of type "invoice"). */
  include_invoice_contacts: boolean;
  /** Always CC these addresses. */
  cc_fixed: string[];
  /** CC the customer's salesperson (the contact's Salesperson user). */
  cc_salesperson: boolean;
  /** Attach Unify Ops' statement PDF: auto = only when the template has no report of its own. */
  attach_pdf: "auto" | "always" | "never";
  /**
   * Debtors / Creditors mapping. Odoo flags each outstanding account as debtor or creditor;
   * when swapped, Unify Ops reads Odoo's "creditor" as Debtors and "debtor" as Creditors.
   */
  partner_type_swapped: boolean;
  /** Clients placed in Debtors or Creditors by hand, by Odoo contact id; these win over the flag. */
  partner_type_overrides: Record<string, { type: "debtor" | "creditor"; name: string }>;
}

export const DEFAULT_SETTINGS: SoaSettings = {
  template_id: null,
  level_templates: {},
  to_source: "saved_routing",
  split_extra_to_cc: true,
  include_invoice_contacts: false,
  cc_fixed: [],
  cc_salesperson: false,
  attach_pdf: "auto",
  partner_type_swapped: false,
  partner_type_overrides: {},
};

async function readJson<T>(file: string, fallback: T): Promise<T> {
  try {
    return JSON.parse(await readFile(file, "utf8")) as T;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return fallback;
    throw new Error(`${path.basename(file)} is damaged. Fix or remove it: ${(err as Error).message}`);
  }
}

async function writeJson(file: string, data: unknown): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${randomUUID()}.tmp`;
  await writeFile(tmp, JSON.stringify(data, null, 2), { mode: 0o600 });
  await rename(tmp, file);
}

/** Serializes read-modify-write per file so concurrent requests don't lose updates. */
const queues = new Map<string, Promise<unknown>>();
function serialized<R>(file: string, fn: () => Promise<R>): Promise<R> {
  const run = (queues.get(file) ?? Promise.resolve()).then(fn);
  queues.set(file, run.catch(() => undefined));
  return run;
}

export class SoaStore {
  private readonly dir: string;
  constructor(dataDir: string, sourceId: string) {
    this.dir = path.join(dataDir, "soa", sourceId.replace(/[^a-zA-Z0-9_-]/g, "_"));
  }
  private f(name: string) {
    return path.join(this.dir, name);
  }
  private async list<T>(name: string): Promise<T[]> {
    const data = await readJson<unknown>(this.f(name), []);
    return Array.isArray(data) ? (data as T[]) : [];
  }
  private updateList<T, R>(name: string, fn: (items: T[]) => { items: T[]; result: R }): Promise<R> {
    const file = this.f(name);
    return serialized(file, async () => {
      const { items, result } = fn(await this.list<T>(name));
      await writeJson(file, items);
      return result;
    });
  }

  // ── Settings ──

  async settings(): Promise<SoaSettings> {
    const s = await readJson<Partial<SoaSettings>>(this.f("settings.json"), {});
    return {
      ...DEFAULT_SETTINGS,
      ...s,
      level_templates: { ...(s.level_templates ?? {}) },
      partner_type_overrides: { ...(s.partner_type_overrides ?? {}) },
    };
  }

  saveSettings(s: SoaSettings): Promise<SoaSettings> {
    const file = this.f("settings.json");
    return serialized(file, async () => {
      await writeJson(file, s);
      return s;
    });
  }

  // ── Skipped accounts ──

  listSkipped() {
    return this.list<SkippedAccount>("skipped-accounts.json");
  }

  static isSkipped(
    list: SkippedAccount[],
    a: { outstanding_id?: number | null; partner_id?: number | null; name?: string | null; followup_email?: unknown },
  ): boolean {
    if (a.followup_email === false) return true;
    const name = a.name?.trim().toLowerCase();
    return list.some(
      (s) =>
        (a.outstanding_id != null && s.outstanding_id === a.outstanding_id) ||
        (a.partner_id != null && s.partner_id === a.partner_id) ||
        (!!name && s.name?.trim().toLowerCase() === name),
    );
  }

  skip(entry: Omit<SkippedAccount, "skipped_at">): Promise<SkippedAccount> {
    return this.updateList<SkippedAccount, SkippedAccount>("skipped-accounts.json", (items) => {
      const full: SkippedAccount = { ...entry, skipped_at: new Date().toISOString() };
      return { items: [...items.filter((i) => i.outstanding_id !== entry.outstanding_id), full], result: full };
    });
  }

  unskip(outstandingId: number): Promise<void> {
    return this.updateList<SkippedAccount, void>("skipped-accounts.json", (items) => ({
      items: items.filter((i) => i.outstanding_id !== outstandingId),
      result: undefined,
    }));
  }

  // ── Saved To/CC routing ──

  async listRecipients(): Promise<SavedRecipients[]> {
    return (await this.list<SavedRecipients>("recipients.json")).sort((a, b) => a.customer_name.localeCompare(b.customer_name));
  }

  async getRecipients(outstandingId: number): Promise<SavedRecipients | null> {
    return (await this.list<SavedRecipients>("recipients.json")).find((r) => r.outstanding_id === outstandingId) ?? null;
  }

  saveRecipients(r: Omit<SavedRecipients, "updated_at">): Promise<SavedRecipients> {
    return this.updateList<SavedRecipients, SavedRecipients>("recipients.json", (items) => {
      const full: SavedRecipients = { ...r, updated_at: new Date().toISOString() };
      return { items: [...items.filter((i) => i.outstanding_id !== r.outstanding_id), full], result: full };
    });
  }
}

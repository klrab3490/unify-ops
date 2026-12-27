"use client";

import React, { useEffect, useMemo, useState } from "react";
import { ChevronDown, Loader2, Mail, X } from "lucide-react";
import { Dialog } from "@/components/Dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  SoaAttachPdf,
  SoaSettings,
  SoaSettingsResponse,
  SoaTemplate,
  SoaToSource,
  fetchSoaSettings,
  fetchSoaTemplates,
  saveSoaSettings,
} from "@/lib/api";
import { REMINDER_TEMPLATES } from "@/lib/templates";
import { ReminderLevel } from "@/types/odoo";

const inputClass =
  "w-full text-[13px] md:text-[13px] rounded-lg bg-slate-50 border-slate-200 shadow-none placeholder:text-slate-400 focus-visible:bg-white";
/** Select needs a non-empty value; this stands for "no template". */
const NONE = "__none";
const toId = (v: string): number | null => (v === NONE ? null : Number(v));

const TO_OPTIONS: { value: SoaToSource; label: string; hint: string }[] = [
  {
    value: "saved_routing",
    label: "Saved recipients for each account",
    hint: "The To and CC saved from the email preview, otherwise the account's email on the outstanding record.",
  },
  { value: "outstanding_email", label: "Email on the outstanding record", hint: "The email field of the account's outstanding record in Odoo." },
  { value: "partner_email", label: "Email on the customer's contact", hint: "The email on the customer in Odoo Contacts." },
  { value: "template_default", label: "Whatever the template says", hint: "Odoo uses the recipients set on the template itself." },
];

const ATTACH_OPTIONS: { value: SoaAttachPdf; label: string }[] = [
  { value: "auto", label: "Only when the template has no report of its own" },
  { value: "always", label: "Always" },
  { value: "never", label: "Never" },
];

const LEVELS = Object.values(REMINDER_TEMPLATES);

const MODEL_LABEL: Record<string, string> = {
  "res.partner": "Contact",
  "partner.outstanding": "Outstanding",
};

function parseEmails(text: string): string[] {
  return text
    .split(/[,;\s]+/)
    .map((e) => e.trim())
    .filter(Boolean);
}

/** Pick the Odoo email template for statements, and how To and CC are filled. */
export function SoaEmailSettingsDialog({
  open,
  onClose,
  onSaved,
}: {
  open: boolean;
  onClose: () => void;
  onSaved?: (r: SoaSettingsResponse) => void;
}) {
  const [settings, setSettings] = useState<SoaSettings | null>(null);
  const [templates, setTemplates] = useState<SoaTemplate[] | null>(null);
  const [showAll, setShowAll] = useState(false);
  const [ccText, setCcText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    let ignore = false;
    fetchSoaSettings()
      .then((r) => {
        if (ignore) return;
        setSettings(r.settings);
        setCcText(r.settings.cc_fixed.join(", "));
      })
      .catch((e: unknown) => !ignore && setError(e instanceof Error ? e.message : String(e)));
    return () => {
      ignore = true;
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    let ignore = false;
    fetchSoaTemplates(showAll)
      .then((r) => !ignore && setTemplates(r.templates))
      .catch((e: unknown) => !ignore && setError(e instanceof Error ? e.message : String(e)));
    return () => {
      ignore = true;
    };
  }, [open, showAll]);

  const usable = useMemo(() => (templates ?? []).filter((t) => t.usable_for_soa), [templates]);
  const chosen = usable.find((t) => t.id === settings?.template_id) ?? null;
  const set = (patch: Partial<SoaSettings>) => setSettings((s) => (s ? { ...s, ...patch } : s));

  const invalidCc = parseEmails(ccText).filter((e) => !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e));

  const save = async () => {
    if (!settings) return;
    setSaving(true);
    setError(null);
    try {
      const r = await saveSoaSettings({ ...settings, cc_fixed: parseEmails(ccText) });
      onSaved?.(r);
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };

  const templateOptions = (
    <>
      {usable.map((t) => (
        <SelectItem key={t.id} value={String(t.id)} className="text-[13px]">
          {t.name} ({MODEL_LABEL[t.model] ?? t.model})
        </SelectItem>
      ))}
    </>
  );

  return (
    <Dialog
      open={open}
      onClose={onClose}
      size="max-w-2xl"
      icon={<Mail className="w-[18px] h-[18px]" />}
      title="Statement email settings"
      description="Statements are sent with one of your Odoo email templates"
      footer={
        <div className="flex items-center justify-end gap-2 w-full">
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={save} disabled={!settings || saving || invalidCc.length > 0}>
            {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
            Save settings
          </Button>
        </div>
      }
    >
      {!settings ? (
        <div className="p-10 flex justify-center text-slate-400">
          {error ? <p className="text-[13px] text-rose-700">{error}</p> : <Loader2 className="w-5 h-5 animate-spin" />}
        </div>
      ) : (
        <div className="px-6 py-5 space-y-6 overflow-y-auto scroll-quiet">
          {/* Template */}
          <section className="space-y-2.5" aria-labelledby="soa-template">
            <div className="flex items-baseline justify-between gap-3">
              <h3 id="soa-template" className="text-[13.5px] font-semibold text-slate-900">
                Statement template
              </h3>
              <Label className="gap-1.5 text-[12px] font-normal text-slate-500 cursor-pointer">
                <Checkbox checked={showAll} onCheckedChange={(v) => setShowAll(v === true)} />
                Show templates for other records
              </Label>
            </div>
            <Select
              value={settings.template_id != null ? String(settings.template_id) : ""}
              onValueChange={(v) => set({ template_id: toId(v) })}
              disabled={!templates}
            >
              <SelectTrigger aria-label="Statement template" className={inputClass}>
                <SelectValue placeholder={templates ? "Choose a template" : "Loading templates…"} />
              </SelectTrigger>
              <SelectContent>{templateOptions}</SelectContent>
            </Select>
            {chosen ? (
              <p className="text-[12px] text-slate-500 leading-snug">
                Subject: <span className="text-slate-700">{chosen.subject || "set by the template"}</span>.{" "}
                {chosen.has_report ? "It attaches its own report." : "It has no report, so Unify Ops attaches the statement PDF."}
              </p>
            ) : (
              <p className="text-[12px] text-amber-700">Statements can&apos;t be sent until a template is chosen.</p>
            )}

            <Collapsible className="group rounded-lg ring-1 ring-slate-200">
              <CollapsibleTrigger asChild>
                <Button variant="ghost" className="w-full justify-between rounded-lg px-3 py-2 h-auto text-[12.5px] font-normal text-slate-700">
                  Different templates per reminder tone
                  <ChevronDown className="size-3.5 text-slate-400 transition-transform group-data-[state=open]:rotate-180" />
                </Button>
              </CollapsibleTrigger>
              <CollapsibleContent className="px-3 pb-3 pt-1 space-y-2">
                <p className="text-[12px] text-slate-500">A tone without its own template uses the statement template.</p>
                {LEVELS.map((l) => (
                  <div key={l.id} className="grid grid-cols-[180px_1fr] items-center gap-3">
                    <span className="text-[12.5px] text-slate-700">{l.name}</span>
                    <Select
                      value={String(settings.level_templates[l.id as ReminderLevel] ?? NONE)}
                      onValueChange={(v) =>
                        set({
                          level_templates: {
                            ...settings.level_templates,
                            [l.id]: toId(v),
                          },
                        })
                      }
                    >
                      <SelectTrigger size="sm" aria-label={`Template for ${l.name}`} className={inputClass}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value={NONE} className="text-[13px]">
                          Same as the statement template
                        </SelectItem>
                        {templateOptions}
                      </SelectContent>
                    </Select>
                  </div>
                ))}
              </CollapsibleContent>
            </Collapsible>
          </section>

          {/* To */}
          <section className="space-y-2.5" aria-labelledby="soa-to">
            <h3 id="soa-to" className="text-[13.5px] font-semibold text-slate-900">
              Send to
            </h3>
            <RadioGroup
              value={settings.to_source}
              onValueChange={(v) => set({ to_source: v as SoaToSource })}
              className="gap-1.5"
              aria-labelledby="soa-to"
            >
              {TO_OPTIONS.map((o) => (
                <Label
                  key={o.value}
                  className={`items-start gap-3 px-3 py-2.5 rounded-lg cursor-pointer ring-1 transition font-normal leading-normal ${
                    settings.to_source === o.value ? "ring-teal-600/50 bg-teal-50/50" : "ring-slate-200 hover:bg-slate-50"
                  }`}
                >
                  <RadioGroupItem value={o.value} className="mt-0.5" />
                  <span>
                    <span className="block text-[13px] font-medium text-slate-800">{o.label}</span>
                    <span className="block text-[12px] text-slate-500 leading-snug">{o.hint}</span>
                  </span>
                </Label>
              ))}
            </RadioGroup>
            <div className="space-y-2 pt-1">
              <Label className="items-start gap-2 text-[13px] font-normal leading-normal text-slate-700 cursor-pointer">
                <Checkbox
                  className="mt-0.5"
                  checked={settings.split_extra_to_cc}
                  disabled={settings.to_source === "template_default"}
                  onCheckedChange={(v) => set({ split_extra_to_cc: v === true })}
                />
                <span>When there are several addresses, send to the first and copy the rest</span>
              </Label>
              <Label className="items-start gap-2 text-[13px] font-normal leading-normal text-slate-700 cursor-pointer">
                <Checkbox
                  className="mt-0.5"
                  checked={settings.include_invoice_contacts}
                  onCheckedChange={(v) => set({ include_invoice_contacts: v === true })}
                />
                <span>
                  Include the customer&apos;s invoice address contacts
                  {settings.to_source === "template_default" && <span className="text-slate-500"> (copied)</span>}
                </span>
              </Label>
            </div>
          </section>

          {/* CC */}
          <section className="space-y-2.5" aria-labelledby="soa-cc">
            <h3 id="soa-cc" className="text-[13.5px] font-semibold text-slate-900">
              Always copy
            </h3>
            <Input
              aria-label="Always copy these addresses"
              className={inputClass}
              value={ccText}
              onChange={(e) => setCcText(e.target.value)}
              placeholder="accounts@yourcompany.com, finance@yourcompany.com"
              aria-invalid={invalidCc.length > 0}
            />
            {invalidCc.length > 0 && (
              <p className="text-[12px] text-rose-700">
                {invalidCc.length === 1 ? `${invalidCc[0]} isn't an email address.` : `${invalidCc.join(", ")} aren't email addresses.`}
              </p>
            )}
            {parseEmails(ccText).length > 0 && invalidCc.length === 0 && (
              <div className="flex flex-wrap gap-1.5">
                {parseEmails(ccText).map((e) => (
                  <Badge key={e} variant="secondary" className="gap-1 pl-2 pr-1 py-0.5 rounded-md bg-slate-100 text-[12px] font-normal text-slate-700">
                    {e}
                    <Button
                      variant="ghost"
                      size="icon-xs"
                      aria-label={`Remove ${e}`}
                      onClick={() => setCcText(parseEmails(ccText).filter((x) => x !== e).join(", "))}
                      className="size-4 rounded hover:bg-slate-200 text-slate-400 hover:text-slate-700"
                    >
                      <X className="w-3 h-3" />
                    </Button>
                  </Badge>
                ))}
              </div>
            )}
            <Label className="items-start gap-2 text-[13px] font-normal leading-normal text-slate-700 cursor-pointer">
              <Checkbox
                className="mt-0.5"
                checked={settings.cc_salesperson}
                onCheckedChange={(v) => set({ cc_salesperson: v === true })}
              />
              <span>Copy the customer&apos;s salesperson</span>
            </Label>
          </section>

          {/* PDF */}
          <section className="space-y-2" aria-labelledby="soa-pdf">
            <h3 id="soa-pdf" className="text-[13.5px] font-semibold text-slate-900">
              Attach the statement PDF
            </h3>
            <Select value={settings.attach_pdf} onValueChange={(v) => set({ attach_pdf: v as SoaAttachPdf })}>
              <SelectTrigger aria-label="Attach the statement PDF" className={inputClass}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {ATTACH_OPTIONS.map((o) => (
                  <SelectItem key={o.value} value={o.value} className="text-[13px]">
                    {o.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </section>

          {error && <p className="text-[12.5px] text-rose-700">{error}</p>}
        </div>
      )}
    </Dialog>
  );
}

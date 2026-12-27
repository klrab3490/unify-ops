"use client";

import React, { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import type { ReminderLevel } from "@/types/odoo";
import { fetchSoaSettings, fetchSoaTemplates, saveSoaSettings, type SoaSettingsResponse, type SoaTemplate } from "@/lib/api";
import { REMINDER_TEMPLATES } from "@/lib/templates";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

/** Words that point an Odoo template at each Unify Ops tone, to suggest the likely match. */
const HINTS: Record<ReminderLevel, RegExp> = {
  standard: /sending|statement/i,
  pending_payment: /pending/i,
  credit_exceeded: /credit period|exceeded|overdue/i,
  urgent_payment: /urgent payment/i,
  urgent_supply_hold: /supply|suspension|hold/i,
};

function suggest(templates: SoaTemplate[], tone: ReminderLevel): SoaTemplate | undefined {
  const usable = templates.filter((t) => t.usable_for_soa);
  return (
    usable.find((t) => t.model === "partner.outstanding" && HINTS[tone].test(t.name)) ??
    usable.find((t) => HINTS[tone].test(t.name)) ??
    usable[0]
  );
}

/**
 * Shown where the email preview would be when no Odoo template is chosen yet: pick one
 * right here instead of going to SOA settings. The first choice becomes the statement
 * template; later ones are saved for the tone being previewed.
 */
export function SoaTemplatePicker({ tone, onSaved }: { tone: ReminderLevel; onSaved: (r: SoaSettingsResponse) => void }) {
  const [templates, setTemplates] = useState<SoaTemplate[] | null>(null);
  const [choice, setChoice] = useState<string>("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let ignore = false;
    fetchSoaTemplates()
      .then((r) => {
        if (ignore) return;
        setTemplates(r.templates);
        const s = suggest(r.templates, tone);
        if (s) setChoice(String(s.id));
      })
      .catch((e: unknown) => !ignore && setError(e instanceof Error ? e.message : String(e)));
    return () => {
      ignore = true;
    };
  }, [tone]);

  const save = async () => {
    if (!choice) return;
    setSaving(true);
    setError(null);
    try {
      const id = Number(choice);
      const current = await fetchSoaSettings();
      const next = current.settings.template_id
        ? { level_templates: { ...current.settings.level_templates, [tone]: id } }
        : { template_id: id };
      onSaved(await saveSoaSettings(next));
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : String(e));
      setSaving(false);
    }
  };

  const toneName = REMINDER_TEMPLATES[tone].name;
  return (
    <div className="max-w-[590px] mx-auto rounded-xl bg-white ring-1 ring-slate-200 p-5 space-y-4">
      <div>
        <h3 className="text-[14px] font-semibold text-slate-900">Choose the Odoo email template</h3>
        <p className="mt-1 text-[13px] text-slate-500">
          &ldquo;{toneName}&rdquo; is the tone in Unify Ops. The email itself comes from one of your Odoo templates, and none is chosen yet.
        </p>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="soa-template-pick" className="text-[12.5px] text-slate-700">
          Odoo template
        </Label>
        {templates === null && !error ? (
          <div className="flex items-center gap-2 text-[13px] text-slate-400">
            <Loader2 className="size-4 animate-spin" /> Loading your Odoo templates
          </div>
        ) : (
          <Select value={choice} onValueChange={setChoice} disabled={!templates?.length}>
            <SelectTrigger id="soa-template-pick" className="w-full bg-white text-[13px]">
              <SelectValue placeholder="No usable template in Odoo" />
            </SelectTrigger>
            <SelectContent>
              {(templates ?? []).filter((t) => t.usable_for_soa).map((t) => (
                <SelectItem key={t.id} value={String(t.id)} className="text-[13px]">
                  {t.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
      </div>
      {error && <p className="text-[12.5px] text-rose-700">{error}</p>}
      <div className="flex justify-end">
        <Button onClick={save} disabled={!choice || saving}>
          {saving && <Loader2 className="animate-spin" />}
          Use this template
        </Button>
      </div>
    </div>
  );
}

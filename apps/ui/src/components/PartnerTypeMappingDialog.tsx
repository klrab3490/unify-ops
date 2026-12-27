"use client";

import React, { useEffect, useMemo, useState } from "react";
import { ArrowLeftRight, Loader2, Search, X } from "lucide-react";
import { Dialog } from "@/components/Dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { ClientMatch, SoaSettings, fetchSoaSettings, saveSoaSettings, searchClients } from "@/lib/api";

type PartnerType = "debtor" | "creditor";
type Overrides = SoaSettings["partner_type_overrides"];

const LABEL: Record<PartnerType, string> = { debtor: "Debtors", creditor: "Creditors" };

function TypeSwitch({ value, onChange }: { value: PartnerType; onChange: (t: PartnerType) => void }) {
  return (
    <ToggleGroup
      type="single"
      spacing={0.5}
      value={value}
      onValueChange={(v) => v && onChange(v as PartnerType)}
      aria-label="List"
      className="p-0.5 rounded-md bg-slate-100"
    >
      {(["debtor", "creditor"] as const).map((t) => (
        <ToggleGroupItem
          key={t}
          value={t}
          className="h-auto min-w-0 px-2 py-1 rounded text-[12px] font-medium text-slate-500 hover:bg-transparent hover:text-slate-800 data-[state=on]:bg-white data-[state=on]:text-slate-900 data-[state=on]:shadow-[0_1px_2px_rgb(15_23_42/0.12)]"
        >
          {LABEL[t]}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}

/** How Odoo's debtor / creditor flag maps onto the Debtors and Creditors lists, plus clients placed by hand. */
export function PartnerTypeMappingDialog({ open, onClose, onSaved }: { open: boolean; onClose: () => void; onSaved: () => void }) {
  const [swapped, setSwapped] = useState<boolean | null>(null);
  const [overrides, setOverrides] = useState<Overrides>({});
  const [query, setQuery] = useState("");
  const [matches, setMatches] = useState<ClientMatch[]>([]);
  const [searching, setSearching] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    let ignore = false;
    fetchSoaSettings()
      .then((r) => {
        if (ignore) return;
        setSwapped(r.settings.partner_type_swapped);
        setOverrides(r.settings.partner_type_overrides ?? {});
      })
      .catch((e: unknown) => !ignore && setError(e instanceof Error ? e.message : String(e)));
    return () => {
      ignore = true;
    };
  }, [open]);

  useEffect(() => {
    const q = query.trim();
    if (q.length < 2) return;
    let ignore = false;
    const t = setTimeout(() => {
      setSearching(true);
      searchClients(q)
        .then((r) => !ignore && setMatches(r))
        .catch((e: unknown) => !ignore && setError(e instanceof Error ? e.message : String(e)))
        .finally(() => !ignore && setSearching(false));
    }, 250);
    return () => {
      ignore = true;
      clearTimeout(t);
    };
  }, [query]);

  const placed = useMemo(
    () => Object.entries(overrides).sort((a, b) => a[1].name.localeCompare(b[1].name)),
    [overrides],
  );
  const shownMatches = query.trim().length < 2 ? [] : matches;

  const place = (c: { id: number; name: string }, type: PartnerType) => setOverrides((o) => ({ ...o, [String(c.id)]: { type, name: c.name } }));
  const unplace = (id: string) =>
    setOverrides((o) => {
      const next = { ...o };
      delete next[id];
      return next;
    });

  const save = async () => {
    if (swapped === null) return;
    setSaving(true);
    setError(null);
    try {
      await saveSoaSettings({
        partner_type_swapped: swapped,
        partner_type_overrides: Object.fromEntries(placed.map(([id, o]) => [id, { type: o.type, name: o.name }])),
      });
      onSaved();
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      size="max-w-xl"
      icon={<ArrowLeftRight className="w-[18px] h-[18px]" />}
      title="Debtors and creditors"
      description="Which accounts appear under Debtors and under Creditors"
      footer={
        <div className="flex items-center justify-end gap-2 w-full">
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={save} disabled={swapped === null || saving}>
            {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
            Save mapping
          </Button>
        </div>
      }
    >
      {swapped === null ? (
        <div className="p-10 flex justify-center text-slate-400">
          {error ? <p className="text-[13px] text-rose-700">{error}</p> : <Loader2 className="w-5 h-5 animate-spin" />}
        </div>
      ) : (
        <div className="px-6 py-5 space-y-6 overflow-y-auto scroll-quiet">
          <section className="space-y-2.5" aria-labelledby="map-flag">
            <h3 id="map-flag" className="text-[13.5px] font-semibold text-slate-900">
              Odoo&apos;s partner type
            </h3>
            <p className="text-[12.5px] text-slate-500 leading-snug">
              Each outstanding account in Odoo is marked Debtor or Creditor. Choose how those marks fill the lists here.
            </p>
            <RadioGroup
              value={swapped ? "swapped" : "as-is"}
              onValueChange={(v) => setSwapped(v === "swapped")}
              className="grid sm:grid-cols-2 gap-2"
              aria-labelledby="map-flag"
            >
              {[
                { value: false, title: "As in Odoo", lines: ["Odoo Debtor → Debtors", "Odoo Creditor → Creditors"] },
                { value: true, title: "Swapped", lines: ["Odoo Creditor → Debtors", "Odoo Debtor → Creditors"] },
              ].map((o) => (
                <Label
                  key={o.title}
                  className={`items-start gap-2.5 px-3 py-2.5 rounded-lg cursor-pointer ring-1 transition font-normal leading-normal ${
                    swapped === o.value ? "ring-teal-600/50 bg-teal-50/50" : "ring-slate-200 hover:bg-slate-50"
                  }`}
                >
                  <RadioGroupItem value={o.value ? "swapped" : "as-is"} className="mt-0.5" />
                  <span>
                    <span className="block text-[13px] font-medium text-slate-800">{o.title}</span>
                    {o.lines.map((l) => (
                      <span key={l} className="block text-[12px] text-slate-500">
                        {l}
                      </span>
                    ))}
                  </span>
                </Label>
              ))}
            </RadioGroup>
          </section>

          <section className="space-y-2.5" aria-labelledby="map-clients">
            <h3 id="map-clients" className="text-[13.5px] font-semibold text-slate-900">
              Clients placed by hand
            </h3>
            <p className="text-[12.5px] text-slate-500 leading-snug">
              These always appear in the list you choose, whatever Odoo says, including clients with no partner type in Odoo.
            </p>

            <div className="relative">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <Input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Find a client by name, email or VAT"
                aria-label="Find a client by name, email or VAT"
                className="pl-9 text-[13px] md:text-[13px] rounded-lg bg-slate-50 border-slate-200 shadow-none placeholder:text-slate-400 focus-visible:bg-white"
              />
              {searching && <Loader2 className="w-4 h-4 animate-spin text-slate-400 absolute right-3 top-1/2 -translate-y-1/2" />}
            </div>

            {shownMatches.length > 0 && (
              <ul className="rounded-lg ring-1 ring-slate-200 divide-y divide-slate-100 max-h-56 overflow-y-auto scroll-quiet">
                {shownMatches.map((c) => {
                  const current = overrides[String(c.id)]?.type;
                  return (
                    <li key={c.id} className="flex items-center justify-between gap-3 px-3 py-2">
                      <span className="min-w-0">
                        <span className="block text-[13px] text-slate-800 truncate">{c.name}</span>
                        {c.email && <span className="block text-[11.5px] text-slate-500 truncate">{c.email}</span>}
                      </span>
                      <span className="flex items-center gap-1 shrink-0">
                        {(["debtor", "creditor"] as const).map((t) => (
                          <Button
                            key={t}
                            size="xs"
                            variant={current === t ? "default" : "outline"}
                            aria-pressed={current === t}
                            onClick={() => place(c, t)}
                            className={`text-[12px] ${current === t ? "bg-slate-900 hover:bg-slate-800 shadow-none" : ""}`}
                          >
                            {current === t ? `In ${LABEL[t]}` : `Add to ${LABEL[t]}`}
                          </Button>
                        ))}
                      </span>
                    </li>
                  );
                })}
              </ul>
            )}
            {query.trim().length >= 2 && !searching && shownMatches.length === 0 && (
              <p className="text-[12.5px] text-slate-500">No client or vendor matches “{query.trim()}”.</p>
            )}

            {placed.length > 0 ? (
              <ul className="rounded-lg ring-1 ring-slate-200 divide-y divide-slate-100">
                {placed.map(([id, o]) => (
                  <li key={id} className="flex items-center justify-between gap-3 px-3 py-2">
                    <span className="text-[13px] text-slate-800 truncate">{o.name}</span>
                    <span className="flex items-center gap-2 shrink-0">
                      <TypeSwitch value={o.type} onChange={(t) => place({ id: Number(id), name: o.name }, t)} />
                      <Button
                        variant="ghost"
                        size="icon-xs"
                        aria-label={`Stop placing ${o.name} by hand`}
                        onClick={() => unplace(id)}
                        className="text-slate-400 hover:text-slate-700"
                      >
                        <X className="w-3.5 h-3.5" />
                      </Button>
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-[12.5px] text-slate-500">No clients placed by hand yet.</p>
            )}
          </section>

          {error && <p className="text-[12.5px] text-rose-700">{error}</p>}
        </div>
      )}
    </Dialog>
  );
}

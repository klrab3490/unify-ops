"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, CalendarClock, CheckCircle2, Loader2, Paperclip, Search, Send, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { RichTextEditor } from "@/components/RichTextEditor";
import { EMAIL_CONTENT_CLASSES, htmlHasText, personalizeHtml } from "@/lib/email-html";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import {
  BulkCampaign,
  ClientExportKind,
  RecipientCompany,
  fetchBulkCampaign,
  fetchRecipientCompanies,
  sendBulkEmail,
} from "@/lib/api";

const KINDS: { id: ClientExportKind; label: string }[] = [
  { id: "client", label: "Clients" },
  { id: "vendor", label: "Vendors" },
  { id: "all", label: "Both" },
];
const MAX_FILES = 10;
const MAX_FILE_MB = 10;
const MAX_TOTAL_MB = 20;

type Step = "compose" | "review" | "progress";
interface Attachment {
  name: string;
  size: number;
  mimetype: string;
  content_base64: string;
}

/** To = the company's own addresses; without any, its contact people. CC = the chosen contact people. */
export function addressesFor(c: RecipientCompany, unticked: Set<string>, includeContacts: boolean): { to: string[]; cc: string[] } {
  const people = includeContacts ? c.contacts.filter((p) => !unticked.has(`${c.id}:${p.id}:${p.email}`)).map((p) => p.email) : [];
  const dedupe = (list: string[]) => [...new Map(list.map((e) => [e.toLowerCase(), e])).values()];
  if (c.emails.length) {
    const to = dedupe(c.emails);
    const toSet = new Set(to.map((e) => e.toLowerCase()));
    return { to, cc: dedupe(people).filter((e) => !toSet.has(e.toLowerCase())) };
  }
  return { to: dedupe(people), cc: [] };
}

export function personalize(text: string, company: string) {
  return text.replace(/\{company\}/gi, company);
}

function readBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).replace(/^data:[^,]*,/, ""));
    reader.onerror = () => reject(reader.error ?? new Error(`Couldn't read ${file.name}`));
    reader.readAsDataURL(file);
  });
}

const mb = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(bytes < 1024 * 1024 ? 2 : 1)} MB`;

/** "2026-12-30T09:00" for <input type="datetime-local">, in this computer's time zone. */
function localInputValue(d: Date) {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

const timeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

export function BulkEmailDialog({
  open,
  onOpenChange,
  initialKind,
  onError,
  onDone,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialKind: ClientExportKind;
  onError: (msg: string) => void;
  onDone: (campaign: BulkCampaign) => void;
}) {
  const [step, setStep] = useState<Step>("compose");
  const [kind, setKind] = useState<ClientExportKind>(initialKind);
  // What was loaded, and for which choice of companies; a different choice shows the spinner until it loads.
  const [loaded, setLoaded] = useState<{ kind: ClientExportKind; companies?: RecipientCompany[]; error?: string } | null>(null);
  const companies = loaded?.kind === kind ? (loaded.companies ?? null) : null;
  const loadError = loaded?.kind === kind ? (loaded.error ?? null) : null;
  const [now, setNow] = useState(() => Date.now());
  const [query, setQuery] = useState("");
  const [excluded, setExcluded] = useState<Set<number>>(new Set());
  const [untickedPeople, setUntickedPeople] = useState<Set<string>>(new Set());
  const [includeContacts, setIncludeContacts] = useState(true);
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [files, setFiles] = useState<Attachment[]>([]);
  const [fileError, setFileError] = useState<string | null>(null);
  const [when, setWhen] = useState<"now" | "later">("now");
  const [scheduledLocal, setScheduledLocal] = useState(() => localInputValue(new Date(Date.now() + 60 * 60 * 1000)));
  const [previewId, setPreviewId] = useState<number | null>(null);
  const [confirmText, setConfirmText] = useState("");
  const [sending, setSending] = useState(false);
  const [campaign, setCampaign] = useState<BulkCampaign | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  // The parent mounts a fresh dialog each time it opens, so state starts clean.
  useEffect(() => {
    if (!open) return;
    let ignore = false;
    fetchRecipientCompanies(kind)
      .then((c) => !ignore && setLoaded({ kind, companies: c }))
      .catch((e: unknown) => !ignore && setLoaded({ kind, error: e instanceof Error ? e.message : String(e) }));
    return () => {
      ignore = true;
    };
  }, [open, kind]);

  // Keeps "at least a few minutes from now" honest while the dialog stays open.
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);

  // While sending, follow the campaign until every email has been created.
  useEffect(() => {
    if (step !== "progress" || !campaign || campaign.state !== "sending") return;
    const t = setTimeout(() => {
      fetchBulkCampaign(campaign.id)
        .then((c) => {
          setCampaign(c);
          if (c.state !== "sending") onDone(c);
        })
        .catch(() => setCampaign({ ...campaign }));
    }, 1000);
    return () => clearTimeout(t);
  }, [step, campaign, onDone]);

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = companies ?? [];
    if (!q) return list;
    return list.filter((c) => c.name.toLowerCase().includes(q) || c.emails.some((e) => e.toLowerCase().includes(q)) || c.contacts.some((p) => p.name.toLowerCase().includes(q) || p.email.toLowerCase().includes(q)));
  }, [companies, query]);

  const chosen = useMemo(
    () =>
      (companies ?? [])
        .filter((c) => !excluded.has(c.id))
        .map((c) => ({ company: c, ...addressesFor(c, untickedPeople, includeContacts) }))
        .filter((r) => r.to.length > 0),
    [companies, excluded, untickedPeople, includeContacts],
  );
  const unreachable = useMemo(
    () => (companies ?? []).filter((c) => !addressesFor(c, new Set(), includeContacts).to.length).length,
    [companies, includeContacts],
  );
  const addressCount = chosen.reduce((n, r) => n + r.to.length + r.cc.length, 0);

  const scheduledAt = when === "later" && scheduledLocal ? new Date(scheduledLocal) : null;
  const scheduleProblem =
    when === "later"
      ? !scheduledAt || Number.isNaN(scheduledAt.getTime())
        ? "Pick a date and time."
        : scheduledAt.getTime() < now + 2 * 60 * 1000
          ? "Pick a time at least a few minutes from now."
          : null
      : null;
  const totalBytes = files.reduce((n, f) => n + f.size, 0);
  const composeProblem = !chosen.length
    ? "Choose at least one company with an email address."
    : !subject.trim()
      ? "Enter a subject."
      : !htmlHasText(body)
        ? "Write the message."
        : scheduleProblem;

  const addFiles = async (list: FileList | null) => {
    setFileError(null);
    if (!list?.length) return;
    const next = [...files];
    for (const f of Array.from(list)) {
      if (next.length >= MAX_FILES) {
        setFileError(`Attach at most ${MAX_FILES} files.`);
        break;
      }
      if (f.size > MAX_FILE_MB * 1024 * 1024) {
        setFileError(`"${f.name}" is larger than ${MAX_FILE_MB} MB.`);
        continue;
      }
      if (next.reduce((n, x) => n + x.size, 0) + f.size > MAX_TOTAL_MB * 1024 * 1024) {
        setFileError(`Attachments can add up to ${MAX_TOTAL_MB} MB.`);
        continue;
      }
      try {
        next.push({ name: f.name, size: f.size, mimetype: f.type, content_base64: await readBase64(f) });
      } catch (e) {
        setFileError(e instanceof Error ? e.message : String(e));
      }
    }
    setFiles(next);
    if (fileInput.current) fileInput.current.value = "";
  };

  const toggleCompany = (id: number, on: boolean) =>
    setExcluded((prev) => {
      const s = new Set(prev);
      if (on) s.delete(id);
      else s.add(id);
      return s;
    });
  const togglePerson = (key: string, on: boolean) =>
    setUntickedPeople((prev) => {
      const s = new Set(prev);
      if (on) s.delete(key);
      else s.add(key);
      return s;
    });
  const setAllShown = (on: boolean) =>
    setExcluded((prev) => {
      const s = new Set(prev);
      for (const c of rows) {
        if (on) s.delete(c.id);
        else s.add(c.id);
      }
      return s;
    });

  const preview = chosen.find((r) => r.company.id === previewId) ?? chosen[0];

  const submit = async () => {
    setSending(true);
    try {
      const c = await sendBulkEmail({
        subject: subject.trim(),
        body_html: body,
        attachments: files.map((f) => ({ name: f.name, content_base64: f.content_base64, mimetype: f.mimetype || undefined })),
        recipients: chosen.map((r) => ({ partner_id: r.company.id, to: r.to, cc: r.cc })),
        confirm_count: Number(confirmText),
        scheduled_at: scheduledAt ? scheduledAt.toISOString() : undefined,
      });
      setCampaign(c);
      setStep("progress");
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e));
    } finally {
      setSending(false);
    }
  };

  const done = campaign ? campaign.results.filter((r) => r.status !== "pending").length : 0;
  const failed = campaign ? campaign.results.filter((r) => r.status === "failed") : [];
  const busy = step === "progress" && campaign?.state === "sending";

  return (
    <Dialog open={open} onOpenChange={(o) => !busy && !sending && onOpenChange(o)}>
      <DialogContent className="sm:max-w-[920px] max-h-[92vh] flex flex-col gap-0 p-0 overflow-hidden" showCloseButton={!busy}>
        <DialogHeader className="px-6 pt-5 pb-3 border-b border-slate-100">
          <DialogTitle className="text-[16px]">Email clients and vendors</DialogTitle>
          <DialogDescription className="text-[12.5px]">
            One email per company: To its email address, CC its contact people. Sent through Odoo and logged on each company.
          </DialogDescription>
        </DialogHeader>

        {step === "compose" && (
          <div className="grid md:grid-cols-[minmax(0,1.05fr)_minmax(0,1fr)] min-h-0 flex-1 overflow-hidden">
            {/* Recipients */}
            <div className="flex flex-col min-h-0 border-r border-slate-100">
              <div className="px-4 pt-3 pb-2 space-y-2 border-b border-slate-100">
                <div className="flex items-center gap-2 flex-wrap">
                  <ToggleGroup
                    type="single"
                    spacing={0.5}
                    value={kind}
                    onValueChange={(v) => v && setKind(v as ClientExportKind)}
                    aria-label="Which companies"
                    className="p-0.5 rounded-lg bg-slate-200/60"
                  >
                    {KINDS.map((k) => (
                      <ToggleGroupItem
                        key={k.id}
                        value={k.id}
                        className="h-auto px-3 py-1 rounded-md text-[12.5px] font-medium text-slate-600 hover:bg-transparent data-[state=on]:bg-white data-[state=on]:text-slate-900 data-[state=on]:shadow-[0_1px_2px_rgb(15_23_42/0.12)]"
                      >
                        {k.label}
                      </ToggleGroupItem>
                    ))}
                  </ToggleGroup>
                  <label className="flex items-center gap-2 text-[12.5px] text-slate-700 ml-auto">
                    <Switch checked={includeContacts} onCheckedChange={setIncludeContacts} aria-label="CC contact people" />
                    CC contact people
                  </label>
                </div>
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                  <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Find a company or person" aria-label="Find a company or person" className="pl-8 h-8 text-[12.5px] md:text-[12.5px]" />
                </div>
                <div className="flex items-center gap-3 text-[12px] text-slate-500">
                  <span>
                    <strong className="text-slate-800">{chosen.length}</strong> companies, {addressCount} addresses
                    {unreachable > 0 && <> · {unreachable} without email skipped</>}
                  </span>
                  <button type="button" className="ml-auto text-teal-700 hover:underline" onClick={() => setAllShown(true)}>
                    Select all{query ? " shown" : ""}
                  </button>
                  <button type="button" className="text-teal-700 hover:underline" onClick={() => setAllShown(false)}>
                    None
                  </button>
                </div>
              </div>
              <div className="overflow-auto scroll-quiet min-h-[240px] max-h-[52vh] md:max-h-none flex-1">
                {loadError ? (
                  <p className="p-4 text-[12.5px] text-rose-700">{loadError}</p>
                ) : !companies ? (
                  <div className="p-8 flex justify-center text-slate-400">
                    <Loader2 className="w-5 h-5 animate-spin" />
                  </div>
                ) : rows.length === 0 ? (
                  <p className="p-4 text-[12.5px] text-slate-500">No company matches.</p>
                ) : (
                  <ul className="divide-y divide-slate-100">
                    {rows.map((c) => {
                      const reachable = addressesFor(c, new Set(), includeContacts).to.length > 0;
                      const on = reachable && !excluded.has(c.id);
                      return (
                        <li key={c.id} className={`px-4 py-2 ${reachable ? "" : "opacity-60"}`}>
                          <label className="flex items-start gap-2.5 cursor-pointer">
                            <Checkbox checked={on} disabled={!reachable} onCheckedChange={(v) => toggleCompany(c.id, v === true)} className="mt-0.5" aria-label={c.name} />
                            <span className="min-w-0 flex-1">
                              <span className="flex items-center gap-2">
                                <span className="text-[13px] font-medium text-slate-900 truncate">{c.name}</span>
                                <span className={`text-[10.5px] px-1.5 py-px rounded ${c.role === "Vendor" ? "bg-amber-50 text-amber-800" : "bg-teal-50 text-teal-800"}`}>{c.role}</span>
                              </span>
                              <span className="block text-[12px] text-slate-500 truncate">
                                {c.emails.length ? c.emails.join(", ") : reachable ? "No company email: sent to its contact people" : "No email address"}
                              </span>
                            </span>
                          </label>
                          {includeContacts && on && c.contacts.length > 0 && (
                            <ul className="mt-1 ml-7 space-y-0.5">
                              {c.contacts.map((p) => {
                                const key = `${c.id}:${p.id}:${p.email}`;
                                return (
                                  <li key={key}>
                                    <label className="flex items-center gap-2 text-[12px] text-slate-600 cursor-pointer">
                                      <Checkbox checked={!untickedPeople.has(key)} onCheckedChange={(v) => togglePerson(key, v === true)} className="size-3.5" aria-label={`${p.name} ${p.email}`} />
                                      <span className="truncate">
                                        {p.name}
                                        {p.function ? ` (${p.function})` : ""} · {p.email}
                                      </span>
                                    </label>
                                  </li>
                                );
                              })}
                            </ul>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            </div>

            {/* Message */}
            <div className="overflow-auto scroll-quiet px-5 py-4 space-y-4">
              <div className="space-y-1.5">
                <Label htmlFor="bulk-subject" className="text-[12.5px]">Subject</Label>
                <Input id="bulk-subject" value={subject} onChange={(e) => setSubject(e.target.value)} maxLength={250} placeholder="e.g. Our office hours over the holidays" className="text-[13px] md:text-[13px]" />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="bulk-body" className="text-[12.5px]">Message</Label>
                <RichTextEditor id="bulk-body" initialHtml={body} onChange={setBody} placeholder={"Dear {company},\n\n…"} />
                <p className="text-[11.5px] text-slate-500">
                  <code className="px-1 rounded bg-slate-100">{"{company}"}</code> becomes each company&apos;s name. Select text and use the toolbar, or ⌘B, ⌘I, ⌘U.
                </p>
              </div>
              <div className="space-y-1.5">
                <div className="flex items-center gap-2">
                  <Label className="text-[12.5px]">Attachments</Label>
                  <span className="text-[11.5px] text-slate-500">
                    up to {MAX_FILES} files, {MAX_FILE_MB} MB each, {MAX_TOTAL_MB} MB in all
                  </span>
                </div>
                <input ref={fileInput} type="file" multiple className="hidden" onChange={(e) => void addFiles(e.target.files)} />
                <Button type="button" variant="outline" size="sm" onClick={() => fileInput.current?.click()} disabled={files.length >= MAX_FILES}>
                  <Paperclip className="w-3.5 h-3.5" /> Add files
                </Button>
                {files.length > 0 && (
                  <ul className="space-y-1">
                    {files.map((f, i) => (
                      <li key={`${f.name}-${i}`} className="flex items-center gap-2 text-[12.5px] text-slate-700 bg-slate-50 rounded px-2 py-1">
                        <Paperclip className="w-3 h-3 text-slate-400" />
                        <span className="truncate flex-1">{f.name}</span>
                        <span className="text-slate-500">{mb(f.size)}</span>
                        <button type="button" aria-label={`Remove ${f.name}`} onClick={() => setFiles(files.filter((_, j) => j !== i))} className="text-slate-400 hover:text-slate-700">
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </li>
                    ))}
                    <li className="text-[11.5px] text-slate-500">{mb(totalBytes)} in all</li>
                  </ul>
                )}
                {fileError && <p className="text-[12px] text-rose-700">{fileError}</p>}
              </div>
              <div className="space-y-2">
                <Label className="text-[12.5px]">When</Label>
                <RadioGroup value={when} onValueChange={(v) => setWhen(v as "now" | "later")} className="gap-1.5">
                  <label className="flex items-center gap-2 text-[13px] cursor-pointer">
                    <RadioGroupItem value="now" /> Send now
                  </label>
                  <label className="flex items-center gap-2 text-[13px] cursor-pointer">
                    <RadioGroupItem value="later" /> Schedule for later
                  </label>
                </RadioGroup>
                {when === "later" && (
                  <div className="space-y-1 pl-6">
                    <Input
                      type="datetime-local"
                      value={scheduledLocal}
                      min={localInputValue(new Date(now + 5 * 60 * 1000))}
                      onChange={(e) => setScheduledLocal(e.target.value)}
                      aria-label="Scheduled date and time"
                      className="w-[230px] text-[13px] md:text-[13px]"
                    />
                    <p className="text-[11.5px] text-slate-500">
                      Your time ({timeZone()}). Odoo&apos;s mail queue sends it then, even if Unify Ops is closed. You can cancel it until it goes out.
                    </p>
                    {scheduleProblem && <p className="text-[12px] text-rose-700">{scheduleProblem}</p>}
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {step === "review" && preview && (
          <div className="overflow-auto scroll-quiet px-6 py-4 space-y-4">
            <div className="rounded-lg bg-amber-50 ring-1 ring-amber-200 px-4 py-3 text-[13px] text-amber-900 flex gap-2">
              <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
              <span>
                {scheduledAt ? (
                  <>
                    This schedules <strong>{chosen.length}</strong> emails ({addressCount} addresses) for{" "}
                    <strong>{scheduledAt.toLocaleString(undefined, { dateStyle: "full", timeStyle: "short" })}</strong>.
                  </>
                ) : (
                  <>
                    This sends <strong>{chosen.length}</strong> emails ({addressCount} addresses) <strong>now</strong>. Sent emails can&apos;t be called back.
                  </>
                )}
              </span>
            </div>

            <div className="space-y-2">
              <div className="flex items-center gap-2">
                <span className="text-[12.5px] text-slate-600">Preview the email for</span>
                <Select value={String(preview.company.id)} onValueChange={(v) => setPreviewId(Number(v))}>
                  <SelectTrigger size="sm" className="w-[300px] text-[12.5px]" aria-label="Preview for company">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {chosen.map((r) => (
                      <SelectItem key={r.company.id} value={String(r.company.id)} className="text-[12.5px]">
                        {r.company.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="rounded-lg ring-1 ring-slate-200 overflow-hidden">
                <dl className="grid grid-cols-[70px_1fr] gap-x-3 gap-y-1 px-4 py-3 bg-slate-50 text-[12.5px] border-b border-slate-200">
                  <dt className="text-slate-500">To</dt>
                  <dd className="text-slate-900 break-all">{preview.to.join(", ")}</dd>
                  <dt className="text-slate-500">CC</dt>
                  <dd className="text-slate-900 break-all">{preview.cc.length ? preview.cc.join(", ") : "–"}</dd>
                  <dt className="text-slate-500">Subject</dt>
                  <dd className="text-slate-900 font-medium">{personalize(subject.trim(), preview.company.name)}</dd>
                  {files.length > 0 && (
                    <>
                      <dt className="text-slate-500">Attached</dt>
                      <dd className="text-slate-900">{files.map((f) => f.name).join(", ")}</dd>
                    </>
                  )}
                </dl>
                <div
                  className={`px-4 py-3 text-[13.5px] leading-relaxed text-slate-800 ${EMAIL_CONTENT_CLASSES}`}
                  // Cleaned to the email allowlist (cleanEmailHtml); the company name is escaped.
                  dangerouslySetInnerHTML={{ __html: personalizeHtml(body, preview.company.name) }}
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="bulk-confirm" className="text-[12.5px]">
                To confirm, type the number of companies: <strong>{chosen.length}</strong>
              </Label>
              <Input
                id="bulk-confirm"
                inputMode="numeric"
                autoComplete="off"
                value={confirmText}
                onChange={(e) => setConfirmText(e.target.value.replace(/\D/g, ""))}
                className="w-[140px] text-[13px] md:text-[13px]"
              />
            </div>
          </div>
        )}

        {step === "progress" && campaign && (
          <div className="overflow-auto scroll-quiet px-6 py-5 space-y-4">
            <div className="flex items-center gap-3">
              {campaign.state === "sending" ? <Loader2 className="w-5 h-5 animate-spin text-teal-700" /> : failed.length ? <AlertTriangle className="w-5 h-5 text-amber-600" /> : <CheckCircle2 className="w-5 h-5 text-teal-700" />}
              <p className="text-[14px] text-slate-900">
                {campaign.state === "sending"
                  ? `${campaign.scheduled_at ? "Scheduling" : "Sending"}… ${done} of ${campaign.total}`
                  : campaign.scheduled_at
                    ? `Scheduled ${campaign.total - failed.length} of ${campaign.total} emails for ${new Date(campaign.scheduled_at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}.`
                    : `Sent ${campaign.total - failed.length} of ${campaign.total} emails.`}
              </p>
            </div>
            <div className="h-2 rounded-full bg-slate-100 overflow-hidden" role="progressbar" aria-valuemin={0} aria-valuemax={campaign.total} aria-valuenow={done}>
              <div className="h-full bg-teal-600 transition-[width]" style={{ width: `${campaign.total ? (done / campaign.total) * 100 : 0}%` }} />
            </div>
            {failed.length > 0 && (
              <div className="space-y-1">
                <p className="text-[12.5px] font-medium text-slate-800">{failed.length} didn&apos;t go out:</p>
                <ul className="text-[12.5px] text-slate-700 space-y-0.5 max-h-[220px] overflow-auto scroll-quiet">
                  {failed.map((r) => (
                    <li key={r.partner_id}>
                      <strong>{r.name}</strong>: <span className="text-rose-700">{r.error}</span>
                    </li>
                  ))}
                </ul>
                <p className="text-[11.5px] text-slate-500">These are also under Logs.</p>
              </div>
            )}
            {campaign.state !== "sending" && (
              <p className="text-[12px] text-slate-500">
                {campaign.scheduled_at ? "See and cancel it under Sent & scheduled." : "Each email is in its company's chatter in Odoo."}
              </p>
            )}
          </div>
        )}

        <DialogFooter className="px-6 py-3 border-t border-slate-100 bg-slate-50/60 sm:justify-between items-center">
          <span className="text-[12px] text-slate-500">
            {step === "compose" && (composeProblem ?? `Ready: ${chosen.length} companies, ${addressCount} addresses`)}
          </span>
          <div className="flex gap-2">
            {step === "compose" && (
              <>
                <Button variant="outline" onClick={() => onOpenChange(false)}>
                  Cancel
                </Button>
                <Button
                  disabled={!!composeProblem || !companies}
                  onClick={() => {
                    setConfirmText("");
                    setPreviewId(null);
                    setStep("review");
                  }}
                >
                  Review
                </Button>
              </>
            )}
            {step === "review" && (
              <>
                <Button variant="outline" onClick={() => setStep("compose")} disabled={sending}>
                  Back
                </Button>
                <Button onClick={() => void submit()} disabled={sending || confirmText !== String(chosen.length)}>
                  {sending ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : scheduledAt ? <CalendarClock className="w-3.5 h-3.5" /> : <Send className="w-3.5 h-3.5" />}
                  {scheduledAt ? `Schedule ${chosen.length} emails` : `Send ${chosen.length} emails`}
                </Button>
              </>
            )}
            {step === "progress" && (
              <Button onClick={() => onOpenChange(false)} disabled={busy}>
                Close
              </Button>
            )}
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

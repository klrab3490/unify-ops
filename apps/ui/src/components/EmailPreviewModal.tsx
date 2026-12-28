"use client";

import React, { useState, useEffect, useMemo } from "react";
import {
  Paperclip,
  Mail,
  Send,
  Plus,
  X,
  Loader2,
  RotateCcw,
  AlertCircle,
  Save,
  CheckCircle2,
  Sparkles,
} from "lucide-react";
import { CustomerAuditItem, ReminderLevel } from "@/types/odoo";
import { REMINDER_TEMPLATES } from "@/lib/templates";
import { splitToAndCc, parseEmailList } from "@/lib/email-utils";
import { Dialog } from "./Dialog";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { ApiError, fetchSoaPreview, SoaPreview, type SoaSettingsResponse } from "@/lib/api";
import { SoaTemplatePicker } from "./SoaTemplatePicker";

interface RecipientItem {
  id: string;
  email: string;
  role: "to" | "cc";
}

interface EmailPreviewModalProps {
  customer: CustomerAuditItem | null;
  template: ReminderLevel;
  customNote: string;
  onClose: () => void;
  onSend?: (outstandingId: number, toEmails: string[], ccEmails: string[]) => Promise<void>;
  onSaveToOdoo?: (outstandingId: number, toEmails: string[], ccEmails: string[]) => Promise<void>;
  /** Called after a template is chosen from inside the preview. */
  onSettingsSaved?: (r: SoaSettingsResponse) => void;
}

export function EmailPreviewModal({
  customer,
  template,
  customNote,
  onClose,
  onSend,
  onSaveToOdoo,
  onSettingsSaved,
}: EmailPreviewModalProps) {
  const [recipients, setRecipients] = useState<RecipientItem[]>([]);
  const [newEmailInput, setNewEmailInput] = useState("");
  const [newEmailRole, setNewEmailRole] = useState<"to" | "cc">("to");
  const [showAddForm, setShowAddForm] = useState(false);
  const [isSending, setIsSending] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [savedSuccess, setSavedSuccess] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);

  // The email as Odoo's template will send it, and the To / CC the statement settings pick.
  const [preview, setPreview] = useState<SoaPreview | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [needsTemplate, setNeedsTemplate] = useState(false);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    if (!customer) return;
    let ignore = false;
    const toItems = (to: string[], cc: string[]): RecipientItem[] => [
      ...to.map((em, idx) => ({ id: `to-${idx}-${em}`, email: em, role: "to" as const })),
      ...cc.map((em, idx) => ({ id: `cc-${idx}-${em}`, email: em, role: "cc" as const })),
    ];
    // The parent remounts this window per customer (key), so other state starts fresh.
    fetchSoaPreview(customer.outstanding_id, template, customNote)
      .then((p) => {
        if (ignore) return;
        setPreview(p);
        setPreviewError(null);
        setNeedsTemplate(false);
        setRecipients(toItems(p.to_emails, p.cc_emails));
      })
      .catch((e: unknown) => {
        if (ignore) return;
        setPreviewError(e instanceof Error ? e.message : String(e));
        setNeedsTemplate(e instanceof ApiError && e.status === 409);
        const fallback = splitToAndCc(customer.email);
        setRecipients(toItems(fallback.to, fallback.cc));
      });
    return () => {
      ignore = true;
    };
  }, [customer, template, customNote, reload]);

  const toList = useMemo(() => recipients.filter((r) => r.role === "to").map((r) => r.email), [recipients]);
  const ccList = useMemo(() => recipients.filter((r) => r.role === "cc").map((r) => r.email), [recipients]);

  if (!customer) return null;

  const tmpl = REMINDER_TEMPLATES[template];

  // Set role for a specific recipient (TO or CC)
  const setRole = (id: string, role: "to" | "cc") => {
    setRecipients((prev) => prev.map((r) => (r.id === id ? { ...r, role } : r)));
    setSavedSuccess(false);
  };

  // Remove recipient
  const removeRecipient = (id: string) => {
    setRecipients((prev) => prev.filter((r) => r.id !== id));
    setSavedSuccess(false);
  };

  // Preset 1: 1st email in To, rest in CC
  const applyPreset1To = () => {
    setRecipients((prev) =>
      prev.map((r, idx) => ({
        ...r,
        role: idx === 0 ? "to" : "cc",
      }))
    );
    setSavedSuccess(false);
  };

  // Preset 2: First 2 emails in To, rest in CC
  const applyPreset2To = () => {
    setRecipients((prev) =>
      prev.map((r, idx) => ({
        ...r,
        role: idx < 2 ? "to" : "cc",
      }))
    );
    setSavedSuccess(false);
  };

  // Preset 3: All emails in To
  const applyPresetAllTo = () => {
    setRecipients((prev) =>
      prev.map((r) => ({
        ...r,
        role: "to",
      }))
    );
    setSavedSuccess(false);
  };

  // Reset to original Odoo addresses
  const handleReset = () => {
    const { to, cc } = splitToAndCc(customer.email);
    const initial: RecipientItem[] = [
      ...to.map((em, idx) => ({ id: `to-${idx}-${em}`, email: em, role: "to" as const })),
      ...cc.map((em, idx) => ({ id: `cc-${idx}-${em}`, email: em, role: "cc" as const })),
    ];
    setRecipients(initial);
    setSendError(null);
    setSavedSuccess(false);
  };

  // Add a new recipient
  const handleAddSubmit = () => {
    const trimmed = newEmailInput.trim();
    if (!trimmed) {
      setShowAddForm(false);
      return;
    }
    const parsed = parseEmailList(trimmed);
    if (parsed.length === 0) return;

    setRecipients((prev) => {
      const existing = new Set(prev.map((r) => r.email.toLowerCase()));
      const next = [...prev];
      for (const em of parsed) {
        if (!existing.has(em.toLowerCase())) {
          existing.add(em.toLowerCase());
          next.push({
            id: `manual-${Date.now()}-${em}`,
            email: em,
            role: newEmailRole,
          });
        }
      }
      return next;
    });

    setNewEmailInput("");
    setShowAddForm(false);
    setSavedSuccess(false);
  };

  // Save to Odoo
  const handleSaveToOdoo = async () => {
    if (!onSaveToOdoo || recipients.length === 0) return;
    setIsSaving(true);
    try {
      await onSaveToOdoo(customer.outstanding_id, toList, ccList);
      setSavedSuccess(true);
      setTimeout(() => setSavedSuccess(false), 3000);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      setSendError(`Failed to save to Odoo: ${msg}`);
    } finally {
      setIsSaving(false);
    }
  };

  // Send statement
  const handleSend = async () => {
    if (!onSend || toList.length === 0) return;
    setIsSending(true);
    setSendError(null);
    try {
      await onSend(customer.outstanding_id, toList, ccList);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      setSendError(msg);
    } finally {
      setIsSending(false);
    }
  };

  return (
    <Dialog
      open
      onClose={onClose}
      size="max-w-2xl"
      icon={<Mail className="w-[18px] h-[18px]" />}
      title="Email preview & recipient setup"
      description={
        <>
          {tmpl.name}
          {preview && (
            <span className="text-slate-400">
              {preview.template.builtin
                ? ", in Unify Ops' wording (no Odoo template chosen)"
                : `, sent with the Odoo template ${preview.template.name}`}
            </span>
          )}
        </>
      }
      footer={
        <div className="flex items-center justify-between w-full">
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="ghost"
              size="xs"
              onClick={handleReset}
              className="gap-1 px-1.5 text-[12px] font-normal text-slate-500 hover:text-slate-800"
              title="Reset recipients to default Odoo addresses"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              Reset defaults
            </Button>
            {onSaveToOdoo && recipients.length > 0 && (
              <Button
                type="button"
                variant="outline"
                size="xs"
                onClick={handleSaveToOdoo}
                disabled={isSaving}
                className="gap-1 px-2.5 h-7 rounded text-[12px]"
                title="Persist this recipient order (To first, then CC) permanently in Odoo"
              >
                {isSaving ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-teal-600" />
                    Saving to Odoo...
                  </>
                ) : savedSuccess ? (
                  <>
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                    <span className="text-emerald-700 font-semibold">Saved in Odoo</span>
                  </>
                ) : (
                  <>
                    <Save className="w-3.5 h-3.5 text-teal-600" />
                    Save order to Odoo
                  </>
                )}
              </Button>
            )}
            {sendError && (
              <span className="text-[12px] text-rose-600 font-medium truncate max-w-xs" title={sendError}>
                {sendError}
              </span>
            )}
          </div>
          <div className="flex items-center gap-2">
            <Button type="button" variant="outline" onClick={onClose} disabled={isSending}>
              Close
            </Button>
            {onSend && (
              <Button
                type="button"
                onClick={handleSend}
                disabled={isSending || toList.length === 0}
                title={toList.length === 0 ? "At least one recipient in 'To' is required" : undefined}
              >
                {isSending ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    Dispatching...
                  </>
                ) : (
                  <>
                    <Send className="w-3.5 h-3.5" />
                    Send Statement ({toList.length} To{ccList.length > 0 ? `, ${ccList.length} CC` : ""})
                  </>
                )}
              </Button>
            )}
          </div>
        </div>
      }
    >
      {/* Recipient Management & Selection Panel */}
      <div className="px-6 py-4 border-b border-slate-100 bg-slate-50/70 text-[13px] space-y-3">
        {/* Presets and summary bar */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-xs text-slate-500">
            <Sparkles className="w-3.5 h-3.5 text-amber-500" />
            <span className="font-semibold text-slate-700">Quick split:</span>
            <Button
              type="button"
              variant="outline"
              size="xs"
              onClick={applyPreset1To}
              className="h-auto px-2 py-0.5 rounded text-[11.5px] text-slate-700 hover:bg-slate-100 shadow-sm"
              title="First email in To, all remaining in CC"
            >
              1 To · rest CC
            </Button>
            <Button
              type="button"
              variant="outline"
              size="xs"
              onClick={applyPreset2To}
              className="h-auto px-2 py-0.5 rounded text-[11.5px] text-slate-700 hover:bg-slate-100 shadow-sm"
              title="First 2 emails in To, all remaining in CC"
            >
              2 To · rest CC
            </Button>
            <Button
              type="button"
              variant="outline"
              size="xs"
              onClick={applyPresetAllTo}
              className="h-auto px-2 py-0.5 rounded text-[11.5px] text-slate-700 hover:bg-slate-100 shadow-sm"
              title="All emails in To (no CC)"
            >
              All in To
            </Button>
          </div>

          <div className="flex items-center gap-2 text-xs font-mono">
            <Badge variant="outline" className="px-2 rounded font-mono text-xs font-semibold bg-sky-100 text-sky-800 border-sky-200">
              {toList.length} TO
            </Badge>
            <Badge variant="outline" className="px-2 rounded font-mono text-xs font-semibold bg-purple-100 text-purple-800 border-purple-200">
              {ccList.length} CC
            </Badge>
          </div>
        </div>

        {/* Recipients List with TO / CC Segmented Toggles */}
        <div className="space-y-1.5 max-h-44 overflow-y-auto pr-1 scroll-quiet">
          {recipients.length === 0 ? (
            <Alert variant="destructive" className="p-3 rounded-lg bg-rose-50 border-rose-200 text-rose-700">
              <AlertCircle className="w-4 h-4" />
              <AlertDescription className="text-xs text-rose-700">
                No email addresses configured in Odoo for this customer. Please add one below.
              </AlertDescription>
            </Alert>
          ) : (
            recipients.map((rec) => {
              const isTo = rec.role === "to";
              return (
                <div
                  key={rec.id}
                  className="flex items-center justify-between gap-3 p-1.5 pl-2.5 rounded-lg bg-white border border-slate-200/90 shadow-sm hover:border-slate-300 transition"
                >
                  <div className="min-w-0 flex-1 flex items-center gap-2">
                    <span
                      className={`w-2 h-2 rounded-full flex-shrink-0 ${isTo ? "bg-sky-500" : "bg-purple-500"}`}
                    />
                    <span className="font-mono text-[12.5px] text-slate-800 truncate" title={rec.email}>
                      {rec.email}
                    </span>
                  </div>

                  <div className="flex items-center gap-2 flex-shrink-0">
                    {/* Clear Segmented Selector: TO vs CC */}
                    <ToggleGroup
                      type="single"
                      spacing={0.5}
                      value={rec.role}
                      onValueChange={(v) => v && setRole(rec.id, v as "to" | "cc")}
                      aria-label={`Send ${rec.email} as`}
                      className="rounded-md p-0.5 bg-slate-100 border border-slate-200"
                    >
                      <ToggleGroupItem
                        value="to"
                        title="Set this recipient to TO"
                        className="h-auto min-w-0 px-2.5 py-0.5 rounded text-[11px] font-semibold text-slate-500 hover:text-slate-800 hover:bg-slate-200/60 data-[state=on]:bg-sky-600 data-[state=on]:text-white data-[state=on]:font-bold data-[state=on]:shadow-sm"
                      >
                        TO
                      </ToggleGroupItem>
                      <ToggleGroupItem
                        value="cc"
                        title="Set this recipient to CC"
                        className="h-auto min-w-0 px-2.5 py-0.5 rounded text-[11px] font-semibold text-slate-500 hover:text-slate-800 hover:bg-slate-200/60 data-[state=on]:bg-purple-600 data-[state=on]:text-white data-[state=on]:font-bold data-[state=on]:shadow-sm"
                      >
                        CC
                      </ToggleGroupItem>
                    </ToggleGroup>

                    {/* Delete button */}
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      onClick={() => removeRecipient(rec.id)}
                      className="rounded text-slate-400 hover:text-rose-600 hover:bg-rose-50"
                      title="Remove recipient"
                      aria-label={`Remove ${rec.email}`}
                    >
                      <X className="w-3.5 h-3.5" />
                    </Button>
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* Inline Add Recipient Form */}
        {showAddForm ? (
          <div className="p-2.5 rounded-lg bg-white border border-teal-200 shadow-sm flex items-center gap-2">
            <Input
              type="email"
              aria-label="New recipient email"
              value={newEmailInput}
              autoFocus
              placeholder="Enter email address (e.g. manager@hotel.com)"
              onChange={(e) => setNewEmailInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  handleAddSubmit();
                } else if (e.key === "Escape") {
                  setShowAddForm(false);
                  setNewEmailInput("");
                }
              }}
              className="flex-1 h-7 px-2.5 py-1 rounded border-slate-200 text-[12.5px] md:text-[12.5px] font-mono"
            />
            {/* Choose role for the new recipient */}
            <ToggleGroup
              type="single"
              spacing={0.5}
              value={newEmailRole}
              onValueChange={(v) => v && setNewEmailRole(v as "to" | "cc")}
              aria-label="Add the new recipient as"
              className="rounded-md p-0.5 bg-slate-100 border border-slate-200"
            >
              <ToggleGroupItem
                value="to"
                className="h-auto min-w-0 px-2 py-0.5 rounded text-[11px] font-semibold text-slate-500 data-[state=on]:bg-sky-600 data-[state=on]:text-white data-[state=on]:font-bold"
              >
                As TO
              </ToggleGroupItem>
              <ToggleGroupItem
                value="cc"
                className="h-auto min-w-0 px-2 py-0.5 rounded text-[11px] font-semibold text-slate-500 data-[state=on]:bg-purple-600 data-[state=on]:text-white data-[state=on]:font-bold"
              >
                As CC
              </ToggleGroupItem>
            </ToggleGroup>
            <Button type="button" size="xs" onClick={handleAddSubmit} className="h-7 px-3 rounded text-[12px]">
              Add
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label="Cancel adding recipient"
              onClick={() => {
                setShowAddForm(false);
                setNewEmailInput("");
              }}
              className="text-slate-400 hover:text-slate-600"
            >
              <X className="w-4 h-4" />
            </Button>
          </div>
        ) : (
          <Button
            type="button"
            variant="outline"
            size="xs"
            onClick={() => setShowAddForm(true)}
            className="h-7 gap-1 px-2.5 text-[12px] text-teal-700 bg-transparent hover:bg-teal-50 hover:text-teal-700 border-dashed border-teal-300 shadow-none"
          >
            <Plus className="w-3.5 h-3.5" />
            Add recipient
          </Button>
        )}

        {/* Subject & Attachment preview */}
        <div className="pt-2 border-t border-slate-200/60 flex items-center justify-between text-[12px] text-slate-600">
          <div className="flex items-center gap-2 truncate">
            <span className="font-semibold text-slate-700">Subject:</span>
            <span className="truncate text-slate-900 font-medium">{preview?.subject ?? "…"}</span>
          </div>
          {preview && (preview.statement_pdf_attached || preview.template_attaches_report) && (
            <Badge variant="outline" className="px-2 rounded bg-white text-slate-700 border-slate-200 text-[11px] font-normal">
              <Paperclip className="w-3 h-3 text-slate-400" />
              {preview.statement_pdf_attached ? `Statement - ${customer.customer_name}.pdf` : "The template's own report"}
            </Badge>
          )}
        </div>
      </div>

      {/* The template's email, filled in for this customer */}
      <div className="p-6 overflow-y-auto scroll-quiet bg-slate-100/80 flex-1">
        {needsTemplate ? (
          <SoaTemplatePicker
            tone={template}
            onSaved={(r) => {
              onSettingsSaved?.(r);
              setPreviewError(null);
              setNeedsTemplate(false);
              setReload((n) => n + 1);
            }}
          />
        ) : previewError ? (
          <Alert className="max-w-[590px] mx-auto rounded-lg bg-white border-amber-600/20 p-4 text-amber-900">
            <AlertDescription className="text-[13px] text-amber-900">{previewError}</AlertDescription>
          </Alert>
        ) : !preview ? (
          <div className="flex justify-center py-10 text-slate-400">
            <Loader2 className="w-5 h-5 animate-spin" />
          </div>
        ) : (
          <div className="max-w-[640px] mx-auto space-y-2">
            {preview.to_is_template_default && (
              <p className="text-[12px] text-slate-500">
                No recipients are set here, so Odoo sends to the template&apos;s own recipients.
              </p>
            )}
            <iframe
              title="Email preview"
              sandbox=""
              srcDoc={preview.body_html}
              className="w-full h-[420px] rounded-lg bg-white ring-1 ring-slate-200"
            />
            <p className="text-[11.5px] text-slate-500">{preview.note}</p>
          </div>
        )}
      </div>
    </Dialog>
  );
}

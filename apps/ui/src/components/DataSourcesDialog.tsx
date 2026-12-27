"use client";

import React, { useEffect, useState } from "react";
import { Check, Cloud, Database, Loader2, Plus, Building2, Trash2, Zap, ArrowLeft, RefreshCw } from "lucide-react";
import { Dialog } from "@/components/Dialog";
import { Alert, AlertDescription } from "@/components/ui/alert";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { createSource, deleteSource, fetchSourceTools, syncSourceTools, testSource, updateSource } from "@/lib/api";
import { SourceLogo, SourceLogoTile } from "@/components/SourceLogo";
import { useDataSources } from "@/lib/data-sources";
import { DataSource, SourceInput, SourceKind, SourceTool } from "@/types/data-sources";

interface Field {
  key: string;
  label: string;
  hint?: string;
  placeholder?: string;
  type?: "text" | "password" | "textarea" | "select" | "number";
  required?: boolean;
  secret?: boolean;
  options?: { value: string; label: string }[];
  half?: boolean;
}

interface KindInfo {
  name: string;
  blurb: string;
  Icon: React.ComponentType<{ className?: string }>;
  fields: Field[];
  help?: string;
}

const NAME_FIELD: Field = { key: "label", label: "Name", placeholder: "Shown in the source picker" };

export const KINDS: Record<SourceKind, KindInfo> = {
  odoo: {
    name: "Odoo",
    blurb: "Odoo 17 or later: Odoo Online, Odoo.sh or your own server.",
    Icon: Building2,
    fields: [
      NAME_FIELD,
      { key: "url", label: "Odoo URL", placeholder: "https://acme.odoo.com", required: true },
      { key: "db", label: "Database", placeholder: "acme", required: true, half: true },
      { key: "login", label: "Email", placeholder: "you@acme.com", required: true, half: true },
      { key: "apiKey", label: "API key", type: "password", secret: true, required: true, placeholder: "Paste your Odoo API key" },
    ],
    help: "Create the key in Odoo under your avatar, My Profile, Account Security, New API Key. Unify Ops works in Odoo as this user, so their permissions apply. It only changes Odoo when you act on a page, such as editing a price list or sending a statement.",
  },
  zoho_mcp: {
    name: "Zoho MCP",
    blurb: "Zoho Books, CRM and other Zoho apps through Zoho's MCP server.",
    Icon: Zap,
    fields: [
      NAME_FIELD,
      { key: "url", label: "Zoho MCP server URL", placeholder: "https://…zohomcp.com/mcp/message?key=…", required: true },
      { key: "token", label: "Bearer token", type: "password", secret: true, hint: "Only if your server uses one" },
    ],
    help: "Create the server in Zoho MCP, choose the apps and tools it may use, then copy its URL. Keep the URL private: it includes the key.",
  },
  bigquery: {
    name: "BigQuery",
    blurb: "A Google Cloud project, read with a service account.",
    Icon: Cloud,
    fields: [
      NAME_FIELD,
      { key: "projectId", label: "Project ID", placeholder: "acme-analytics", required: true, half: true },
      { key: "location", label: "Location", hint: "e.g. US, EU, me-central1", placeholder: "US", half: true },
      { key: "dataset", label: "Default dataset", placeholder: "finance" },
      {
        key: "credentialsJson",
        label: "Service account key (JSON)",
        type: "textarea",
        secret: true,
        required: true,
        placeholder: '{ "type": "service_account", "client_email": "…", "private_key": "…" }',
      },
    ],
    help: "Give the service account the BigQuery Data Viewer and BigQuery Job User roles. Testing runs SELECT 1, which reads no data.",
  },
  postgres: {
    name: "Postgres",
    blurb: "A Postgres database, read with a read-only user.",
    Icon: Database,
    fields: [
      NAME_FIELD,
      { key: "host", label: "Host", placeholder: "db.example.com", required: true, half: true },
      { key: "port", label: "Port", type: "number", placeholder: "5432", half: true },
      { key: "database", label: "Database", placeholder: "erp", required: true, half: true },
      { key: "user", label: "User", placeholder: "readonly", required: true, half: true },
      { key: "password", label: "Password", type: "password", secret: true },
      {
        key: "sslMode",
        label: "SSL",
        type: "select",
        options: [
          { value: "require", label: "Required" },
          { value: "verify-full", label: "Required, verify the certificate" },
          { value: "disable", label: "Off (local networks only)" },
        ],
      },
    ],
    help: "Use a user that can only read. Unify Ops never writes to this database.",
  },
};

export const KIND_ORDER: SourceKind[] = ["odoo", "zoho_mcp", "bigquery", "postgres"];

const inputClass =
  "w-full text-[13px] md:text-[13px] rounded-lg bg-slate-50 border-slate-200 shadow-none placeholder:text-slate-400 focus-visible:bg-white";

export function sourceSubtitle(s: DataSource): string {
  switch (s.kind) {
    case "odoo":
      return [s.url?.replace(/^https?:\/\//, ""), s.db].filter(Boolean).join(", ");
    case "zoho_mcp":
      try {
        return new URL(s.url ?? "").host;
      } catch {
        return s.url ?? "";
      }
    case "bigquery":
      return [s.projectId, s.location].filter(Boolean).join(", ");
    case "postgres":
      return `${s.user}@${s.host}:${s.port}/${s.database}`;
  }
}

type Pane = { type: "pick" } | { type: "new"; kind: SourceKind } | { type: "edit"; id: string };

/** Add, edit, test, choose and remove data sources. */
export function DataSourcesDialog() {
  const { dialogOpen, closeDialog } = useDataSources();
  if (!dialogOpen) return null;
  return <DialogBody onClose={closeDialog} />;
}

function DialogBody({ onClose }: { onClose: () => void }) {
  const { sources, activeId, apply, activate, dialogFocusId } = useDataSources();
  const [pane, setPane] = useState<Pane>(() => {
    const focus = dialogFocusId ?? activeId;
    return focus && sources.some((s) => s.id === focus) ? { type: "edit", id: focus } : { type: "pick" };
  });

  const editing = pane.type === "edit" ? sources.find((s) => s.id === pane.id) ?? null : null;

  return (
    <Dialog
      open
      onClose={onClose}
      icon={<Database className="w-4 h-4" />}
      title="Data sources"
      description="Where Unify Ops reads your sales, purchases and balances from"
      size="max-w-4xl"
    >
      <div className="grid grid-cols-1 md:grid-cols-[240px_minmax(0,1fr)] min-h-[420px] overflow-hidden">
        {/* Source list */}
        <aside className="border-b md:border-b-0 md:border-r border-slate-100 bg-slate-50/60 p-2 flex flex-col gap-1 overflow-y-auto scroll-quiet max-h-[30dvh] md:max-h-none">
          {sources.length === 0 && <p className="px-3 py-4 text-[12.5px] text-slate-500">No sources yet.</p>}
          {sources.map((s) => {
            const Kind = KINDS[s.kind];
            const selected = editing?.id === s.id;
            return (
              <Button
                key={s.id}
                variant="ghost"
                aria-current={selected ? "true" : undefined}
                onClick={() => setPane({ type: "edit", id: s.id })}
                className={`relative h-auto w-full flex-col items-stretch gap-0 text-left font-normal px-3 py-2.5 rounded-lg transition ${
                  selected ? "bg-white hover:bg-white ring-1 ring-slate-200 shadow-[0_1px_2px_rgb(15_23_42/0.06)]" : "hover:bg-white/70"
                }`}
              >
                <span className="flex items-center gap-2">
                  <SourceLogo kind={s.kind} className="w-3.5 h-3.5 shrink-0" />
                  <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-slate-900">{s.label}</span>
                  {s.id === activeId && (
                    <span className="shrink-0 text-[11px] font-medium text-teal-700" title="Pages read from this source">
                      In use
                    </span>
                  )}
                </span>
                <span className="mt-0.5 block pl-[22px] truncate text-[11.5px] text-slate-500">
                  {Kind.name}
                </span>
              </Button>
            );
          })}
          <Button
            variant="ghost"
            onClick={() => setPane({ type: "pick" })}
            className={`mt-1 h-auto w-full justify-start gap-2 px-3 py-2 rounded-lg text-[13px] font-medium transition ${
              pane.type !== "edit" ? "bg-white hover:bg-white text-teal-800 hover:text-teal-800 ring-1 ring-slate-200" : "text-teal-700 hover:text-teal-800 hover:bg-white/70"
            }`}
          >
            <Plus className="w-3.5 h-3.5" />
            Add a source
          </Button>
        </aside>

        {/* Right pane */}
        <div className="min-w-0 overflow-y-auto max-h-[70dvh]">
          {pane.type === "pick" && (
            <div className="p-5">
              <h4 className="text-[14px] font-semibold text-slate-900">Add a source</h4>
              <p className="mt-0.5 text-[12.5px] text-slate-500">Choose what to connect. You can add as many as you need.</p>
              <ul className="mt-4 grid grid-cols-1 sm:grid-cols-2 gap-2">
                {KIND_ORDER.map((k) => {
                  const K = KINDS[k];
                  return (
                    <li key={k}>
                      <Button
                        variant="ghost"
                        onClick={() => setPane({ type: "new", kind: k })}
                        className="w-full h-full justify-start items-start whitespace-normal text-left font-normal p-3.5 rounded-xl ring-1 ring-slate-200 hover:ring-teal-600/40 hover:bg-teal-50/30 transition gap-3"
                      >
                        <SourceLogoTile kind={k} />
                        <span className="min-w-0">
                          <span className="block text-[13px] font-semibold text-slate-900">{K.name}</span>
                          <span className="mt-0.5 block text-[12px] text-slate-500 leading-snug">{K.blurb}</span>
                        </span>
                      </Button>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}

          {pane.type === "new" && (
            <SourceForm
              key={`new-${pane.kind}`}
              kind={pane.kind}
              onBack={() => setPane({ type: "pick" })}
              onSaved={(listing, id) => {
                apply(listing);
                setPane({ type: "edit", id });
              }}
            />
          )}

          {editing && (
            <SourceForm
              key={`edit-${editing.id}`}
              kind={editing.kind}
              source={editing}
              isActive={editing.id === activeId}
              onActivate={() => activate(editing.id)}
              onSaved={(listing) => apply(listing)}
              onRemoved={(listing) => {
                apply(listing);
                setPane(listing.active_id ? { type: "edit", id: listing.active_id } : { type: "pick" });
              }}
            />
          )}
        </div>
      </div>
    </Dialog>
  );
}

export function SourceForm({
  kind,
  source,
  isActive,
  onBack,
  onActivate,
  onSaved,
  onRemoved,
}: {
  kind: SourceKind;
  source?: DataSource;
  isActive?: boolean;
  onBack?: () => void;
  onActivate?: () => Promise<void>;
  onSaved: (listing: { active_id: string | null; sources: DataSource[] }, id: string) => void;
  onRemoved?: (listing: { active_id: string | null; sources: DataSource[] }) => void;
}) {
  const K = KINDS[kind];
  const [values, setValues] = useState<Record<string, string>>(() => {
    const v: Record<string, string> = {};
    for (const f of K.fields) {
      const existing = source ? (source as unknown as Record<string, unknown>)[f.key] : undefined;
      v[f.key] = f.secret ? "" : existing === undefined || existing === null ? (f.key === "sslMode" ? "require" : "") : String(existing);
    }
    return v;
  });
  const [busy, setBusy] = useState<"save" | "test" | "remove" | "activate" | null>(null);
  const [message, setMessage] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);

  const missing = K.fields.some(
    (f) => f.required && !values[f.key]?.trim() && !(f.secret && source?.has_secret?.[f.key])
  );

  async function run<T>(what: typeof busy, fn: () => Promise<T>, done?: (r: T) => void) {
    setBusy(what);
    setMessage(null);
    try {
      done?.(await fn());
    } catch (err) {
      setMessage({ tone: "error", text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(null);
    }
  }

  const save = (e: React.FormEvent) => {
    e.preventDefault();
    if (missing || busy) return;
    const input: SourceInput = { kind, ...values };
    run("save", () => (source ? updateSource(source.id, input) : createSource(input)), (r) => {
      setMessage({ tone: "ok", text: `Connected. ${r.test.detail}.` });
      setValues((v) => Object.fromEntries(Object.entries(v).map(([k, val]) => [k, K.fields.find((f) => f.key === k)?.secret ? "" : val])));
      onSaved(r, r.source.id);
    });
  };

  return (
    <form onSubmit={save} className="p-5 space-y-4">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          {onBack && (
            <Button
              type="button"
              variant="link"
              size="xs"
              onClick={onBack}
              className="mb-2 h-auto p-0 has-[>svg]:px-0 gap-1 text-[12px] font-normal text-slate-500 hover:text-slate-800 hover:no-underline"
            >
              <ArrowLeft className="w-3.5 h-3.5" /> All source types
            </Button>
          )}
          <h4 className="flex items-center gap-2 text-[14px] font-semibold text-slate-900">
            <SourceLogo kind={kind} className="w-4 h-4" />
            {source ? source.label : `Connect ${K.name}`}
          </h4>
          <p className="mt-0.5 text-[12.5px] text-slate-500">{source ? `${K.name}, ${sourceSubtitle(source)}` : K.blurb}</p>
        </div>
        {source &&
          (isActive ? (
            <span className="shrink-0 inline-flex items-center gap-1 text-[12px] font-medium text-teal-700">
              <Check className="w-3.5 h-3.5" /> In use
            </span>
          ) : (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={!!busy}
              onClick={() => onActivate && run("activate", onActivate)}
              className="shrink-0 text-[12.5px]"
            >
              {busy === "activate" && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              Use this source
            </Button>
          ))}
      </div>

      {source && source.capabilities && (
        <p className="text-[12px] text-slate-500">
          {source.capabilities.summary ? "Feeds the Summary page." : "Connected. The Summary page can't read this source type yet."}
          {typeof source.capabilities.tools === "number" && ` ${source.capabilities.tools} tools available.`}
          {source.kind === "bigquery" && source.client_email && ` Reads as ${source.client_email}.`}
        </p>
      )}

      <div className="grid grid-cols-2 gap-3">
        {K.fields.map((f) => {
          const id = `src-${f.key}`;
          const saved = f.secret && source?.has_secret?.[f.key];
          const setValue = (value: string) => setValues((v) => ({ ...v, [f.key]: value }));
          const common = {
            id,
            value: values[f.key] ?? "",
            onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setValue(e.target.value),
            className: inputClass,
          };
          return (
            <div key={f.key} className={f.half ? "col-span-2 sm:col-span-1" : "col-span-2"}>
              <Label htmlFor={id} className="block text-[12.5px] font-medium leading-normal text-slate-700 mb-1">
                {f.label}
                {f.hint && <span className="ml-1.5 font-normal text-slate-400">{f.hint}</span>}
              </Label>
              {f.type === "textarea" ? (
                <Textarea
                  {...common}
                  rows={5}
                  spellCheck={false}
                  placeholder={saved ? "Saved. Paste a new key to replace it" : f.placeholder}
                  className={inputClass + " min-h-0 font-mono text-[12px] md:text-[12px] resize-y"}
                />
              ) : f.type === "select" ? (
                <Select value={values[f.key] ?? ""} onValueChange={setValue}>
                  <SelectTrigger id={id} className={inputClass}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {f.options?.map((o) => (
                      <SelectItem key={o.value} value={o.value} className="text-[13px]">
                        {o.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              ) : (
                <Input
                  {...common}
                  type={f.type === "password" ? "password" : f.type === "number" ? "number" : "text"}
                  autoComplete={f.secret ? "off" : undefined}
                  placeholder={saved ? "Saved. Leave empty to keep it" : f.placeholder}
                />
              )}
            </div>
          );
        })}
      </div>

      {K.help && <p className="text-[12px] text-slate-500 leading-relaxed">{K.help}</p>}

      {source && (source.kind === "odoo" || source.kind === "zoho_mcp") && source.capabilities && (
        <SourceTools sourceId={source.id} syncedAt={source.capabilities.synced_at} />
      )}

      {message && (
        <Alert
          role={message.tone === "error" ? "alert" : "status"}
          className={`rounded-lg px-3 py-2 border-0 ring-1 ring-inset ${
            message.tone === "ok" ? "bg-emerald-50 text-emerald-800 ring-emerald-600/20" : "bg-rose-50 text-rose-800 ring-rose-600/20"
          }`}
        >
          <AlertDescription className="col-start-1 col-span-2 text-[12.5px] text-current">{message.text}</AlertDescription>
        </Alert>
      )}

      <div className="flex flex-wrap items-center gap-2 pt-1">
        {source && onRemoved && (
          <>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setConfirmRemove(true)}
              className="mr-auto text-rose-600 hover:text-rose-700 hover:bg-rose-50"
            >
              <Trash2 className="w-3.5 h-3.5" />
              Remove
            </Button>
            <AlertDialog open={confirmRemove} onOpenChange={(o) => !busy && setConfirmRemove(o)}>
              <AlertDialogContent className="rounded-2xl">
                <AlertDialogHeader>
                  <AlertDialogTitle className="text-[15px]">Remove {source.label}?</AlertDialogTitle>
                  <AlertDialogDescription className="text-[13px]">
                    Its connection details and stored data are deleted from Unify Ops. Nothing changes in {K.name}.
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel disabled={!!busy}>Keep</AlertDialogCancel>
                  <Button
                    type="button"
                    variant="destructive"
                    disabled={!!busy}
                    onClick={() => run("remove", () => deleteSource(source.id), onRemoved)}
                  >
                    {busy === "remove" && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                    Remove
                  </Button>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          </>
        )}
        {!source && <span className="mr-auto" />}
        {source && (
          <Button
            type="button"
            variant="outline"
            disabled={!!busy}
            onClick={() =>
              run("test", () => testSource(source.id), (r) => setMessage({ tone: "ok", text: `Connected. ${r.detail}.` }))
            }
          >
            {busy === "test" && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
            Test connection
          </Button>
        )}
        <Button type="submit" disabled={missing || !!busy}>
          {busy === "save" && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
          {busy === "save" ? "Connecting…" : source ? "Save changes" : "Connect"}
        </Button>
      </div>
    </form>
  );
}

/** The tools a connected MCP source offers, with what each one does, and a sync to reload them. */
function SourceTools({ sourceId, syncedAt }: { sourceId: string; syncedAt?: string }) {
  const { reload } = useDataSources();
  const [tools, setTools] = useState<SourceTool[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [synced, setSynced] = useState<{ at: string; added: string[]; removed: string[] } | null>(null);

  useEffect(() => {
    let ignore = false;
    fetchSourceTools(sourceId)
      .then((r) => !ignore && setTools(r.tools))
      .catch((err: unknown) => !ignore && setError(err instanceof Error ? err.message : String(err)));
    return () => {
      ignore = true;
    };
  }, [sourceId]);

  const sync = async () => {
    setSyncing(true);
    setError(null);
    try {
      const before = new Set((tools ?? []).map((t) => t.name));
      const r = await syncSourceTools(sourceId);
      const after = new Set(r.tools.map((t) => t.name));
      setTools(r.tools);
      setSynced({
        at: r.synced_at,
        added: r.tools.filter((t) => !before.has(t.name)).map((t) => t.name),
        removed: [...before].filter((n) => !after.has(n)),
      });
      await reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSyncing(false);
    }
  };

  const lastSync = synced?.at ?? syncedAt;

  return (
    <section className="rounded-xl ring-1 ring-slate-200 overflow-hidden" aria-label="Tools">
      <header className="flex items-center justify-between gap-3 px-3.5 py-2.5 bg-slate-50/80 border-b border-slate-100">
        <div className="min-w-0">
          <h5 className="text-[12.5px] font-semibold text-slate-800">MCP tools</h5>
          <p className="text-[11.5px] text-slate-500">
            {tools ? `${tools.length} available, ${tools.filter((t) => t.read_only).length} read-only` : "Loading…"}
            {lastSync &&
              `. Synced ${new Date(lastSync).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}`}
          </p>
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={sync}
          disabled={syncing}
          className="h-7 px-2.5 text-[12px] shrink-0"
          title="Reconnect to the MCP server and reload its tools"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${syncing ? "animate-spin" : ""}`} />
          {syncing ? "Syncing…" : "Sync tools"}
        </Button>
      </header>
      {synced && (
        <p role="status" className="px-3.5 py-2 text-[12px] text-emerald-800 bg-emerald-50/70 border-b border-emerald-100">
          {synced.added.length || synced.removed.length
            ? [
                synced.added.length ? `Added ${synced.added.join(", ")}` : "",
                synced.removed.length ? `Removed ${synced.removed.join(", ")}` : "",
              ]
                .filter(Boolean)
                .join(". ")
            : "Tool list is up to date."}
        </p>
      )}
      {error ? (
        <p className="px-3.5 py-3 text-[12.5px] text-rose-700">{error}</p>
      ) : !tools ? (
        <div className="px-3.5 py-4 flex justify-center text-slate-400">
          <Loader2 className="w-4 h-4 animate-spin" />
        </div>
      ) : tools.length === 0 ? (
        <p className="px-3.5 py-3 text-[12.5px] text-slate-500">This server offers no tools.</p>
      ) : (
        <ul className="divide-y divide-slate-100 max-h-72 overflow-y-auto scroll-quiet">
          {tools.map((t) => (
            <li key={t.name} className="px-3.5 py-2.5">
              <div className="flex items-center gap-2">
                <code className="text-[12px] font-medium text-slate-900">{t.name}</code>
                <span
                  className={`text-[11px] ${t.read_only ? "text-slate-400" : "text-amber-700"}`}
                  title={t.read_only ? "Only reads data" : "May change data in the source"}
                >
                  {t.read_only ? "Reads" : "Can change data"}
                </span>
              </div>
              {t.description && <p className="mt-0.5 text-[12px] text-slate-500 leading-snug">{t.description}</p>}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

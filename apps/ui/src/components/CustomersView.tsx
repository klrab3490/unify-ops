"use client";

import React, { useEffect, useMemo, useState } from "react";
import { Download, Loader2, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ClientExportKind, ClientExportRow, ClientRole, downloadClientExport, fetchClientExport, setClientRoles } from "@/lib/api";

const KINDS: { id: ClientExportKind; label: string }[] = [
  { id: "all", label: "All" },
  { id: "client", label: "Clients" },
  { id: "vendor", label: "Vendors" },
];
const ROLES: ClientRole[] = ["Client", "Vendor"];

/**
 * Customers tab: every company contact in Odoo ("Is a Company"), in the export's
 * columns, with Client or Vendor editable per row and a CSV download.
 */
export function CustomersView({ onError }: { onError: (msg: string) => void }) {
  const [kind, setKind] = useState<ClientExportKind>("all");
  const [data, setData] = useState<{ columns: string[]; rows: ClientExportRow[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [savingId, setSavingId] = useState<number | null>(null);
  const [downloading, setDownloading] = useState(false);
  const [version, setVersion] = useState(0);

  useEffect(() => {
    let ignore = false;
    fetchClientExport(kind)
      .then((r) => {
        if (ignore) return;
        setData(r);
        setError(null);
      })
      .catch((e: unknown) => !ignore && setError(e instanceof Error ? e.message : String(e)));
    return () => {
      ignore = true;
    };
  }, [kind, version]);

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    const all = data?.rows ?? [];
    if (!q) return all;
    return all.filter((r) => Object.values(r.row).some((v) => v.toLowerCase().includes(q)));
  }, [data, query]);

  const setRole = async (r: ClientExportRow, role: ClientRole) => {
    setSavingId(r.id);
    try {
      await setClientRoles({ [String(r.id)]: role === r.odoo_role ? null : role });
      setVersion((v) => v + 1);
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e));
    } finally {
      setSavingId(null);
    }
  };

  const download = async () => {
    setDownloading(true);
    try {
      await downloadClientExport(kind);
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e));
    } finally {
      setDownloading(false);
    }
  };

  const columns = (data?.columns ?? []).filter((c) => c !== "Client or Vendor");

  return (
    <section className="bg-white rounded-xl ring-1 ring-slate-200/80 shadow-[0_1px_2px_rgb(15_23_42/0.04)] overflow-hidden" aria-label="Customers">
      <div className="px-4 py-3 flex flex-wrap items-center gap-2 border-b border-slate-100">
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
              className="h-auto px-3 py-1.5 rounded-md text-[13px] font-medium text-slate-600 hover:bg-transparent hover:text-slate-900 data-[state=on]:bg-white data-[state=on]:text-slate-900 data-[state=on]:shadow-[0_1px_2px_rgb(15_23_42/0.12)]"
            >
              {k.label}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
        <div className="relative flex-1 min-w-[220px]">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search the list"
            aria-label="Search the list"
            className="pl-9 text-[13px] md:text-[13px] rounded-lg bg-slate-50 border-slate-200 shadow-none placeholder:text-slate-400 focus-visible:bg-white"
          />
        </div>
        <span className="text-[12.5px] text-slate-500 px-1">
          {data ? `${rows.length === data.rows.length ? data.rows.length : `${rows.length} of ${data.rows.length}`} companies` : ""}
        </span>
        <Button onClick={download} disabled={!data || downloading || data.rows.length === 0} className="ml-auto">
          {downloading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Download className="w-3.5 h-3.5" />}
          Export CSV
        </Button>
      </div>

      {error ? (
        <p className="px-6 py-6 text-[13px] text-rose-700">{error}</p>
      ) : !data ? (
        <div className="p-10 flex justify-center text-slate-400">
          <Loader2 className="w-5 h-5 animate-spin" />
        </div>
      ) : (
        <div className="overflow-auto scroll-quiet max-h-[calc(100vh-300px)]">
          {/* overflow-visible on the Table's own container keeps the sticky header sticking to this scroller */}
          <Table containerClassName="overflow-visible" className="text-[12.5px]">
            <TableHeader className="sticky top-0 bg-slate-50 text-slate-600 z-10">
              <TableRow className="hover:bg-transparent">
                {[...columns, "Client or Vendor"].map((c) => (
                  <TableHead key={c} className="h-auto px-3 py-2 text-slate-600 border-b border-slate-200">
                    {c}
                  </TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((r) => (
                <TableRow key={r.id} className="border-slate-100 hover:bg-slate-50/60 align-top">
                  {columns.map((c) => (
                    <TableCell
                      key={c}
                      className={`px-3 py-2 align-top ${
                        c === "Company Name"
                          ? "font-medium text-slate-900 min-w-[200px] max-w-[260px] whitespace-normal"
                          : c.startsWith("Address")
                            ? "text-slate-700 min-w-[160px] max-w-[200px] whitespace-normal"
                            : "text-slate-700"
                      }`}
                    >
                      {r.row[c] || <span className="text-slate-300">–</span>}
                    </TableCell>
                  ))}
                  <TableCell className="px-3 py-1.5 align-top">
                    <div className="flex items-center gap-1.5">
                      <Select
                        value={r.row["Client or Vendor"]}
                        disabled={savingId === r.id}
                        onValueChange={(v) => setRole(r, v as ClientRole)}
                      >
                        <SelectTrigger
                          size="sm"
                          aria-label={`Client or Vendor for ${r.row["Company Name"]}`}
                          className={`w-[112px] text-[12.5px] ${r.role_set ? "bg-teal-50 border-teal-600/30 text-teal-900" : "bg-white"}`}
                        >
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent align="end">
                          {ROLES.map((role) => (
                            <SelectItem key={role} value={role} className="text-[13px]">
                              {role}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      {savingId === r.id && <Loader2 className="w-3.5 h-3.5 animate-spin text-slate-400" />}
                      {r.role_set && savingId !== r.id && (
                        <span className="text-[11px] text-slate-500" title={`From Odoo's bills this would be ${r.odoo_role}`}>
                          set here
                        </span>
                      )}
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          {rows.length === 0 && <p className="px-6 py-6 text-[13px] text-slate-500">No company matches “{query.trim()}”.</p>}
        </div>
      )}
    </section>
  );
}

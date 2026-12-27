import React from "react";
import { siGooglebigquery, siOdoo, siPostgresql, siZoho, type SimpleIcon } from "simple-icons";
import { SourceKind } from "@/types/data-sources";

/** Brand marks from Simple Icons (CC0), used to show which software a source connects to. */
const LOGOS: Record<SourceKind, { icon: SimpleIcon; name: string }> = {
  odoo: { icon: siOdoo, name: "Odoo" },
  zoho_mcp: { icon: siZoho, name: "Zoho" },
  bigquery: { icon: siGooglebigquery, name: "Google BigQuery" },
  postgres: { icon: siPostgresql, name: "PostgreSQL" },
};

export function SourceLogo({ kind, className = "w-4 h-4", mono = false }: { kind: SourceKind; className?: string; mono?: boolean }) {
  const { icon, name } = LOGOS[kind];
  return (
    <svg viewBox="0 0 24 24" role="img" aria-label={name} className={className} fill={mono ? "currentColor" : `#${icon.hex}`}>
      <title>{name}</title>
      <path d={icon.path} />
    </svg>
  );
}

/** The logo on a soft tile, for lists and the navbar. */
export function SourceLogoTile({ kind, size = "md" }: { kind: SourceKind; size?: "sm" | "md" | "lg" }) {
  const box = size === "lg" ? "w-10 h-10 rounded-xl" : size === "sm" ? "w-6 h-6 rounded-md" : "w-8 h-8 rounded-lg";
  const logo = size === "lg" ? "w-5 h-5" : size === "sm" ? "w-3.5 h-3.5" : "w-4 h-4";
  return (
    <span className={`${box} bg-white ring-1 ring-slate-200 flex items-center justify-center shrink-0`}>
      <SourceLogo kind={kind} className={logo} />
    </span>
  );
}

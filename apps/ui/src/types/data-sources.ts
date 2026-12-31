/** Where Unify Ops reads data from. Secrets stay on the server; `has_secret` says which are set. */
export type SourceKind = "odoo" | "zoho_mcp" | "bigquery" | "postgres";

export interface DataSource {
  id: string;
  kind: SourceKind;
  label: string;
  capabilities?: { summary: boolean; tools?: number; synced_at?: string };
  has_secret: Record<string, boolean>;
  // Kind-specific, non-secret fields
  url?: string;
  db?: string;
  login?: string;
  projectId?: string;
  location?: string;
  dataset?: string;
  client_email?: string | null;
  host?: string;
  port?: number;
  database?: string;
  user?: string;
  sslMode?: "disable" | "require" | "verify-full";
}

export interface SourcesListing {
  active_id: string | null;
  sources: DataSource[];
}

export interface SourceTestResult {
  ok: true;
  detail: string;
  capabilities: { summary: boolean; tools?: number };
}

export type SourceInput = Record<string, string | number | undefined> & { kind: SourceKind };

export interface CacheMeta {
  cached: boolean;
  fetched_at: string;
}

export interface SourceTool {
  name: string;
  description: string;
  read_only: boolean;
}

/** The company the Odoo user is signed in as. */
export interface SourceCompany {
  id: number;
  name: string;
  currency: string | null;
  logo_data_url: string | null;
}

export interface SummaryCompany {
  id: number;
  name: string;
  currency: string | null;
}

export type SummaryGranularity = "month" | "year";

export interface SalesPurchasePeriod {
  key: string;
  label: string;
  /** Before VAT, net of credit notes and refunds. */
  sales: number;
  purchase: number;
  net: number;
  /** VAT on those documents; net_vat is output VAT less input VAT. */
  sales_vat: number;
  purchase_vat: number;
  net_vat: number;
  /** Including VAT. */
  sales_total: number;
  purchase_total: number;
  net_total: number;
  sales_count: number;
  purchase_count: number;
}

export interface SalesPurchaseSummary {
  granularity: SummaryGranularity;
  year: number | null;
  currency: string | null;
  totals: Omit<SalesPurchasePeriod, "key" | "label">;
  periods: SalesPurchasePeriod[];
  cache_meta?: CacheMeta;
  /** Set when companies use different currencies and this summary covers one of them. */
  company?: { id: number; name: string } | null;
  companies?: SummaryCompany[];
  source?: { id: string; label: string; kind: SourceKind };
}

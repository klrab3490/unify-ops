import { AuditResponse, CustomerDetailResponse, ReminderLevel } from "@/types/odoo";
import {
  SalesPurchaseSummary,
  SourceInput,
  SourceTestResult,
  SourcesListing,
  SummaryGranularity,
  DataSource,
  SourceTool,
  SourceCompany,
} from "@/types/data-sources";
import { ProductSearchItem, ProductSummaryResponse, SummaryDataSource } from "@/types/summary";
import { BankCashAccountsResponse, BankCashLedgerResponse } from "@/types/bank-cash";
import {
  OdooInstanceUpsertPayload,
  OdooTestResponse,
  SetupConfigResponse,
  SetupConfigUpdatePayload,
  SetupUserPublic,
  VersionCheckResponse,
  WindowsUpdateInstallResponse,
} from "@/types/setup";

const API_BASE = "";

// ─── Session ──────────────────────────────────────────────────────────────────
// When sign-in is required, the server wants the session token on every request.
// It's kept for this browser tab only.
const SESSION_KEY = "unify-ops-session";

export function getSessionToken(): string | null {
  if (typeof window === "undefined") return null;
  return window.sessionStorage.getItem(SESSION_KEY);
}

export function setSessionToken(token: string | null) {
  if (typeof window === "undefined") return;
  if (token) window.sessionStorage.setItem(SESSION_KEY, token);
  else window.sessionStorage.removeItem(SESSION_KEY);
}

/** Every request in this module goes through here, so none can miss the session header. */
const fetch: typeof globalThis.fetch = (input, init = {}) => {
  const token = getSessionToken();
  if (!token) return globalThis.fetch(input, init);
  const headers = new Headers(init.headers);
  headers.set("x-unify-session", token);
  return globalThis.fetch(input, { ...init, headers });
};

/** An error response from the API, keeping the HTTP status (e.g. 409 = needs setup). */
export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

async function handleResponse<T>(res: Response): Promise<T> {
  if (!res.ok) {
    let errorDetail = `HTTP ${res.status}: ${res.statusText}`;
    try {
      const data = await res.json();
      if (data.detail) {
        errorDetail = typeof data.detail === "string" ? data.detail : JSON.stringify(data.detail);
      } else if (typeof data.error === "string") {
        errorDetail = data.error;
      }
    } catch {
      // ignore json parse error
    }
    throw new ApiError(errorDetail, res.status);
  }
  return res.json() as Promise<T>;
}

export async function fetchAuditData(
  minBalance: number = 0.01,
  date?: string,
  period: string = "this_month",
  minInvoiceAgeDays: number = 30,
  partnerType: "debtor" | "creditor" | "all" = "debtor",
  refresh: boolean = false
): Promise<AuditResponse> {
  const params = new URLSearchParams();
  if (minBalance) params.append("min_balance", minBalance.toString());
  if (date) {
    params.append("date", date);
  } else if (period) {
    params.append("period", period);
  }
  if (minInvoiceAgeDays) {
    params.append("min_invoice_age_days", minInvoiceAgeDays.toString());
  }
  params.append("partner_type", partnerType);
  if (refresh) {
    params.append("refresh", "true");
  }

  const url = `${API_BASE}/api/v1/emails/audit-outstanding${params.toString() ? `?${params.toString()}` : ""}`;
  const res = await fetch(url, { cache: "no-store" });
  return handleResponse<AuditResponse>(res);
}

export async function fetchCustomerOutstandingLines(outstandingId: number): Promise<CustomerDetailResponse> {
  const url = `${API_BASE}/api/v1/emails/outstanding-lines/${outstandingId}`;
  const res = await fetch(url, { cache: "no-store" });
  return handleResponse<CustomerDetailResponse>(res);
}

export async function fetchMonthlyPending(outstandingId: number): Promise<CustomerDetailResponse> {
  const url = `${API_BASE}/api/v1/emails/monthly-pending/${outstandingId}`;
  const res = await fetch(url, { cache: "no-store" });
  return handleResponse<CustomerDetailResponse>(res);
}

export interface SendCustomizedStatementPayload {
  outstanding_id: number;
  reminder_level: string;
  custom_subject?: string | null;
  custom_note?: string | null;
  recipient_email_override?: string | null;
  to_emails?: string[] | null;
  cc_emails?: string[] | null;
  force_send?: boolean;
  bypass_skip?: boolean;
}

export async function sendCustomizedStatement(payload: SendCustomizedStatementPayload) {
  const url = `${API_BASE}/api/v1/emails/send-customized-statement`;
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return handleResponse<{ status: string; message: string; mail_id?: number }>(res);
}

export async function updateCustomerEmails(
  outstandingId: number,
  toEmails: string[],
  ccEmails: string[] = []
) {
  const url = `${API_BASE}/api/v1/emails/${outstandingId}/emails`;
  const res = await fetch(url, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ to_emails: toEmails, cc_emails: ccEmails }),
  });
  return handleResponse<{
    success: boolean;
    email: string;
    to_emails: string[];
    cc_emails: string[];
    message: string;
  }>(res);
}

export async function fetchSkippedAccounts() {
  const url = `${API_BASE}/api/v1/emails/skipped-accounts`;
  const res = await fetch(url, { cache: "no-store" });
  return handleResponse<Array<{ outstanding_id: number; partner_id?: number; name: string; email?: string; reason?: string }>>(res);
}

export async function toggleSkipSOA(outstandingId: number, skip: boolean = true, reason?: string) {
  const url = `${API_BASE}/api/v1/emails/skip-soa`;
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ outstanding_id: outstandingId, skip, reason }),
  });
  return handleResponse<{ outstanding_id: number; skip: boolean; status: string; message: string }>(res);
}

export async function flushOutgoingMailQueue() {
  const url = `${API_BASE}/api/v1/emails/flush-queue`;
  const res = await fetch(url, { method: "POST" });
  return handleResponse<{ status: string; message: string }>(res);
}

export async function retryFailedEmails() {
  const url = `${API_BASE}/api/v1/emails/retry-failed`;
  const res = await fetch(url, { method: "POST" });
  return handleResponse<{ status: string; message: string }>(res);
}

export async function registerOdooTemplates() {
  const url = `${API_BASE}/api/v1/emails/register-odoo-templates`;
  const res = await fetch(url, { method: "POST" });
  return handleResponse<{ status: string; message: string }>(res);
}


export interface OdooHealthDetail {
  status: "connected" | "disconnected";
  url?: string;
  database?: string;
  username?: string;
  server_version?: string | null;
  authenticated_uid?: number | null;
  error?: string | null;
}

export interface BackendHealthResponse {
  status: "online" | "offline";
  app_name?: string;
  environment?: string;
  email_mode?: string;
  odoo: OdooHealthDetail;
}

export async function checkBackendHealth(): Promise<BackendHealthResponse> {
  const url = `${API_BASE}/api/v1/health`;
  const res = await fetch(url, { cache: "no-store" });
  return handleResponse<BackendHealthResponse>(res);
}

// ─── Company API ─────────────────────────────────────────────────────────────

import { Company, CompanyUpdatePayload, LocationMetadata } from "@/types/company";
import {
  PricelistSummary,
  PricelistDetail,
  ProductOption,
  PricelistCreatePayload,
  PricelistUpdatePayload,
  PricelistItem,
  PricelistItemCreatePayload,
  PricelistItemUpdatePayload,
  PricelistPartnerInfo,
  PricelistPartnerUpdatePayload,
  CustomerOption,
  CurrencyOption,
  PriceComparisonResponse,
  CompanyPricingListResponse,
  ApplyInvoicePricePayload,
  BatchApplyInvoicePricePayload,
} from "@/types/pricelist";
import {
  UnmappedPaymentsResponse,
  ReconcilePaymentPayload,
  ReconcilePaymentResponse,
} from "@/types/payment";

export async function fetchCompanies(): Promise<Company[]> {
  const url = `${API_BASE}/api/v1/companies`;
  const res = await fetch(url, { cache: "no-store" });
  return handleResponse<Company[]>(res);
}

export async function fetchCompany(id: number): Promise<Company> {
  const url = `${API_BASE}/api/v1/companies/${id}`;
  const res = await fetch(url, { cache: "no-store" });
  return handleResponse<Company>(res);
}

export async function updateCompany(id: number, payload: CompanyUpdatePayload): Promise<Company> {
  const url = `${API_BASE}/api/v1/companies/${id}`;
  const res = await fetch(url, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return handleResponse<Company>(res);
}

export async function fetchLocationsMetadata(countryId?: number): Promise<LocationMetadata> {
  const params = countryId ? `?country_id=${countryId}` : "";
  const url = `${API_BASE}/api/v1/companies/metadata/locations${params}`;
  const res = await fetch(url, { cache: "no-store" });
  return handleResponse<LocationMetadata>(res);
}

// ─── Price Lists API ─────────────────────────────────────────────────────────

export async function fetchPricelists(search?: string, activeOnly: boolean = false, refresh: boolean = false): Promise<PricelistSummary[]> {
  const params = new URLSearchParams();
  if (refresh) params.append("refresh", "true");
  if (search) params.append("search", search);
  if (activeOnly) params.append("active_only", "true");
  const url = `${API_BASE}/api/v1/pricelists${params.toString() ? `?${params.toString()}` : ""}`;
  const res = await fetch(url, { cache: "no-store" });
  return handleResponse<PricelistSummary[]>(res);
}

export async function fetchPricelist(id: number): Promise<PricelistDetail> {
  const url = `${API_BASE}/api/v1/pricelists/${id}`;
  const res = await fetch(url, { cache: "no-store" });
  return handleResponse<PricelistDetail>(res);
}

export async function createPricelist(payload: PricelistCreatePayload): Promise<PricelistSummary> {
  const url = `${API_BASE}/api/v1/pricelists`;
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return handleResponse<PricelistSummary>(res);
}

export async function updatePricelist(id: number, payload: PricelistUpdatePayload): Promise<PricelistSummary> {
  const url = `${API_BASE}/api/v1/pricelists/${id}`;
  const res = await fetch(url, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return handleResponse<PricelistSummary>(res);
}

export async function deletePricelist(id: number): Promise<{ success: boolean; message: string; deleted_id: number }> {
  const url = `${API_BASE}/api/v1/pricelists/${id}`;
  const res = await fetch(url, { method: "DELETE" });
  return handleResponse<{ success: boolean; message: string; deleted_id: number }>(res);
}

export async function fetchCurrencyOptions(): Promise<CurrencyOption[]> {
  const url = `${API_BASE}/api/v1/pricelists/currencies/options`;
  const res = await fetch(url, { cache: "no-store" });
  return handleResponse<CurrencyOption[]>(res);
}

export async function fetchProductOptions(search?: string): Promise<ProductOption[]> {
  const params = new URLSearchParams();
  if (search) params.append("search", search);
  const url = `${API_BASE}/api/v1/pricelists/products/options${params.toString() ? `?${params.toString()}` : ""}`;
  const res = await fetch(url, { cache: "no-store" });
  return handleResponse<ProductOption[]>(res);
}

export async function createPricelistItem(payload: PricelistItemCreatePayload): Promise<PricelistItem> {
  const url = `${API_BASE}/api/v1/pricelists/items`;
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return handleResponse<PricelistItem>(res);
}

export async function updatePricelistItem(id: number, payload: PricelistItemUpdatePayload): Promise<PricelistItem> {
  const url = `${API_BASE}/api/v1/pricelists/items/${id}`;
  const res = await fetch(url, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return handleResponse<PricelistItem>(res);
}

export async function deletePricelistItem(id: number): Promise<{ success: boolean; message: string }> {
  const url = `${API_BASE}/api/v1/pricelists/items/${id}`;
  const res = await fetch(url, { method: "DELETE" });
  return handleResponse<{ success: boolean; message: string }>(res);
}

export async function updatePricelistPartner(
  pricelistId: number,
  payload: PricelistPartnerUpdatePayload
): Promise<PricelistPartnerInfo> {
  const url = `${API_BASE}/api/v1/pricelists/${pricelistId}/partner`;
  const res = await fetch(url, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return handleResponse<PricelistPartnerInfo>(res);
}

export async function fetchCustomerOptions(search?: string): Promise<CustomerOption[]> {
  const params = new URLSearchParams();
  if (search) params.append("search", search);
  const url = `${API_BASE}/api/v1/pricelists/customers/options${params.toString() ? `?${params.toString()}` : ""}`;
  const res = await fetch(url, { cache: "no-store" });
  return handleResponse<CustomerOption[]>(res);
}

export async function linkCustomerToPricelist(
  pricelistId: number,
  partnerId: number
): Promise<PricelistPartnerInfo> {
  const url = `${API_BASE}/api/v1/pricelists/${pricelistId}/link-partner`;
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ partner_id: partnerId }),
  });
  return handleResponse<PricelistPartnerInfo>(res);
}

export async function fetchPricelistInvoiceComparison(
  pricelistId: number,
  partnerId?: number,
  limit: number = 50,
  discrepancyOnly: boolean = false,
  dateFilter: string = "this_or_last_month",
  refresh: boolean = false
): Promise<PriceComparisonResponse> {
  const params = new URLSearchParams();
  if (refresh) params.append("refresh", "true");
  if (partnerId) params.append("partner_id", partnerId.toString());
  if (limit) params.append("limit", limit.toString());
  if (discrepancyOnly) params.append("discrepancy_only", "true");
  if (dateFilter) params.append("date_filter", dateFilter);
  const url = `${API_BASE}/api/v1/pricelists/${pricelistId}/compare-invoices${params.toString() ? `?${params.toString()}` : ""}`;
  const res = await fetch(url, { cache: "no-store" });
  return handleResponse<PriceComparisonResponse>(res);
}

export async function fetchInvoicePriceComparison(
  invoiceId: number,
  pricelistId?: number,
  refresh: boolean = false
): Promise<PriceComparisonResponse> {
  const params = new URLSearchParams();
  if (refresh) params.append("refresh", "true");
  if (pricelistId) params.append("pricelist_id", pricelistId.toString());
  const url = `${API_BASE}/api/v1/pricelists/compare/invoice/${invoiceId}${params.toString() ? `?${params.toString()}` : ""}`;
  const res = await fetch(url, { cache: "no-store" });
  return handleResponse<PriceComparisonResponse>(res);
}

export async function fetchPartnerPriceComparison(
  partnerId: number,
  limit: number = 50,
  discrepancyOnly: boolean = false,
  dateFilter: string = "this_or_last_month",
  refresh: boolean = false
): Promise<PriceComparisonResponse> {
  const params = new URLSearchParams();
  if (refresh) params.append("refresh", "true");
  if (limit) params.append("limit", limit.toString());
  if (discrepancyOnly) params.append("discrepancy_only", "true");
  if (dateFilter) params.append("date_filter", dateFilter);
  const url = `${API_BASE}/api/v1/pricelists/compare/partner/${partnerId}${params.toString() ? `?${params.toString()}` : ""}`;
  const res = await fetch(url, { cache: "no-store" });
  return handleResponse<PriceComparisonResponse>(res);
}

export async function fetchCompaniesPricingOverview(
  refresh: boolean = false
): Promise<CompanyPricingListResponse> {
  const params = refresh ? "?refresh=true" : "";
  const url = `${API_BASE}/api/v1/pricelists/companies-overview${params}`;
  const res = await fetch(url, { cache: "no-store" });
  return handleResponse<CompanyPricingListResponse>(res);
}

export async function applyInvoicePriceToPricelist(
  payload: ApplyInvoicePricePayload
): Promise<PricelistItem> {
  const url = `${API_BASE}/api/v1/pricelists/apply-invoice-price`;
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return handleResponse<PricelistItem>(res);
}

export async function batchApplyInvoicePricesToPricelist(
  payload: BatchApplyInvoicePricePayload
): Promise<{ success: boolean; applied_count: number; failed_count: number; errors: string[] }> {
  const url = `${API_BASE}/api/v1/pricelists/batch-apply-invoice-price`;
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return handleResponse<{ success: boolean; applied_count: number; failed_count: number; errors: string[] }>(res);
}

export async function createPricelistForPartner(
  partnerId: number,
  currencyId?: number
): Promise<PricelistDetail> {
  // Without a currency the backend uses AED as found on the active Odoo database.
  const query = currencyId ? `?currency_id=${currencyId}` : "";
  const url = `${API_BASE}/api/v1/pricelists/create-for-partner/${partnerId}${query}`;
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
  });
  return handleResponse<PricelistDetail>(res);
}

// ─── Unmapped Payments API ───────────────────────────────────────────────────

export async function fetchUnmappedPayments(
  refresh: boolean = false
): Promise<UnmappedPaymentsResponse> {
  const params = refresh ? "?refresh=true" : "";
  const url = `${API_BASE}/api/v1/payments/unmapped${params}`;
  const res = await fetch(url, { cache: "no-store" });
  return handleResponse<UnmappedPaymentsResponse>(res);
}

export async function reconcilePaymentToInvoices(
  payload: ReconcilePaymentPayload
): Promise<ReconcilePaymentResponse> {
  const url = `${API_BASE}/api/v1/payments/reconcile`;
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return handleResponse<ReconcilePaymentResponse>(res);
}

export async function deleteDraftEntry(
  moveId: number
): Promise<{ success: boolean; action: string; message: string }> {
  const url = `${API_BASE}/api/v1/payments/draft-entry/${moveId}`;
  const res = await fetch(url, {
    method: "DELETE",
  });
  return handleResponse<{ success: boolean; action: string; message: string }>(res);
}

// ─── Product Summary API ─────────────────────────────────────────────────────

export async function fetchSummaryProducts(
  search?: string,
  limit: number = 50
): Promise<ProductSearchItem[]> {
  const params = new URLSearchParams();
  if (search && search.trim()) params.append("search", search.trim());
  params.append("limit", limit.toString());
  const url = `${API_BASE}/api/v1/summary/products?${params.toString()}`;
  const res = await fetch(url, { cache: "no-store" });
  return handleResponse<ProductSearchItem[]>(res);
}

export async function fetchProductSummaryReport(options: {
  productId?: number;
  productCode?: string;
  month?: string;
  year?: number;
  dateFrom?: string;
  dateTo?: string;
  source?: SummaryDataSource;
  refresh?: boolean;
}): Promise<ProductSummaryResponse> {
  const params = new URLSearchParams();
  if (options.productId !== undefined) params.append("product_id", options.productId.toString());
  if (options.productCode) params.append("product_code", options.productCode);
  if (options.month) params.append("month", options.month);
  if (options.year !== undefined) params.append("year", options.year.toString());
  if (options.dateFrom) params.append("date_from", options.dateFrom);
  if (options.dateTo) params.append("date_to", options.dateTo);
  if (options.source) params.append("source", options.source);
  if (options.refresh) params.append("refresh", "true");

  const url = `${API_BASE}/api/v1/summary/product-report?${params.toString()}`;
  const res = await fetch(url, { cache: "no-store" });
  return handleResponse<ProductSummaryResponse>(res);
}

// ─── Bank & Cash API ─────────────────────────────────────────────────────────

export async function fetchBankCashAccounts(refresh: boolean = false): Promise<BankCashAccountsResponse> {
  const res = await fetch(`${API_BASE}/api/v1/bank-cash/accounts${refresh ? "?refresh=true" : ""}`, { cache: "no-store" });
  return handleResponse<BankCashAccountsResponse>(res);
}

export async function fetchBankCashLedger(options: {
  /** A journal id, or "bank" / "cash" / "all". */
  scope: number | "bank" | "cash" | "all";
  month?: string;
  year?: number;
  dateFrom?: string;
  dateTo?: string;
  refresh?: boolean;
}): Promise<BankCashLedgerResponse> {
  const params = new URLSearchParams();
  if (typeof options.scope === "number") params.append("journal_id", String(options.scope));
  else params.append("type", options.scope);
  if (options.month) params.append("month", options.month);
  if (options.year !== undefined) params.append("year", String(options.year));
  if (options.dateFrom) params.append("date_from", options.dateFrom);
  if (options.dateTo) params.append("date_to", options.dateTo);
  if (options.refresh) params.append("refresh", "true");
  const res = await fetch(`${API_BASE}/api/v1/bank-cash/ledger?${params.toString()}`, { cache: "no-store" });
  return handleResponse<BankCashLedgerResponse>(res);
}

// ─── Setup & Version API ─────────────────────────────────────────────────────

export async function fetchSetupConfig(): Promise<SetupConfigResponse> {
  const res = await fetch(`${API_BASE}/api/v1/setup`, { cache: "no-store" });
  return handleResponse<SetupConfigResponse>(res);
}

export async function updateSetupConfig(
  payload: SetupConfigUpdatePayload
): Promise<SetupConfigResponse> {
  const res = await fetch(`${API_BASE}/api/v1/setup`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return handleResponse<SetupConfigResponse>(res);
}

export async function upsertOdooInstance(
  payload: OdooInstanceUpsertPayload
): Promise<SetupConfigResponse> {
  const res = await fetch(`${API_BASE}/api/v1/setup/instances`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return handleResponse<SetupConfigResponse>(res);
}

export async function activateOdooInstance(instanceId: string): Promise<SetupConfigResponse> {
  const res = await fetch(`${API_BASE}/api/v1/setup/instances/${encodeURIComponent(instanceId)}/activate`, {
    method: "POST",
  });
  return handleResponse<SetupConfigResponse>(res);
}

export async function deleteOdooInstance(instanceId: string): Promise<SetupConfigResponse> {
  const res = await fetch(`${API_BASE}/api/v1/setup/instances/${encodeURIComponent(instanceId)}`, {
    method: "DELETE",
  });
  return handleResponse<SetupConfigResponse>(res);
}

export async function testOdooSetupConnection(payload: {
  odoo_url: string;
  odoo_db: string;
  odoo_username: string;
  odoo_api_key?: string;
  odoo_ssl_verify: boolean;
}): Promise<OdooTestResponse> {
  const res = await fetch(`${API_BASE}/api/v1/setup/test-odoo`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return handleResponse<OdooTestResponse>(res);
}

export async function upsertSetupUser(payload: {
  username: string;
  display_name?: string;
  password: string;
  role: "admin" | "user";
}): Promise<SetupUserPublic> {
  const res = await fetch(`${API_BASE}/api/v1/setup/users`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return handleResponse<SetupUserPublic>(res);
}

export async function deleteSetupUser(username: string): Promise<{ success: boolean }> {
  const res = await fetch(`${API_BASE}/api/v1/setup/users/${encodeURIComponent(username)}`, {
    method: "DELETE",
  });
  return handleResponse<{ success: boolean }>(res);
}

/** Drops every stored page copy, so all pages read live on their next load. */
export async function refreshAllStoredData(): Promise<void> {
  await fetch(`${API_BASE}/api/stored-data`, { method: "DELETE" });
}

/** When every tab's data was last fetched for the source in use. */
export interface LastRefresh {
  finished_at: string;
  started_at: string | null;
  /** manual = Refresh all data; scheduled / startup_catchup = the daily auto-fetch. */
  source: "manual" | "scheduled" | "startup_catchup" | null;
  ok: number;
  failed: number;
}

/** Progress of a fetch-everything run (Refresh button or the daily auto-fetch). */
export interface FetchAllStatus {
  /** The last finished run for the source in use (kept across restarts); null before the first. */
  last?: LastRefresh | null;
  running: boolean;
  source: "manual" | "scheduled" | "startup_catchup" | null;
  started_at: string | null;
  finished_at: string | null;
  done: number;
  total: number;
  ok: number;
  failed: string[];
  skipped: string[];
}

/** Starts fetching every tab's data into temporary storage. Null when there's no Odoo source to fetch from. */
export async function startFetchAll(): Promise<FetchAllStatus | null> {
  const res = await fetch(`${API_BASE}/api/stored-data/refresh`, { method: "POST" });
  if (res.status === 409) return null;
  return handleResponse<FetchAllStatus>(res);
}

export async function fetchFetchAllStatus(): Promise<FetchAllStatus> {
  return handleResponse<FetchAllStatus>(await fetch(`${API_BASE}/api/stored-data/refresh`, { cache: "no-store" }));
}

export async function fetchSession(): Promise<{ login_required: boolean; user: SetupUserPublic | null; sign_in_unavailable?: boolean }> {
  return handleResponse(await fetch(`${API_BASE}/api/session`, { cache: "no-store" }));
}

/** Signs in and keeps the session token for this tab. */
export async function verifySetupLogin(
  username: string,
  password: string
): Promise<{ authenticated: boolean; user: SetupUserPublic; message: string }> {
  const res = await fetch(`${API_BASE}/api/session`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username, password }),
  });
  const data = await handleResponse<{ authenticated: boolean; user: SetupUserPublic; message: string; session_token: string }>(res);
  setSessionToken(data.session_token);
  return data;
}

export async function signOut(): Promise<void> {
  await fetch(`${API_BASE}/api/session`, { method: "DELETE" }).catch(() => undefined);
  setSessionToken(null);
}

export async function fetchVersionCheck(refresh: boolean = false): Promise<VersionCheckResponse> {
  const url = `${API_BASE}/api/v1/setup/version${refresh ? "?refresh=true" : ""}`;
  const res = await fetch(url, { cache: "no-store" });
  return handleResponse<VersionCheckResponse>(res);
}

export async function installWindowsUpdate(): Promise<WindowsUpdateInstallResponse> {
  const res = await fetch(`${API_BASE}/api/v1/setup/install-update`, {
    method: "POST",
  });
  return handleResponse<WindowsUpdateInstallResponse>(res);
}

export async function fetchCompanyLogo(): Promise<{
  company_name: string | null;
  logo_data_url: string | null;
}> {
  const res = await fetch(`${API_BASE}/api/v1/companies/logo`, { cache: "no-store" });
  return handleResponse<{ company_name: string | null; logo_data_url: string | null }>(res);
}





// ─── Data sources & sales/purchase summary ─────────────────────────────────────

const json = (method: string, body?: unknown): RequestInit => ({
  method,
  headers: body === undefined ? undefined : { "Content-Type": "application/json" },
  body: body === undefined ? undefined : JSON.stringify(body),
});

export async function fetchSources(): Promise<SourcesListing> {
  return handleResponse<SourcesListing>(await fetch(`${API_BASE}/api/sources`, { cache: "no-store" }));
}

export async function createSource(input: SourceInput) {
  return handleResponse<SourcesListing & { source: DataSource; test: SourceTestResult }>(
    await fetch(`${API_BASE}/api/sources`, json("POST", input))
  );
}

export async function updateSource(id: string, input: SourceInput) {
  return handleResponse<SourcesListing & { source: DataSource; test: SourceTestResult }>(
    await fetch(`${API_BASE}/api/sources/${encodeURIComponent(id)}`, json("PUT", input))
  );
}

export async function testSource(id: string): Promise<SourceTestResult> {
  return handleResponse<SourceTestResult>(await fetch(`${API_BASE}/api/sources/${encodeURIComponent(id)}/test`, json("POST")));
}

export async function fetchSourceTools(id: string): Promise<{ tools: SourceTool[] }> {
  return handleResponse(await fetch(`${API_BASE}/api/sources/${encodeURIComponent(id)}/tools`, { cache: "no-store" }));
}

export async function syncSourceTools(id: string): Promise<{ synced_at: string; source: DataSource; tools: SourceTool[] }> {
  return handleResponse(await fetch(`${API_BASE}/api/sources/${encodeURIComponent(id)}/tools/sync`, json("POST")));
}

export async function fetchSourceCompany(id: string): Promise<{ company: SourceCompany | null }> {
  return handleResponse(await fetch(`${API_BASE}/api/sources/${encodeURIComponent(id)}/company`, { cache: "no-store" }));
}

export async function activateSource(id: string): Promise<SourcesListing> {
  return handleResponse<SourcesListing>(await fetch(`${API_BASE}/api/sources/${encodeURIComponent(id)}/activate`, json("POST")));
}

export async function deleteSource(id: string): Promise<SourcesListing> {
  return handleResponse<SourcesListing>(await fetch(`${API_BASE}/api/sources/${encodeURIComponent(id)}`, json("DELETE")));
}

export async function fetchSalesPurchaseSummary(opts: {
  granularity: SummaryGranularity;
  year?: number;
  sourceId?: string | null;
  refresh?: boolean;
  companyId?: number | null;
}): Promise<SalesPurchaseSummary> {
  const params = new URLSearchParams({ granularity: opts.granularity });
  if (opts.granularity === "month" && opts.year) params.set("year", String(opts.year));
  if (opts.sourceId) params.set("source", opts.sourceId);
  if (opts.refresh) params.set("refresh", "1");
  if (opts.companyId) params.set("company", String(opts.companyId));
  return handleResponse<SalesPurchaseSummary>(await fetch(`${API_BASE}/api/summary?${params.toString()}`, { cache: "no-store" }));
}

// ─── SOA email settings: which Odoo template, and how To / CC are filled ────────

export type SoaToSource = "template_default" | "saved_routing" | "outstanding_email" | "partner_email";
export type SoaAttachPdf = "auto" | "always" | "never";

export interface SoaSettings {
  template_id: number | null;
  level_templates: Partial<Record<ReminderLevel, number | null>>;
  to_source: SoaToSource;
  split_extra_to_cc: boolean;
  include_invoice_contacts: boolean;
  cc_fixed: string[];
  cc_salesperson: boolean;
  attach_pdf: SoaAttachPdf;
  partner_type_swapped: boolean;
  partner_type_overrides: Record<string, { type: "debtor" | "creditor"; name: string }>;
}

export interface SoaTemplateRef {
  id: number;
  name: string;
  model: string;
}

/** A preview's template: an Odoo template, or Unify Ops' own wording for the tone (builtin, no id). */
export interface SoaPreviewTemplate extends Omit<SoaTemplateRef, "id"> {
  id: number | null;
  builtin?: boolean;
}

export interface SoaSettingsResponse {
  settings: SoaSettings;
  template: SoaTemplateRef | null;
  level_templates: Partial<Record<ReminderLevel, SoaTemplateRef | null>>;
  ready: boolean;
}

export interface SoaTemplate extends SoaTemplateRef {
  subject: string | null;
  email_to: string | null;
  email_cc: string | null;
  partner_to: string | null;
  has_report: boolean;
  usable_for_soa: boolean;
}

export interface SoaPreview {
  preview: true;
  note: string;
  template: SoaPreviewTemplate;
  res_id: number;
  customer_name: string;
  subject: string;
  body_html: string;
  to_emails: string[];
  cc_emails: string[];
  to_is_template_default: boolean;
  statement_pdf_attached: boolean;
  template_attaches_report: boolean;
  is_skipped: boolean;
  total_due: number;
}

export async function fetchSoaSettings(): Promise<SoaSettingsResponse> {
  return handleResponse(await fetch(`${API_BASE}/api/soa/settings`, { cache: "no-store" }));
}

export async function saveSoaSettings(settings: Partial<SoaSettings>): Promise<SoaSettingsResponse> {
  return handleResponse(
    await fetch(`${API_BASE}/api/soa/settings`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(settings),
    }),
  );
}

export async function fetchSoaTemplates(all = false): Promise<{ templates: SoaTemplate[]; selected_template_id: number | null }> {
  return handleResponse(await fetch(`${API_BASE}/api/soa/templates${all ? "?models=all" : ""}`, { cache: "no-store" }));
}

export async function fetchSoaPreview(outstandingId: number, level: ReminderLevel, customNote?: string): Promise<SoaPreview> {
  const q = new URLSearchParams({ outstanding_id: String(outstandingId), reminder_level: level });
  if (customNote?.trim()) q.set("custom_note", customNote.trim());
  return handleResponse(await fetch(`${API_BASE}/api/soa/preview?${q}`, { cache: "no-store" }));
}

// ─── Clients: search and export ────────────────────────────────────────────────

export interface ClientMatch {
  id: number;
  name: string;
  email: string;
  role: string;
}

export async function searchClients(q: string): Promise<ClientMatch[]> {
  const r = await handleResponse<{ clients: ClientMatch[] }>(
    await fetch(`${API_BASE}/api/clients/search?q=${encodeURIComponent(q)}`, { cache: "no-store" }),
  );
  return r.clients;
}

export type ClientRole = "Client" | "Vendor";
export type ClientExportKind = "all" | "client" | "vendor";

export interface ClientExportRow {
  id: number;
  row: Record<string, string>;
  odoo_role: ClientRole;
  role_set: boolean;
}

export async function fetchClientExport(kind: ClientExportKind): Promise<{ columns: string[]; total: number; rows: ClientExportRow[] }> {
  return handleResponse(await fetch(`${API_BASE}/api/clients/export?format=json&type=${kind}`, { cache: "no-store" }));
}

/** Client or Vendor for clients, kept in Unify Ops; null goes back to what Odoo says. */
export async function setClientRoles(roles: Record<string, ClientRole | null>): Promise<void> {
  await handleResponse(
    await fetch(`${API_BASE}/api/clients/roles`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ roles }),
    }),
  );
}

/** Saves a file the server sends as an attachment, under the name it gives. */
/** The download name from Content-Disposition: filename* (UTF-8, e.g. Arabic names) first, then filename. */
export function filenameFrom(disposition: string | null): string | null {
  if (!disposition) return null;
  const star = /filename\*=UTF-8''([^;]+)/i.exec(disposition)?.[1];
  if (star) {
    try {
      return decodeURIComponent(star.trim());
    } catch {
      // Malformed encoding: use the plain filename.
    }
  }
  return /filename="([^"]+)"/i.exec(disposition)?.[1] ?? null;
}

async function downloadFile(url: string, fallbackName: string): Promise<void> {
  const res = await fetch(url, { cache: "no-store" });
  if (!res.ok) await handleResponse(res);
  const name = filenameFrom(res.headers.get("content-disposition")) ?? fallbackName;
  const blobUrl = URL.createObjectURL(await res.blob());
  const a = document.createElement("a");
  a.href = blobUrl;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(blobUrl);
}

/** Downloads the client list as a CSV file (opens in Excel). */
export function downloadClientExport(kind: ClientExportKind): Promise<void> {
  return downloadFile(`${API_BASE}/api/clients/export?format=csv&type=${kind}`, "clients.csv");
}

/** Downloads an Outstanding account's statement split by month: PDF, or CSV (opens in Excel). */
export function downloadMonthlyStatement(outstandingId: number, format: "pdf" | "csv"): Promise<void> {
  return downloadFile(`${API_BASE}/api/v1/emails/monthly-pending/${outstandingId}/statement?format=${format}`, `Monthly_Statement_${outstandingId}.${format}`);
}

// ─── Bulk email: one email per client/vendor company, now or scheduled ─────────

export interface RecipientContact {
  id: number;
  name: string;
  email: string;
  function: string;
}

export interface RecipientCompany {
  id: number;
  name: string;
  role: ClientRole;
  emails: string[];
  contacts: RecipientContact[];
}

export type BulkResultStatus = "pending" | "sent" | "scheduled" | "queued" | "failed" | "cancelled";

export interface BulkCampaign {
  id: string;
  created_at: string;
  scheduled_at: string | null;
  subject: string;
  attachment_names: string[];
  total: number;
  state: "sending" | "done" | "cancelled";
  results: { partner_id: number; name: string; to: string[]; cc: string[]; status: BulkResultStatus; mail_id?: number; error?: string }[];
}

export interface BulkEmailInput {
  subject: string;
  /** The message as formatted HTML; the server keeps only simple formatting. */
  body_html: string;
  attachments: { name: string; content_base64: string; mimetype?: string }[];
  recipients: { partner_id: number; to: string[]; cc: string[] }[];
  confirm_count: number;
  /** ISO 8601 with a zone; omit to send now. */
  scheduled_at?: string;
}

/** Client and/or vendor companies with their addresses and contact people. */
export async function fetchRecipientCompanies(kind: ClientExportKind): Promise<RecipientCompany[]> {
  const res = await fetch(`${API_BASE}/api/clients/recipients?type=${kind}`, { cache: "no-store" });
  return (await handleResponse<{ companies: RecipientCompany[] }>(res)).companies;
}

export async function sendBulkEmail(input: BulkEmailInput): Promise<BulkCampaign> {
  const res = await fetch(`${API_BASE}/api/bulk-email`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  return (await handleResponse<{ campaign: BulkCampaign }>(res)).campaign;
}

export async function fetchBulkCampaigns(): Promise<BulkCampaign[]> {
  const res = await fetch(`${API_BASE}/api/bulk-email/campaigns`, { cache: "no-store" });
  return (await handleResponse<{ campaigns: BulkCampaign[] }>(res)).campaigns;
}

export async function fetchBulkCampaign(id: string): Promise<BulkCampaign> {
  const res = await fetch(`${API_BASE}/api/bulk-email/campaigns/${encodeURIComponent(id)}`, { cache: "no-store" });
  return (await handleResponse<{ campaign: BulkCampaign }>(res)).campaign;
}

export async function cancelBulkCampaign(id: string): Promise<BulkCampaign> {
  const res = await fetch(`${API_BASE}/api/bulk-email/campaigns/${encodeURIComponent(id)}/cancel`, { method: "POST" });
  return (await handleResponse<{ campaign: BulkCampaign }>(res)).campaign;
}

/** Sends now what is still waiting (scheduled or queued) and retries the emails Odoo's mail server refused. */
export async function sendBulkCampaignNow(id: string): Promise<BulkCampaign> {
  const res = await fetch(`${API_BASE}/api/bulk-email/campaigns/${encodeURIComponent(id)}/send-now`, { method: "POST" });
  return (await handleResponse<{ campaign: BulkCampaign }>(res)).campaign;
}

// ─── Logs: recent server activity and failures, with the reason each one gave ───

export interface LogEntry {
  time: string;
  level: "debug" | "info" | "warn" | "error";
  msg: string;
  method?: string;
  url?: string;
  status?: number;
  detail?: string;
}

export async function fetchLogs(level: "info" | "warn" = "warn", limit = 300): Promise<LogEntry[]> {
  const res = await fetch(`${API_BASE}/api/logs?level=${level}&limit=${limit}`, { cache: "no-store" });
  return (await handleResponse<{ entries: LogEntry[] }>(res)).entries;
}

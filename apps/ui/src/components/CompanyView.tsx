"use client";

import React, { useState, useEffect, useCallback } from "react";
import {
  Building2,
  Mail,
  Phone,
  MapPin,
  Save,
  Edit3,
  Loader2,
  RefreshCw,
  ExternalLink,
  ShieldCheck,
} from "lucide-react";
import { Company, CompanyUpdatePayload, LocationMetadata } from "@/types/company";
import { fetchCompanies, fetchCompany, updateCompany, fetchLocationsMetadata } from "@/lib/api";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

// Value for the "none" choice: Radix Select items can't use an empty string.
const NONE = "__none__";

interface CompanyViewProps {
  onToast: (msg: string, type: "success" | "error" | "info") => void;
}

export function CompanyView({ onToast }: CompanyViewProps) {
  const [companies, setCompanies] = useState<Company[]>([]);
  const [selectedCompanyId, setSelectedCompanyId] = useState<number | null>(null);
  const [company, setCompany] = useState<Company | null>(null);
  const [locations, setLocations] = useState<LocationMetadata | null>(null);

  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [isEditing, setIsEditing] = useState(false);

  // Form State
  const [formData, setFormData] = useState<{
    name: string;
    email: string;
    phone: string;
    mobile: string;
    website: string;
    vat: string;
    company_registry: string;
    street: string;
    street2: string;
    city: string;
    zip: string;
    state_id: number | null;
    country_id: number | null;
  }>({
    name: "",
    email: "",
    phone: "",
    mobile: "",
    website: "",
    vat: "",
    company_registry: "",
    street: "",
    street2: "",
    city: "",
    zip: "",
    state_id: null,
    country_id: null,
  });

  useEffect(() => {
    let ignore = false;
    async function syncData() {
      try {
        const [comps, locs] = await Promise.all([
          fetchCompanies(),
          fetchLocationsMetadata().catch(() => ({ countries: [], states: [] })),
        ]);
        if (ignore) return;
        setCompanies(comps);
        setLocations(locs);

        if (comps.length > 0) {
          const target = comps[0];
          setSelectedCompanyId(target.id);
          setCompany(target);
          setFormData({
            name: target.name || "",
            email: target.email || "",
            phone: target.phone || "",
            mobile: target.mobile || "",
            website: target.website || "",
            vat: target.vat || "",
            company_registry: target.company_registry || "",
            street: target.street || "",
            street2: target.street2 || "",
            city: target.city || "",
            zip: target.zip || "",
            state_id: target.state_id ? target.state_id[0] : null,
            country_id: target.country_id ? target.country_id[0] : null,
          });
        }
      } catch (err: unknown) {
        if (!ignore) {
          const msg = err instanceof Error ? err.message : String(err);
          onToast(`Failed to load company data: ${msg}`, "error");
        }
      } finally {
        if (!ignore) {
          setIsLoading(false);
        }
      }
    }
    syncData();
    return () => {
      ignore = true;
    };
  }, [onToast]);

  const loadData = useCallback(async () => {
    setIsLoading(true);
    try {
      const [comps, locs] = await Promise.all([
        fetchCompanies(),
        fetchLocationsMetadata().catch(() => ({ countries: [], states: [] })),
      ]);
      setCompanies(comps);
      setLocations(locs);

      if (comps.length > 0) {
        const target = comps[0];
        setSelectedCompanyId(target.id);
        setCompany(target);
        setFormData({
          name: target.name || "",
          email: target.email || "",
          phone: target.phone || "",
          mobile: target.mobile || "",
          website: target.website || "",
          vat: target.vat || "",
          company_registry: target.company_registry || "",
          street: target.street || "",
          street2: target.street2 || "",
          city: target.city || "",
          zip: target.zip || "",
          state_id: target.state_id ? target.state_id[0] : null,
          country_id: target.country_id ? target.country_id[0] : null,
        });
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      onToast(`Failed to load company data: ${msg}`, "error");
    } finally {
      setIsLoading(false);
    }
  }, [onToast]);

  const handleSelectCompany = async (id: number) => {
    setSelectedCompanyId(id);
    setIsEditing(false);
    setIsLoading(true);
    try {
      const comp = await fetchCompany(id);
      setCompany(comp);
      setFormData({
        name: comp.name || "",
        email: comp.email || "",
        phone: comp.phone || "",
        mobile: comp.mobile || "",
        website: comp.website || "",
        vat: comp.vat || "",
        company_registry: comp.company_registry || "",
        street: comp.street || "",
        street2: comp.street2 || "",
        city: comp.city || "",
        zip: comp.zip || "",
        state_id: comp.state_id ? comp.state_id[0] : null,
        country_id: comp.country_id ? comp.country_id[0] : null,
      });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      onToast(`Failed to load company details: ${msg}`, "error");
    } finally {
      setIsLoading(false);
    }
  };

  const handleCancel = () => {
    if (company) {
      setFormData({
        name: company.name || "",
        email: company.email || "",
        phone: company.phone || "",
        mobile: company.mobile || "",
        website: company.website || "",
        vat: company.vat || "",
        company_registry: company.company_registry || "",
        street: company.street || "",
        street2: company.street2 || "",
        city: company.city || "",
        zip: company.zip || "",
        state_id: company.state_id ? company.state_id[0] : null,
        country_id: company.country_id ? company.country_id[0] : null,
      });
    }
    setIsEditing(false);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!company) return;

    if (!formData.name.trim()) {
      onToast("Company name cannot be blank.", "error");
      return;
    }

    setIsSaving(true);
    try {
      const payload: CompanyUpdatePayload = {
        name: formData.name.trim(),
        email: formData.email.trim() || null,
        phone: formData.phone.trim() || null,
        mobile: formData.mobile.trim() || null,
        website: formData.website.trim() || null,
        vat: formData.vat.trim() || null,
        company_registry: formData.company_registry.trim() || null,
        street: formData.street.trim() || null,
        street2: formData.street2.trim() || null,
        city: formData.city.trim() || null,
        zip: formData.zip.trim() || null,
        state_id: formData.state_id,
        country_id: formData.country_id,
      };

      const updated = await updateCompany(company.id, payload);
      setCompany(updated);
      setIsEditing(false);
      onToast("Company details updated successfully in Odoo!", "success");

      // Refresh list to sync names if changed
      const comps = await fetchCompanies();
      setCompanies(comps);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      onToast(`Failed to update company: ${msg}`, "error");
    } finally {
      setIsSaving(false);
    }
  };

  if (isLoading && !company) {
    return (
      <div className="flex flex-col items-center justify-center min-h-[420px] bg-white rounded-xl ring-1 ring-slate-200/80 shadow-[0_1px_2px_rgb(15_23_42/0.04)] p-5">
        <Loader2 className="w-8 h-8 text-teal-600 animate-spin mb-3" />
        <p className="text-sm font-medium text-slate-600">Loading company data from Odoo…</p>
      </div>
    );
  }

  if (!company) {
    return (
      <div className="bg-white rounded-2xl border border-slate-200/80 p-8 text-center shadow-sm">
        <Building2 className="w-10 h-10 text-slate-400 mx-auto mb-3" />
        <h3 className="text-base font-semibold text-slate-800">No company found in Odoo</h3>
        <p className="text-sm text-slate-500 mt-1">Please check your Odoo connection or permissions.</p>
        <Button type="button" variant="outline" onClick={loadData} className="mt-4">
          <RefreshCw className="w-4 h-4" /> Retry
        </Button>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Top Banner / Company Selector */}
      <div className="bg-white rounded-xl ring-1 ring-slate-200/80 shadow-[0_1px_2px_rgb(15_23_42/0.04)] p-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-center gap-4">
            <div className="w-12 h-12 rounded-xl bg-teal-50 text-teal-700 ring-1 ring-inset ring-teal-600/15 flex items-center justify-center shrink-0">
              <Building2 className="w-6 h-6" />
            </div>
            <div>
              <div className="flex items-center gap-2.5">
                <h2 className="text-[18px] font-semibold tracking-tight text-slate-900">
                  {company.name}
                </h2>
                <Badge className="gap-1.5 px-2 rounded-md text-[11px] bg-emerald-50 text-emerald-700 ring-1 ring-inset ring-emerald-600/15">
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                  Active
                </Badge>
              </div>
              <div className="flex flex-wrap items-center gap-2 text-[12.5px] text-slate-500 mt-0.5">
                <span className="font-mono text-slate-400">#{company.id}</span>
                <span>•</span>
                <span>Currency: <strong className="text-slate-700">{company.currency_id ? company.currency_id[1] : "AED"}</strong></span>
                {company.vat && (
                  <>
                    <span>•</span>
                    <span>TRN: <strong className="text-slate-700">{company.vat}</strong></span>
                  </>
                )}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2 self-start sm:self-center">
            {companies.length > 1 && (
              <Select value={selectedCompanyId ? String(selectedCompanyId) : ""} onValueChange={(v) => handleSelectCompany(Number(v))}>
                <SelectTrigger aria-label="Company" className="h-9 text-[13px] bg-white border-slate-200 rounded-lg text-slate-700 font-medium">
                  <SelectValue placeholder="Choose a company" />
                </SelectTrigger>
                <SelectContent>
                  {companies.map((c) => (
                    <SelectItem key={c.id} value={String(c.id)} className="text-[13px]">
                      {c.name} (ID: {c.id})
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}

            {!isEditing && (
              <Button type="button" onClick={() => setIsEditing(true)}>
                <Edit3 className="w-4 h-4" />
                Edit details
              </Button>
            )}
          </div>
        </div>
      </div>

      {/* Main Content Form / Cards */}
      <form onSubmit={handleSave} className="space-y-4">
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
          {/* Card 1: General & Legal Identity */}
          <div className="bg-white rounded-xl ring-1 ring-slate-200/80 shadow-[0_1px_2px_rgb(15_23_42/0.04)] p-5 flex flex-col justify-between">
            <div>
              <div className="flex items-center gap-2 text-slate-900 font-semibold text-[14px] tracking-tight mb-4 pb-3 border-b border-slate-100">
                <ShieldCheck className="w-4 h-4 text-slate-400" />
                <h3>Identity and tax</h3>
              </div>

              <div className="space-y-4">
                <div>
                  <Label htmlFor="company-name" className="block text-[12.5px] font-medium leading-normal text-slate-700 mb-1.5">
                    Company name <span className="text-rose-500">*</span>
                  </Label>
                  {isEditing ? (
                    <Input
                      id="company-name"
                      type="text"
                      value={formData.name}
                      onChange={(e) => setFormData({ ...formData, name: e.target.value })}
                      required
                      placeholder="e.g. Acme Trading LLC"
                      className="h-9 text-[13px] md:text-[13px] px-3 rounded-lg bg-white border-slate-200 text-slate-900 placeholder:text-slate-400"
                    />
                  ) : (
                    <p className="text-[13.5px] font-semibold text-slate-900 bg-slate-50 px-3 py-2 rounded-lg ring-1 ring-inset ring-slate-200/60">
                      {company.name}
                    </p>
                  )}
                </div>

                <div>
                  <Label htmlFor="company-vat" className="block text-[12.5px] font-medium leading-normal text-slate-700 mb-1.5">
                    TRN (VAT number)
                  </Label>
                  {isEditing ? (
                    <Input
                      id="company-vat"
                      type="text"
                      value={formData.vat}
                      onChange={(e) => setFormData({ ...formData, vat: e.target.value })}
                      placeholder="e.g. 100284395900003"
                      className="h-9 text-[13px] md:text-[13px] px-3 rounded-lg bg-white border-slate-200 text-slate-900 placeholder:text-slate-400"
                    />
                  ) : (
                    <p className="text-[13.5px] text-slate-900 bg-slate-50 px-3 py-2 rounded-lg ring-1 ring-inset ring-slate-200/60">
                      {company.vat || <span className="text-slate-400">Not specified</span>}
                    </p>
                  )}
                </div>

                <div>
                  <Label htmlFor="company-company_registry" className="block text-[12.5px] font-medium leading-normal text-slate-700 mb-1.5">
                    Company registry
                  </Label>
                  {isEditing ? (
                    <Input
                      id="company-company_registry"
                      type="text"
                      value={formData.company_registry}
                      onChange={(e) => setFormData({ ...formData, company_registry: e.target.value })}
                      placeholder="e.g. CR-89472"
                      className="h-9 text-[13px] md:text-[13px] px-3 rounded-lg bg-white border-slate-200 text-slate-900 placeholder:text-slate-400"
                    />
                  ) : (
                    <p className="text-[13.5px] text-slate-900 bg-slate-50 px-3 py-2 rounded-lg ring-1 ring-inset ring-slate-200/60">
                      {company.company_registry || <span className="text-slate-400">Not specified</span>}
                    </p>
                  )}
                </div>

                <div>
                  <Label className="block text-[12.5px] font-medium leading-normal text-slate-700 mb-1.5">
                    Currency
                  </Label>
                  <p className="text-[13.5px] font-semibold text-slate-900 bg-slate-50 px-3 py-2 rounded-lg ring-1 ring-inset ring-slate-200/60 flex items-center justify-between">
                    <span>{company.currency_id ? `${company.currency_id[1]} (ID: ${company.currency_id[0]})` : "AED"}</span>
                    <span className="text-xs text-slate-500 font-normal">Managed in Odoo</span>
                  </p>
                </div>
              </div>
            </div>
          </div>

          {/* Card 2: Contact Information */}
          <div className="bg-white rounded-xl ring-1 ring-slate-200/80 shadow-[0_1px_2px_rgb(15_23_42/0.04)] p-5 flex flex-col justify-between">
            <div>
              <div className="flex items-center gap-2 text-slate-900 font-semibold text-[14px] tracking-tight mb-4 pb-3 border-b border-slate-100">
                <Mail className="w-4 h-4 text-slate-400" />
                <h3>Contact</h3>
              </div>

              <div className="space-y-4">
                <div>
                  <Label htmlFor="company-email" className="block text-[12.5px] font-medium leading-normal text-slate-700 mb-1.5">
                    Email
                  </Label>
                  {isEditing ? (
                    <Input
                      id="company-email"
                      type="email"
                      value={formData.email}
                      onChange={(e) => setFormData({ ...formData, email: e.target.value })}
                      placeholder="e.g. accounts@example.com"
                      className="h-9 text-[13px] md:text-[13px] px-3 rounded-lg bg-white border-slate-200 text-slate-900 placeholder:text-slate-400"
                    />
                  ) : (
                    <p className="text-[13.5px] text-slate-900 bg-slate-50 px-3 py-2 rounded-lg ring-1 ring-inset ring-slate-200/60 flex items-center gap-2">
                      <Mail className="w-4 h-4 text-slate-400 shrink-0" />
                      <span>{company.email || <span className="text-slate-400">No email set</span>}</span>
                    </p>
                  )}
                </div>

                <div>
                  <Label htmlFor="company-phone" className="block text-[12.5px] font-medium leading-normal text-slate-700 mb-1.5">
                    Phone
                  </Label>
                  {isEditing ? (
                    <Input
                      id="company-phone"
                      type="text"
                      value={formData.phone}
                      onChange={(e) => setFormData({ ...formData, phone: e.target.value })}
                      placeholder="e.g. +971 6 743 4444"
                      className="h-9 text-[13px] md:text-[13px] px-3 rounded-lg bg-white border-slate-200 text-slate-900 placeholder:text-slate-400"
                    />
                  ) : (
                    <p className="text-[13.5px] text-slate-900 bg-slate-50 px-3 py-2 rounded-lg ring-1 ring-inset ring-slate-200/60 flex items-center gap-2">
                      <Phone className="w-4 h-4 text-slate-400 shrink-0" />
                      <span>{company.phone || <span className="text-slate-400">No phone set</span>}</span>
                    </p>
                  )}
                </div>

                <div>
                  <Label htmlFor="company-mobile" className="block text-[12.5px] font-medium leading-normal text-slate-700 mb-1.5">
                    Mobile
                  </Label>
                  {isEditing ? (
                    <Input
                      id="company-mobile"
                      type="text"
                      value={formData.mobile}
                      onChange={(e) => setFormData({ ...formData, mobile: e.target.value })}
                      placeholder="e.g. +971 50 123 4567"
                      className="h-9 text-[13px] md:text-[13px] px-3 rounded-lg bg-white border-slate-200 text-slate-900 placeholder:text-slate-400"
                    />
                  ) : (
                    <p className="text-[13.5px] text-slate-900 bg-slate-50 px-3 py-2 rounded-lg ring-1 ring-inset ring-slate-200/60">
                      {company.mobile || <span className="text-slate-400">No mobile set</span>}
                    </p>
                  )}
                </div>

                <div>
                  <Label htmlFor="company-website" className="block text-[12.5px] font-medium leading-normal text-slate-700 mb-1.5">
                    Website
                  </Label>
                  {isEditing ? (
                    <Input
                      id="company-website"
                      type="url"
                      value={formData.website}
                      onChange={(e) => setFormData({ ...formData, website: e.target.value })}
                      placeholder="e.g. https://www.example.com"
                      className="h-9 text-[13px] md:text-[13px] px-3 rounded-lg bg-white border-slate-200 text-slate-900 placeholder:text-slate-400"
                    />
                  ) : (
                    <div className="text-sm bg-slate-50 px-3 py-2 rounded-lg border border-slate-200/60 flex items-center justify-between">
                      <span className="truncate text-slate-800">
                        {company.website || <span className="text-slate-400">No website set</span>}
                      </span>
                      {company.website && (
                        <a
                          href={company.website}
                          target="_blank"
                          rel="noreferrer"
                          className="text-teal-600 hover:text-teal-700 ml-2"
                        >
                          <ExternalLink className="w-4 h-4" />
                        </a>
                      )}
                    </div>
                  )}
                </div>
              </div>
            </div>
          </div>

          {/* Card 3: Address & Location */}
          <div className="bg-white rounded-xl ring-1 ring-slate-200/80 shadow-[0_1px_2px_rgb(15_23_42/0.04)] p-5 flex flex-col justify-between">
            <div>
              <div className="flex items-center gap-2 text-slate-900 font-semibold text-[14px] tracking-tight mb-4 pb-3 border-b border-slate-100">
                <MapPin className="w-4 h-4 text-slate-400" />
                <h3>Address</h3>
              </div>

              <div className="space-y-4">
                <div>
                  <Label htmlFor="company-street" className="block text-[12.5px] font-medium leading-normal text-slate-700 mb-1.5">
                    Street
                  </Label>
                  {isEditing ? (
                    <Input
                      id="company-street"
                      type="text"
                      value={formData.street}
                      onChange={(e) => setFormData({ ...formData, street: e.target.value })}
                      placeholder="e.g. Al-Rawda 2"
                      className="h-9 text-[13px] md:text-[13px] px-3 rounded-lg bg-white border-slate-200 text-slate-900 placeholder:text-slate-400"
                    />
                  ) : (
                    <p className="text-[13.5px] text-slate-900 bg-slate-50 px-3 py-2 rounded-lg ring-1 ring-inset ring-slate-200/60">
                      {company.street || <span className="text-slate-400">Not set</span>}
                    </p>
                  )}
                </div>

                <div>
                  <Label htmlFor="company-street2" className="block text-[12.5px] font-medium leading-normal text-slate-700 mb-1.5">
                    Street line 2
                  </Label>
                  {isEditing ? (
                    <Input
                      id="company-street2"
                      type="text"
                      value={formData.street2}
                      onChange={(e) => setFormData({ ...formData, street2: e.target.value })}
                      placeholder="e.g. Industrial Area"
                      className="h-9 text-[13px] md:text-[13px] px-3 rounded-lg bg-white border-slate-200 text-slate-900 placeholder:text-slate-400"
                    />
                  ) : (
                    <p className="text-[13.5px] text-slate-900 bg-slate-50 px-3 py-2 rounded-lg ring-1 ring-inset ring-slate-200/60">
                      {company.street2 || <span className="text-slate-400">None</span>}
                    </p>
                  )}
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <Label htmlFor="company-city" className="block text-[12.5px] font-medium leading-normal text-slate-700 mb-1.5">
                      City
                    </Label>
                    {isEditing ? (
                      <Input
                        id="company-city"
                        type="text"
                        value={formData.city}
                        onChange={(e) => setFormData({ ...formData, city: e.target.value })}
                        placeholder="e.g. Ajman"
                        className="h-9 text-[13px] md:text-[13px] px-3 rounded-lg bg-white border-slate-200 text-slate-900 placeholder:text-slate-400"
                      />
                    ) : (
                      <p className="text-[13.5px] text-slate-900 bg-slate-50 px-3 py-2 rounded-lg ring-1 ring-inset ring-slate-200/60">
                        {company.city || <span className="text-slate-400">Not set</span>}
                      </p>
                    )}
                  </div>

                  <div>
                    <Label htmlFor="company-zip" className="block text-[12.5px] font-medium leading-normal text-slate-700 mb-1.5">
                      Postal code
                    </Label>
                    {isEditing ? (
                      <Input
                        id="company-zip"
                        type="text"
                        value={formData.zip}
                        onChange={(e) => setFormData({ ...formData, zip: e.target.value })}
                        placeholder="e.g. 13480"
                        className="h-9 text-[13px] md:text-[13px] px-3 rounded-lg bg-white border-slate-200 text-slate-900 placeholder:text-slate-400"
                      />
                    ) : (
                      <p className="text-[13.5px] text-slate-900 bg-slate-50 px-3 py-2 rounded-lg ring-1 ring-inset ring-slate-200/60">
                        {company.zip || <span className="text-slate-400">Not set</span>}
                      </p>
                    )}
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <Label htmlFor="company-state_id" className="block text-[12.5px] font-medium leading-normal text-slate-700 mb-1.5">
                      Emirate / state
                    </Label>
                    {isEditing && locations && locations.states.length > 0 ? (
                      <Select
                        value={formData.state_id ? String(formData.state_id) : ""}
                        onValueChange={(v) => setFormData({ ...formData, state_id: v === NONE ? null : Number(v) })}
                      >
                        <SelectTrigger id="company-state_id" className="w-full h-9 text-[13px] px-3 rounded-lg bg-white border-slate-200 text-slate-900">
                          <SelectValue placeholder="Select state…" />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value={NONE} className="text-[13px] text-slate-500">
                            None
                          </SelectItem>
                          {locations.states.map((s) => (
                            <SelectItem key={s.id} value={String(s.id)} className="text-[13px]">
                              {s.name}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    ) : (
                      <p className="text-[13.5px] text-slate-900 bg-slate-50 px-3 py-2 rounded-lg ring-1 ring-inset ring-slate-200/60">
                        {company.state_id ? company.state_id[1] : <span className="text-slate-400">None</span>}
                      </p>
                    )}
                  </div>

                  <div>
                    <Label htmlFor="company-country_id" className="block text-[12.5px] font-medium leading-normal text-slate-700 mb-1.5">
                      Country
                    </Label>
                    {isEditing && locations && locations.countries.length > 0 ? (
                      <Select
                        value={formData.country_id ? String(formData.country_id) : ""}
                        onValueChange={(v) => setFormData({ ...formData, country_id: v === NONE ? null : Number(v) })}
                      >
                        <SelectTrigger id="company-country_id" className="w-full h-9 text-[13px] px-3 rounded-lg bg-white border-slate-200 text-slate-900">
                          <SelectValue placeholder="Select country…" />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value={NONE} className="text-[13px] text-slate-500">
                            None
                          </SelectItem>
                          {locations.countries.map((s) => (
                            <SelectItem key={s.id} value={String(s.id)} className="text-[13px]">
                              {s.name}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    ) : (
                      <p className="text-[13.5px] text-slate-900 bg-slate-50 px-3 py-2 rounded-lg ring-1 ring-inset ring-slate-200/60">
                        {company.country_id ? company.country_id[1] : <span className="text-slate-400">None</span>}
                      </p>
                    )}
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* Floating save bar while editing */}
        {isEditing && (
          <div className="sticky bottom-4 z-30 animate-pop-in">
            <div className="mx-auto max-w-2xl flex flex-col sm:flex-row sm:items-center gap-3 rounded-2xl bg-slate-900 text-white pl-5 pr-2.5 py-2.5 shadow-[0_20px_48px_-12px_rgb(15_23_42/0.55)] ring-1 ring-white/10">
              <p className="flex-1 text-[13px] text-white/80">
                Editing company details. Changes go to Odoo when you save.
              </p>
              <div className="flex items-center gap-1.5">
                <Button
                  type="button"
                  variant="ghost"
                  onClick={handleCancel}
                  disabled={isSaving}
                  className="text-white/70 hover:text-white hover:bg-white/10"
                >
                  Cancel
                </Button>
                <Button
                  type="submit"
                  disabled={isSaving}
                  className="gap-2 bg-teal-500 hover:bg-teal-400 text-slate-950 font-semibold shadow-none"
                >
                  {isSaving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
                  {isSaving ? "Saving…" : "Save changes"}
                </Button>
              </div>
            </div>
          </div>
        )}
      </form>
    </div>
  );
}

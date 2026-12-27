"use client";

import React, { useState, useEffect, useCallback, useMemo } from "react";
import {
  Tag,
  Search,
  Plus,
  Edit2,
  Trash2,
  Check,
  X,
  Loader2,
  Package,
  RefreshCw,
  Calendar,
  Mail,
  Phone,
  MapPin,
  Building2,
  Copy,
  UserPlus,
  Save,
  AlertTriangle,
  ShieldCheck,
  Users,
  CheckCircle2,
} from "lucide-react";
import {
  PricelistSummary,
  PricelistDetail,
  PricelistItem,
  ProductOption,
  PricelistPartnerInfo,
  PricelistPartnerUpdatePayload,
  CustomerOption,
  CurrencyOption,
  CompanyPricingItem,
  PriceComparisonSummary,
} from "@/types/pricelist";
import { LocationMetadata } from "@/types/company";
import {
  fetchPricelists,
  fetchPricelist,
  createPricelist,
  deletePricelist,
  updatePricelist,
  fetchProductOptions,
  createPricelistItem,
  updatePricelistItem,
  deletePricelistItem,
  updatePricelistPartner,
  fetchCustomerOptions,
  linkCustomerToPricelist,
  fetchLocationsMetadata,
  fetchCurrencyOptions,
  fetchCompaniesPricingOverview,
  createPricelistForPartner,
} from "@/lib/api";
import { formatAmount } from "@/lib/format";
import { Dialog } from "./Dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { cn } from "@/lib/utils";
import { PriceComparisonView } from "./PriceComparisonView";

interface PriceListsViewProps {
  onToast: (msg: string, type: "success" | "error" | "info") => void;
}

export function PriceListsView({ onToast }: PriceListsViewProps) {
  // Master List State
  const [pricelists, setPricelists] = useState<PricelistSummary[]>([]);
  const [selectedPricelistId, setSelectedPricelistId] = useState<number | null>(null);
  const [pricelistDetail, setPricelistDetail] = useState<PricelistDetail | null>(null);
  const [productOptions, setProductOptions] = useState<ProductOption[]>([]);
  const [locations, setLocations] = useState<LocationMetadata | null>(null);

  // Company & Multi-Company State
  const [companies, setCompanies] = useState<CompanyPricingItem[]>([]);
  const [selectedCompanyId, setSelectedCompanyId] = useState<number | null>(null);
  const [companyFilter, setCompanyFilter] = useState<
    "all" | "conflicts" | "deliveries" | "with_pricelist" | "no_pricelist"
  >("all");

  // Assign Existing Pricelist Modal State
  const [isAssignPricelistOpen, setIsAssignPricelistOpen] = useState(false);
  const [assignSearch, setAssignSearch] = useState("");
  const [selectedPricelistToAssign, setSelectedPricelistToAssign] = useState<number | null>(null);
  const [isAssigningPricelist, setIsAssigningPricelist] = useState(false);
  const [isCreatingForCompany, setIsCreatingForCompany] = useState(false);

  // Loading States
  const [isLoadingLists, setIsLoadingLists] = useState(true);
  const [isLoadingDetail, setIsLoadingDetail] = useState(false);
  const [isSubmittingRule, setIsSubmittingRule] = useState(false);
  const [isCreatingList, setIsCreatingList] = useState(false);
  const [isDeletingList, setIsDeletingList] = useState(false);
  const [isDeletingItem, setIsDeletingItem] = useState(false);
  const [isSavingPartner, setIsSavingPartner] = useState(false);
  const [isLinkingPartner, setIsLinkingPartner] = useState(false);

  // Filters & Search
  const [listSearch, setListSearch] = useState("");
  const [activeOnly] = useState(false);
  const [itemSearch, setItemSearch] = useState("");
  const [detailTab, setDetailTab] = useState<"rules" | "audit">("rules");

  // Inline Price Editing State (itemId -> string value)
  const [editingItemId, setEditingItemId] = useState<number | null>(null);
  const [editingPriceVal, setEditingPriceVal] = useState<string>("");
  const [editingMinQtyVal, setEditingMinQtyVal] = useState<string>("");
  const [isSavingInline, setIsSavingInline] = useState(false);

  // Modals
  const [isAddRuleOpen, setIsAddRuleOpen] = useState(false);
  const [isNewListOpen, setIsNewListOpen] = useState(false);
  const [isRenameOpen, setIsRenameOpen] = useState(false);
  const [renameValue, setRenameValue] = useState("");
  const [deleteItemTarget, setDeleteItemTarget] = useState<PricelistItem | null>(null);
  const [deleteListTarget, setDeleteListTarget] = useState<{ id: number; name: string } | null>(null);

  // Partner / Address & Email State
  const [isEditPartnerOpen, setIsEditPartnerOpen] = useState(false);
  const [isLinkPartnerOpen, setIsLinkPartnerOpen] = useState(false);
  const [customerOptions, setCustomerOptions] = useState<CustomerOption[]>([]);
  const [customerSearchTerm, setCustomerSearchTerm] = useState("");
  const [isLoadingCustomers, setIsLoadingCustomers] = useState(false);

  // Currencies (IDs differ between Odoo databases, so they always come from the active one)
  const [currencyOptions, setCurrencyOptions] = useState<CurrencyOption[]>([]);
  const defaultCurrencyId =
    currencyOptions.find((c) => c.name === "AED")?.id ?? currencyOptions[0]?.id ?? 0;

  const [partnerFormData, setPartnerFormData] = useState<{
    partner_id: number | null;
    name: string;
    email: string;
    phone: string;
    mobile: string;
    street: string;
    street2: string;
    city: string;
    zip: string;
    state_id: number | null;
    country_id: number | null;
  }>({
    partner_id: null,
    name: "",
    email: "",
    phone: "",
    mobile: "",
    street: "",
    street2: "",
    city: "",
    zip: "",
    state_id: null,
    country_id: null,
  });

  // New Rule Form State
  const [selectedProduct, setSelectedProduct] = useState<ProductOption | null>(null);
  const [newRuleProductTmplId, setNewRuleProductTmplId] = useState<number | "">("");
  const [newRuleMinQty, setNewRuleMinQty] = useState<string>("1");
  const [newRulePrice, setNewRulePrice] = useState<string>("");
  const [newRuleStartDate, setNewRuleStartDate] = useState<string>("");
  const [newRuleEndDate, setNewRuleEndDate] = useState<string>("");
  const [productSearchTerm, setProductSearchTerm] = useState("");

  // New Pricelist Form State
  const [newListName, setNewListName] = useState("");
  const [newListCurrencyId, setNewListCurrencyId] = useState<number>(0);
  const [newListPartnerId, setNewListPartnerId] = useState<number | "">("");
  const [newListCustomerSearch, setNewListCustomerSearch] = useState("");

  // Load Companies Overview
  const loadCompanies = useCallback(
    async (refresh: boolean = true) => {
      try {
        const overview = await fetchCompaniesPricingOverview(refresh);
        setCompanies(overview.companies);
        return overview;
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        onToast(`Error updating companies: ${msg}`, "error");
        return null;
      }
    },
    [onToast]
  );

  // Handle updated audit data from PriceComparisonView
  const handleAuditLoaded = useCallback(
    (partnerId: number | undefined, summary: PriceComparisonSummary) => {
      if (!partnerId) return;
      const hasDiscrepancy = summary.discrepancy_lines > 0;
      setCompanies((prev) =>
        prev.map((c) => {
          if (c.partner_id === partnerId) {
            return {
              ...c,
              has_price_conflict_this_month: hasDiscrepancy,
              conflict_count: summary.discrepancy_lines,
              conflict_summary: hasDiscrepancy
                ? `${summary.discrepancy_lines} price discrepancy line${summary.discrepancy_lines > 1 ? "s" : ""}`
                : null,
            };
          }
          return c;
        })
      );
    },
    []
  );

  // Sync All Pricelists, Companies & Metadata on mount or when activeOnly changes
  useEffect(() => {
    let ignore = false;
    async function syncData() {
      try {
        const [lists, overview, prods, locs, currs, custs] = await Promise.all([
          fetchPricelists(undefined, activeOnly),
          fetchCompaniesPricingOverview(false).catch(() => ({
            total_companies: 0,
            companies_with_pricelist: 0,
            companies_without_pricelist: 0,
            companies_with_deliveries_this_month: 0,
            companies_with_conflicts_this_month: 0,
            companies: [],
          })),
          fetchProductOptions().catch(() => []),
          fetchLocationsMetadata().catch(() => ({ countries: [], states: [] })),
          fetchCurrencyOptions().catch(() => [] as CurrencyOption[]),
          fetchCustomerOptions().catch(() => []),
        ]);
        if (ignore) return;
        setPricelists(lists);
        setCompanies(overview.companies);
        setProductOptions(prods);
        setLocations(locs);
        setCurrencyOptions(currs);
        setCustomerOptions(custs);

        if (overview.companies.length > 0) {
          const first = overview.companies[0];
          setSelectedCompanyId((prev) => prev ?? first.partner_id);
          if (first.has_pricelist && first.pricelist_id) {
            setSelectedPricelistId((prev) => prev ?? first.pricelist_id);
          }
        } else if (lists.length > 0) {
          setSelectedPricelistId((prev) => prev ?? lists[0].id);
        }
      } catch (err: unknown) {
        if (!ignore) {
          const msg = err instanceof Error ? err.message : String(err);
          onToast(`Error loading data: ${msg}`, "error");
        }
      } finally {
        if (!ignore) {
          setIsLoadingLists(false);
        }
      }
    }
    syncData();
    return () => {
      ignore = true;
    };
  }, [activeOnly, onToast]);

  // Sync Detail of Selected Pricelist
  useEffect(() => {
    let ignore = false;
    async function syncDetail() {
      if (!selectedPricelistId) {
        return;
      }
      setIsLoadingDetail(true);
      try {
        const detail = await fetchPricelist(selectedPricelistId);
        if (!ignore) {
          setPricelistDetail(detail);
        }
      } catch (err: unknown) {
        if (!ignore) {
          const msg = err instanceof Error ? err.message : String(err);
          onToast(`Error loading pricelist details: ${msg}`, "error");
        }
      } finally {
        if (!ignore) {
          setIsLoadingDetail(false);
        }
      }
    }
    syncDetail();
    return () => {
      ignore = true;
    };
  }, [selectedPricelistId, onToast]);

  // Load All Pricelists (for manual refresh)
  const loadPricelists = useCallback(
    async (preferId?: number) => {
      setIsLoadingLists(true);
      try {
        const [lists, overview, prods] = await Promise.all([
          fetchPricelists(undefined, activeOnly, true),
          fetchCompaniesPricingOverview(true).catch(() => ({
            total_companies: 0,
            companies_with_pricelist: 0,
            companies_without_pricelist: 0,
            companies_with_deliveries_this_month: 0,
            companies_with_conflicts_this_month: 0,
            companies: [],
          })),
          fetchProductOptions().catch(() => []),
        ]);
        setPricelists(lists);
        setCompanies(overview.companies);
        setProductOptions(prods);

        const targetId = preferId || (lists.length > 0 ? lists[0].id : null);
        if (targetId) {
          setSelectedPricelistId(targetId);
        }
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        onToast(`Error loading pricelists: ${msg}`, "error");
      } finally {
        setIsLoadingLists(false);
      }
    },
    [activeOnly, onToast]
  );

  // Load Detail (for manual refresh)
  const loadDetail = useCallback(
    async (id: number) => {
      setIsLoadingDetail(true);
      try {
        const detail = await fetchPricelist(id);
        setPricelistDetail(detail);
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        onToast(`Error loading pricelist rules: ${msg}`, "error");
      } finally {
        setIsLoadingDetail(false);
      }
    },
    [onToast]
  );

  // Company Counts for filter pills
  const companyCounts = useMemo(() => {
    return {
      all: companies.length,
      conflicts: companies.filter((c) => c.has_price_conflict_this_month && c.conflict_count > 0).length,
      deliveries: companies.filter((c) => c.has_delivery_this_month).length,
      withPricelist: companies.filter((c) => c.has_pricelist).length,
      noPricelist: companies.filter((c) => !c.has_pricelist).length,
    };
  }, [companies]);

  // Filtered Companies List
  const filteredCompanies = useMemo(() => {
    return companies.filter((c) => {
      if (companyFilter === "conflicts" && (!c.has_price_conflict_this_month || c.conflict_count === 0)) return false;
      if (companyFilter === "deliveries" && !c.has_delivery_this_month) return false;
      if (companyFilter === "with_pricelist" && !c.has_pricelist) return false;
      if (companyFilter === "no_pricelist" && c.has_pricelist) return false;

      if (listSearch.trim()) {
        const term = listSearch.toLowerCase().trim();
        const matchesName = c.partner_name.toLowerCase().includes(term);
        const matchesEmail = c.email && c.email.toLowerCase().includes(term);
        const matchesCity = c.city && c.city.toLowerCase().includes(term);
        const matchesPl = c.pricelist_name && c.pricelist_name.toLowerCase().includes(term);
        return matchesName || matchesEmail || matchesCity || matchesPl;
      }
      return true;
    });
  }, [companies, companyFilter, listSearch]);

  // Currently Selected Company
  const selectedCompany = useMemo(() => {
    return companies.find((c) => c.partner_id === selectedCompanyId) || null;
  }, [companies, selectedCompanyId]);

  // Handle Selecting a Company
  const handleSelectCompany = (c: CompanyPricingItem) => {
    setSelectedCompanyId(c.partner_id);
    if (c.has_pricelist && c.pricelist_id) {
      setSelectedPricelistId(c.pricelist_id);
    } else {
      setSelectedPricelistId(null);
      setPricelistDetail(null);
    }
  };

  // 1-Click Create Pricelist for Company
  const handleCreateForCompany = async (company: CompanyPricingItem) => {
    setIsCreatingForCompany(true);
    try {
      const created = await createPricelistForPartner(company.partner_id);
      onToast(`Created custom price list "${created.name}" for ${company.partner_name}!`, "success");
      await loadCompanies(true);
      await loadPricelists(created.id);
      setSelectedCompanyId(company.partner_id);
      setSelectedPricelistId(created.id);
      setPricelistDetail(created);
      setDetailTab("rules");
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      onToast(`Failed to create price list: ${msg}`, "error");
    } finally {
      setIsCreatingForCompany(false);
    }
  };

  // Assign Existing Pricelist to Company
  const handleAssignPricelist = async () => {
    if (!selectedCompanyId || !selectedPricelistToAssign) return;
    setIsAssigningPricelist(true);
    try {
      await linkCustomerToPricelist(selectedPricelistToAssign, selectedCompanyId);
      const targetPl = pricelists.find((p) => p.id === selectedPricelistToAssign);
      onToast(
        `Assigned "${targetPl?.name || "price list"}" to ${selectedCompany?.partner_name}!`,
        "success"
      );
      setIsAssignPricelistOpen(false);
      await loadCompanies(true);
      setSelectedPricelistId(selectedPricelistToAssign);
      loadDetail(selectedPricelistToAssign);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      onToast(`Failed to assign price list: ${msg}`, "error");
    } finally {
      setIsAssigningPricelist(false);
    }
  };

  // Filter Items in Selected Pricelist
  const filteredItems = useMemo(() => {
    if (!pricelistDetail) return [];
    if (!itemSearch.trim()) return pricelistDetail.items;

    const term = itemSearch.toLowerCase();
    return pricelistDetail.items.filter((item) => {
      const name = (item.product_name || "").toLowerCase();
      const code = (item.product_code || "").toLowerCase();
      const disp = (item.display_name || "").toLowerCase();
      return name.includes(term) || code.includes(term) || disp.includes(term);
    });
  }, [pricelistDetail, itemSearch]);

  // Filter products for the add rule modal
  const filteredProductOptions = useMemo(() => {
    if (!productSearchTerm.trim()) return productOptions;
    const term = productSearchTerm.toLowerCase();
    return productOptions.filter(
      (p) =>
        p.name.toLowerCase().includes(term) ||
        (p.default_code && p.default_code.toLowerCase().includes(term))
    );
  }, [productOptions, productSearchTerm]);

  // Filter customer options for linking modal
  const filteredCustomerOptions = useMemo(() => {
    if (!customerSearchTerm.trim()) return customerOptions;
    const term = customerSearchTerm.toLowerCase();
    return customerOptions.filter(
      (c) =>
        c.name.toLowerCase().includes(term) ||
        (c.email && c.email.toLowerCase().includes(term)) ||
        (c.city && c.city.toLowerCase().includes(term))
    );
  }, [customerOptions, customerSearchTerm]);

  // Filter customer options for creating new pricelist modal
  const filteredNewListCustomerOptions = useMemo(() => {
    if (!newListCustomerSearch.trim()) return customerOptions.slice(0, 50);
    const term = newListCustomerSearch.toLowerCase();
    return customerOptions.filter(
      (c) =>
        c.name.toLowerCase().includes(term) ||
        (c.email && c.email.toLowerCase().includes(term)) ||
        (c.city && c.city.toLowerCase().includes(term))
    ).slice(0, 50);
  }, [customerOptions, newListCustomerSearch]);

  // Inline Price Editing Handlers
  const startInlineEdit = (item: PricelistItem) => {
    setEditingItemId(item.id);
    setEditingPriceVal(item.fixed_price.toString());
    setEditingMinQtyVal(Math.round(item.min_quantity || 1).toString());
  };

  const cancelInlineEdit = () => {
    setEditingItemId(null);
    setEditingPriceVal("");
    setEditingMinQtyVal("");
  };

  const saveInlineEdit = async (itemId: number) => {
    const priceNum = parseFloat(editingPriceVal);
    const minQtyNum = Math.max(1, parseInt(editingMinQtyVal, 10) || 1);

    if (isNaN(priceNum) || priceNum < 0) {
      onToast("Please enter a valid positive price.", "error");
      return;
    }

    setIsSavingInline(true);
    try {
      const updatedItem = await updatePricelistItem(itemId, {
        fixed_price: priceNum,
        min_quantity: minQtyNum,
      });

      if (pricelistDetail) {
        setPricelistDetail({
          ...pricelistDetail,
          items: pricelistDetail.items.map((it) => (it.id === itemId ? updatedItem : it)),
        });
      }

      cancelInlineEdit();
      onToast(`Price updated to ${formatAmount(priceNum)} AED!`, "success");
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      onToast(`Failed to update price: ${msg}`, "error");
    } finally {
      setIsSavingInline(false);
    }
  };

  // Delete Rule Handler
  const handleDeleteItem = async () => {
    if (!deleteItemTarget || !selectedPricelistId) return;

    setIsDeletingItem(true);
    try {
      await deletePricelistItem(deleteItemTarget.id);
      onToast("Pricing rule removed successfully.", "success");

      if (pricelistDetail) {
        setPricelistDetail({
          ...pricelistDetail,
          items: pricelistDetail.items.filter((it) => it.id !== deleteItemTarget.id),
        });
      }

      setPricelists((prev) =>
        prev.map((pl) =>
          pl.id === selectedPricelistId
            ? { ...pl, items_count: Math.max(0, pl.items_count - 1) }
            : pl
        )
      );

      setDeleteItemTarget(null);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      onToast(`Failed to delete price rule: ${msg}`, "error");
    } finally {
      setIsDeletingItem(false);
    }
  };

  // Add Rule Handler
  const handleAddRule = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedPricelistId) return;

    let targetProduct = selectedProduct;
    let targetTmplId = newRuleProductTmplId;

    if (!targetTmplId) {
      if (filteredProductOptions.length === 1) {
        targetProduct = filteredProductOptions[0];
        targetTmplId = targetProduct.product_tmpl_id || targetProduct.id;
        setSelectedProduct(targetProduct);
        setNewRuleProductTmplId(targetTmplId);
        if (!newRulePrice) {
          setNewRulePrice(targetProduct.list_price.toString());
        }
      } else {
        onToast("Please select a product.", "error");
        return;
      }
    }

    const priceNum = parseFloat(newRulePrice);
    if (isNaN(priceNum) || priceNum < 0) {
      onToast("Please enter a valid price.", "error");
      return;
    }

    const minQtyNum = Math.max(1, parseInt(newRuleMinQty, 10) || 1);

    setIsSubmittingRule(true);
    try {
      const newItem = await createPricelistItem({
        pricelist_id: selectedPricelistId,
        product_tmpl_id: targetProduct?.product_tmpl_id || Number(targetTmplId),
        product_id: targetProduct?.id,
        min_quantity: minQtyNum,
        fixed_price: priceNum,
        date_start: newRuleStartDate || null,
        date_end: newRuleEndDate || null,
      });

      if (pricelistDetail) {
        setPricelistDetail({
          ...pricelistDetail,
          items: [newItem, ...pricelistDetail.items],
        });
      }

      setPricelists((prev) =>
        prev.map((pl) =>
          pl.id === selectedPricelistId
            ? { ...pl, items_count: pl.items_count + 1 }
            : pl
        )
      );

      setIsAddRuleOpen(false);
      setNewRuleProductTmplId("");
      setSelectedProduct(null);
      setNewRulePrice("");
      setNewRuleMinQty("1");
      setNewRuleStartDate("");
      setNewRuleEndDate("");
      setProductSearchTerm("");

      onToast("New pricing rule added to pricelist!", "success");
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      onToast(`Failed to add pricing rule: ${msg}`, "error");
    } finally {
      setIsSubmittingRule(false);
    }
  };

  // Create Pricelist Handler
  const handleCreatePricelist = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newListName.trim()) {
      onToast("Please enter a price list name.", "error");
      return;
    }

    const currencyId = newListCurrencyId || defaultCurrencyId;
    if (!currencyId) {
      onToast("Currencies could not be loaded from Odoo. Reload and try again.", "error");
      return;
    }

    setIsCreatingList(true);
    try {
      const created = await createPricelist({
        name: newListName.trim(),
        currency_id: currencyId,
        partner_id: newListPartnerId ? Number(newListPartnerId) : undefined,
      });
      onToast(`Price list "${created.name}" created successfully!`, "success");
      setIsNewListOpen(false);
      setNewListName("");
      setNewListCurrencyId(0);
      setNewListPartnerId("");
      setNewListCustomerSearch("");
      await loadPricelists(created.id);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      onToast(`Failed to create price list: ${msg}`, "error");
    } finally {
      setIsCreatingList(false);
    }
  };

  // Delete Pricelist Handler
  const handleDeletePricelist = async () => {
    if (!deleteListTarget) return;

    setIsDeletingList(true);
    try {
      await deletePricelist(deleteListTarget.id);
      onToast(`Price list "${deleteListTarget.name}" deleted successfully.`, "success");

      const remaining = pricelists.filter((pl) => pl.id !== deleteListTarget.id);
      setPricelists(remaining);

      if (selectedPricelistId === deleteListTarget.id) {
        if (remaining.length > 0) {
          setSelectedPricelistId(remaining[0].id);
        } else {
          setSelectedPricelistId(null);
          setPricelistDetail(null);
        }
      }

      setDeleteListTarget(null);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      onToast(`Failed to delete price list: ${msg}`, "error");
    } finally {
      setIsDeletingList(false);
    }
  };

  // Rename Pricelist Handler
  const handleRenamePricelist = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedPricelistId || !renameValue.trim()) return;

    try {
      const updated = await updatePricelist(selectedPricelistId, {
        name: renameValue.trim(),
      });
      if (pricelistDetail) {
        setPricelistDetail({ ...pricelistDetail, name: updated.name });
      }
      setPricelists((prev) =>
        prev.map((pl) => (pl.id === selectedPricelistId ? { ...pl, name: updated.name } : pl))
      );
      setIsRenameOpen(false);
      onToast("Pricelist renamed successfully.", "success");
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      onToast(`Failed to rename pricelist: ${msg}`, "error");
    }
  };

  // Product Selection for Add Rule Modal
  const handleSelectProduct = (prod: ProductOption) => {
    setSelectedProduct(prod);
    const tmplId = prod.product_tmpl_id || prod.id;
    setNewRuleProductTmplId(tmplId);
    setNewRulePrice(prod.list_price.toString());
  };

  // Open Edit Partner Address & Email Modal
  const handleOpenEditPartner = (p: PricelistPartnerInfo) => {
    setPartnerFormData({
      partner_id: p.id,
      name: p.name || "",
      email: p.email || "",
      phone: p.phone || "",
      mobile: p.mobile || "",
      street: p.street || "",
      street2: p.street2 || "",
      city: p.city || "",
      zip: p.zip || "",
      state_id: p.state_id ? p.state_id[0] : null,
      country_id: p.country_id ? p.country_id[0] : null,
    });
    setIsEditPartnerOpen(true);
  };

  // Save Partner Address & Email
  const handleSavePartner = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedPricelistId || !partnerFormData.partner_id) return;

    setIsSavingPartner(true);
    try {
      const payload: PricelistPartnerUpdatePayload = {
        partner_id: partnerFormData.partner_id,
        name: partnerFormData.name.trim() || undefined,
        email: partnerFormData.email.trim() || null,
        phone: partnerFormData.phone.trim() || null,
        mobile: partnerFormData.mobile.trim() || null,
        street: partnerFormData.street.trim() || null,
        street2: partnerFormData.street2.trim() || null,
        city: partnerFormData.city.trim() || null,
        zip: partnerFormData.zip.trim() || null,
        state_id: partnerFormData.state_id,
        country_id: partnerFormData.country_id,
      };

      const updatedPartner = await updatePricelistPartner(selectedPricelistId, payload);

      if (pricelistDetail) {
        setPricelistDetail({
          ...pricelistDetail,
          partner: updatedPartner,
          partners: pricelistDetail.partners.map((p) =>
            p.id === updatedPartner.id ? updatedPartner : p
          ),
        });
      }

      // Sync summary list preview
      setPricelists((prev) =>
        prev.map((pl) =>
          pl.id === selectedPricelistId
            ? {
                ...pl,
                partner_name: updatedPartner.name,
                partner_email: updatedPartner.email,
                partner_city: updatedPartner.city,
              }
            : pl
        )
      );

      setIsEditPartnerOpen(false);
      onToast("Customer address and email updated successfully in Odoo!", "success");
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      onToast(`Failed to update customer details: ${msg}`, "error");
    } finally {
      setIsSavingPartner(false);
    }
  };

  // Open Link Partner Modal
  const handleOpenLinkPartner = async () => {
    setIsLinkPartnerOpen(true);
    setIsLoadingCustomers(true);
    try {
      const opts = await fetchCustomerOptions();
      setCustomerOptions(opts);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      onToast(`Failed to load customer list: ${msg}`, "error");
    } finally {
      setIsLoadingCustomers(false);
    }
  };

  // Link Selected Customer to Pricelist
  const handleLinkCustomer = async (cust: CustomerOption) => {
    if (!selectedPricelistId) return;

    setIsLinkingPartner(true);
    try {
      const linked = await linkCustomerToPricelist(selectedPricelistId, cust.id);

      if (pricelistDetail) {
        setPricelistDetail({
          ...pricelistDetail,
          partner: linked,
          partners: [linked, ...(pricelistDetail.partners || [])],
        });
      }

      setPricelists((prev) =>
        prev.map((pl) =>
          pl.id === selectedPricelistId
            ? {
                ...pl,
                partner_name: linked.name,
                partner_email: linked.email,
                partner_city: linked.city,
              }
            : pl
        )
      );

      setIsLinkPartnerOpen(false);
      onToast(`Linked ${cust.name} to this price list!`, "success");
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      onToast(`Failed to link customer: ${msg}`, "error");
    } finally {
      setIsLinkingPartner(false);
    }
  };

  // Stats calculation
  const stats = useMemo(() => {
    if (!pricelistDetail || pricelistDetail.items.length === 0) {
      return { total: 0, avg: 0, min: 0, max: 0 };
    }
    const prices = pricelistDetail.items.map((it) => it.fixed_price).filter((p) => p > 0);
    const total = pricelistDetail.items.length;
    const avg = prices.length ? prices.reduce((a, b) => a + b, 0) / prices.length : 0;
    const min = prices.length ? Math.min(...prices) : 0;
    const max = prices.length ? Math.max(...prices) : 0;
    return { total, avg, min, max };
  }, [pricelistDetail]);

  const currencyLabel = pricelistDetail?.currency_id ? pricelistDetail.currency_id[1] : "AED";
  const panelCls =
    "bg-white rounded-xl ring-1 ring-slate-200/80 shadow-[0_1px_2px_rgb(15_23_42/0.04)] overflow-hidden flex flex-col";
  const subTabCls =
    "flex-none h-auto gap-2 px-3.5 py-2 -mb-px rounded-none border-0 border-b-2 border-transparent text-[13px] font-medium text-slate-500 shadow-none hover:text-slate-800 data-[state=active]:border-teal-600 data-[state=active]:text-teal-700 data-[state=active]:bg-teal-50/40 data-[state=active]:shadow-none after:hidden";

  return (
    <div className="space-y-4">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <dl className="flex flex-wrap items-baseline gap-x-6 gap-y-1 text-[13px]">
          <div className="flex items-baseline gap-1.5">
            <dt className="text-slate-500">Customers</dt>
            <dd className="font-semibold text-slate-900 tabular">{companies.length}</dd>
          </div>
          <div className="flex items-baseline gap-1.5">
            <dt className="text-slate-500">Price conflicts</dt>
            <dd className={`font-semibold tabular ${companyCounts.conflicts > 0 ? "text-amber-700" : "text-slate-900"}`}>
              {companyCounts.conflicts}
            </dd>
          </div>
          <div className="flex items-baseline gap-1.5">
            <dt className="text-slate-500">Delivered this month</dt>
            <dd className="font-semibold text-slate-900 tabular">{companyCounts.deliveries}</dd>
          </div>
        </dl>
        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="outline"
            onClick={async () => {
              if (selectedPricelistId) loadDetail(selectedPricelistId);
              await Promise.all([loadCompanies(true), loadPricelists(selectedPricelistId || undefined)]);
            }}
            disabled={isLoadingLists || isLoadingDetail}
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isLoadingLists || isLoadingDetail ? "animate-spin" : ""}`} />
            Refresh
          </Button>
          <Button
            type="button"
            onClick={() => {
              setNewListName("");
              setNewListPartnerId("");
              setNewListCustomerSearch("");
              setIsNewListOpen(true);
            }}
          >
            <Plus className="w-4 h-4" />
            New price list
          </Button>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-[360px_minmax(0,1fr)] gap-4 items-start">
        {/* ─── Company & Price list picker ─── */}
        <aside className={panelCls}>
          <div className="p-3 space-y-2.5 border-b border-slate-100">
            <SearchInput
              value={listSearch}
              onChange={setListSearch}
              placeholder="Search company, city, email or list..."
            />
            {/* Filters */}
            <ToggleGroup
              type="single"
              spacing={1}
              value={companyFilter}
              onValueChange={(v) => v && setCompanyFilter(v as typeof companyFilter)}
              className="w-full flex flex-wrap items-center gap-0.5 p-0.5 rounded-lg bg-slate-100"
              aria-label="Filter companies"
            >
              {(
                [
                  { id: "all", label: "All", count: companyCounts.all },
                  { id: "conflicts", label: "Conflicts", count: companyCounts.conflicts, dot: "bg-amber-400", title: "Delivered this month with invoice prices that differ from the price list" },
                  { id: "deliveries", label: "Delivered", count: companyCounts.deliveries, dot: "bg-emerald-500" },
                  { id: "with_pricelist", label: "With list", count: companyCounts.withPricelist, dot: "bg-teal-600/70" },
                  { id: "no_pricelist", label: "No list", count: companyCounts.noPricelist, dot: "bg-slate-300" },
                ] as const
              ).map((f) => {
                const active = companyFilter === f.id;
                return (
                  <ToggleGroupItem
                    key={f.id}
                    value={f.id}
                    title={"title" in f ? f.title : undefined}
                    className="h-auto min-w-0 flex items-center gap-1.5 px-2 py-1 rounded-md text-[12px] font-medium whitespace-nowrap transition text-slate-600 hover:bg-transparent hover:text-slate-900 data-[state=on]:bg-white data-[state=on]:text-slate-900 data-[state=on]:shadow-[0_1px_2px_rgb(15_23_42/0.12)]"
                  >
                    {"dot" in f && <span className={`w-2 h-2 rounded-[3px] ${f.dot}`} aria-hidden />}
                    {f.label}
                    <span className={`tabular ${active ? "text-slate-500" : "text-slate-400"}`}>{f.count}</span>
                  </ToggleGroupItem>
                );
              })}
            </ToggleGroup>
          </div>

          <ul className="flex-1 overflow-y-auto scroll-quiet p-1.5 space-y-0.5 divide-y divide-transparent">
            {isLoadingLists ? (
              Array.from({ length: 8 }).map((_, i) => (
                <li key={i} className="p-3 space-y-2 rounded-lg border border-slate-100">
                  <Skeleton className="h-3.5 w-3/4 rounded bg-slate-200/70" />
                  <Skeleton className="h-3 w-1/2 rounded bg-slate-100" />
                </li>
              ))
            ) : filteredCompanies.length === 0 ? (
              <li className="py-12 text-center">
                <Building2 className="w-6 h-6 mx-auto text-slate-300" />
                <p className="mt-2 text-[13px] text-slate-500">No companies match this search or filter.</p>
              </li>
            ) : (
              filteredCompanies.map((c) => {
                const isSelected = c.partner_id === selectedCompanyId;
                const hasConflict = c.has_price_conflict_this_month && c.conflict_count > 0;
                const hasDelivery = c.has_delivery_this_month;

                return (
                  <li key={c.partner_id} className="group relative">
                    <Button
                      type="button"
                      variant="ghost"
                      onClick={() => handleSelectCompany(c)}
                      aria-current={isSelected ? "true" : undefined}
                      className={cn(
                        "relative h-auto w-full flex-col items-stretch gap-0 whitespace-normal text-left font-normal px-3 py-2.5 rounded-lg transition active:translate-y-0",
                        isSelected ? "bg-teal-50/80 ring-1 ring-inset ring-teal-600/25 hover:bg-teal-50/80" : "hover:bg-slate-50"
                      )}
                    >
                      {isSelected && <span className="absolute left-0 top-2 bottom-2 w-[3px] rounded-r-full bg-teal-600" aria-hidden />}
                      <div className="flex items-baseline justify-between gap-2">
                        <span
                          className={`min-w-0 truncate text-[13px] ${isSelected ? "font-semibold text-teal-950" : "font-medium text-slate-900"}`}
                        >
                          {c.partner_name}
                        </span>
                        {c.total_invoiced_this_month > 0 && (
                          <span className="shrink-0 text-[12px] font-medium text-slate-700 tabular">
                            {formatAmount(c.total_invoiced_this_month, 0)}
                          </span>
                        )}
                      </div>

                      <div className="mt-1 flex items-center gap-2 text-[11.5px] min-w-0">
                        {c.has_pricelist ? (
                          <span className="flex items-center gap-1 min-w-0 text-slate-600">
                            <Tag className="w-3 h-3 text-teal-600 shrink-0" />
                            <span className="truncate">{c.pricelist_name}</span>
                            <span className="shrink-0 text-slate-400 tabular">
                              {c.items_count} {c.items_count === 1 ? "rule" : "rules"}
                            </span>
                          </span>
                        ) : (
                          <span className="text-slate-400">No price list</span>
                        )}
                        {c.has_pricelist && c.shared_companies_count > 1 && (
                          <span
                            className="shrink-0 flex items-center gap-0.5 text-slate-500"
                            title={`Shared with ${c.shared_companies_count - 1} other ${c.shared_companies_count === 2 ? "company" : "companies"}: ${c.shared_with_company_names.join(", ")}`}
                          >
                            <Users className="w-3 h-3" />
                            <span className="tabular">{c.shared_companies_count}</span>
                          </span>
                        )}
                      </div>

                      <div className="mt-1 flex items-center justify-between gap-2 text-[11.5px]">
                        <span className="truncate text-slate-400">{c.city || c.email || "No city"}</span>
                        {hasConflict ? (
                          <span
                            className="shrink-0 flex items-center gap-1 font-medium text-amber-800"
                            title={c.conflict_summary || "Invoice prices differ from the price list"}
                          >
                            <AlertTriangle className="w-3 h-3" />
                            {c.conflict_count} {c.conflict_count === 1 ? "conflict" : "conflicts"}
                          </span>
                        ) : hasDelivery ? (
                          <span className="shrink-0 flex items-center gap-1 text-emerald-700" title="Delivered this month, all prices match the price list">
                            <CheckCircle2 className="w-3 h-3" />
                            Prices match
                          </span>
                        ) : null}
                      </div>
                    </Button>
                  </li>
                );
              })
            )}
          </ul>
        </aside>

        {/* ─── Selected price list ─── */}
        <section className={panelCls} aria-label="Price list details">
          {pricelistDetail && pricelistDetail.id === selectedPricelistId ? (
            <>
              <div className="p-5 border-b border-slate-100 space-y-4">
                {/* Title row */}
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <h2 className="text-[17px] font-semibold tracking-tight text-slate-900 truncate">
                        {pricelistDetail.name}
                      </h2>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-xs"
                        onClick={() => {
                          setRenameValue(pricelistDetail.name);
                          setIsRenameOpen(true);
                        }}
                        aria-label="Rename price list"
                        title="Rename"
                        className="text-slate-400 hover:text-slate-700"
                      >
                        <Edit2 className="w-3.5 h-3.5" />
                      </Button>
                    </div>
                    <p className="mt-0.5 text-[12.5px] text-slate-500">
                      <span className="font-mono text-slate-400">#{pricelistDetail.id}</span> · {currencyLabel} ·{" "}
                      <span className="tabular">{pricelistDetail.items.length}</span> pricing rules
                    </p>
                  </div>

                  <div className="flex items-center gap-1.5">
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => setDetailTab((prev) => (prev === "audit" ? "rules" : "audit"))}
                      title={detailTab === "audit" ? "View pricing rules" : "Audit prices on customer invoices"}
                    >
                      <ShieldCheck className="w-3.5 h-3.5 text-teal-600" />
                      {detailTab === "audit" ? "Pricing rules" : "Audit invoice prices"}
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      onClick={() => setDeleteListTarget({ id: pricelistDetail.id, name: pricelistDetail.name })}
                      className="hover:text-rose-700 hover:bg-rose-50"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      Delete
                    </Button>
                    {detailTab === "rules" && (
                      <Button
                        type="button"
                        onClick={() => {
                          setNewRuleProductTmplId("");
                          setSelectedProduct(null);
                          setNewRulePrice("");
                          setNewRuleMinQty("1.0");
                          setNewRuleStartDate("");
                          setNewRuleEndDate("");
                          setProductSearchTerm("");
                          setIsAddRuleOpen(true);
                        }}
                      >
                        <Plus className="w-4 h-4" />
                        Add price rule
                      </Button>
                    )}
                  </div>
                </div>

                {/* Shared Price List Notice */}
                {selectedCompany && selectedCompany.shared_companies_count > 1 && (
                  <div className="flex items-start gap-2.5 p-3 rounded-lg bg-indigo-50/80 border border-indigo-200/80 text-[12.5px] text-indigo-950">
                    <Users className="w-4 h-4 text-indigo-600 mt-0.5 shrink-0" />
                    <div>
                      <p className="font-semibold text-indigo-950">
                        Shared Price List Template ({selectedCompany.shared_companies_count} companies)
                      </p>
                      <p className="text-[12px] text-indigo-700 mt-0.5">
                        This price list is shared with:{" "}
                        <span className="font-semibold text-indigo-900">
                          {selectedCompany.shared_with_company_names.join(", ")}
                        </span>
                        . Rule updates made here apply to all linked customer companies.
                      </p>
                    </div>
                  </div>
                )}

                {/* Customer */}
                <div className="rounded-lg bg-slate-50/80 ring-1 ring-inset ring-slate-200/70">
                  <div className="flex items-center justify-between gap-3 px-3.5 py-2 border-b border-slate-200/60">
                    <span className="flex items-center gap-2 text-[12.5px] font-medium text-slate-700">
                      <Building2 className="w-3.5 h-3.5 text-slate-400" />
                      Customer
                      {pricelistDetail.partner && (
                        <span className="font-mono text-[11.5px] font-normal text-slate-400">
                          #{pricelistDetail.partner.id}
                        </span>
                      )}
                    </span>
                    <div className="flex items-center gap-0.5">
                      {pricelistDetail.partner && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="xs"
                          onClick={() => handleOpenEditPartner(pricelistDetail.partner!)}
                          className="text-[12.5px]"
                        >
                          <Edit2 className="w-3 h-3" />
                          Edit
                        </Button>
                      )}
                      <Button type="button" variant="ghost" size="xs" onClick={handleOpenLinkPartner} className="text-[12.5px]">
                        <UserPlus className="w-3 h-3" />
                        {pricelistDetail.partner ? "Change" : "Assign customer"}
                      </Button>
                    </div>
                  </div>

                  {pricelistDetail.partner ? (
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-x-6 gap-y-1.5 px-3.5 py-3 text-[13px]">
                      <div className="min-w-0 space-y-1.5">
                        <p className="font-medium text-slate-900 truncate">{pricelistDetail.partner.name}</p>
                        <p className="flex items-center gap-2 min-w-0 text-slate-600">
                          <Mail className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                          {pricelistDetail.partner.email ? (
                            <>
                              <a
                                href={`mailto:${pricelistDetail.partner.email}`}
                                className="truncate text-teal-700 hover:underline"
                              >
                                {pricelistDetail.partner.email}
                              </a>
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon-xs"
                                onClick={() => {
                                  navigator.clipboard.writeText(pricelistDetail.partner!.email!);
                                  onToast("Email copied.", "info");
                                }}
                                aria-label="Copy email"
                                title="Copy email"
                                className="size-5 rounded text-slate-400 hover:text-slate-700"
                              >
                                <Copy className="w-3 h-3" />
                              </Button>
                            </>
                          ) : (
                            <span className="text-slate-400">No email in Odoo</span>
                          )}
                        </p>
                        {(pricelistDetail.partner.phone || pricelistDetail.partner.mobile) && (
                          <p className="flex items-center gap-2 text-slate-600">
                            <Phone className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                            <span className="tabular">{pricelistDetail.partner.phone || pricelistDetail.partner.mobile}</span>
                          </p>
                        )}
                      </div>
                      <p className="flex items-start gap-2 text-slate-600 md:pt-[26px]">
                        <MapPin className="w-3.5 h-3.5 text-slate-400 shrink-0 mt-0.5" />
                        {pricelistDetail.partner.street || pricelistDetail.partner.city ? (
                          <span className="leading-relaxed">
                            {[
                              pricelistDetail.partner.street,
                              pricelistDetail.partner.street2,
                              pricelistDetail.partner.city,
                              pricelistDetail.partner.state_id ? pricelistDetail.partner.state_id[1] : null,
                              pricelistDetail.partner.country_id ? pricelistDetail.partner.country_id[1] : null,
                              pricelistDetail.partner.zip,
                            ]
                              .filter(Boolean)
                              .join(", ")}
                          </span>
                        ) : (
                          <span className="text-slate-400">No address in Odoo</span>
                        )}
                      </p>
                    </div>
                  ) : (
                    <p className="px-3.5 py-3 text-[13px] text-slate-500">
                      No customer is linked to this price list yet.
                    </p>
                  )}
                </div>

                {/* Subtabs: Pricing rules vs Invoice price audit */}
                <Tabs value={detailTab} onValueChange={(v) => setDetailTab(v as typeof detailTab)} className="-mb-4 pt-1 gap-0">
                  <TabsList variant="line" className="h-auto w-full justify-start gap-1 rounded-none border-b border-slate-200 p-0">
                    <TabsTrigger value="rules" className={subTabCls}>
                      <Tag className="w-3.5 h-3.5" />
                      Pricing rules
                      <Badge variant="secondary" className="px-1.5 rounded-full text-[11px] bg-slate-100 text-slate-600 font-mono font-normal">
                        {pricelistDetail.items.length}
                      </Badge>
                    </TabsTrigger>
                    <TabsTrigger value="audit" className={subTabCls}>
                      <ShieldCheck className="w-3.5 h-3.5" />
                      Invoice price audit
                      {selectedCompany?.has_price_conflict_this_month && selectedCompany.conflict_count > 0 ? (
                        <Badge className="px-1.5 rounded-full text-[10.5px] font-bold bg-amber-100 text-amber-900 border-amber-300">
                          ⚠️ {selectedCompany.conflict_count}
                        </Badge>
                      ) : selectedCompany?.has_delivery_this_month ? (
                        <Badge className="px-1.5 rounded-full text-[10.5px] bg-emerald-100 text-emerald-800">
                          ✓ {selectedCompany.invoices_this_month_count}
                        </Badge>
                      ) : (
                        <Badge className="px-1.5 rounded-full text-[10.5px] bg-teal-100 text-teal-800">Audit</Badge>
                      )}
                    </TabsTrigger>
                  </TabsList>
                </Tabs>
              </div>

              {detailTab === "audit" ? (
                <div className="flex-1 overflow-y-auto scroll-quiet">
                  <PriceComparisonView
                    pricelistId={pricelistDetail.id}
                    partnerId={selectedCompany?.partner_id || pricelistDetail.partner?.id}
                    onRuleUpdated={async () => {
                      loadDetail(pricelistDetail.id);
                      await loadCompanies(true);
                    }}
                    onAuditLoaded={(summary) =>
                      handleAuditLoaded(selectedCompany?.partner_id || pricelistDetail.partner?.id, summary)
                    }
                    onToast={onToast}
                  />
                </div>
              ) : (
                <>
                  <div className="p-5 border-b border-slate-100 space-y-4">
                    {/* Stats */}
                    <dl className="grid grid-cols-3 divide-x divide-slate-100 rounded-lg ring-1 ring-inset ring-slate-200/70">
                      <div className="px-3.5 py-2.5">
                        <dt className="text-[12px] text-slate-500">Rules</dt>
                        <dd className="mt-0.5 text-[17px] font-semibold tracking-tight text-slate-900 tabular">{stats.total}</dd>
                      </div>
                      <div className="px-3.5 py-2.5">
                        <dt className="text-[12px] text-slate-500">Average price</dt>
                        <dd className="mt-0.5 text-[17px] font-semibold tracking-tight text-slate-900 tabular">
                          <span className="text-[11px] font-medium text-slate-400 mr-1">{currencyLabel}</span>
                          {formatAmount(stats.avg)}
                        </dd>
                      </div>
                      <div className="px-3.5 py-2.5">
                        <dt className="text-[12px] text-slate-500">Range</dt>
                        <dd className="mt-0.5 text-[17px] font-semibold tracking-tight text-slate-900 tabular truncate">
                          {stats.total > 0 ? `${formatAmount(stats.min)} – ${formatAmount(stats.max)}` : "—"}
                        </dd>
                      </div>
                    </dl>

                    {pricelistDetail.items.length > 0 && (
                      <SearchInput value={itemSearch} onChange={setItemSearch} placeholder="Filter rules by product name or code" />
                    )}
                  </div>

              {/* Rules table */}
              <div className="flex-1 overflow-y-auto scroll-quiet [&>[data-slot=table-container]]:overflow-visible">
                {isLoadingDetail ? (
                  <div className="p-5 space-y-2.5" aria-busy="true">
                    {Array.from({ length: 6 }).map((_, i) => (
                      <Skeleton key={i} className="h-9 rounded-lg bg-slate-100/80" />
                    ))}
                  </div>
                ) : filteredItems.length === 0 ? (
                  <div className="py-16 flex flex-col items-center text-center px-6">
                    <div className="w-10 h-10 rounded-xl bg-slate-100 text-slate-400 flex items-center justify-center">
                      <Package className="w-5 h-5" />
                    </div>
                    <p className="mt-3 text-[14px] font-medium text-slate-800">
                      {itemSearch ? "No rules match" : "No custom prices yet"}
                    </p>
                    <p className="mt-1 text-[13px] text-slate-500 max-w-xs">
                      {itemSearch
                        ? "Try a different product name or code."
                        : "Add a price rule to give this customer a custom rate on a product."}
                    </p>
                  </div>
                ) : (
                  <Table className="w-full text-[13px]">
                    <TableHeader className="sticky top-0 z-10 bg-white/95 backdrop-blur text-[12px] text-slate-500 [&_tr]:border-slate-200">
                      <TableRow className="hover:bg-transparent">
                        <TableHead className="h-auto py-2.5 pl-5 pr-3 text-left font-medium text-slate-500">Product</TableHead>
                        <TableHead className="h-auto py-2.5 px-3 text-right font-medium text-slate-500">Min qty</TableHead>
                        <TableHead className="h-auto py-2.5 px-3 text-right font-medium text-slate-500">Price ({currencyLabel})</TableHead>
                        <TableHead className="h-auto py-2.5 px-3 text-left font-medium text-slate-500">Valid</TableHead>
                        <TableHead className="h-auto py-2.5 pl-3 pr-5">
                          <span className="sr-only">Actions</span>
                        </TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {filteredItems.map((item) => {
                        const isEditingThis = editingItemId === item.id;
                        return (
                          <TableRow
                            key={item.id}
                            className={`group border-slate-100 transition-colors ${isEditingThis ? "bg-teal-50/50 hover:bg-teal-50/50" : "hover:bg-slate-50/70"}`}
                          >
                            <TableCell className="py-2.5 pl-5 pr-3 whitespace-normal">
                              <div className="flex items-center gap-2 min-w-0">
                                {item.product_code && (
                                  <span className="px-1.5 py-px rounded font-mono text-[11px] bg-slate-100 text-slate-600 shrink-0">
                                    {item.product_code}
                                  </span>
                                )}
                                <span className="font-medium text-slate-900 truncate">{item.product_name}</span>
                              </div>
                            </TableCell>

                            <TableCell className="py-2.5 px-3 text-right text-slate-600 tabular">
                              {isEditingThis ? (
                                <Input
                                  type="number"
                                  step="1"
                                  min="1"
                                  value={editingMinQtyVal}
                                  onChange={(e) => {
                                    const v = e.target.value.replace(/[^0-9]/g, "");
                                    setEditingMinQtyVal(v);
                                  }}
                                  aria-label="Minimum quantity"
                                  className="ml-auto h-7 w-20 px-2 py-1 text-right text-[13px] md:text-[13px] bg-white border-slate-300 tabular"
                                />
                              ) : (
                                Math.round(item.min_quantity || 1)
                              )}
                            </TableCell>

                            <TableCell className="py-2.5 px-3 text-right">
                              {isEditingThis ? (
                                <Input
                                  type="number"
                                  step="0.01"
                                  min="0"
                                  value={editingPriceVal}
                                  onChange={(e) => setEditingPriceVal(e.target.value)}
                                  onKeyDown={(e) => {
                                    if (e.key === "Enter") saveInlineEdit(item.id);
                                    if (e.key === "Escape") cancelInlineEdit();
                                  }}
                                  autoFocus
                                  aria-label="Price"
                                  className="ml-auto h-7 w-28 px-2 py-1 text-right text-[13px] md:text-[13px] font-medium bg-white border-teal-600/50 tabular"
                                />
                              ) : (
                                <Button
                                  type="button"
                                  variant="ghost"
                                  onClick={() => startInlineEdit(item)}
                                  title="Click to edit"
                                  className="h-auto px-1.5 py-0.5 -mr-1.5 rounded-md text-[13px] font-semibold text-slate-900 tabular hover:bg-teal-50 hover:text-teal-800 active:translate-y-0"
                                >
                                  {formatAmount(item.fixed_price)}
                                </Button>
                              )}
                            </TableCell>

                            <TableCell className="py-2.5 px-3 text-[12.5px] text-slate-500 whitespace-nowrap">
                              {item.date_start || item.date_end ? (
                                <span className="inline-flex items-center gap-1.5 tabular">
                                  <Calendar className="w-3.5 h-3.5 text-slate-400" />
                                  {item.date_start || "…"} → {item.date_end || "…"}
                                </span>
                              ) : (
                                <span className="text-slate-400">Always</span>
                              )}
                            </TableCell>

                            <TableCell className="py-2.5 pl-3 pr-5">
                              <div className="flex items-center justify-end gap-0.5">
                                {isEditingThis ? (
                                  <>
                                    <Button
                                      type="button"
                                      size="icon-sm"
                                      onClick={() => saveInlineEdit(item.id)}
                                      disabled={isSavingInline}
                                      aria-label="Save price"
                                      title="Save (Enter)"
                                      className="size-7 rounded-md"
                                    >
                                      {isSavingInline ? (
                                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                      ) : (
                                        <Check className="w-3.5 h-3.5" />
                                      )}
                                    </Button>
                                    <Button
                                      type="button"
                                      variant="ghost"
                                      size="icon-sm"
                                      onClick={cancelInlineEdit}
                                      disabled={isSavingInline}
                                      aria-label="Cancel editing"
                                      title="Cancel (Esc)"
                                      className="size-7 rounded-md text-slate-500"
                                    >
                                      <X className="w-3.5 h-3.5" />
                                    </Button>
                                  </>
                                ) : (
                                  <>
                                    <Button
                                      type="button"
                                      variant="ghost"
                                      size="icon-sm"
                                      onClick={() => startInlineEdit(item)}
                                      aria-label={`Edit price for ${item.product_name}`}
                                      title="Edit"
                                      className="size-7 rounded-md text-slate-400 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 hover:text-teal-700 hover:bg-teal-50"
                                    >
                                      <Edit2 className="w-3.5 h-3.5" />
                                    </Button>
                                    <Button
                                      type="button"
                                      variant="ghost"
                                      size="icon-sm"
                                      onClick={() => setDeleteItemTarget(item)}
                                      aria-label={`Delete rule for ${item.product_name}`}
                                      title="Delete"
                                      className="size-7 rounded-md text-slate-400 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 hover:text-rose-600 hover:bg-rose-50"
                                    >
                                      <Trash2 className="w-3.5 h-3.5" />
                                    </Button>
                                  </>
                                )}
                              </div>
                            </TableCell>
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                )}
              </div>
            </>
          )}
        </>
      ) : selectedCompany && !selectedCompany.has_pricelist ? (
        <div className="flex-1 flex flex-col h-full overflow-hidden">
          {/* Company Header */}
          <div className="p-5 border-b border-slate-100 space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <div className="w-8 h-8 rounded-lg bg-slate-100 text-slate-700 flex items-center justify-center shrink-0">
                    <Building2 className="w-4 h-4" />
                  </div>
                  <h2 className="text-[17px] font-semibold tracking-tight text-slate-900 truncate">
                    {selectedCompany.partner_name}
                  </h2>
                </div>
                <div className="mt-1 flex flex-wrap items-center gap-2 text-[12.5px] text-slate-500">
                  <span className="font-mono text-slate-400">ID #{selectedCompany.partner_id}</span>
                  <span>·</span>
                  <Badge variant="secondary" className="rounded text-[11.5px] text-slate-600 bg-slate-100">
                    Standard catalog pricing (no custom pricelist)
                  </Badge>
                </div>
              </div>

              {/* Action Buttons */}
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  disabled={isCreatingForCompany}
                  onClick={() => handleCreateForCompany(selectedCompany)}
                  title="Generate a custom AED pricelist for this company"
                >
                  {isCreatingForCompany ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Plus className="w-3.5 h-3.5" />
                  )}
                  Create custom price list
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => {
                    setSelectedPricelistToAssign(null);
                    setAssignSearch("");
                    setIsAssignPricelistOpen(true);
                  }}
                  title="Assign an existing or shared price list"
                >
                  <Users className="w-3.5 h-3.5 text-teal-600" />
                  Assign existing list
                </Button>
              </div>
            </div>

            {/* Monthly Invoicing & Delivery Stats */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="p-3 rounded-lg border border-slate-200/80 bg-slate-50/50">
                <div className="text-[11.5px] text-slate-500">Deliveries this month</div>
                <div className="mt-0.5 text-[16px] font-semibold text-slate-900 tabular">
                  {selectedCompany.invoices_this_month_count} invoices
                </div>
              </div>
              <div className="p-3 rounded-lg border border-slate-200/80 bg-slate-50/50">
                <div className="text-[11.5px] text-slate-500">Total invoiced this month</div>
                <div className="mt-0.5 text-[16px] font-semibold text-slate-900 tabular">
                  AED {formatAmount(selectedCompany.total_invoiced_this_month)}
                </div>
              </div>
              <div
                className={`p-3 rounded-lg border ${
                  selectedCompany.has_price_conflict_this_month && selectedCompany.conflict_count > 0
                    ? "border-amber-300 bg-amber-50/50"
                    : "border-slate-200/80 bg-slate-50/50"
                }`}
              >
                <div className="text-[11.5px] text-slate-500">Price conflicts</div>
                <div className="mt-0.5 text-[16px] font-semibold tabular flex items-center gap-1.5">
                  {selectedCompany.has_price_conflict_this_month && selectedCompany.conflict_count > 0 ? (
                    <span className="text-amber-800 flex items-center gap-1 font-bold">
                      <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                      {selectedCompany.conflict_count} flagged lines
                    </span>
                  ) : (
                    <span className="text-emerald-700 flex items-center gap-1 font-medium">
                      <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                      None
                    </span>
                  )}
                </div>
              </div>
            </div>

            {/* Contact details */}
            <div className="flex flex-wrap items-center gap-x-6 gap-y-1 text-[12px] text-slate-600">
              {selectedCompany.city && (
                <div className="flex items-center gap-1.5">
                  <MapPin className="w-3.5 h-3.5 text-slate-400" />
                  <span>{selectedCompany.city}</span>
                </div>
              )}
              {selectedCompany.email && (
                <div className="flex items-center gap-1.5">
                  <Mail className="w-3.5 h-3.5 text-slate-400" />
                  <a href={`mailto:${selectedCompany.email}`} className="text-teal-700 hover:underline">
                    {selectedCompany.email}
                  </a>
                </div>
              )}
              {selectedCompany.phone && (
                <div className="flex items-center gap-1.5">
                  <Phone className="w-3.5 h-3.5 text-slate-400" />
                  <span>{selectedCompany.phone}</span>
                </div>
              )}
            </div>

            {/* Sub-tabs header for company */}
            <div className="flex items-center gap-2 border-b border-slate-200 pt-2">
              <div className="flex items-center gap-2 px-3.5 py-2 text-[13px] font-medium border-b-2 border-teal-600 text-teal-700 bg-teal-50/40 -mb-px">
                <ShieldCheck className="w-3.5 h-3.5" />
                Invoice price audit
                {selectedCompany.has_price_conflict_this_month && selectedCompany.conflict_count > 0 ? (
                  <Badge className="px-1.5 rounded-full text-[10.5px] font-bold bg-amber-100 text-amber-900 border-amber-300">
                    ⚠️ {selectedCompany.conflict_count}
                  </Badge>
                ) : selectedCompany.has_delivery_this_month ? (
                  <Badge className="px-1.5 rounded-full text-[10.5px] bg-emerald-100 text-emerald-800">
                    ✓ {selectedCompany.invoices_this_month_count}
                  </Badge>
                ) : null}
              </div>
            </div>
          </div>

          {/* Audit comparison view directly for this partner */}
          <div className="flex-1 overflow-y-auto scroll-quiet">
            <PriceComparisonView
              partnerId={selectedCompany.partner_id}
              onRuleUpdated={async () => {
                await loadCompanies(true);
              }}
              onAuditLoaded={(summary) =>
                handleAuditLoaded(selectedCompany.partner_id, summary)
              }
              onToast={onToast}
            />
          </div>
        </div>
      ) : isLoadingLists || isLoadingDetail || selectedPricelistId ? (
            <div className="p-5 space-y-4" aria-busy="true">
              <Skeleton className="h-6 w-1/3 rounded bg-slate-200/70" />
              <Skeleton className="h-24 rounded-lg bg-slate-100" />
              <Skeleton className="h-14 rounded-lg bg-slate-100" />
              <Skeleton className="h-48 rounded-lg bg-slate-100" />
            </div>
          ) : (
            <div className="flex-1 flex flex-col items-center justify-center text-center p-8">
              <div className="w-10 h-10 rounded-xl bg-slate-100 text-slate-400 flex items-center justify-center">
                <Building2 className="w-5 h-5" />
              </div>
              <p className="mt-3 text-[14px] font-medium text-slate-800">Pick a company</p>
              <p className="mt-1 text-[13px] text-slate-500 max-w-sm">
                You&apos;ll see its price list and whether this month&apos;s invoices match it.
              </p>
            </div>
          )}
        </section>
      </div>

      {/* MODAL 1: Edit Customer Address & Email */}
      <Dialog
        open={isEditPartnerOpen}
        onClose={() => setIsEditPartnerOpen(false)}
        icon={<Building2 className="w-[18px] h-[18px]" />}
        title="Edit customer address and email"
        description="Changes are saved to the customer's contact in Odoo."
        size="max-w-xl"
        footer={
          <>
            <Button variant="outline" type="button" onClick={() => setIsEditPartnerOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" form="edit-partner-form" disabled={isSavingPartner}>
              {isSavingPartner ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
              {isSavingPartner ? "Saving…" : "Save changes"}
            </Button>
          </>
        }
      >
        <form id="edit-partner-form" onSubmit={handleSavePartner} className="px-6 py-5 space-y-4 min-h-0 overflow-y-auto scroll-quiet">
          <Field label="Customer name">
            <Input
              type="text"
              required
              value={partnerFormData.name}
              onChange={(e) => setPartnerFormData({ ...partnerFormData, name: e.target.value })}
              className={fieldCls}
            />
          </Field>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Field label="Email">
              <Input
                type="email"
                placeholder="accounts@customer.ae"
                value={partnerFormData.email}
                onChange={(e) => setPartnerFormData({ ...partnerFormData, email: e.target.value })}
                className={fieldCls}
              />
            </Field>
            <Field label="Phone">
              <Input
                type="tel"
                placeholder="+971 4 599 0000"
                value={partnerFormData.phone}
                onChange={(e) => setPartnerFormData({ ...partnerFormData, phone: e.target.value })}
                className={fieldCls}
              />
            </Field>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Field label="Street">
              <Input
                type="text"
                placeholder="Port Saeed, Deira"
                value={partnerFormData.street}
                onChange={(e) => setPartnerFormData({ ...partnerFormData, street: e.target.value })}
                className={fieldCls}
              />
            </Field>
            <Field label="Street line 2">
              <Input
                type="text"
                placeholder="Near Clock Tower"
                value={partnerFormData.street2}
                onChange={(e) => setPartnerFormData({ ...partnerFormData, street2: e.target.value })}
                className={fieldCls}
              />
            </Field>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Field label="City">
              <Input
                type="text"
                placeholder="Dubai"
                value={partnerFormData.city}
                onChange={(e) => setPartnerFormData({ ...partnerFormData, city: e.target.value })}
                className={fieldCls}
              />
            </Field>
            <Field label="Postal code">
              <Input
                type="text"
                value={partnerFormData.zip}
                onChange={(e) => setPartnerFormData({ ...partnerFormData, zip: e.target.value })}
                className={fieldCls}
              />
            </Field>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Field label="Emirate / state">
              <Select
                value={partnerFormData.state_id ? String(partnerFormData.state_id) : ""}
                disabled={!locations || locations.states.length === 0}
                onValueChange={(v) =>
                  setPartnerFormData({
                    ...partnerFormData,
                    state_id: v && v !== NONE ? Number(v) : null,
                  })
                }
              >
                <SelectTrigger aria-label="Emirate / state" className={selectTriggerCls}>
                  <SelectValue
                    placeholder={locations && locations.states.length > 0 ? "Select…" : "Couldn't load states from Odoo"}
                  />
                </SelectTrigger>
                <SelectContent className="max-h-72">
                  <SelectItem value={NONE} className="text-[13px] text-slate-500">
                    Not set
                  </SelectItem>
                  {locations?.states.map((s) => (
                    <SelectItem key={s.id} value={String(s.id)} className="text-[13px]">
                      {s.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            <Field label="Country">
              <Select
                value={partnerFormData.country_id ? String(partnerFormData.country_id) : ""}
                disabled={!locations || locations.countries.length === 0}
                onValueChange={(v) =>
                  setPartnerFormData({
                    ...partnerFormData,
                    country_id: v && v !== NONE ? Number(v) : null,
                  })
                }
              >
                <SelectTrigger aria-label="Country" className={selectTriggerCls}>
                  <SelectValue
                    placeholder={locations && locations.countries.length > 0 ? "Select…" : "Couldn't load countries from Odoo"}
                  />
                </SelectTrigger>
                <SelectContent className="max-h-72">
                  <SelectItem value={NONE} className="text-[13px] text-slate-500">
                    Not set
                  </SelectItem>
                  {locations?.countries.map((c) => (
                    <SelectItem key={c.id} value={String(c.id)} className="text-[13px]">
                      {c.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
          </div>
        </form>
      </Dialog>

      {/* MODAL 2: Assign / Link Customer */}
      <Dialog
        open={isLinkPartnerOpen}
        onClose={() => setIsLinkPartnerOpen(false)}
        icon={<UserPlus className="w-[18px] h-[18px]" />}
        title="Assign a customer"
        description="Link an Odoo customer to this price list. Their address and email come with them."
        size="max-w-lg"
        footer={
          <Button variant="outline" type="button" onClick={() => setIsLinkPartnerOpen(false)}>
            Close
          </Button>
        }
      >
        <div className="px-6 pt-4 pb-2">
          <SearchInput
            value={customerSearchTerm}
            onChange={setCustomerSearchTerm}
            placeholder="Search customer name, email or city"
            autoFocus
          />
        </div>
        <ul className="px-3 pb-3 max-h-80 min-h-0 overflow-y-auto scroll-quiet">
          {isLoadingCustomers ? (
            <li className="flex items-center justify-center gap-2 py-10 text-[13px] text-slate-500">
              <Loader2 className="w-4 h-4 animate-spin text-teal-600" />
              Loading customers from Odoo…
            </li>
          ) : filteredCustomerOptions.length === 0 ? (
            <li className="py-10 text-center text-[13px] text-slate-500">No customers match your search.</li>
          ) : (
            filteredCustomerOptions.map((cust) => (
              <li key={cust.id}>
                <Button
                  type="button"
                  variant="ghost"
                  disabled={isLinkingPartner}
                  onClick={() => handleLinkCustomer(cust)}
                  className="group h-auto w-full text-left px-3 py-2.5 rounded-lg flex items-center justify-between gap-3 font-normal whitespace-normal hover:bg-teal-50 active:translate-y-0"
                >
                  <span className="min-w-0">
                    <span className="block text-[13px] font-medium text-slate-900 truncate">{cust.name}</span>
                    <span className="block text-[12px] text-slate-500 truncate">
                      {[cust.email, cust.city].filter(Boolean).join(" · ") || "No email or city on file"}
                    </span>
                  </span>
                  <span className="text-[12.5px] font-medium text-teal-700 opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100 transition shrink-0">
                    Link
                  </span>
                </Button>
              </li>
            ))
          )}
        </ul>
      </Dialog>

      {/* MODAL 3: Add Price Rule */}
      <Dialog
        open={isAddRuleOpen}
        onClose={() => setIsAddRuleOpen(false)}
        icon={<Plus className="w-[18px] h-[18px]" />}
        title="Add price rule"
        description={pricelistDetail?.name}
        size="max-w-lg"
        footer={
          <>
            <Button variant="outline" type="button" onClick={() => setIsAddRuleOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" form="add-rule-form" disabled={isSubmittingRule}>
              {isSubmittingRule ? <Loader2 className="w-4 h-4 animate-spin" /> : <Plus className="w-4 h-4" />}
              {isSubmittingRule ? "Adding…" : "Add rule"}
            </Button>
          </>
        }
      >
        <form id="add-rule-form" onSubmit={handleAddRule} className="px-6 py-5 space-y-4 min-h-0 overflow-y-auto scroll-quiet">
          <Field label="Product" required hint="Picking a product fills in its standard price.">
            <div className="space-y-2">
              {selectedProduct && (
                <div className="flex items-center justify-between gap-3 p-2.5 rounded-lg bg-teal-50 border border-teal-200 text-teal-900">
                  <div className="flex items-center gap-2 min-w-0">
                    <Check className="w-4 h-4 text-teal-600 shrink-0" />
                    <div className="min-w-0">
                      <div className="text-[13px] font-semibold truncate">
                        {selectedProduct.default_code ? `[${selectedProduct.default_code}] ` : ""}
                        {selectedProduct.name}
                      </div>
                      <div className="text-[11.5px] text-teal-700">
                        Standard price: {formatAmount(selectedProduct.list_price)} AED
                        {selectedProduct.uom_name ? ` / ${selectedProduct.uom_name}` : ""}
                      </div>
                    </div>
                  </div>
                  <Button
                    type="button"
                    variant="link"
                    size="xs"
                    onClick={() => {
                      setSelectedProduct(null);
                      setNewRuleProductTmplId("");
                    }}
                    className="h-auto text-[12px] text-teal-700 hover:text-teal-900 underline px-1 py-0.5"
                  >
                    Change
                  </Button>
                </div>
              )}

              <SearchInput
                value={productSearchTerm}
                onChange={setProductSearchTerm}
                placeholder={`Search ${productOptions.length} products by name or code`}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    if (filteredProductOptions.length > 0) {
                      handleSelectProduct(filteredProductOptions[0]);
                    }
                  }
                }}
              />

              <div
                className="max-h-48 overflow-y-auto rounded-lg border border-slate-200 divide-y divide-slate-100 bg-white scroll-quiet"
                role="listbox"
                aria-label="Products"
              >
                {filteredProductOptions.length === 0 ? (
                  <div className="py-6 text-center text-[12.5px] text-slate-400">
                    No products match &ldquo;{productSearchTerm}&rdquo;
                  </div>
                ) : (
                  filteredProductOptions.map((p) => {
                    const isSelected =
                      selectedProduct?.id === p.id ||
                      (Boolean(newRuleProductTmplId) &&
                        (p.product_tmpl_id === newRuleProductTmplId || p.id === newRuleProductTmplId));
                    return (
                      <Button
                        key={p.id}
                        type="button"
                        variant="ghost"
                        role="option"
                        aria-selected={isSelected}
                        onClick={() => handleSelectProduct(p)}
                        className={cn(
                          listOptionCls,
                          "gap-3 text-[13px]",
                          isSelected ? "bg-teal-50 hover:bg-teal-50 text-teal-900 font-medium" : "hover:bg-slate-50 text-slate-800"
                        )}
                      >
                        <div className="min-w-0 flex items-center gap-2">
                          {isSelected && <Check className="w-3.5 h-3.5 text-teal-600 shrink-0" />}
                          <span className="truncate">
                            {p.default_code && (
                              <span className="font-mono text-xs text-slate-500 mr-1.5">[{p.default_code}]</span>
                            )}
                            {p.name}
                          </span>
                        </div>
                        <span className="text-xs text-slate-500 shrink-0 tabular">
                          {formatAmount(p.list_price)} AED
                        </span>
                      </Button>
                    );
                  })
                )}
              </div>
            </div>
          </Field>

          <div className="grid grid-cols-2 gap-3">
            <Field label="Price (AED)" required>
              <Input
                type="number"
                step="0.01"
                min="0"
                required
                placeholder="85.00"
                value={newRulePrice}
                onChange={(e) => setNewRulePrice(e.target.value)}
                className={fieldCls + " tabular"}
              />
            </Field>
            <Field label="Minimum quantity">
              <Input
                type="number"
                step="1"
                min="1"
                value={newRuleMinQty}
                onChange={(e) => {
                  const v = e.target.value.replace(/[^0-9]/g, "");
                  setNewRuleMinQty(v);
                }}
                className={fieldCls + " tabular"}
              />
            </Field>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <Field label="Starts" hint="Optional">
              <Input
                type="date"
                value={newRuleStartDate}
                onChange={(e) => setNewRuleStartDate(e.target.value)}
                className={fieldCls}
              />
            </Field>
            <Field label="Ends" hint="Optional">
              <Input
                type="date"
                value={newRuleEndDate}
                min={newRuleStartDate || undefined}
                onChange={(e) => setNewRuleEndDate(e.target.value)}
                className={fieldCls}
              />
            </Field>
          </div>
        </form>
      </Dialog>

      {/* MODAL 4: Create New Price List */}
      <Dialog
        open={isNewListOpen}
        onClose={() => setIsNewListOpen(false)}
        icon={<Tag className="w-[18px] h-[18px]" />}
        title="New price list"
        description="Created directly in Odoo."
        size="max-w-lg"
        footer={
          <>
            <Button variant="outline" type="button" onClick={() => setIsNewListOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" form="new-list-form" disabled={isCreatingList}>
              {isCreatingList ? <Loader2 className="w-4 h-4 animate-spin" /> : <Plus className="w-4 h-4" />}
              {isCreatingList ? "Creating…" : "Create price list"}
            </Button>
          </>
        }
      >
        <form id="new-list-form" onSubmit={handleCreatePricelist} className="px-6 py-5 space-y-4 min-h-0 overflow-y-auto scroll-quiet">
          <Field label="Name" required>
            <Input
              type="text"
              required
              autoFocus
              placeholder="Grand Millennium Hotel (AED)"
              value={newListName}
              onChange={(e) => setNewListName(e.target.value)}
              className={fieldCls}
            />
          </Field>

          <Field label="Currency" required>
            <Select
              value={newListCurrencyId || defaultCurrencyId ? String(newListCurrencyId || defaultCurrencyId) : ""}
              onValueChange={(v) => setNewListCurrencyId(Number(v))}
            >
              <SelectTrigger aria-label="Currency" className={selectTriggerCls}>
                <SelectValue placeholder="Select…" />
              </SelectTrigger>
              <SelectContent className="max-h-72">
                {currencyOptions.map((c) => (
                  <SelectItem key={c.id} value={String(c.id)} className="text-[13px]">
                    {c.name} ({c.symbol})
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>

          <Field label="Customer" hint="Optional. The price list is assigned to this customer in Odoo.">
            <div className="space-y-2">
              <SearchInput
                value={newListCustomerSearch}
                onChange={setNewListCustomerSearch}
                placeholder="Search customers by name, email or city"
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    if (filteredNewListCustomerOptions.length > 0) {
                      setNewListPartnerId(filteredNewListCustomerOptions[0].id);
                    }
                  }
                }}
              />
              <div
                className="max-h-40 overflow-y-auto rounded-lg border border-slate-200 divide-y divide-slate-100 bg-white scroll-quiet"
                role="listbox"
                aria-label="Customers"
              >
                <Button
                  type="button"
                  variant="ghost"
                  role="option"
                  aria-selected={!newListPartnerId}
                  onClick={() => setNewListPartnerId("")}
                  className={cn(
                    listOptionCls,
                    "text-[12.5px]",
                    !newListPartnerId ? "bg-teal-50 hover:bg-teal-50 text-teal-900 font-medium" : "hover:bg-slate-50 text-slate-600"
                  )}
                >
                  <span>No customer for now</span>
                  {!newListPartnerId && <Check className="w-3.5 h-3.5 text-teal-600 shrink-0" />}
                </Button>
                {filteredNewListCustomerOptions.map((c) => {
                  const isSelected = newListPartnerId === c.id;
                  return (
                    <Button
                      key={c.id}
                      type="button"
                      variant="ghost"
                      role="option"
                      aria-selected={isSelected}
                      onClick={() => setNewListPartnerId(c.id)}
                      className={cn(
                        listOptionCls,
                        "gap-2 text-[12.5px]",
                        isSelected ? "bg-teal-50 hover:bg-teal-50 text-teal-900 font-medium" : "hover:bg-slate-50 text-slate-800"
                      )}
                    >
                      <span className="truncate">
                        <span className="font-medium">{c.name}</span>
                        {(c.email || c.city) && (
                          <span className="text-slate-400 ml-1.5">
                            {[c.email, c.city].filter(Boolean).join(" · ")}
                          </span>
                        )}
                      </span>
                      {isSelected && <Check className="w-3.5 h-3.5 text-teal-600 shrink-0" />}
                    </Button>
                  );
                })}
              </div>
            </div>
          </Field>
        </form>
      </Dialog>

      {/* MODAL 5: Rename Price List */}
      <Dialog
        open={isRenameOpen}
        onClose={() => setIsRenameOpen(false)}
        icon={<Edit2 className="w-[18px] h-[18px]" />}
        title="Rename price list"
        size="max-w-md"
        footer={
          <>
            <Button variant="outline" type="button" onClick={() => setIsRenameOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" form="rename-list-form">
              Save
            </Button>
          </>
        }
      >
        <form id="rename-list-form" onSubmit={handleRenamePricelist} className="px-6 py-5">
          <Field label="Name">
            <Input
              type="text"
              required
              autoFocus
              value={renameValue}
              onChange={(e) => setRenameValue(e.target.value)}
              className={fieldCls}
            />
          </Field>
        </form>
      </Dialog>

      {/* MODAL 6: Delete Rule Confirmation */}
      <Dialog
        open={Boolean(deleteItemTarget)}
        onClose={() => !isDeletingItem && setDeleteItemTarget(null)}
        icon={<Trash2 className="w-[18px] h-[18px] text-rose-600" />}
        title="Delete this price rule?"
        size="max-w-md"
        footer={
          <>
            <Button variant="outline"
              type="button"
              disabled={isDeletingItem}
              onClick={() => setDeleteItemTarget(null)}
            >
              Keep rule
            </Button>
            <Button variant="destructive" type="button" disabled={isDeletingItem} onClick={handleDeleteItem}>
              {isDeletingItem ? <Loader2 className="w-4 h-4 animate-spin" /> : <Trash2 className="w-4 h-4" />}
              {isDeletingItem ? "Deleting…" : "Delete rule"}
            </Button>
          </>
        }
      >
        <p className="px-6 py-5 text-[13.5px] leading-relaxed text-slate-600">
          The custom price for{" "}
          <strong className="font-medium text-slate-900">{deleteItemTarget?.product_name || "this product"}</strong>
          {deleteItemTarget ? (
            <>
              {" "}
              (<span className="tabular">{formatAmount(deleteItemTarget.fixed_price)}</span> AED)
            </>
          ) : null}{" "}
          will be removed from <strong className="font-medium text-slate-900">{pricelistDetail?.name}</strong>. The
          customer falls back to the standard price.
        </p>
      </Dialog>

      {/* MODAL 7: Delete Price List Confirmation */}
      <Dialog
        open={Boolean(deleteListTarget)}
        onClose={() => !isDeletingList && setDeleteListTarget(null)}
        icon={<AlertTriangle className="w-[18px] h-[18px] text-rose-600" />}
        title="Delete this price list?"
        description="This can't be undone."
        size="max-w-md"
        footer={
          <>
            <Button variant="outline"
              type="button"
              disabled={isDeletingList}
              onClick={() => setDeleteListTarget(null)}
            >
              Cancel
            </Button>
            <Button variant="destructive" type="button" disabled={isDeletingList} onClick={handleDeletePricelist}>
              {isDeletingList ? <Loader2 className="w-4 h-4 animate-spin" /> : <Trash2 className="w-4 h-4" />}
              {isDeletingList ? "Deleting…" : "Delete price list"}
            </Button>
          </>
        }
      >
        <div className="px-6 py-5 space-y-3 text-[13.5px] leading-relaxed text-slate-600">
          <p>
            <strong className="font-medium text-slate-900">{deleteListTarget?.name}</strong>{" "}
            <span className="font-mono text-[12px] text-slate-400">#{deleteListTarget?.id}</span> will be deleted from
            Odoo, along with:
          </p>
          <ul className="space-y-1.5 rounded-lg bg-rose-50/70 ring-1 ring-inset ring-rose-600/10 px-3.5 py-3 text-rose-900">
            <li className="flex gap-2">
              <span className="mt-[7px] w-1 h-1 rounded-full bg-rose-500 shrink-0" />
              all of its pricing rules
            </li>
            <li className="flex gap-2">
              <span className="mt-[7px] w-1 h-1 rounded-full bg-rose-500 shrink-0" />
              its assignment to any linked customers
            </li>
          </ul>
        </div>
      </Dialog>

      {/* MODAL 8: Assign Existing Price List to Company */}
      <Dialog
        open={isAssignPricelistOpen}
        onClose={() => !isAssigningPricelist && setIsAssignPricelistOpen(false)}
        icon={<Users className="w-[18px] h-[18px] text-teal-700" />}
        title={`Assign price list to ${selectedCompany?.partner_name || "customer"}`}
        description="Select an existing price list to share with this customer. Both companies will share the same custom rates."
        size="max-w-xl"
        footer={
          <>
            <Button variant="outline"
              type="button"
              disabled={isAssigningPricelist}
              onClick={() => setIsAssignPricelistOpen(false)}
            >
              Cancel
            </Button>
            <Button
              type="button"
              disabled={isAssigningPricelist || !selectedPricelistToAssign}
              onClick={handleAssignPricelist}
            >
              {isAssigningPricelist ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Check className="w-4 h-4" />
              )}
              {isAssigningPricelist ? "Assigning…" : "Assign price list"}
            </Button>
          </>
        }
      >
        <div className="px-6 py-5 space-y-4 min-h-0 overflow-y-auto scroll-quiet">
          <SearchInput
            value={assignSearch}
            onChange={setAssignSearch}
            placeholder="Search price lists by name or customer…"
            autoFocus
          />

          <div className="max-h-80 overflow-y-auto border border-slate-200 rounded-lg divide-y divide-slate-100">
            {pricelists
              .filter((pl) => {
                if (!assignSearch.trim()) return true;
                const term = assignSearch.toLowerCase();
                return (
                  pl.name.toLowerCase().includes(term) ||
                  (pl.partner_name && pl.partner_name.toLowerCase().includes(term))
                );
              })
              .map((pl) => {
                const isSelected = selectedPricelistToAssign === pl.id;
                return (
                  <Button
                    key={pl.id}
                    type="button"
                    variant="ghost"
                    aria-pressed={isSelected}
                    onClick={() => setSelectedPricelistToAssign(pl.id)}
                    className={cn(
                      "h-auto w-full text-left p-3 flex items-start justify-between gap-3 rounded-none font-normal whitespace-normal active:translate-y-0",
                      isSelected ? "bg-teal-50/80 hover:bg-teal-50/80 border-l-4 border-l-teal-600" : "hover:bg-slate-50"
                    )}
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="text-[13.5px] font-medium text-slate-900 truncate">
                          {pl.name}
                        </span>
                        <span className="font-mono text-[11px] text-slate-400">#{pl.id}</span>
                      </div>
                      <div className="mt-0.5 text-[12px] text-slate-500 flex items-center gap-2">
                        <span>{pl.items_count} pricing rules</span>
                        {pl.partner_name && (
                          <>
                            <span>·</span>
                            <span className="truncate">Currently: {pl.partner_name}</span>
                          </>
                        )}
                      </div>
                    </div>
                    {isSelected && (
                      <span className="w-5 h-5 rounded-full bg-teal-600 text-white flex items-center justify-center shrink-0 mt-0.5">
                        <Check className="w-3 h-3" />
                      </span>
                    )}
                  </Button>
                );
              })}
          </div>
        </div>
      </Dialog>
    </div>
  );
}

const fieldCls =
  "h-9 w-full text-[13px] md:text-[13px] px-3 py-2 rounded-lg bg-white border-slate-200 text-slate-900 placeholder:text-slate-400 disabled:opacity-100 disabled:bg-slate-50 disabled:text-slate-400";
const selectTriggerCls =
  "h-9 w-full text-[13px] rounded-lg bg-white border-slate-200 text-slate-900 data-[placeholder]:text-slate-400 disabled:bg-slate-50";
/** Row in a hand-built listbox (products, customers): full-width, left-aligned ghost button. */
const listOptionCls =
  "h-auto w-full justify-between px-3 py-2 rounded-none text-left font-normal whitespace-normal active:translate-y-0";
/** Radix Select items can't use "" as a value; this stands in for "not set". */
const NONE = "__none";

function Field({
  label,
  required,
  hint,
  children,
}: {
  label: string;
  required?: boolean;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="block">
      <Label asChild className="mb-1.5 gap-0 text-[12.5px] font-medium text-slate-700">
        <span>
          {label}
          {required && <span className="ml-0.5 text-rose-500">*</span>}
        </span>
      </Label>
      {children}
      {hint && <span className="block mt-1 text-[12px] text-slate-500">{hint}</span>}
    </div>
  );
}

function SearchInput({
  value,
  onChange,
  placeholder,
  autoFocus,
  onKeyDown,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder: string;
  autoFocus?: boolean;
  onKeyDown?: (e: React.KeyboardEvent<HTMLInputElement>) => void;
}) {
  return (
    <div className="relative">
      <Search className="w-4 h-4 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
      <Input
        type="search"
        value={value}
        autoFocus={autoFocus}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={onKeyDown}
        placeholder={placeholder}
        aria-label={placeholder}
        className="h-9 w-full text-[13px] md:text-[13px] pl-8 pr-3 py-2 rounded-lg bg-slate-50 border-slate-200 placeholder:text-slate-400 focus-visible:bg-white"
      />
    </div>
  );
}

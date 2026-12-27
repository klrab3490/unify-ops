"use client";

import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { activateSource, fetchSources } from "@/lib/api";
import { DataSource, SourcesListing } from "@/types/data-sources";

interface DataSourcesState {
  sources: DataSource[];
  activeId: string | null;
  active: DataSource | null;
  loaded: boolean;
  error: string | null;
  apply: (listing: SourcesListing) => void;
  reload: () => Promise<void>;
  activate: (id: string) => Promise<void>;
  dialogOpen: boolean;
  openDialog: (focusId?: string | null) => void;
  closeDialog: () => void;
  dialogFocusId: string | null;
}

const Ctx = createContext<DataSourcesState | null>(null);

/** The user's data sources, shared by the navbar, the Summary page and the Data sources dialog. */
export function DataSourcesProvider({ children }: { children: React.ReactNode }) {
  const [listing, setListing] = useState<SourcesListing>({ active_id: null, sources: [] });
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [dialogFocusId, setDialogFocusId] = useState<string | null>(null);

  const apply = useCallback((l: SourcesListing) => {
    setListing(l);
    setError(null);
    setLoaded(true);
  }, []);

  const reload = useCallback(async () => {
    try {
      apply(await fetchSources());
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setLoaded(true);
    }
  }, [apply]);

  useEffect(() => {
    let ignore = false;
    fetchSources()
      .then((l) => !ignore && apply(l))
      .catch((err: unknown) => {
        if (ignore) return;
        setError(err instanceof Error ? err.message : String(err));
        setLoaded(true);
      });
    return () => {
      ignore = true;
    };
  }, [apply]);

  const activate = useCallback(async (id: string) => apply(await activateSource(id)), [apply]);

  const value = useMemo<DataSourcesState>(
    () => ({
      sources: listing.sources,
      activeId: listing.active_id,
      active: listing.sources.find((s) => s.id === listing.active_id) ?? null,
      loaded,
      error,
      apply,
      reload,
      activate,
      dialogOpen,
      dialogFocusId,
      openDialog: (focusId) => {
        setDialogFocusId(focusId ?? null);
        setDialogOpen(true);
      },
      closeDialog: () => setDialogOpen(false),
    }),
    [listing, loaded, error, apply, reload, activate, dialogOpen, dialogFocusId]
  );

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useDataSources(): DataSourcesState {
  const v = useContext(Ctx);
  if (!v) throw new Error("useDataSources must be used inside DataSourcesProvider");
  return v;
}

"use client";

import { useEffect, useState } from "react";

type Health = { status: string; version: string };
type Connection = { id: string; label: string; transport: string };

type State =
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "ready"; health: Health; connections: Connection[] };

async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url, { cache: "no-store" });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
  return body as T;
}

export function ConnectionStatus() {
  const [state, setState] = useState<State>({ kind: "loading" });

  useEffect(() => {
    let cancelled = false;
    Promise.all([getJson<Health>("/api/health"), getJson<{ connections: Connection[] }>("/api/connections")])
      .then(([health, { connections }]) => {
        if (!cancelled) setState({ kind: "ready", health, connections });
      })
      .catch((err: unknown) => {
        if (!cancelled) setState({ kind: "error", message: err instanceof Error ? err.message : String(err) });
      });
    return () => {
      cancelled = true;
    };
  }, []);

  if (state.kind === "loading") return <p className="text-zinc-500">Connecting to the Unify Ops server…</p>;
  if (state.kind === "error") return <p className="text-red-600">Server unavailable: {state.message}</p>;

  return (
    <div className="space-y-4">
      <p className="text-sm text-zinc-600">
        Server <span className="font-medium text-emerald-700">{state.health.status}</span> · v{state.health.version}
      </p>
      {state.connections.length === 0 ? (
        <p className="text-zinc-500">No connections yet. Odoo and Zoho will appear here once their MCP servers are configured.</p>
      ) : (
        <ul className="divide-y divide-zinc-200 rounded-lg border border-zinc-200 bg-white">
          {state.connections.map((c) => (
            <li key={c.id} className="flex items-center justify-between px-4 py-3">
              <span className="font-medium">{c.label}</span>
              <span className="text-xs uppercase text-zinc-500">{c.transport}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

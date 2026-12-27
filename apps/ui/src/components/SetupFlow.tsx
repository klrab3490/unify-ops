"use client";

import React, { useState } from "react";
import { ArrowRight, Check, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { KINDS, KIND_ORDER, SourceForm } from "@/components/DataSourcesDialog";
import { SourceLogo, SourceLogoTile } from "@/components/SourceLogo";
import { useDataSources } from "@/lib/data-sources";
import { SourceKind } from "@/types/data-sources";

type StepState = { kind: SourceKind; status: "todo" | "connected" | "skipped"; sourceId?: string; detail?: string };

/**
 * First-run setup. Shown instead of the dashboard while no data source exists:
 * the user picks the software they use, connects each one in turn (every step is
 * tested before it's saved, and can be skipped), then picks the source pages read.
 */
export function SetupGate({ children }: { children: React.ReactNode }) {
  const { loaded, sources } = useDataSources();
  // Decided once on first load, so connecting the first source doesn't end the flow early.
  const [needed, setNeeded] = useState<boolean | null>(null);
  if (loaded && needed === null) setNeeded(sources.length === 0);

  if (!loaded || needed === null) {
    return (
      <div className="min-h-dvh flex items-center justify-center text-slate-400">
        <Loader2 className="w-5 h-5 animate-spin" />
      </div>
    );
  }
  return needed ? <SetupFlow onFinish={() => setNeeded(false)} /> : <>{children}</>;
}

function SetupFlow({ onFinish }: { onFinish: () => void }) {
  const { apply, activate, activeId, sources } = useDataSources();
  const [picked, setPicked] = useState<SourceKind[]>(["odoo"]);
  const [steps, setSteps] = useState<StepState[] | null>(null);
  const [current, setCurrent] = useState(0);
  const [finishing, setFinishing] = useState(false);

  const connected = steps?.filter((s) => s.status === "connected") ?? [];
  const onDone = steps !== null && current >= steps.length;

  const advance = (patch: Partial<StepState>) => {
    setSteps((prev) => prev && prev.map((s, i) => (i === current ? { ...s, ...patch } : s)));
    setCurrent((c) => c + 1);
  };

  const finish = async (useId: string | null) => {
    setFinishing(true);
    try {
      if (useId && useId !== activeId) await activate(useId);
    } finally {
      onFinish();
    }
  };

  return (
    <div className="min-h-dvh bg-[var(--background)]">
      <div className="mx-auto max-w-5xl px-4 sm:px-6 py-10 sm:py-16">
        <div className="flex items-center gap-3">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/logo.svg" alt="" className="h-9 w-9 rounded-lg" />
          <div>
            <h1 className="text-[22px] font-semibold tracking-tight text-slate-900">Set up Unify Ops</h1>
            <p className="text-[13.5px] text-slate-500">Connect the software your numbers live in. You can add more later.</p>
          </div>
        </div>

        <div className="mt-8 grid grid-cols-1 md:grid-cols-[230px_minmax(0,1fr)] gap-6">
          {/* Steps */}
          <ol className="space-y-1" aria-label="Setup steps">
            <StepRow n={1} label="Choose your software" state={steps ? "done" : "current"} />
            {(steps ?? picked.map((kind) => ({ kind, status: "todo" as const }))).map((s, i) => (
              <StepRow
                key={s.kind}
                n={i + 2}
                label={`Connect ${KINDS[s.kind].name}`}
                kind={s.kind}
                state={
                  !steps ? "upcoming" : s.status === "connected" ? "done" : s.status === "skipped" ? "skipped" : i === current ? "current" : "upcoming"
                }
                note={s.status === "connected" ? s.detail : s.status === "skipped" ? "Skipped" : undefined}
              />
            ))}
            <StepRow n={(steps?.length ?? picked.length) + 2} label="Finish" state={onDone ? "current" : "upcoming"} />
          </ol>

          {/* Current step */}
          <Card className="block gap-0 py-0 bg-white rounded-2xl border-0 ring-1 ring-slate-200/80 shadow-[0_1px_2px_rgb(15_23_42/0.04)] min-h-[420px]">
            {!steps && (
              <div className="p-6">
                <h2 className="text-[15px] font-semibold text-slate-900">Which software do you use?</h2>
                <p className="mt-0.5 text-[13px] text-slate-500">Pick everything Unify Ops should read from. You&apos;ll connect them one at a time.</p>
                <ToggleGroup
                  type="multiple"
                  spacing={2.5}
                  value={picked}
                  onValueChange={(v) => setPicked(KIND_ORDER.filter((k) => v.includes(k)))}
                  aria-label="Software to connect"
                  className="mt-5 w-full grid grid-cols-1 sm:grid-cols-2 gap-2.5"
                >
                  {KIND_ORDER.map((k) => {
                    const on = picked.includes(k);
                    return (
                      <ToggleGroupItem
                        key={k}
                        value={k}
                        className={`h-auto w-full justify-start items-start whitespace-normal text-left p-3.5 rounded-xl ring-1 transition gap-3 hover:bg-transparent data-[state=on]:bg-teal-50/40 ${
                          on ? "ring-2 ring-teal-600" : "ring-slate-200 hover:ring-slate-300"
                        }`}
                      >
                        <SourceLogoTile kind={k} />
                        <span className="min-w-0 flex-1">
                          <span className="flex items-center justify-between gap-2">
                            <span className="text-[13px] font-semibold text-slate-900">{KINDS[k].name}</span>
                            <span
                              className={`w-4 h-4 rounded flex items-center justify-center ring-1 ${
                                on ? "bg-teal-600 ring-teal-600 text-white" : "ring-slate-300"
                              }`}
                              aria-hidden
                            >
                              {on && <Check className="w-3 h-3" />}
                            </span>
                          </span>
                          <span className="mt-0.5 block text-[12px] font-normal text-slate-500 leading-snug">{KINDS[k].blurb}</span>
                        </span>
                      </ToggleGroupItem>
                    );
                  })}
                </ToggleGroup>
                <div className="mt-6 flex items-center justify-between gap-3">
                  <Button variant="ghost" size="sm" onClick={onFinish}>
                    Skip setup for now
                  </Button>
                  <Button
                    disabled={picked.length === 0}
                    onClick={() => {
                      setSteps(picked.map((kind) => ({ kind, status: "todo" })));
                      setCurrent(0);
                    }}
                  >
                    Continue
                    <ArrowRight className="w-3.5 h-3.5" />
                  </Button>
                </div>
              </div>
            )}

            {steps && !onDone && (
              <div>
                <SourceForm
                  key={steps[current]!.kind}
                  kind={steps[current]!.kind}
                  onSaved={(listing, id) => {
                    apply(listing);
                    const saved = listing.sources.find((s) => s.id === id);
                    advance({ status: "connected", sourceId: id, detail: saved?.label });
                  }}
                />
                <div className="px-5 pb-5 -mt-1 flex justify-between gap-2">
                  <Button variant="ghost" size="sm" onClick={() => (current === 0 ? setSteps(null) : setCurrent((c) => c - 1))}>
                    Back
                  </Button>
                  <Button variant="ghost" size="sm" onClick={() => advance({ status: "skipped" })}>
                    Skip {KINDS[steps[current]!.kind].name}
                  </Button>
                </div>
              </div>
            )}

            {onDone && (
              <div className="p-6">
                {connected.length === 0 ? (
                  <>
                    <h2 className="text-[15px] font-semibold text-slate-900">Nothing connected yet</h2>
                    <p className="mt-0.5 text-[13px] text-slate-500">
                      You skipped every step. You can connect a source any time from Data sources in the top bar.
                    </p>
                  </>
                ) : (
                  <>
                    <h2 className="text-[15px] font-semibold text-slate-900">
                      {connected.length === 1 ? "Connected" : `${connected.length} sources connected`}
                    </h2>
                    <p className="mt-0.5 text-[13px] text-slate-500">
                      {connected.length === 1 ? "Your pages will read from this source." : "Choose the source your pages read from. You can switch any time."}
                    </p>
                    <ul className="mt-5 space-y-2">
                      {connected.map((st) => {
                        const src = sources.find((x) => x.id === st.sourceId);
                        if (!src) return null;
                        const inUse = src.id === activeId;
                        return (
                          <li key={src.id}>
                            <Button
                              variant="ghost"
                              onClick={() => activate(src.id)}
                              aria-pressed={inUse}
                              className={`h-auto w-full justify-start whitespace-normal text-left font-normal p-3.5 rounded-xl ring-1 transition gap-3 hover:bg-transparent ${
                                inUse ? "ring-2 ring-teal-600 bg-teal-50/40 hover:bg-teal-50/40" : "ring-slate-200 hover:ring-slate-300"
                              }`}
                            >
                              <SourceLogoTile kind={src.kind} />
                              <span className="min-w-0 flex-1">
                                <span className="block text-[13px] font-semibold text-slate-900 truncate">{src.label}</span>
                                <span className="block text-[12px] text-slate-500">
                                  {src.capabilities?.summary ? "Feeds the Summary page" : KINDS[src.kind].name}
                                </span>
                              </span>
                              {inUse && <span className="text-[12px] font-medium text-teal-700">In use</span>}
                            </Button>
                          </li>
                        );
                      })}
                    </ul>
                  </>
                )}
                <div className="mt-6 flex items-center justify-between gap-3">
                  <Button variant="ghost" size="sm" onClick={() => setCurrent((c) => c - 1)}>
                    Back
                  </Button>
                  <Button disabled={finishing} onClick={() => finish(activeId)}>
                    {finishing && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                    Open Unify Ops
                    <ArrowRight className="w-3.5 h-3.5" />
                  </Button>
                </div>
              </div>
            )}
          </Card>
        </div>
      </div>
    </div>
  );
}

function StepRow({
  n,
  label,
  state,
  kind,
  note,
}: {
  n: number;
  label: string;
  state: "done" | "current" | "upcoming" | "skipped";
  kind?: SourceKind;
  note?: string;
}) {
  return (
    <li
      aria-current={state === "current" ? "step" : undefined}
      className={`flex items-start gap-3 px-3 py-2.5 rounded-lg ${state === "current" ? "bg-white ring-1 ring-slate-200" : ""}`}
    >
      <span
        className={`mt-px w-5 h-5 rounded-full text-[11px] font-semibold flex items-center justify-center shrink-0 ${
          state === "done"
            ? "bg-teal-600 text-white"
            : state === "current"
            ? "bg-slate-900 text-white"
            : "bg-slate-200/70 text-slate-500"
        }`}
      >
        {state === "done" ? <Check className="w-3 h-3" /> : n}
      </span>
      <span className="min-w-0">
        <span
          className={`flex items-center gap-1.5 text-[13px] ${
            state === "upcoming" || state === "skipped" ? "text-slate-500" : "text-slate-900 font-medium"
          }`}
        >
          {kind && <SourceLogo kind={kind} className="w-3.5 h-3.5" />}
          {label}
        </span>
        {note && <span className="block text-[11.5px] text-slate-500 truncate">{note}</span>}
      </span>
    </li>
  );
}

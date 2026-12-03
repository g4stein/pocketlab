"use client";

import { ArrowRight, ChevronDown } from "lucide-react";
import { useMemo, useState } from "react";

import { DualPhoneRig } from "@/components/bench/DualPhoneRig";
import { useSystemStatus } from "@/components/status/StatusProvider";
import { SourceBadge } from "@/components/ui";
import type { BenchCase, BenchRun } from "@/lib/bench-model";
import { useCases } from "@/lib/client/use-cases";
import { formatToken, networkLabel, platformLabel, timecode, viewportLabel } from "@/lib/format";
import { CALIBRATION_PREVIEW } from "@/lib/preview-fixture";

import { Guardrails } from "./Guardrails";
import { Ledger } from "./Ledger";
import { SybilGate } from "./SybilGate";

function verdict(run: BenchRun | null) {
  if (!run) return "awaiting";
  if (run.verdict === "pass") return `passed @ ${timecode(run.passAtSec ?? run.durationSec)}`;
  if (run.verdict === "fail" || run.verdict === "blocked") return `${run.verdict} @ ${run.failure ? timecode(run.failure.atSec) : "—"}`;
  return "in review";
}

function CaseSwitcher({ cases, selected, onSelect, loading, error }: { cases: BenchCase[]; selected: BenchCase; onSelect: (id: string) => void; loading: boolean; error: string | null }) {
  const live = cases.filter((c) => c.source === "store");
  return (
    <div className="grid gap-3">
      <label className="grid gap-2">
        <span className="label text-band-ink-2!">Case</span>
        <span className="relative block">
          <span aria-hidden className="band-select-face">
            <span className="min-w-0 leading-snug">{selected.title}</span>
            <ChevronDown size={16} className="shrink-0 text-band-ink-2" />
          </span>
          <select className="absolute inset-0 h-full w-full cursor-pointer opacity-0" aria-label="Case" value={selected.id} onChange={(e) => onSelect(e.target.value)}>
            <optgroup label="Calibration">
              <option value={CALIBRATION_PREVIEW.id}>{CALIBRATION_PREVIEW.title}</option>
            </optgroup>
            <optgroup label={loading ? "Live cases · loading…" : `Live cases · ${live.length}`}>
              {live.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.fundedOnchain ? "[MAINNET] " : "[UNFUNDED] "}
                  {c.title}
                </option>
              ))}
            </optgroup>
          </select>
        </span>
      </label>
      <div className="flex flex-wrap items-center gap-2">
        <SourceBadge source={selected.source} fundedOnchain={selected.fundedOnchain} />
        {error && <span className="text-[13px] text-b-fail">Cases API: {error}</span>}
      </div>
    </div>
  );
}

export function BenchStory() {
  const { cases: live, loading, error, readAt, refresh } = useCases();
  const { status } = useSystemStatus();
  // Open on real mainnet data: the latest funded case with a submitted run, else any funded case.
  // The calibration sample stays one click away in the case switcher.
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const cases = useMemo(() => [CALIBRATION_PREVIEW, ...live], [live]);
  const funded = live.filter((c) => c.source === "store" && c.fundedOnchain);
  const defaultLive = funded.find((c) => c.before?.verdict) ?? funded[0];
  const selected = cases.find((c) => c.id === selectedId) ?? defaultLive ?? CALIBRATION_PREVIEW;
  const mode = selected.source === "preview" ? "preview" : "live";

  return (
    <>
      <section className="band on-dark" id="bench" aria-labelledby="bench-title">
        <div className="wrap">
          <div className="band-head">
            <div>
              <p className="chapter-no">
                <span>LIVE</span>Synchronized diff bench
              </p>
              <h2 id="bench-title">
                Same phone, same tester. <span className="muted">Before and after the fix.</span>
              </h2>
            </div>
            <div>
              <p className="band-sub">
                Both recordings run from one master clock. Scrub either strip, jump straight to the failure frame, or slow both to half speed.
              </p>
              <CaseSwitcher cases={cases} selected={selected} onSelect={setSelectedId} loading={loading} error={error} />
            </div>
          </div>

          <dl className="mt-10 grid gap-x-8 gap-y-4 border-t border-band-line pt-5 text-[14px] sm:grid-cols-2 lg:grid-cols-[1.1fr_1.4fr_2.2fr_1fr_0.8fr]">
            {[
              ["Developer", selected.requesterName ?? "—"],
              ["Release URL", selected.releaseUrl],
              ["Task", selected.task],
              ["Target device", `${platformLabel(selected.device.platform)} · ${viewportLabel(selected.device.viewport)} · ${networkLabel(selected.device.network)}`],
              ["Reward", formatToken(selected.rewardUsdt)],
            ].map(([k, v]) => (
              <div key={k} className="min-w-0">
                <dt className="label text-band-ink-2!">{k}</dt>
                <dd className={`mt-1 text-band-ink ${k === "Release URL" ? "truncate font-mono text-[13px]" : ""}`} title={v}>
                  {v}
                </dd>
              </div>
            ))}
          </dl>
          <p className="mt-4 flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-[13px] tracking-[0.02em] text-band-ink-2 uppercase">
            <span>
              {selected.before?.label ?? "Run #01"} <span className="text-b-fail">{verdict(selected.before)}</span>
            </span>
            <ArrowRight size={14} aria-label="then" />
            <span>{selected.after ? "fix deployed" : "fix pending"}</span>
            <ArrowRight size={14} aria-label="then" />
            <span>
              {selected.after?.label ?? "Run #02"} <span className="text-b-accent">{verdict(selected.after)}</span>
            </span>
          </p>

          <div className="band-art">
            <DualPhoneRig key={`rig-${selected.id}`} benchCase={selected} />
          </div>

          <ul className="points">
            <li>
              <h3>One master clock</h3>
              <p>Real recordings follow it and re-seek when they drift more than 0.12 s, so both phones show the same moment.</p>
            </li>
            <li>
              <h3>Frame-accurate scrub</h3>
              <p>Drag either strip or use the arrow keys: 0.1 s per step, 1 s with Shift. The failure pin marks where the task broke.</p>
            </li>
            <li>
              <h3>Nothing pretends to be onchain</h3>
              <p>The calibration case is a scripted replay with no hashes. Only cases funded by a real mainnet tx get the verified badge.</p>
            </li>
          </ul>
        </div>
      </section>

      <section className="chapter" id="ledger">
        <div className="wrap chapter-grid">
          <header className="chapter-head">
            <p className="chapter-no">
              <span>01</span>Live settlement ledger
            </p>
            <h2>
              Every payment in the loop, <span className="muted">linked to its mainnet tx.</span>
            </h2>
            <p className="chapter-sub">The x402 commission, the buyer&apos;s private unlock, the tester payout in USD₮ or a local stablecoin through Textile FX, the retest, and the Altana revoke. A step without a tx says so.</p>
          </header>
          <div className="chapter-body">
            <Ledger benchCase={selected} readAt={readAt} refresh={refresh} />
          </div>
        </div>
      </section>

      <section className="chapter" id="gate">
        <div className="wrap chapter-grid">
          <header className="chapter-head">
            <p className="chapter-no">
              <span>02</span>Human-backed sybil gate
            </p>
            <h2>
              One person, <span className="muted">one first-attempt reward.</span>
            </h2>
            <p className="chapter-sub">Self Agent ID checks the human proof before PocketLab serves, pays or limits an agent. Tap a lane to see how the gate decides.</p>
          </header>
          <div className="chapter-body">
            <SybilGate key={`gate-${selected.id}`} mode={mode} sybilLimit={status?.sybilLimit ?? 5} />
          </div>
        </div>
      </section>

      <section className="chapter" id="guardrails">
        <div className="wrap chapter-grid">
          <header className="chapter-head">
            <p className="chapter-no">
              <span>03</span>Non-custodial guardrails
            </p>
            <h2>
              The agent spends inside limits <span className="muted">the chain enforces.</span>
            </h2>
            <p className="chapter-sub">An Altana session key with a daily USD₮ cap, a contract allowlist and an expiry. One revoke tx stops the agent, and the next payment fails.</p>
          </header>
          <div className="chapter-body">
            <Guardrails key={`alt-${selected.id}`} mode={mode} session={status?.altana ?? null} />
          </div>
        </div>
      </section>
    </>
  );
}

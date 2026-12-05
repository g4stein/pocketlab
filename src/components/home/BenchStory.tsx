"use client";

import { ArrowRight, ChevronDown, RefreshCw } from "lucide-react";
import { useState } from "react";

import { DualPhoneRig } from "@/components/bench/DualPhoneRig";
import { TONE_COLOR } from "@/components/bench/PhoneViewport";
import { useSystemStatus } from "@/components/status/StatusProvider";
import { SourceBadge } from "@/components/ui";
import type { BenchCase } from "@/lib/bench-model";
import { benchPlayback } from "@/lib/bench-playback";
import { benchStory } from "@/lib/bench-story";
import { useCases } from "@/lib/client/use-cases";
import { formatToken, networkLabel, platformLabel, viewportLabel } from "@/lib/format";
import { CALIBRATION_PREVIEW, PREVIEW_CASE_ID } from "@/lib/preview-fixture";

import { Guardrails } from "./Guardrails";
import { Ledger } from "./Ledger";
import { SybilGate } from "./SybilGate";

const SAMPLE_OPTION = "Sample comparison · scripted replay, not a paid job";

function CaseSwitcher({ live, selected, onSelect }: { live: BenchCase[]; selected: BenchCase; onSelect: (id: string) => void }) {
  return (
    <label className="grid gap-2">
      <span className="label text-band-ink-2!">Case</span>
      <span className="relative block">
        <span aria-hidden className="band-select-face">
          <span className="min-w-0 leading-snug">{selected.source === "preview" ? SAMPLE_OPTION : selected.title}</span>
          <ChevronDown size={16} className="shrink-0 text-band-ink-2" />
        </span>
        <select className="absolute inset-0 h-full w-full cursor-pointer opacity-0" aria-label="Case" value={selected.id} onChange={(e) => onSelect(e.target.value)}>
          <optgroup label={`Live cases · ${live.length}`}>
            {live.map((c) => (
              <option key={c.id} value={c.id}>
                {c.fundedOnchain ? "[MAINNET] " : "[UNFUNDED] "}
                {c.title}
              </option>
            ))}
          </optgroup>
          <optgroup label="Sample · not a paid job">
            <option value={CALIBRATION_PREVIEW.id}>{SAMPLE_OPTION}</option>
          </optgroup>
        </select>
      </span>
    </label>
  );
}

function SampleButton({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" className="band-btn h-auto! min-h-11 w-full flex-wrap py-2! text-left sm:w-auto" onClick={onClick}>
      Try the sample comparison
      <span className="text-[12px] text-band-ink-2">scripted, not a paid job</span>
    </button>
  );
}

export function BenchStory() {
  const { cases: all, loading, error, readAt, refresh } = useCases();
  const { status } = useSystemStatus();
  // Open on real mainnet data: the latest funded case with a submitted run, else any funded case.
  // The sample comparison appears only after an explicit click, never as a stand-in for live data.
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const live = all.filter((c) => c.source === "store");
  const funded = live.filter((c) => c.fundedOnchain);
  const defaultLive = funded.find((c) => c.before?.verdict) ?? funded[0] ?? live[0] ?? null;
  const selected: BenchCase | null = selectedId === PREVIEW_CASE_ID ? CALIBRATION_PREVIEW : (live.find((c) => c.id === selectedId) ?? defaultLive);
  const isSample = selected?.source === "preview";
  const mode = isSample ? "preview" : "live";
  const story = selected ? benchStory(selected) : null;
  const pb = selected ? benchPlayback({ benchCase: selected }) : null;

  const sub = !pb
    ? "Each case shows Run #01 and the retest side by side, with the verdict, the failure timestamp and the device each tester's browser reported."
    : pb.synced
      ? "Both runs play from one master clock. Scrub either strip, jump straight to the failure frame, or slow both to half speed."
      : pb.canPlay
        ? `${pb.note}.`
        : "The recordings are not public: only the buyer who paid can unlock them. The verdicts, timestamps and the device each tester's browser reported are public.";

  return (
    <>
      <section className="band on-dark" id="bench" aria-labelledby="bench-title" aria-busy={loading}>
        <div className="wrap">
          <div className="band-head">
            <div>
              <p className="chapter-no">
                <span>{isSample ? "SAMPLE" : "LIVE"}</span>Run #01 and the retest, side by side
              </p>
              <h2 id="bench-title">
                {story ? (
                  <>
                    {isSample ? "Sample: " : ""}
                    {story.headline}.{story.person && !/person/.test(story.headline) && <span className="muted"> {story.person}.</span>}
                  </>
                ) : loading ? (
                  "Loading the latest case…"
                ) : error ? (
                  "The live cases could not be loaded."
                ) : (
                  "No live case yet."
                )}
              </h2>
            </div>
            <div className="grid gap-3">
              <p className="band-sub">{sub}</p>
              {selected && live.length > 0 && <CaseSwitcher live={live} selected={selected} onSelect={setSelectedId} />}
              <div className="flex flex-wrap items-center gap-2">
                {selected && <SourceBadge source={selected.source} fundedOnchain={selected.fundedOnchain} />}
                {error && (
                  <span role="alert" className="flex flex-wrap items-center gap-2 text-[13px] text-b-fail">
                    Cases API: {error}
                    <button type="button" className="band-btn h-9! px-3!" onClick={refresh}>
                      <RefreshCw size={14} aria-hidden /> Retry
                    </button>
                  </span>
                )}
              </div>
              {isSample ? (
                defaultLive && (
                  <button type="button" className="band-btn w-full sm:w-auto" onClick={() => setSelectedId(null)}>
                    Back to the live case
                  </button>
                )
              ) : (
                !loading && <SampleButton onClick={() => setSelectedId(PREVIEW_CASE_ID)} />
              )}
            </div>
          </div>

          {selected && story && (
            <>
              <dl className="mt-10 grid gap-x-8 gap-y-4 border-t border-band-line pt-5 text-[14px] sm:grid-cols-2 lg:grid-cols-[1.1fr_1.4fr_2.2fr_1fr_0.8fr]">
                {[
                  ["Buyer", selected.requesterName ?? "—"],
                  ["Release URL", selected.releaseUrl],
                  ["Task", selected.task],
                  ["Target device", `${platformLabel(selected.device.platform)} · ${viewportLabel(selected.device.viewport)} · ${networkLabel(selected.device.network)}`],
                  ["Tester reward", isSample ? `${formatToken(selected.rewardUsdt)} · sample, not paid` : formatToken(selected.rewardUsdt)],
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
                  {selected.before?.label ?? "Run #01"} <span style={{ color: TONE_COLOR[story.run1.tone] }}>{story.run1.role}</span>
                </span>
                <ArrowRight size={14} aria-label="then" />
                <span>{story.between}</span>
                <ArrowRight size={14} aria-label="then" />
                <span>
                  {selected.after?.label ?? "Run #02"} <span style={{ color: TONE_COLOR[story.run2.tone] }}>{story.run2.role}</span>
                </span>
              </p>

              <div className="band-art">
                <DualPhoneRig key={`rig-${selected.id}`} benchCase={selected} />
              </div>
            </>
          )}

          <ul className="points">
            <li>
              <h3>One clock for both runs</h3>
              <p>When recordings are playable, both follow one master clock and re-seek when they drift more than 0.12 s, so both phones show the same moment.</p>
            </li>
            <li>
              <h3>Frame-accurate scrub</h3>
              <p>Drag either strip or use the arrow keys: 0.1 s per step, 1 s with Shift. The failure pin marks where the task broke.</p>
            </li>
            <li>
              <h3>Nothing pretends to be onchain</h3>
              <p>The sample comparison is a scripted replay with no hashes. Only cases funded by a real mainnet tx get the verified badge.</p>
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
            <p className="chapter-sub">The x402 commission, the buyer&apos;s unlock, the tester payout in USD₮ or a local stablecoin through Textile FX, the retest, and the Altana revoke. A step without a tx says so.</p>
          </header>
          <div className="chapter-body">
            {selected ? (
              <Ledger benchCase={selected} readAt={readAt} refresh={refresh} />
            ) : (
              <p className="text-[15px] text-ink-2">{loading ? "Loading…" : error ? `Could not load the cases: ${error}` : "No live case yet."}</p>
            )}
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
            <SybilGate key={`gate-${selected?.id ?? "none"}`} mode={mode} sybilLimit={status?.sybilLimit ?? 5} />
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
            <Guardrails key={`alt-${selected?.id ?? "none"}`} mode={mode} session={status?.altana ?? null} />
          </div>
        </div>
      </section>
    </>
  );
}

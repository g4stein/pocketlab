"use client";

import { ChevronDown, RefreshCw } from "lucide-react";
import { useState } from "react";

import { SlateBench } from "@/components/bench/SlateBench";
import { targetLine } from "@/components/bench/Slate";
import { Chip, SampleChip } from "@/components/ui";
import type { BenchCase } from "@/lib/bench-model";
import { benchStory } from "@/lib/bench-story";
import { formatToken } from "@/lib/format";
import { CALIBRATION_PREVIEW, PREVIEW_CASE_ID } from "@/lib/preview-fixture";
import { featuredCase } from "@/lib/release-verdict";

const SAMPLE_OPTION = "Sample comparison · scripted replay, not a paid job";

function CaseSwitcher({ live, selected, onSelect }: { live: BenchCase[]; selected: BenchCase; onSelect: (id: string) => void }) {
  return (
    <label className="grid min-w-0 gap-2">
      <span className="label">Case</span>
      <span className="relative block min-w-0">
        <span aria-hidden className="band-select-face">
          <span className="min-w-0 leading-snug">{selected.source === "preview" ? SAMPLE_OPTION : selected.title}</span>
          <ChevronDown size={16} className="shrink-0 text-band-ink-2" />
        </span>
        <select className="absolute inset-0 h-full w-full cursor-pointer opacity-0" aria-label="Case" value={selected.id} onChange={(e) => onSelect(e.target.value)}>
          <optgroup label={`Live cases · ${live.length}`}>
            {live.map((c) => (
              <option key={c.id} value={c.id}>
                {c.fundedOnchain ? "Paid on Celo · " : "Unfunded · "}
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

function CaseChip({ c }: { c: BenchCase }) {
  if (c.source === "preview") return <SampleChip text="Sample · not paid" />;
  return c.fundedOnchain ? <Chip kind="verified">Paid on Celo</Chip> : <Chip kind="missing">Unfunded · no mainnet tx</Chip>;
}

export function BenchStory({ cases: all, loading, error, refresh }: { cases: BenchCase[]; loading: boolean; error: string | null; refresh: () => void }) {
  // Opens on real mainnet data: the funded case with the most on-chain evidence (featuredCase).
  // The sample comparison appears only after an explicit click, never as a stand-in for live data.
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const live = all.filter((c) => c.source === "store");
  const funded = live.filter((c) => c.fundedOnchain);
  const defaultLive = featuredCase(funded) ?? live[0] ?? null;
  const selected: BenchCase | null = selectedId === PREVIEW_CASE_ID ? CALIBRATION_PREVIEW : (live.find((c) => c.id === selectedId) ?? defaultLive);
  const isSample = selected?.source === "preview";
  const story = selected ? benchStory(selected) : null;

  return (
    <section className="band on-dark" id="bench" aria-labelledby="bench-title" aria-busy={loading}>
      <div className="wrap grid min-w-0 gap-8">
        <div className="grid min-w-0 gap-6 lg:grid-cols-[minmax(0,7fr)_minmax(0,5fr)] lg:items-end">
          <div className="section-head mb-0!">
            <h2 id="bench-title">
              {story ? `${isSample ? "Sample: " : ""}${story.headline}.` : loading ? "Loading the latest case…" : error ? "The live cases could not be loaded." : "No live case yet."}
            </h2>
            <p>
              {story?.person && !/person/.test(story.headline) ? `${story.person}. ` : ""}
              Each run is a slate: the device, the second it broke or passed, and a pin on the timeline.
            </p>
          </div>
          <div className="grid min-w-0 gap-3">
            {selected && live.length > 0 && <CaseSwitcher live={live} selected={selected} onSelect={setSelectedId} />}
            <div className="flex flex-wrap items-center gap-3">
              {selected && <CaseChip c={selected} />}
              {isSample
                ? defaultLive && (
                    <button type="button" className="btn ghost btn-sm" onClick={() => setSelectedId(null)}>
                      Back to the live case
                    </button>
                  )
                : !loading && (
                    <button type="button" className="btn ghost btn-sm" onClick={() => setSelectedId(PREVIEW_CASE_ID)}>
                      Try the sample comparison
                    </button>
                  )}
              {error && (
                <span role="alert" className="flex flex-wrap items-center gap-2 text-[13px] text-fail">
                  Could not load the cases: {error}
                  <button type="button" className="btn ghost btn-sm" onClick={refresh}>
                    <RefreshCw size={14} aria-hidden /> Retry
                  </button>
                </span>
              )}
            </div>
          </div>
        </div>

        {selected && story && (
          <>
            <dl className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-x-8 gap-y-3 border-t border-band-line pt-5 text-[14px] sm:grid-cols-2 lg:grid-cols-[1fr_1.3fr_2fr_1.2fr_1fr]">
              {[
                ["Buyer", selected.requesterName ?? "Not named"],
                ["Release URL", selected.releaseUrl],
                ["Task", selected.task],
                ["Target device", targetLine(selected.device)],
                ["Tester reward", isSample ? "Sample, not paid" : formatToken(selected.rewardUsdt)],
              ].map(([k, v]) => (
                <div key={k} className="min-w-0">
                  <dt className="label">{k}</dt>
                  <dd className={`mt-1 text-band-ink ${k === "Release URL" ? "truncate font-mono text-[13px]" : k === "Tester reward" && !isSample ? "amount" : ""}`} title={v}>
                    {v}
                  </dd>
                </div>
              ))}
            </dl>
            <SlateBench key={`bench-${selected.id}`} benchCase={selected} />
          </>
        )}
      </div>
    </section>
  );
}

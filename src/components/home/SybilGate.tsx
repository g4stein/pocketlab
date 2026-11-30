"use client";

import { ArrowUpRight } from "lucide-react";
import { useState } from "react";

import { ApiNotice } from "@/components/ui";
import type { ApiError } from "@/lib/bench-model";
import { postJson } from "@/lib/client/api";
import { repoBlobUrl, SELF_GATE_REF } from "@/lib/repo-refs";

const LANES = [
  {
    id: "a",
    chip: "Verified agent A",
    code: "200",
    decision: "PASS · SLOT 1/1",
    proof: "Self human proof",
    nullifier: "N1 · first attempt",
    tone: "pass" as const,
  },
  {
    id: "bot",
    chip: "Unverified bot",
    code: "403",
    decision: "403 REFUSED · NO HUMAN PROOF",
    proof: "None",
    nullifier: "—",
    tone: "fail" as const,
  },
  {
    id: "b",
    chip: "Agent B · same human",
    code: "429",
    decision: "429 BLOCKED · SHARED LIMIT",
    proof: "Self human proof",
    nullifier: "N1 · shared with agent A",
    tone: "fail" as const,
  },
];

export function SybilGate({ mode, sybilLimit }: { mode: "preview" | "live"; sybilLimit: number }) {
  const [laneId, setLaneId] = useState("b");
  const [swapKey, setSwapKey] = useState(0);
  const [notice, setNotice] = useState<ApiError | null>(null);
  const [busy, setBusy] = useState(false);
  const lane = LANES.find((l) => l.id === laneId) ?? LANES[0];
  const isPreview = mode === "preview";

  async function run() {
    setBusy(true);
    const r = await postJson("/api/self/test-gate");
    setBusy(false);
    setNotice(r.ok ? null : r.error);
  }

  return (
    <div className="chat">
      <div className="chat-bar">
        <span>Self Agent ID gate</span>
        <span aria-hidden>/</span>
        <span className="font-mono text-[13px]">POST /api/self/test-gate</span>
        <span aria-hidden>/</span>
        <span>sybilLimit {sybilLimit}</span>
      </div>
      <p className="chat-q">Three agents ask for the same first-attempt bounty. Which one gets paid?</p>
      <div className="chat-a">
        <span className="avatar" aria-hidden>
          P
        </span>
        <div className="a-body">
          <p className="a-lead">
            Only agent A. The bot has no human proof, so it is refused. Agent B belongs to the same person as agent A, so it shares A&apos;s single first-attempt slot and is
            rate-limited.
          </p>
          <p className="label mt-2">Lanes</p>
          <div className="srcs" role="group" aria-label="Gate lanes">
            {LANES.map((l) => (
              <button
                key={l.id}
                type="button"
                aria-pressed={l.id === laneId}
                className={l.tone === "fail" ? "is-fail" : ""}
                onClick={() => {
                  if (l.id === laneId) return;
                  setLaneId(l.id);
                  setSwapKey((k) => k + 1);
                }}
              >
                {l.chip}
                <span className="font-mono text-[12px] opacity-70">{l.code}</span>
              </button>
            ))}
          </div>
          <div key={swapKey} className={`src-card ${swapKey ? "swap" : ""}`} aria-live="polite">
            <p className="src-path" style={{ color: isPreview ? (lane.tone === "pass" ? "var(--accent-ink)" : "var(--fail)") : undefined }}>
              {isPreview ? lane.decision : `Expect ${lane.code} · not run`}
            </p>
            <dl>
              <dt>Human proof</dt>
              <dd>{lane.proof}</dd>
              <dt>Nullifier</dt>
              <dd>{lane.nullifier}</dd>
              <dt>Source</dt>
              <dd>{isPreview ? "Simulated · calibration" : "No live decision yet"}</dd>
            </dl>
          </div>
          <div className="mt-2 flex flex-wrap items-center justify-between gap-3">
            <button type="button" className="btn btn-sm" onClick={run} disabled={busy}>
              {busy ? "Checking…" : "Run live gate check"}
            </button>
            <a href={repoBlobUrl(SELF_GATE_REF)} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 font-mono text-[12px] text-ink-2 underline decoration-line-2 underline-offset-3 hover:text-ink">
              {SELF_GATE_REF.path}:{SELF_GATE_REF.line}
              {SELF_GATE_REF.state === "stub" ? " · stub" : ""}
              <ArrowUpRight size={12} aria-hidden />
            </a>
          </div>
          {notice && <ApiNotice error={notice} />}
        </div>
      </div>
    </div>
  );
}

"use client";

import { ArrowUpRight } from "lucide-react";
import { useCallback, useEffect, useState } from "react";

import { ApiNotice } from "@/components/ui";
import type { ApiError, GateLogResponse, SybilLogPublic } from "@/lib/bench-model";
import { callApi, postJson } from "@/lib/client/api";
import { truncateMiddle } from "@/lib/format";
import { repoBlobUrl, SELF_GATE_REF } from "@/lib/repo-refs";

type LaneId = "a" | "bot" | "b";

const LANES: { id: LaneId; chip: string; code: string; decision: string; proof: string; nullifier: string; tone: "pass" | "fail" }[] = [
  {
    id: "a",
    chip: "Verified agent A",
    code: "200",
    decision: "PASS · SLOT 1/1",
    proof: "Self human proof",
    nullifier: "N1 · first attempt",
    tone: "pass",
  },
  {
    id: "bot",
    chip: "Unverified bot",
    code: "403",
    decision: "403 REFUSED · NO HUMAN PROOF",
    proof: "None",
    nullifier: "—",
    tone: "fail",
  },
  {
    id: "b",
    chip: "Agent B · same human",
    code: "429",
    decision: "429 BLOCKED · SHARED LIMIT",
    proof: "Self human proof",
    nullifier: "N1 · shared with agent A",
    tone: "fail",
  },
];

/** Latest live log entry that belongs to a lane (by HTTP status). */
function laneEntry(entries: SybilLogPublic[], lane: LaneId): SybilLogPublic | undefined {
  const status = lane === "a" ? 200 : lane === "bot" ? 403 : 429;
  return entries.find((e) => e.httpStatus === status && (lane !== "b" || e.decision === "rejected_first_attempt_already_rewarded"));
}

const hhmmss = (iso: string) => iso.slice(11, 19);

export function SybilGate({ mode, sybilLimit }: { mode: "preview" | "live"; sybilLimit: number }) {
  const [laneId, setLaneId] = useState<LaneId>("b");
  const [swapKey, setSwapKey] = useState(0);
  const [notice, setNotice] = useState<ApiError | null>(null);
  const [busy, setBusy] = useState(false);
  const [entries, setEntries] = useState<SybilLogPublic[]>([]);
  const [logError, setLogError] = useState<string | null>(null);
  const lane = LANES.find((l) => l.id === laneId) ?? LANES[0];
  const isPreview = mode === "preview";
  const live = isPreview ? undefined : laneEntry(entries, lane.id);

  const loadLog = useCallback(async () => {
    const r = await callApi<GateLogResponse>("/api/self/test-gate");
    if (r.ok) {
      setEntries(r.data.entries);
      setLogError(null);
    } else setLogError(r.error.message);
  }, []);

  useEffect(() => {
    if (isPreview) return;
    let alive = true;
    callApi<GateLogResponse>("/api/self/test-gate").then((r) => {
      if (!alive) return;
      if (r.ok) setEntries(r.data.entries);
      else setLogError(r.error.message);
    });
    return () => {
      alive = false;
    };
  }, [isPreview]);

  /** The browser holds no Self agent key, so this is always the unsigned (bot) lane: a real 403 from the live gate. */
  async function runUnsigned() {
    setBusy(true);
    const r = await postJson("/api/self/test-gate");
    setBusy(false);
    setNotice(r.ok ? null : r.error);
    setLaneId("bot");
    setSwapKey((k) => k + 1);
    await loadLog();
  }

  const decisionColor = (tone: "pass" | "fail") => (tone === "pass" ? "var(--accent-ink)" : "var(--fail)");

  return (
    <div className="chat">
      <div className="chat-bar">
        <span>Self Agent ID gate</span>
        <span aria-hidden>/</span>
        <span className="font-mono text-[13px]">POST /api/self/test-gate</span>
        <span aria-hidden>/</span>
        <span>Sybil limit {sybilLimit || "misconfigured"}</span>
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
            <p className="src-path" style={{ color: isPreview || live ? decisionColor(lane.tone) : undefined }}>
              {isPreview ? lane.decision : live ? `${live.httpStatus} · ${live.decision.replace(/_/g, " ").toUpperCase()}` : `Expect ${lane.code} · not run yet`}
            </p>
            <dl>
              <dt>Human proof</dt>
              <dd>{live ? (live.httpStatus === 403 && live.decision === "rejected_invalid_signature" ? "None presented" : "Self registry, mainnet") : lane.proof}</dd>
              <dt>Agent</dt>
              <dd>{live?.selfAgentId ? `#${live.selfAgentId}${live.agentAddress ? ` · ${truncateMiddle(live.agentAddress, 6, 4)}` : ""}` : isPreview ? "Simulated" : "—"}</dd>
              <dt>Same person</dt>
              <dd>
                {live
                  ? live.sharedHumanWithEarlierAgent
                    ? `Yes${live.priorSelfAgentId ? `, as agent #${live.priorSelfAgentId}` : ""} · one first-attempt reward per person`
                    : live.httpStatus === 200
                      ? "First agent of this person on this job"
                      : "—"
                  : isPreview
                    ? lane.nullifier
                    : "—"}
              </dd>
              <dt>Source</dt>
              <dd>{isPreview ? "Simulated · calibration" : live ? `Live gate log · ${hhmmss(live.at)} UTC` : "No live decision for this lane yet"}</dd>
            </dl>
            {live?.reason && <p className="mt-2 text-[13px] text-ink-2">{live.reason}</p>}
          </div>
          {!isPreview && (
            <p className="mt-2 text-[13px] text-ink-3">
              Lanes A and B are signed by two Self-registered agents of one person (<span className="font-mono">npm run self:demo</span>). This button has no agent key, so it
              sends the unsigned bot request.
            </p>
          )}
          <div className="mt-2 flex flex-wrap items-center justify-between gap-3">
            <button type="button" className="btn btn-sm" onClick={runUnsigned} disabled={busy || isPreview}>
              {busy ? "Checking…" : "Send unsigned request"}
            </button>
            <a href={repoBlobUrl(SELF_GATE_REF)} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 font-mono text-[12px] text-ink-2 underline decoration-line-2 underline-offset-3 hover:text-ink">
              {SELF_GATE_REF.path}:{SELF_GATE_REF.line}
              {SELF_GATE_REF.state === "stub" ? " · stub" : ""}
              <ArrowUpRight size={12} aria-hidden />
            </a>
          </div>
          {notice && <ApiNotice error={notice} />}
          {!isPreview && (entries.length > 0 || logError) && (
            <div className="mt-3 grid gap-1">
              <p className="label">Live gate log {logError ? `· ${logError}` : `· last ${entries.length}`}</p>
              <ul className="grid max-h-56 gap-1 overflow-y-auto font-mono text-[12px]">
                {entries.slice(0, 8).map((e) => (
                  <li key={e.id} className="grid grid-cols-[56px_40px_minmax(0,1fr)] gap-2 border-t border-line pt-1">
                    <span className="text-ink-3">{hhmmss(e.at)}</span>
                    <span style={{ color: e.httpStatus === 200 ? "var(--accent-ink)" : "var(--fail)" }}>{e.httpStatus}</span>
                    <span className="truncate" title={e.reason ?? undefined}>
                      {e.decision}
                      {e.selfAgentId ? ` · #${e.selfAgentId}` : ""}
                      {e.priorSelfAgentId ? ` (slot held by #${e.priorSelfAgentId})` : e.sharedHumanWithEarlierAgent ? " (same person, slot already held)" : ""}
                      {e.jobId ? ` · ${e.jobId}` : ""}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

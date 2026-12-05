"use client";

import { ArrowUpRight } from "lucide-react";
import { useCallback, useEffect, useState } from "react";

import { ApiNotice, Chip, type ChipKind } from "@/components/ui";
import type { ApiError, GateLogResponse, SybilLogPublic } from "@/lib/bench-model";
import { callApi, postJson } from "@/lib/client/api";
import { truncateMiddle } from "@/lib/format";
import { repoBlobUrl, SELF_GATE_REF } from "@/lib/repo-refs";

type LaneId = "a" | "bot" | "b";

const LANES: { id: LaneId; chip: string; code: number; decision: string; proof: string; nullifier: string; tone: "pass" | "fail" }[] = [
  { id: "a", chip: "Verified agent A", code: 200, decision: "Accepted: the first agent of this person on the job", proof: "Self human proof", nullifier: "First attempt", tone: "pass" },
  { id: "bot", chip: "Unverified bot", code: 403, decision: "Refused: no human proof", proof: "None", nullifier: "None", tone: "fail" },
  { id: "b", chip: "Agent B, same person", code: 429, decision: "Refused: this person already holds the first attempt", proof: "Self human proof", nullifier: "Shared with agent A", tone: "fail" },
];

/** Latest live log entry that belongs to a lane (by HTTP status). */
function laneEntry(entries: SybilLogPublic[], lane: LaneId): SybilLogPublic | undefined {
  const status = lane === "a" ? 200 : lane === "bot" ? 403 : 429;
  return entries.find((e) => e.httpStatus === status && (lane !== "b" || e.decision === "rejected_first_attempt_already_rewarded"));
}

const hhmm = (iso: string) => `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`;
const decisionText = (d: string) => d.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());
/** A 200 carries a recorded Self proof (verified); 403/429 are refusals. */
const statusChip = (code: number): ChipKind => (code === 200 ? "verified" : code === 403 || code === 429 ? "refused" : "unknown");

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

  return (
    <div className="card">
      <div className="card-head">
        <h3>Three agents ask for the same first-attempt reward</h3>
      </div>
      <div className="card-body">
        <p className="text-ink-2">
          Only agent A is paid. The bot has no human proof, so it is refused. Agent B belongs to the same person as agent A, so it shares A&apos;s single first-attempt slot and
          is refused too. Limit: {sybilLimit || "not configured"} agents per person.
        </p>
        <div className="flex flex-wrap gap-2" role="group" aria-label="Gate lanes">
          {LANES.map((l) => (
            <button
              key={l.id}
              type="button"
              aria-pressed={l.id === laneId}
              className={`btn btn-sm ${l.id === laneId ? "" : "ghost"}`}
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

        <div key={swapKey} className={`well grid gap-3 ${swapKey ? "swap" : ""}`} aria-live="polite">
          <div className="flex flex-wrap items-center gap-2">
            {live ? (
              <Chip kind={statusChip(live.httpStatus)}>{live.httpStatus}</Chip>
            ) : isPreview ? (
              <Chip kind="missing">Simulated</Chip>
            ) : (
              <Chip kind="unknown">Not run yet</Chip>
            )}
            <span className="font-medium text-ink">{live ? decisionText(live.decision) : isPreview ? lane.decision : `Expect ${lane.code}: ${lane.decision.toLowerCase()}`}</span>
          </div>
          <dl className="rows">
            <div>
              <dt>Human proof</dt>
              <dd className="val">{live ? (live.httpStatus === 403 && live.decision === "rejected_invalid_signature" ? "None presented" : "Self registry, mainnet") : lane.proof}</dd>
              <span aria-hidden />
            </div>
            <div>
              <dt>Agent</dt>
              <dd className="val">
                {live?.selfAgentId ? (
                  <>
                    #{live.selfAgentId}
                    {live.agentAddress ? (
                      <span className="font-mono" title={live.agentAddress}>
                        {" "}
                        · {truncateMiddle(live.agentAddress, 6, 4)}
                      </span>
                    ) : null}
                  </>
                ) : isPreview ? (
                  "Simulated"
                ) : live?.redacted ? (
                  "Hidden on real jobs"
                ) : (
                  "Not recorded"
                )}
              </dd>
              <span aria-hidden />
            </div>
            <div>
              <dt>Same person</dt>
              <dd className="val">
                {live
                  ? live.sharedHumanWithEarlierAgent
                    ? `Yes${live.priorSelfAgentId ? `, as agent #${live.priorSelfAgentId}` : ""}. One first-attempt reward per person.`
                    : live.httpStatus === 200
                      ? "First agent of this person on this job"
                      : "Not applicable"
                  : isPreview
                    ? lane.nullifier
                    : "Not run yet"}
              </dd>
              <span aria-hidden />
            </div>
            <div>
              <dt>Source</dt>
              <dd className="val">{isPreview ? "Simulated sample" : live ? `Live gate log · ${hhmm(live.at)}` : "No live decision for this lane yet"}</dd>
              <span aria-hidden />
            </div>
          </dl>
          {live?.reason && <p className="text-[13px] text-ink-2">{live.reason}</p>}
        </div>

        {!isPreview && (
          <p className="text-[13px] text-ink-2">
            Lanes A and B are signed by two Self-registered agents of one person (<span className="font-mono">npm run self:demo</span>). This page holds no agent key, so its
            button sends the unsigned bot request and shows the gate&apos;s real answer.
          </p>
        )}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <button type="button" className="btn ghost btn-sm" onClick={runUnsigned} disabled={busy || isPreview}>
            {busy ? "Checking…" : "Send an unsigned request"}
          </button>
          <a href={repoBlobUrl(SELF_GATE_REF)} target="_blank" rel="noopener noreferrer" className="link inline-flex items-center gap-1 font-mono text-[12px] text-ink-2">
            {SELF_GATE_REF.path}:{SELF_GATE_REF.line}
            {SELF_GATE_REF.state === "stub" ? " · stub" : ""}
            <ArrowUpRight size={12} aria-hidden />
          </a>
        </div>
        {notice && <ApiNotice error={notice} />}
      </div>
      {!isPreview && (entries.length > 0 || logError) && (
        <div className="card-body border-t border-line">
          <p className="label">{logError ? `Live gate log could not be read: ${logError}` : `Live gate log · last ${Math.min(8, entries.length)}`}</p>
          <ul className="list max-h-72 overflow-y-auto text-[13px]">
            {entries.slice(0, 8).map((e) => (
              <li key={e.id} className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] items-start gap-x-3 gap-y-1">
                <Chip kind={statusChip(e.httpStatus)}>{e.httpStatus}</Chip>
                <span className="min-w-0">
                  <span className="text-ink">{decisionText(e.decision)}</span>
                  <span className="block text-[12px] text-ink-2">
                    {hhmm(e.at)}
                    {e.selfAgentId ? ` · agent #${e.selfAgentId}` : ""}
                    {e.priorSelfAgentId ? ` · slot held by #${e.priorSelfAgentId}` : e.sharedHumanWithEarlierAgent ? " · same person, slot already held" : ""}
                    {e.jobId ? (
                      <span className="font-mono" title={e.jobId}>
                        {" "}
                        · {truncateMiddle(e.jobId, 10, 4)}
                      </span>
                    ) : null}
                  </span>
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

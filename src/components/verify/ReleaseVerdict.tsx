"use client";

import { Check, Circle, Minus, X } from "lucide-react";
import { useMemo, useState } from "react";

import { Status, TxRef } from "@/components/ui";
import type { BenchCase } from "@/lib/bench-model";
import { isTeamAddress } from "@/lib/celo-config";
import type { useCases } from "@/lib/client/use-cases";
import { formatToken, networkLabel, platformLabel, truncateMiddle, viewportLabel } from "@/lib/format";
import { publicLedger, releaseVerdict, type StepStatus, type VerdictState } from "@/lib/release-verdict";

const STATE_TONE: Record<VerdictState, "ok" | "bad" | "warn"> = { FIXED: "ok", PASS: "ok", BLOCKED: "bad", UNVERIFIED: "warn" };
const STATE_TEXT: Record<VerdictState, string> = { FIXED: "Fixed · ship it", PASS: "Pass · ship it", BLOCKED: "Blocked", UNVERIFIED: "Unverified" };

function StepIcon({ status }: { status: StepStatus }) {
  const cls = "mt-0.5 shrink-0 rounded-full border p-0.5";
  if (status === "ok") return <Check size={18} aria-label="Verified" className={`${cls} border-accent-ink text-accent-ink`} />;
  if (status === "fail") return <X size={18} aria-label="Failed" className={`${cls} border-fail text-fail`} />;
  if (status === "missing") return <Minus size={18} aria-label="Missing" className={`${cls} border-warn text-warn`} />;
  return <Circle size={18} aria-label="Not yet" className={`${cls} border-line-2 text-ink-3`} />;
}

function caseLabel(c: BenchCase, i: number) {
  return `Case ${i + 1} · ${releaseVerdict(c).state.toLowerCase()}`;
}

/** The whole QA loop for one case on one screen: what broke, the retest, and which payments are verifiable. */
export function ReleaseVerdictCard({ cases, loading, error }: Pick<ReturnType<typeof useCases>, "cases" | "loading" | "error">) {
  const funded = useMemo(() => cases.filter((c) => c.source === "store" && c.fundedOnchain), [cases]);
  const [pick, setPick] = useState<string | null>(null);
  const c = funded.find((x) => x.id === pick) ?? funded[0] ?? null;
  const v = c ? releaseVerdict(c) : null;

  return (
    <section className="card mb-6 min-w-0" aria-labelledby="verdict-title">
      <div className="card-head flex-wrap gap-2">
        <h2 id="verdict-title" className="flex min-w-0 items-center gap-3 text-[17px]! leading-tight! tracking-[-0.015em]!">
          <span className="label rounded-md border border-line-2 px-1.5 py-0.5 text-accent-ink!">J0</span>
          <span className="min-w-0">Release verdict</span>
        </h2>
        {v ? <Status tone={STATE_TONE[v.state]}>{STATE_TEXT[v.state]}</Status> : <Status tone={error ? "bad" : "idle"}>{loading ? "Reading…" : error ? "Error" : "No funded case yet"}</Status>}
      </div>

      <div className="grid gap-5 p-5 sm:p-6">
        {funded.length > 1 && (
          <div className="flex flex-wrap gap-2" role="group" aria-label="Pick a case">
            {funded.map((x, i) => (
              <button key={x.id} type="button" aria-pressed={x.id === c?.id} className={`btn btn-sm ${x.id === c?.id ? "" : "ghost"}`} onClick={() => setPick(x.id)}>
                {caseLabel(x, i)}
              </button>
            ))}
          </div>
        )}

        {!c || !v ? (
          <p className="text-[15px] text-ink-2">{loading ? "Reading GET /api/cases…" : "No order funded over x402 yet. The first paid order appears here with its verdict."}</p>
        ) : (
          <>
            <div className="grid gap-2">
              <p className="text-[clamp(20px,2.4vw,26px)] leading-snug font-medium tracking-[-0.02em] text-ink">{v.headline}</p>
              <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[14px] text-ink-2">
                <span className="min-w-0 break-all">
                  <span className="label mr-1">Release</span>
                  <a href={c.releaseUrl} target="_blank" rel="noopener noreferrer" className="underline decoration-line-2 underline-offset-3">
                    {c.releaseUrl.replace(/^https?:\/\//, "")}
                  </a>
                </span>
                <span>
                  {platformLabel(c.device.platform)} · {viewportLabel(c.device.viewport)} · {networkLabel(c.device.network)}
                </span>
                {v.origin === "team" ? (
                  <Status tone="warn">Team-run · not counted as traction</Status>
                ) : (
                  <Status tone="ok">Independent buyer or tester</Status>
                )}
              </p>
              <p className="text-[14px] text-ink-2">
                <span className="label mr-1">Task</span>
                {c.task}
              </p>
            </div>

            <ol className="grid gap-0">
              {v.steps.map((s) => (
                <li key={s.key} className="grid grid-cols-[auto_minmax(0,1fr)] gap-3 border-t border-line py-3 first:border-t-0 first:pt-0 sm:grid-cols-[auto_minmax(0,1fr)_auto]">
                  <StepIcon status={s.status} />
                  <div className="min-w-0">
                    <p className="text-[15px] text-ink">{s.label}</p>
                    <p className="text-[13px] break-words text-ink-2">{s.detail}</p>
                  </div>
                  {(s.txHash || s.status === "missing") && (
                    <div className="col-start-2 flex flex-wrap items-center gap-2 sm:col-start-3 sm:justify-end">
                      <TxRef hash={s.txHash} compact />
                      {s.tagged === true && <Status tone="ok">tagged</Status>}
                      {s.tagged === false && <Status tone="bad">untagged</Status>}
                    </div>
                  )}
                </li>
              ))}
            </ol>

            {v.missing.length > 0 && (
              <div className="rounded-xl border border-line-2 bg-bg p-4 text-[14px]">
                <p className="label mb-2">Why unverified</p>
                <ul className="grid list-disc gap-1 pl-5 text-ink-2">
                  {v.missing.map((m) => (
                    <li key={m}>{m}</li>
                  ))}
                </ul>
              </div>
            )}

            <p className="text-[13px] text-ink-3">
              Built only from public evidence: <span className="font-mono">GET /api/cases</span> and Celo mainnet. The clip and the failure note stay private to the buyer who paid to unlock them; this card shows the
              timestamp and the verdict. A step is green only with a settled transaction or a recorded, Self-verified run.
            </p>
          </>
        )}
      </div>
    </section>
  );
}

/** Every settled payment, labelled team-run or independent, no wallet needed. */
export function PublicLedger({ cases, loading }: Pick<ReturnType<typeof useCases>, "cases" | "loading">) {
  const rows = useMemo(() => publicLedger(cases.filter((c) => c.source === "store")), [cases]);
  const funded = cases.filter((c) => c.source === "store" && c.fundedOnchain);
  const buyers = new Set(funded.map((c) => c.requesterAgentAddress?.toLowerCase()).filter((a): a is string => Boolean(a) && !isTeamAddress(a)));
  const testers = new Set(rows.filter((r) => r.kind === "payout_transfer" && r.to && !isTeamAddress(r.to)).map((r) => r.to!.toLowerCase()));

  return (
    <section className="card mt-6 min-w-0" aria-labelledby="ledger-title">
      <div className="card-head flex-wrap gap-2">
        <h2 id="ledger-title" className="flex min-w-0 items-center gap-3 text-[17px]! leading-tight! tracking-[-0.015em]!">
          <span className="label rounded-md border border-line-2 px-1.5 py-0.5 text-accent-ink!">J7</span>
          <span className="min-w-0">Public ledger</span>
        </h2>
        <span className="font-mono text-[12px] text-ink-2">
          {rows.length} settled · independent buyers {buyers.size} · independent testers {testers.size}
        </span>
      </div>
      <div className="grid gap-0 p-5 sm:p-6">
        {rows.length === 0 ? (
          <p className="text-[14px] text-ink-2">{loading ? "Reading…" : "No settled payments yet."}</p>
        ) : (
          rows.map((r) => (
            <div key={r.id} className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-3 gap-y-1 border-t border-line py-3 first:border-t-0 first:pt-0">
              <div className="min-w-0">
                <p className="text-[14px] text-ink">
                  {r.title}
                  {r.run ? <span className="text-ink-3"> · {r.run}</span> : null}
                </p>
                <p className="truncate text-[12px] text-ink-3" title={r.caseTitle}>
                  {r.createdAt?.slice(0, 16).replace("T", " ")} UTC · {r.caseTitle}
                  {r.to && r.kind === "payout_transfer" ? ` · to ${truncateMiddle(r.to, 6, 4)}` : ""}
                </p>
              </div>
              <span className="text-right font-mono text-[13px] whitespace-nowrap">{r.amount ? formatToken(r.amount, r.token) : "—"}</span>
              <div className="col-span-2 flex flex-wrap items-center gap-2">
                <TxRef hash={r.txHash} compact />
                {r.kind === "payout_transfer" && (r.attributionVerified ? <Status tone="ok">tagged</Status> : <Status tone="bad">untagged</Status>)}
                {r.kind?.startsWith("x402") && <Status tone="idle">x402 · credited via PayTo</Status>}
                {r.team ? <Status tone="warn">team-run</Status> : <Status tone="ok">independent</Status>}
              </div>
            </div>
          ))
        )}
      </div>
    </section>
  );
}

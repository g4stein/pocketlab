"use client";

import { Check, Circle, HelpCircle, Minus, X } from "lucide-react";
import { useMemo, useState } from "react";

import { Status, TxRef } from "@/components/ui";
import type { BenchCase } from "@/lib/bench-model";
import { isTeamAddress } from "@/lib/celo-config";
import type { useCases } from "@/lib/client/use-cases";
import { formatToken, networkLabel, platformLabel, truncateMiddle, viewportLabel } from "@/lib/format";
import { ORIGIN_TEXT, publicLedger, releaseVerdict, type FundingOrigin, type StepStatus, type VerdictOutcome } from "@/lib/release-verdict";

const OUTCOME_TONE: Record<VerdictOutcome, "ok" | "bad" | "idle"> = { FIXED: "ok", PASS: "ok", BLOCKED: "bad", NO_RESULT: "idle" };
const OUTCOME_SHORT: Record<VerdictOutcome, string> = { FIXED: "Fixed", PASS: "Passed", BLOCKED: "Blocked", NO_RESULT: "No result" };
const ORIGIN_TONE: Record<FundingOrigin, "ok" | "warn" | "idle"> = { team: "warn", outside: "ok", unknown: "idle" };

const STEP_TEXT: Record<StepStatus, string> = {
  verified: "Verified",
  pending: "Pending",
  missing: "Missing",
  unknown: "Unknown",
  refused: "Refused",
  not_applicable: "Not applicable",
};

function StepIcon({ status }: { status: StepStatus }) {
  const cls = "mt-0.5 shrink-0 rounded-full border p-0.5";
  const label = STEP_TEXT[status];
  if (status === "verified") return <Check size={18} aria-label={label} className={`${cls} border-accent-ink text-accent-ink`} />;
  if (status === "refused") return <X size={18} aria-label={label} className={`${cls} border-fail text-fail`} />;
  if (status === "missing") return <Minus size={18} aria-label={label} className={`${cls} border-warn text-warn`} />;
  if (status === "unknown") return <HelpCircle size={18} aria-label={label} className={`${cls} border-warn text-warn`} />;
  return <Circle size={18} aria-label={label} className={`${cls} border-line-2 text-ink-3`} />;
}

function caseLabel(c: BenchCase, i: number) {
  return `Case ${i + 1} · ${OUTCOME_SHORT[releaseVerdict(c).outcome].toLowerCase()}`;
}

/** The whole QA loop for one case on one screen: the test outcome, and separately which steps have proof. */
export function ReleaseVerdictCard({ cases, loading, error, refresh }: Pick<ReturnType<typeof useCases>, "cases" | "loading" | "error" | "refresh">) {
  const funded = useMemo(() => cases.filter((c) => c.source === "store" && c.fundedOnchain), [cases]);
  const [pick, setPick] = useState<string | null>(null);
  const c = funded.find((x) => x.id === pick) ?? funded[0] ?? null;
  const v = c ? releaseVerdict(c) : null;
  const incomplete = v ? v.missing.length : 0;

  return (
    <section className="card mb-6 min-w-0" aria-labelledby="verdict-title" aria-busy={loading}>
      <div className="card-head flex-wrap gap-2">
        <h2 id="verdict-title" className="flex min-w-0 items-center gap-3 text-[17px]! leading-tight! tracking-[-0.015em]!">
          <span className="label rounded-md border border-line-2 px-1.5 py-0.5 text-accent-ink!">J0</span>
          <span className="min-w-0">Release verdict</span>
        </h2>
        {v ? (
          <span className="flex flex-wrap items-center gap-2">
            <Status tone={OUTCOME_TONE[v.outcome]}>Outcome: {OUTCOME_SHORT[v.outcome]}</Status>
            <Status tone={v.evidence === "VERIFIED" ? "ok" : "warn"}>{v.evidence === "VERIFIED" ? "Evidence: complete" : `Evidence: incomplete (${incomplete})`}</Status>
          </span>
        ) : (
          <Status tone={error ? "bad" : "idle"}>{loading ? "Loading…" : error ? "Could not load cases" : "No funded case yet"}</Status>
        )}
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

        {loading && !c ? (
          <p className="text-[15px] text-ink-2">Loading the cases from GET /api/cases…</p>
        ) : error && !c ? (
          <div role="alert" className="grid justify-items-start gap-3 rounded-xl border border-fail/40 bg-fail-tint p-4 text-[14px]">
            <p className="text-ink">
              Could not load the cases: <span className="break-words">{error}</span>
            </p>
            <button type="button" className="btn btn-sm" onClick={refresh}>
              Retry
            </button>
          </div>
        ) : !c || !v ? (
          <p className="text-[15px] text-ink-2">No order funded over x402 yet. The first paid order appears here with its outcome and evidence.</p>
        ) : (
          <>
            <div className="grid gap-2">
              <p className="label">Outcome</p>
              <p className="text-[clamp(20px,2.4vw,26px)] leading-snug font-medium tracking-[-0.02em] text-ink">{v.headline}</p>
              <p className="text-[14px] text-ink-2">
                <span className="label mr-1">Evidence</span>
                {v.evidence === "VERIFIED" ? "Complete: every step has its proof." : `Incomplete: ${incomplete} ${incomplete === 1 ? "item" : "items"} without proof yet (listed below).`}
              </p>
              <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[14px] text-ink-2">
                <span className="min-w-0 break-all">
                  <span className="label mr-1">Release</span>
                  <a href={c.releaseUrl} target="_blank" rel="noopener noreferrer" className="underline decoration-line-2 underline-offset-3">
                    {c.releaseUrl.replace(/^https?:\/\//, "")}
                  </a>
                </span>
                <span>
                  Target: {platformLabel(c.device.platform)} · {viewportLabel(c.device.viewport)} · {networkLabel(c.device.network)}
                </span>
                <Status tone={ORIGIN_TONE[v.origin]} className="whitespace-normal!">
                  {ORIGIN_TEXT[v.origin]}
                </Status>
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
                    <p className="text-[15px] text-ink">
                      {s.label}
                      <span className="sr-only"> · {STEP_TEXT[s.status]}</span>
                    </p>
                    <p className="text-[13px] break-words text-ink-2">{s.detail}</p>
                  </div>
                  <div className="col-start-2 flex flex-wrap items-center gap-2 sm:col-start-3 sm:justify-end">
                    {s.result === "fail" && <Status tone="bad">Test failed</Status>}
                    {s.result === "pass" && <Status tone="ok">Test passed</Status>}
                    {(s.txHash || s.status === "missing") && s.key !== "human1" && s.key !== "human2" && <TxRef hash={s.txHash} compact />}
                    {s.tagged === true && <Status tone="ok">tagged</Status>}
                    {s.tagged === false && <Status tone="bad">untagged</Status>}
                    {s.tagged === null && <Status tone="idle">tag not checked</Status>}
                    {s.status !== "verified" && s.status !== "pending" && <Status tone={s.status === "refused" ? "bad" : "warn"}>{STEP_TEXT[s.status]}</Status>}
                  </div>
                </li>
              ))}
            </ol>

            {v.missing.length > 0 && (
              <div className="rounded-xl border border-line-2 bg-bg p-4 text-[14px]">
                <p className="label mb-2">Why the evidence is incomplete</p>
                <ul className="grid list-disc gap-1 pl-5 text-ink-2">
                  {v.missing.map((m) => (
                    <li key={m}>{m}</li>
                  ))}
                </ul>
              </div>
            )}

            <p className="text-[13px] text-ink-3">
              Built only from public evidence: <span className="font-mono">GET /api/cases</span> and Celo mainnet. The recording is unlisted: its link is only given to the buyer who paid to unlock it; it is not
              access-controlled. This card shows the timestamps and the outcome. A step is verified only with a settled transaction, a tag-checked payout, or a recorded, Self-verified run.
            </p>
          </>
        )}
      </div>
    </section>
  );
}

/** Every settled payment, labelled by funding origin, no wallet needed. */
export function PublicLedger({ cases, loading, error }: Pick<ReturnType<typeof useCases>, "cases" | "loading" | "error">) {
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
          {rows.length} settled payments · buyer wallets outside the team list {buyers.size} · tester wallets outside the team list {testers.size}
        </span>
      </div>
      <div className="grid gap-0 p-5 sm:p-6">
        {rows.length === 0 ? (
          <p className="text-[14px] text-ink-2">{loading ? "Loading…" : error ? `Could not load the cases: ${error}` : "No settled payments yet."}</p>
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
                {r.kind === "payout_transfer" && (r.attributionVerified === true ? <Status tone="ok">tagged</Status> : r.attributionVerified === false ? <Status tone="bad">untagged</Status> : <Status tone="idle">tag not checked</Status>)}
                {r.kind?.startsWith("x402") && <Status tone="idle">x402 · credited via PayTo</Status>}
                <Status tone={ORIGIN_TONE[r.origin]}>{r.origin === "team" ? "team wallet" : ORIGIN_TEXT[r.origin]}</Status>
              </div>
            </div>
          ))
        )}
      </div>
    </section>
  );
}

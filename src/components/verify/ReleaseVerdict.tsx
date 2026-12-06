"use client";

import { TriangleAlert } from "lucide-react";
import { useMemo, useState } from "react";

import { runName, targetLine } from "@/components/bench/Slate";
import { SlateBench } from "@/components/bench/SlateBench";
import { AttributionChip, CardHead, Chip, CopyButton, EvidenceFoot, Hash, NotApplicable, StepChip, when } from "@/components/ui";
import type { BenchCase, SystemStatus } from "@/lib/bench-model";
import { isTeamAddress } from "@/lib/celo-config";
import type { useCases } from "@/lib/client/use-cases";
import { useNow } from "@/lib/client/use-clock";
import { formatToken, txUrl } from "@/lib/format";
import { featuredCase, ORIGIN_TEXT, publicLedger, releaseVerdict, type VerdictOutcome } from "@/lib/release-verdict";

const OUTCOME_SHORT: Record<VerdictOutcome, string> = { FIXED: "Fixed", PASS: "Passed", BLOCKED: "Blocked", NO_RESULT: "No result" };

function caseLabel(c: BenchCase, i: number) {
  return `Case ${i + 1} · ${OUTCOME_SHORT[releaseVerdict(c).outcome].toLowerCase()}`;
}

type CasesState = Pick<ReturnType<typeof useCases>, "cases" | "loading" | "error" | "refresh" | "readAt">;

/** The whole QA loop for one case on one screen: the test outcome, and separately which steps have proof. */
export function ReleaseVerdictCard({ cases, loading, error, refresh, readAt, clipStorage = null }: CasesState & { clipStorage?: SystemStatus["clipStorage"] | null }) {
  const now = useNow();
  const funded = useMemo(() => cases.filter((c) => c.source === "store" && c.fundedOnchain), [cases]);
  const [pick, setPick] = useState<string | null>(null);
  const c = funded.find((x) => x.id === pick) ?? featuredCase(funded) ?? null;
  const v = c ? releaseVerdict(c) : null;
  const incomplete = v ? v.missing.length : 0;
  const order = c?.receipts.find((r) => r.kind === "x402_payment_received" && r.txHash) ?? null;

  return (
    <section className="card" aria-labelledby="verdict-title" aria-busy={loading}>
      <CardHead
        id="verdict-title"
        title="Release verdict"
        chip={
          v ? (
            v.evidence === "VERIFIED" ? (
              <Chip kind="verified">Evidence complete</Chip>
            ) : (
              <Chip kind="missing">Evidence incomplete · {incomplete}</Chip>
            )
          ) : error ? (
            <Chip kind="refused">Could not load</Chip>
          ) : loading ? undefined : (
            <Chip kind="missing">No funded case yet</Chip>
          )
        }
      />

      <div className="card-body gap-6!">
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
          <p className="text-ink-2">Loading the cases…</p>
        ) : error && !c ? (
          <div role="alert" className="notice is-fail">
            <TriangleAlert aria-hidden />
            <div className="grid justify-items-start gap-2">
              <p>
                Could not load the cases: <span className="break-words">{error}</span>
              </p>
              <button type="button" className="btn ghost btn-sm" onClick={refresh}>
                Retry
              </button>
            </div>
          </div>
        ) : !c || !v ? (
          <p className="text-ink-2">No order funded over x402 yet. The first paid order appears here with its outcome and evidence.</p>
        ) : (
          <>
            <div className="grid gap-2">
              <p className="label">Outcome · {OUTCOME_SHORT[v.outcome]}</p>
              <p className={`text-[clamp(1.25rem,1.1rem+0.8vw,1.625rem)] leading-snug font-semibold tracking-[-0.01em] ${v.outcome === "BLOCKED" ? "text-fail" : "text-ink"}`}>{v.headline}</p>
              <p className="text-[14px] text-ink-2">
                Evidence: {v.evidence === "VERIFIED" ? "complete, every step has its proof." : `incomplete, ${incomplete} ${incomplete === 1 ? "step has" : "steps have"} no proof yet (listed below).`}
              </p>
            </div>

            <dl className="rows">
              <div>
                <dt>Release</dt>
                <dd className="val">
                  <a href={c.releaseUrl} target="_blank" rel="noopener noreferrer" className="link block truncate font-mono text-[13px]" title={c.releaseUrl}>
                    {c.releaseUrl.replace(/^https?:\/\//, "")}
                  </a>
                </dd>
                <span aria-hidden />
              </div>
              <div>
                <dt>Task</dt>
                <dd className="val">{c.task}</dd>
                <span aria-hidden />
              </div>
              <div>
                <dt>Target</dt>
                <dd className="val">{targetLine(c.device)}</dd>
                <span aria-hidden />
              </div>
              <div>
                <dt>Funding origin</dt>
                <dd className="val">{ORIGIN_TEXT[v.origin]}</dd>
                <span aria-hidden />
              </div>
            </dl>

            <SlateBench key={`verdict-${c.id}`} benchCase={c} />

            <ol className="list" aria-label="Evidence, step by step">
              {v.steps.map((s) => (
                <li key={s.key} className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-start gap-x-3 gap-y-1.5">
                  <p className="text-[15px] text-ink">{s.label}</p>
                  <StepChip status={s.status} verifiedText={s.txHash ? "Verified on Celo" : s.key.startsWith("human") ? "Self proof recorded" : s.key.startsWith("run") ? "Recorded" : "Verified"} />
                  <p className="col-span-2 text-[13px] text-ink-2 [overflow-wrap:anywhere]">
                    {s.result && <span className={s.result === "fail" ? "text-fail" : "text-ink"}>Test {s.result === "fail" ? "failed" : "passed"}. </span>}
                    {s.detail}
                  </p>
                  {s.txHash && (
                    <div className="col-span-2 flex min-w-0 flex-wrap items-center gap-2">
                      <Hash value={s.txHash} href={txUrl(s.txHash)} />
                      <CopyButton value={s.txHash} />
                    </div>
                  )}
                </li>
              ))}
            </ol>

            {v.missing.length > 0 && (
              <div className="well">
                <p className="mb-2 font-semibold">Why the evidence is incomplete</p>
                <ul className="grid list-disc gap-1 pl-5 text-ink-2">
                  {v.missing.map((m) => (
                    <li key={m}>{m}</li>
                  ))}
                </ul>
              </div>
            )}

            <p className="text-[13px] text-ink-2">
              Built only from public evidence: <span className="font-mono">GET /api/cases</span> and Celo mainnet.{" "}
              {clipStorage === "private"
                ? "New recordings are stored privately and play only through short-lived links issued to the buyer who paid to unlock them."
                : "The recording is unlisted, not access-controlled: its link is only given to the buyer who paid to unlock it."}{" "}
              A step is verified only with a settled transaction, a tag-checked payout, or a recorded, Self-verified run.
            </p>
          </>
        )}
      </div>
      {c && <EvidenceFoot hash={order?.txHash ?? null} checked={readAt ? when(now, readAt) : null}>{order?.txHash ? <span>Order payment</span> : null}</EvidenceFoot>}
    </section>
  );
}

/** Every settled payment, labelled by funding origin, no wallet needed. */
export function PublicLedger({ cases, loading, error }: Pick<ReturnType<typeof useCases>, "cases" | "loading" | "error">) {
  const now = useNow();
  const rows = useMemo(() => publicLedger(cases.filter((c) => c.source === "store")), [cases]);
  const funded = cases.filter((c) => c.source === "store" && c.fundedOnchain);
  const buyers = new Set(funded.map((c) => c.requesterAgentAddress?.toLowerCase()).filter((a): a is string => Boolean(a) && !isTeamAddress(a)));
  const testers = new Set(rows.filter((r) => r.kind === "payout_transfer" && r.to && !isTeamAddress(r.to)).map((r) => r.to!.toLowerCase()));

  return (
    <section className="card" aria-label="Settled payments">
      <div className="card-head flex-wrap">
        <h3>
          {rows.length} settled {rows.length === 1 ? "payment" : "payments"}
        </h3>
        <span className="text-[13px] text-ink-2">
          Buyer wallets outside the team list: <span className="amount text-ink">{buyers.size}</span> · tester wallets outside the team list:{" "}
          <span className="amount text-ink">{testers.size}</span>
        </span>
      </div>
      <ul className="list card-body">
        {rows.length === 0 ? (
          <li className="text-[14px] text-ink-2">{loading ? "Loading…" : error ? `Could not load the cases: ${error}` : "No settled payments yet."}</li>
        ) : (
          rows.map((r) => (
            <li key={r.id} className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-start gap-x-3 gap-y-1.5">
              <div className="min-w-0">
                <p className="text-[15px] text-ink">
                  {r.title}
                  {r.run ? <span className="text-ink-2"> · {runName(r.run)}</span> : null}
                </p>
                <p className="truncate text-[13px] text-ink-2" title={r.caseTitle}>
                  {when(now, r.createdAt) ?? r.createdAt?.slice(0, 10)} · {r.caseTitle}
                </p>
              </div>
              <span className="amount text-[14px]">{r.amount ? formatToken(r.amount, r.token) : "No amount"}</span>
              <div className="col-span-2 flex min-w-0 flex-wrap items-center gap-2">
                <Chip kind="verified">Settled on Celo</Chip>
                {r.txHash && <Hash value={r.txHash} href={txUrl(r.txHash)} />}
                {r.txHash && <CopyButton value={r.txHash} />}
                {r.kind === "payout_transfer" && <AttributionChip verified={r.attributionVerified} />}
                {r.kind?.startsWith("x402") && <NotApplicable>x402, credited via PayTo</NotApplicable>}
              </div>
              <p className="col-span-2 text-[13px] text-ink-2">
                {r.origin === "team" ? ORIGIN_TEXT.team : ORIGIN_TEXT[r.origin]}
                {r.to && r.kind === "payout_transfer" ? (
                  <>
                    {" "}
                    · to <Hash value={r.to} />
                  </>
                ) : null}
              </p>
            </li>
          ))
        )}
      </ul>
    </section>
  );
}

"use client";

import { useRef, useState } from "react";
import type { Address } from "viem";

import { runName, Slate } from "@/components/bench/Slate";
import { ApiNotice, CardHead, Chip, CopyButton, Hash, TxRef } from "@/components/ui";
import type { ApiError, BenchCase, BenchRun } from "@/lib/bench-model";
import { formatToken, formatUnits, timecode, truncateMiddle, txUrl } from "@/lib/format";
import { buyerHeaders, paidError, payX402 } from "@/lib/client/wallet";

const asError = (e: unknown): ApiError => ({ ok: false, code: "INTERNAL", message: e instanceof Error ? e.message : String(e) });
const bodyError = (status: number, body: unknown): ApiError => paidError(status, body) as ApiError;

interface Report {
  orderId: string;
  submissionId: string;
  task: string;
  status: string;
  /** clipAccess "signed": private clip behind a short-lived link (clipUrlExpiresAt); "unlisted": legacy public URL. */
  recording: { clipUrl: string | null; clipAccess?: "signed" | "unlisted"; clipUrlExpiresAt?: string | null; durationSec: number; device: { platform: string; model?: string } };
  verdict: "pass" | "fail" | "blocked";
  failure: { atSec: number; timecode: string; label: string } | null;
  notes: string | null;
  payout: { status: string; token: string; payoutTxHash: string | null } | null;
}

interface PayoutView {
  status: string;
  tokenLabel: string;
  amountUsdt: string;
  receivedAtomic: string | null;
  swapTxHash: string | null;
  payoutTxHash: string | null;
  ripioUrl: string | null;
  error: { code: string; message: string } | null;
}

function OrderRow({ c, address, unlockPriceAtomic, orderPriceAtomic, asset, onChanged }: { c: BenchCase; address: Address; unlockPriceAtomic: string; orderPriceAtomic: string; asset: string; onChanged: () => void }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [report, setReport] = useState<Report | null>(null);
  const [payout, setPayout] = useState<PayoutView | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [lastTx, setLastTx] = useState<string | null>(null);
  const [clipNote, setClipNote] = useState<string | null>(null);
  /** One refresh per failure: set when a refresh starts, cleared once the new link loads. */
  const clipRetried = useRef(false);
  const resumeAt = useRef<number | null>(null);
  const run = c.after ?? c.before;
  const submitted = Boolean(run?.verdict);
  // State that survives a reload, read from the case's own mainnet receipts.
  const runTag = run?.label ? ` · ${run.label}` : "";
  const unlockedOnchain = c.receipts.some((r) => r.step === `X402 · UNLOCK${runTag}` && r.txHash);
  const paidReceipt = c.receipts.find((r) => r.step === `PAYOUT${runTag}` && r.txHash);
  const closed = c.status === "accepted" || c.status === "paid";

  async function unlock() {
    setBusy("unlock");
    setError(null);
    try {
      const orderId = latestOrderId(c);
      const h = await buyerHeaders(address, "unlock", orderId);
      const r = await payX402<{ ok: boolean; report: Report }>({ url: `/api/x402/results/${encodeURIComponent(orderId)}/unlock`, address, assetSymbol: asset, maxAtomic: unlockPriceAtomic, headers: h });
      if (r.ok && r.body?.report) {
        setReport(r.body.report);
        setLastTx(r.txHash);
      } else setError(bodyError(r.status, r.body));
    } catch (e) {
      setError(asError(e));
    }
    setBusy(null);
  }

  /**
   * A private clip's signed link lives 10 minutes. When the player fails on one
   * (expired → 403), re-read the report with the free buyer signature (no
   * payment is attempted here) and retry once with the fresh link.
   */
  async function refreshClip(video: HTMLVideoElement) {
    if (!report || report.recording.clipAccess !== "signed" || clipRetried.current) return;
    clipRetried.current = true;
    resumeAt.current = video.currentTime || null;
    setClipNote("Link expired, refreshing…");
    try {
      const h = await buyerHeaders(address, "unlock", report.orderId);
      const res = await fetch(`/api/x402/results/${encodeURIComponent(report.orderId)}/unlock`, { method: "POST", headers: { "content-type": "application/json", accept: "application/json", ...h } });
      const body = (await res.json().catch(() => null)) as { report?: Report } | null;
      if (res.ok && body?.report?.recording.clipUrl) {
        setReport(body.report);
        setClipNote(null);
      } else {
        setClipNote("Could not refresh the playback link.");
        setError(bodyError(res.status, body));
      }
    } catch (e) {
      setClipNote("Could not refresh the playback link.");
      setError(asError(e));
    }
  }

  function onClipLoaded(video: HTMLVideoElement) {
    clipRetried.current = false;
    if (resumeAt.current !== null) {
      video.currentTime = resumeAt.current;
      resumeAt.current = null;
    }
  }

  async function accept() {
    if (!report) return;
    setBusy("accept");
    setError(null);
    try {
      const h = await buyerHeaders(address, "accept", report.orderId, report.submissionId);
      const res = await fetch(`/api/orders/${encodeURIComponent(report.orderId)}/accept`, {
        method: "POST",
        headers: { "content-type": "application/json", ...h },
        body: JSON.stringify({ submissionId: report.submissionId }),
      });
      const body = (await res.json().catch(() => null)) as { payout?: PayoutView } | ApiError | null;
      if (body && "payout" in body && body.payout) setPayout(body.payout);
      if (!res.ok && res.status !== 202) setError(bodyError(res.status, body));
      onChanged();
    } catch (e) {
      setError(asError(e));
    }
    setBusy(null);
  }

  async function retest() {
    setBusy("retest");
    setError(null);
    try {
      const r = await payX402<{ ok: boolean }>({ url: "/api/x402/orders", body: { retestOfCaseId: c.id }, address, assetSymbol: asset, maxAtomic: orderPriceAtomic });
      if (r.ok) {
        setLastTx(r.txHash);
        onChanged();
      } else setError(bodyError(r.status, r.body));
    } catch (e) {
      setError(asError(e));
    }
    setBusy(null);
  }

  // The buyer's own slate after unlock: built from the unlocked report, never from guesses.
  const reportRun: BenchRun | null =
    report && run
      ? {
          ...run,
          verdict: report.verdict,
          durationSec: report.recording.durationSec,
          failure: report.failure ? { atSec: report.failure.atSec, label: report.failure.label } : null,
          locked: false,
          device: { ...run.device, model: report.recording.device.model ?? run.device.model },
        }
      : null;
  const reportRole = report ? (report.verdict === "pass" ? "Passed" : `${report.verdict === "blocked" ? "Blocked" : "Failed"}${report.failure ? ` @ ${report.failure.timecode}` : ""}`) : "";
  const retestOrdered = Boolean(c.after || c.retestCaseId);
  const reward = formatToken(c.rewardUsdt);

  const head = closed ? (
    paidReceipt?.txHash || payout?.payoutTxHash ? <Chip kind="verified">Tester paid on Celo</Chip> : <Chip kind="pending">Accepted · payout pending</Chip>
  ) : submitted ? (
    <Chip kind="pending">Run ready to review</Chip>
  ) : (
    <Chip kind="pending">Waiting for a tester</Chip>
  );

  return (
    <li className="grid min-w-0 gap-3">
      <div className="flex min-w-0 items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="truncate font-medium" title={c.title}>
            {c.title}
          </p>
          <p className="text-[13px] text-ink-2">
            <span className="font-mono" title={c.id}>
              {truncateMiddle(c.id, 10, 4)}
            </span>
            {run?.verdict ? ` · ${runName(run.label)} ${run.verdict}` : " · no run yet"}
          </p>
        </div>
        {head}
      </div>

      {submitted && !report && (
        <div className="grid gap-2">
          <button type="button" className="btn wide" disabled={Boolean(busy)} onClick={unlock}>
            {busy === "unlock"
              ? "Unlocking…"
              : unlockedOnchain || closed
                ? "View the recording · free"
                : `Unlock the recording · ${formatUnits(unlockPriceAtomic, 6)}`}
          </button>
          {!(unlockedOnchain || closed) && <p className="text-[13px] text-ink-2">Paid from your connected wallet over x402. You get the recording and the tester&apos;s failure report.</p>}
        </div>
      )}

      {report && (
        <div className="grid min-w-0 gap-3">
          {reportRun && <Slate run={reportRun} name={runName(run?.label)} story={{ role: reportRole, short: reportRole, tone: report.verdict === "pass" ? "pass" : "fail" }} isSample={false} showLockNote={false} />}
          {report.recording.clipUrl ? (
            <video
              src={report.recording.clipUrl}
              controls
              playsInline
              preload="metadata"
              className="w-full max-w-sm rounded-lg bg-black"
              onError={(e) => void refreshClip(e.currentTarget)}
              onLoadedMetadata={(e) => onClipLoaded(e.currentTarget)}
            />
          ) : (
            <span className="text-[13px] text-ink-2">This recording is private and the server cannot create a playback link right now.</span>
          )}
          {clipNote && <span className="text-[13px] text-ink-2">{clipNote}</span>}
          <span className="text-[13px] text-ink-2">
            {report.recording.device.model ?? report.recording.device.platform} · {timecode(report.recording.durationSec)}
            {report.notes ? ` · ${report.notes}` : ""}
          </span>
          <span className="text-[12px] text-ink-3">
            {report.recording.clipAccess === "signed"
              ? "Private: the recording plays only through a short-lived link issued to the buyer who paid to unlock it."
              : "Unlisted: the link is only given to the buyer who paid to unlock it; it is not access-controlled."}
          </span>
        </div>
      )}

      {report && !payout && !closed && (
        <div className="grid gap-2">
          <p className="text-[14px] text-ink-2">
            Accepting pays the tester <span className="amount text-ink">{reward}</span> from PocketLab&apos;s Altana wallet. It can&apos;t be undone.
          </p>
          <button type="button" className="btn wide" disabled={Boolean(busy)} onClick={accept}>
            {busy === "accept" ? "Paying the tester…" : `Accept and pay the tester ${reward}`}
          </button>
        </div>
      )}

      {payout && (
        <dl className="rows well">
          <div>
            <dt>Tester payout</dt>
            <dd className="val">
              {payout.status} · <span className="amount">{formatUnits(payout.amountUsdt, 6)} USD₮</span> to {payout.tokenLabel}
            </dd>
            <span aria-hidden />
          </div>
          {payout.swapTxHash && (
            <div>
              <dt>Textile swap</dt>
              <dd className="val">
                <TxRef hash={payout.swapTxHash} />
              </dd>
              <CopyButton value={payout.swapTxHash} />
            </div>
          )}
          {payout.payoutTxHash && (
            <div>
              <dt>Transfer</dt>
              <dd className="val">
                <TxRef hash={payout.payoutTxHash} />
              </dd>
              <CopyButton value={payout.payoutTxHash} />
            </div>
          )}
          {payout.error && (
            <div>
              <dt>Error</dt>
              <dd className="val text-fail">{payout.error.message}</dd>
              <span aria-hidden />
            </div>
          )}
        </dl>
      )}

      {!payout && paidReceipt?.txHash && (
        <p className="flex min-w-0 flex-wrap items-center gap-2 text-[13px] text-ink-2">
          Tester paid{paidReceipt.amount ? <span className="amount text-ink">{` ${formatUnits(paidReceipt.amount, 6)} ${paidReceipt.token === "USDT" || !paidReceipt.token ? "USD₮" : paidReceipt.token}`}</span> : ""}
          <Hash value={paidReceipt.txHash} href={txUrl(paidReceipt.txHash)} />
          <CopyButton value={paidReceipt.txHash} />
        </p>
      )}

      {c.before && (
        <p className="text-[13px] text-ink-2">
          {retestOrdered
            ? "Retest ordered from the same person."
            : closed
              ? `Retest available: the same person runs it again for ${formatUnits(orderPriceAtomic, 6)}.`
              : "A retest becomes available after you accept this run."}
        </p>
      )}
      {c.before && !c.after && closed && (
        <button type="button" className="btn ghost btn-sm justify-self-start" disabled={Boolean(busy)} onClick={retest}>
          {busy === "retest" ? "Ordering…" : `Order a retest · ${formatUnits(orderPriceAtomic, 6)}`}
        </button>
      )}

      {lastTx && (
        <p className="flex min-w-0 flex-wrap items-center gap-2 text-[13px] text-ink-2">
          <Chip kind="verified">Paid on Celo</Chip>
          <Hash value={lastTx} href={txUrl(lastTx)} />
          <CopyButton value={lastTx} />
        </p>
      )}
      {error && <ApiNotice error={error} />}
    </li>
  );
}

/** The order a buyer unlocks and accepts: the retest once there is one, else the original. */
function latestOrderId(c: BenchCase): string {
  return c.retestCaseId ?? c.id;
}

export function MyOrders({ cases, address, unlockPriceAtomic, orderPriceAtomic, asset, onChanged }: { cases: BenchCase[]; address: Address; unlockPriceAtomic: string; orderPriceAtomic: string; asset: string; onChanged: () => void }) {
  const mine = cases.filter((c) => c.requesterAgentAddress?.toLowerCase() === address.toLowerCase());
  return (
    <section className="card min-w-0">
      <CardHead title={`My orders · ${mine.length}`} />
      {mine.length === 0 ? (
        <p className="card-body text-[14px] text-ink-2">
          Orders paid from <Hash value={address} /> show up here.
        </p>
      ) : (
        <ul className="list card-body">
          {mine.map((c) => (
            <OrderRow key={`${c.id}:${(c.after ?? c.before)?.id ?? "none"}`} c={c} address={address} unlockPriceAtomic={unlockPriceAtomic} orderPriceAtomic={orderPriceAtomic} asset={asset} onChanged={onChanged} />
          ))}
        </ul>
      )}
    </section>
  );
}

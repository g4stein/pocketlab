"use client";

import { useRef, useState } from "react";
import type { Address } from "viem";

import { runName, Slate } from "@/components/bench/Slate";
import { ApiNotice, CardHead, Chip, CopyButton, Hash, TxRef } from "@/components/ui";
import type { ApiError, BenchCase, BenchRun } from "@/lib/bench-model";
import { formatToken, formatUnits, timecode, truncateMiddle, txUrl } from "@/lib/format";
import { buyerHeaders, isUserRejection, paidError, payX402 } from "@/lib/client/wallet";

/** A declined wallet prompt reads as one plain sentence, not viem's full error dump. */
const asError = (e: unknown): ApiError =>
  isUserRejection(e)
    ? { ok: false, code: "INTERNAL", message: "You declined in your wallet. Nothing was signed or charged." }
    : { ok: false, code: "INTERNAL", message: e instanceof Error ? e.message.split("\n")[0].slice(0, 300) : String(e) };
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

type RunLabel = "RUN #01" | "RUN #02";
const isRetestLabel = (l: RunLabel) => l === "RUN #02";

/**
 * One row per run. Run #01 is the original order, Run #02 its post-fix retest
 * (its own order, id `c.retestCaseId`). Each row unlocks, plays and accepts its
 * own order only, so a retest still waiting for the tester never borrows Run #01.
 */
function OrderRow({
  c,
  run,
  label,
  orderId,
  address,
  unlockPriceAtomic,
  orderPriceAtomic,
  asset,
  onChanged,
}: {
  c: BenchCase;
  run: BenchRun | null;
  label: RunLabel;
  orderId: string;
  address: Address;
  unlockPriceAtomic: string;
  orderPriceAtomic: string;
  asset: string;
  onChanged: () => void;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [report, setReport] = useState<Report | null>(null);
  const [payout, setPayout] = useState<PayoutView | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [lastTx, setLastTx] = useState<string | null>(null);
  const [clipNote, setClipNote] = useState<string | null>(null);
  /** One refresh per failure: set when a refresh starts, cleared once the new link loads. */
  const clipRetried = useRef(false);
  const resumeAt = useRef<number | null>(null);
  const submitted = Boolean(run?.verdict);
  // State that survives a reload, read from this run's own mainnet receipts.
  const runTag = ` · ${label}`;
  const unlockedOnchain = c.receipts.some((r) => r.step === `X402 · UNLOCK${runTag}` && r.txHash);
  const paidReceipt = c.receipts.find((r) => r.step === `PAYOUT${runTag}` && r.txHash);
  // c.status is the retest's once one exists; each run carries its own order's status.
  const status = run?.caseStatus ?? (isRetestLabel(label) || !c.retestCaseId ? c.status : paidReceipt ? "paid" : "submitted");
  const closed = status === "accepted" || status === "paid";
  const isRetest = isRetestLabel(label);

  async function unlock() {
    setBusy("unlock");
    setError(null);
    try {
      // The free re-read signature only helps a buyer who already paid; a first unlock goes straight to the
      // payment (one wallet approval, not two). If the receipt check is wrong, the server still recognises
      // the earlier unlock and cancels the payment unsettled.
      const h = unlockedOnchain || closed ? await buyerHeaders(address, "unlock", orderId) : undefined;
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
  const retestOrdered = Boolean(c.retestCaseId);
  const reward = formatToken(c.rewardUsdt);

  const head = closed ? (
    paidReceipt?.txHash || payout?.payoutTxHash ? <Chip kind="verified">Tester paid on Celo</Chip> : <Chip kind="pending">Accepted · payout pending</Chip>
  ) : submitted ? (
    <Chip kind="pending">Run ready to review</Chip>
  ) : (
    <Chip kind="pending">{isRetest ? "Waiting for the same tester" : "Waiting for a tester"}</Chip>
  );

  return (
    <li className="grid min-w-0 gap-3">
      <div className="flex min-w-0 items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="truncate font-medium" title={c.title}>
            {isRetest ? `Retest · ${c.title}` : c.title}
          </p>
          <p className="text-[13px] text-ink-2">
            <span className="font-mono" title={orderId}>
              {truncateMiddle(orderId, 10, 4)}
            </span>
            {` · ${runName(label)} `}
            {run?.verdict ?? "not recorded yet"}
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
          {reportRun && <Slate run={reportRun} name={runName(label)} story={{ role: reportRole, short: reportRole, tone: report.verdict === "pass" ? "pass" : "fail" }} isSample={false} showLockNote={false} />}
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

      {!isRetest && c.before && (
        <p className="text-[13px] text-ink-2">
          {retestOrdered
            ? "Retest ordered from the same person: see Run #02."
            : closed
              ? `Optional retest: after a fix, the same person runs the task again for ${formatUnits(orderPriceAtomic, 6)}.`
              : "A retest becomes available after you accept this run."}
        </p>
      )}
      {!isRetest && c.before && !retestOrdered && closed && (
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

/** Run #01 (the original order), then Run #02 (its retest order) once one was ordered. */
function rowsFor(c: BenchCase): { run: BenchRun | null; label: RunLabel; orderId: string }[] {
  const rows: { run: BenchRun | null; label: RunLabel; orderId: string }[] = [{ run: c.before, label: "RUN #01", orderId: c.id }];
  if (c.retestCaseId) rows.push({ run: c.after, label: "RUN #02", orderId: c.retestCaseId });
  return rows;
}

export function MyOrders({ cases, address, unlockPriceAtomic, orderPriceAtomic, asset, onChanged }: { cases: BenchCase[]; address: Address; unlockPriceAtomic: string; orderPriceAtomic: string; asset: string; onChanged: () => void }) {
  const mine = cases.filter((c) => c.requesterAgentAddress?.toLowerCase() === address.toLowerCase());
  return (
    <section className="card min-w-0">
      <CardHead title={`My orders · ${mine.reduce((n, c) => n + (c.retestCaseId ? 2 : 1), 0)}`} />
      {mine.length === 0 ? (
        <p className="card-body text-[14px] text-ink-2">
          Orders paid from <Hash value={address} /> show up here.
        </p>
      ) : (
        <ul className="list card-body">
          {mine.flatMap((c) =>
            rowsFor(c).map((r) => (
              <OrderRow
                key={`${r.orderId}:${r.run?.id ?? "none"}`}
                c={c}
                run={r.run}
                label={r.label}
                orderId={r.orderId}
                address={address}
                unlockPriceAtomic={unlockPriceAtomic}
                orderPriceAtomic={orderPriceAtomic}
                asset={asset}
                onChanged={onChanged}
              />
            )),
          )}
        </ul>
      )}
    </section>
  );
}

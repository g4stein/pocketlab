"use client";

import { Wallet } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { Address } from "viem";

import { ApiNotice, CardHead, Status, TxRef } from "@/components/ui";
import type { ApiError, BenchCase } from "@/lib/bench-model";
import { X402_ASSETS } from "@/lib/celo-config";
import { formatUnits, timecode, truncateMiddle } from "@/lib/format";
import { buyerHeaders, paidError, payX402, stablecoinBalances, type useInjectedWallet } from "@/lib/client/wallet";

type WalletApi = ReturnType<typeof useInjectedWallet>;

const asError = (e: unknown): ApiError => ({ ok: false, code: "INTERNAL", message: e instanceof Error ? e.message : String(e) });
const bodyError = (status: number, body: unknown): ApiError => paidError(status, body) as ApiError;

/** Wallet connection, Celo network check and the stablecoin the buyer pays with. */
export function WalletCard({ wallet, asset, onAsset, priceAtomic }: { wallet: WalletApi; asset: string; onAsset: (s: string) => void; priceAtomic: string }) {
  const { state, error, connect, switchToCelo, onCelo } = wallet;
  const [balances, setBalances] = useState<Record<string, bigint> | null>(null);
  const address = state.status === "connected" ? state.address : null;

  useEffect(() => {
    if (!address || !onCelo) return;
    let alive = true;
    stablecoinBalances(address).then((b) => {
      if (!alive) return;
      setBalances(b);
      const enough = X402_ASSETS.find((a) => (b[a.symbol] ?? BigInt(0)) >= BigInt(priceAtomic));
      if (enough) onAsset(enough.symbol);
    });
    return () => {
      alive = false;
    };
  }, [address, onCelo, priceAtomic, onAsset]);

  return (
    <section className="card min-w-0">
      <CardHead no="W" title="Buyer wallet" aside={<Status tone={onCelo ? "ok" : state.status === "connected" ? "warn" : "idle"}>{onCelo ? "Celo 42220" : state.status === "connected" ? "Wrong network" : "Not connected"}</Status>} />
      <div className="grid gap-3 p-5 sm:p-6">
        {state.status === "unavailable" && (
          <p className="text-[14px] text-ink-2">No browser wallet found. Open this page in MetaMask, Trust Wallet or Valora (their built-in browser), or install a wallet extension. Agents can pay with x402 directly: see the command below the form.</p>
        )}
        {(state.status === "disconnected" || state.status === "connecting") && (
          <button type="button" className="btn w-full" onClick={connect} disabled={state.status === "connecting"}>
            <Wallet className="ic" aria-hidden strokeWidth={1.5} />
            {state.status === "connecting" ? "Connecting…" : "Connect wallet"}
          </button>
        )}
        {state.status === "connected" && (
          <>
            <div className="font-mono text-[13px]" title={state.address}>
              {truncateMiddle(state.address, 6, 4)}
            </div>
            {!onCelo && (
              <button type="button" className="btn w-full" onClick={switchToCelo}>
                Switch to Celo mainnet
              </button>
            )}
            {onCelo && (
              <div role="radiogroup" aria-label="Pay with" className="grid gap-2">
                {X402_ASSETS.map((a) => {
                  const bal = balances?.[a.symbol];
                  const short = bal !== undefined && bal < BigInt(priceAtomic);
                  return (
                    <button
                      key={a.symbol}
                      type="button"
                      role="radio"
                      aria-checked={asset === a.symbol}
                      onClick={() => onAsset(a.symbol)}
                      className={`flex items-center justify-between rounded-xl border px-4 py-2 text-left text-[14px] ${asset === a.symbol ? "border-accent bg-bg-2" : "border-line"}`}
                    >
                      <span>{a.displaySymbol}</span>
                      <span className={`font-mono text-[13px] ${short ? "text-fail" : "text-ink-2"}`}>{bal === undefined ? "…" : `${formatUnits(bal, 6)} held`}</span>
                    </button>
                  );
                })}
              </div>
            )}
            <p className="text-[13px] text-ink-2">Your wallet only signs a payment authorization. The Celo x402 facilitator settles it and pays the gas, so you need no CELO.</p>
          </>
        )}
        {error && <ApiNotice error={{ ok: false, code: "INTERNAL", message: error }} />}
      </div>
    </section>
  );
}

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

  return (
    <li className="grid gap-3 p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="truncate font-medium">{c.title}</div>
          <div className="text-[13px] text-ink-3">
            {c.id} · {c.status}
            {run?.verdict ? ` · ${run.label} ${run.verdict}` : " · waiting for a tester"}
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          {submitted && !report && (
            <button type="button" className="btn btn-sm" disabled={Boolean(busy)} onClick={unlock}>
              {busy === "unlock"
                ? "Unlocking…"
                : unlockedOnchain || closed
                  ? "View report · free"
                  : `Unlock report · ${formatUnits(unlockPriceAtomic, 6)}`}
            </button>
          )}
          {report && !payout && !closed && (
            <button type="button" className="btn btn-sm" disabled={Boolean(busy)} onClick={accept}>
              {busy === "accept" ? "Paying tester…" : "Accept & pay tester"}
            </button>
          )}
          {c.before && !c.after && (c.status === "accepted" || c.status === "paid") && (
            <button type="button" className="btn ghost btn-sm" disabled={Boolean(busy)} onClick={retest}>
              {busy === "retest" ? "Ordering…" : `Order retest · ${formatUnits(orderPriceAtomic, 6)}`}
            </button>
          )}
        </div>
      </div>

      {report && (
        <div className="src-card swap max-w-none! grid gap-2">
          <span className="src-path">
            {report.verdict.toUpperCase()}
            {report.failure ? ` @ ${report.failure.timecode} · ${report.failure.label}` : ""}
          </span>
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

      {payout && (
        <div className="src-card swap max-w-none! grid gap-1 text-[13px]">
          <span className="src-path">Tester payout · {payout.status}</span>
          <span>
            {formatUnits(payout.amountUsdt, 6)} USD₮ → {payout.tokenLabel}
          </span>
          {payout.swapTxHash && (
            <span>
              Textile swap <TxRef hash={payout.swapTxHash} compact />
            </span>
          )}
          {payout.payoutTxHash && (
            <span>
              Transfer <TxRef hash={payout.payoutTxHash} compact />
            </span>
          )}
          {payout.error && <span className="text-fail">{payout.error.message}</span>}
        </div>
      )}

      {!payout && paidReceipt?.txHash && (
        <span className="text-[13px] text-ink-2">
          Tester paid{paidReceipt.amount ? ` ${formatUnits(paidReceipt.amount, 6)} ${paidReceipt.token === "USDT" || !paidReceipt.token ? "USD₮" : paidReceipt.token}` : ""} <TxRef hash={paidReceipt.txHash} compact />
        </span>
      )}

      {lastTx && (
        <span className="text-[13px] text-ink-2">
          Paid <TxRef hash={lastTx} compact />
        </span>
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
      <CardHead no="M" title="My orders" aside={<Status tone="idle">{mine.length}</Status>} />
      {mine.length === 0 ? (
        <p className="p-5 text-[14px] text-ink-3 sm:p-6">Orders paid from {truncateMiddle(address, 6, 4)} show up here.</p>
      ) : (
        <ul className="grid grid-cols-[minmax(0,1fr)] divide-y divide-line">
          {mine.map((c) => (
            <OrderRow key={`${c.id}:${(c.after ?? c.before)?.id ?? "none"}`} c={c} address={address} unlockPriceAtomic={unlockPriceAtomic} orderPriceAtomic={orderPriceAtomic} asset={asset} onChanged={onChanged} />
          ))}
        </ul>
      )}
    </section>
  );
}

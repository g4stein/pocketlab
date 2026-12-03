"use client";

import { Power } from "lucide-react";
import { useState } from "react";

import { GuardrailIllo } from "@/components/illos/PocketIllos";
import { Illo } from "@/components/illos/Illo";
import { ApiNotice, CardHead, ProofNote, Status, TxRef } from "@/components/ui";
import { useSystemStatus } from "@/components/status/StatusProvider";
import type { AltanaOverCapResponse, AltanaProofPublic, AltanaSessionPublic, ApiError } from "@/lib/bench-model";
import { postJson } from "@/lib/client/api";
import { useClockEpoch, useNow } from "@/lib/client/use-clock";
import { TOKENS } from "@/lib/celo-config";
import { addressUrl, countdown, formatToken, formatUnits, truncateMiddle } from "@/lib/format";
import { ALTANA_REVOKE_DEMO } from "@/lib/repo-refs";

/** Calibration values. Labeled "simulated" everywhere they appear. */
const PREVIEW = {
  capAtomic: BigInt(5_000_000),
  spentAtomic: BigInt(2_010_000),
  overCapAttemptAtomic: BigInt(4_000_000),
  ttlSec: 72 * 3600,
  allowlist: ["USD₮", "LimitOrderReactor"],
};

type SimEvent = { text: string } | null;
const fmt = (v: bigint) => formatUnits(v, 6, 2);

export function Guardrails({ mode, session }: { mode: "preview" | "live"; session: AltanaSessionPublic | null }) {
  const now = useNow();
  const epoch = useClockEpoch();
  const [guardOpen, setGuardOpen] = useState(false);
  const [simRevoked, setSimRevoked] = useState(false);
  const [simEvent, setSimEvent] = useState<SimEvent>(null);
  const [attempt, setAttempt] = useState(BigInt(0));
  const [notice, setNotice] = useState<ApiError | null>(null);
  const [busy, setBusy] = useState(false);
  const [liveProof, setLiveProof] = useState<{ proof: AltanaProofPublic; fresh: boolean } | null>(null);
  const { refresh } = useSystemStatus();

  const isPreview = mode === "preview";
  const usdtCap = session?.spendCaps.find((c) => c.tokenLabel === "USD₮");
  const cap = isPreview ? PREVIEW.capAtomic : BigInt(usdtCap?.limit ?? "0");
  const spent = isPreview ? PREVIEW.spentAtomic : BigInt(session?.spentTodayUsdt ?? "0");
  const allowlist = isPreview ? PREVIEW.allowlist : (session?.allowlist.map((a) => a.label) ?? []);
  const expiryMs = isPreview ? (epoch ? epoch + PREVIEW.ttlSec * 1000 : 0) : (session?.expiry ?? 0) * 1000;
  const remainingSec = now && expiryMs ? (expiryMs - now) / 1000 : null;
  const revoked = isPreview ? simRevoked : session?.status === "revoked";
  const noSession = !isPreview && !session;
  const headroom = cap > spent ? cap - spent : BigInt(0);
  const pct = (v: bigint) => (cap > BigInt(0) ? Math.min(1, Number((v * BigInt(10000)) / cap) / 10000) : 0);

  /** Live: the server asks the Altana relay to simulate the payment. Nothing is broadcast. */
  async function live(action: "overcap" | "blocked-payment") {
    setBusy(true);
    const r = await postJson<AltanaOverCapResponse>(`/api/altana/${action}`);
    setBusy(false);
    if (r.ok) {
      setNotice(null);
      setLiveProof({ proof: r.data.proof, fresh: r.data.freshness === "fresh" });
      if (r.data.freshness === "fresh") refresh();
    } else {
      setNotice(r.error);
      if (r.error.proof) setLiveProof({ proof: r.error.proof, fresh: true });
    }
  }

  function overCap() {
    setNotice(null);
    if (!isPreview) return void live("overcap");
    setAttempt(PREVIEW.overCapAttemptAtomic);
    setSimEvent({ text: `Reverted: ${fmt(PREVIEW.overCapAttemptAtomic)} USD₮ is over the ${fmt(headroom)} USD₮ headroom. Simulated.` });
  }
  function revoke() {
    setNotice(null);
    // Live revokes never run from this page: the owner script sends the tx and the server verifies it.
    if (!isPreview) return;
    setSimRevoked(true);
    setGuardOpen(false);
    setAttempt(BigInt(0));
    setSimEvent({ text: "Session key revoked. Simulated, no transaction sent." });
  }
  function blockedPayment() {
    setNotice(null);
    if (!isPreview) return void live("blocked-payment");
    setSimEvent({ text: "Payment refused: the session key is revoked, so the agent is stopped. Simulated." });
  }
  function reset() {
    setSimRevoked(false);
    setGuardOpen(false);
    setAttempt(BigInt(0));
    setSimEvent(null);
    setNotice(null);
  }

  const state = revoked
    ? { tone: "bad" as const, text: isPreview ? "Revoked · simulated" : "Revoked onchain" }
    : noSession
      ? { tone: "idle" as const, text: "No session" }
      : session?.status === "expired"
        ? { tone: "bad" as const, text: "Expired" }
        : { tone: "ok" as const, text: isPreview ? "Armed · simulated" : "Armed" };

  return (
    <div className="grid gap-4">
      <div className="frame">
        <Illo label="Isometric guardrails: a spend cap gauge, two allowlisted contracts and a revoke switch under a lifting guard.">
          <GuardrailIllo />
        </Illo>
      </div>

      <section aria-label="Altana session controls" className="card">
        <CardHead title="Altana session key" aside={<Status tone={state.tone}>{state.text}</Status>} />
        <div className="grid gap-6 p-6 md:grid-cols-[minmax(0,1fr)_220px]">
          <div className="grid min-w-0 gap-6">
            {noSession ? (
              <p className="rounded-xl border border-dashed border-line-2 p-4 text-[15px] text-ink-2">
                No Altana session is stored yet. <code className="font-mono text-[13px]">npm run altana:setup -- --send --sync</code> records its public key, caps, allowlist and expiry here.
              </p>
            ) : (
              <div className="is-live">
                <div className="flex items-end justify-between gap-4">
                  <div>
                    <p className="label">Spent today / cap</p>
                    <p className="score mt-2">
                      {fmt(spent)} <span className="text-ink-3">/ {fmt(cap)} USD₮</span>
                    </p>
                  </div>
                  <div className="text-right">
                    <p className="label">Headroom</p>
                    <p className="mt-2 font-mono text-[15px] tabular-nums">{fmt(headroom)}</p>
                  </div>
                </div>
                <span className="meter relative h-2!" aria-hidden>
                  <i style={{ ["--v" as string]: pct(spent) }} />
                  {attempt > BigInt(0) && (
                    <i
                      className="absolute inset-y-0 bg-fail!"
                      style={{ left: `${pct(spent) * 100}%`, width: `${(1 - pct(spent)) * 100}%`, transform: "none" }}
                    />
                  )}
                </span>
              </div>
            )}

            <div className="grid grid-cols-2 gap-4">
              <div>
                <p className="label">Contract allowlist</p>
                <ul className="pills mt-2">
                  {allowlist.length ? allowlist.map((a) => <li key={a} className="pill-mono">{a}</li>) : <li className="text-ink-3">—</li>}
                </ul>
              </div>
              <div>
                <p className="label">Expires in</p>
                <p className={`mt-2 font-mono text-[20px] tabular-nums ${revoked ? "text-ink-3 line-through" : ""}`}>{remainingSec === null ? "--:--:--" : countdown(remainingSec)}</p>
              </div>
            </div>

            <div className="ctas">
              <button type="button" className="btn ghost btn-sm" onClick={overCap} disabled={busy || revoked || noSession}>
                {isPreview ? "Simulate over-cap payment" : "Try over-cap payment"}
              </button>
              <button type="button" className="btn ghost btn-sm" onClick={blockedPayment} disabled={busy || !revoked}>
                Test blocked payment
              </button>
              {isPreview && (simRevoked || simEvent) && (
                <button type="button" className="btn ghost btn-sm" onClick={reset}>
                  Reset
                </button>
              )}
            </div>
            {simEvent && (
              <p key={simEvent.text} role="status" className="src-card swap max-w-none! border-fail/40! bg-fail-tint! text-[15px] text-ink">
                {simEvent.text}
              </p>
            )}
            {notice && !(liveProof && notice.proof) && <ApiNotice error={notice} />}
            {!isPreview && liveProof && <ProofNote proof={liveProof.proof} fresh={liveProof.fresh} />}
            {!isPreview && !liveProof && session?.overCapProof && <ProofNote proof={session.overCapProof} />}
            {!isPreview && !liveProof && session?.postRevokeProof && <ProofNote proof={session.postRevokeProof} />}
            {!isPreview && session && (
              <dl className="grid gap-2 text-[14px]">
                <div className="flex flex-wrap items-center gap-3">
                  <dt className="label w-20">Wallet</dt>
                  <dd>
                    <a href={addressUrl(session.walletAddress) ?? undefined} target="_blank" rel="noopener noreferrer" className="font-mono text-[13px] underline decoration-line-2 underline-offset-3">
                      {truncateMiddle(session.walletAddress, 6, 4)}
                    </a>
                  </dd>
                </div>
                <div className="flex flex-wrap items-center gap-3">
                  <dt className="label w-20">Caps</dt>
                  <dd className="min-w-0 flex-1 font-mono text-[12px] text-ink-2">
                    {session.spendCaps
                      .map((c) => {
                        const t = Object.values(TOKENS).find((x) => x.address.toLowerCase() === c.token.toLowerCase());
                        return t ? formatToken(c.limit, t.symbol, t.decimals > 2 ? 2 : 0) : `${c.tokenLabel} ${c.limit}`;
                      })
                      .join(" · ")}{" "}
                    / {session.spendCaps[0]?.period ?? "day"}
                  </dd>
                </div>
                <div className="flex flex-wrap items-center gap-3">
                  <dt className="label w-20">Grant tx</dt>
                  <dd>
                    <TxRef hash={session.grantTxHash} compact />
                  </dd>
                </div>
                {session.revokeTxHash && (
                  <div className="flex flex-wrap items-center gap-3">
                    <dt className="label w-20">Revoke tx</dt>
                    <dd>
                      <TxRef hash={session.revokeTxHash} compact />
                    </dd>
                  </div>
                )}
              </dl>
            )}
            {!isPreview && (
              <div className="grid gap-2 rounded-xl border border-line p-4 text-[14px]">
                <p className="label">Revoke demo · {ALTANA_REVOKE_DEMO.date} · same wallet, throwaway key</p>
                <p className="flex flex-wrap items-center gap-x-4 gap-y-1">
                  <span>Grant <TxRef hash={ALTANA_REVOKE_DEMO.grantTx} compact /></span>
                  <span>Use <TxRef hash={ALTANA_REVOKE_DEMO.useTx} compact /></span>
                  <span>Revoke <TxRef hash={ALTANA_REVOKE_DEMO.revokeTx} compact /></span>
                </p>
                <ul className="grid gap-0.5 text-[13px] text-ink-2">
                  {ALTANA_REVOKE_DEMO.refusals.map((r) => (
                    <li key={r}>✕ {r}</li>
                  ))}
                </ul>
                <p className="text-[13px] text-ink-3">The live payout session above stays armed so testers keep getting paid.</p>
              </div>
            )}
          </div>

          {/* Guarded kill-switch */}
          <div className="grid content-start gap-3 rounded-2xl border border-line bg-bg-2 p-4">
            <p className="label">Kill switch</p>
            <div className="relative h-36 overflow-hidden rounded-xl">
              <button
                type="button"
                disabled={!guardOpen || revoked || busy || !isPreview}
                onClick={revoke}
                className="btn danger h-full! w-full flex-col gap-2! rounded-xl! whitespace-normal disabled:opacity-85"
              >
                <Power size={22} aria-hidden />
                {revoked ? "Revoked" : isPreview ? "Revoke Altana session" : "Revoke from owner script"}
              </button>
              <button
                type="button"
                aria-label={guardOpen ? "Close safety guard" : "Lift safety guard"}
                aria-expanded={guardOpen}
                disabled={revoked}
                onClick={() => setGuardOpen((o) => !o)}
                className="absolute inset-0 flex items-end justify-center rounded-xl border border-fail/50 bg-[color-mix(in_srgb,var(--fail)_18%,transparent)] pb-3 text-[13px] font-medium text-ink transition-transform duration-300 ease-[var(--ease)] disabled:hidden"
                style={{ transform: guardOpen ? "translateY(-78%)" : "none" }}
              >
                <span className="rounded-full bg-card px-3 py-1">{guardOpen ? "Close guard" : "Lift guard"}</span>
              </button>
            </div>
            <p className="text-[13px] leading-snug text-ink-2">
              {isPreview ? (
                "Preview: runs in your browser. No transaction is sent."
              ) : revoked ? (
                <>
                  Revoked onchain in <TxRef hash={session?.revokeTxHash} compact />
                </>
              ) : (
                <>
                  Live: the revoke needs the owner key, so it runs from <code className="font-mono text-[12px]">npm run altana:revoke -- --send --sync</code>. The server checks the tx on Celo before showing it.
                </>
              )}
            </p>
          </div>
        </div>
      </section>
    </div>
  );
}

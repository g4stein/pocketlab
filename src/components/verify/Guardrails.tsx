"use client";

import { Ban, Power } from "lucide-react";
import { useState } from "react";

import { ApiNotice, CardHead, Chip, CopyButton, Hash, ProofNote, TxRef } from "@/components/ui";
import { useSystemStatus } from "@/components/status/StatusProvider";
import type { AltanaOverCapResponse, AltanaProofPublic, AltanaSessionPublic, ApiError } from "@/lib/bench-model";
import { postJson } from "@/lib/client/api";
import { useClockEpoch, useNow } from "@/lib/client/use-clock";
import { TOKENS } from "@/lib/celo-config";
import { addressUrl, countdown, formatToken, formatUnits } from "@/lib/format";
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
  const share = cap > BigInt(0) ? Math.min(1, Number((spent * BigInt(10000)) / cap) / 10000) : 0;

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
    setSimEvent({ text: `Refused: ${fmt(PREVIEW.overCapAttemptAtomic)} USD₮ is more than the ${fmt(headroom)} USD₮ left under the cap. Simulated.` });
  }
  function revoke() {
    setNotice(null);
    // Live revokes never run from this page: the owner script sends the tx and the server verifies it.
    if (!isPreview) return;
    setSimRevoked(true);
    setGuardOpen(false);
    setSimEvent({ text: "Session key revoked. Simulated, no transaction sent." });
  }
  function blockedPayment() {
    setNotice(null);
    if (!isPreview) return void live("blocked-payment");
    setSimEvent({ text: "Refused: the session key is revoked, so the agent cannot pay. Simulated." });
  }

  const chip = revoked ? (
    <Chip kind="refused">{isPreview ? "Revoked · simulated" : "Revoked on Celo"}</Chip>
  ) : noSession ? (
    <Chip kind="missing">No session</Chip>
  ) : session?.status === "expired" ? (
    <Chip kind="refused">Expired</Chip>
  ) : isPreview ? (
    <Chip kind="missing">Simulated</Chip>
  ) : session?.grantTxHash ? (
    <Chip kind="verified">Armed on Celo</Chip>
  ) : (
    <Chip kind="unknown">Armed · grant tx not recorded</Chip>
  );

  const proofs = !isPreview ? (liveProof ? [liveProof.proof] : [session?.overCapProof, session?.postRevokeProof].filter((x): x is AltanaProofPublic => Boolean(x))) : [];

  return (
    <div className="grid min-w-0 gap-6">
      <section aria-label="Altana session limits" className="card">
        <CardHead title="PocketLab's payout session key" chip={chip} level={3} />
        <div className="card-body">
          {noSession ? (
            <p className="well well-dashed text-ink-2">
              No Altana session is stored yet. <code className="font-mono text-[13px]">npm run altana:setup -- --send --sync</code> records its public key, caps, allowlist and expiry
              here.
            </p>
          ) : (
            <div className="grid gap-2">
              <div className="flex flex-wrap items-baseline justify-between gap-3">
                <p>
                  <span className="label block">Spent today</span>
                  <span className="amount text-[22px]">{fmt(spent)}</span> <span className="text-ink-2">of {fmt(cap)} USD₮</span>
                </p>
                <p className="text-right">
                  <span className="label block">Left under the cap</span>
                  <span className="amount text-[18px]">{fmt(headroom)} USD₮</span>
                </p>
              </div>
              <span className="block h-1.5 overflow-hidden rounded-full bg-line" aria-hidden>
                <span className="block h-full origin-left bg-ink-2" style={{ transform: `scaleX(${share})` }} />
              </span>
            </div>
          )}

          <dl className="rows">
            <div>
              <dt>Allowlist</dt>
              <dd className="val">{allowlist.length ? [...new Set(allowlist)].join(" · ") : "None recorded"}</dd>
              <span aria-hidden />
            </div>
            <div>
              <dt>Expires in</dt>
              <dd className={`val font-mono tabular-nums ${revoked ? "text-ink-3 line-through" : ""}`}>{remainingSec === null ? "--:--:--" : countdown(remainingSec)}</dd>
              <span aria-hidden />
            </div>
            {!isPreview && session && (
              <>
                <div>
                  <dt>Wallet</dt>
                  <dd className="val">
                    <Hash value={session.walletAddress} href={addressUrl(session.walletAddress)} />
                  </dd>
                  <CopyButton value={session.walletAddress} />
                </div>
                <div>
                  <dt>All caps</dt>
                  <dd className="val font-mono text-[13px] text-ink-2">
                    {session.spendCaps
                      .map((c) => {
                        const t = Object.values(TOKENS).find((x) => x.address.toLowerCase() === c.token.toLowerCase());
                        return t ? formatToken(c.limit, t.symbol, t.decimals > 2 ? 2 : 0) : `${c.tokenLabel} ${c.limit}`;
                      })
                      .join(" · ")}{" "}
                    per {session.spendCaps[0]?.period ?? "day"}
                  </dd>
                  <span aria-hidden />
                </div>
                <div>
                  <dt>Grant tx</dt>
                  <dd className="val">
                    <TxRef hash={session.grantTxHash} />
                  </dd>
                  {session.grantTxHash ? <CopyButton value={session.grantTxHash} /> : <span aria-hidden />}
                </div>
                <div>
                  <dt>Revoke tx</dt>
                  <dd className="val">{session.revokeTxHash ? <TxRef hash={session.revokeTxHash} /> : <span className="text-ink-2">None. The payout session stays armed so testers keep getting paid; a revoke is shown on a demo key below.</span>}</dd>
                  {session.revokeTxHash ? <CopyButton value={session.revokeTxHash} /> : <span aria-hidden />}
                </div>
              </>
            )}
          </dl>
        </div>

        <div className="card-body border-t border-line">
          <h4 className="font-semibold">Refusals</h4>
          {proofs.length === 0 && !simEvent && <p className="text-[14px] text-ink-2">No refused payment recorded yet.</p>}
          {proofs.map((p) => (
            <ProofNote key={p.id} proof={p} fresh={liveProof ? liveProof.fresh : undefined} />
          ))}
          {simEvent && (
            <p key={simEvent.text} role="status" className="notice is-fail swap">
              <Ban aria-hidden />
              <span>{simEvent.text}</span>
            </p>
          )}
          {notice && !(liveProof && notice.proof) && <ApiNotice error={notice} />}
          <div className="btn-row">
            <button type="button" className="btn ghost btn-sm" onClick={overCap} disabled={busy || revoked || noSession}>
              {busy ? "Asking the relay…" : isPreview ? "Simulate an over-cap payment" : "Try an over-cap payment"}
            </button>
            {(revoked || isPreview) && (
              <button type="button" className="btn ghost btn-sm" onClick={blockedPayment} disabled={busy || !revoked}>
                Try a payment after the revoke
              </button>
            )}
          </div>
          {!isPreview && <p className="text-[13px] text-ink-2">The over-cap try asks the Altana relay to simulate the payment. Nothing is sent.</p>}
        </div>
      </section>

      {!isPreview && (
        <section aria-label="Revoke demo" className="card">
          <CardHead title={`Revoke demo on a throwaway key, ${ALTANA_REVOKE_DEMO.date}`} level={3} chip={<Chip kind="verified">On Celo</Chip>} />
          <div className="card-body">
            <p className="text-[14px] text-ink-2">Same wallet, a separate session key ({ALTANA_REVOKE_DEMO.policy}), so the live payout session above stays armed.</p>
            <dl className="rows">
              {(
                [
                  ["Grant", ALTANA_REVOKE_DEMO.grantTx],
                  ["Use", ALTANA_REVOKE_DEMO.useTx],
                  ["Revoke", ALTANA_REVOKE_DEMO.revokeTx],
                ] as const
              ).map(([k, h]) => (
                <div key={k}>
                  <dt>{k}</dt>
                  <dd className="val">
                    <TxRef hash={h} />
                  </dd>
                  <CopyButton value={h} />
                </div>
              ))}
            </dl>
            <ul className="list text-[14px]">
              {ALTANA_REVOKE_DEMO.refusals.map((r) => (
                <li key={r} className="flex items-start gap-2">
                  <Chip kind="refused">Refused</Chip>
                  <span className="min-w-0 pt-0.5 text-ink-2">{r}</span>
                </li>
              ))}
            </ul>
          </div>
        </section>
      )}

      {/* Guarded kill switch: preview only. A live revoke needs the owner key and runs from a script. */}
      {isPreview ? (
        <div className="card">
          <div className="card-body">
            <p className="label">Kill switch</p>
            <div className="relative h-36 overflow-hidden rounded-[8px]">
              <button type="button" disabled={!guardOpen || revoked || busy} onClick={revoke} className="btn danger h-full! w-full flex-col gap-2! rounded-[8px]! whitespace-normal disabled:opacity-85">
                <Power size={22} aria-hidden />
                {revoked ? "Revoked" : "Revoke Altana session"}
              </button>
              <button
                type="button"
                aria-label={guardOpen ? "Close safety guard" : "Lift safety guard"}
                aria-expanded={guardOpen}
                disabled={revoked}
                onClick={() => setGuardOpen((o) => !o)}
                className="absolute inset-0 flex items-end justify-center rounded-[8px] border border-fail/50 bg-[color-mix(in_srgb,var(--fail)_18%,transparent)] pb-3 text-[13px] font-medium text-ink transition-transform duration-[240ms] ease-[var(--ease)] disabled:hidden"
                style={{ transform: guardOpen ? "translateY(-78%)" : "none" }}
              >
                <span className="rounded-full bg-card px-3 py-1">{guardOpen ? "Close guard" : "Lift guard"}</span>
              </button>
            </div>
            <p className="text-[13px] text-ink-2">Preview: runs in your browser. No transaction is sent.</p>
          </div>
        </div>
      ) : (
        <p className="text-[14px] text-ink-2">
          {revoked ? (
            <>
              Revoked on Celo in <TxRef hash={session?.revokeTxHash} />
            </>
          ) : (
            <>
              A live revoke needs the owner key, so it runs from <code className="font-mono text-[13px]">npm run altana:revoke -- --send --sync</code>. The server checks the tx on
              Celo before showing it here.
            </>
          )}
        </p>
      )}
    </div>
  );
}

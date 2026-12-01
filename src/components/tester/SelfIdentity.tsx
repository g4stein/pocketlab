"use client";

import dynamic from "next/dynamic";
import { useCallback, useEffect, useState } from "react";

import { CopyButton, Status } from "@/components/ui";
import { isAddress, truncateMiddle } from "@/lib/format";
import { buildRegistrationApp, createAgent, fetchAgentStatus, forgetAgent, importAgent, loadAgent, saveAgent, type StoredAgent } from "@/lib/client/self-tester";

// The Self QR component uses browser-only APIs (websocket, lottie): never render it on the server.
const SelfQR = dynamic(() => import("@selfxyz/qrcode").then((m) => m.SelfQRcodeWrapper), { ssr: false, loading: () => <p className="text-[14px] text-ink-3">Loading the Self QR code…</p> });

type SelfApp = Awaited<ReturnType<typeof buildRegistrationApp>>;

export interface TesterIdentity {
  agent: StoredAgent | null;
  agentId: string | null;
  verified: boolean;
}

/**
 * Step 2 of the tester desk: create a tester ID in this browser and verify it
 * with the Self app (passport or Aadhaar). Reports the identity upwards.
 */
export function SelfIdentity({ payoutAddress, onPayoutAddress, onChange }: { payoutAddress: string; onPayoutAddress: (a: string) => void; onChange: (id: TesterIdentity) => void }) {
  const [agent, setAgent] = useState<StoredAgent | null>(null);
  const [agentId, setAgentId] = useState<string | null>(null);
  const [verified, setVerified] = useState(false);
  const [app, setApp] = useState<SelfApp | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const [importKey, setImportKey] = useState("");

  const report = useCallback((a: StoredAgent | null, id: string | null, ok: boolean) => onChange({ agent: a, agentId: id, verified: ok }), [onChange]);

  // Restore a tester ID saved in this browser.
  useEffect(() => {
    void Promise.resolve().then(() => {
      const a = loadAgent();
      if (!a) return;
      setAgent(a);
      if (a.humanAddress) onPayoutAddress(a.humanAddress);
    });
  }, [onPayoutAddress]);

  // Poll the registry until the agent is verified.
  useEffect(() => {
    if (!agent) return;
    let alive = true;
    const tick = async () => {
      const s = await fetchAgentStatus(agent.address);
      if (!alive || !s) return;
      setAgentId(s.agentId);
      setVerified(s.verified);
      report(agent, s.agentId, s.verified);
      if (!s.verified && !app && agent.humanAddress) {
        try {
          const built = await buildRegistrationApp(agent, agent.humanAddress, s.nonce);
          if (alive) setApp(built);
        } catch (err) {
          if (alive) setError(err instanceof Error ? err.message : "Could not build the Self request");
        }
      }
    };
    void tick();
    const t = setInterval(() => void tick(), 5000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [agent, app, report]);

  function create() {
    setError(null);
    if (!isAddress(payoutAddress)) return setError("Enter your wallet address first (it is also where you get paid).");
    const a = createAgent(payoutAddress as `0x${string}`);
    setApp(null);
    setAgent(a);
  }

  function doImport() {
    setError(null);
    try {
      const a = importAgent(importKey, isAddress(payoutAddress) ? (payoutAddress as `0x${string}`) : null);
      setImportKey("");
      setImporting(false);
      setApp(null);
      setAgent(a);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Invalid key");
    }
  }

  function startOver() {
    forgetAgent();
    setAgent(null);
    setAgentId(null);
    setVerified(false);
    setApp(null);
    report(null, null, false);
  }

  if (!agent) {
    return (
      <div className="grid gap-3">
        <p className="text-[15px] text-ink-2">
          Prove you are a real, unique person with the free <strong className="font-medium">Self</strong> app (passport with a chip, or Aadhaar). Nothing personal is shared with PocketLab: only a zero-knowledge proof.
        </p>
        <label className="grid gap-2">
          <span className="label">Your wallet address (where you get paid)</span>
          <input className="field field-mono" value={payoutAddress} onChange={(e) => onPayoutAddress(e.target.value.trim())} placeholder="0x… (Celo address from Trust Wallet, MetaMask or Valora)" spellCheck={false} autoComplete="off" />
        </label>
        <button type="button" className="btn w-full" onClick={create}>
          Create my tester ID
        </button>
        {!importing ? (
          <button type="button" className="text-left text-[13px] text-ink-3 underline" onClick={() => setImporting(true)}>
            I already have a tester key
          </button>
        ) : (
          <div className="grid gap-2">
            <input className="field field-mono" value={importKey} onChange={(e) => setImportKey(e.target.value)} placeholder="0x… tester key" spellCheck={false} autoComplete="off" />
            <button type="button" className="btn ghost btn-sm" onClick={doImport}>
              Use this key
            </button>
          </div>
        )}
        {error && <p className="text-[14px] text-fail">{error}</p>}
      </div>
    );
  }

  return (
    <div className="grid gap-3">
      <div className="grid gap-3 rounded-xl border border-line bg-bg p-4">
        <Status tone={verified ? "ok" : "warn"}>{verified ? `Verified · Self Agent ID #${agentId}` : agentId ? "Registered · proof not fresh" : "Waiting for your Self scan"}</Status>
        <dl className="grid grid-cols-2 gap-3">
          <div className="min-w-0">
            <dt className="label">Tester agent</dt>
            <dd className="mt-1 truncate font-mono text-[14px]" title={agent.address}>
              {truncateMiddle(agent.address, 6, 4)}
            </dd>
          </div>
          <div className="min-w-0">
            <dt className="label">Linked wallet</dt>
            <dd className="mt-1 truncate font-mono text-[14px]">{agent.humanAddress ? truncateMiddle(agent.humanAddress, 6, 4) : "—"}</dd>
          </div>
        </dl>
      </div>

      {!verified && !agent.humanAddress && (
        <div className="grid gap-2">
          <label className="grid gap-2">
            <span className="label">Link a wallet to verify this key</span>
            <input className="field field-mono" value={payoutAddress} onChange={(e) => onPayoutAddress(e.target.value.trim())} placeholder="0x…" spellCheck={false} autoComplete="off" />
          </label>
          <button
            type="button"
            className="btn btn-sm"
            disabled={!isAddress(payoutAddress)}
            onClick={() => {
              const a = { ...agent, humanAddress: payoutAddress as `0x${string}` };
              saveAgent(a);
              setApp(null);
              setAgent(a);
            }}
          >
            Link wallet
          </button>
        </div>
      )}

      {!verified && agent.humanAddress && (
        <div className="grid justify-items-center gap-3 rounded-xl border border-line p-4 text-center">
          <p className="text-[14px] text-ink-2">
            1. Install <strong className="font-medium">Self</strong> (App Store / Google Play) and add your passport or Aadhaar. 2. On this phone tap the button below; on a computer scan the QR with the Self app. This page turns green by itself once the proof lands on Celo.
          </p>
          {app ? (
            <SelfQR selfApp={app} onSuccess={() => setError(null)} onError={(e) => setError(e.reason ?? e.error_code ?? "Self verification failed")} variant="hybrid" />
          ) : (
            <p className="text-[14px] text-ink-3">Preparing your Self request…</p>
          )}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2 text-[13px] text-ink-3">
        <span>Your tester key lives only in this browser.</span>
        <CopyButton value={agent.privateKey} label="Back up key" />
        <button type="button" className="underline" onClick={startOver}>
          Start over
        </button>
      </div>
      {error && <p className="text-[14px] text-fail">{error}</p>}
    </div>
  );
}

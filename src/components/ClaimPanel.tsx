"use client";

import { useCallback, useEffect, useState } from "react";
import { BadgeCheck, Loader2, ShieldCheck } from "lucide-react";

type TesterView = {
  status: "pending" | "registered" | "failed" | "expired";
  agentAddress: string;
  selfAgentId?: string;
  deepLink?: string;
  scanUrl?: string;
  error?: string;
};

const TOKENS = ["USDT", "cNGN", "wBRL", "wARS", "wMXN", "wCOP", "IDRX"] as const;

export function ClaimPanel({ caseId }: { caseId: string }) {
  const [tester, setTester] = useState<TesterView | null | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [payoutAddress, setPayoutAddress] = useState("");
  const [payoutToken, setPayoutToken] = useState<(typeof TOKENS)[number]>("USDT");

  const load = useCallback(async () => {
    const res = await fetch("/api/testers/me", { cache: "no-store" });
    const json = await res.json();
    setTester(json.tester ?? null);
  }, []);

  useEffect(() => {
    // Initial fetch of the tester state; setState happens after the await.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  // While Self verification is pending, poll every 4 s.
  useEffect(() => {
    if (tester?.status !== "pending") return;
    const t = setInterval(load, 4000);
    return () => clearInterval(t);
  }, [tester?.status, load]);

  async function startVerification() {
    setBusy(true);
    setMessage(null);
    const res = await fetch("/api/testers/me", { method: "POST" });
    const json = await res.json();
    setBusy(false);
    if (!res.ok) return setMessage({ ok: false, text: json.error ?? "Could not start verification" });
    setTester(json.tester);
  }

  async function claim(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMessage(null);
    const res = await fetch(`/api/tests/${caseId}/claim`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ payoutAddress: payoutAddress.trim(), payoutToken }),
    });
    const json = await res.json();
    setBusy(false);
    setMessage(res.ok ? { ok: true, text: "Claimed! Do the task, record it, then upload your clip." } : { ok: false, text: json.error });
  }

  if (tester === undefined) {
    return <p className="flex items-center gap-2 opacity-60"><Loader2 className="animate-spin" size={16} /> Checking…</p>;
  }

  return (
    <section className="flex flex-col gap-4 rounded-xl border border-black/10 p-5 dark:border-white/15">
      {(!tester || tester.status === "failed" || tester.status === "expired") && (
        <>
          <h2 className="flex items-center gap-2 font-semibold"><ShieldCheck size={18} /> Verify you&apos;re a real person</h2>
          <p className="text-sm opacity-70">
            Scan your passport once in the free Self app. PocketLab never sees your name or passport details, only proof
            that you are a unique human.
          </p>
          {tester?.error && <p className="text-sm text-red-600">{tester.error}</p>}
          <button
            onClick={startVerification}
            disabled={busy}
            className="rounded-xl bg-emerald-600 px-5 py-3 font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
          >
            {busy ? "Starting…" : "Verify with Self"}
          </button>
        </>
      )}

      {tester?.status === "pending" && (
        <>
          <h2 className="font-semibold">Finish in the Self app</h2>
          {tester.deepLink && (
            <a href={tester.deepLink} className="rounded-xl bg-emerald-600 px-5 py-3 text-center font-semibold text-white">
              Open the Self app
            </a>
          )}
          {tester.scanUrl && (
            <div className="flex flex-col items-center gap-2">
              <p className="text-sm opacity-70">On a computer? Scan this with the Self app:</p>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={tester.scanUrl} alt="Self verification QR code" width={220} height={220} className="rounded-lg bg-white p-2" />
            </div>
          )}
          <p className="flex items-center gap-2 text-sm opacity-60">
            <Loader2 className="animate-spin" size={14} /> Waiting for confirmation on Celo…
          </p>
        </>
      )}

      {tester?.status === "registered" && (
        <form onSubmit={claim} className="flex flex-col gap-3">
          <p className="flex items-center gap-2 text-sm text-emerald-700 dark:text-emerald-400">
            <BadgeCheck size={16} /> Verified human · Self Agent #{tester.selfAgentId}
          </p>
          <label className="flex flex-col gap-1 text-sm">
            Your Celo wallet address for payment
            <input
              value={payoutAddress}
              onChange={(e) => setPayoutAddress(e.target.value)}
              placeholder="0x…"
              pattern="^0x[0-9a-fA-F]{40}$"
              required
              className="rounded-lg border border-black/20 bg-transparent px-3 py-2 font-mono dark:border-white/20"
            />
          </label>
          <label className="flex flex-col gap-1 text-sm">
            Get paid in
            <select
              value={payoutToken}
              onChange={(e) => setPayoutToken(e.target.value as (typeof TOKENS)[number])}
              className="rounded-lg border border-black/20 bg-transparent px-3 py-2 dark:border-white/20"
            >
              {TOKENS.map((t) => (
                <option key={t} value={t}>{t === "USDT" ? "USD₮" : t}</option>
              ))}
            </select>
          </label>
          <button
            type="submit"
            disabled={busy}
            className="rounded-xl bg-emerald-600 px-5 py-3 font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
          >
            {busy ? "Claiming…" : "Claim this test"}
          </button>
        </form>
      )}

      {message && <p className={message.ok ? "text-emerald-700 dark:text-emerald-400" : "text-red-600"}>{message.text}</p>}
    </section>
  );
}

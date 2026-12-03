"use client";

import { useCallback, useEffect, useState } from "react";
import { BadgeCheck, ExternalLink, Loader2, ShieldCheck, Upload } from "lucide-react";

type TesterView = {
  status: "pending" | "registered" | "failed" | "expired";
  agentAddress: string;
  selfAgentId?: string;
  deepLink?: string;
  scanUrl?: string;
  error?: string;
};

type RunView = {
  id: string;
  status: string;
  payoutToken: string;
  payoutAddress: string;
  payoutError?: string;
  submission: { verdict: string; notes?: string; clipUrl: string } | null;
  payout: { txHash: string; url: string; amount?: string; tagged: boolean | null } | null;
};

/** USD₮ is live; local stablecoins need a Textile FX swap (min 1 USD₮) and are not enabled yet. */
const TOKENS = [
  { id: "USDT", label: "USD₮", live: true },
  { id: "cNGN", label: "cNGN (soon)", live: false },
  { id: "wBRL", label: "wBRL (soon)", live: false },
  { id: "wARS", label: "wARS (soon)", live: false },
  { id: "wMXN", label: "wMXN (soon)", live: false },
  { id: "wCOP", label: "wCOP (soon)", live: false },
  { id: "IDRX", label: "IDRX (soon)", live: false },
] as const;

const btn = "rounded-xl bg-emerald-600 px-5 py-3 text-center font-semibold text-white hover:bg-emerald-700 disabled:opacity-50";
const input = "rounded-lg border border-black/20 bg-transparent px-3 py-2 dark:border-white/20";

export function ClaimPanel({ caseId, claimable }: { caseId: string; claimable: boolean }) {
  const [tester, setTester] = useState<TesterView | null | undefined>(undefined);
  const [run, setRun] = useState<RunView | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [payoutAddress, setPayoutAddress] = useState("");

  const load = useCallback(async () => {
    const res = await fetch("/api/testers/me", { cache: "no-store" });
    const json = await res.json();
    setTester(json.tester ?? null);
    if (json.tester?.status === "registered") {
      const r = await fetch(`/api/tests/${caseId}/run`, { cache: "no-store" });
      setRun((await r.json()).run ?? null);
    }
  }, [caseId]);

  useEffect(() => {
    // Initial fetch; setState happens after the awaits.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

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
      body: JSON.stringify({ payoutAddress: payoutAddress.trim(), payoutToken: "USDT" }),
    });
    const json = await res.json();
    setBusy(false);
    if (!res.ok) return setMessage({ ok: false, text: json.error });
    setMessage({ ok: true, text: "Claimed! Do the task, record it, then upload your clip below." });
    await load();
  }

  if (tester === undefined) {
    return (
      <p className="flex items-center gap-2 opacity-60">
        <Loader2 className="animate-spin" size={16} /> Checking…
      </p>
    );
  }

  return (
    <section className="flex flex-col gap-4 rounded-xl border border-black/10 p-5 dark:border-white/15">
      {(!tester || tester.status === "failed" || tester.status === "expired") && (
        <>
          <h2 className="flex items-center gap-2 font-semibold">
            <ShieldCheck size={18} /> Verify you&apos;re a real person
          </h2>
          <p className="text-sm opacity-70">
            Scan your passport once in the free Self app. PocketLab never sees your name or passport details, only proof
            that you are a unique human.
          </p>
          {tester?.error && <p className="text-sm text-red-600">{tester.error}</p>}
          <button onClick={startVerification} disabled={busy} className={btn}>
            {busy ? "Starting…" : "Verify with Self"}
          </button>
        </>
      )}

      {tester?.status === "pending" && (
        <>
          <h2 className="font-semibold">Finish in the Self app</h2>
          {tester.deepLink && (
            <a href={tester.deepLink} className={btn}>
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
        <p className="flex items-center gap-2 text-sm text-emerald-700 dark:text-emerald-400">
          <BadgeCheck size={16} /> Verified human · Self Agent #{tester.selfAgentId}
        </p>
      )}

      {tester?.status === "registered" && !run && claimable && (
        <form onSubmit={claim} className="flex flex-col gap-3">
          <label className="flex flex-col gap-1 text-sm">
            Your Celo wallet address for payment
            <input
              value={payoutAddress}
              onChange={(e) => setPayoutAddress(e.target.value)}
              placeholder="0x…"
              pattern="^0x[0-9a-fA-F]{40}$"
              required
              className={`${input} font-mono`}
            />
          </label>
          <label className="flex flex-col gap-1 text-sm">
            Get paid in
            <select defaultValue="USDT" className={input}>
              {TOKENS.map((t) => (
                <option key={t.id} value={t.id} disabled={!t.live}>
                  {t.label}
                </option>
              ))}
            </select>
          </label>
          <button type="submit" disabled={busy} className={btn}>
            {busy ? "Claiming…" : "Claim this test"}
          </button>
        </form>
      )}

      {tester?.status === "registered" && run?.status === "claimed" && (
        <UploadForm caseId={caseId} onDone={load} setMessage={setMessage} />
      )}

      {run && run.status !== "claimed" && <RunStatus run={run} />}

      {message && <p className={message.ok ? "text-emerald-700 dark:text-emerald-400" : "text-red-600"}>{message.text}</p>}
    </section>
  );
}

function UploadForm({
  caseId,
  onDone,
  setMessage,
}: {
  caseId: string;
  onDone: () => Promise<void>;
  setMessage: (m: { ok: boolean; text: string } | null) => void;
}) {
  const [file, setFile] = useState<File | null>(null);
  const [duration, setDuration] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);

  function pick(f: File | null) {
    setFile(f);
    setDuration(null);
    if (!f) return;
    const url = URL.createObjectURL(f);
    const v = document.createElement("video");
    v.preload = "metadata";
    v.onloadedmetadata = () => {
      setDuration(Number.isFinite(v.duration) ? v.duration : null);
      URL.revokeObjectURL(url);
    };
    v.onerror = () => URL.revokeObjectURL(url);
    v.src = url;
  }

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!file) return;
    const form = new FormData(e.currentTarget);
    form.set("clip", file);
    form.set("durationSec", String(duration && duration > 0 ? Math.round(duration * 10) / 10 : 1));
    setBusy(true);
    setMessage(null);
    const res = await fetch(`/api/tests/${caseId}/submit`, { method: "POST", body: form });
    const json = await res.json().catch(() => ({}));
    setBusy(false);
    if (!res.ok) return setMessage({ ok: false, text: json.error ?? "Upload failed" });
    setMessage(
      json.payout?.txHash
        ? { ok: true, text: "Submitted and paid. Thank you!" }
        : { ok: false, text: `Submitted. Payment did not go through yet: ${json.payout?.error ?? "unknown error"}` },
    );
    await onDone();
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-3">
      <h2 className="flex items-center gap-2 font-semibold">
        <Upload size={18} /> Upload your recording
      </h2>
      <input
        type="file"
        accept="video/*"
        required
        onChange={(e) => pick(e.target.files?.[0] ?? null)}
        className="text-sm"
      />
      {file && (
        <p className="text-xs opacity-60">
          {(file.size / 1048576).toFixed(1)} MB{duration ? ` · ${duration.toFixed(1)} s` : ""}
        </p>
      )}
      <fieldset className="flex gap-4 text-sm">
        <legend className="mb-1">Did the task work?</legend>
        {[
          ["pass", "Pass"],
          ["fail", "Fail"],
          ["blocked", "Couldn't finish"],
        ].map(([v, l]) => (
          <label key={v} className="flex items-center gap-1">
            <input type="radio" name="verdict" value={v} required /> {l}
          </label>
        ))}
      </fieldset>
      <label className="flex flex-col gap-1 text-sm">
        Phone
        <select name="platform" defaultValue="android" className={input}>
          <option value="android">Android</option>
          <option value="ios">iPhone</option>
        </select>
      </label>
      <label className="flex flex-col gap-1 text-sm">
        What happened? (one line)
        <input name="notes" maxLength={2000} placeholder="e.g. Cart button did nothing on step 3" className={input} />
      </label>
      <button type="submit" disabled={busy || !file} className={btn}>
        {busy ? "Uploading and paying…" : "Submit and get paid"}
      </button>
    </form>
  );
}

function RunStatus({ run }: { run: RunView }) {
  return (
    <div className="flex flex-col gap-2 text-sm">
      <p>
        Status: <strong>{run.status === "paid" ? "Paid ✅" : run.status === "paying" ? "Paying…" : run.status}</strong>
        {run.submission && <> · verdict {run.submission.verdict}</>}
      </p>
      {run.payout && (
        <a href={run.payout.url} target="_blank" rel="noopener noreferrer" className="flex items-center gap-1 text-emerald-600 underline">
          Payment on Celo <ExternalLink size={14} />
        </a>
      )}
      {run.payoutError && <p className="text-red-600">Payment problem: {run.payoutError}. We will retry.</p>}
      {run.submission && (
        <video src={run.submission.clipUrl} controls playsInline className="max-h-80 w-full rounded-lg bg-black" />
      )}
    </div>
  );
}

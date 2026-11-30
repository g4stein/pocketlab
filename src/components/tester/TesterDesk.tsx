"use client";

import { ArrowUpRight, Upload } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";

import { TesterIllo } from "@/components/illos/PocketIllos";
import { Illo } from "@/components/illos/Illo";
import { ApiNotice, CardHead, PageHead, Segmented, SourceBadge, Status } from "@/components/ui";
import type { ApiError, BenchCase, TextileQuoteResponse } from "@/lib/bench-model";
import { PAYOUT_LOCAL_TOKENS, TOKENS, type TokenSymbol } from "@/lib/celo-config";
import { postJson } from "@/lib/client/api";
import { useCases } from "@/lib/client/use-cases";
import { formatToken, isAddress, networkLabel, timecode, viewportLabel } from "@/lib/format";
import { CALIBRATION_PREVIEW } from "@/lib/preview-fixture";
import { isRipioToken } from "@/lib/ripio";
import { MAX_CLIP_BYTES } from "@/lib/video";

async function sha256Hex(file: File): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Shell-quotes a value for the copyable tester:submit command. */
const q = (v: string) => `'${v.replace(/'/g, "'\\''")}'`;

const MAX_CLIP_MB = MAX_CLIP_BYTES / 1024 / 1024;
const PAYOUT_TOKENS: TokenSymbol[] = ["USDT", ...PAYOUT_LOCAL_TOKENS];
const FIAT_NAME: Record<string, string> = {
  USD: "US dollar",
  NGN: "Nigerian naira",
  BRL: "Brazilian real",
  ARS: "Argentine peso",
  MXN: "Mexican peso",
  COP: "Colombian peso",
  IDR: "Indonesian rupiah",
};

function Step({ n, title, children, aside }: { n: string; title: string; children: ReactNode; aside?: ReactNode }) {
  return (
    <section className="card min-w-0">
      <CardHead no={n} title={title} aside={aside} />
      <div className="p-5 sm:p-6">{children}</div>
    </section>
  );
}

function SelfBadge({ preview }: { preview: boolean }) {
  return (
    <div className="grid gap-3 rounded-xl border border-line bg-bg p-4">
      <Status tone={preview ? "warn" : "idle"}>{preview ? "Simulated identity · calibration" : "Signed by your tester agent · checked live on submit"}</Status>
      <dl className="grid grid-cols-3 gap-3">
        {[
          ["agentId", preview ? "Preview" : "—"],
          ["Nullifier", preview ? "Preview" : "—"],
          ["Slot", preview ? "1/1 open" : "—"],
        ].map(([k, v]) => (
          <div key={k} className="min-w-0">
            <dt className="label">{k}</dt>
            <dd className={`mt-1 truncate font-mono text-[14px] ${k === "Slot" && preview ? "text-accent-ink" : ""}`}>{v}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

function QuoteView({ q }: { q: TextileQuoteResponse }) {
  const to = q.corridor.to;
  if (q.status !== "preview" || !q.buyAmount) {
    return (
      <span className="text-[15px] text-warn">
        No Textile FX liquidity for this size right now ({q.noQuoteReason ?? "no_quote"}).{q.retryAfterMs ? ` Try again in ${Math.ceil(q.retryAfterMs / 1000)} s.` : ""}
      </span>
    );
  }
  return (
    <div className="grid gap-2 text-[15px]">
      <span>
        {formatToken(q.sellAmount)} → <strong className="font-medium">≈ {formatToken(q.buyAmount, to, TOKENS[to].decimals > 2 ? 2 : 0)}</strong>
      </span>
      <span className="font-mono text-[12px] text-ink-2">
        1 USD₮ = {q.rate} {q.corridor.toDisplay} · fee {q.feeAmount ? formatToken(q.feeAmount, "USDT", 4) : "—"} · Textile FX RFQ v2 preview, indicative
      </span>
      {isRipioToken(to) &&
        (q.ripioUrl ? (
          <a href={q.ripioUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-[13px] text-accent-ink underline underline-offset-3">
            Ripio ramp preview · cash out {q.corridor.toDisplay} <ArrowUpRight size={12} aria-hidden />
          </a>
        ) : (
          <span className="text-[13px] text-ink-3">Add your payout address to build the Ripio cash-out link.</span>
        ))}
    </div>
  );
}

type Slip = { kind: "preview"; lines: [string, string][] } | { kind: "error"; error: ApiError; command?: string };

export function TesterDesk() {
  const { cases, loading } = useCases();
  const bounties: BenchCase[] = [CALIBRATION_PREVIEW, ...cases.filter((c) => c.status === "open")];
  const [selectedId, setSelectedId] = useState(CALIBRATION_PREVIEW.id);
  const bounty = bounties.find((b) => b.id === selectedId) ?? CALIBRATION_PREVIEW;
  const isPreview = bounty.source === "preview";

  const [clip, setClip] = useState<{ url: string; name: string; size: number; file: File } | null>(null);
  const [clipError, setClipError] = useState<string | null>(null);
  const [duration, setDuration] = useState<number | null>(null);
  const [outcome, setOutcome] = useState<"bug" | "pass">("bug");
  const [failAt, setFailAt] = useState(0);
  const [failLabel, setFailLabel] = useState("");
  const [token, setToken] = useState<TokenSymbol>("USDT");
  const [payoutAddress, setPayoutAddress] = useState("");
  const [quote, setQuote] = useState<{ token: TokenSymbol; state: "loading" | ApiError | TextileQuoteResponse } | null>(null);
  const [slip, setSlip] = useState<Slip | null>(null);
  const [busy, setBusy] = useState(false);
  const urlRef = useRef<string | null>(null);

  useEffect(
    () => () => {
      if (urlRef.current) URL.revokeObjectURL(urlRef.current);
    },
    [],
  );

  function onFile(file: File | undefined) {
    setSlip(null);
    if (urlRef.current) URL.revokeObjectURL(urlRef.current);
    urlRef.current = null;
    setDuration(null);
    if (!file) return setClip(null);
    if (!/^video\/(mp4|webm)$/.test(file.type)) {
      setClip(null);
      return setClipError("Use an MP4 or WebM screen recording.");
    }
    if (file.size > MAX_CLIP_BYTES) {
      setClip(null);
      return setClipError(`The clip is over ${MAX_CLIP_MB} MB. Trim it to the task.`);
    }
    setClipError(null);
    const url = URL.createObjectURL(file);
    urlRef.current = url;
    setClip({ url, name: file.name, size: file.size, file });
  }

  /** Live Textile FX RFQ v2 preview (keyless, indicative; nothing is reserved). */
  async function pickToken(t: TokenSymbol, address: string = payoutAddress) {
    setToken(t);
    if (t === "USDT") return setQuote(null);
    setQuote({ token: t, state: "loading" });
    const r = await postJson<TextileQuoteResponse>("/api/textile/quote", { to: t, amountUsdt: bounty.rewardUsdt, ...(isAddress(address) ? { address } : {}) });
    setQuote((q) => (q && q.token === t ? { token: t, state: r.ok ? r.data : r.error } : q));
  }

  const qs = quote && quote.token === token ? quote.state : null;
  const maxT = duration ?? 60;
  const addressOk = isAddress(payoutAddress);
  const canSubmit = Boolean(clip) && (outcome === "pass" || failLabel.trim().length > 0) && (isPreview || addressOk);

  async function submit() {
    if (!canSubmit) return;
    if (isPreview) {
      setSlip({
        kind: "preview",
        lines: [
          ["Bounty", bounty.title.replace("[CALIBRATION PREVIEW] ", "")],
          ["Clip", `${clip?.name} · ${duration ? timecode(duration) : "—"}`],
          ["Outcome", outcome === "bug" ? `Bug found @ ${timecode(failAt)} · ${failLabel.trim()}` : "Passed"],
          ["Payout", `${formatToken(bounty.rewardUsdt)}${token === "USDT" ? "" : ` to ${TOKENS[token].displaySymbol} via Textile FX`}`],
          ["Mainnet tx", "Awaiting mainnet tx"],
        ],
      });
      return;
    }
    if (!clip) return;
    setBusy(true);
    const clipSha256 = await sha256Hex(clip.file);
    const manifest = {
      v: 1,
      jobId: bounty.id,
      verdict: outcome === "pass" ? "pass" : "fail",
      ...(outcome === "bug" ? { failure: { atSec: Math.round(failAt * 10) / 10, label: failLabel.trim() } } : {}),
      durationSec: duration ?? 0,
      device: navigator.userAgent.slice(0, 100),
      platform: /iPhone|iPad/.test(navigator.userAgent) ? "ios" : "android",
      payoutAddress,
      payoutToken: token,
      mimeType: clip.file.type,
      clipBytes: clip.size,
      clipSha256,
    };
    // The browser holds no Self agent key, so this request is unsigned: the live gate answers 403 and logs it.
    // The same manifest, signed by the tester agent, is what `npm run tester:submit` sends with the clip.
    const r = await postJson("/api/submissions", manifest);
    setBusy(false);
    const command = [
      "npm run tester:submit --",
      `--job ${bounty.id}`,
      `--clip ${q(clip.name)}`,
      `--duration ${(duration ?? 0).toFixed(1)}`,
      `--verdict ${manifest.verdict}`,
      ...(outcome === "bug" ? [`--at ${failAt.toFixed(1)}`, `--label ${q(failLabel.trim())}`] : []),
      `--payout ${payoutAddress}`,
      `--currency ${token}`,
    ].join(" ");
    setSlip(r.ok ? null : { kind: "error", error: r.error, command });
  }

  return (
    <div className="wrap pb-16">
      <PageHead
        no="03"
        kicker="Tester desk · mobile"
        title="Record the run."
        muted="Get paid in your currency."
        sub="Pick a bounty, run the task on your phone while it records the screen, and mark where it broke. One first-attempt reward per person."
      />

      <div className="grid grid-cols-[minmax(0,1fr)] gap-6 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
        <div className="grid min-w-0 content-start gap-6">
          <Step n="1" title="Open QA bounties" aside={<span className="label">{loading ? "loading…" : `${bounties.length} open`}</span>}>
            <ul role="radiogroup" aria-label="Open bounties" className="grid gap-3">
              {bounties.map((b) => {
                const active = b.id === bounty.id;
                return (
                  <li key={b.id}>
                    <button
                      type="button"
                      role="radio"
                      aria-checked={active}
                      onClick={() => {
                        setSelectedId(b.id);
                        setSlip(null);
                      }}
                      className={`grid w-full gap-2 rounded-xl border p-4 text-left transition-colors ${
                        active ? "border-line-2 bg-bg shadow-[inset_3px_0_0_var(--accent)]" : "border-line hover:bg-bg-2"
                      }`}
                    >
                      <span className="flex items-start justify-between gap-3">
                        <span className="leading-snug font-medium">{b.title}</span>
                        <span className="score shrink-0 text-[20px]!">{formatToken(b.rewardUsdt)}</span>
                      </span>
                      <span className="flex flex-wrap items-center gap-2 text-[13px] text-ink-3">
                        {b.device.platform} · {viewportLabel(b.device.viewport)} · {networkLabel(b.device.network)}
                        <SourceBadge source={b.source} fundedOnchain={b.fundedOnchain} />
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
            <p className="mt-4 rounded-xl bg-bg-2 p-4 text-[15px] leading-snug">
              <span className="label mr-2">Task</span>
              {bounty.task}
            </p>
          </Step>

          <Step n="2" title="Self Agent ID">
            <SelfBadge preview={isPreview} />
            <p className="mt-3 text-[14px] text-ink-2">A second agent of the same person shares this one slot.</p>
          </Step>

          <div className="panel-art hidden lg:block">
            <Illo label="Isometric: a phone records its screen and uploads, and a coin appears on the payout tray.">
              <TesterIllo />
            </Illo>
          </div>
        </div>

        <div className="grid min-w-0 content-start gap-6">
          <Step n="3" title="Screen recording">
            <label className="relative flex min-h-40 cursor-pointer flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-line-2 bg-bg p-5 text-center transition-colors hover:bg-bg-2">
              <input type="file" accept="video/mp4,video/webm" className="sr-only" onChange={(e) => onFile(e.target.files?.[0])} />
              {clip ? (
                <>
                  <video
                    src={clip.url}
                    muted
                    playsInline
                    controls
                    preload="metadata"
                    onLoadedMetadata={(e) => {
                      const d = e.currentTarget.duration;
                      if (Number.isFinite(d)) {
                        setDuration(d);
                        setFailAt((f) => Math.min(f, d));
                      }
                    }}
                    className="max-h-64 w-auto rounded-xl border border-line bg-black"
                  />
                  <span className="font-mono text-[13px]">
                    {clip.name} · {(clip.size / 1024 / 1024).toFixed(1)} MB · {duration ? timecode(duration) : "reading…"}
                  </span>
                  <span className="text-[13px] text-ink-3 underline">Tap to replace</span>
                </>
              ) : (
                <>
                  <span aria-hidden className="grid h-12 w-12 place-items-center rounded-full bg-tint text-accent-ink">
                    <Upload size={20} />
                  </span>
                  <span className="text-[17px] font-medium">Tap to add a screen recording</span>
                  <span className="text-[13px] text-ink-3">MP4 or WebM, up to {MAX_CLIP_MB} MB. It stays on this phone; your tester agent uploads it.</span>
                </>
              )}
            </label>
            {clipError && <p className="mt-2 text-[14px] text-fail">{clipError}</p>}

            <div className="mt-5 grid gap-2">
              <span className="label">Outcome</span>
              <Segmented
                size="lg"
                label="Outcome"
                value={outcome}
                onChange={setOutcome}
                options={[
                  { value: "bug", label: <span className="inline-flex items-center gap-2"><span aria-hidden className="dot text-fail" />Bug found</span> },
                  { value: "pass", label: <span className="inline-flex items-center gap-2"><span aria-hidden className="dot text-accent" />Passed</span> },
                ]}
              />
            </div>

            {outcome === "bug" && (
              <div className="mt-5 grid gap-3 rounded-2xl border border-fail/30 bg-fail-tint p-4">
                <div className="flex items-center justify-between gap-3">
                  <span className="label text-fail!">Failure timestamp</span>
                  <input
                    type="number"
                    min={0}
                    max={maxT}
                    step={0.1}
                    value={failAt}
                    onChange={(e) => setFailAt(Math.min(maxT, Math.max(0, Number(e.target.value) || 0)))}
                    className="field field-mono min-h-11! w-28 text-right tabular-nums"
                    aria-label="Failure timestamp in seconds"
                  />
                </div>
                <input
                  type="range"
                  min={0}
                  max={maxT}
                  step={0.1}
                  value={failAt}
                  onChange={(e) => setFailAt(Number(e.target.value))}
                  className="h-10 w-full accent-[var(--fail)]"
                  aria-label="Failure timestamp"
                />
                <div className="flex justify-between font-mono text-[12px] text-ink-3 tabular-nums">
                  <span>{timecode(0)}</span>
                  <span className="text-fail">{timecode(failAt)}</span>
                  <span>{timecode(maxT)}</span>
                </div>
                <input className="field" value={failLabel} maxLength={120} onChange={(e) => setFailLabel(e.target.value)} placeholder="What broke? e.g. CTA hidden by keyboard" aria-label="What broke" />
              </div>
            )}
          </Step>

          <Step n="4" title="Payout currency">
            <div role="radiogroup" aria-label="Payout currency" className="grid grid-cols-4 gap-2 sm:grid-cols-7">
              {PAYOUT_TOKENS.map((t) => (
                <button
                  key={t}
                  type="button"
                  role="radio"
                  aria-checked={token === t}
                  onClick={() => pickToken(t)}
                  className={`grid min-h-14 place-content-center rounded-xl border text-[14px] font-medium transition-colors ${
                    token === t ? "border-transparent bg-btn text-btn-ink" : "border-line bg-bg hover:bg-bg-2"
                  }`}
                >
                  {TOKENS[t].displaySymbol}
                  <span className="font-mono text-[11px] font-normal opacity-70">{TOKENS[t].fiat}</span>
                </button>
              ))}
            </div>
            <div className="mt-4 grid gap-2 rounded-xl border border-dashed border-line-2 p-4">
              <div className="flex items-center justify-between gap-2">
                <span className="label">Textile FX quote</span>
                <span className="text-[13px] text-ink-3">{FIAT_NAME[TOKENS[token].fiat]}</span>
              </div>
              {token === "USDT" ? (
                <span className="text-[15px]">{formatToken(bounty.rewardUsdt)}, paid as USD₮ with no conversion.</span>
              ) : qs === "loading" ? (
                <span className="text-[15px] text-warn">Requesting a quote…</span>
              ) : qs && qs.ok ? (
                <QuoteView q={qs} />
              ) : qs ? (
                <ApiNotice error={qs} />
              ) : null}
            </div>
            <label className="mt-4 grid gap-2">
              <span className="label">Payout address {isPreview && <span className="tracking-normal normal-case">· optional in preview</span>}</span>
              <input
                className="field field-mono"
                value={payoutAddress}
                onChange={(e) => {
                  const v = e.target.value.trim();
                  setPayoutAddress(v);
                  // A valid address lets the quote carry a real Ripio ramp link for LatAm corridors.
                  if (isAddress(v) && token !== "USDT" && isRipioToken(token)) void pickToken(token, v);
                }}
                placeholder="0x…"
                spellCheck={false}
                autoComplete="off"
                aria-invalid={payoutAddress.length > 0 && !addressOk}
              />
            </label>
          </Step>

          <div className="grid gap-3">
            <button type="button" onClick={submit} disabled={!canSubmit || busy} className="btn h-14! w-full text-[16px]!">
              {busy ? "Submitting…" : isPreview ? "Submit · preview receipt" : "Submit recording"}
            </button>
            {!canSubmit && (
              <p className="text-center text-[13px] text-ink-3">
                {!clip ? "Add a recording to continue." : outcome === "bug" && !failLabel.trim() ? "Describe what broke." : "Add a valid payout address."}
              </p>
            )}
            {slip?.kind === "error" && <ApiNotice error={slip.error} />}
            {slip?.kind === "error" && slip.command && (
              <div className="grid gap-2 rounded-xl border border-line bg-bg p-4 text-[14px]">
                <span className="label">Submit with your Self-verified tester agent</span>
                <p className="text-ink-2">
                  Uploads need a signature from your Self Agent ID key, which this page never holds. Run this where the key lives (.env.local), with the same clip:
                </p>
                <code className="block overflow-x-auto rounded-lg bg-bg-2 px-3 py-2 font-mono text-[12px] whitespace-pre">{slip.command}</code>
              </div>
            )}
            {slip?.kind === "preview" && (
              <div role="status" className="card swap p-5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-medium">Payout receipt</span>
                  <SourceBadge source="preview" fundedOnchain={false} />
                </div>
                <dl className="mt-4 grid gap-2 text-[14px]">
                  {slip.lines.map(([k, v]) => (
                    <div key={k} className="grid grid-cols-[96px_1fr] gap-3 border-t border-line pt-2">
                      <dt className="label pt-0.5">{k}</dt>
                      <dd>{k === "Mainnet tx" ? <span className="tick awaiting font-mono text-[12px] uppercase">{v}</span> : v}</dd>
                    </div>
                  ))}
                </dl>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

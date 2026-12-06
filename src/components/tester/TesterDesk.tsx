"use client";

import { ArrowUpRight, Smartphone, TriangleAlert, Upload } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { Rail, targetLine } from "@/components/bench/Slate";
import { TesterIllo } from "@/components/illos/PocketIllos";
import { SelfIdentity, type TesterIdentity } from "@/components/tester/SelfIdentity";
import { Illo } from "@/components/illos/Illo";
import { ApiNotice, CardHead, Chip, PageHead, SampleChip, Segmented } from "@/components/ui";
import type { ApiError, BenchCase, TextileQuoteResponse } from "@/lib/bench-model";
import { PAYOUT_LOCAL_TOKENS, TOKENS, type TokenSymbol } from "@/lib/celo-config";
import { postJson } from "@/lib/client/api";
import { signAgentRequest } from "@/lib/client/self-tester";
import { useCases } from "@/lib/client/use-cases";
import { detectDevice, type DetectedDevice } from "@/lib/client/device";
import { formatToken, isAddress, platformLabel, timecode } from "@/lib/format";
import { isRipioToken } from "@/lib/ripio";
import { clipReadErrorMessage, isUnreadableFileError, markAtClipEnd, PRACTICE_LABEL, switchNeedsConfirm, testerDeskView, verdictLine } from "@/lib/tester-desk";
import { localPayoutAllowed } from "@/lib/payout-rules";
import { loadReceipts, receiptForJob, saveReceipt, type TesterReceipt } from "@/lib/client/tester-receipts";
import { CLIP_EXT, MAX_CLIP_BYTES, MAX_MULTIPART_BYTES_ON_VERCEL, type ClipMime } from "@/lib/video";

async function sha256Hex(bytes: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}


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

function QuoteView({ q }: { q: TextileQuoteResponse }) {
  const to = q.corridor.to;
  if (q.status !== "preview" || !q.buyAmount) {
    return (
      <span className="text-warn">
        No one is offering this conversion right now{q.noQuoteReason === "no_makers_online" ? "" : ` (${q.noQuoteReason ?? "no quote"})`}. You can still submit, but the payout may be delayed until a conversion is available; USD₮ is paid without conversion.{q.retryAfterMs ? ` Try again in ${Math.ceil(q.retryAfterMs / 1000)} s.` : ""}
      </span>
    );
  }
  return (
    <div className="grid gap-1">
      <span>
        <span className="amount">{formatToken(q.sellAmount)}</span> is about <strong className="amount font-semibold">{formatToken(q.buyAmount, to, TOKENS[to].decimals > 2 ? 2 : 0)}</strong>{" "}
        <span className="text-ink-2">· indicative</span>
      </span>
      <span className="font-mono text-[12px] text-ink-2">
        1 USD₮ = {q.rate} {q.corridor.toDisplay} · fee {q.feeAmount ? formatToken(q.feeAmount, "USDT", 4) : "none"} · Textile FX preview quote; the rate is fixed at payout time
      </span>
      {isRipioToken(to) &&
        (q.ripioUrl ? (
          <a href={q.ripioUrl} target="_blank" rel="noopener noreferrer" className="link inline-flex items-center gap-1 text-[13px]">
            Ripio ramp preview · cash out {q.corridor.toDisplay} <ArrowUpRight size={12} aria-hidden />
          </a>
        ) : (
          <span className="text-[13px] text-ink-2">Add your payout address to build the Ripio cash-out link.</span>
        ))}
    </div>
  );
}

type Slip =
  | { kind: "preview"; lines: [string, string][] }
  | { kind: "error"; error: ApiError }
  | { kind: "done"; submissionId: string; verdictLine: string; agentId: string | null; payoutLine: string; earlier?: boolean };

const toApiError = (status: number, body: unknown): ApiError =>
  body && typeof body === "object" && "code" in body && "message" in body ? (body as ApiError) : { ok: false, code: "INTERNAL", message: `HTTP ${status}` };

interface WorkspaceProps {
  bounty: BenchCase;
  isPreview: boolean;
  device: DetectedDevice | null;
  identity: TesterIdentity;
  payoutAddress: string;
  setPayoutAddress: (v: string) => void;
  /** True while a recording is picked for this job and not yet submitted. */
  onDirty: (dirty: boolean) => void;
}

/**
 * Everything bound to one job: the clip, outcome, failure timestamp, payout
 * currency, quote and submission result. The desk mounts it with `key={job.id}`,
 * so switching jobs starts from a clean slate and nothing stale shows.
 */
function JobWorkspace({ bounty, isPreview, device, identity, payoutAddress, setPayoutAddress, onDirty }: WorkspaceProps) {
  // A retest is its own case: submissions go to it, not to the original (which is already paid).
  const jobId = bounty.retestCaseId ?? bounty.id;
  // A live run must come from a phone that matches the bounty's platform.
  const deviceProblem: string | null = isPreview || !device
    ? null
    : !device.isPhone
      ? `This looks like ${device.label}. Open this page on your phone: PocketLab pays only for runs recorded on a real phone.`
      : bounty.device.platform !== "any" && device.platform !== bounty.device.platform
        ? `This job needs ${platformLabel(bounty.device.platform)}; you are on ${platformLabel(device.platform ?? "any")}.`
        : null;

  /** `file` is an in-memory copy read right after the pick, `sha256` its hash. */
  const [clip, setClip] = useState<{ url: string; name: string; size: number; file: File; sha256: string } | null>(null);
  const [reading, setReading] = useState(false);
  const [clipError, setClipError] = useState<string | null>(null);
  const [duration, setDuration] = useState<number | null>(null);
  const [outcome, setOutcome] = useState<"bug" | "pass">("bug");
  const [failAt, setFailAt] = useState(0);
  const [failLabel, setFailLabel] = useState("");
  const [token, setToken] = useState<TokenSymbol>("USDT");
  const [quote, setQuote] = useState<{ token: TokenSymbol; state: "loading" | ApiError | TextileQuoteResponse } | null>(null);
  const [slip, setSlip] = useState<Slip | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const urlRef = useRef<string | null>(null);
  const previewRef = useRef<HTMLVideoElement>(null);
  const [markLocked, setMarkLocked] = useState(false);
  const [scrubbing, setScrubbing] = useState(false);
  const [pinKey, setPinKey] = useState(0);

  useEffect(
    () => () => {
      if (urlRef.current) URL.revokeObjectURL(urlRef.current);
    },
    [],
  );

  const pickSeq = useRef(0);
  async function onFile(file: File | undefined) {
    const seq = ++pickSeq.current;
    setSlip(null);
    if (urlRef.current) URL.revokeObjectURL(urlRef.current);
    urlRef.current = null;
    setDuration(null);
    onDirty(false);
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
    setClip(null);
    setReading(true);
    let copy: File;
    let sha256: string;
    try {
      // Read now, while the picker's permission is fresh; everything later uses this copy.
      const bytes = await file.arrayBuffer();
      sha256 = await sha256Hex(bytes);
      copy = new File([bytes], file.name, { type: file.type, lastModified: file.lastModified });
    } catch (err) {
      if (seq === pickSeq.current) {
        setReading(false);
        setClipError(clipReadErrorMessage(err));
      }
      return;
    }
    if (seq !== pickSeq.current) return;
    setReading(false);
    const url = URL.createObjectURL(copy);
    urlRef.current = url;
    setClip({ url, name: copy.name, size: copy.size, file: copy, sha256 });
    onDirty(true);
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
  const submitted = slip?.kind === "done";
  /** Textile FX converts at least 1 USD₮; smaller rewards are paid in USD₮ only. */
  const localOk = isPreview || localPayoutAllowed(bounty.rewardUsdt);
  const canSubmit =
    !submitted &&
    Boolean(clip) &&
    !reading &&
    (token === "USDT" || localOk) &&
    (outcome === "pass" || (failLabel.trim().length > 0 && markLocked)) &&
    (isPreview || (addressOk && identity.verified && duration !== null && Boolean(device) && !deviceProblem));

  /** Shows (and keeps) the receipt. Once a job has one, the page submits nothing more for it. */
  function showReceipt(r: { submissionId: string; verdictLine: string; agentId: string | null; payoutLine: string }, earlier = false) {
    onDirty(false);
    setSlip({ kind: "done", ...r, earlier });
    if (!isPreview) saveReceipt({ jobId, title: bounty.title, ...r, at: new Date().toISOString() });
  }

  async function submit() {
    if (!canSubmit || submitted) return;
    if (isPreview) {
      setSlip({
        kind: "preview",
        lines: [
          ["Job", `${PRACTICE_LABEL} · ${bounty.title.replace(/^Sample:\s*/, "")}`],
          ["Clip", `${clip?.name} · ${duration ? timecode(duration) : "—"}`],
          ["Outcome", outcome === "bug" ? `Bug found @ ${timecode(failAt)} · ${failLabel.trim()}` : "Passed"],
          ["Reward", "None · practice job, nothing is paid or owed"],
          ["Mainnet tx", "None · practice run"],
        ],
      });
      return;
    }
    if (!clip || !identity.agent || !device || deviceProblem || duration === null) return;
    const agent = identity.agent;
    setSlip(null);
    try {
      const clipSha256 = clip.sha256;
      const mime = clip.file.type as ClipMime;
      const manifest = {
        v: 1,
        jobId,
        verdict: outcome === "pass" ? "pass" : "fail",
        ...(outcome === "bug" ? { failure: { atSec: Math.round(failAt * 10) / 10, label: failLabel.trim() } } : {}),
        durationSec: Math.max(0.1, Math.round(duration * 10) / 10),
        device: {
          platform: device.platform ?? "android",
          model: device.model?.slice(0, 100),
          osVersion: device.osVersion?.slice(0, 50),
          browser: device.browser?.slice(0, 100),
        },
        payoutAddress,
        payoutToken: token,
        mimeType: mime,
        clipBytes: clip.size,
        clipSha256,
      };
      const submitUrl = `${window.location.origin}/api/submissions`;
      let res: Response;
      if (clip.size <= MAX_MULTIPART_BYTES_ON_VERCEL) {
        // Small clip: one signed multipart request (the signature covers the manifest, which binds the clip's SHA-256).
        setBusy("Signing and uploading…");
        const manifestText = JSON.stringify(manifest);
        const headers = await signAgentRequest(agent, "POST", submitUrl, manifestText);
        const form = new FormData();
        form.set("manifest", manifestText);
        form.set("clip", clip.file, `clip.${CLIP_EXT[mime]}`);
        res = await fetch(submitUrl, { method: "POST", headers, body: form });
      } else {
        // Larger clip: Self-signed upload token, direct upload to Vercel Blob, then a signed JSON manifest.
        setBusy("Requesting an upload slot…");
        const rand = [...crypto.getRandomValues(new Uint8Array(8))].map((b) => b.toString(16).padStart(2, "0")).join("");
        const pathname = `clips/${jobId}/${rand}.${CLIP_EXT[mime]}`;
        const multipart = clip.size > 5 * 1024 * 1024;
        const tokenUrl = `${window.location.origin}/api/uploads/token`;
        const tokenBody = JSON.stringify({ type: "blob.generate-client-token", payload: { pathname, multipart, clientPayload: JSON.stringify({ jobId, clipSha256 }) } });
        const tokenRes = await fetch(tokenUrl, { method: "POST", headers: { ...(await signAgentRequest(agent, "POST", tokenUrl, tokenBody)), "content-type": "application/json" }, body: tokenBody });
        const tokenJson = (await tokenRes.json().catch(() => null)) as { clientToken?: string; access?: "public" | "private" } | null;
        if (!tokenRes.ok || !tokenJson?.clientToken) {
          const earlier = tokenRes.status === 409 ? receiptForJob(jobId) : null;
          if (earlier) showReceipt(earlier, true);
          else setSlip({ kind: "error", error: toApiError(tokenRes.status, tokenJson) });
          return;
        }
        setBusy("Uploading the recording…");
        const { put } = await import("@vercel/blob/client");
        // The server says which store the token is for: "private" when CLIP_BLOB_PRIVATE_TOKEN is set.
        const blob = await put(pathname, clip.file, { access: tokenJson.access === "private" ? "private" : "public", token: tokenJson.clientToken, contentType: mime, multipart });
        setBusy("Signing the report…");
        const manifestText = JSON.stringify({ ...manifest, clipUrl: blob.url });
        const headers = await signAgentRequest(agent, "POST", submitUrl, manifestText);
        res = await fetch(submitUrl, { method: "POST", headers: { ...headers, "content-type": "application/json" }, body: manifestText });
      }
      const body = (await res.json().catch(() => null)) as {
        ok?: boolean;
        alreadySubmitted?: boolean;
        submission?: { id: string; verdict: string; failure?: { atSec: number; label: string } | null };
      } | null;
      if (res.ok && body?.submission) {
        showReceipt(
          {
            submissionId: body.submission.id,
            verdictLine: verdictLine(body.submission.verdict, body.submission.failure, timecode),
            agentId: identity.agentId,
            // A local-currency amount is fixed by a firm Textile FX quote at payout time; the quote shown before was indicative.
            payoutLine: `${formatToken(bounty.rewardUsdt)}${token === "USDT" ? " in USD₮" : ` converted to ${TOKENS[token].displaySymbol} via Textile FX at payout time (the earlier quote was indicative)`} to ${payoutAddress.slice(0, 6)}…${payoutAddress.slice(-4)}`,
          },
          Boolean(body.alreadySubmitted),
        );
      } else if (res.status === 409 && receiptForJob(jobId)) {
        // This browser already submitted this job (the response was lost, or Submit was tapped again).
        showReceipt(receiptForJob(jobId)!, true);
      } else setSlip({ kind: "error", error: toApiError(res.status, body) });
    } catch (err) {
      if (isUnreadableFileError(err)) {
        setClip(null);
        setClipError(clipReadErrorMessage(err));
      } else setSlip({ kind: "error", error: { ok: false, code: "INTERNAL", message: err instanceof Error ? err.message.split("\n")[0].slice(0, 300) : String(err) } });
    } finally {
      setBusy(null);
    }
  }

  /** Mark the second: scrubbing moves the playhead and the clip; releasing drops the pin and locks the timecode. */
  function scrubTo(t: number) {
    setMarkLocked(false);
    setScrubbing(true);
    setFailAt(Math.min(maxT, Math.max(0, t)));
    const v = previewRef.current;
    if (v && Number.isFinite(v.duration)) v.currentTime = Math.min(t, v.duration);
  }
  function releaseMark() {
    setScrubbing(false);
    setMarkLocked(true);
    setPinKey((k) => k + 1);
    navigator.vibrate?.(10);
  }

  const reason = busy
    ? busy
    : submitted
      ? "Submitted. The buyer reviews your run; you are paid automatically when they accept it."
      : !localOk && token !== "USDT"
        ? "Pick US dollar (USD₮): local currency needs a reward of at least 1 USD₮."
        : reading
      ? "Reading the video…"
      : !clip
      ? "Add a recording to continue."
      : !isPreview && duration === null
        ? "Reading the clip length…"
        : outcome === "bug" && !markLocked
          ? "Mark the second it broke: drag the playhead, or type the exact second."
          : outcome === "bug" && !failLabel.trim()
            ? "Describe what broke."
          : !addressOk && !isPreview
            ? "Add a valid payout address."
            : !isPreview && !identity.verified
              ? "Verify your tester ID with Self (step 2)."
              : deviceProblem
                ? "Open this page on the right phone."
                : isPreview
                  ? "Practice run: nothing is paid."
                  : `Ready: ${formatToken(bounty.rewardUsdt)} when the buyer accepts your run.`;
  const localTokens = PAYOUT_TOKENS.filter((t) => t !== "USDT");

  return (
    <div className="grid min-w-0 content-start gap-6">
      <section className="card">
        <CardHead title={<><span className="mr-2 text-ink-3">3</span>Recording</>} />
        <div className="card-body gap-5!">
          <label className="relative flex min-h-40 cursor-pointer flex-col items-center justify-center gap-2 rounded-[8px] border border-dashed border-line-2 bg-well p-5 text-center transition-colors hover:bg-bg-2">
            <input type="file" accept="video/mp4,video/webm" className="sr-only" disabled={submitted || Boolean(busy)} onChange={(e) => {
                void onFile(e.target.files?.[0]);
                // Lets the tester pick the same file again after an error.
                e.currentTarget.value = "";
              }} />
            {clip ? (
              <>
                <video
                  ref={previewRef}
                  src={clip.url}
                  muted
                  playsInline
                  controls
                  preload="metadata"
                  onLoadedMetadata={(e) => {
                    const v = e.currentTarget;
                    const apply = (d: number) => {
                      setDuration(d);
                      setFailAt((f) => Math.min(f, d));
                    };
                    if (Number.isFinite(v.duration)) return apply(v.duration);
                    // Chrome's MediaRecorder WebM has no duration in its header (Infinity):
                    // seek past the end so the browser computes it, then rewind.
                    const onChange = () => {
                      if (!Number.isFinite(v.duration)) return;
                      v.removeEventListener("durationchange", onChange);
                      apply(v.duration);
                      v.currentTime = 0;
                    };
                    v.addEventListener("durationchange", onChange);
                    v.currentTime = Number.MAX_SAFE_INTEGER;
                  }}
                  className="max-h-64 w-auto rounded-[8px] border border-line bg-black"
                />
                <span className="font-mono text-[13px] [overflow-wrap:anywhere]">
                  {clip.name} · {(clip.size / 1024 / 1024).toFixed(1)} MB · {duration ? timecode(duration) : "reading…"}
                </span>
                <span className="text-[13px] text-ink-2 underline">Tap to replace</span>
              </>
            ) : (
              <>
                <span aria-hidden className="grid h-12 w-12 place-items-center rounded-full border border-line-2 text-ink">
                  <Upload size={20} />
                </span>
                <span className="text-[17px] font-medium" aria-live="polite">{reading ? "Reading the video…" : "Add your screen recording"}</span>
                <span className="text-[13px] text-ink-2">MP4 or WebM, up to {MAX_CLIP_MB} MB. It uploads only when you submit.</span>
              </>
            )}
          </label>
          {clipError && <p className="text-[14px] text-fail">{clipError}</p>}

          <div className="grid gap-2">
            <span className="label">Outcome</span>
            <Segmented
              size="lg"
              label="Outcome"
              value={outcome}
              onChange={setOutcome}
              options={[
                { value: "bug", label: "It broke" },
                { value: "pass", label: "It worked" },
              ]}
            />
          </div>

          {outcome === "bug" && (
            <div className="grid gap-4">
              <div className="slate">
                <div className="slate-head">
                  <div className="min-w-0">
                    <h3 className="slate-run">Mark the second it broke</h3>
                    <p className="slate-device">Drag along the rail and let go on the frame where it breaks. Arrow keys move 0.1 s, Shift 1 s.</p>
                  </div>
                </div>
                <div className="slate-tc-wrap">
                  <span className="slate-tc-label">{markLocked ? "Marked at" : scrubbing ? "Let go to mark" : "Not marked yet"}</span>
                  <span className={`tc is-locked ${markLocked ? "is-fail" : scrubbing ? "" : "is-idle"}`} aria-live="polite">
                    {timecode(failAt)}
                  </span>
                </div>
                <Rail
                  duration={maxT}
                  pin={markLocked ? { atSec: failAt, tone: "fail" } : null}
                  pinKey={pinKey}
                  t={failAt}
                  scrubbing={scrubbing}
                  onSeek={scrubTo}
                  onRelease={releaseMark}
                  label="Failure timestamp"
                  valueText={`${timecode(failAt)}${markLocked ? ", marked" : ""}`}
                />
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <label className="flex items-center gap-2 text-[14px] text-ink-2">
                    Exact second
                    <input
                      type="number"
                      min={0}
                      max={maxT}
                      step={0.1}
                      value={failAt}
                      onChange={(e) => {
                        setFailAt(Math.min(maxT, Math.max(0, Number(e.target.value) || 0)));
                        setMarkLocked(true);
                      }}
                      className="field field-mono min-h-11! w-28 text-right tabular-nums"
                      aria-label="Failure timestamp in seconds"
                    />
                  </label>
                  {!clip && <span className="text-[13px] text-ink-2">Add the recording to scrub through it.</span>}
                </div>
              </div>
              {markLocked && markAtClipEnd(failAt, duration) && (
                <p className="text-[13px] text-warn" role="status">
                  You marked the very end of the clip. If it broke earlier, drag back to the moment it broke; the buyer jumps straight to this second.
                </p>
              )}
              <label className="grid gap-2">
                <span className="label">What broke?</span>
                <input className="field" value={failLabel} maxLength={120} onChange={(e) => setFailLabel(e.target.value)} placeholder="e.g. The pay button is hidden by the keyboard" />
              </label>
            </div>
          )}
        </div>
      </section>

      <section className="card">
        <CardHead title={<><span className="mr-2 text-ink-3">4</span>Payout</>} />
        <div className="card-body gap-5!">
          <div role="radiogroup" aria-label="Payout currency" className="radios">
            <button type="button" role="radio" aria-checked={token === "USDT"} className="radio" onClick={() => pickToken("USDT")}>
              <span className="mark" aria-hidden />
              <span>
                US dollar <span className="text-ink-2">(USD₮)</span>
                <span className="block text-[13px] text-ink-2">{isPreview ? "Practice job: nothing is paid." : "No conversion. Sent when the buyer accepts your run."}</span>
              </span>
              <span className="amount text-[14px]">{isPreview ? "Not paid" : formatToken(bounty.rewardUsdt)}</span>
            </button>
            <div className="grid">
              <button
                type="button"
                role="radio"
                aria-checked={token !== "USDT"}
                aria-disabled={!localOk}
                disabled={!localOk}
                className="radio disabled:opacity-60"
                onClick={() => localOk && token === "USDT" && pickToken(localTokens[0])}
              >
                <span className="mark" aria-hidden />
                <span>
                  Local currency
                  <span className="block text-[13px] text-ink-2">
                    {localOk
                      ? "Converted from USD₮ through Textile FX at payout time."
                      : `Starts at 1 USD₮ (the Textile FX minimum per conversion). This job pays ${formatToken(bounty.rewardUsdt)}, so it is paid in USD₮.`}
                  </span>
                </span>
                <span aria-hidden />
              </button>
              {token !== "USDT" && localOk && (
                <div className="grid gap-3 px-4 pb-4 pl-[46px]">
                  <label className="grid gap-1.5">
                    <span className="label">Currency</span>
                    <select className="field" value={token} onChange={(e) => pickToken(e.target.value as TokenSymbol)}>
                      {localTokens.map((t) => (
                        <option key={t} value={t}>
                          {FIAT_NAME[TOKENS[t].fiat] ?? TOKENS[t].fiat} · {TOKENS[t].displaySymbol}
                        </option>
                      ))}
                    </select>
                  </label>
                  <div className="text-[14px]" aria-live="polite">
                    {qs === "loading" ? <span className="text-ink-2">Getting an indicative quote…</span> : qs && qs.ok ? <QuoteView q={qs} /> : qs ? <ApiNotice error={qs} /> : null}
                  </div>
                </div>
              )}
            </div>
          </div>
          <label className="grid gap-2">
            <span className="label">Payout address{isPreview ? " (optional in practice)" : ""}</span>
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
        </div>
      </section>

      {deviceProblem && (
        <div role="alert" className="notice is-warn">
          <Smartphone aria-hidden />
          <p>{deviceProblem}</p>
        </div>
      )}
      {device && !isPreview && !deviceProblem && <p className="text-[13px] text-ink-2">Recording from {device.label}.</p>}
      {slip?.kind === "error" && <ApiNotice error={slip.error} />}
      {slip?.kind === "done" && (
        <div role="status" className="card swap">
          <CardHead title={slip.earlier ? "Already submitted" : "Recording submitted"} level={3} chip={<Chip kind="verified">Self-verified</Chip>} />
          {slip.earlier && <p className="card-body pb-0! text-[14px] text-ink-2">This recording was already saved for this job. Nothing new was sent.</p>}
          <dl className="rows card-body">
            {[
              ["Submission", slip.submissionId],
              ["Result", slip.verdictLine],
              ["Tester", slip.agentId ? `Self Agent ID #${slip.agentId}` : "Not recorded"],
              ["Payout", `${slip.payoutLine}, sent automatically when the buyer accepts your run. Not paid yet.`],
            ].map(([k, v]) => (
              <div key={k}>
                <dt>{k}</dt>
                <dd className="val">{v}</dd>
                <span aria-hidden />
              </div>
            ))}
          </dl>
        </div>
      )}
      {slip?.kind === "preview" && (
        <div role="status" className="card swap">
          <CardHead title="Practice receipt · nothing is paid" level={3} chip={<SampleChip text={PRACTICE_LABEL} />} />
          <dl className="rows card-body">
            {slip.lines.map(([k, v]) => (
              <div key={k}>
                <dt>{k}</dt>
                <dd className="val">{k === "Mainnet tx" ? <Chip kind="missing">{v}</Chip> : v}</dd>
                <span aria-hidden />
              </div>
            ))}
          </dl>
        </div>
      )}

      <div className="submitbar">
        <button type="button" onClick={submit} disabled={!canSubmit || Boolean(busy)} className="btn wide">
          {busy ? "Submitting…" : submitted ? (isPreview ? "Practice run submitted" : "Submitted ✓") : isPreview ? "Submit practice run (not paid)" : "Submit recording"}
        </button>
        <p className={`text-center text-[13px] ${canSubmit && !busy ? "text-ink-2" : "text-ink"}`} aria-live="polite">
          {reason}
        </p>
      </div>
    </div>
  );
}

/** Receipts of what this browser submitted. A submitted job leaves the open list; this keeps its trace. */
function MySubmissions() {
  const [list, setList] = useState<TesterReceipt[]>([]);
  useEffect(() => {
    const load = () => setList(loadReceipts());
    void Promise.resolve().then(load);
    window.addEventListener("pocketlab:receipts", load);
    return () => window.removeEventListener("pocketlab:receipts", load);
  }, []);
  if (list.length === 0) return null;
  return (
    <section className="card">
      <CardHead title={`Your submissions · ${list.length}`} />
      <ul className="list card-body">
        {list.map((r) => (
          <li key={r.submissionId} className="grid gap-1">
            <p className="font-medium">{r.title}</p>
            <p className="text-[13px] text-ink-2">{r.verdictLine}</p>
            <p className="text-[13px] text-ink-2">
              {r.payoutLine}. Paid automatically when the buyer accepts. <span className="font-mono">{r.submissionId.slice(0, 12)}…</span>
            </p>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** One job in the list: title, target phone, reward (or "Practice · not paid"). */
function JobRow({ b, active, onClick, practice }: { b: BenchCase; active: boolean; onClick: () => void; practice: boolean }) {
  return (
    <button type="button" role="radio" aria-checked={active} onClick={onClick} className="radio items-start!">
      <span className="mark mt-1" aria-hidden />
      <span className="min-w-0">
        <span className="block leading-snug font-medium">{practice ? b.title.replace(/^Sample:\s*/, "") : b.title}</span>
        <span className="block text-[13px] text-ink-2">
          {!practice && b.retestCaseId ? "Retest · " : ""}
          {targetLine(b.device)}
        </span>
      </span>
      <span className={`amount text-[14px] ${practice ? "text-ink-2" : ""}`}>{practice ? "Not paid" : formatToken(b.rewardUsdt)}</span>
    </button>
  );
}

/** The selected job as a slate: what to run, on which phone, for how much. */
function JobSlate({ b, practice }: { b: BenchCase; practice: boolean }) {
  return (
    <section className="slate" aria-label="Selected job">
      <header className="slate-head">
        <div className="min-w-0">
          <h3 className="slate-run">{practice ? "Practice job" : b.retestCaseId ? "Retest" : "Run #01"}</h3>
          <p className="slate-device">{targetLine(b.device)}</p>
        </div>
        {practice ? <SampleChip text={PRACTICE_LABEL} /> : b.fundedOnchain ? <Chip kind="verified">Paid on Celo</Chip> : <Chip kind="missing">Unfunded · no mainnet tx</Chip>}
      </header>
      <div className="slate-tc-wrap">
        <span className="slate-tc-label">{practice ? "Reward" : "Your reward"}</span>
        <span className={`tc ${practice ? "is-idle is-text" : ""}`}>{practice ? PRACTICE_LABEL : formatToken(b.rewardUsdt)}</span>
      </div>
      <p className="well text-[15px] leading-snug text-ink">
        <span className="label mr-2">Task</span>
        {b.task}
      </p>
      {!practice && <p className="slate-verdict">Paid from PocketLab&apos;s Altana wallet when the buyer accepts your run.</p>}
    </section>
  );
}

export function TesterDesk() {
  const { cases, loading, error, refresh } = useCases();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [practice, setPractice] = useState(false);
  const [dirty, setDirty] = useState(false);
  const view = testerDeskView({ cases, loading, error, selectedId, practice });
  const bounty = view.job;

  const [device, setDevice] = useState<DetectedDevice | null>(null);
  useEffect(() => {
    let alive = true;
    detectDevice().then((d) => alive && setDevice(d));
    return () => {
      alive = false;
    };
  }, []);
  const [payoutAddress, setPayoutAddress] = useState("");
  const [identity, setIdentity] = useState<TesterIdentity>({ agent: null, agentId: null, verified: false });

  /** Switch job (or practice); a picked but unsubmitted recording is only dropped after a confirm. */
  function switchTo(next: { id: string | null; practice: boolean }) {
    if ((next.id ?? null) === (bounty?.id ?? null) && next.practice === view.isPractice) return;
    if (switchNeedsConfirm(dirty, false) && !window.confirm("Switch jobs? The recording you picked for this job has not been submitted and will be cleared.")) return;
    setDirty(false);
    setSelectedId(next.id);
    setPractice(next.practice);
  }

  return (
    <div className="wrap pb-16">
      <PageHead
        title="Record one run on your phone"
        sub="Pick a paid test, run the task while your phone records the screen, and mark the second it breaks. One first-attempt reward per person."
      />

      <div className="grid grid-cols-[minmax(0,1fr)] gap-6 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
        <div className="grid min-w-0 content-start gap-6">
          <section className="card">
            <CardHead
              title={<><span className="mr-2 text-ink-3">1</span>Pick a test</>}
              chip={<span className="text-[13px] text-ink-2">{view.state === "loading" ? "Loading…" : view.state === "error" ? "Could not load" : `${view.jobs.length} open`}</span>}
            />
            <div className="card-body">
              {view.state === "loading" ? (
                <p className="text-ink-2">Loading the open tests…</p>
              ) : view.state === "error" ? (
                <div role="alert" className="notice is-fail">
                  <TriangleAlert aria-hidden />
                  <div className="grid justify-items-start gap-2">
                    <p>
                      Could not load the tests: <span className="break-words">{error}</span>
                    </p>
                    <button type="button" className="btn ghost btn-sm" onClick={refresh}>
                      Retry
                    </button>
                  </div>
                </div>
              ) : view.state === "jobs" ? (
                <div role="radiogroup" aria-label="Paid tests" className="radios">
                  {view.jobs.map((b) => (
                    <JobRow key={b.id} b={b} active={b.id === bounty?.id} practice={false} onClick={() => switchTo({ id: b.id, practice: false })} />
                  ))}
                </div>
              ) : (
                <div className="grid gap-3">
                  <p className="font-medium">No paid tests available right now</p>
                  <p className="text-[14px] text-ink-2">New paid tests appear here as soon as a buyer orders one. You can rehearse the flow on a sample job meanwhile; nothing is paid for it.</p>
                  {view.isPractice && bounty ? (
                    <button type="button" className="btn ghost btn-sm justify-self-start" onClick={() => switchTo({ id: null, practice: false })}>
                      Stop practice
                    </button>
                  ) : (
                    <button type="button" className="btn ghost btn-sm justify-self-start" onClick={() => switchTo({ id: null, practice: true })}>
                      Practice with a sample job (not paid)
                    </button>
                  )}
                </div>
              )}
              {bounty && <JobSlate b={bounty} practice={view.isPractice} />}
            </div>
          </section>

          <MySubmissions />

          <section className="card">
            <CardHead title={<><span className="mr-2 text-ink-3">2</span>Your Self tester ID</>} chip={identity.verified ? <Chip kind="verified">Verified</Chip> : undefined} />
            <div className="card-body">
              <SelfIdentity payoutAddress={payoutAddress} onPayoutAddress={setPayoutAddress} onChange={setIdentity} />
              <p className="text-[14px] text-ink-2">One first-attempt reward per person: a second agent of the same person shares the same slot.</p>
            </div>
          </section>

          <div className="how hidden lg:block">
            <div className="art">
              <Illo label="Isometric: a phone records its screen and uploads, and a coin appears on the payout tray." captions={["Screen recording", "Payout in USD₮ or local currency"]}>
                <TesterIllo />
              </Illo>
            </div>
          </div>
        </div>

        {bounty ? (
          <JobWorkspace
            key={`${view.isPractice ? "practice" : "job"}:${bounty.id}`}
            bounty={bounty}
            isPreview={view.isPractice}
            device={device}
            identity={identity}
            payoutAddress={payoutAddress}
            setPayoutAddress={setPayoutAddress}
            onDirty={setDirty}
          />
        ) : (
          <div className="grid min-w-0 content-start gap-6">
            <section className="card">
              <CardHead title={<><span className="mr-2 text-ink-3">3</span>Recording</>} />
              <p className="card-body text-ink-2">
                {view.state === "loading" ? "Loading the open tests…" : view.state === "error" ? "The tests could not be loaded. Retry above." : "Pick a paid test, or start a practice job, to record a run."}
              </p>
            </section>
          </div>
        )}
      </div>
    </div>
  );
}

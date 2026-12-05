"use client";

import { ArrowUpRight } from "lucide-react";
import { useState, type ReactNode } from "react";

import type { AltanaProofPublic, ApiError } from "@/lib/bench-model";
import { formatToken, truncateMiddle, txUrl } from "@/lib/format";

export type Tone = "neutral" | "live" | "fail" | "warn" | "idle";

const PILL_TONE: Record<Tone, string> = {
  neutral: "",
  live: "is-live",
  fail: "is-fail",
  warn: "is-warn",
  idle: "",
};

export function Pill({
  tone = "neutral",
  dot = false,
  mono = false,
  children,
  title,
  className = "",
}: {
  tone?: Tone;
  dot?: boolean;
  mono?: boolean;
  children: ReactNode;
  title?: string;
  className?: string;
}) {
  return (
    <span title={title} className={`pill ${PILL_TONE[tone]} ${mono ? "pill-mono" : ""} ${className}`}>
      {dot && <span aria-hidden className={`dot ${tone === "idle" ? "opacity-40" : ""}`} />}
      {children}
    </span>
  );
}

/** SAMPLE (no mainnet tx) vs VERIFIED MAINNET CASE vs UNFUNDED. `previewText` relabels the sample (e.g. "Practice · not paid"). */
export function SourceBadge({ source, fundedOnchain, previewText }: { source: "preview" | "store"; fundedOnchain: boolean; previewText?: string }) {
  if (source === "preview") {
    return (
      <Pill tone="warn" dot mono>
        {previewText ?? "SAMPLE · NOT PAID · NO MAINNET TX"}
      </Pill>
    );
  }
  if (fundedOnchain) {
    return (
      <Pill tone="live" dot mono>
        VERIFIED MAINNET CASE
      </Pill>
    );
  }
  return (
    <Pill tone="idle" dot mono>
      UNFUNDED · NO MAINNET TX
    </Pill>
  );
}

export function Status({ tone, children, className = "" }: { tone: "ok" | "bad" | "warn" | "idle"; children: ReactNode; className?: string }) {
  return (
    <span className={`status ${tone === "warn" ? "" : tone} ${className}`}>
      <i aria-hidden />
      {children}
    </span>
  );
}

/** A tx hash rendered as a Celoscan link, or an explicit AWAITING MAINNET TX slot. */
export function TxRef({
  hash,
  attributionVerified,
  compact = false,
}: {
  hash: string | null | undefined;
  attributionVerified?: boolean | null;
  compact?: boolean;
}) {
  const url = txUrl(hash);
  if (!url || !hash) {
    return <span className="tick awaiting font-mono text-[12px] tracking-[0.02em] uppercase">Awaiting mainnet tx</span>;
  }
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <a
        href={url}
        target="_blank"
        rel="noopener noreferrer"
        className="inline-flex items-center gap-0.5 font-mono text-[13px] text-ink underline decoration-line-2 underline-offset-3 hover:decoration-ink"
      >
        {truncateMiddle(hash, compact ? 6 : 10, compact ? 4 : 8)}
        <ArrowUpRight size={12} aria-hidden />
      </a>
      {attributionVerified !== undefined && <AttributionBadge verified={attributionVerified} />}
    </span>
  );
}

export function AttributionBadge({ verified }: { verified: boolean | null }) {
  if (verified === true) return <Status tone="ok">ERC-8021 tag OK</Status>;
  if (verified === false) return <Status tone="bad">ERC-8021 untagged</Status>;
  return <Status tone="idle">ERC-8021 unchecked</Status>;
}

/** Renders the structured 501 / error envelope. */
export function ApiNotice({ error, className = "" }: { error: ApiError; className?: string }) {
  const notWired = error.code === "NOT_WIRED_YET";
  return (
    <div
      role="status"
      className={`rounded-xl border px-4 py-3 text-[14px] leading-relaxed ${
        notWired ? "border-line bg-bg-2 text-ink" : "border-fail/40 bg-fail-tint text-ink"
      } ${className}`}
    >
      <div className={`label ${notWired ? "" : "text-fail!"}`}>
        {notWired ? `501 · Not wired yet${error.plannedTask ? ` · ${error.plannedTask}` : ""}` : error.code}
        {error.endpoint && <span className="normal-case tracking-normal"> · {error.endpoint}</span>}
      </div>
      <p className="mt-1 text-ink-2">{error.message}</p>
      {error.issues && error.issues.length > 0 && (
        <ul className="mt-1 list-inside list-disc text-fail">
          {error.issues.map((i) => (
            <li key={`${i.path}-${i.message}`}>
              {i.path ? `${i.path}: ` : ""}
              {i.message}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function CopyButton({ value, label = "Copy", className = "" }: { value: string; label?: string; className?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className={`btn ghost btn-sm h-8! px-3! text-[13px]! ${className}`}
      onClick={() => {
        navigator.clipboard?.writeText(value).then(
          () => {
            setCopied(true);
            setTimeout(() => setCopied(false), 1400);
          },
          () => {},
        );
      }}
      aria-label={`${label}: ${value}`}
    >
      {copied ? "Copied" : label}
    </button>
  );
}

/** Ferrow-style segmented control (radio group). */
export function Segmented<T extends string>({
  value,
  options,
  onChange,
  label,
  size = "md",
}: {
  value: T;
  options: { value: T; label: ReactNode }[];
  onChange: (v: T) => void;
  label: string;
  size?: "md" | "lg";
}) {
  return (
    <div role="radiogroup" aria-label={label} className={`seg ${size === "lg" ? "lg" : ""}`}>
      {options.map((o) => (
        <button key={o.value} type="button" role="radio" aria-checked={o.value === value} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function KeyValue({ k, children, className = "" }: { k: string; children: ReactNode; className?: string }) {
  return (
    <div className={`min-w-0 ${className}`}>
      <div className="label">{k}</div>
      <div className="mt-1 min-w-0 font-mono text-[14px] break-words text-ink">{children}</div>
    </div>
  );
}

export function CardHead({ title, aside, no }: { title: string; aside?: ReactNode; no?: string }) {
  return (
    <div className="card-head">
      <h3 className="flex min-w-0 items-center gap-3 text-[17px]!">
        {no && <span className="label rounded-md border border-line-2 px-1.5 py-0.5 text-accent-ink!">{no}</span>}
        <span className="min-w-0">{title}</span>
      </h3>
      {aside && <div className="flex shrink-0 items-center gap-2">{aside}</div>}
    </div>
  );
}

/** Two-tone editorial heading for sub-pages. */
export function PageHead({ no, kicker, title, muted, sub, aside }: { no: string; kicker: string; title: string; muted: string; sub: ReactNode; aside?: ReactNode }) {
  return (
    <header className="page-head">
      <p className="chapter-no">
        <span>{no}</span>
        {kicker}
      </p>
      <div className="flex flex-wrap items-end justify-between gap-4">
        <h1>
          {title} <span className="muted">{muted}</span>
        </h1>
        {aside}
      </div>
      <p className="sub">{sub}</p>
    </header>
  );
}

const PROOF_TITLE: Record<AltanaProofPublic["code"], string> = {
  OVER_CAP_REVERT: "Payment over the cap was refused",
  ALLOWLIST_REVERT: "Call to a contract off the allowlist was refused",
  SESSION_REVOKED: "Payment refused: the session was revoked",
  SESSION_EXPIRED: "Payment refused: the session expired",
  RELAY_ERROR: "The relay returned an error",
};

/** One technical line: label and value on their own line, wrapping anywhere so long revert strings stay inside the card. */
function TechLine({ k, children }: { k: string; children: ReactNode }) {
  return (
    <div className="min-w-0 [overflow-wrap:anywhere]">
      <dt className="text-ink-3">{k}</dt>
      <dd className="text-ink-2">{children}</dd>
    </div>
  );
}

/** Relay-simulation evidence that the session key was stopped. Never shows a tx hash: none exists. */
export function ProofNote({ proof, fresh }: { proof: AltanaProofPublic; fresh?: boolean }) {
  const title = PROOF_TITLE[proof.code];
  return (
    <div role="status" className="min-w-0 rounded-xl border border-fail/40 bg-fail-tint px-4 py-3 text-[14px] leading-relaxed text-ink">
      <p className="font-medium text-fail">{title}</p>
      <p className="mt-1 text-[13px] text-ink-2">
        Tried {formatToken(proof.attemptedAmount, proof.token)}
        {proof.headroom !== null && <> with {formatToken(proof.headroom, proof.token)} of headroom left</>}. {proof.label.replace(/^./, (c) => c.toUpperCase())}.
      </p>
      <p className="mt-1 text-[12px] text-ink-3">
        {proof.createdAt.replace("T", " ").slice(0, 19)} UTC · {proof.source === "server" ? "server" : "owner script"}
        {fresh === false ? " · cached" : ""}
      </p>
      <details className="mt-2 min-w-0">
        <summary className="cursor-pointer text-[13px] text-ink-2 underline decoration-line-2 underline-offset-3">{title} · technical details</summary>
        <dl className="mt-2 grid min-w-0 gap-1.5 font-mono text-[12px]">
          <TechLine k="code">{proof.code}</TechLine>
          <TechLine k="altana">{proof.altanaCode}</TechLine>
          {proof.revertName && <TechLine k="revert">{proof.revertName}</TechLine>}
          {proof.selector && <TechLine k="selector">{proof.selector}</TechLine>}
          {proof.relayMessage && <TechLine k="relay">{proof.relayMessage}</TechLine>}
        </dl>
      </details>
    </div>
  );
}

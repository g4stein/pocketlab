"use client";

import { ArrowUpRight, Ban, Check, CircleDashed, CircleHelp, Clock3, TriangleAlert } from "lucide-react";
import { useState, type CSSProperties, type ReactNode } from "react";

import type { AltanaProofPublic, ApiError } from "@/lib/bench-model";
import { formatToken, truncateMiddle, txUrl } from "@/lib/format";
import type { StepStatus } from "@/lib/release-verdict";

/* -------------------------------------------------------------------------- */
/* Evidence chip                                                               */
/* -------------------------------------------------------------------------- */

/**
 * What a status means as evidence. The icon carries the meaning; colour repeats it.
 *   verified  only with a tx hash or a recorded Self proof
 *   pending   waiting on a step that has not happened yet
 *   missing   no evidence (a step without a tx, a sample, an untagged payout)
 *   unknown   not checked
 *   refused   the chain, the gate or the relay said no
 * "Not applicable" gets no chip: render plain text (`<NotApplicable>`).
 */
export type ChipKind = "verified" | "pending" | "missing" | "unknown" | "refused";

const CHIP_ICON = { verified: Check, pending: Clock3, missing: CircleDashed, unknown: CircleHelp, refused: Ban } as const;

export function Chip({
  kind,
  children,
  standalone = false,
  title,
  className = "",
  style,
}: {
  kind: ChipKind;
  children: ReactNode;
  /** 28px tall when it stands on its own line, 24px inline. */
  standalone?: boolean;
  title?: string;
  className?: string;
  style?: CSSProperties;
}) {
  const Icon = CHIP_ICON[kind];
  return (
    <span className={`chip chip-${kind} ${standalone ? "lg" : ""} ${className}`} title={title} style={style}>
      <Icon aria-hidden strokeWidth={2} />
      <span>{children}</span>
    </span>
  );
}

export function NotApplicable({ children }: { children: ReactNode }) {
  return <span className="na">{children}</span>;
}

const STEP_CHIP: Record<Exclude<StepStatus, "not_applicable">, { kind: ChipKind; text: string }> = {
  verified: { kind: "verified", text: "Verified" },
  pending: { kind: "pending", text: "Pending" },
  missing: { kind: "missing", text: "Missing" },
  unknown: { kind: "unknown", text: "Not checked" },
  refused: { kind: "refused", text: "Refused" },
};

/** A release-verdict step status (src/lib/release-verdict.ts) as a chip. Never adds meaning of its own. */
export function StepChip({ status, verifiedText, className }: { status: StepStatus; verifiedText?: string; className?: string }) {
  if (status === "not_applicable") return <NotApplicable>Not applicable</NotApplicable>;
  const c = STEP_CHIP[status];
  return (
    <Chip kind={c.kind} className={className}>
      {status === "verified" && verifiedText ? verifiedText : c.text}
    </Chip>
  );
}

/** "Sample" and "Practice" carry no evidence at all: a dashed chip, never a verified one. */
export function SampleChip({ text = "Sample · no mainnet tx" }: { text?: string }) {
  return <Chip kind="missing">{text}</Chip>;
}

/* -------------------------------------------------------------------------- */
/* Time                                                                        */
/* -------------------------------------------------------------------------- */

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** Relative time under 7 days ("12s ago", "3h ago"), an absolute UTC date after ("3 Dec 2026"). */
export function when(now: number, at: string | number | null | undefined): string | null {
  if (!now || at === null || at === undefined) return null;
  const t = typeof at === "number" ? at : Date.parse(at);
  if (!Number.isFinite(t)) return null;
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 7 * 86400) {
    if (s < 90) return `${Math.max(1, s)}s ago`;
    if (s < 5400) return `${Math.round(s / 60)}m ago`;
    if (s < 129600) return `${Math.round(s / 3600)}h ago`;
    return `${Math.round(s / 86400)}d ago`;
  }
  const d = new Date(t);
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

/* -------------------------------------------------------------------------- */
/* Hashes, addresses, copy                                                     */
/* -------------------------------------------------------------------------- */

export function CopyButton({ value, label = "Copy", className = "" }: { value: string; label?: string; className?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className={`btn ghost btn-sm min-h-8! shrink-0 px-3! text-[13px]! ${className}`}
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

/** A hash or address, middle-truncated 6…4 on one line. The full value is in the tooltip (and the Copy button beside it). */
export function Hash({ value, href, className = "" }: { value: string; href?: string | null; className?: string }) {
  const short = truncateMiddle(value, 6, 4);
  if (!href) {
    return (
      <span className={`hash ${className}`} title={value}>
        {short}
      </span>
    );
  }
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className={`hash link ${className}`} title={value}>
      {short}
      <ArrowUpRight size={12} aria-hidden />
    </a>
  );
}

/** A tx hash as a Celoscan link, or a dashed "No tx yet" chip. `attributionVerified` adds the ERC-8021 tag chip. */
export function TxRef({ hash, attributionVerified, missingText = "No tx yet" }: { hash: string | null | undefined; attributionVerified?: boolean | null; missingText?: string }) {
  const url = txUrl(hash);
  if (!url || !hash) return <Chip kind="missing">{missingText}</Chip>;
  return (
    <span className="inline-flex min-w-0 flex-wrap items-center gap-2">
      <Hash value={hash} href={url} />
      {attributionVerified !== undefined && <AttributionChip verified={attributionVerified} />}
    </span>
  );
}

export function AttributionChip({ verified }: { verified: boolean | null }) {
  if (verified === true) return <Chip kind="verified">ERC-8021 tag checked</Chip>;
  if (verified === false) return <Chip kind="missing">Untagged</Chip>;
  return <Chip kind="unknown">Tag not checked</Chip>;
}

/** Card evidence footer: the hash link, Copy, and when it was last read. */
export function EvidenceFoot({ hash, checked, children }: { hash?: string | null; checked?: string | null; children?: ReactNode }) {
  return (
    <div className="card-foot">
      {hash && txUrl(hash) ? (
        <>
          <Hash value={hash} href={txUrl(hash)} />
          <CopyButton value={hash} />
        </>
      ) : null}
      {children}
      {checked && <span className="ml-auto text-ink-3">Checked {checked}</span>}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Layout pieces                                                               */
/* -------------------------------------------------------------------------- */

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
  size?: "sm" | "md" | "lg";
}) {
  return (
    <div role="radiogroup" aria-label={label} className={`seg ${size === "md" ? "" : size}`}>
      {options.map((o) => (
        <button key={o.value} type="button" role="radio" aria-checked={o.value === value} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** Card head: a plain-sentence title and at most one chip. `id` keeps the old card code (J1, A, …) addressable. */
export function CardHead({ title, chip, id, level = 2 }: { title: ReactNode; chip?: ReactNode; id?: string; level?: 2 | 3 }) {
  const H = level === 2 ? "h2" : "h3";
  return (
    <div className="card-head">
      <H id={id}>{title}</H>
      {chip && <div className="flex min-w-0 shrink-0 items-center">{chip}</div>}
    </div>
  );
}

/** Sub-page heading: one plain sentence. */
export function PageHead({ title, sub, aside }: { title: string; sub: ReactNode; aside?: ReactNode }) {
  return (
    <header className="page-head">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <h1>{title}</h1>
        {aside}
      </div>
      <p className="sub">{sub}</p>
    </header>
  );
}

/** Hairline label/value rows. Under 480px the label stacks above the value and its Copy button. */
export function Row({ k, children, copy }: { k: string; children: ReactNode; copy?: string | null }) {
  return (
    <div>
      <dt>{k}</dt>
      <dd className="val">{children}</dd>
      {copy ? <CopyButton value={copy} /> : <span aria-hidden />}
    </div>
  );
}

/** Renders the structured error envelope in plain words. */
export function ApiNotice({ error, className = "" }: { error: ApiError; className?: string }) {
  const notWired = error.code === "NOT_WIRED_YET";
  return (
    <div role="status" className={`notice ${notWired ? "" : "is-fail"} ${className}`}>
      <TriangleAlert aria-hidden />
      <div className="min-w-0">
        <p className="text-ink">{error.message}</p>
        {error.issues && error.issues.length > 0 && (
          <ul className="mt-1 list-inside list-disc text-ink-2">
            {error.issues.map((i) => (
              <li key={`${i.path}-${i.message}`}>
                {i.path ? `${i.path}: ` : ""}
                {i.message}
              </li>
            ))}
          </ul>
        )}
        <p className="mt-1 font-mono text-[12px] text-ink-3">
          {notWired ? `Not wired yet${error.plannedTask ? ` · ${error.plannedTask}` : ""}` : error.code}
          {error.endpoint ? ` · ${error.endpoint}` : ""}
        </p>
      </div>
    </div>
  );
}

const PROOF_TITLE: Record<AltanaProofPublic["code"], string> = {
  OVER_CAP_REVERT: "A payment over the daily cap was refused",
  ALLOWLIST_REVERT: "A call to a contract off the allowlist was refused",
  SESSION_REVOKED: "A payment was refused: the session was revoked",
  SESSION_EXPIRED: "A payment was refused: the session expired",
  RELAY_ERROR: "The relay returned an error",
};

/** One technical line: label and value on their own line, wrapping anywhere so long revert strings stay inside. */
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
    <div role="status" className="grid min-w-0 gap-1.5 text-[14px] leading-relaxed">
      <div className="flex flex-wrap items-center gap-2">
        <Chip kind={proof.code === "RELAY_ERROR" ? "unknown" : "refused"}>{proof.code === "RELAY_ERROR" ? "Relay error" : "Refused"}</Chip>
        <span className="font-medium text-ink">{title}</span>
      </div>
      <p className="text-ink-2">
        It tried to pay <span className="amount">{formatToken(proof.attemptedAmount, proof.token)}</span>
        {proof.headroom !== null && (
          <>
            {" "}
            with <span className="amount">{formatToken(proof.headroom, proof.token)}</span> left under the cap
          </>
        )}
        . {proof.label.replace(/^./, (c) => c.toUpperCase())}.
      </p>
      <p className="text-[13px] text-ink-3">
        {proof.createdAt.replace("T", " ").slice(0, 16)} UTC · recorded by the {proof.source === "server" ? "server" : "owner script"}
        {fresh === false ? " · cached" : ""}
      </p>
      <details className="min-w-0">
        <summary className="cursor-pointer text-[13px] text-ink-2 underline decoration-line-2 underline-offset-3">Technical details</summary>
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

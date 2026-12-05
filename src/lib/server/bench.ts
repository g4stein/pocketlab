/** Maps store records into the client-safe bench view models. */
import "server-only";

import type {
  BenchCase,
  BenchDevice,
  BenchReceiptLine,
  BenchRun,
  NetworkProfile,
  ReceiptRun,
} from "@/lib/bench-model";
import { ripioRampUrl } from "@/lib/ripio";
import { isPrivateClip } from "@/lib/server/clip-links";
import type { Database, QACase, ReceiptEvent, TestRun } from "@/lib/store";

const byCreatedAt = <T extends { createdAt: string }>(a: T, b: T) => a.createdAt.localeCompare(b.createdAt);

function deviceFor(c: QACase): BenchDevice {
  return {
    platform: c.platform,
    viewport: c.targetDevice?.viewport ?? "360x800",
    network: (c.targetDevice?.network ?? "5g") as NetworkProfile,
  };
}

/**
 * What the tester's phone reported, as one readable line ("Pixel 8 · Android 14 · Chrome 131").
 * Older submissions stored a raw user-agent string as the model; summarise those instead of
 * showing "Mozilla/5.0 (…".
 */
export function recordedOn(d: { platform: string; model?: string; osVersion?: string; browser?: string }): string | undefined {
  const model = d.model?.trim();
  if (model && /^Mozilla\//.test(model)) {
    const android = model.match(/Android (\d+(?:\.\d+)?)/)?.[0];
    const ios = model.match(/OS (\d+(?:_\d+)*) like Mac OS X/)?.[1];
    const os = android ?? (ios ? `iOS ${ios.replace(/_/g, ".")}` : undefined);
    const browser = model.match(/(?:CriOS|Chrome)\/(\d+)/)?.[1];
    return [d.platform === "ios" ? "iPhone" : "Android phone", os, browser ? `Chrome ${browser}` : undefined].filter(Boolean).join(" · ");
  }
  const parts = [model, d.osVersion, d.browser].filter((x): x is string => Boolean(x && x.trim()));
  return parts.length ? parts.join(" · ") : undefined;
}

/** Only https clips (or same-origin paths) are rendered in a <video>. */
function safeClipUrl(url: string): string | null {
  try {
    const u = new URL(url);
    return u.protocol === "https:" ? u.toString() : null;
  } catch {
    return url.startsWith("/") && !url.startsWith("//") ? url : null;
  }
}

export interface BenchViewOptions {
  /** Dev only: unfunded cases (no x402 funding receipt) show their clips without an unlock. */
  unpaidUnlocked?: boolean;
}

export const LOCKED_FAILURE_LABEL = "Withheld · the buyer unlocks it over x402";

/**
 * True when `address` paid the x402 unlock for this order. An unlock is private
 * to the buyer who paid it: it never makes the clip public on the bench.
 */
export function isCaseUnlockedFor(db: Database, c: QACase, address: string | null | undefined): boolean {
  if (!address) return false;
  const who = address.toLowerCase();
  return db.receipts.some((r) => r.kind === "x402_unlock_received" && r.caseId === c.id && Boolean(r.txHash) && r.from?.toLowerCase() === who);
}

/**
 * Whether the PUBLIC bench (GET /api/cases) may show a run's clip and failure label.
 * Funded cases: never, whoever unlocked them. Dev only: unfunded cases are shown.
 */
export function isPubliclyVisible(c: QACase, opts: BenchViewOptions = {}): boolean {
  return Boolean(opts.unpaidUnlocked) && !c.fundingReceiptId;
}

function toBenchRun(db: Database, c: QACase, run: TestRun, label: string, opts: BenchViewOptions, firstRun?: TestRun): BenchRun {
  const sub = db.submissions
    .filter((s) => s.runId === run.id)
    .sort(byCreatedAt)
    .at(-1);
  const base = deviceFor(c);
  // Private clips are never on the public bench, not even dev-only unfunded ones: only signed buyer links play them.
  const locked = sub !== undefined && (!isPubliclyVisible(c, opts) || isPrivateClip(sub));
  return {
    id: run.id,
    label,
    kind: run.kind,
    verdict: sub?.verdict ?? null,
    clipUrl: sub && !locked ? safeClipUrl(sub.clipUrl) : null,
    locked,
    durationSec: sub?.clipDurationSec ?? 0,
    failure: sub?.failure ? { atSec: sub.failure.atSec, label: locked ? LOCKED_FAILURE_LABEL : sub.failure.label } : null,
    passAtSec: sub?.verdict === "pass" ? sub.clipDurationSec : null,
    device: {
      ...base,
      platform: sub?.device.platform ?? base.platform,
      model: sub ? recordedOn(sub.device) : undefined,
    },
    tester: {
      verifiedHuman: Boolean(run.selfAgentId && run.humanNullifier),
      sameHumanAsRun01: run.kind === "retest" && firstRun ? run.humanNullifier === firstRun.humanNullifier : null,
    },
    caseStatus: c.status,
  };
}

function latestRun(db: Database, caseId: string, kind: TestRun["kind"]): TestRun | undefined {
  return db.runs
    .filter((r) => r.caseId === caseId && r.kind === kind)
    .sort(byCreatedAt)
    .at(-1);
}

const STEP_LABEL: Record<ReceiptEvent["kind"], string> = {
  buy_call: "PRE-FLIGHT",
  x402_payment_received: "X402",
  x402_unlock_received: "X402 · UNLOCK",
  x402_payment_sent: "X402 · SENT",
  payout_transfer: "PAYOUT",
  textile_swap: "TEXTILE FX",
  erc8004_register: "ERC-8004",
  altana_wallet_created: "ALTANA · WALLET",
  altana_session_granted: "ALTANA · GRANT",
  altana_session_revoked: "ALTANA · REVOKE",
  altana_execute: "ALTANA · EXECUTE",
};

const TITLE: Record<ReceiptEvent["kind"], string> = {
  buy_call: "usebuy.ai pre-flight call",
  x402_payment_received: "Test commissioned over x402",
  x402_unlock_received: "Recording unlocked over x402",
  x402_payment_sent: "x402 payment sent",
  payout_transfer: "Tester payout",
  textile_swap: "Textile FX conversion",
  erc8004_register: "ERC-8004 identity registered",
  altana_wallet_created: "Altana wallet created",
  altana_session_granted: "Session key granted",
  altana_session_revoked: "Session key revoked",
  altana_execute: "Altana session call",
};

/** Step suffix per run label; an earlier retest never reads as "RUN #02". */
const RUN_STEP: Record<ReceiptRun, string> = { "RUN #01": "RUN #01", "RUN #02": "RUN #02", "EARLIER RETEST": "RETEST (earlier)" };

export function toReceiptLine(r: ReceiptEvent, runLabel?: ReceiptRun): BenchReceiptLine {
  const rampUrl = r.kind === "payout_transfer" && r.txHash
    ? ripioRampUrl({ token: r.token, amount: r.amount, address: r.to })
    : null;
  const perRun = r.kind === "x402_payment_received" || r.kind === "x402_unlock_received" || r.kind === "payout_transfer";
  return {
    id: r.id,
    kind: r.kind,
    ...(perRun && runLabel ? { run: runLabel } : {}),
    ...(r.caseId ? { caseId: r.caseId } : {}),
    step: perRun && runLabel ? `${STEP_LABEL[r.kind]} · ${RUN_STEP[runLabel]}` : STEP_LABEL[r.kind],
    title: TITLE[r.kind],
    detail: r.meta?.detail,
    token: r.token,
    amount: r.amount,
    txHash: r.txHash ?? null,
    attributionVerified: r.attributionVerified,
    attributionCodes: r.attributionCodes,
    status: r.txHash ? "settled" : "awaiting",
    rampUrl,
    to: (r.kind === "textile_swap" ? r.meta?.recipient : r.to) ?? r.to ?? null,
    createdAt: r.createdAt,
  };
}

/** The original case's receipts are Run #01, the shown (latest) retest's are Run #02, older retests are earlier retests. */
function runLabelFor(caseId: string | undefined, originalId: string, shownRetestId: string | undefined): ReceiptRun {
  if (caseId === originalId) return "RUN #01";
  return shownRetestId && caseId === shownRetestId ? "RUN #02" : "EARLIER RETEST";
}

/** Keeps the first line per receipt id (a receipt can be reachable twice, e.g. a revoke tied to a case). */
function dedupeById(lines: BenchReceiptLine[]): BenchReceiptLine[] {
  const seen = new Set<string>();
  return lines.filter((l) => (seen.has(l.id) ? false : (seen.add(l.id), true)));
}

export function listBenchCases(db: Database, opts: BenchViewOptions = {}): BenchCase[] {
  const originals = db.cases.filter((c) => !c.retestOfCaseId);
  return originals
    .map((c): BenchCase => {
      const retests = db.cases.filter((r) => r.retestOfCaseId === c.id).sort(byCreatedAt);
      const retest = retests.at(-1);
      const firstRun = latestRun(db, c.id, "first_attempt");
      const retestRun = retest ? latestRun(db, retest.id, "retest") : undefined;

      const caseIds = new Set([c.id, ...retests.map((r) => r.id)]);
      const caseReceipts = db.receipts
        .filter((r) => r.caseId && caseIds.has(r.caseId))
        .sort(byCreatedAt)
        .map((r) => toReceiptLine(r, runLabelFor(r.caseId, c.id, retest?.id)));
      const revoke = db.receipts
        .filter((r) => r.kind === "altana_session_revoked" && r.createdAt >= c.createdAt)
        .sort(byCreatedAt)
        .at(-1);

      const funding = c.fundingReceiptId ? db.receipts.find((r) => r.id === c.fundingReceiptId) : undefined;

      return {
        id: c.id,
        source: "store",
        fundedOnchain: Boolean(funding?.txHash),
        title: c.task.length > 64 ? `${c.task.slice(0, 63)}…` : c.task,
        requesterName: c.requesterName ?? null,
        requesterAgentAddress: c.requesterAgentAddress,
        retestCaseId: retest?.id ?? null,
        releaseUrl: c.releaseUrl,
        task: c.task,
        device: deviceFor(c),
        // The open job is the retest once one was ordered: show its reward, not the original's.
        rewardUsdt: retest?.rewardUsdt ?? c.rewardUsdt,
        status: retest?.status ?? c.status,
        before: firstRun ? toBenchRun(db, c, firstRun, "RUN #01", opts) : null,
        after: retest && retestRun ? toBenchRun(db, retest, retestRun, "RUN #02", opts, firstRun) : null,
        // The revoke is a session event shown for context, never a payment of this case.
        receipts: dedupeById(revoke ? [...caseReceipts, toReceiptLine(revoke)] : caseReceipts),
        createdAt: c.createdAt,
      };
    })
    .sort((a, b) => (b.createdAt ?? "").localeCompare(a.createdAt ?? ""));
}

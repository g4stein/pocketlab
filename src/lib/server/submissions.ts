/**
 * The signed submission manifest and how a verified submission is stored.
 *
 * The tester agent signs the manifest string with its Self Agent ID key. The
 * manifest carries the clip's SHA-256, so the signature binds the exact video
 * bytes without signing 25 MB of multipart body.
 */
import "server-only";

import { z } from "zod";

import { closedJobMessage, LOCAL_PAYOUT_TOO_SMALL, localPayoutAllowed } from "@/lib/payout-rules";
import type { VerifiedTester } from "@/lib/self-gate";
import { newId, nowIso, PayoutTokenSchema, type Database, type Submission, type TestRun } from "@/lib/store";
import { CLIP_MIMES, MAX_CLIP_BYTES, type ClipMime } from "@/lib/video";

const Address = z.string().regex(/^0x[0-9a-fA-F]{40}$/, "expected 0x-prefixed 20-byte address");

const DeviceObject = z.object({
  platform: z.enum(["ios", "android"]),
  model: z.string().trim().max(100).optional(),
  osVersion: z.string().trim().max(50).optional(),
  browser: z.string().trim().max(100).optional(),
});

export const ManifestSchema = z
  .object({
    v: z.literal(1),
    jobId: z.string().regex(/^[A-Za-z0-9_-]{1,100}$/),
    verdict: z.enum(["pass", "fail", "blocked"]),
    failure: z.object({ atSec: z.number().nonnegative().max(600), label: z.string().trim().min(1).max(120) }).optional(),
    durationSec: z.number().positive().max(600),
    /** A device object, or a plain string such as "Pixel 7 · Android 15 · Chrome 131" (stored as the model). */
    device: z.union([DeviceObject, z.string().trim().min(1).max(100)]),
    platform: z.enum(["ios", "android"]).optional(),
    payoutAddress: Address,
    payoutToken: PayoutTokenSchema,
    mimeType: z.enum(CLIP_MIMES as [string, ...string[]]),
    clipBytes: z.number().int().positive().max(MAX_CLIP_BYTES),
    clipSha256: z.string().regex(/^[0-9a-f]{64}$/),
    /** Only for the JSON path: the Vercel Blob URL returned by the client upload. */
    clipUrl: z.url({ protocol: /^https$/ }).optional(),
    notes: z.string().max(2000).optional(),
  })
  .strict()
  .superRefine((m, ctx) => {
    if (m.verdict !== "pass" && !m.failure) ctx.addIssue({ code: "custom", path: ["failure"], message: "fail/blocked verdicts need failure { atSec, label }" });
    if (m.failure && m.failure.atSec > m.durationSec) ctx.addIssue({ code: "custom", path: ["failure", "atSec"], message: "failure.atSec is past the end of the clip" });
  });
export type Manifest = z.infer<typeof ManifestSchema>;

export function parseManifest(raw: string): { ok: true; manifest: Manifest } | { ok: false; error: z.ZodError | null } {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return { ok: false, error: null };
  }
  const parsed = ManifestSchema.safeParse(value);
  return parsed.success ? { ok: true, manifest: parsed.data } : { ok: false, error: parsed.error };
}

export type JobCheck = { ok: true; isRetest: boolean } | { ok: false; status: 404 | 409; message: string };

/** The job must be an open case; whether it is a retest comes from the store, never from the client. */
export function checkJob(db: Database, jobId: string): JobCheck {
  const c = db.cases.find((x) => x.id === jobId);
  if (!c) return { ok: false, status: 404, message: `Case ${jobId} not found` };
  if (c.status !== "open" && c.status !== "claimed") return { ok: false, status: 409, message: closedJobMessage(c.status) };
  return { ok: true, isRetest: Boolean(c.retestOfCaseId) };
}

/**
 * A repeat of a submission that already landed: same job, same clip (signed
 * SHA-256). Covers a second tap on Submit and a retry after the first response
 * was lost (the tester's connection dropped). Answering with the stored
 * submission lets the tester see their receipt instead of a "job closed" error.
 * Matching the hash needs the clip itself, so this tells a stranger nothing.
 */
export function findRepeatSubmission(db: Database, m: Pick<Manifest, "jobId" | "clipSha256">): { submission: Submission; run: TestRun } | null {
  const sub = db.submissions.find((s) => s.caseId === m.jobId && s.clipSha256 === m.clipSha256);
  const run = sub ? db.runs.find((r) => r.id === sub.runId) : undefined;
  return sub && run ? { submission: sub, run } : null;
}

/** Local-currency payouts need a reward of at least 1 USD₮ (Textile FX minimum); checked before any upload is stored. */
export function checkPayoutToken(db: Database, m: Pick<Manifest, "jobId" | "payoutToken">): { ok: true } | { ok: false; message: string } {
  if (m.payoutToken === "USDT") return { ok: true };
  const c = db.cases.find((x) => x.id === m.jobId);
  if (!c || localPayoutAllowed(c.rewardUsdt)) return { ok: true };
  return { ok: false, message: LOCAL_PAYOUT_TOO_SMALL };
}

/**
 * A run must be recorded on the platform the buyer ordered ("any" accepts both).
 * The platform comes from the signed manifest: the device object, else the
 * top-level `platform`. A manifest that names neither is accepted as before.
 */
export function checkPlatform(db: Database, m: Manifest): { ok: true } | { ok: false; message: string } {
  const c = db.cases.find((x) => x.id === m.jobId);
  if (!c || c.platform === "any") return { ok: true };
  const reported = typeof m.device === "string" ? m.platform : m.device.platform;
  if (!reported || reported === c.platform) return { ok: true };
  const name = (p: string) => (p === "ios" ? "an iPhone" : "an Android phone");
  return { ok: false, message: `This job needs ${name(c.platform)}; the recording came from ${name(reported)}.` };
}

/**
 * Writes the run + submission for a gate-approved tester. Returns null if this human already submitted.
 * `storage` is where the clip went; "blob-private" marks `clipUrl` as an internal private-store reference.
 */
export function recordSubmission(
  db: Database,
  m: Manifest,
  tester: VerifiedTester,
  clipUrl: string,
  storage?: NonNullable<Submission["clipStorage"]>,
): { run: TestRun; submission: Submission } | { conflict: string } {
  const c = db.cases.find((x) => x.id === m.jobId);
  if (!c) return { conflict: "Case disappeared" };
  // Re-checked inside the atomic store update: two testers whose uploads passed
  // checkJob at the same time cannot both land on one order, and a late upload
  // cannot reopen an order that was already accepted or paid.
  if (c.status !== "open" && c.status !== "claimed") return { conflict: closedJobMessage(c.status) };
  if (db.payouts.some((p) => p.caseId === c.id)) return { conflict: `Case ${c.id} already has an accepted recording` };
  const kind: TestRun["kind"] = c.retestOfCaseId ? "retest" : "first_attempt";
  const already = db.runs.find((r) => r.caseId === c.id && r.humanNullifier === tester.humanNullifier && r.status !== "rejected" && r.status !== "expired");
  if (already && db.submissions.some((s) => s.runId === already.id)) return { conflict: "This human already submitted a recording for this case" };

  const at = nowIso();
  const beforeRunId = c.retestOfCaseId
    ? db.runs
        .filter((r) => r.caseId === c.retestOfCaseId && r.kind === "first_attempt")
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
        .at(-1)?.id
    : undefined;

  const run: TestRun = already ?? {
    id: newId("run"),
    caseId: c.id,
    kind,
    createdAt: at,
    updatedAt: at,
    testerAgentAddress: tester.agentAddress,
    selfAgentId: tester.selfAgentId,
    humanNullifier: tester.humanNullifier,
    payoutToken: m.payoutToken,
    payoutAddress: m.payoutAddress,
    status: "submitted",
    beforeRunId,
  };
  if (!already) db.runs.push(run);
  else Object.assign(run, { status: "submitted", updatedAt: at, payoutToken: m.payoutToken, payoutAddress: m.payoutAddress });

  const device = typeof m.device === "string" ? { platform: m.platform ?? (c.platform === "ios" ? "ios" : "android"), model: m.device } : m.device;
  const submission: Submission = {
    id: newId("sub"),
    runId: run.id,
    caseId: c.id,
    createdAt: at,
    clipUrl,
    ...(storage ? { clipStorage: storage } : {}),
    clipBytes: m.clipBytes,
    clipMime: m.mimeType as ClipMime,
    clipSha256: m.clipSha256,
    clipDurationSec: m.durationSec,
    device,
    verdict: m.verdict,
    failure: m.verdict === "pass" ? undefined : m.failure,
    notes: m.notes,
  };
  db.submissions.push(submission);
  c.status = "submitted";
  c.updatedAt = at;
  return { run, submission };
}

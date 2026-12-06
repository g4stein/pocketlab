import { HEADERS } from "@selfxyz/agent-sdk";

import { apiError, badRequest, json } from "@/lib/server/api";
import { blobConfigured, clipStorageMode, isOwnBlobClipUrl, saveClip, sha256Hex, verifyRemoteClip, type ClipStorageMode } from "@/lib/server/clip-storage";
import { checkJob, checkPayoutToken, checkPlatform, findRepeatSubmission, parseManifest, recordSubmission, type Manifest } from "@/lib/server/submissions";
import { gateErrorBody, toPublicLog, verifyTesterAgentForJob, type GateResult } from "@/lib/self-gate";
import { getStore } from "@/lib/store";
import { clipMatchesDeclared, MAX_CLIP_BYTES, type ClipMime } from "@/lib/video";

/** Multipart overhead allowance on top of the 25 MB clip. */
const MAX_BODY_BYTES = MAX_CLIP_BYTES + 64 * 1024;
const MAX_MANIFEST_BYTES = 8 * 1024;

/**
 * Tester submission (Self-gated).
 *
 * Two transports, both signed with the tester agent's Self Agent ID key over the
 * manifest string (x-self-agent-* headers):
 *   multipart/form-data  manifest=<json>  clip=<video/mp4|video/webm ≤ 25 MB>
 *                        (on Vercel the platform caps bodies at 4.5 MB: use Blob for larger clips)
 *   application/json     body = manifest with clipUrl from a Vercel Blob client upload
 *                        (token from POST /api/uploads/token, also Self-gated; with
 *                        CLIP_BLOB_PRIVATE_TOKEN the upload is `access: "private"`)
 *
 * Checks, in order: manifest shape → open case (retest-ness from the store) →
 * verifyTesterAgentForJob (403 unverified, 429 same-human first attempt) →
 * size, MIME + magic bytes, SHA-256 equals the signed manifest → store.
 */
export async function POST(req: Request) {
  const type = (req.headers.get("content-type") ?? "").toLowerCase();
  const length = Number(req.headers.get("content-length") ?? "0");
  if (length > MAX_BODY_BYTES) return apiError(413, { code: "PAYLOAD_TOO_LARGE", message: "Clip is over 25 MB" });

  // An unsigned request is refused (and logged) before any upload body is read.
  if (!req.headers.get(HEADERS.SIGNATURE)) {
    const r = await verifyTesterAgentForJob(req, "unsigned-submission", false, { signedBody: "" });
    if (!r.ok) return json(gateErrorBody(r), r.status);
  }

  if (type.startsWith("multipart/form-data")) return multipart(req);
  if (type.startsWith("application/json")) return jsonManifest(req);
  return apiError(415, { code: "UNSUPPORTED_MEDIA_TYPE", message: "Send multipart/form-data (manifest + clip) or application/json (manifest with a Blob clipUrl)" });
}

async function gate(req: Request, manifest: Manifest, signedBody: string): Promise<Response | Extract<GateResult, { ok: true }>> {
  const db = await getStore().read();
  const job = checkJob(db, manifest.jobId);
  if (!job.ok) {
    // The same clip again (second tap, or a retry after a lost response): show the stored receipt, store nothing.
    const repeat = job.status === 409 ? findRepeatSubmission(db, manifest) : null;
    if (repeat) return repeatResponse(repeat);
    return apiError(job.status, { code: job.status === 404 ? "NOT_FOUND" : "CONFLICT", message: job.message });
  }
  const platform = checkPlatform(db, manifest);
  if (!platform.ok) return badRequest(platform.message);
  const payout = checkPayoutToken(db, manifest);
  if (!payout.ok) return badRequest(payout.message);
  const r = await verifyTesterAgentForJob(req, manifest.jobId, job.isRetest, { signedBody });
  return r.ok ? r : json(gateErrorBody(r), r.status);
}

async function multipart(req: Request) {
  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return badRequest("Could not read the multipart body");
  }
  const manifestRaw = form.get("manifest");
  const clip = form.get("clip");
  if (typeof manifestRaw !== "string" || manifestRaw.length > MAX_MANIFEST_BYTES) return badRequest("Missing or oversized `manifest` field");
  if (!(clip instanceof File)) return badRequest("Missing `clip` file");

  const parsed = parseManifest(manifestRaw);
  if (!parsed.ok) return badRequest("Invalid manifest", parsed.error ?? undefined);
  const m = parsed.manifest;
  if (m.clipUrl) return badRequest("multipart manifests carry the clip itself; remove clipUrl");

  const g = await gate(req, m, manifestRaw);
  if (g instanceof Response) return g;

  if (clip.size > MAX_CLIP_BYTES) return apiError(413, { code: "PAYLOAD_TOO_LARGE", message: "Clip is over 25 MB" });
  if (clip.type !== m.mimeType) return apiError(415, { code: "UNSUPPORTED_MEDIA_TYPE", message: `Clip MIME ${clip.type || "none"} differs from manifest ${m.mimeType}` });
  const bytes = new Uint8Array(await clip.arrayBuffer());
  if (!clipMatchesDeclared(bytes.subarray(0, 64), m.mimeType)) return apiError(415, { code: "UNSUPPORTED_MEDIA_TYPE", message: `File bytes are not a ${m.mimeType} clip` });
  if (bytes.byteLength !== m.clipBytes || sha256Hex(bytes) !== m.clipSha256) return badRequest("Clip does not match the signed manifest (size or SHA-256)");

  const stored = await saveClip(bytes, m.mimeType as ClipMime, m.jobId);
  return persist(m, g, stored.url, stored.storage);
}

async function jsonManifest(req: Request) {
  const raw = await req.text();
  if (raw.length > MAX_MANIFEST_BYTES) return apiError(413, { code: "PAYLOAD_TOO_LARGE", message: "Manifest exceeds 8 KB" });
  const parsed = parseManifest(raw);
  if (!parsed.ok) return badRequest("Invalid manifest", parsed.error ?? undefined);
  const m = parsed.manifest;
  if (!m.clipUrl) return badRequest("JSON submissions need clipUrl from a Vercel Blob client upload (POST /api/uploads/token)");
  if (!blobConfigured()) {
    return apiError(503, { code: "CONFIG_REQUIRED", message: "Blob uploads are not configured here (CLIP_BLOB_PRIVATE_TOKEN or BLOB_READ_WRITE_TOKEN). Send multipart instead.", missing: ["CLIP_BLOB_PRIVATE_TOKEN"] });
  }
  if (!isOwnBlobClipUrl(m.clipUrl, m.jobId)) return badRequest("clipUrl must be a PocketLab Blob upload for this job");

  const g = await gate(req, m, raw);
  if (g instanceof Response) return g;

  const check = await verifyRemoteClip(m.clipUrl, { mime: m.mimeType as ClipMime, sha256: m.clipSha256 });
  if (!check.ok) return apiError(415, { code: "UNSUPPORTED_MEDIA_TYPE", message: check.message });
  // Playback answers Range requests from the signed clipBytes, so it must be the real size (the multipart path checks the same).
  if (check.bytes !== m.clipBytes) return badRequest("Clip does not match the signed manifest (size)");
  // isOwnBlobClipUrl only accepts the active store's host, so the mode says which store the clip is in.
  return persist(m, g, m.clipUrl, clipStorageMode());
}

function repeatResponse({ submission, run }: NonNullable<ReturnType<typeof findRepeatSubmission>>) {
  return json({
    ok: true,
    alreadySubmitted: true,
    submission: { id: submission.id, caseId: submission.caseId, runId: run.id, kind: run.kind, verdict: submission.verdict, failure: submission.failure ?? null },
    tester: { selfAgentId: run.selfAgentId },
    payout: { token: run.payoutToken, address: run.payoutAddress, status: "awaiting_buyer_acceptance" },
  });
}

async function persist(m: Manifest, g: Extract<GateResult, { ok: true }>, clipUrl: string, storage: ClipStorageMode) {
  let repeat: ReturnType<typeof findRepeatSubmission> = null;
  const out = await getStore().update((db) => {
    // Two copies of one submit racing: the second finds the first inside the same atomic update.
    repeat = findRepeatSubmission(db, m);
    return repeat ? ({ conflict: "repeat" } as const) : recordSubmission(db, m, g.tester, clipUrl, storage);
  });
  if (repeat) return repeatResponse(repeat);
  if ("conflict" in out) return apiError(409, { code: "CONFLICT", message: out.conflict });
  return json(
    {
      ok: true,
      submission: { id: out.submission.id, caseId: out.submission.caseId, runId: out.run.id, kind: out.run.kind, verdict: out.submission.verdict, failure: out.submission.failure ?? null },
      storage,
      tester: { selfAgentId: g.tester.selfAgentId },
      // Paid automatically through the Altana session (and Textile FX for local tokens) when the buyer accepts.
      payout: { token: m.payoutToken, address: m.payoutAddress, status: "awaiting_buyer_acceptance", trigger: `POST /api/orders/${m.jobId}/accept` },
      gate: toPublicLog(g.log),
      next: { unlock: `/api/x402/results/${m.jobId}/unlock`, accept: `/api/orders/${m.jobId}/accept` },
    },
    201,
  );
}

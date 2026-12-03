import { z } from "zod";
import { MAX_CLIP_BYTES, extensionFor, saveClip } from "@/lib/clip-store";
import { payRun } from "@/lib/payout";
import { myRunView } from "@/lib/runs";
import { getStore, newId, nowIso } from "@/lib/store";
import { testerFromCookie } from "@/lib/testers";

/**
 * POST /api/tests/:caseId/submit (multipart/form-data)
 *   clip         video file (≤ MAX_CLIP_BYTES)
 *   verdict      pass | fail | blocked
 *   notes        optional, ≤ 2000 chars
 *   durationSec  clip length read by the browser
 *   platform     ios | android
 *
 * Saves the clip, records the submission, accepts it, and pays the tester the
 * case reward in USD₮ from the agent wallet (Altana session, tagged).
 * Acceptance is automatic: the Self one-attempt-per-human rule is the spam guard.
 */
const Fields = z.object({
  verdict: z.enum(["pass", "fail", "blocked"]),
  notes: z.string().trim().max(2000).optional(),
  durationSec: z.coerce.number().positive().max(600),
  platform: z.enum(["ios", "android"]),
});

export async function POST(request: Request, ctx: RouteContext<"/api/tests/[caseId]/submit">) {
  const { caseId } = await ctx.params;
  const tester = await testerFromCookie();
  if (!tester || tester.status !== "registered") {
    return Response.json({ error: "Verify with Self first" }, { status: 401 });
  }

  const len = Number(request.headers.get("content-length") ?? "0");
  if (len > MAX_CLIP_BYTES + 1024 * 1024) {
    return Response.json({ error: `Clip is too large (max ${Math.round(MAX_CLIP_BYTES / 1048576)} MB)` }, { status: 413 });
  }

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return Response.json({ error: "Expected a multipart form" }, { status: 400 });
  }
  const clip = form.get("clip");
  if (!(clip instanceof File) || clip.size === 0) return Response.json({ error: "Attach your screen recording" }, { status: 400 });
  if (!/^video\/[a-z0-9.+-]+$/.test(clip.type)) return Response.json({ error: "The file must be a video" }, { status: 400 });
  if (clip.size > MAX_CLIP_BYTES) return Response.json({ error: "Clip is too large" }, { status: 413 });

  const fields = Fields.safeParse({
    verdict: form.get("verdict"),
    notes: form.get("notes") || undefined,
    durationSec: form.get("durationSec"),
    platform: form.get("platform"),
  });
  if (!fields.success) return Response.json({ error: "Choose a verdict and platform" }, { status: 400 });

  const store = getStore();
  const db = await store.read();
  const run = db.runs.find(
    (r) =>
      r.caseId === caseId &&
      r.testerAgentAddress.toLowerCase() === tester.agentAddress.toLowerCase() &&
      r.status === "claimed",
  );
  if (!run) return Response.json({ error: "Claim this test first (or it was already submitted)" }, { status: 409 });

  const submissionId = newId("sub");
  const key = `${submissionId.replace(/[^a-z0-9_-]/g, "")}.${extensionFor(clip.type)}`;
  const { sha256 } = await saveClip(key, new Uint8Array(await clip.arrayBuffer()));

  // Record the submission and accept the run in one transaction (status re-checked inside).
  const accepted = await store.update((d) => {
    const r = d.runs.find((x) => x.id === run.id);
    if (!r || r.status !== "claimed") return false;
    d.submissions.push({
      id: submissionId,
      runId: r.id,
      caseId,
      createdAt: nowIso(),
      clipUrl: `/api/clips/${key}`,
      clipKey: key,
      clipMimeType: clip.type,
      clipBytes: clip.size,
      clipSha256: sha256,
      clipDurationSec: fields.data.durationSec,
      device: { platform: fields.data.platform },
      verdict: fields.data.verdict,
      notes: fields.data.notes,
    });
    r.status = "accepted";
    r.updatedAt = nowIso();
    const c = d.cases.find((x) => x.id === caseId);
    if (c) {
      c.status = "accepted";
      c.updatedAt = nowIso();
    }
    return true;
  });
  if (!accepted) return Response.json({ error: "This run was already submitted" }, { status: 409 });

  const payout = await payRun(run.id);
  const view = myRunView(await store.read(), tester, caseId);
  return Response.json(
    { run: view, payout: payout.ok ? { txHash: payout.txHash, tagged: payout.tagged } : { error: payout.error } },
    { status: 201 },
  );
}

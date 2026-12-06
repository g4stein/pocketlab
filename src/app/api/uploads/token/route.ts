import { handleUpload, type HandleUploadBody } from "@vercel/blob/client";
import { z } from "zod";

import { apiError, json } from "@/lib/server/api";
import { clipStorageMode, clipStoreToken } from "@/lib/server/clip-storage";
import { checkJob } from "@/lib/server/submissions";
import { gateErrorBody, verifyTesterAgentForJob, type GateResult } from "@/lib/self-gate";
import { getStore } from "@/lib/store";
import { CLIP_MIMES, MAX_CLIP_BYTES } from "@/lib/video";

const ClientPayload = z.object({ jobId: z.string().regex(/^[A-Za-z0-9_-]{1,100}$/), clipSha256: z.string().regex(/^[0-9a-f]{64}$/) }).strict();

class Refused extends Error {
  constructor(readonly response: Response) {
    super("refused");
  }
}

/**
 * Vercel Blob client-upload token endpoint (for clips over Vercel's 4.5 MB body cap).
 *
 * The token request must be signed by a Self-verified tester agent over the exact
 * raw body. `onBeforeGenerateToken` runs verifyTesterAgentForJob for the job named
 * in clientPayload, so unauthenticated callers never receive an upload token.
 * Tokens allow one MP4/WebM ≤ 25 MB under clips/<jobId>/, valid 10 minutes.
 *
 * With CLIP_BLOB_PRIVATE_TOKEN the token is for the PRIVATE clip store and the
 * response carries `access: "private"`, which the browser passes to the Blob
 * client `put` (the SDK sends it as x-vercel-blob-access). Otherwise the public store, as before.
 */
export async function POST(req: Request) {
  const mode = clipStorageMode();
  const token = clipStoreToken();
  if (mode === "local" || !token) {
    return apiError(503, {
      code: "CONFIG_REQUIRED",
      message: "Blob uploads are not configured here (CLIP_BLOB_PRIVATE_TOKEN or BLOB_READ_WRITE_TOKEN). Use multipart POST /api/submissions.",
      missing: ["CLIP_BLOB_PRIVATE_TOKEN"],
    });
  }
  /** The browser must upload with this access level: a private store refuses public blobs. */
  const access = mode === "blob-private" ? "private" : "public";
  const raw = await req.clone().text();
  if (raw.length > 4096) return apiError(413, { code: "PAYLOAD_TOO_LARGE", message: "Body exceeds 4 KB" });
  let body: HandleUploadBody;
  try {
    body = JSON.parse(raw) as HandleUploadBody;
  } catch {
    return apiError(400, { code: "BAD_REQUEST", message: "Body is not valid JSON" });
  }

  try {
    const result = await handleUpload({
      body,
      request: req,
      // The client token is derived from this store's read-write token, so the upload lands in that store.
      token,
      onBeforeGenerateToken: async (pathname, clientPayload) => {
        const payload = ClientPayload.safeParse(JSON.parse(clientPayload ?? "null"));
        if (!payload.success) throw new Refused(apiError(400, { code: "BAD_REQUEST", message: "clientPayload must be {\"jobId\",\"clipSha256\"}" }));
        const { jobId } = payload.data;
        if (!pathname.startsWith(`clips/${jobId}/`) || pathname.includes("..") || !/\.(mp4|webm)$/.test(pathname)) {
          throw new Refused(apiError(400, { code: "BAD_REQUEST", message: `pathname must be clips/${jobId}/<name>.mp4|webm` }));
        }
        const job = checkJob(await getStore().read(), jobId);
        if (!job.ok) throw new Refused(apiError(job.status, { code: job.status === 404 ? "NOT_FOUND" : "CONFLICT", message: job.message }));

        // Self Agent ID gate over the exact signed token request.
        const gate: GateResult = await verifyTesterAgentForJob(req, jobId, job.isRetest, { signedBody: raw });
        if (!gate.ok) throw new Refused(json(gateErrorBody(gate), gate.status));

        return {
          allowedContentTypes: [...CLIP_MIMES],
          maximumSizeInBytes: MAX_CLIP_BYTES,
          addRandomSuffix: true,
          validUntil: Date.now() + 10 * 60 * 1000,
          tokenPayload: JSON.stringify({ jobId, selfAgentId: gate.tester.selfAgentId }),
        };
      },
    });
    return json(result.type === "blob.generate-client-token" ? { ...result, access } : result);
  } catch (err) {
    if (err instanceof Refused) return err.response;
    // Store and SDK errors can name internals: log them, answer with a fixed message.
    console.error("[uploads/token] token request failed", err);
    return apiError(400, { code: "BAD_REQUEST", message: "Upload token request failed. Check the request and try again." });
  }
}

/**
 * GET/HEAD /api/clips/[submissionId]?exp=&sig= : streams one PRIVATE clip to
 * the holder of a fresh signed link (see clip-links.ts).
 *
 * Order of checks: CLIP_URL_SECRET configured (else 503, fail closed) →
 * signature and expiry window (403) → the submission exists and is a private
 * clip (404) → HTTP Range (206 / 416, same parser as /api/uploads/[id]) →
 * stream from the private Blob store. Responses are never cached.
 *
 * Kept free of Next.js imports so tests can call it with injected fakes.
 */
import "server-only";

import { apiError } from "@/lib/server/api";
import { clipUrlSecret, isPrivateClip, verifyClipLink } from "@/lib/server/clip-links";
import type { PrivateClipReader } from "@/lib/server/clip-storage";
import type { Submission } from "@/lib/store";
import { CLIP_MIMES, parseRange, rangeHeaders, type ClipMime } from "@/lib/video";

export interface ClipPlaybackDeps {
  env: NodeJS.ProcessEnv;
  nowMs(): number;
  findSubmission(id: string): Promise<Submission | null>;
  /** Reader for the private clip store; null when CLIP_BLOB_PRIVATE_TOKEN is unset. */
  reader(): PrivateClipReader | null;
}

const SUBMISSION_ID = /^[A-Za-z0-9_-]{1,120}$/;

const BASE_HEADERS = {
  "Accept-Ranges": "bytes",
  "Cache-Control": "private, no-store",
  "X-Content-Type-Options": "nosniff",
  "Content-Disposition": "inline",
  "Referrer-Policy": "no-referrer",
} as const;

const forbidden = () => apiError(403, { code: "UNAUTHORIZED", message: "This playback link is invalid or expired. Re-read the report to get a fresh one." });
const notFound = () => apiError(404, { code: "NOT_FOUND", message: "Recording not found" });

function mimeFor(sub: Submission, upstream: string | undefined): ClipMime {
  if (sub.clipMime) return sub.clipMime;
  if (upstream && (CLIP_MIMES as readonly string[]).includes(upstream)) return upstream as ClipMime;
  return sub.clipUrl.toLowerCase().split("?")[0].endsWith(".webm") ? "video/webm" : "video/mp4";
}

export async function serveClip(req: Request, submissionId: string, deps: ClipPlaybackDeps, headOnly = false): Promise<Response> {
  const secret = clipUrlSecret(deps.env);
  if (!secret) {
    return apiError(503, {
      code: "CONFIG_REQUIRED",
      message: "Private clip playback needs CLIP_URL_SECRET (32+ characters) on the server.",
      missing: ["CLIP_URL_SECRET"],
    });
  }
  if (!SUBMISSION_ID.test(submissionId)) return forbidden();
  const q = new URL(req.url).searchParams;
  const link = verifyClipLink(submissionId, q.get("exp"), q.get("sig"), secret, deps.nowMs());
  if (!link.ok) return forbidden();

  const reader = deps.reader();
  if (!reader) {
    return apiError(503, { code: "CONFIG_REQUIRED", message: "Private clip storage is not configured here (CLIP_BLOB_PRIVATE_TOKEN).", missing: ["CLIP_BLOB_PRIVATE_TOKEN"] });
  }
  const sub = await deps.findSubmission(submissionId);
  if (!sub || !isPrivateClip(sub)) return notFound();

  let size = sub.clipBytes ?? null;
  let upstreamType: string | undefined;
  if (size === null) {
    const h = await reader.head(sub.clipUrl);
    if (!h) return notFound();
    size = h.size;
    upstreamType = h.contentType;
  }
  const headers = { ...BASE_HEADERS, "Content-Type": mimeFor(sub, upstreamType) };

  const range = parseRange(req.headers.get("range"), size);
  if (range === "unsatisfiable") return new Response(null, { status: 416, headers: { ...headers, "Content-Range": `bytes */${size}` } });

  if (headOnly) {
    return range
      ? new Response(null, { status: 206, headers: { ...headers, ...rangeHeaders(range, size) } })
      : new Response(null, { status: 200, headers: { ...headers, "Content-Length": String(size) } });
  }

  const opened = await reader.open(sub.clipUrl, range, req.signal);
  if (!opened) return notFound();
  if (!range) return new Response(opened.stream, { status: 200, headers: { ...headers, "Content-Length": String(size) } });
  const body = opened.partial ? limitStream(opened.stream, range.end - range.start + 1) : sliceStream(opened.stream, range.start, range.end);
  return new Response(body, { status: 206, headers: { ...headers, ...rangeHeaders(range, size) } });
}

/** Passes at most `length` bytes through, then cancels upstream. */
export function limitStream(src: ReadableStream<Uint8Array>, length: number): ReadableStream<Uint8Array> {
  return sliceStream(src, 0, length - 1);
}

/** Bytes [start, end] (inclusive) of `src`, for an upstream that ignored the Range header. */
export function sliceStream(src: ReadableStream<Uint8Array>, start: number, end: number): ReadableStream<Uint8Array> {
  const reader = src.getReader();
  let pos = 0;
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      for (;;) {
        if (pos > end) {
          controller.close();
          await reader.cancel().catch(() => {});
          return;
        }
        const { done, value } = await reader.read();
        if (done) {
          controller.close();
          return;
        }
        const chunkStart = pos;
        pos += value.byteLength;
        if (pos <= start) continue;
        const from = Math.max(0, start - chunkStart);
        const to = Math.min(value.byteLength, end - chunkStart + 1);
        controller.enqueue(value.subarray(from, to));
        return;
      }
    },
    cancel(reason) {
      return reader.cancel(reason);
    },
  });
}

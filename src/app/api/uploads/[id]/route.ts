import { createReadStream } from "node:fs";
import { Readable } from "node:stream";

import { connection } from "next/server";

import { findLocalClip } from "@/lib/server/clip-storage";
import { parseRange, rangeHeaders } from "@/lib/video";

/**
 * Streams a locally stored clip (dev, or the /tmp fallback) with HTTP Range
 * support so <video> seeking and the dual-phone lockstep work on desktop and
 * Android. The id is a 128-bit random value; the URL is only revealed after the
 * buyer pays the x402 unlock. Production clips live on Vercel Blob instead.
 */
async function serve(req: Request, ctx: RouteContext<"/api/uploads/[id]">, headOnly: boolean) {
  await connection();
  const { id } = await ctx.params;
  const clip = await findLocalClip(id);
  if (!clip) return new Response("Not found", { status: 404, headers: { "Cache-Control": "no-store" } });

  const base = {
    "Content-Type": clip.mime,
    "Accept-Ranges": "bytes",
    "Cache-Control": "private, max-age=3600",
    "X-Content-Type-Options": "nosniff",
    "Content-Disposition": "inline",
  };
  const range = parseRange(req.headers.get("range"), clip.size);
  if (range === "unsatisfiable") {
    return new Response(null, { status: 416, headers: { ...base, "Content-Range": `bytes */${clip.size}` } });
  }
  if (!range) {
    const body = headOnly ? null : (Readable.toWeb(createReadStream(clip.file)) as ReadableStream<Uint8Array>);
    return new Response(body, { status: 200, headers: { ...base, "Content-Length": String(clip.size) } });
  }
  const body = headOnly ? null : (Readable.toWeb(createReadStream(clip.file, { start: range.start, end: range.end })) as ReadableStream<Uint8Array>);
  return new Response(body, { status: 206, headers: { ...base, ...rangeHeaders(range, clip.size) } });
}

export function GET(req: Request, ctx: RouteContext<"/api/uploads/[id]">) {
  return serve(req, ctx, false);
}

export function HEAD(req: Request, ctx: RouteContext<"/api/uploads/[id]">) {
  return serve(req, ctx, true);
}

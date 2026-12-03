import { readClip } from "@/lib/clip-store";
import { getStore } from "@/lib/store";

/**
 * GET /api/clips/:key: stream a submitted clip (unguessable key).
 * Supports Range requests so mobile browsers can play and seek the video.
 */
export async function GET(request: Request, ctx: RouteContext<"/api/clips/[key]">) {
  const { key } = await ctx.params;
  const db = await getStore().read();
  const sub = db.submissions.find((s) => s.clipKey === key);
  const bytes = sub ? await readClip(key) : null;
  if (!sub || !bytes) return new Response("Not found", { status: 404 });

  const size = bytes.length;
  const base = {
    "Content-Type": sub.clipMimeType,
    "Accept-Ranges": "bytes",
    "Cache-Control": "private, max-age=3600",
    "X-Content-Type-Options": "nosniff",
  };
  const range = request.headers.get("range");
  const m = range?.match(/^bytes=(\d*)-(\d*)$/);
  if (m && (m[1] || m[2])) {
    const start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
    const end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
    if (start >= size || start > end) {
      return new Response(null, { status: 416, headers: { ...base, "Content-Range": `bytes */${size}` } });
    }
    return new Response(new Uint8Array(bytes.subarray(start, end + 1)), {
      status: 206,
      headers: { ...base, "Content-Range": `bytes ${start}-${end}/${size}`, "Content-Length": String(end - start + 1) },
    });
  }
  return new Response(new Uint8Array(bytes), { headers: { ...base, "Content-Length": String(size) } });
}

/**
 * Clip validation and HTTP Range helpers. Pure functions (unit-tested); no I/O.
 */

/** Max clip size for every upload path (multipart and Blob client upload). */
export const MAX_CLIP_BYTES = 25 * 1024 * 1024;
/**
 * Vercel Functions reject request bodies over 4.5 MB before our code runs, so
 * clips above this go through Vercel Blob client uploads instead of multipart.
 */
export const MAX_MULTIPART_BYTES_ON_VERCEL = 4 * 1024 * 1024;

export type ClipMime = "video/mp4" | "video/webm";
export const CLIP_MIMES: readonly ClipMime[] = ["video/mp4", "video/webm"];
export const CLIP_EXT: Record<ClipMime, "mp4" | "webm"> = { "video/mp4": "mp4", "video/webm": "webm" };

const ascii = (b: Uint8Array, start: number, end: number) => String.fromCharCode(...b.subarray(start, end));

/**
 * Identifies a clip from its first bytes (needs ≥ 12; 64 recommended).
 *   MP4 (ISO BMFF): bytes 4–7 are "ftyp" and the major brand is printable.
 *   WebM: EBML magic 1A 45 DF A3 and a DocType of "webm" (plain Matroska is refused).
 * Returns null for anything else, whatever the declared MIME type says.
 */
export function sniffClipType(head: Uint8Array): ClipMime | null {
  if (head.length >= 12 && ascii(head, 4, 8) === "ftyp" && /^[\x20-\x7e]{4}$/.test(ascii(head, 8, 12))) {
    const boxSize = ((head[0] << 24) | (head[1] << 16) | (head[2] << 8) | head[3]) >>> 0;
    if (boxSize >= 16 || boxSize === 1) return "video/mp4";
  }
  if (head.length >= 8 && head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3) {
    // DocType element id is 0x42 0x82, followed by a 1-byte size marker for short strings.
    for (let i = 4; i < Math.min(head.length - 6, 64); i++) {
      if (head[i] === 0x42 && head[i + 1] === 0x82) {
        const len = head[i + 2] & 0x7f;
        if (len > 0 && i + 3 + len <= head.length) return ascii(head, i + 3, i + 3 + len) === "webm" ? "video/webm" : null;
      }
    }
  }
  return null;
}

/** True when the bytes are an MP4/WebM clip AND match the declared type. */
export function clipMatchesDeclared(head: Uint8Array, declared: string): declared is ClipMime {
  const sniffed = sniffClipType(head);
  return sniffed !== null && sniffed === declared;
}

export type ByteRange = { start: number; end: number };

/**
 * Parses a single-range `Range: bytes=…` header against a file of `size` bytes.
 *   null          → no/ignorable header: serve the whole file (200)
 *   "unsatisfiable" → 416 with `Content-Range: bytes * /size`
 *   {start,end}   → 206, inclusive offsets
 * Multi-range requests are answered with the first range (browsers send one).
 */
export function parseRange(header: string | null | undefined, size: number): ByteRange | "unsatisfiable" | null {
  if (!header) return null;
  const m = /^bytes=(\d*)-(\d*)(?:,.*)?$/.exec(header.trim());
  if (!m) return null;
  const [, a, b] = m;
  if (a === "" && b === "") return null;
  if (size <= 0) return "unsatisfiable";
  let start: number;
  let end: number;
  if (a === "") {
    // Suffix range: the last N bytes.
    const n = Number(b);
    if (n === 0) return "unsatisfiable";
    start = Math.max(0, size - n);
    end = size - 1;
  } else {
    start = Number(a);
    end = b === "" ? size - 1 : Math.min(Number(b), size - 1);
    if (start >= size || start > end) return "unsatisfiable";
  }
  return { start, end };
}

export function rangeHeaders(range: ByteRange, size: number): Record<string, string> {
  return { "Content-Range": `bytes ${range.start}-${range.end}/${size}`, "Content-Length": String(range.end - range.start + 1) };
}

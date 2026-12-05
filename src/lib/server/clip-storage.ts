/**
 * Clip persistence.
 *
 *   CLIP_BLOB_PRIVATE_TOKEN set → PRIVATE Vercel Blob store (`access: "private"`).
 *                                 Nobody can read a clip by URL; the buyer who paid
 *                                 the unlock plays it through a short-lived signed
 *                                 GET /api/clips/<submissionId> link (clip-links.ts).
 *   else BLOB_READ_WRITE_TOKEN  → PUBLIC Vercel Blob store (unguessable, unlisted URL).
 *   otherwise                   → <data dir>/uploads/<id>.<ext>, served by GET /api/uploads/[id]
 *                                 with HTTP Range support (local dev; /tmp on Vercel is
 *                                 ephemeral and per instance).
 *
 * Both upload transports follow the same mode: the server multipart path puts
 * the bytes itself, and the browser direct upload (clips over Vercel's 4.5 MB
 * body cap) gets a client token for the same store and uploads with the same
 * access level (@vercel/blob 2.9 client `put` accepts `access: "private"`).
 *
 * Clip URLs stay hidden from /api/cases for funded cases; private clip
 * references are never handed out at all.
 */
import "server-only";

import { createHash, randomBytes } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";

import { BlobNotFoundError, get, head, put, type PutCommandOptions } from "@vercel/blob";

import { clipPrivateTokenProblem, resolveDataDir } from "@/lib/store";
import { CLIP_EXT, CLIP_MIMES, clipMatchesDeclared, MAX_CLIP_BYTES, type ClipMime } from "@/lib/video";

export const UPLOAD_ID = /^[a-f0-9]{32}$/;

export type ClipStorageMode = "blob-private" | "blob" | "local";

/**
 * Which store new clips go to. Throws when CLIP_BLOB_PRIVATE_TOKEN reuses the
 * state or public clip token (same rule as POCKETLAB_STATE_BLOB_TOKEN in store.ts).
 */
export function clipStorageMode(env: NodeJS.ProcessEnv = process.env): ClipStorageMode {
  const problem = clipPrivateTokenProblem(env);
  if (problem) throw new Error(problem);
  if (env.CLIP_BLOB_PRIVATE_TOKEN?.trim()) return "blob-private";
  if (env.BLOB_READ_WRITE_TOKEN?.trim()) return "blob";
  return "local";
}

/** True when clips go to a Vercel Blob store (private or public), so client uploads are available. */
export function blobConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  return clipStorageMode(env) !== "local";
}

/** The read-write token of the store new clips go to (null for local storage). */
export function clipStoreToken(env: NodeJS.ProcessEnv = process.env): string | null {
  const mode = clipStorageMode(env);
  if (mode === "blob-private") return env.CLIP_BLOB_PRIVATE_TOKEN!.trim();
  if (mode === "blob") return env.BLOB_READ_WRITE_TOKEN!.trim();
  return null;
}

/** The PRIVATE clip store token, or null when private storage is off. */
export function privateClipToken(env: NodeJS.ProcessEnv = process.env): string | null {
  return clipStorageMode(env) === "blob-private" ? env.CLIP_BLOB_PRIVATE_TOKEN!.trim() : null;
}

export function uploadsDir(): string {
  return path.join(resolveDataDir(), "uploads");
}

export const sha256Hex = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

export interface StoredClip {
  /**
   * What Submission.clipUrl stores. Public Blob URL or local path for the
   * legacy modes; for "blob-private" an internal reference into the private
   * store that is never returned to anyone.
   */
  url: string;
  sha256: string;
  bytes: number;
  mime: ClipMime;
  storage: ClipStorageMode;
}

export type BlobPut = (pathname: string, body: Buffer, options: PutCommandOptions) => Promise<{ url: string; pathname: string }>;

export interface SaveClipDeps {
  env?: NodeJS.ProcessEnv;
  put?: BlobPut;
}

/** Stores verified clip bytes. Callers validate size, magic bytes and hash first. */
export async function saveClip(bytes: Uint8Array, mime: ClipMime, jobId: string, deps: SaveClipDeps = {}): Promise<StoredClip> {
  const env = deps.env ?? process.env;
  const blobPut = deps.put ?? put;
  const id = randomBytes(16).toString("hex");
  const sha256 = sha256Hex(bytes);
  const mode = clipStorageMode(env);
  if (mode !== "local") {
    const blob = await blobPut(`clips/${jobId}/${id}.${CLIP_EXT[mime]}`, Buffer.from(bytes), {
      access: mode === "blob-private" ? "private" : "public",
      contentType: mime,
      addRandomSuffix: true,
      token: clipStoreToken(env)!,
    });
    return { url: blob.url, sha256, bytes: bytes.byteLength, mime, storage: mode };
  }
  const dir = uploadsDir();
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, `${id}.${CLIP_EXT[mime]}`), bytes, { mode: 0o600 });
  return { url: `/api/uploads/${id}`, sha256, bytes: bytes.byteLength, mime, storage: "local" };
}

/** Finds a local upload by id. Never accepts a path from the caller. */
export async function findLocalClip(id: string): Promise<{ file: string; mime: ClipMime; size: number } | null> {
  if (!UPLOAD_ID.test(id)) return null;
  for (const mime of CLIP_MIMES) {
    const file = path.join(uploadsDir(), `${id}.${CLIP_EXT[mime]}`);
    try {
      const st = await fs.stat(file);
      if (st.isFile()) return { file, mime, size: st.size };
    } catch {
      // try the next extension
    }
  }
  return null;
}

/** Store id from a `vercel_blob_rw_<storeId>_<secret>` token, if it has that shape. */
function blobStoreId(token: string | null | undefined): string | null {
  const m = /^vercel_blob_rw_([A-Za-z0-9]+)_/.exec(token?.trim() ?? "");
  return m ? m[1].toLowerCase() : null;
}

/**
 * Blob client uploads land on <storeId>.<public|private>.blob.vercel-storage.com/clips/<jobId>/…
 * Only the active clip store, its access level and the job's folder are accepted,
 * so the server never fetches arbitrary URLs.
 */
export function isOwnBlobClipUrl(url: string, jobId: string, env: NodeJS.ProcessEnv = process.env): boolean {
  try {
    const mode = clipStorageMode(env);
    if (mode === "local") return false;
    const access = mode === "blob-private" ? "private" : "public";
    const u = new URL(url);
    const storeId = blobStoreId(clipStoreToken(env));
    const suffix = `.${access}.blob.vercel-storage.com`;
    const hostOk = storeId ? u.hostname === `${storeId}${suffix}` : u.hostname.endsWith(suffix);
    return u.protocol === "https:" && !u.port && hostOk && u.pathname.startsWith(`/clips/${jobId}/`);
  } catch {
    return false;
  }
}

/** A readable clip body, from fetch (public) or the Blob SDK (private). */
export interface OpenedClip {
  status: number;
  body: ReadableStream<Uint8Array> | null;
  contentLength: number | null;
}

export type OpenRemoteClip = (url: string) => Promise<OpenedClip>;

/** Opens a client-uploaded clip in the active store: plain fetch for public blobs, an authenticated get for private ones. */
export function defaultOpenRemoteClip(env: NodeJS.ProcessEnv = process.env): OpenRemoteClip {
  const token = privateClipToken(env);
  if (token) {
    return async (url) => {
      const r = await get(url, { access: "private", token, useCache: false, abortSignal: AbortSignal.timeout(30_000) });
      if (!r || r.statusCode !== 200) return { status: r ? r.statusCode : 404, body: null, contentLength: null };
      return { status: 200, body: r.stream, contentLength: r.blob.size };
    };
  }
  return async (url) => {
    const res = await fetch(url, { signal: AbortSignal.timeout(30_000) });
    return { status: res.status, body: res.ok ? res.body : null, contentLength: Number(res.headers.get("content-length") ?? "0") || null };
  };
}

/**
 * Downloads a Blob client upload (bounded to 25 MB) and checks it the same way
 * as a multipart upload: magic bytes match the declared type, SHA-256 matches
 * the signed manifest.
 */
export async function verifyRemoteClip(
  url: string,
  expect: { mime: ClipMime; sha256: string },
  open: OpenRemoteClip = defaultOpenRemoteClip(),
): Promise<{ ok: true; bytes: number } | { ok: false; message: string }> {
  const res = await open(url);
  if (res.status !== 200 || !res.body) return { ok: false, message: `Could not read the uploaded clip (HTTP ${res.status})` };
  if ((res.contentLength ?? 0) > MAX_CLIP_BYTES) {
    await res.body.cancel().catch(() => {});
    return { ok: false, message: "Clip is over 25 MB" };
  }
  const hash = createHash("sha256");
  const reader = res.body.getReader();
  let total = 0;
  let head = new Uint8Array(0);
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_CLIP_BYTES) {
      await reader.cancel();
      return { ok: false, message: "Clip is over 25 MB" };
    }
    if (head.length < 64) head = concat(head, value.subarray(0, 64 - head.length));
    hash.update(value);
  }
  if (!clipMatchesDeclared(head, expect.mime)) return { ok: false, message: `Uploaded bytes are not a ${expect.mime} clip` };
  if (hash.digest("hex") !== expect.sha256) return { ok: false, message: "Uploaded clip does not match the signed clipSha256" };
  return { ok: true, bytes: total };
}

function concat(a: Uint8Array, b: Uint8Array) {
  const out = new Uint8Array(a.length + b.length);
  out.set(a);
  out.set(b, a.length);
  return out;
}

/* -------------------------------------------------------------------------- */
/* Private clip reads (playback route, migration)                              */
/* -------------------------------------------------------------------------- */

/** Reads from the PRIVATE clip store. Injected in tests. */
export interface PrivateClipReader {
  /** Size and type of the blob, or null if it does not exist. */
  head(ref: string): Promise<{ size: number; contentType: string } | null>;
  /**
   * Opens the blob, optionally asking upstream for `bytes=start-end`.
   * `partial` says whether the returned stream starts at `range.start`
   * (upstream honoured the range) or at byte 0.
   */
  open(ref: string, range: { start: number; end: number } | null, signal?: AbortSignal): Promise<{ stream: ReadableStream<Uint8Array>; partial: boolean } | null>;
}

export function vercelPrivateClipReader(token: string): PrivateClipReader {
  return {
    async head(ref) {
      try {
        const h = await head(ref, { token });
        return { size: h.size, contentType: h.contentType };
      } catch (err) {
        if (err instanceof BlobNotFoundError) return null;
        throw err;
      }
    },
    async open(ref, range, signal) {
      const r = await get(ref, {
        access: "private",
        token,
        abortSignal: signal,
        ...(range ? { headers: { range: `bytes=${range.start}-${range.end}` } } : {}),
      });
      if (!r || r.statusCode !== 200) return null;
      // get() reports 200 for a 206 upstream too; Content-Range tells them apart.
      const partial = Boolean(range && r.headers.get("content-range")?.startsWith(`bytes ${range.start}-`));
      return { stream: r.stream, partial };
    },
  };
}

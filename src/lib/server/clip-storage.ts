/**
 * Clip persistence.
 *
 *   BLOB_READ_WRITE_TOKEN set → Vercel Blob (public, unguessable pathname).
 *   otherwise                 → <data dir>/uploads/<id>.<ext>, served by GET /api/uploads/[id]
 *                               with HTTP Range support (local dev; /tmp on Vercel is
 *                               ephemeral and per instance).
 *
 * Clip URLs are capability URLs and stay hidden from /api/cases until the buyer pays the unlock.
 */
import "server-only";

import { createHash, randomBytes } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";

import { put } from "@vercel/blob";

import { resolveDataDir } from "@/lib/store";
import { CLIP_EXT, CLIP_MIMES, clipMatchesDeclared, MAX_CLIP_BYTES, type ClipMime } from "@/lib/video";

export const UPLOAD_ID = /^[a-f0-9]{32}$/;

export function blobConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(env.BLOB_READ_WRITE_TOKEN?.trim());
}

export function uploadsDir(): string {
  return path.join(resolveDataDir(), "uploads");
}

export const sha256Hex = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

export interface StoredClip {
  url: string;
  sha256: string;
  bytes: number;
  mime: ClipMime;
  storage: "blob" | "local";
}

/** Stores verified clip bytes. Callers validate size, magic bytes and hash first. */
export async function saveClip(bytes: Uint8Array, mime: ClipMime, jobId: string): Promise<StoredClip> {
  const id = randomBytes(16).toString("hex");
  const sha256 = sha256Hex(bytes);
  if (blobConfigured()) {
    const blob = await put(`clips/${jobId}/${id}.${CLIP_EXT[mime]}`, Buffer.from(bytes), {
      access: "public",
      contentType: mime,
      addRandomSuffix: true,
      token: process.env.BLOB_READ_WRITE_TOKEN,
    });
    return { url: blob.url, sha256, bytes: bytes.byteLength, mime, storage: "blob" };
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
function blobStoreId(env: NodeJS.ProcessEnv = process.env): string | null {
  const m = /^vercel_blob_rw_([A-Za-z0-9]+)_/.exec(env.BLOB_READ_WRITE_TOKEN?.trim() ?? "");
  return m ? m[1].toLowerCase() : null;
}

/**
 * Blob client uploads land on <storeId>.public.blob.vercel-storage.com/clips/<jobId>/…
 * Only our own store and the job's folder are accepted, so the server never fetches arbitrary URLs.
 */
export function isOwnBlobClipUrl(url: string, jobId: string, env: NodeJS.ProcessEnv = process.env): boolean {
  try {
    const u = new URL(url);
    const storeId = blobStoreId(env);
    const hostOk = storeId ? u.hostname === `${storeId}.public.blob.vercel-storage.com` : u.hostname.endsWith(".public.blob.vercel-storage.com");
    return u.protocol === "https:" && !u.port && hostOk && u.pathname.startsWith(`/clips/${jobId}/`);
  } catch {
    return false;
  }
}

/**
 * Downloads a Blob client upload (bounded to 25 MB) and checks it the same way
 * as a multipart upload: magic bytes match the declared type, SHA-256 matches
 * the signed manifest.
 */
export async function verifyRemoteClip(url: string, expect: { mime: ClipMime; sha256: string }): Promise<{ ok: true; bytes: number } | { ok: false; message: string }> {
  const res = await fetch(url, { signal: AbortSignal.timeout(30_000) });
  if (!res.ok || !res.body) return { ok: false, message: `Could not read the uploaded clip (HTTP ${res.status})` };
  const declared = Number(res.headers.get("content-length") ?? "0");
  if (declared > MAX_CLIP_BYTES) return { ok: false, message: "Clip is over 25 MB" };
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

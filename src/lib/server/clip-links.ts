/**
 * Short-lived signed playback links for PRIVATE clips.
 *
 * A <video src> cannot send headers, so the buyer's report carries
 *   /api/clips/<submissionId>?exp=<unix ms>&sig=<hex>
 * where sig = HMAC-SHA256(CLIP_URL_SECRET, "<submissionId>|<exp>").
 * Links are minted only on the authorised buyer path (the x402 unlock and the
 * buyer-signed free re-read) and live 10 minutes; the clip route refuses any
 * link that is expired or claims to live longer than 15 minutes.
 *
 * Pure functions (no store, no Blob): tests inject the secret and the clock.
 */
import "server-only";

import { createHmac, timingSafeEqual } from "node:crypto";

import type { Submission } from "@/lib/store";

/** Lifetime of a link minted for the buyer. */
export const CLIP_LINK_TTL_MS = 10 * 60_000;
/** A link whose expiry is further away than this is refused, so any leaked link stops working within 15 minutes. */
export const CLIP_LINK_MAX_AHEAD_MS = 15 * 60_000;
export const CLIP_URL_SECRET_MIN_CHARS = 32;

const EXP = /^\d{13}$/;
const SIG = /^[0-9a-f]{64}$/;

/** CLIP_URL_SECRET if it is set and at least 32 characters, else null (callers fail closed). */
export function clipUrlSecret(env: NodeJS.ProcessEnv = process.env): string | null {
  const s = env.CLIP_URL_SECRET?.trim();
  return s && s.length >= CLIP_URL_SECRET_MIN_CHARS ? s : null;
}

export function signClipLink(submissionId: string, expMs: number, secret: string): string {
  return createHmac("sha256", secret).update(`${submissionId}|${expMs}`).digest("hex");
}

/** Same-origin playback path for one submission, valid for `ttlMs` from `nowMs`. */
export function clipPlaybackPath(submissionId: string, secret: string, nowMs: number, ttlMs = CLIP_LINK_TTL_MS): { path: string; expiresAtMs: number } {
  const exp = nowMs + Math.min(ttlMs, CLIP_LINK_MAX_AHEAD_MS);
  const sig = signClipLink(submissionId, exp, secret);
  return { path: `/api/clips/${encodeURIComponent(submissionId)}?exp=${exp}&sig=${sig}`, expiresAtMs: exp };
}

export type ClipLinkCheck = { ok: true; expMs: number } | { ok: false; reason: "malformed" | "bad_signature" | "expired" | "too_far_in_future" };

/** Constant-time signature check, then the expiry window. */
export function verifyClipLink(submissionId: string, exp: string | null, sig: string | null, secret: string, nowMs: number): ClipLinkCheck {
  if (!exp || !EXP.test(exp) || !sig || !SIG.test(sig)) return { ok: false, reason: "malformed" };
  const expMs = Number(exp);
  const want = Buffer.from(signClipLink(submissionId, expMs, secret), "hex");
  const got = Buffer.from(sig, "hex");
  if (got.length !== want.length || !timingSafeEqual(got, want)) return { ok: false, reason: "bad_signature" };
  if (expMs <= nowMs) return { ok: false, reason: "expired" };
  if (expMs - nowMs > CLIP_LINK_MAX_AHEAD_MS) return { ok: false, reason: "too_far_in_future" };
  return { ok: true, expMs };
}

/** Host suffix of Vercel Blob's private stores. */
const PRIVATE_BLOB_HOST = ".private.blob.vercel-storage.com";

/**
 * True for clips in the PRIVATE store. Records written before `clipStorage`
 * existed are classified by host, so a private blob URL is never handed out raw.
 */
export function isPrivateClip(sub: Pick<Submission, "clipUrl" | "clipStorage">): boolean {
  if (sub.clipStorage === "blob-private") return true;
  try {
    return new URL(sub.clipUrl).hostname.endsWith(PRIVATE_BLOB_HOST);
  } catch {
    return false;
  }
}

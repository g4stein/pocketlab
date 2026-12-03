/**
 * AES-256-GCM encryption for secrets PocketLab must keep server-side
 * (tester agent keys, Self session tokens).
 *
 * Key: TESTER_KEY_SECRET, 32 bytes as 64 hex chars or base64.
 * Generate one with: node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
 */
import "server-only";

import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

function key(): Buffer {
  const raw = process.env.TESTER_KEY_SECRET?.trim();
  if (!raw) throw new Error("TESTER_KEY_SECRET is not set");
  const buf = /^[0-9a-fA-F]{64}$/.test(raw) ? Buffer.from(raw, "hex") : Buffer.from(raw, "base64");
  if (buf.length !== 32) throw new Error("TESTER_KEY_SECRET must decode to 32 bytes");
  return buf;
}

/** Returns "v1.<iv>.<tag>.<ciphertext>" (base64url parts). */
export function seal(plaintext: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key(), iv);
  const ct = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return ["v1", iv.toString("base64url"), cipher.getAuthTag().toString("base64url"), ct.toString("base64url")].join(".");
}

export function open(sealed: string): string {
  const [v, iv, tag, ct] = sealed.split(".");
  if (v !== "v1" || !iv || !tag || !ct) throw new Error("Malformed sealed value");
  const decipher = createDecipheriv("aes-256-gcm", key(), Buffer.from(iv, "base64url"));
  decipher.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([decipher.update(Buffer.from(ct, "base64url")), decipher.final()]).toString("utf8");
}

/** sha256 hex, for storing lookup tokens (cookies) without storing the token itself. */
export const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

export const randomToken = () => randomBytes(32).toString("base64url");

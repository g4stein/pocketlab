/**
 * Where uploaded screen clips are kept.
 *
 * Local files only for now: <data dir>/clips/<key>. On Vercel that is /tmp,
 * which is ephemeral and per instance, and request bodies are capped at
 * ~4.5 MB, so production needs object storage with direct client upload
 * (e.g. Vercel Blob or S3) behind this same interface.
 */
import "server-only";

import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { resolveDataDir } from "@/lib/store";

export const MAX_CLIP_BYTES = Number(process.env.MAX_CLIP_BYTES ?? 50 * 1024 * 1024); // 50 MB
const KEY_PATTERN = /^[a-z0-9_-]{8,80}\.(mp4|mov|webm|m4v|3gp)$/;

const clipsDir = () => path.join(resolveDataDir(), "clips");

export function extensionFor(mime: string): string {
  if (mime === "video/quicktime") return "mov";
  if (mime === "video/webm") return "webm";
  if (mime === "video/3gpp") return "3gp";
  if (mime === "video/x-m4v") return "m4v";
  return "mp4";
}

export async function saveClip(key: string, bytes: Uint8Array): Promise<{ sha256: string }> {
  if (!KEY_PATTERN.test(key)) throw new Error("Invalid clip key");
  await fs.mkdir(clipsDir(), { recursive: true });
  const file = path.join(clipsDir(), key);
  await fs.writeFile(file, bytes, { mode: 0o600, flag: "wx" });
  return { sha256: createHash("sha256").update(bytes).digest("hex") };
}

export async function readClip(key: string): Promise<Buffer | null> {
  if (!KEY_PATTERN.test(key)) return null;
  try {
    return await fs.readFile(path.join(clipsDir(), key));
  } catch {
    return null;
  }
}

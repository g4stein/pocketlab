/**
 * Moves existing PUBLIC Blob clips of funded orders into the PRIVATE clip
 * store (owner script: scripts/clips-migrate.ts, `npm run clips:migrate`).
 *
 * Per clip, with `send`:
 *   1. download the public blob, check size and SHA-256 against the submission;
 *   2. put it into the private store under the same pathname (`access: "private"`);
 *   3. read it back from the private store and check size and SHA-256 again;
 *   4. point the submission at the private copy (`clipStorage: "blob-private"`),
 *      only if it still references the same public URL;
 *   5. with `deletePublic` as well, delete the public blob, only after 1–4 succeeded.
 * A clip migrated earlier without `deletePublic` keeps the same pathname in
 * both stores, so a later `send` + `deletePublic` run re-verifies the private
 * copy against clipSha256 and then deletes the public blob at that pathname.
 * Without `send` nothing is read, written or deleted: the plan is returned.
 *
 * All I/O is injected so the flow is tested without network.
 */
import "server-only";

import { createHash } from "node:crypto";

import { isPrivateClip } from "@/lib/server/clip-links";
import type { Database, Submission } from "@/lib/store";
import { CLIP_MIMES, type ClipMime } from "@/lib/video";

const PUBLIC_BLOB_HOST = ".public.blob.vercel-storage.com";

export type PlanAction = "migrate" | "cleanup" | "skip";

export interface PlanItem {
  submissionId: string;
  caseId: string;
  action: PlanAction;
  /** Why a clip is skipped, or what will happen to it. */
  note: string;
  /** Full public URL (internal; print it only through redactBlobRef). */
  publicUrl: string;
  /** Pathname inside the store, e.g. clips/<jobId>/<name>.mp4. */
  pathname: string | null;
}

function isPublicBlobUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === "https:" && u.hostname.endsWith(PUBLIC_BLOB_HOST);
  } catch {
    return false;
  }
}

function blobPathname(url: string): string | null {
  try {
    return decodeURIComponent(new URL(url).pathname.slice(1)) || null;
  } catch {
    return null;
  }
}

/** Every submission, with what the migration would do to it. */
export function planClipMigration(db: Database, opts: { deletePublic?: boolean } = {}): PlanItem[] {
  return db.submissions.map((sub): PlanItem => {
    const base = { submissionId: sub.id, caseId: sub.caseId, publicUrl: sub.clipUrl, pathname: null };
    if (isPrivateClip(sub)) {
      const pathname = blobPathname(sub.clipUrl);
      if (opts.deletePublic && pathname?.startsWith("clips/")) {
        return { ...base, pathname, action: "cleanup", note: "already private: verify the private copy, then delete any public blob at the same pathname" };
      }
      return { ...base, action: "skip", note: "already private" };
    }
    if (!isPublicBlobUrl(sub.clipUrl)) return { ...base, action: "skip", note: "not a public Blob clip (local upload)" };
    const c = db.cases.find((x) => x.id === sub.caseId);
    if (!c?.fundingReceiptId) return { ...base, action: "skip", note: "unfunded order (dev only)" };
    const pathname = blobPathname(sub.clipUrl)!;
    return { ...base, pathname, action: "migrate", note: "copy to the private store, verify size + sha256, repoint the submission" };
  });
}

/**
 * A blob URL or pathname, shortened so it can be printed: the store id prefix,
 * the folder, and the end of the file name. The random part that makes a
 * public URL a capability is never printed in full.
 */
export function redactBlobRef(ref: string): string {
  let host = "";
  let pathname = ref;
  try {
    const u = new URL(ref);
    host = `${u.hostname.split(".")[0].slice(0, 4)}…${u.hostname.includes(".private.") ? "private" : "public"}/`;
    pathname = u.pathname.slice(1);
  } catch {
    // a pathname already
  }
  const parts = pathname.split("/");
  const file = parts.pop() ?? "";
  return `${host}${parts.join("/")}${parts.length ? "/" : ""}…${file.slice(-8)}`;
}

export interface MigrationDeps {
  /** Full bytes of a public blob, or null if it is gone. */
  downloadPublic(url: string): Promise<Uint8Array | null>;
  putPrivate(pathname: string, bytes: Uint8Array, mime: ClipMime): Promise<{ url: string; pathname: string }>;
  /** Full bytes of a private blob, or null if it is missing. */
  readPrivate(url: string): Promise<Uint8Array | null>;
  /**
   * Repoints the submission atomically (store.update). Returns false when the
   * submission no longer references `expectPublicUrl` (changed meanwhile).
   */
  updateSubmission(submissionId: string, expectPublicUrl: string, patch: Pick<Submission, "clipUrl" | "clipStorage" | "clipBytes" | "clipMime">): Promise<boolean>;
  /** Deletes a public blob by URL or pathname (deleting a missing blob is a no-op). */
  deletePublic(urlOrPathname: string): Promise<void>;
}

export interface MigrationResult {
  submissionId: string;
  status: "planned" | "migrated" | "migrated_public_deleted" | "public_deleted" | "failed" | "skipped";
  message: string;
  privateRef?: string;
}

const sha256 = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

function mimeOf(sub: Submission, pathname: string): ClipMime {
  if (sub.clipMime && (CLIP_MIMES as readonly string[]).includes(sub.clipMime)) return sub.clipMime;
  return pathname.toLowerCase().endsWith(".webm") ? "video/webm" : "video/mp4";
}

function checkBytes(bytes: Uint8Array, sub: Submission): string | null {
  if (sub.clipBytes !== undefined && bytes.byteLength !== sub.clipBytes) return `size ${bytes.byteLength} ≠ stored ${sub.clipBytes}`;
  if (sha256(bytes) !== sub.clipSha256) return "sha256 does not match the stored clipSha256";
  return null;
}

export async function runClipMigration(db: Database, opts: { send: boolean; deletePublic: boolean }, deps: MigrationDeps): Promise<MigrationResult[]> {
  const out: MigrationResult[] = [];
  for (const item of planClipMigration(db, { deletePublic: opts.deletePublic })) {
    if (item.action === "skip") {
      out.push({ submissionId: item.submissionId, status: "skipped", message: item.note });
      continue;
    }
    if (!opts.send) {
      const then = item.action === "migrate" && opts.deletePublic ? ", then delete the public blob" : "";
      out.push({ submissionId: item.submissionId, status: "planned", message: `${item.note}${then}` });
      continue;
    }
    const sub = db.submissions.find((s) => s.id === item.submissionId)!;
    const fail = (message: string) => {
      out.push({ submissionId: sub.id, status: "failed", message });
    };
    if (item.action === "cleanup") {
      try {
        const copy = await deps.readPrivate(sub.clipUrl);
        const bad = copy ? checkBytes(copy, sub) : "missing";
        if (bad) {
          fail(`private copy ${bad}; public blob kept`);
          continue;
        }
        await deps.deletePublic(item.pathname!);
        out.push({ submissionId: sub.id, status: "public_deleted", message: "private copy verified; public blob at the same pathname deleted (if it existed)" });
      } catch (err) {
        fail(err instanceof Error ? err.message : String(err));
      }
      continue;
    }
    try {
      const original = await deps.downloadPublic(sub.clipUrl);
      if (!original) {
        fail("public blob not found");
        continue;
      }
      const bad = checkBytes(original, sub);
      if (bad) {
        fail(`public blob ${bad}; nothing copied`);
        continue;
      }
      const mime = mimeOf(sub, item.pathname!);
      const copy = await deps.putPrivate(item.pathname!, original, mime);
      const readBack = await deps.readPrivate(copy.url);
      const badCopy = readBack ? checkBytes(readBack, sub) : "missing after upload";
      if (badCopy) {
        fail(`private copy ${badCopy}; submission unchanged`);
        continue;
      }
      const updated = await deps.updateSubmission(sub.id, sub.clipUrl, { clipUrl: copy.url, clipStorage: "blob-private", clipBytes: original.byteLength, clipMime: mime });
      if (!updated) {
        fail("submission changed while migrating; left as is (the private copy is unused)");
        continue;
      }
      if (!opts.deletePublic) {
        out.push({ submissionId: sub.id, status: "migrated", message: "private copy verified; public blob kept (add --delete-public to remove it)", privateRef: copy.url });
        continue;
      }
      await deps.deletePublic(sub.clipUrl);
      out.push({ submissionId: sub.id, status: "migrated_public_deleted", message: "private copy verified; public blob deleted", privateRef: copy.url });
    } catch (err) {
      fail(err instanceof Error ? err.message : String(err));
    }
  }
  return out;
}

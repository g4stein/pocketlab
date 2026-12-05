/**
 * Moves the PUBLIC Blob clips of funded orders into the PRIVATE clip store.
 * DRY RUN by default: lists what would happen and reads, writes, deletes nothing.
 *
 *   npm run clips:migrate                              # plan only
 *   npm run clips:migrate -- --send                    # copy, verify size + sha256, repoint submissions
 *   npm run clips:migrate -- --send --delete-public    # ...then delete each verified public blob
 *                                                      # (also cleans up clips migrated in an earlier --send run)
 *
 * Needs in .env.local:
 *   POCKETLAB_STATE_BLOB_TOKEN  the store the live app reads (submissions are updated there)
 *   CLIP_BLOB_PRIVATE_TOKEN     the private clip store (for --send)
 *   BLOB_READ_WRITE_TOKEN       the public clip store (for --delete-public)
 * Set CLIP_BLOB_PRIVATE_TOKEN and CLIP_URL_SECRET on the deployment first:
 * a migrated clip is only playable through the signed /api/clips link.
 *
 * Sends no transaction. Blob URLs and tokens are never printed in full.
 */
import { envOrNull, hasFlag, run } from "./_env";
import { requireDurableStore } from "./_owner";

import { del, get, put } from "@vercel/blob";

import { redactBlobRef, runClipMigration, type MigrationDeps } from "@/lib/server/clip-migrate";
import { clipPrivateTokenProblem, getStore } from "@/lib/store";
import { MAX_CLIP_BYTES } from "@/lib/video";

/** Reads a stream to bytes, refusing anything over the 25 MB clip cap. */
async function readAll(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_CLIP_BYTES + 1024 * 1024) {
      await reader.cancel();
      throw new Error("blob is larger than the 25 MB clip cap");
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.byteLength;
  }
  return out;
}

function deps(privateToken: string | null, publicToken: string | null): MigrationDeps {
  const needPrivate = () => {
    if (!privateToken) throw new Error("--send needs CLIP_BLOB_PRIVATE_TOKEN in .env.local");
    return privateToken;
  };
  return {
    async downloadPublic(url) {
      const res = await fetch(url, { signal: AbortSignal.timeout(60_000) });
      if (res.status === 404) return null;
      if (!res.ok || !res.body) throw new Error(`public blob answered HTTP ${res.status}`);
      return readAll(res.body);
    },
    async putPrivate(pathname, bytes, mime) {
      const r = await put(pathname, Buffer.from(bytes), { access: "private", token: needPrivate(), contentType: mime, addRandomSuffix: false, allowOverwrite: true });
      return { url: r.url, pathname: r.pathname };
    },
    async readPrivate(url) {
      const r = await get(url, { access: "private", token: needPrivate(), useCache: false });
      if (!r || r.statusCode !== 200) return null;
      return readAll(r.stream);
    },
    async updateSubmission(submissionId, expectPublicUrl, patch) {
      return getStore().update((db) => {
        const s = db.submissions.find((x) => x.id === submissionId);
        if (!s || s.clipUrl !== expectPublicUrl) return false;
        Object.assign(s, patch);
        return true;
      });
    },
    async deletePublic(urlOrPathname) {
      if (!publicToken) throw new Error("--delete-public needs BLOB_READ_WRITE_TOKEN in .env.local");
      await del(urlOrPathname, { token: publicToken });
    },
  };
}

run(async () => {
  const send = hasFlag("send");
  const deletePublic = hasFlag("delete-public");
  if (deletePublic && !send) throw new Error("--delete-public only works together with --send");

  const problem = clipPrivateTokenProblem(process.env);
  if (problem) throw new Error(problem);
  const privateToken = envOrNull("CLIP_BLOB_PRIVATE_TOKEN");
  const publicToken = envOrNull("BLOB_READ_WRITE_TOKEN");
  if (send && !privateToken) throw new Error("--send needs CLIP_BLOB_PRIVATE_TOKEN (the PRIVATE clip store) in .env.local");
  if (deletePublic && !publicToken) throw new Error("--delete-public needs BLOB_READ_WRITE_TOKEN (the public clip store) in .env.local");

  const where = requireDurableStore();
  console.log(`Store      ${where}${where.startsWith("blob") ? "" : "  (local file: the live app's submissions are in the state Blob store; set POCKETLAB_STATE_BLOB_TOKEN to migrate them)"}`);
  console.log(`Mode       ${send ? `SEND${deletePublic ? " + delete public blobs" : " (public blobs kept)"}` : "DRY RUN (add --send to migrate)"}`);

  const db = await getStore().read();
  const results = await runClipMigration(db, { send, deletePublic }, deps(privateToken, publicToken));
  const byId = new Map(db.submissions.map((s) => [s.id, s]));
  for (const r of results) {
    const s = byId.get(r.submissionId);
    const from = s ? redactBlobRef(s.clipUrl) : "?";
    console.log(`${r.status.padEnd(24)} ${r.submissionId} · case ${s?.caseId ?? "?"} · ${from}${r.privateRef ? ` → ${redactBlobRef(r.privateRef)}` : ""}`);
    console.log(`${"".padEnd(24)} ${r.message}`);
  }
  const count = (st: string) => results.filter((r) => r.status === st).length;
  console.log(
    `\nSummary    planned ${count("planned")} · migrated ${count("migrated") + count("migrated_public_deleted")} · public deleted ${count("migrated_public_deleted") + count("public_deleted")} · failed ${count("failed")} · skipped ${count("skipped")}`,
  );
  if (count("failed") > 0) process.exitCode = 1;
});

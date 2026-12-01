/**
 * READ-ONLY check of the private state blob. Writes nothing, sends nothing.
 *
 *   npm run store:diagnose
 *
 * Compares the ETag the Blob API reports (head) with the ETag header of two
 * downloads (the old read path and the new cache-busted one), and summarises
 * the document. Prints ETags and counts only, never the token or the content.
 */
import { requireEnv, run } from "./_env";

import { randomUUID } from "node:crypto";

import { head, get } from "@vercel/blob";

import { DatabaseSchema, normalizeEtag, STATE_BLOB_PATHNAME } from "@/lib/store";

run(async () => {
  const token = requireEnv("POCKETLAB_STATE_BLOB_TOKEN");
  const h = await head(STATE_BLOB_PATHNAME, { token });
  console.log(`API (head)       etag ${h.etag} · uploaded ${h.uploadedAt.toISOString()} · ${h.size} bytes`);

  const old = await get(STATE_BLOB_PATHNAME, { access: "private", useCache: false, token });
  const oldEtag = old?.blob.etag ?? "(none)";
  console.log(`Old read path    etag ${oldEtag} · last-modified ${old?.headers.get("last-modified") ?? "-"} · ${normalizeEtag(oldEtag) === normalizeEtag(h.etag) ? "MATCHES the API" : "DIFFERS from the API"}`);

  const busted = await get(`${h.url}?pl_read=${randomUUID()}`, { access: "private", useCache: false, token, headers: { "cache-control": "no-cache" } });
  const newEtag = busted?.blob.etag ?? "(none)";
  console.log(`New read path    etag ${newEtag} · last-modified ${busted?.headers.get("last-modified") ?? "-"} · ${normalizeEtag(newEtag) === normalizeEtag(h.etag) ? "MATCHES the API" : "DIFFERS from the API"}`);

  if (busted?.stream) {
    const db = DatabaseSchema.parse(JSON.parse(await new Response(busted.stream).text()));
    const s = [...db.altanaSessions].sort((a, b) => a.updatedAt.localeCompare(b.updatedAt)).at(-1);
    console.log(`Document         cases ${db.cases.length} · receipts ${db.receipts.length} · sybilLog ${db.sybilLog.length} · sessions ${db.altanaSessions.length} · proofs ${db.altanaProofs.length}`);
    console.log(`Latest session   ${s ? `${s.status} · grant ${s.grantTxHash ?? "-"}` : "none"}`);
  }
  if (old?.stream) await old.stream.cancel().catch(() => {});
});

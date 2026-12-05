/**
 * Migration of public Blob clips into the private clip store
 * (scripts/clips-migrate.ts). Every Blob and store call is an injected fake.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { describe, it } from "node:test";

import { planClipMigration, redactBlobRef, runClipMigration, type MigrationDeps } from "@/lib/server/clip-migrate";
import { emptyDatabase } from "@/lib/store";

import { seedSubmittedCase } from "./helpers/flow-fixtures";

const PRIVATE_REF = "https://privstore.private.blob.vercel-storage.com/clips/case_1/clip-secret-abc123.mp4";
const PUBLIC_URL = "https://abc.public.blob.vercel-storage.com/clips/case_1/clip-secret.mp4";
const CLIP = (() => {
  const b = new Uint8Array(1000);
  for (let i = 0; i < b.length; i++) b[i] = i % 251;
  return b;
})();
const CLIP_SHA = createHash("sha256").update(CLIP).digest("hex");

describe("migration of public clips (scripts/clips-migrate.ts)", () => {
  function migrationDb() {
    const db = emptyDatabase();
    const { sub } = seedSubmittedCase(db);
    Object.assign(sub, { clipSha256: CLIP_SHA, clipBytes: CLIP.byteLength });
    seedSubmittedCase(db, { caseId: "case_2" });
    db.submissions[1].clipUrl = PRIVATE_REF.replace("case_1", "case_2");
    db.submissions[1].clipStorage = "blob-private";
    seedSubmittedCase(db, { caseId: "case_3" });
    db.cases[2].fundingReceiptId = undefined;
    db.submissions[2].clipUrl = "https://abc.public.blob.vercel-storage.com/clips/case_3/dev.mp4";
    return db;
  }

  function fakeDeps(over: Partial<MigrationDeps> = {}) {
    const log: string[] = [];
    const deps: MigrationDeps = {
      async downloadPublic(url) {
        log.push(`download ${url}`);
        return CLIP;
      },
      async putPrivate(pathname, _bytes, mime) {
        log.push(`put ${pathname} ${mime}`);
        return { url: `https://privstore.private.blob.vercel-storage.com/${pathname}`, pathname };
      },
      async readPrivate(url) {
        log.push(`read ${url}`);
        return CLIP;
      },
      async updateSubmission(id, expect, patch) {
        log.push(`update ${id} ${expect === PUBLIC_URL} ${patch.clipStorage}`);
        return true;
      },
      async deletePublic(url) {
        log.push(`delete ${url}`);
      },
      ...over,
    };
    return { deps, log };
  }

  it("plans only funded public Blob clips", () => {
    const plan = planClipMigration(migrationDb());
    assert.deepEqual(
      plan.map((p) => [p.submissionId, p.action, p.note.split(" ")[0]]),
      [
        ["sub_case_1", "migrate", "copy"],
        ["sub_case_2", "skip", "already"],
        ["sub_case_3", "skip", "unfunded"],
      ],
    );
    assert.equal(plan[0].pathname, "clips/case_1/clip-secret.mp4");
  });

  it("the default dry run reads, writes and deletes nothing", async () => {
    const { deps, log } = fakeDeps();
    const out = await runClipMigration(migrationDb(), { send: false, deletePublic: true }, deps);
    assert.deepEqual(log, []);
    assert.equal(out.find((r) => r.submissionId === "sub_case_1")?.status, "planned");
  });

  it("--send copies, verifies the private copy, repoints the submission and keeps the public blob", async () => {
    const { deps, log } = fakeDeps();
    const out = await runClipMigration(migrationDb(), { send: true, deletePublic: false }, deps);
    assert.equal(out[0].status, "migrated");
    assert.deepEqual(log, [
      `download ${PUBLIC_URL}`,
      "put clips/case_1/clip-secret.mp4 video/mp4",
      "read https://privstore.private.blob.vercel-storage.com/clips/case_1/clip-secret.mp4",
      "update sub_case_1 true blob-private",
    ]);
  });

  it("--delete-public deletes only after the verified update", async () => {
    const { deps, log } = fakeDeps();
    const out = await runClipMigration(migrationDb(), { send: true, deletePublic: true }, deps);
    assert.equal(out[0].status, "migrated_public_deleted");
    const update = log.indexOf("update sub_case_1 true blob-private");
    assert.ok(update >= 0 && log.indexOf(`delete ${PUBLIC_URL}`) === update + 1, log.join("\n"));
  });

  it("a later --send --delete-public run cleans up a clip migrated earlier, after re-verifying the private copy", async () => {
    const db = migrationDb();
    const migrated = db.submissions[0];
    Object.assign(migrated, { clipUrl: "https://privstore.private.blob.vercel-storage.com/clips/case_1/clip-secret.mp4", clipStorage: "blob-private" });
    assert.equal(planClipMigration(db).find((p) => p.submissionId === migrated.id)?.action, "skip", "no cleanup without --delete-public");
    const { deps, log } = fakeDeps();
    const out = await runClipMigration(db, { send: true, deletePublic: true }, deps);
    assert.equal(out[0].status, "public_deleted");
    assert.deepEqual(log.slice(0, 2), ["read https://privstore.private.blob.vercel-storage.com/clips/case_1/clip-secret.mp4", "delete clips/case_1/clip-secret.mp4"]);
    assert.ok(!log.some((l) => l.startsWith("update") || l.startsWith("put")), "submission untouched");

    const bad = fakeDeps({ readPrivate: async () => CLIP.slice(0, 10) });
    const refused = await runClipMigration(db, { send: true, deletePublic: true }, bad.deps);
    assert.equal(refused[0].status, "failed");
    assert.ok(!bad.log.some((l) => l.startsWith("delete")), "public blob kept when the private copy does not verify");
  });

  it("a hash or size mismatch stops before anything is repointed or deleted", async () => {
    const other = CLIP.slice();
    other[999] ^= 1;
    for (const over of [{ downloadPublic: async () => other }, { readPrivate: async () => other }, { readPrivate: async () => CLIP.slice(0, 10) }] as Partial<MigrationDeps>[]) {
      const { deps, log } = fakeDeps(over);
      const out = await runClipMigration(migrationDb(), { send: true, deletePublic: true }, deps);
      assert.equal(out[0].status, "failed");
      assert.ok(!log.some((l) => l.startsWith("update") || l === `delete ${PUBLIC_URL}`), log.join("\n"));
    }
  });

  it("redactBlobRef never prints the full capability path", () => {
    const r = redactBlobRef("https://abcdefgh.public.blob.vercel-storage.com/clips/case_1/0123456789abcdef-SuffixRandom123.mp4");
    assert.equal(r, "abcd…public/clips/case_1/…m123.mp4");
    assert.ok(!r.includes("0123456789abcdef"));
  });
});

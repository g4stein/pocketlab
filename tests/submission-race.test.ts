/**
 * recordSubmission runs inside the atomic store update. Two testers whose
 * uploads both passed checkJob must not both land on one order, and a late
 * upload must not reopen an order that was already accepted.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { Manifest } from "@/lib/server/submissions";
import { recordSubmission } from "@/lib/server/submissions";
import type { VerifiedTester } from "@/lib/self-gate";
import { emptyDatabase } from "@/lib/store";

import { seedSubmittedCase } from "./helpers/flow-fixtures";

const tester = (n: number): VerifiedTester =>
  ({ agentAddress: `0x${String(n).repeat(40)}`.slice(0, 42), selfAgentId: String(300 + n), humanNullifier: String(7000 + n), agentCountForHuman: "1" }) as VerifiedTester;

const manifest = (jobId: string) =>
  ({ jobId, payoutToken: "USDT", payoutAddress: "0x6666666666666666666666666666666666666666", verdict: "pass", clipDurationSec: 9, platform: "android", device: { platform: "android", model: "Pixel 7" } }) as unknown as Manifest;

function openOrder() {
  const db = emptyDatabase();
  const { c } = seedSubmittedCase(db);
  db.runs.length = 0;
  db.submissions.length = 0;
  c.status = "open";
  return { db, c };
}

describe("competing submissions on one order", () => {
  it("the first recording lands; a concurrent second one is refused", () => {
    const { db, c } = openOrder();
    const a = recordSubmission(db, manifest(c.id), tester(1), "https://x.public.blob.vercel-storage.com/a.mp4");
    assert.ok(!("conflict" in a));
    const b = recordSubmission(db, manifest(c.id), tester(2), "https://x.public.blob.vercel-storage.com/b.mp4");
    assert.ok("conflict" in b && /already has a recording/.test(b.conflict));
    assert.equal(db.submissions.length, 1);
  });

  it("an accepted or paid order cannot be reopened by a late upload", () => {
    for (const status of ["accepted", "paid"] as const) {
      const { db, c } = openOrder();
      c.status = status;
      const r = recordSubmission(db, manifest(c.id), tester(3), "https://x.public.blob.vercel-storage.com/c.mp4");
      assert.ok("conflict" in r, status);
      assert.equal(c.status, status, "status is not overwritten");
    }
  });
});

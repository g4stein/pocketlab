/**
 * What GET /api/cases and GET /api/self/test-gate may say about testers.
 * A Self agent id maps to its human nullifier on the public registry, so the
 * public views carry neither: only facts ("verified human", "same person").
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { listBenchCases } from "@/lib/server/bench";
import { PUBLIC_DEMO_JOB_ID, toPublicLog } from "@/lib/self-gate";
import { emptyDatabase, type SybilCheckLog } from "@/lib/store";

import { seedSubmittedCase } from "./helpers/flow-fixtures";

const NULLIFIER = "6356922799678333585434040822035928344688338326497512059321361458667607415574";

function logEntry(over: Partial<SybilCheckLog>): SybilCheckLog {
  return {
    id: "gate_1",
    at: "2026-12-05T10:00:00.000Z",
    codeRef: "src/lib/self-gate.ts#L130",
    decision: "rejected_first_attempt_already_rewarded",
    httpStatus: 429,
    jobId: "case_real",
    agentAddress: "0x45c8acC11A6B9AdE94B7C632c82bd3A3c205c3f7",
    selfAgentId: "256",
    nullifierPrefix: `${NULLIFIER.slice(0, 10)}…`,
    priorSelfAgentId: "252",
    priorAgentAddress: "0xA52e666d71AE89a6656EE8b04b8Ee032D0a7ea4e",
    reason: "Same human as agent #252, which already holds this job's first attempt. One first-attempt reward per human.",
    ...over,
  } as SybilCheckLog;
}

describe("public bench (GET /api/cases)", () => {
  it("says the tester is a verified human, and carries no agent id or nullifier", () => {
    const db = emptyDatabase();
    const { run } = seedSubmittedCase(db);
    run.humanNullifier = NULLIFIER;
    const out = JSON.stringify(listBenchCases(db));
    assert.ok(!out.includes(NULLIFIER.slice(0, 10)), "no nullifier, not even a prefix");
    assert.ok(!out.includes('"selfAgentId"'), "no tester agent id field");
    assert.ok(!out.includes('"humanNullifier"'), "no nullifier field");
    const [c] = listBenchCases(db);
    assert.deepEqual(c.before?.tester, { verifiedHuman: true, sameHumanAsRun01: null });
  });
});

describe("public gate log (GET /api/self/test-gate)", () => {
  it("redacts ids on real jobs but keeps the decision and the same-person fact", () => {
    const p = toPublicLog(logEntry({}));
    assert.equal(p.redacted, true);
    assert.equal(p.selfAgentId, null);
    assert.equal(p.agentAddress, null);
    assert.equal(p.priorSelfAgentId, null);
    assert.equal(p.priorAgentAddress, null);
    assert.equal(p.nullifierPrefix, null);
    assert.equal(p.sharedHumanWithEarlierAgent, true);
    assert.equal(p.httpStatus, 429);
    assert.ok(!/#\d|0x[0-9a-fA-F]{40}/.test(p.reason ?? ""), `reason still names someone: ${p.reason}`);
  });

  it("keeps PocketLab's own demo agents visible on the demo job, still without the nullifier", () => {
    const p = toPublicLog(logEntry({ jobId: PUBLIC_DEMO_JOB_ID, selfAgentId: "254" }));
    assert.equal(p.redacted, false);
    assert.equal(p.selfAgentId, "254");
    assert.equal(p.priorSelfAgentId, "252");
    assert.equal(p.nullifierPrefix, null);
  });
});

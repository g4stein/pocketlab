import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";

import { SELF_GATE_REF } from "@/lib/repo-refs";
import { readSybilLimit } from "@/lib/server/self-config";

/** Next.js types NODE_ENV as required on ProcessEnv; tests pass partial envs. */
const env = (e: Record<string, string>) => e as unknown as NodeJS.ProcessEnv;

describe("judge anchors", () => {
  it("SELF_GATE_REF points at the line that declares verifyTesterAgentForJob", () => {
    const lines = readFileSync(path.join(process.cwd(), SELF_GATE_REF.path), "utf8").split("\n");
    assert.equal(SELF_GATE_REF.state, "live");
    assert.match(lines[SELF_GATE_REF.line - 1] ?? "", /^export async function verifyTesterAgentForJob\(/);
  });
});

describe("Self sybil limit", () => {
  it("defaults to 5 and refuses 0 and 1", () => {
    assert.deepEqual(readSybilLimit(env({})), { ok: true, value: 5 });
    assert.deepEqual(readSybilLimit(env({ SELF_MAX_AGENTS_PER_HUMAN: "3" })), { ok: true, value: 3 });
    for (const bad of ["0", "1", "-1", "abc", "2.5"]) assert.equal(readSybilLimit(env({ SELF_MAX_AGENTS_PER_HUMAN: bad })).ok, false, bad);
  });
});

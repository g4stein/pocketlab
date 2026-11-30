import { notWiredYet } from "@/lib/server/api";

/**
 * Self Agent ID gate check (Self track evidence).
 *
 * Task 3 replaces this stub with SelfAgentVerifier (sybilLimit >= 1) and runs
 * three lanes: a verified agent (allowed), an unverified bot (403) and a second
 * agent of the same human nullifier (429, shared first-attempt limit).
 * Every decision is written to the store's sybilLog with its codeRef.
 * SELF_GATE_REF in src/lib/repo-refs.ts points at the line below.
 */
export async function POST() {
  return notWiredYet(
    "POST /api/self/test-gate",
    "Task 3",
    "Self Agent ID verification is not wired yet. The bench shows the three expected lanes; no live decision was made.",
  );
}

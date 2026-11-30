/**
 * Source anchors shown to judges. Update `line` when the gate code moves.
 * Task 3 replaces the stub with the SelfAgentVerifier gate.
 */
export const REPO_URL = "https://github.com/g4stein/pocketlab";

export const SELF_GATE_REF = {
  path: "src/app/api/self/test-gate/route.ts",
  line: 12,
  state: "stub" as "stub" | "live",
};

export function repoBlobUrl(ref: { path: string; line: number }, branch = "main"): string {
  return `${REPO_URL}/blob/${branch}/${ref.path}#L${ref.line}`;
}

/**
 * Source anchors shown to judges. `line` must be the line that declares
 * `verifyTesterAgentForJob`; tests/repo-refs.test.ts fails if it drifts.
 */
export const REPO_URL = "https://github.com/g4stein/pocketlab";

export const SELF_GATE_REF = {
  path: "src/lib/self-gate.ts",
  line: 130,
  symbol: "verifyTesterAgentForJob",
  state: "live" as "stub" | "live",
};

export function repoBlobUrl(ref: { path: string; line: number }, branch = "main"): string {
  return `${REPO_URL}/blob/${branch}/${ref.path}#L${ref.line}`;
}

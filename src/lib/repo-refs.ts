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

/**
 * Altana revoke demo on the agent wallet, run 2026-12-03 with
 * `npm run altana:demo-revoke` on a throwaway session key, so the live payout
 * session stays armed. All three hashes are verifiable on Celoscan; the use tx
 * carries `altana,celo_66e4368ef8c6` (grant and revoke are untagged admin actions).
 */
export const ALTANA_REVOKE_DEMO = {
  date: "2026-12-03",
  script: "scripts/altana-demo-revoke.ts",
  wallet: "0xC5635c2803c775eC65D61c6d86B2efF8B2b898bA",
  grantTx: "0x3416a70011624f6cb2fd84d35805b29c1940c4d60b5ab61166b3798a033fd137",
  useTx: "0x25d044b04c2fa3729ab9316b8a2ce7eef3cacaa4c8aae83f740b5e28e591fc4c",
  revokeTx: "0xb4d9703c971a50202755b1d642d806de0f35e145efdf532a7809663e9a1c711b",
  policy: "USD₮ only · 0.02 USD₮/day · 24 h",
  refusals: [
    "0.05 USD₮ over the 0.02/day cap → spend_limit_exceeded",
    "Call to cNGN (not allowlisted) → call_not_permitted",
    "Same payment after revoke → key unknown",
  ],
} as const;

import { apiError, notWiredYet } from "@/lib/server/api";

/**
 * Altana session controls.
 *
 * `revoke` needs the owner admin key, which never runs on a shared host.
 * When wired (Task 4) it must require an admin token and is expected to run
 * from a local setup script; the deployed bench only reads the stored revoke tx.
 */
const ACTIONS = {
  revoke: "Revoking needs the owner admin key and an admin token. It runs from a local script, never from the public bench.",
  "over-cap": "The over-cap payment attempt (expected on-chain revert) is not wired yet.",
  "blocked-payment": "The post-revoke payment attempt (expected rejection) is not wired yet.",
} as const;

type Action = keyof typeof ACTIONS;

export async function POST(_req: Request, ctx: RouteContext<"/api/altana/[action]">) {
  const { action } = await ctx.params;
  if (!(action in ACTIONS)) {
    return apiError(404, {
      code: "NOT_FOUND",
      message: `Unknown Altana action "${action}". Expected one of: ${Object.keys(ACTIONS).join(", ")}`,
    });
  }
  return notWiredYet(`POST /api/altana/${action}`, "Task 4", ACTIONS[action as Action]);
}

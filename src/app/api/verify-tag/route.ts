import { z } from "zod";

import { badRequest, notWiredYet, readJsonBody } from "@/lib/server/api";

const Body = z.object({
  hash: z.string().regex(/^0x[0-9a-fA-F]{64}$/, "expected a 0x-prefixed 32-byte Celo tx hash"),
});

/**
 * ERC-8021 tag verifier. Task 3 wires `verifyTx` from @celo/attribution-tags
 * (with the Altana Orchestrator fallback described in docs/SDK_NOTES.md §4).
 */
export async function POST(req: Request) {
  const body = await readJsonBody(req, 1024);
  if (!body.ok) return body.response;
  const parsed = Body.safeParse(body.value);
  if (!parsed.success) return badRequest("Invalid tx hash", parsed.error);

  return notWiredYet(
    "POST /api/verify-tag",
    "Task 3",
    "Hash format is valid. On-chain ERC-8021 decoding (verifyTx) is not wired yet, so no tag was read.",
  );
}

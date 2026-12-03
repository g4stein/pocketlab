import { ClaimBodySchema, decideFirstAttemptClaim } from "@/lib/self-gate";
import { signedClaimRequest, testerFromCookie } from "@/lib/testers";

/**
 * POST /api/tests/:caseId/claim: claim from the web page.
 * PocketLab signs the claim with the tester's Self agent key, then runs the same
 * SelfAgentVerifier + one-per-human gate as the agent API.
 */
export async function POST(request: Request, ctx: RouteContext<"/api/tests/[caseId]/claim">) {
  const { caseId } = await ctx.params;
  const tester = await testerFromCookie();
  if (!tester || tester.status !== "registered") {
    return Response.json({ error: "Verify with Self first", decision: "rejected_not_verified" }, { status: 401 });
  }

  const raw = await request.text();
  let json: unknown;
  try {
    json = raw ? JSON.parse(raw) : {};
  } catch {
    return Response.json({ error: "Body must be JSON" }, { status: 400 });
  }
  const parsed = ClaimBodySchema.safeParse(json);
  if (!parsed.success) {
    return Response.json({ error: "Enter a valid 0x payout address" }, { status: 400 });
  }

  const body = JSON.stringify(parsed.data);
  const url = new URL(`/api/cases/${encodeURIComponent(caseId)}/claim`, request.url).toString();
  const signed = await signedClaimRequest(tester, url, body);
  const outcome = await decideFirstAttemptClaim(signed, body, caseId, parsed.data);
  if (!outcome.ok) {
    return Response.json({ error: outcome.reason, decision: outcome.decision }, { status: outcome.httpStatus });
  }
  return Response.json({ run: outcome.run }, { status: 201 });
}

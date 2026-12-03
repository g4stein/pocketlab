import { ClaimBodySchema, decideFirstAttemptClaim } from "@/lib/self-gate";

/**
 * POST /api/cases/:caseId/claim
 *
 * A tester agent claims a QA case. The request must be signed with Self Agent ID
 * (`x-self-agent-*` headers, e.g. `SelfAgent.fetch`). Body:
 *   { "payoutAddress": "0x…", "payoutToken": "USDT" | "cNGN" | "IDRX" | "wARS" | "wBRL" | "wMXN" | "wCOP" }
 *
 * 201 claimed · 400 bad body · 401 unverified / bad signature · 404 case not claimable
 * 409 this human already claimed this case · 429 rate limited · 503 registry unreachable
 */
export async function POST(request: Request, ctx: RouteContext<"/api/cases/[caseId]/claim">) {
  const { caseId } = await ctx.params;

  // The signature covers these exact bytes: read once, never re-serialise.
  const rawBody = await request.text();

  let json: unknown;
  try {
    json = rawBody ? JSON.parse(rawBody) : {};
  } catch {
    return Response.json({ error: "Body must be JSON" }, { status: 400 });
  }
  const parsed = ClaimBodySchema.safeParse(json);
  if (!parsed.success) {
    return Response.json({ error: "Invalid body", issues: parsed.error.issues }, { status: 400 });
  }

  const outcome = await decideFirstAttemptClaim(request, rawBody, caseId, parsed.data);
  if (!outcome.ok) {
    return Response.json(
      {
        error: outcome.reason,
        decision: outcome.decision,
        ...(outcome.existingRunId ? { existingRunId: outcome.existingRunId } : {}),
      },
      { status: outcome.httpStatus },
    );
  }
  return Response.json({ run: outcome.run }, { status: 201 });
}

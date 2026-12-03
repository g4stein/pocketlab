import { myRunView } from "@/lib/runs";
import { getStore } from "@/lib/store";
import { testerFromCookie } from "@/lib/testers";

/** GET /api/tests/:caseId/run: the signed-in tester's run on this case (or null). */
export async function GET(_req: Request, ctx: RouteContext<"/api/tests/[caseId]/run">) {
  const { caseId } = await ctx.params;
  const tester = await testerFromCookie();
  if (!tester || tester.status !== "registered") return Response.json({ run: null });
  const db = await getStore().read();
  return Response.json({ run: myRunView(db, tester, caseId) }, { headers: { "Cache-Control": "no-store" } });
}

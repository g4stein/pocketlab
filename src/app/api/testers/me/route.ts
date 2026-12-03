import { refreshTester, startTesterRegistration, testerFromCookie, toView } from "@/lib/testers";

/** GET /api/testers/me: the current tester (from the cookie), advancing a pending registration by one poll. */
export async function GET() {
  const tester = await testerFromCookie();
  if (!tester) return Response.json({ tester: null });
  const fresh = tester.status === "pending" ? await refreshTester(tester.id) : tester;
  return Response.json({ tester: toView(fresh) }, { headers: { "Cache-Control": "no-store" } });
}

/** POST /api/testers/me: start a Self Agent ID registration for a new tester. */
export async function POST() {
  const existing = await testerFromCookie();
  if (existing && (existing.status === "registered" || existing.status === "pending")) {
    return Response.json({ tester: toView(existing) });
  }
  try {
    const tester = await startTesterRegistration();
    return Response.json({ tester: toView(tester) }, { status: 201 });
  } catch (err) {
    console.error("[testers] registration start failed", err);
    return Response.json({ error: "Could not start Self verification. Try again." }, { status: 502 });
  }
}

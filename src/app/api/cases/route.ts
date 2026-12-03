import { withX402 } from "@x402/next";
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getStore, newId, nowIso, type QACase } from "@/lib/store";
import { CASE_PRICE_USDT, getX402Server, orderCaseRoute, readPayment } from "@/lib/x402-server";

/**
 * POST /api/cases: a developer's agent orders one real-device QA test.
 * Paid over x402 (USD₮ on Celo mainnet). Unpaid requests get 402 with the price.
 *
 * Body: { "releaseUrl": "https://…", "task": "Sign up and add an item to cart", "platform": "ios" | "android" | "any" }
 */
const CreateCaseBody = z.object({
  releaseUrl: z.url({ protocol: /^https$/ }),
  task: z.string().trim().min(1).max(500),
  platform: z.enum(["ios", "android", "any"]).default("any"),
});

async function createCase(request: NextRequest): Promise<NextResponse> {
  const payment = readPayment(request);
  if (!payment?.payer) {
    return NextResponse.json({ error: "Payment payload missing payer" }, { status: 400 });
  }

  let json: unknown;
  try {
    json = await request.json();
  } catch {
    return NextResponse.json({ error: "Body must be JSON" }, { status: 400 });
  }
  const parsed = CreateCaseBody.safeParse(json);
  if (!parsed.success) {
    // A 4xx from the handler means the payment is NOT settled.
    return NextResponse.json({ error: "Invalid body", issues: parsed.error.issues }, { status: 400 });
  }

  const now = nowIso();
  const qaCase: QACase = {
    id: newId("case"),
    createdAt: now,
    updatedAt: now,
    requesterAgentAddress: payment.payer,
    releaseUrl: parsed.data.releaseUrl,
    task: parsed.data.task,
    platform: parsed.data.platform,
    rewardUsdt: CASE_PRICE_USDT,
    status: "open",
    paymentRef: payment.ref,
  };
  await getStore().update((db) => {
    db.cases.push(qaCase);
  });
  // Settlement runs after this returns; the onAfterSettle hook links the receipt.
  return NextResponse.json({ case: qaCase }, { status: 201 });
}

export const POST = withX402(createCase, { "POST /api/cases": orderCaseRoute() }, getX402Server());

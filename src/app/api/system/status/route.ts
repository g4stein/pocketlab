import { connection } from "next/server";

import type { StatusResponse } from "@/lib/bench-model";
import { json } from "@/lib/server/api";
import { buildSystemStatus } from "@/lib/server/status";
import { getStore } from "@/lib/store";

export async function GET() {
  await connection();
  const db = await getStore().read();
  return json<StatusResponse>({ ok: true, status: buildSystemStatus(db, Date.now()) });
}

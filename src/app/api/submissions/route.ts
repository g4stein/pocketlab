import { notWiredYet } from "@/lib/server/api";

/**
 * Tester clip + verdict upload. Task 4 adds clip storage, the Self gate check
 * before acceptance, and the payout through the Altana session.
 */
export async function POST() {
  return notWiredYet(
    "POST /api/submissions",
    "Task 4",
    "Clip upload and payout are not wired yet. Nothing was stored and nothing was paid.",
  );
}

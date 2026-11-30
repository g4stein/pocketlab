/**
 * Bearer auth for owner-only endpoints (revoke, payout, settle, admin sync).
 *
 *   Authorization: Bearer <POCKETLAB_ADMIN_TOKEN>
 *
 * Fails closed: without a configured token (or with one under 32 chars) every
 * admin endpoint answers 503 CONFIG_REQUIRED, never "open". The comparison is
 * constant-time over SHA-256 digests so token length is not leaked either.
 */
import "server-only";

import { createHash, timingSafeEqual } from "node:crypto";

import { apiError } from "@/lib/server/api";

export const ADMIN_TOKEN_MIN_LENGTH = 32;

export type AdminCheck = { ok: true } | { ok: false; response: Response };

const digest = (s: string) => createHash("sha256").update(s, "utf8").digest();

export function checkAdminBearer(req: Request, env: NodeJS.ProcessEnv = process.env): AdminCheck {
  const expected = env.POCKETLAB_ADMIN_TOKEN?.trim() ?? "";
  if (expected.length < ADMIN_TOKEN_MIN_LENGTH) {
    return {
      ok: false,
      response: apiError(503, {
        code: "CONFIG_REQUIRED",
        message: `Admin endpoints are disabled until POCKETLAB_ADMIN_TOKEN (at least ${ADMIN_TOKEN_MIN_LENGTH} chars) is set.`,
        missing: ["POCKETLAB_ADMIN_TOKEN"],
      }),
    };
  }
  const header = req.headers.get("authorization") ?? "";
  const m = /^Bearer\s+(\S+)\s*$/i.exec(header);
  const given = m?.[1] ?? "";
  const match = given.length > 0 && timingSafeEqual(digest(given), digest(expected));
  if (!match) {
    return {
      ok: false,
      response: apiError(401, { code: "UNAUTHORIZED", message: "This endpoint needs Authorization: Bearer <POCKETLAB_ADMIN_TOKEN>." }),
    };
  }
  return { ok: true };
}

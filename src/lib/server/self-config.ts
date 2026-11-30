/** Self Agent ID settings from server env (no SDK import, so cheap to read anywhere). */
import "server-only";

export const DEFAULT_SYBIL_LIMIT = 5;

export type SybilLimit = { ok: true; value: number } | { ok: false; raw: string; message: string };

/**
 * `SELF_MAX_AGENTS_PER_HUMAN`, default 5.
 *
 * - 0 disables the SDK's sybil check AND makes it return nullifier 0n
 *   (SelfAgentVerifier.js only reads the nullifier when maxAgentsPerHuman > 0),
 *   which would silently disable our per-human rule.
 * - 1 rejects a human's second agent outright, so the "two agents share one
 *   first-attempt slot" behaviour could never be shown.
 * Both are refused as configuration errors.
 */
export function readSybilLimit(env: NodeJS.ProcessEnv = process.env): SybilLimit {
  const raw = env.SELF_MAX_AGENTS_PER_HUMAN?.trim() ?? "";
  if (!raw) return { ok: true, value: DEFAULT_SYBIL_LIMIT };
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 2 || n > 100) {
    return {
      ok: false,
      raw,
      message: `SELF_MAX_AGENTS_PER_HUMAN="${raw}" is not allowed: use an integer from 2 to 100 (0 zeroes the nullifier, 1 blocks a human's second agent).`,
    };
  }
  return { ok: true, value: n };
}

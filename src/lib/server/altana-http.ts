/** Maps Altana / Textile runtime errors to API envelopes. */
import "server-only";

import { AltanaConfigError, AltanaExecutionError, AltanaRefusalError, GuardNotTriggeredError, TxCheckError } from "@/lib/altana";
import { PolicyError } from "@/lib/altana-policy";
import { apiError } from "@/lib/server/api";
import { toProofPublic } from "@/lib/server/status";
import { PartialSettlementError } from "@/lib/server/textile-settle";
import { TextileError } from "@/lib/textile-fx";

export function altanaErrorResponse(err: unknown, endpoint: string): Response {
  if (err instanceof AltanaRefusalError) {
    return apiError(403, { code: err.refusal.code, endpoint, message: err.refusal.message, ...(err.proof ? { proof: toProofPublic(err.proof) } : {}) });
  }
  if (err instanceof AltanaConfigError) {
    return apiError(503, { code: "CONFIG_REQUIRED", endpoint, message: err.message, ...(err.missing.length ? { missing: err.missing } : {}) });
  }
  if (err instanceof PolicyError) return apiError(400, { code: "BAD_REQUEST", endpoint, message: err.message });
  if (err instanceof GuardNotTriggeredError) return apiError(409, { code: "CONFLICT", endpoint, message: err.message });
  if (err instanceof TxCheckError) return apiError(err.status, { code: err.code, endpoint, message: err.message });
  if (err instanceof AltanaExecutionError) {
    return apiError(err.details.txHash ? 504 : 502, {
      code: "UPSTREAM_ERROR",
      endpoint,
      message: err.message,
      ...(err.details.txHash ? { txHash: err.details.txHash } : {}),
    });
  }
  if (err instanceof PartialSettlementError) {
    return apiError(502, { code: "UPSTREAM_ERROR", endpoint, message: err.message, txHash: err.swapTxHash });
  }
  if (err instanceof TextileError) {
    return apiError(err.status, { code: err.code, endpoint, message: err.message, ...(err.code === "CONFIG_REQUIRED" ? { missing: ["TEXTILE_API_KEY"] } : {}) });
  }
  console.error(`[${endpoint}]`, err);
  return apiError(500, { code: "INTERNAL", endpoint, message: "Unexpected error. Nothing was recorded." });
}

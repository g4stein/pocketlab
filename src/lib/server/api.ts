import "server-only";

import type { ZodError } from "zod";
import type { ApiError } from "@/lib/bench-model";

const NO_STORE = { "Cache-Control": "no-store" } as const;

export function json<T>(body: T, status = 200): Response {
  return Response.json(body, { status, headers: NO_STORE });
}

export function apiError(status: number, error: Omit<ApiError, "ok">): Response {
  return json<ApiError>({ ok: false, ...error }, status);
}

/** Typed placeholder for endpoints whose mainnet SDK logic lands in a later task. */
export function notWiredYet(endpoint: string, plannedTask: string, message: string): Response {
  return apiError(501, { code: "NOT_WIRED_YET", endpoint, plannedTask, message });
}

export function badRequest(message: string, zodError?: ZodError): Response {
  return apiError(400, {
    code: "BAD_REQUEST",
    message,
    issues: zodError?.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
  });
}

/** Reads a JSON body with a hard size cap. Returns `undefined` for an empty body. */
export async function readJsonBody(
  req: Request,
  maxBytes = 16 * 1024,
): Promise<{ ok: true; value: unknown } | { ok: false; response: Response }> {
  const text = await req.text();
  if (new TextEncoder().encode(text).byteLength > maxBytes) {
    return {
      ok: false,
      response: apiError(413, { code: "PAYLOAD_TOO_LARGE", message: `Body exceeds ${maxBytes} bytes` }),
    };
  }
  if (!text.trim()) return { ok: true, value: undefined };
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return { ok: false, response: badRequest("Body is not valid JSON") };
  }
}

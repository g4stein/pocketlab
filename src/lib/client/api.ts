"use client";

import type { ApiError } from "@/lib/bench-model";

export type ApiResult<T> = { ok: true; data: T; status: number } | { ok: false; error: ApiError; status: number };

/** fetch wrapper that always resolves to a typed result (never throws). */
export async function callApi<T>(path: string, init?: RequestInit): Promise<ApiResult<T>> {
  try {
    const res = await fetch(path, {
      ...init,
      headers: { "content-type": "application/json", ...(init?.headers ?? {}) },
      cache: "no-store",
    });
    const body = (await res.json().catch(() => null)) as (T & { ok?: boolean }) | ApiError | null;
    if (res.ok && body) return { ok: true, data: body as T, status: res.status };
    const error: ApiError =
      body && typeof body === "object" && "code" in body
        ? (body as ApiError)
        : { ok: false, code: "INTERNAL", message: `HTTP ${res.status}` };
    return { ok: false, error, status: res.status };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      error: { ok: false, code: "INTERNAL", message: err instanceof Error ? err.message : "Network error" },
    };
  }
}

export const postJson = <T>(path: string, body?: unknown) =>
  callApi<T>(path, { method: "POST", body: body === undefined ? undefined : JSON.stringify(body) });

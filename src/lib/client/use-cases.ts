"use client";

import { useCallback, useEffect, useState } from "react";

import type { BenchCase, CasesResponse } from "@/lib/bench-model";
import { callApi } from "@/lib/client/api";

export function useCases() {
  const [version, setVersion] = useState(0);
  const [state, setState] = useState<{ cases: BenchCase[]; loading: boolean; error: string | null; readAt: number | null }>({
    cases: [],
    loading: true,
    error: null,
    readAt: null,
  });

  useEffect(() => {
    let alive = true;
    callApi<CasesResponse>("/api/cases").then((r) => {
      if (!alive) return;
      const readAt = Date.now();
      setState(r.ok ? { cases: r.data.cases, loading: false, error: null, readAt } : { cases: [], loading: false, error: r.error.message, readAt });
    });
    return () => {
      alive = false;
    };
  }, [version]);

  return { ...state, refresh: useCallback(() => setVersion((v) => v + 1), []) };
}

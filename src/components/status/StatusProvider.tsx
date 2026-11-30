"use client";

import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";

import type { StatusResponse, SystemStatus } from "@/lib/bench-model";
import { callApi } from "@/lib/client/api";

interface StatusState {
  status: SystemStatus | null;
  error: string | null;
  loading: boolean;
  refresh: () => void;
}

const StatusContext = createContext<StatusState>({
  status: null,
  error: null,
  loading: true,
  refresh: () => {},
});

export function StatusProvider({ children }: { children: ReactNode }) {
  const [version, setVersion] = useState(0);
  const [state, setState] = useState<Omit<StatusState, "refresh">>({ status: null, error: null, loading: true });

  useEffect(() => {
    let alive = true;
    callApi<StatusResponse>("/api/system/status").then((r) => {
      if (!alive) return;
      setState(r.ok ? { status: r.data.status, error: null, loading: false } : { status: null, error: r.error.message, loading: false });
    });
    return () => {
      alive = false;
    };
  }, [version]);

  const refresh = useCallback(() => setVersion((v) => v + 1), []);

  return <StatusContext.Provider value={{ ...state, refresh }}>{children}</StatusContext.Provider>;
}

export const useSystemStatus = () => useContext(StatusContext);

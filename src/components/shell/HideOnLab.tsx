"use client";

import { usePathname } from "next/navigation";

/** /lab/* are test targets that stand in for someone else's app: no PocketLab chrome there. */
export function isLabPath(pathname: string | null) {
  return Boolean(pathname?.startsWith("/lab/"));
}

export function HideOnLab({ children }: { children: React.ReactNode }) {
  return isLabPath(usePathname()) ? null : <>{children}</>;
}

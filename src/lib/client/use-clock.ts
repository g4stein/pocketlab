"use client";

import { useSyncExternalStore } from "react";

/**
 * One shared 1 Hz wall clock for countdowns. Uses useSyncExternalStore so the
 * server render (and first hydration pass) sees 0 and never mismatches.
 */
let now = 0;
let epoch = 0;
let timer: ReturnType<typeof setInterval> | undefined;
const listeners = new Set<() => void>();

function subscribe(cb: () => void) {
  listeners.add(cb);
  if (!timer) {
    now = Date.now();
    if (!epoch) epoch = now;
    timer = setInterval(() => {
      now = Date.now();
      listeners.forEach((l) => l());
    }, 1000);
  }
  return () => {
    listeners.delete(cb);
    if (!listeners.size && timer) {
      clearInterval(timer);
      timer = undefined;
    }
  };
}

/** Milliseconds since epoch, or 0 before the client clock starts. */
export function useNow(): number {
  return useSyncExternalStore(subscribe, () => now, () => 0);
}

/** When this browser tab first started the clock (used to anchor simulated session expiry). */
export function useClockEpoch(): number {
  return useSyncExternalStore(subscribe, () => epoch, () => 0);
}

const noopSubscribe = () => () => {};

/** window.location.origin on the client, a placeholder on the server. */
export function useOrigin(): string {
  return useSyncExternalStore(
    noopSubscribe,
    () => window.location.origin,
    () => "https://your-pocketlab-host",
  );
}

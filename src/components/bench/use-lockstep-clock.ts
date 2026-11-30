"use client";

import { useCallback, useEffect, useReducer, useRef } from "react";

/**
 * Master clock for the dual-phone rig. Both viewports render from `t`; real
 * <video> elements follow it with drift correction (see PhoneViewport).
 */
interface ClockState {
  t: number;
  playing: boolean;
  rate: number;
}

type ClockAction =
  | { type: "tick"; dt: number; duration: number }
  | { type: "play"; duration: number }
  | { type: "pause" }
  | { type: "seek"; t: number; duration: number }
  | { type: "rate"; rate: number };

function reducer(s: ClockState, a: ClockAction): ClockState {
  switch (a.type) {
    case "tick": {
      const t = s.t + a.dt * s.rate;
      return t >= a.duration ? { ...s, t: a.duration, playing: false } : { ...s, t };
    }
    case "play":
      return { ...s, playing: true, t: s.t >= a.duration - 0.01 ? 0 : s.t };
    case "pause":
      return s.playing ? { ...s, playing: false } : s;
    case "seek":
      return { ...s, t: Math.min(Math.max(0, a.t), a.duration) };
    case "rate":
      return { ...s, rate: a.rate };
  }
}

export function useLockstepClock(rawDuration: number) {
  const duration = Math.max(0.1, rawDuration);
  const [state, dispatch] = useReducer(reducer, { t: 0, playing: false, rate: 1 });
  const lastTs = useRef<number | null>(null);

  useEffect(() => {
    if (!state.playing) return;
    let raf = 0;
    const loop = (ts: number) => {
      const prev = lastTs.current ?? ts;
      lastTs.current = ts;
      // Cap dt so a backgrounded tab does not jump to the end.
      dispatch({ type: "tick", dt: Math.min(0.1, (ts - prev) / 1000), duration });
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => {
      cancelAnimationFrame(raf);
      lastTs.current = null;
    };
  }, [state.playing, duration]);

  // Pause when the route is hidden by <Activity> or the component unmounts.
  useEffect(() => () => dispatch({ type: "pause" }), []);

  return {
    t: Math.min(state.t, duration),
    playing: state.playing,
    rate: state.rate,
    duration,
    play: useCallback(() => dispatch({ type: "play", duration }), [duration]),
    pause: useCallback(() => dispatch({ type: "pause" }), []),
    seek: useCallback((t: number) => dispatch({ type: "seek", t, duration }), [duration]),
    setRate: useCallback((rate: number) => dispatch({ type: "rate", rate }), []),
  };
}

export type LockstepClock = ReturnType<typeof useLockstepClock>;

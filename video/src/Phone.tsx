import { Easing, Img, interpolate, staticFile, useCurrentFrame } from "remotion";

import { C, mono } from "./theme";

/** Screenshot space: the captures are 1030 × 2098 px (Pixel 7 viewport at 2.5×). */
const SRC_W = 1030;
const SRC_H = 2098;
export const SCREEN_W = 430;
const K = SCREEN_W / SRC_W;
const SCREEN_H = Math.round(SRC_H * K);
const STATUS = 30;

export interface Mark {
  /** Absolute frame it appears. */
  at: number;
  x: number;
  y: number;
  w: number;
  h: number;
  tone?: "accent" | "fail";
  label?: string;
  until?: number;
}
export interface Tap {
  at: number;
  x: number;
  y: number;
}
export interface Screen {
  /** Absolute frame the screen slides in. */
  at: number;
  src: string;
  /** Slow push-in, [start, end] scale over the screen's life. */
  zoom?: [number, number];
  /** Zoom focus in screenshot px. */
  focus?: [number, number];
  marks?: Mark[];
  taps?: Tap[];
  /** Horizontal shake (the broken layout). */
  shakeAt?: number;
}

const ease = Easing.bezier(0.16, 1, 0.3, 1);

function ScreenLayer({ s, next, frame }: { s: Screen; next?: Screen; frame: number }) {
  const end = next?.at ?? s.at + 600;
  const life = interpolate(frame, [s.at, end], [0, 1], { extrapolateLeft: "clamp", extrapolateRight: "clamp" });
  const [z0, z1] = s.zoom ?? [1, 1.04];
  const zoom = z0 + (z1 - z0) * life;
  const [fx, fy] = s.focus ?? [SRC_W / 2, SRC_H * 0.4];
  const enter = interpolate(frame, [s.at, s.at + 14], [0, 1], { extrapolateLeft: "clamp", extrapolateRight: "clamp", easing: ease });
  const shake = s.shakeAt !== undefined ? Math.sin((frame - s.shakeAt) * 2.4) * interpolate(frame, [s.shakeAt, s.shakeAt + 4, s.shakeAt + 18], [0, 9, 0], { extrapolateLeft: "clamp", extrapolateRight: "clamp" }) : 0;
  return (
    <div
      style={{
        position: "absolute",
        inset: 0,
        opacity: enter,
        translate: `${(1 - enter) * 60 + shake}px 0`,
      }}
    >
      <div
        style={{
          position: "absolute",
          left: 0,
          top: 0,
          width: SRC_W,
          height: SRC_H,
          transformOrigin: "0 0",
          scale: `${K}`,
        }}
      >
        <div style={{ position: "absolute", inset: 0, transformOrigin: `${fx}px ${fy}px`, scale: `${zoom}` }}>
          <Img src={staticFile(`cap/${s.src}.png`)} style={{ width: SRC_W, height: SRC_H, display: "block" }} />
          {s.marks?.map((m, i) => (
            <MarkBox key={i} m={m} frame={frame} />
          ))}
          {s.taps?.map((t, i) => (
            <TapRipple key={i} t={t} frame={frame} />
          ))}
        </div>
      </div>
    </div>
  );
}

function MarkBox({ m, frame }: { m: Mark; frame: number }) {
  if (frame < m.at || (m.until !== undefined && frame > m.until + 10)) return null;
  const inP = interpolate(frame, [m.at, m.at + 12], [0, 1], { extrapolateRight: "clamp", easing: ease });
  const outP = m.until !== undefined ? interpolate(frame, [m.until, m.until + 10], [1, 0], { extrapolateLeft: "clamp", extrapolateRight: "clamp" }) : 1;
  const col = m.tone === "fail" ? C.fail : C.accent;
  const pulse = 0.5 + 0.5 * Math.sin((frame - m.at) / 7);
  return (
    <div
      style={{
        position: "absolute",
        left: m.x - 14,
        top: m.y - 14,
        width: m.w + 28,
        height: m.h + 28,
        borderRadius: 28,
        border: `6px solid ${col}`,
        boxShadow: `0 0 ${40 + pulse * 30}px ${col}88, inset 0 0 30px ${col}33`,
        opacity: inP * outP,
        scale: `${interpolate(inP, [0, 1], [1.12, 1])}`,
      }}
    >
      {m.label && (
        <div
          style={{
            position: "absolute",
            right: 10,
            top: -64,
            padding: "8px 18px",
            borderRadius: 999,
            background: col,
            color: C.bg,
            fontFamily: mono,
            fontWeight: 600,
            fontSize: 30,
            whiteSpace: "nowrap",
          }}
        >
          {m.label}
        </div>
      )}
    </div>
  );
}

function TapRipple({ t, frame }: { t: Tap; frame: number }) {
  const p = interpolate(frame, [t.at, t.at + 18], [0, 1], { extrapolateLeft: "clamp", extrapolateRight: "clamp", easing: Easing.out(Easing.cubic) });
  if (frame < t.at - 8 || p >= 1) return null;
  const pre = interpolate(frame, [t.at - 8, t.at], [0, 1], { extrapolateLeft: "clamp", extrapolateRight: "clamp" });
  return (
    <>
      <div
        style={{
          position: "absolute",
          left: t.x - 46,
          top: t.y - 46,
          width: 92,
          height: 92,
          borderRadius: "50%",
          background: "rgba(255,255,255,0.55)",
          border: "3px solid rgba(255,255,255,0.9)",
          opacity: frame < t.at ? pre : 1 - p,
          scale: `${frame < t.at ? 1.3 - 0.3 * pre : 1 - 0.2 * p}`,
        }}
      />
      <div
        style={{
          position: "absolute",
          left: t.x - 120,
          top: t.y - 120,
          width: 240,
          height: 240,
          borderRadius: "50%",
          border: "4px solid rgba(255,255,255,0.7)",
          opacity: frame < t.at ? 0 : 1 - p,
          scale: `${0.3 + p * 0.9}`,
        }}
      />
    </>
  );
}

/** A phone that stays on screen for the whole film; its screen content changes scene by scene. */
export function Phone({ screens, enterAt, frame: f }: { screens: Screen[]; enterAt: number; frame?: number }) {
  const cur = useCurrentFrame();
  const frame = f ?? cur;
  const enter = interpolate(frame, [enterAt, enterAt + 28], [0, 1], { extrapolateLeft: "clamp", extrapolateRight: "clamp", easing: ease });
  const tiltY = interpolate(enter, [0, 1], [-34, -11]) + Math.sin(frame / 70) * 2.2;
  const tiltX = 3 + Math.cos(frame / 90) * 1.2;
  const float = Math.sin(frame / 45) * 6;
  const active = screens.filter((s) => s.at <= frame);
  const visible = active.slice(-2);
  return (
    <div style={{ position: "absolute", left: 1150, top: 46, width: 560, height: 990, perspective: 2200 }}>
      {/* glow */}
      <div
        style={{
          position: "absolute",
          left: -120,
          top: 120,
          width: 800,
          height: 760,
          borderRadius: "50%",
          background: `radial-gradient(closest-side, ${C.accentDeep}40, transparent 70%)`,
          opacity: enter,
          filter: "blur(10px)",
        }}
      />
      <div
        style={{
          position: "absolute",
          left: 50,
          top: 0,
          width: SCREEN_W + 32,
          height: SCREEN_H + STATUS + 32,
          translate: `${(1 - enter) * 420}px ${float + (1 - enter) * 40}px`,
          rotate: `y ${tiltY}deg`,
          transformStyle: "preserve-3d",
          opacity: enter,
        }}
      >
        <div style={{ position: "absolute", inset: 0, rotate: `x ${tiltX}deg` }}>
          {/* body */}
          <div
            style={{
              position: "absolute",
              inset: 0,
              borderRadius: 64,
              background: "linear-gradient(145deg, #3b3833 0%, #161513 40%, #0b0a09 70%, #2b2925 100%)",
              boxShadow: "0 60px 120px rgba(0,0,0,0.65), 0 18px 40px rgba(0,0,0,0.5), inset 0 0 0 2px #4a463f",
            }}
          />
          {/* screen */}
          <div
            style={{
              position: "absolute",
              left: 16,
              top: 16,
              width: SCREEN_W,
              height: SCREEN_H + STATUS,
              borderRadius: 50,
              overflow: "hidden",
              background: C.bg,
            }}
          >
            <div style={{ position: "absolute", left: 0, top: STATUS, width: SCREEN_W, height: SCREEN_H, overflow: "hidden" }}>
              {visible.map((s) => {
                const idx = screens.indexOf(s);
                return <ScreenLayer key={s.at + s.src} s={s} next={screens[idx + 1]} frame={frame} />;
              })}
            </div>
            {/* status bar */}
            <div style={{ position: "absolute", left: 0, top: 0, width: SCREEN_W, height: STATUS + 4, background: C.bg, display: "flex", alignItems: "center", justifyContent: "space-between", padding: "4px 34px 0", fontFamily: mono, fontSize: 14, color: C.ink, boxSizing: "border-box" }}>
              <span>9:41</span>
              <span style={{ letterSpacing: 2 }}>5G ▮▮▮</span>
            </div>
            <div style={{ position: "absolute", left: SCREEN_W / 2 - 52, top: 9, width: 104, height: 26, borderRadius: 20, background: "#000" }} />
            {/* glass sheen */}
            <div
              style={{
                position: "absolute",
                inset: 0,
                background: "linear-gradient(115deg, rgba(255,255,255,0.10) 0%, rgba(255,255,255,0) 32%, rgba(255,255,255,0) 70%, rgba(255,255,255,0.05) 100%)",
                pointerEvents: "none",
              }}
            />
          </div>
        </div>
      </div>
    </div>
  );
}

/**
 * Tiny 30° isometric kit for PocketLab's original illustrations.
 * World axes: +x runs down-right, +y runs down-left, +z is up. One unit = `s` px.
 * Colours come only from the .il-* classes, which read the --illos-* roles.
 */
import type { CSSProperties } from "react";

export interface Iso {
  p: (x: number, y: number, z: number) => [number, number];
  pts: (list: [number, number, number][]) => string;
  s: number;
}

const COS30 = 0.8660254;

export function makeIso(ox: number, oy: number, s: number): Iso {
  const p = (x: number, y: number, z: number): [number, number] => [ox + (x - y) * COS30 * s, oy + (x + y) * 0.5 * s - z * s];
  const pts = (list: [number, number, number][]) =>
    list
      .map(([x, y, z]) => p(x, y, z))
      .map(([a, b]) => `${a.toFixed(1)},${b.toFixed(1)}`)
      .join(" ");
  return { p, pts, s };
}

/** Screen-space offset for moving `d` units along an axis (for CSS translate keyframes). */
export function axisOffset(iso: Iso, axis: "x" | "y" | "z", d: number): { dx: number; dy: number } {
  if (axis === "x") return { dx: COS30 * iso.s * d, dy: 0.5 * iso.s * d };
  if (axis === "y") return { dx: -COS30 * iso.s * d, dy: 0.5 * iso.s * d };
  return { dx: 0, dy: -iso.s * d };
}

export function Box({
  iso,
  x,
  y,
  z,
  w,
  d,
  h,
  top = "il-top",
  left = "il-left",
  right = "il-right",
  className,
  style,
}: {
  iso: Iso;
  x: number;
  y: number;
  z: number;
  w: number;
  d: number;
  h: number;
  top?: string;
  left?: string;
  right?: string;
  className?: string;
  style?: CSSProperties;
}) {
  const t = z + h;
  return (
    <g className={className} style={style}>
      <polygon className={`${left} il-face`} points={iso.pts([[x, y + d, t], [x + w, y + d, t], [x + w, y + d, z], [x, y + d, z]])} />
      <polygon className={`${right} il-face`} points={iso.pts([[x + w, y, t], [x + w, y + d, t], [x + w, y + d, z], [x + w, y, z]])} />
      <polygon className={`${top} il-face`} points={iso.pts([[x, y, t], [x + w, y, t], [x + w, y + d, t], [x, y + d, t]])} />
    </g>
  );
}

/** Rectangle on a vertical plane facing +y (the "left" face), spanning x0..x1, z0..z1 at depth y. */
export function FaceY({ iso, y, x0, x1, z0, z1, className = "il-screen il-face", style }: { iso: Iso; y: number; x0: number; x1: number; z0: number; z1: number; className?: string; style?: CSSProperties }) {
  return <polygon className={className} style={style} points={iso.pts([[x0, y, z1], [x1, y, z1], [x1, y, z0], [x0, y, z0]])} />;
}

/** Rectangle on a horizontal plane at height z, spanning x0..x1, y0..y1. */
export function FaceZ({ iso, z, x0, x1, y0, y1, className = "il-top il-face", style }: { iso: Iso; z: number; x0: number; x1: number; y0: number; y1: number; className?: string; style?: CSSProperties }) {
  return <polygon className={className} style={style} points={iso.pts([[x0, y0, z], [x1, y0, z], [x1, y1, z], [x0, y1, z]])} />;
}

/** Line through world points. */
export function Line({ iso, from, to, className = "il-line" }: { iso: Iso; from: [number, number, number]; to: [number, number, number]; className?: string }) {
  const [x1, y1] = iso.p(...from);
  const [x2, y2] = iso.p(...to);
  return <line className={className} x1={x1} y1={y1} x2={x2} y2={y2} />;
}

/** A flat coin (circle on the ground plane) with a little thickness. */
export function Coin({ iso, x, y, z, r = 1.1, className, style }: { iso: Iso; x: number; y: number; z: number; r?: number; className?: string; style?: CSSProperties }) {
  const [cx, cy] = iso.p(x, y, z);
  const rx = r * iso.s * 1.2247;
  const ry = r * iso.s * 0.7071;
  const th = iso.s * 0.35;
  return (
    <g className={className} style={style}>
      <path className="il-accent il-face" d={`M${cx - rx},${cy} v${th} a${rx},${ry} 0 0 0 ${rx * 2},0 v${-th} z`} />
      <ellipse className="il-accent-top il-face" cx={cx} cy={cy} rx={rx} ry={ry} />
      <ellipse className="il-line" cx={cx} cy={cy} rx={rx * 0.55} ry={ry * 0.55} />
    </g>
  );
}

/** Label with a leader line. Hidden under 440px by the .lab rule. */
/**
 * Callout: a leader from the target point to `at`, then an underline the width
 * of the text. The text sits on the side of the underline away from the leader
 * (below it when the target is above, above it when the target is below), so
 * the leader never crosses a letter. Hidden under 440px by the .lab rule.
 */
export function Lab({ at, to, children, anchor = "start" }: { at: [number, number]; to: [number, number]; children: string; anchor?: "start" | "end" }) {
  const dir = anchor === "start" ? 1 : -1;
  const width = children.length * 6.7 + 4;
  const end = at[0] + dir * width;
  const textBelow = to[1] < at[1];
  return (
    <g>
      <polyline className="lab lab-line" points={`${to[0]},${to[1]} ${at[0]},${at[1]} ${end},${at[1]}`} style={{ fill: "none" }} />
      <circle className="lab" cx={to[0]} cy={to[1]} r={2.5} />
      <text className="lab" x={at[0] + dir * 2} y={textBelow ? at[1] + 15 : at[1] - 6} textAnchor={anchor}>
        {children}
      </text>
    </g>
  );
}

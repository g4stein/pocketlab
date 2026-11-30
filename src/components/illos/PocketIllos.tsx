/**
 * Original PocketLab isometric illustrations (not derived from any Illos asset).
 * 30° isometric geometry from ./iso. Colour comes only from the .il-* classes,
 * which read --illos-ground / --illos-ink / --illos-accent / --illos-alert / --illos-dark,
 * so every piece adapts to light, dark and the dark band automatically.
 * Base (un-animated) styles are the still frame used for prefers-reduced-motion.
 */
import type { CSSProperties } from "react";

import { Box, Coin, FaceY, FaceZ, Lab, Line, makeIso, type Iso } from "./iso";

type ScreenVariant = "fail" | "pass" | "rec";

const v = (name: string, value: string) => ({ [name]: value }) as CSSProperties;
const delay = (s: number): CSSProperties => ({ animationDelay: `${s}s` });

/** Upright phone whose screen faces +y. `x,y` is the stand's back-left corner on the ground. */
function Phone({ iso, x, y, variant, id }: { iso: Iso; x: number; y: number; variant: ScreenVariant; id: string }) {
  const w = 4;
  const by = y + 0.7; // phone body front plane offset
  const z0 = 0.5;
  const sx0 = x + 0.35;
  const sx1 = x + w - 0.35;
  const sz0 = z0 + 0.55;
  const sz1 = z0 + 7.45;
  const fy = by + 0.7; // screen plane
  const H = sz1 - sz0;
  const R = (u0: number, u1: number, t0: number, t1: number, cls: string, style?: CSSProperties) => (
    <FaceY
      iso={iso}
      y={fy}
      x0={sx0 + u0 * (sx1 - sx0)}
      x1={sx0 + u1 * (sx1 - sx0)}
      z0={sz1 - t1 * H}
      z1={sz1 - t0 * H}
      className={cls}
      style={style}
    />
  );
  const kbDrop = `${(0.5 * H * iso.s).toFixed(0)}px`;
  const keys = (t0: number) =>
    [0, 1, 2].flatMap((r) =>
      [0, 1, 2, 3, 4].map((c) => (
        <g key={`${r}-${c}`}>{R(0.07 + c * 0.18, 0.07 + c * 0.18 + 0.14, t0 + 0.06 + r * 0.1, t0 + 0.06 + r * 0.1 + 0.07, "il-top")}</g>
      )),
    );

  return (
    <g>
      {/* shadow + stand */}
      <FaceZ iso={iso} z={0} x0={x - 0.4} x1={x + w + 0.6} y0={y - 0.2} y1={y + 2.6} className="il-shadow" />
      <Box iso={iso} x={x + 0.2} y={y} z={0} w={w - 0.4} d={2.2} h={0.5} />
      {/* body */}
      <Box iso={iso} x={x} y={by} z={z0} w={w} d={0.7} h={8} top="il-left" left="il-ink" right="il-right" />
      <defs>
        <clipPath id={id}>
          <polygon points={iso.pts([[sx0, fy, sz1], [sx1, fy, sz1], [sx1, fy, sz0], [sx0, fy, sz0]])} />
        </clipPath>
      </defs>
      {R(0, 1, 0, 1, "il-screen")}
      <g clipPath={`url(#${id})`}>
        {R(0, 1, 0, 0.08, "il-soft")}
        {[0.14, 0.26, 0.38].map((t) => (
          <g key={t}>{R(0.08, 0.92, t, t + 0.08, "il-top il-face")}</g>
        ))}
        {variant === "fail" && (
          <>
            {R(0.08, 0.92, 0.86, 0.95, "il-ink")}
            <g className="a a-kb" style={v("--kb-drop", kbDrop)}>
              {R(0, 1, 0.56, 1, "il-left")}
              {keys(0.56)}
            </g>
            <g className="a a-pop" style={delay(0.4)}>
              {R(0.04, 0.96, 0.84, 0.97, "il-alert-line")}
            </g>
          </>
        )}
        {variant === "pass" && (
          <>
            <g className="a a-kb" style={v("--kb-drop", kbDrop)}>
              {R(0, 1, 0.6, 1, "il-left")}
              {keys(0.6)}
              {R(0.08, 0.92, 0.5, 0.57, "il-accent")}
            </g>
          </>
        )}
        {variant === "rec" && (
          <>
            {R(0.08, 0.92, 0.55, 0.85, "il-soft")}
            {R(0.08, 0.92, 0.88, 0.95, "il-ink")}
          </>
        )}
      </g>
      {R(0, 1, 0, 1, "il-line")}
    </g>
  );
}

/** Badge drawn in screen space (always faces the viewer). */
function Badge({ at, tone, text, className, style }: { at: [number, number]; tone: "alert" | "accent"; text: string; className?: string; style?: CSSProperties }) {
  const w = text.length * 6.4 + 16;
  return (
    <g className={className} style={style}>
      <rect x={at[0] - w / 2} y={at[1] - 10} width={w} height={20} rx={10} className={tone === "alert" ? "il-alert" : "il-accent"} />
      <text x={at[0]} y={at[1] + 3.6} textAnchor="middle" style={{ font: "600 10px/1 var(--font-mono)", letterSpacing: "0.06em", fill: "var(--illos-ground)" }}>
        {text}
      </text>
    </g>
  );
}

function CheckBadge({ at, className, style }: { at: [number, number]; className?: string; style?: CSSProperties }) {
  return (
    <g className={className} style={style}>
      <circle cx={at[0]} cy={at[1]} r={13} className="il-accent" />
      <path d={`M${at[0] - 5.5},${at[1]} l4,4 l7.5,-8`} style={{ stroke: "var(--illos-ground)", strokeWidth: 2.4, fill: "none", strokeLinecap: "round", strokeLinejoin: "round" }} />
    </g>
  );
}

/** Buyer agent: a compute block with an accent strip and a blinking LED. */
function Agent({ iso, x, y }: { iso: Iso; x: number; y: number }) {
  const [lx, ly] = iso.p(x + 0.8, y + 3, 1.4);
  return (
    <g>
      <FaceZ iso={iso} z={0} x0={x - 0.3} x1={x + 3.5} y0={y - 0.3} y1={y + 3.6} className="il-shadow" />
      <Box iso={iso} x={x} y={y} z={0} w={3} d={3} h={2.4} />
      <FaceZ iso={iso} z={2.4} x0={x + 0.4} x1={x + 2.6} y0={y + 0.45} y1={y + 0.95} className="il-accent" />
      <Box iso={iso} x={x + 0.9} y={y + 0.9} z={2.4} w={1.2} d={1.2} h={0.5} />
      <circle cx={lx} cy={ly} r={2.6} className="il-accent a a-blink" />
    </g>
  );
}

/** Receipt printer with a tape that feeds upward. */
function Printer({ iso, x, y }: { iso: Iso; x: number; y: number }) {
  const ty = y + 1.2;
  return (
    <g>
      <FaceZ iso={iso} z={0} x0={x - 0.3} x1={x + 3.4} y0={y - 0.3} y1={y + 2.9} className="il-shadow" />
      <Box iso={iso} x={x} y={y} z={0} w={3} d={2.5} h={1.6} />
      <FaceZ iso={iso} z={1.6} x0={x + 0.5} x1={x + 2.5} y0={ty - 0.1} y1={ty + 0.1} className="il-ink" />
      <g className="a a-tape">
        <FaceY iso={iso} y={ty} x0={x + 0.6} x1={x + 2.4} z0={1.6} z1={5.8} className="il-screen il-face" />
        {[2.3, 2.9, 3.5, 4.1, 4.7, 5.2].map((z, i) => (
          <Line key={z} iso={iso} from={[x + 0.85, ty, z]} to={[x + (i % 2 ? 1.6 : 2.15), ty, z]} />
        ))}
      </g>
    </g>
  );
}

function Plate({ iso, w, d }: { iso: Iso; w: number; d: number }) {
  return (
    <g>
      <Box iso={iso} x={0} y={0} z={-0.8} w={w} d={d} h={0.8} />
      {Array.from({ length: Math.floor(w / 2) - 1 }, (_, i) => (
        <Line key={`gx${i}`} iso={iso} from={[2 + i * 2, 0.3, 0]} to={[2 + i * 2, d - 0.3, 0]} className="il-dash" />
      ))}
    </g>
  );
}

/* -------------------------------------------------------------------------- */
/* Hero: the dual-phone bench                                                  */
/* -------------------------------------------------------------------------- */
export function HeroBenchIllo() {
  // Plate is 24 x 14 units. Depth order (x + y) back to front: printer, phone A, agent, phone B.
  const iso = makeIso(300, 80, 14);
  const agent = { x: 1, y: 9.5 };
  const agentTop = iso.p(agent.x + 1.5, agent.y + 1.5, 2.6);
  const coinA = iso.p(9.4, 6.4, 0.6);
  const coinB = iso.p(17.4, 6.4, 0.6);
  const off = (to: [number, number]) => ({
    ...v("--c-x0", `${(agentTop[0] - to[0]).toFixed(0)}px`),
    ...v("--c-y0", `${(agentTop[1] - to[1]).toFixed(0)}px`),
  });
  const aTop = iso.p(8, 4.4, 8.6);
  const bTop = iso.p(16, 4.4, 8.6);
  return (
    <svg viewBox="0 0 640 380" aria-hidden>
      <Plate iso={iso} w={24} d={14} />
      <Line iso={iso} from={[agent.x + 3, agent.y + 1.5, 0]} to={[8, 6.4, 0]} className="il-dash" />
      <Line iso={iso} from={[agent.x + 3, agent.y + 2.4, 0]} to={[16, 6.6, 0]} className="il-dash" />
      <Line iso={iso} from={[19, 3, 0]} to={[20.5, 6.6, 0]} className="il-dash" />
      <Phone iso={iso} x={6} y={3} variant="fail" id="pl-hero-a" />
      <Printer iso={iso} x={19.5} y={6.6} />
      <Agent iso={iso} x={agent.x} y={agent.y} />
      <Phone iso={iso} x={14} y={3} variant="pass" id="pl-hero-b" />
      <Coin iso={iso} x={9.4} y={6.4} z={0.6} r={0.85} className="a a-coin" style={off(coinA)} />
      <Coin iso={iso} x={17.4} y={6.4} z={0.6} r={0.85} className="a a-coin" style={{ ...off(coinB), ...delay(3) }} />
      <Badge at={[aTop[0] - 4, aTop[1] - 20]} tone="alert" text="00:08.4" className="a a-pop" style={delay(0.6)} />
      <CheckBadge at={[bTop[0] - 2, bTop[1] - 20]} className="a a-check" />
      <Lab at={[140, 262]} to={iso.p(agent.x + 0.6, agent.y + 3, 1.2)} anchor="end">BUYER AGENT · X402</Lab>
      <Lab at={[60, 74]} to={iso.p(6.4, 4.4, 5)}>RUN #01 · BLOCKED</Lab>
      <Lab at={[620, 150]} to={iso.p(18, 4.4, 5)} anchor="end">RUN #02 · PASSED</Lab>
      <Lab at={[600, 318]} to={iso.p(21, 7.8, 3.6)} anchor="end">RECEIPT · ERC-8021</Lab>
    </svg>
  );
}

/* -------------------------------------------------------------------------- */
/* Guardrails: spend cap bars, allowlist block, guarded revoke switch          */
/* -------------------------------------------------------------------------- */
export function GuardrailIllo() {
  const iso = makeIso(150, 40, 14);
  const bars = [1.0, 1.6, 2.2, 2.8, 3.6];
  return (
    <svg viewBox="0 0 460 280" aria-hidden>
      <Plate iso={iso} w={20} d={10} />
      {/* spend cap gauge */}
      {bars.map((h, i) => (
        <Box
          key={i}
          iso={iso}
          x={1.5 + i * 1.6}
          y={2}
          z={0}
          w={1.1}
          d={1.1}
          h={h}
          top={i === bars.length - 1 ? "il-alert" : "il-accent-top"}
          className="a a-bar"
          style={delay(i * 0.25)}
        />
      ))}
      <Line iso={iso} from={[1.2, 1.6, 3.1]} to={[9.4, 1.6, 3.1]} className="il-alert-line" />
      {/* allowlist: two key cards */}
      <Box iso={iso} x={2} y={6} z={0} w={4} d={2.6} h={0.5} />
      <FaceZ iso={iso} z={0.5} x0={2.4} x1={3.4} y0={6.4} y1={7.2} className="il-accent" />
      <Box iso={iso} x={6.8} y={6} z={0} w={4} d={2.6} h={0.5} />
      <FaceZ iso={iso} z={0.5} x0={7.2} x1={8.2} y0={6.4} y1={7.2} className="il-accent" />
      {/* revoke switch housing */}
      <FaceZ iso={iso} z={0} x0={12.6} x1={18.6} y0={2.6} y1={8.6} className="il-shadow" />
      <Box iso={iso} x={13} y={3} z={0} w={5} d={5} h={1.4} />
      <Box iso={iso} x={14.6} y={4.6} z={1.4} w={1.8} d={1.8} h={0.9} top="il-alert" left="il-alert" right="il-alert" />
      <g className="a a-lid">
        <Box iso={iso} x={13.4} y={3.4} z={1.4} w={4.2} d={4.2} h={1.8} top="il-glass" left="il-glass" right="il-glass" />
      </g>
      <Lab at={[20, 30]} to={iso.p(9.5, 2.4, 3.6)}>SPEND CAP · PER DAY</Lab>
      <Lab at={[20, 252]} to={iso.p(4, 8.6, 0.5)}>ALLOWLIST · USD₮ · REACTOR</Lab>
      <Lab at={[440, 64]} to={iso.p(17.6, 3.4, 3.2)} anchor="end">GUARDED REVOKE</Lab>
    </svg>
  );
}

/* -------------------------------------------------------------------------- */
/* Role panels                                                                 */
/* -------------------------------------------------------------------------- */
export function BuyerIllo() {
  const iso = makeIso(150, 40, 14);
  const agentTop = iso.p(4.5, 4.5, 2.6);
  const coin = iso.p(13.6, 9.6, 0.6);
  return (
    <svg viewBox="0 0 460 280" aria-hidden>
      <Plate iso={iso} w={20} d={12} />
      <Line iso={iso} from={[4.5, 6.2, 0]} to={[11.5, 7.2, 0]} className="il-dash" />
      <Agent iso={iso} x={3} y={3} />
      <Phone iso={iso} x={11} y={6.5} variant="pass" id="pl-buyer" />
      <Coin
        iso={iso}
        x={13.6}
        y={9.6}
        z={0.6}
        className="a a-coin"
        style={{ ...v("--c-x0", `${(agentTop[0] - coin[0]).toFixed(0)}px`), ...v("--c-y0", `${(agentTop[1] - coin[1]).toFixed(0)}px`) }}
      />
      <Lab at={[20, 30]} to={iso.p(3.5, 3.2, 2.4)}>X402 · USD₮ · ONE TASK</Lab>
      <Lab at={[440, 260]} to={iso.p(14.5, 7.9, 2)} anchor="end">REAL ANDROID · 360×800</Lab>
    </svg>
  );
}

export function TesterIllo() {
  const iso = makeIso(150, 40, 14);
  const top = iso.p(8, 6.4, 8.8);
  const rec = iso.p(6.6, 6.4, 7.6);
  return (
    <svg viewBox="0 0 460 280" aria-hidden>
      <Plate iso={iso} w={20} d={12} />
      <Phone iso={iso} x={5} y={5} variant="rec" id="pl-tester" />
      <circle cx={rec[0]} cy={rec[1]} r={4} className="il-alert a a-rec" />
      <g className="a a-up">
        <path d={`M${top[0]},${top[1] - 6} l-9,10 h6 v12 h6 v-12 h6 z`} className="il-accent il-face" />
      </g>
      <Box iso={iso} x={13} y={6} z={0} w={3.2} d={3.2} h={0.6} />
      <Coin iso={iso} x={14.6} y={7.6} z={0.6} className="a a-pop" style={delay(1)} />
      <Lab at={[20, 30]} to={iso.p(5.5, 6.4, 8)}>SCREEN RECORDING</Lab>
      <Lab at={[440, 250]} to={iso.p(15.6, 7.6, 0.8)} anchor="end">PAYOUT · USD₮ OR LOCAL</Lab>
    </svg>
  );
}

export function JudgeIllo() {
  const iso = makeIso(150, 40, 14);
  const check = iso.p(12, 5, 5.2);
  return (
    <svg viewBox="0 0 460 280" aria-hidden>
      <Plate iso={iso} w={20} d={12} />
      {/* ledger sheet */}
      <FaceZ iso={iso} z={0.05} x0={3} x1={15} y0={3} y1={9} className="il-screen il-face" />
      {[4, 5.2, 6.4, 7.6].map((y) => (
        <g key={y}>
          <Line iso={iso} from={[4, y, 0.06]} to={[11, y, 0.06]} />
          <FaceZ iso={iso} z={0.06} x0={12.4} x1={14} y0={y - 0.3} y1={y + 0.3} className={y === 4 ? "il-accent" : "il-soft"} />
        </g>
      ))}
      {/* scanner head */}
      <g className="a a-scan">
        <Box iso={iso} x={9} y={3.6} z={1.6} w={3.4} d={3.4} h={0.6} />
        <Line iso={iso} from={[10.7, 5.3, 1.6]} to={[10.7, 5.3, 0.1]} className="il-accent-line" />
        <Box iso={iso} x={10.2} y={4.8} z={2.2} w={1} d={1} h={1.6} />
      </g>
      <CheckBadge at={[check[0], check[1]]} className="a a-check" />
      <Lab at={[20, 30]} to={iso.p(3.4, 3.2, 0.1)}>CELOSCAN · ERC-8021 DECODE</Lab>
      <Lab at={[440, 255]} to={iso.p(14, 8.4, 0.1)} anchor="end">ONE-SCREEN AUDIT</Lab>
    </svg>
  );
}

import { memo } from "react";

import { timecode } from "@/lib/format";

/**
 * Scripted replay of a fictional Android checkout (CALIBRATION PREVIEW only).
 * Pure function of `t` (seconds), so both viewports stay frame-locked to one clock.
 *
 * "fail": the soft keyboard covers the fixed Place-order bar; the tap at 8.4 s lands on the keyboard.
 * "pass": after the fix the bar rides above the keyboard; the order completes at 6.1 s.
 */
export type ReplayVariant = "fail" | "pass";

const W = 360;
const H = 780;
const KB_H = 300;

interface Tap {
  t: number;
  x: number;
  y: number;
}
interface FieldScript {
  key: "name" | "address" | "phone";
  tapAt: number;
  typeStart: number;
  typeEnd: number;
  text: string;
}
interface Script {
  taps: Tap[];
  fields: FieldScript[];
  kbUp: number;
  kbDown: number | null;
  scroll: { at: number; to: number }[];
  jitter: [number, number] | null;
  ctaPressAt: number | null;
  successAt: number | null;
  failureAt: number | null;
}

const SCRIPTS: Record<ReplayVariant, Script> = {
  fail: {
    taps: [
      { t: 1.0, x: 190, y: 262 },
      { t: 3.0, x: 170, y: 334 },
      { t: 5.4, x: 200, y: 406 },
      { t: 8.4, x: 196, y: 738 },
      { t: 9.6, x: 150, y: 728 },
    ],
    fields: [
      { key: "name", tapAt: 1.0, typeStart: 1.25, typeEnd: 2.6, text: "Ama Owusu" },
      { key: "address", tapAt: 3.0, typeStart: 3.2, typeEnd: 5.1, text: "14 Ring Road, Osu" },
      { key: "phone", tapAt: 5.4, typeStart: 5.6, typeEnd: 7.2, text: "024 555 0199" },
    ],
    kbUp: 1.0,
    kbDown: null,
    scroll: [],
    jitter: [7.4, 8.25],
    ctaPressAt: null,
    successAt: null,
    failureAt: 8.4,
  },
  pass: {
    taps: [
      { t: 0.9, x: 190, y: 262 },
      { t: 2.4, x: 170, y: 334 },
      { t: 4.0, x: 200, y: 406 },
      { t: 5.6, x: 186, y: 440 },
    ],
    fields: [
      { key: "name", tapAt: 0.9, typeStart: 1.05, typeEnd: 2.1, text: "Ama Owusu" },
      { key: "address", tapAt: 2.4, typeStart: 2.55, typeEnd: 3.8, text: "14 Ring Road, Osu" },
      { key: "phone", tapAt: 4.0, typeStart: 4.25, typeEnd: 5.3, text: "024 555 0199" },
    ],
    kbUp: 0.9,
    kbDown: 5.8,
    scroll: [{ at: 4.0, to: 104 }],
    jitter: null,
    ctaPressAt: 5.6,
    successAt: 6.1,
    failureAt: null,
  },
};

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
const easeOut = (v: number) => 1 - (1 - v) ** 3;
const progress = (t: number, start: number, dur: number) => easeOut(clamp01((t - start) / dur));

function typed(f: FieldScript, t: number) {
  if (t < f.typeStart) return "";
  const n = Math.round(clamp01((t - f.typeStart) / (f.typeEnd - f.typeStart)) * f.text.length);
  return f.text.slice(0, n);
}

const FIELD_Y: Record<FieldScript["key"], { label: string; y: number }> = {
  name: { label: "Full name", y: 240 },
  address: { label: "Delivery address", y: 312 },
  phone: { label: "Phone number", y: 384 },
};

const KEY_ROWS = ["qwertyuiop", "asdfghjkl", "zxcvbnm"];

function Keyboard({ top, highlight }: { top: number; highlight: { x: number; y: number } | null }) {
  const keyW = 31;
  const gap = 4.5;
  return (
    <g transform={`translate(0 ${top})`}>
      <rect width={W} height={KB_H} fill="#D3D0C7" />
      <rect width={W} height={34} fill="#C9C6BC" />
      <text x={W / 2} y={22} textAnchor="middle" fontSize="12" fill="#55524B" fontFamily="var(--font-ibm-plex)">
        Ama · Amanda · Amara
      </text>
      {KEY_ROWS.map((row, ri) => {
        const rowW = row.length * keyW + (row.length - 1) * gap;
        const x0 = (W - rowW) / 2;
        return row.split("").map((k, ki) => (
          <g key={`${ri}-${k}`} transform={`translate(${x0 + ki * (keyW + gap)} ${44 + ri * 54})`}>
            <rect width={keyW} height={44} rx={5} fill="#FBFAF6" />
            <text x={keyW / 2} y={28} textAnchor="middle" fontSize="16" fill="#26241F" fontFamily="var(--font-ibm-plex)">
              {k}
            </text>
          </g>
        ));
      })}
      <rect x={8} y={206} width={44} height={44} rx={5} fill="#BDB9AE" />
      <rect x={308} y={206} width={44} height={44} rx={5} fill="#BDB9AE" />
      <rect x={60} y={206} width={240} height={44} rx={5} fill="#FBFAF6" />
      <rect x={8} y={256} width={60} height={36} rx={5} fill="#BDB9AE" />
      <rect x={292} y={256} width={60} height={36} rx={5} fill="#1E1D1A" />
      <text x={322} y={279} textAnchor="middle" fontSize="12" fill="#fff" fontFamily="var(--font-ibm-plex)">
        Next
      </text>
      {highlight && (
        <rect x={highlight.x - 22} y={highlight.y - top - 24} width={44} height={44} rx={6} fill="#8E8A80" opacity={0.55} />
      )}
    </g>
  );
}

function ReplayImpl({ variant, t, showAnnotations = true }: { variant: ReplayVariant; t: number; showAnnotations?: boolean }) {
  const s = SCRIPTS[variant];
  // The page is already loaded at frame 0 so a paused bench never shows a blank screen.
  const appear = 1;
  const kbIn = progress(t, s.kbUp, 0.32);
  const kbOut = s.kbDown !== null ? progress(t, s.kbDown, 0.28) : 0;
  const kb = kbIn * (1 - kbOut);
  const kbTop = H - KB_H * kb;
  const success = s.successAt !== null && t >= s.successAt;

  let scroll = 0;
  for (const sc of s.scroll) scroll = sc.to * progress(t, sc.at, 0.3) * (1 - kbOut);
  if (s.jitter && t >= s.jitter[0] && t <= s.jitter[1]) {
    const p = (t - s.jitter[0]) / (s.jitter[1] - s.jitter[0]);
    scroll += Math.sin(p * Math.PI * 2) * 30;
  }

  const focused = [...s.fields].reverse().find((f) => t >= f.tapAt && kb > 0.5);
  const caretOn = Math.floor(t * 2.4) % 2 === 0;

  // CTA bar: fixed to the layout viewport (fail) or to the visual viewport (pass: rides the keyboard).
  const barH = 76;
  const barTop = variant === "pass" ? kbTop - barH : H - barH;
  const pressed = s.ctaPressAt !== null && t >= s.ctaPressAt && t < s.ctaPressAt + 0.25;

  const activeTap = s.taps.find((tp) => t >= tp.t && t < tp.t + 0.45);
  const tapOnKeyboard = activeTap && kb > 0.9 && activeTap.y > kbTop ? activeTap : null;

  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="block h-full w-full" role="img" aria-label={`Scripted ${variant === "fail" ? "failing" : "passing"} checkout replay at ${timecode(t)}`}>
      <rect width={W} height={H} fill="#FFFFFF" />

      <g opacity={appear}>
        {success ? (
          <g>
            <circle cx={W / 2} cy={300} r={46} fill="none" stroke="#1E1D1A" strokeWidth={4} />
            <path d="M158 300 l16 16 l30 -34" fill="none" stroke="#1E1D1A" strokeWidth={5} strokeLinecap="square" />
            <text x={W / 2} y={392} textAnchor="middle" fontSize="22" fontWeight="600" fill="#1E1D1A" fontFamily="var(--font-ibm-plex)">
              Order placed
            </text>
            <text x={W / 2} y={420} textAnchor="middle" fontSize="13" fill="#6B675E" fontFamily="var(--font-jetbrains-mono)">
              MN-0412 · 7.50
            </text>
          </g>
        ) : (
          <g transform={`translate(0 ${-scroll})`}>
            {/* Order summary */}
            <rect x={16} y={88} width={328} height={120} rx={8} fill="#F5F4F0" />
            <text x={32} y={114} fontSize="13" fontWeight="600" fill="#1E1D1A" fontFamily="var(--font-ibm-plex)">
              Order summary
            </text>
            {[
              ["Field notebook × 1", "4.50"],
              ["Pencil set × 2", "3.00"],
            ].map(([a, b], i) => (
              <g key={a} fontFamily="var(--font-ibm-plex)" fontSize="13" fill="#4A4740">
                <text x={32} y={142 + i * 22}>{a}</text>
                <text x={328} y={142 + i * 22} textAnchor="end">{b}</text>
              </g>
            ))}
            <line x1={32} x2={328} y1={180} y2={180} stroke="#DDDAD2" />
            <text x={32} y={198} fontSize="13" fontWeight="600" fill="#1E1D1A" fontFamily="var(--font-ibm-plex)">Total</text>
            <text x={328} y={198} textAnchor="end" fontSize="13" fontWeight="600" fill="#1E1D1A" fontFamily="var(--font-ibm-plex)">7.50</text>

            {s.fields.map((f) => {
              const { label, y } = FIELD_Y[f.key];
              const isFocused = focused?.key === f.key;
              const value = typed(f, t);
              return (
                <g key={f.key}>
                  <text x={16} y={y - 6} fontSize="11" fill="#6B675E" fontFamily="var(--font-ibm-plex)">{label}</text>
                  <rect x={16} y={y} width={328} height={44} rx={6} fill="#fff" stroke={isFocused ? "#1E1D1A" : "#CFCBC2"} strokeWidth={isFocused ? 2 : 1} />
                  <text x={28} y={y + 28} fontSize="15" fill="#1E1D1A" fontFamily="var(--font-ibm-plex)">
                    {value}
                    {isFocused && caretOn ? "|" : ""}
                  </text>
                </g>
              );
            })}

            <text x={16} y={448} fontSize="11" fill="#6B675E" fontFamily="var(--font-ibm-plex)">Delivery window</text>
            {["Today", "Tomorrow", "Sat"].map((c, i) => (
              <g key={c}>
                <rect x={16 + i * 96} y={458} width={86} height={34} rx={17} fill={i === 0 ? "#1E1D1A" : "#F5F4F0"} />
                <text x={59 + i * 96} y={480} textAnchor="middle" fontSize="12" fill={i === 0 ? "#fff" : "#4A4740"} fontFamily="var(--font-ibm-plex)">{c}</text>
              </g>
            ))}
            <rect x={16} y={512} width={300} height={8} rx={4} fill="#EEECE6" />
            <rect x={16} y={528} width={240} height={8} rx={4} fill="#EEECE6" />
            <rect x={16} y={544} width={270} height={8} rx={4} fill="#EEECE6" />
          </g>
        )}

        {/* App header (fixed) */}
        <rect y={24} width={W} height={52} fill="#FFFFFF" />
        <line x1={0} x2={W} y1={76} y2={76} stroke="#ECEAE4" />
        <path d="M24 50 l8 -8 M24 50 l8 8" stroke="#1E1D1A" strokeWidth={2} />
        <text x={48} y={56} fontSize="17" fontWeight="600" fill="#1E1D1A" fontFamily="var(--font-ibm-plex)">Checkout</text>
        <text x={344} y={55} textAnchor="end" fontSize="10" letterSpacing="1.5" fill="#6B675E" fontFamily="var(--font-jetbrains-mono)">MERCADO NINE</text>

        {/* Place-order bar */}
        {!success && (
          <g transform={`translate(0 ${barTop})`}>
            <rect width={W} height={barH} fill="#FFFFFF" />
            <line x1={0} x2={W} y1={0} y2={0} stroke="#ECEAE4" />
            <rect x={16} y={12} width={328} height={52} rx={8} fill={pressed ? "#3A3833" : "#1E1D1A"} />
            <text x={W / 2} y={44} textAnchor="middle" fontSize="15" fontWeight="600" fill="#fff" fontFamily="var(--font-ibm-plex)">
              Place order · 7.50
            </text>
          </g>
        )}

        {kb > 0.01 && <Keyboard top={kbTop} highlight={tapOnKeyboard ? { x: tapOnKeyboard.x, y: tapOnKeyboard.y } : null} />}
      </g>

      {/* Status bar */}
      <rect width={W} height={24} fill="#FFFFFF" />
      <text x={18} y={17} fontSize="11" fill="#1E1D1A" fontFamily="var(--font-jetbrains-mono)">09:41</text>
      <rect x={316} y={8} width={24} height={10} rx={2} fill="none" stroke="#1E1D1A" />
      <rect x={318} y={10} width={14} height={6} fill="#1E1D1A" />
      <text x={300} y={17} textAnchor="end" fontSize="10" fill="#1E1D1A" fontFamily="var(--font-jetbrains-mono)">3G</text>

      {activeTap && (
        <circle
          cx={activeTap.x}
          cy={activeTap.y}
          r={10 + 14 * clamp01((t - activeTap.t) / 0.45)}
          fill="#181715"
          opacity={0.28 * (1 - clamp01((t - activeTap.t) / 0.45))}
        />
      )}

      {showAnnotations && s.failureAt !== null && t >= s.failureAt && (
        <g>
          <rect x={14} y={H - barH + 10} width={332} height={56} fill="rgb(212 65 47 / 0.10)" stroke="#D4412F" strokeWidth={2.5} strokeDasharray="7 5" />
          <line x1={180} x2={180} y1={H - barH + 10} y2={kbTop - 30} stroke="#D4412F" strokeWidth={2} />
          <rect x={70} y={kbTop - 58} width={220} height={28} fill="#D4412F" />
          <text x={180} y={kbTop - 39} textAnchor="middle" fontSize="11" fontWeight="700" letterSpacing="1" fill="#fff" fontFamily="var(--font-jetbrains-mono)">
            CTA OCCLUDED · {timecode(s.failureAt)}
          </text>
        </g>
      )}

      {showAnnotations && success && s.successAt !== null && (
        <g>
          <rect x={60} y={232} width={240} height={210} fill="none" stroke="#14907F" strokeWidth={2.5} strokeDasharray="7 5" />
          <rect x={90} y={460} width={180} height={28} fill="#14907F" />
          <text x={180} y={479} textAnchor="middle" fontSize="11" fontWeight="700" letterSpacing="1" fill="#fff" fontFamily="var(--font-jetbrains-mono)">
            PASS · {timecode(s.successAt)}
          </text>
        </g>
      )}
    </svg>
  );
}

export const CheckoutReplay = memo(ReplayImpl);

import { Audio } from "@remotion/media";
import type { ReactNode } from "react";
import { AbsoluteFill, Easing, getInputProps, interpolate, Sequence, staticFile, useCurrentFrame, useVideoConfig } from "remotion";

import { Icon } from "./Icon";
import { Phone, type Screen } from "./Phone";
import { C, display, mono, sans } from "./theme";
import { abs, at, scene, SCENES, TOTAL, VO_LEAD, words } from "./timeline";

const ease = Easing.bezier(0.16, 1, 0.3, 1);
const clamp = { extrapolateLeft: "clamp", extrapolateRight: "clamp" } as const;

/* -------------------------------------------------------------------------- */
/* What the phone shows, scene by scene (absolute frames)                      */
/* -------------------------------------------------------------------------- */
const S = (id: string) => scene(id).from;

const SCREENS: Screen[] = [
  // Cold open: the bug, on the team's own fixture shop (/lab/v1).
  { at: S("s1"), src: "lab-1", zoom: [1.02, 1.08], focus: [515, 700] },
  {
    at: abs("s1", "phone"),
    src: "lab-2",
    zoom: [1.0, 1.05],
    focus: [1030, 1290],
    shakeAt: abs("s1", "gone"),
    marks: [{ at: abs("s1", "gone"), x: 760, y: 1236, w: 270, h: 110, tone: "fail", label: "Pay: off-screen" }],
  },
  // PocketLab.
  { at: S("s2"), src: "home", zoom: [1.0, 1.06], focus: [515, 600] },
  // Step 1: order.
  {
    at: S("s3"),
    src: "order-top",
    zoom: [1.0, 1.05],
    focus: [515, 1400],
    marks: [
      { at: abs("s3", "release"), x: 93, y: 1193, w: 844, h: 120, until: abs("s3", "task") + 10 },
      { at: abs("s3", "task"), x: 93, y: 1436, w: 844, h: 238, until: abs("s3", "pay") - 4 },
    ],
    taps: [{ at: abs("s3", "pay") + 6, x: 775, y: 2008 }],
  },
  {
    at: abs("s3", "x402") + 4,
    src: "order-pay",
    zoom: [1.04, 1.0],
    focus: [515, 1290],
    marks: [{ at: abs("s3", "x402") + 12, x: 89, y: 1246, w: 804, h: 113, label: "x402 · 0.009 USD₮" }],
  },
  // Step 2: Self gate.
  {
    at: S("s4"),
    src: "verify-gate",
    zoom: [1.06, 1.1],
    focus: [400, 400],
    marks: [
      { at: abs("s4", "verified"), x: 93, y: 160, w: 434, h: 106, label: "200 · human" },
      { at: abs("s4", "bot"), x: 93, y: 289, w: 406, h: 107, tone: "fail" },
      { at: abs("s4", "second"), x: 93, y: 418, w: 532, h: 109, tone: "fail" },
      { at: abs("s4", "refused", 15), x: 133, y: 598, w: 682, h: 125, tone: "fail" },
    ],
  },
  // Step 3: record and mark the second.
  {
    at: S("s5"),
    src: "tester-mark",
    zoom: [1.0, 1.08],
    focus: [515, 1300],
    marks: [
      { at: abs("s5", "record"), x: 372, y: 86, w: 286, h: 634, until: abs("s5", "mark") - 4 },
      { at: abs("s5", "second"), x: 120, y: 1541, w: 365, h: 110, tone: "fail", label: "the second it broke" },
    ],
    taps: [{ at: abs("s5", "mark"), x: 306, y: 1106 }],
  },
  // Step 4: unlock, accept, tester paid, tag on chain.
  {
    at: S("s6"),
    src: "order-mine",
    zoom: [1.0, 1.06],
    focus: [515, 1450],
    taps: [{ at: abs("s6", "unlock"), x: 515, y: 1422 }],
    marks: [
      { at: abs("s6", "accept"), x: 543, y: 1170, w: 394, h: 60 },
      { at: abs("s6", "pays"), x: 85, y: 1512, w: 840, h: 80, label: "0.009 USD₮ to the tester" },
    ],
  },
  {
    at: abs("s6", "tagged") - 4,
    src: "verify-tag",
    zoom: [1.06, 1.0],
    focus: [515, 1600],
    marks: [
      { at: abs("s6", "tagged") + 6, x: 93, y: 527, w: 452, h: 60 },
      { at: abs("s6", "chain"), x: 120, y: 1838, w: 640, h: 80, label: "altana,celo_66e4368ef8c6" },
    ],
  },
  // Limits the chain enforces.
  {
    at: S("s7"),
    src: "verify-guardrails",
    zoom: [1.02, 1.08],
    focus: [515, 900],
    marks: [
      { at: abs("s7", "cap"), x: 93, y: 160, w: 844, h: 200, until: abs("s7", "revoke") },
      { at: abs("s7", "revoke"), x: 93, y: 630, w: 844, h: 230, until: abs("s7", "over") - 4 },
      { at: abs("s7", "refused"), x: 93, y: 1058, w: 760, h: 250, tone: "fail", label: "no tx sent" },
    ],
  },
  // Proof.
  {
    at: S("s8"),
    src: "verify-verdict",
    zoom: [1.0, 1.08],
    focus: [515, 600],
    marks: [{ at: abs("s8", "proof"), x: 550, y: 297, w: 387, h: 60 }],
  },
];

/* -------------------------------------------------------------------------- */
/* Small building blocks                                                       */
/* -------------------------------------------------------------------------- */
function Rise({ at: a, children, dy = 40, style }: { at: number; children: ReactNode; dy?: number; style?: React.CSSProperties }) {
  const f = useCurrentFrame();
  const p = interpolate(f, [a, a + 18], [0, 1], { ...clamp, easing: ease });
  return <div style={{ opacity: p, translate: `0 ${(1 - p) * dy}px`, filter: `blur(${(1 - p) * 6}px)`, ...style }}>{children}</div>;
}

function Eyebrow({ n, text, at: a }: { n?: string; text: string; at: number }) {
  return (
    <Rise at={a} dy={20}>
      <div style={{ display: "flex", alignItems: "center", gap: 16, fontFamily: mono, fontSize: 24, letterSpacing: "0.18em", color: C.accent, textTransform: "uppercase" }}>
        {n && <span style={{ padding: "6px 14px", border: `1.5px solid ${C.accent}`, borderRadius: 999 }}>{n}</span>}
        <span>{text}</span>
      </div>
    </Rise>
  );
}

function Title({ children, at: a, size = 92 }: { children: ReactNode; at: number; size?: number }) {
  return (
    <Rise at={a + 4} dy={50}>
      <h1 style={{ margin: "26px 0 0", fontFamily: display, fontWeight: 800, fontSize: size, lineHeight: 0.98, letterSpacing: "-0.035em", color: C.ink }}>{children}</h1>
    </Rise>
  );
}

function Chip({ at: a, children, tone = "accent", icon }: { at: number; children: ReactNode; tone?: "accent" | "fail" | "plain"; icon?: string }) {
  const f = useCurrentFrame();
  const p = interpolate(f, [a, a + 14], [0, 1], { ...clamp, easing: Easing.bezier(0.34, 1.56, 0.64, 1) });
  const col = tone === "fail" ? C.fail : tone === "accent" ? C.accent : C.ink;
  return (
    <div
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: 14,
        padding: "16px 26px",
        borderRadius: 20,
        background: tone === "fail" ? C.failTint : tone === "accent" ? "#123a35" : C.card,
        border: `1.5px solid ${col}55`,
        color: col,
        fontFamily: sans,
        fontWeight: 600,
        fontSize: 32,
        opacity: p,
        scale: `${0.85 + 0.15 * p}`,
        transformOrigin: "left center",
      }}
    >
      {icon && <Icon name={icon} size={32} />}
      {children}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Left-side panels                                                            */
/* -------------------------------------------------------------------------- */
function Panel({ id, children }: { id: string; children: ReactNode }) {
  const f = useCurrentFrame();
  const { from, dur } = scene(id);
  if (f < from - 2 || f > from + dur + 2) return null;
  const out = interpolate(f, [from + dur - 10, from + dur], [1, 0], clamp);
  return <div style={{ position: "absolute", left: 150, top: 200, width: 900, opacity: out, translate: `${(1 - out) * -40}px 0` }}>{children}</div>;
}

function ColdOpen() {
  const f = useCurrentFrame();
  const g = abs("s1", "gone");
  const glitch = f >= g && f < g + 14 ? Math.sin(f * 3.1) * 8 : 0;
  return (
    <Panel id="s1">
      <Rise at={S("s1") + 6}>
        <div style={{ fontFamily: display, fontWeight: 800, fontSize: 104, letterSpacing: "-0.04em", lineHeight: 1, color: C.ink }}>Works on your laptop.</div>
      </Rise>
      <Rise at={abs("s1", "phone") - 6}>
        <div style={{ marginTop: 18, fontFamily: display, fontWeight: 800, fontSize: 104, letterSpacing: "-0.04em", lineHeight: 1, color: C.fail, translate: `${glitch}px 0`, textShadow: glitch ? `${-glitch}px 0 ${C.accent}88` : undefined }}>
          Breaks on their phone.
        </div>
      </Rise>
      <Rise at={g + 4} style={{ marginTop: 46 }}>
        <Chip at={g + 4} tone="fail" icon="x">
          The Pay button is off-screen
        </Chip>
      </Rise>
      <Rise at={S("s1") + 20} style={{ marginTop: 40 }}>
        <div style={{ fontFamily: mono, fontSize: 22, color: C.ink3, letterSpacing: "0.04em" }}>Demo shop · PocketLab&apos;s own test page /lab/v1</div>
      </Rise>
    </Panel>
  );
}

function Logo({ size }: { size: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 64 64">
      <rect x="6.5" y="6.5" width="51" height="51" rx="3" fill="none" stroke={C.ink} strokeWidth="3" />
      <path d="M6.5 20h4M6.5 44h4M53.5 20h4M53.5 44h4M20 6.5v4M44 6.5v4M20 53.5v4M44 53.5v4" stroke={C.ink} strokeWidth="2" />
      <circle cx="32" cy="32" r="12" fill="none" stroke={C.ink} strokeWidth="3" />
      <path d="M32 14v10M32 40v10M14 32h10M40 32h10" stroke={C.ink} strokeWidth="3" />
      <rect x="29" y="29" width="6" height="6" fill={C.accentDeep} />
    </svg>
  );
}

function Intro() {
  const f = useCurrentFrame();
  const s = S("s2");
  const spin = interpolate(f, [s, s + 26], [-90, 0], { ...clamp, easing: ease });
  return (
    <Panel id="s2">
      <Rise at={s}>
        <div style={{ display: "flex", alignItems: "center", gap: 28 }}>
          <div style={{ rotate: `${spin}deg` }}>
            <Logo size={120} />
          </div>
          <div style={{ fontFamily: display, fontWeight: 800, fontSize: 120, letterSpacing: "-0.045em", color: C.ink }}>PocketLab</div>
        </div>
      </Rise>
      <Rise at={s + 12} style={{ marginTop: 26 }}>
        <div style={{ fontFamily: sans, fontSize: 40, lineHeight: 1.3, color: C.ink2, maxWidth: 820 }}>A verified person tests your release on a real phone. An agent pays them on Celo.</div>
      </Rise>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 18, marginTop: 52 }}>
        <Chip at={abs("s2", "verified")} icon="check">
          Real, verified person
        </Chip>
        <Chip at={abs("s2", "phone")} tone="plain" icon="phone">
          Real phone
        </Chip>
        <Chip at={abs("s2", "celo")} tone="plain" icon="globe">
          Paid on Celo
        </Chip>
      </div>
    </Panel>
  );
}

function StepOrder() {
  const id = "s3";
  return (
    <Panel id={id}>
      <Eyebrow n="01" text="Order" at={S(id)} />
      <Title at={S(id)}>
        One link.
        <br />
        One task.
      </Title>
      <div style={{ display: "grid", gap: 18, marginTop: 46, justifyItems: "start" }}>
        <Chip at={abs(id, "pay")} icon="coin">
          0.009 USD₮ over x402
        </Chip>
        <Rise at={abs(id, "agent")} dy={30}>
          <div style={{ fontFamily: mono, fontSize: 26, lineHeight: 1.6, color: C.ink2, padding: "22px 28px", borderRadius: 20, background: "#0c0b0a", border: `1.5px solid ${C.line2}` }}>
            <span style={{ color: C.ink3 }}>agent:</span> POST /api/x402/orders
            <br />
            <span style={{ color: C.warn }}>402</span> pay the terms · <span style={{ color: C.accent }}>200</span> order open
          </div>
        </Rise>
      </div>
    </Panel>
  );
}

function Lane({ at: a, code, who, ok }: { at: number; code: string; who: string; ok: boolean }) {
  return (
    <Rise at={a} dy={24}>
      <div style={{ display: "flex", alignItems: "center", gap: 22, padding: "18px 26px", borderRadius: 20, background: ok ? "#123a35" : C.failTint, border: `1.5px solid ${(ok ? C.accent : C.fail) + "55"}`, width: 700 }}>
        <span style={{ fontFamily: mono, fontWeight: 600, fontSize: 34, color: ok ? C.accent : C.fail, width: 70 }}>{code}</span>
        <span style={{ fontFamily: sans, fontWeight: 500, fontSize: 32, color: C.ink, flex: 1 }}>{who}</span>
        <span style={{ display: "flex", alignItems: "center", gap: 10, fontFamily: mono, fontSize: 30, color: ok ? C.accent : C.fail }}>
          <Icon name={ok ? "check" : "x"} size={30} />
          {ok ? "served" : "refused"}
        </span>
      </div>
    </Rise>
  );
}

function StepSelf() {
  const id = "s4";
  return (
    <Panel id={id}>
      <Eyebrow n="02" text="Verify · Self Agent ID" at={S(id)} />
      <Title at={S(id)}>
        Only real,
        <br />
        unique people.
      </Title>
      <div style={{ display: "grid", gap: 16, marginTop: 46 }}>
        <Lane at={abs(id, "verified")} code="200" who="Verified human" ok />
        <Lane at={abs(id, "bot")} code="403" who="Bot, no Self proof" ok={false} />
        <Lane at={abs(id, "second")} code="429" who="Same person, 2nd account" ok={false} />
      </div>
    </Panel>
  );
}

function Timecode({ from, to, start, len }: { from: number; to: number; start: number; len: number }) {
  const f = useCurrentFrame();
  const t = interpolate(f, [start, start + len], [from, to], { ...clamp, easing: Easing.out(Easing.cubic) });
  const done = f >= start + len;
  const mm = String(Math.floor(t / 60)).padStart(2, "0");
  const ss = (t % 60).toFixed(1).padStart(4, "0");
  return (
    <div style={{ display: "inline-block", padding: "10px 26px", borderRadius: 18, background: done ? C.failTint : "#0c0b0a", color: done ? C.fail : C.ink, fontFamily: mono, fontWeight: 600, fontSize: 132, letterSpacing: "-0.02em", border: `1.5px solid ${done ? C.fail + "66" : C.line2}` }}>
      {mm}:{ss}
    </div>
  );
}

function StepRecord() {
  const id = "s5";
  const sec = abs(id, "second");
  return (
    <Panel id={id}>
      <Eyebrow n="03" text="Record" at={S(id)} />
      <Title at={S(id)}>
        Record it.
        <br />
        Mark the second.
      </Title>
      <Rise at={abs(id, "exact") - 6} style={{ marginTop: 50 }}>
        <Timecode from={0} to={5.2} start={abs(id, "exact") - 6} len={sec - abs(id, "exact") + 14} />
      </Rise>
      <Rise at={sec + 10} style={{ marginTop: 22 }}>
        <div style={{ fontFamily: sans, fontSize: 32, color: C.ink2 }}>&ldquo;Pay button is off-screen on the phone&rdquo;</div>
      </Rise>
    </Panel>
  );
}

function Stepper({ items }: { items: { at: number; text: string; detail: string }[] }) {
  const f = useCurrentFrame();
  return (
    <div style={{ display: "grid", gap: 0, marginTop: 46 }}>
      {items.map((it, i) => {
        const on = interpolate(f, [it.at, it.at + 12], [0, 1], { ...clamp, easing: ease });
        return (
          <div key={it.text} style={{ display: "flex", gap: 26, alignItems: "stretch" }}>
            <div style={{ display: "flex", flexDirection: "column", alignItems: "center", width: 54 }}>
              <div style={{ width: 54, height: 54, borderRadius: "50%", display: "grid", placeItems: "center", background: on > 0.5 ? C.accent : "transparent", border: `2px solid ${on > 0.5 ? C.accent : C.line2}`, color: C.bg, scale: `${0.9 + 0.1 * on}` }}>{on > 0.5 ? <Icon name="check" size={30} stroke={3} /> : null}</div>
              {i < items.length - 1 && <div style={{ width: 2, flex: 1, minHeight: 30, background: C.line2 }} />}
            </div>
            <div style={{ paddingBottom: 26, opacity: 0.35 + 0.65 * on }}>
              <div style={{ fontFamily: display, fontWeight: 700, fontSize: 46, color: C.ink, letterSpacing: "-0.02em" }}>{it.text}</div>
              <div style={{ fontFamily: mono, fontSize: 24, color: C.ink2, marginTop: 4 }}>{it.detail}</div>
            </div>
          </div>
        );
      })}
    </div>
  );
}

function StepPaid() {
  const id = "s6";
  return (
    <Panel id={id}>
      <Eyebrow n="04" text="Accept · Pay" at={S(id)} />
      <Title at={S(id)} size={84}>
        You accept.
        <br />
        The agent pays.
      </Title>
      <Stepper
        items={[
          { at: abs(id, "unlock"), text: "Unlock the recording", detail: "0.001 USD₮ · x402 · buyer only" },
          { at: abs(id, "accept"), text: "Accept the run", detail: "signed by the buyer's wallet" },
          { at: abs(id, "pays"), text: "Tester paid, automatically", detail: "0.009 USD₮ · tagged altana,celo_66e4…" },
        ]}
      />
    </Panel>
  );
}

function Guard({ at: a, icon, text, detail }: { at: number; icon: string; text: string; detail: string }) {
  return (
    <Rise at={a} dy={24}>
      <div style={{ display: "flex", alignItems: "center", gap: 24, padding: "18px 26px", borderRadius: 20, background: C.card, border: `1.5px solid ${C.line2}`, width: 720 }}>
        <span style={{ width: 56, height: 56, borderRadius: 16, display: "grid", placeItems: "center", background: "#123a35", color: C.accent }}>
          <Icon name={icon} size={30} />
        </span>
        <div>
          <div style={{ fontFamily: sans, fontWeight: 600, fontSize: 34, color: C.ink }}>{text}</div>
          <div style={{ fontFamily: mono, fontSize: 22, color: C.ink2, marginTop: 2 }}>{detail}</div>
        </div>
      </div>
    </Rise>
  );
}

function Stamp({ at: a }: { at: number }) {
  const f = useCurrentFrame();
  const p = interpolate(f, [a, a + 10], [0, 1], { ...clamp, easing: Easing.bezier(0.34, 1.56, 0.64, 1) });
  return (
    <div style={{ marginTop: 22, display: "inline-flex", alignItems: "center", gap: 18, padding: "12px 26px", borderRadius: 16, border: `3px solid ${C.fail}`, color: C.fail, fontFamily: mono, fontWeight: 600, fontSize: 32, letterSpacing: "0.04em", whiteSpace: "nowrap", opacity: p, scale: `${2 - p}`, rotate: `${-4 * p}deg`, background: C.failTint }}>
      <Icon name="ban" size={40} stroke={2.6} />
      OVER THE CAP · REFUSED · NO TX SENT
    </div>
  );
}

function StepLimits() {
  const id = "s7";
  return (
    <Panel id={id}>
      <Eyebrow n="05" text="Limits · Altana wallet" at={S(id)} />
      <Title at={S(id)} size={84}>
        Spending limits
        <br />
        the chain enforces.
      </Title>
      <div style={{ display: "grid", gap: 12, marginTop: 30 }}>
        <Guard at={abs(id, "cap")} icon="gauge" text="Daily cap" detail="5.00 USD₮ per day · per local token too" />
        <Guard at={abs(id, "allowlist")} icon="list" text="Contract allowlist" detail="payout tokens · Textile FX only" />
        <Guard at={abs(id, "revoke")} icon="power" text="One-tap revoke" detail="one transaction ends the session key" />
      </div>
      <Stamp at={abs(id, "refused")} />
    </Panel>
  );
}

function EndCard() {
  const id = "s8";
  const f = useCurrentFrame();
  const s = S(id);
  const endAt = abs(id, "pocketlab");
  const p = interpolate(f, [endAt - 6, endAt + 18], [0, 1], { ...clamp, easing: ease });
  return (
    <>
      <Panel id={id}>
        <Eyebrow text="Live on Celo mainnet" at={s} />
        <Title at={s} size={84}>
          Every step
          <br />
          has a transaction.
        </Title>
        <div style={{ display: "grid", gap: 14, marginTop: 40, justifyItems: "start" }}>
          <Chip at={abs(id, "proof")} icon="check">
            Evidence complete · /verify
          </Chip>
          <Rise at={abs(id, "proof") + 10}>
            <div style={{ fontFamily: mono, fontSize: 24, color: C.ink2, lineHeight: 1.7 }}>
              x402 · Self Agent ID · Altana · ERC-8004 #10203 · ERC-8021 tags
            </div>
          </Rise>
        </div>
      </Panel>
      {/* final lockup over everything */}
      <AbsoluteFill style={{ background: `rgba(18,17,15,${0.97 * p})`, display: "grid", placeItems: "center", opacity: p }}>
        <div style={{ display: "grid", justifyItems: "center", gap: 30, scale: `${0.94 + 0.06 * p}` }}>
          <div style={{ display: "flex", alignItems: "center", gap: 30 }}>
            <Logo size={140} />
            <div style={{ fontFamily: display, fontWeight: 800, fontSize: 150, letterSpacing: "-0.045em", color: C.ink }}>PocketLab</div>
          </div>
          <div style={{ fontFamily: sans, fontSize: 44, color: C.ink2 }}>Real phones. Real people. Paid by agents.</div>
          <div style={{ marginTop: 18, padding: "18px 34px", borderRadius: 999, border: `1.5px solid ${C.accent}88`, background: "#123a35", fontFamily: mono, fontSize: 34, color: C.accent }}>pocketlab-eight.vercel.app/verify</div>
        </div>
      </AbsoluteFill>
    </>
  );
}

/* -------------------------------------------------------------------------- */
/* Chrome: brand, progress, captions, backdrop                                 */
/* -------------------------------------------------------------------------- */
function Backdrop() {
  const f = useCurrentFrame();
  return (
    <AbsoluteFill style={{ background: C.bg }}>
      <AbsoluteFill style={{ background: `radial-gradient(1200px 800px at ${70 + Math.sin(f / 120) * 4}% ${45 + Math.cos(f / 140) * 4}%, #1c2a27 0%, transparent 60%)` }} />
      <AbsoluteFill style={{ background: "radial-gradient(900px 700px at 10% 100%, #221a14 0%, transparent 60%)" }} />
      {/* fine grid */}
      <AbsoluteFill style={{ backgroundImage: `linear-gradient(${C.line}55 1px, transparent 1px), linear-gradient(90deg, ${C.line}55 1px, transparent 1px)`, backgroundSize: "64px 64px", maskImage: "radial-gradient(ellipse at 70% 50%, black 10%, transparent 70%)", opacity: 0.5 }} />
      <AbsoluteFill style={{ boxShadow: "inset 0 0 260px rgba(0,0,0,0.75)" }} />
    </AbsoluteFill>
  );
}

const STEPS = [
  { id: "s3", label: "Order" },
  { id: "s4", label: "Verify" },
  { id: "s5", label: "Record" },
  { id: "s6", label: "Paid" },
  { id: "s7", label: "Limits" },
];

function TopBar() {
  const f = useCurrentFrame();
  const show = interpolate(f, [S("s3") - 10, S("s3") + 10, S("s8"), S("s8") + 12], [0, 1, 1, 0], clamp);
  const brand = interpolate(f, [S("s2") + 30, S("s2") + 50], [0, 1], clamp);
  return (
    <>
      <div style={{ position: "absolute", left: 150, top: 70, display: "flex", alignItems: "center", gap: 16, opacity: brand * (1 - interpolate(f, [abs("s8", "pocketlab") - 6, abs("s8", "pocketlab")], [0, 1], clamp)) }}>
        <Logo size={44} />
        <span style={{ fontFamily: display, fontWeight: 700, fontSize: 34, color: C.ink, letterSpacing: "-0.03em" }}>PocketLab</span>
      </div>
      <div style={{ position: "absolute", left: 430, top: 76, display: "flex", gap: 10, opacity: show }}>
        {STEPS.map((s, i) => {
          const sc = scene(s.id);
          const state = f >= sc.from + sc.dur ? "done" : f >= sc.from ? "on" : "off";
          return (
            <div key={s.id} style={{ display: "flex", alignItems: "center", gap: 8, padding: "7px 14px", borderRadius: 999, background: state === "on" ? "#123a35" : "transparent", border: `1.5px solid ${state === "off" ? C.line2 : C.accent + "77"}`, color: state === "off" ? C.ink3 : C.accent, fontFamily: mono, fontSize: 19 }}>
              {state === "done" ? <Icon name="check" size={18} stroke={3} /> : <span>{`0${i + 1}`}</span>}
              <span style={{ color: state === "off" ? C.ink3 : C.ink }}>{s.label}</span>
            </div>
          );
        })}
      </div>
    </>
  );
}

/** Karaoke captions: the current phrase, spoken words lit. */
function Captions() {
  const f = useCurrentFrame();
  if ((getInputProps() as { stills?: boolean }).stills) return null;
  const { fps } = useVideoConfig();
  const sc = SCENES.find((s) => f >= s.from && f < s.from + s.dur);
  if (!sc) return null;
  const t = (f - sc.from - VO_LEAD) / fps;
  const ws = words(sc.id);
  // Phrases end at . , ? …
  const phrases: { s: number; e: number; ws: typeof ws }[] = [];
  let cur: typeof ws = [];
  for (const w of ws) {
    cur.push(w);
    if (/[.,?!…]$/.test(w.w)) {
      phrases.push({ s: cur[0].s, e: w.e, ws: cur });
      cur = [];
    }
  }
  if (cur.length) phrases.push({ s: cur[0].s, e: cur[cur.length - 1].e, ws: cur });
  const ph = phrases.find((p, i) => t < (phrases[i + 1]?.s ?? Infinity) && t >= p.s - 0.15);
  if (!ph || t > ph.e + 0.6) return null;
  const k = interpolate(t, [ph.s - 0.15, ph.s], [0, 1], clamp);
  return (
    <div style={{ position: "absolute", left: 150, top: 972, width: 940, opacity: k }}>
      <div style={{ display: "inline-flex", flexWrap: "wrap", gap: "4px 12px", padding: "14px 22px", borderRadius: 16, background: "rgba(10,9,8,0.72)", border: `1px solid ${C.line}` }}>
        {ph.ws.map((w, i) => (
          <span key={i} style={{ fontFamily: sans, fontWeight: 500, fontSize: 30, color: t >= w.s ? C.ink : C.ink3 }}>
            {w.w}
          </span>
        ))}
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Sound                                                                       */
/* -------------------------------------------------------------------------- */
const SFX: { at: number; name: string; vol?: number }[] = [
  { at: abs("s1", "phone") - 4, name: "type", vol: 0.35 },
  { at: abs("s1", "gone"), name: "glitch", vol: 0.55 },
  { at: S("s2") - 6, name: "whoosh", vol: 0.5 },
  { at: S("s2") + 2, name: "hit", vol: 0.45 },
  { at: abs("s2", "verified"), name: "tap", vol: 0.35 },
  { at: abs("s2", "phone"), name: "tap", vol: 0.35 },
  { at: abs("s2", "celo"), name: "tap", vol: 0.35 },
  { at: S("s3") - 6, name: "whoosh", vol: 0.4 },
  { at: abs("s3", "pay") + 6, name: "tap", vol: 0.6 },
  { at: abs("s3", "x402") + 12, name: "coin", vol: 0.45 },
  { at: S("s4") - 6, name: "whoosh", vol: 0.4 },
  { at: abs("s4", "verified"), name: "mark", vol: 0.4 },
  { at: abs("s4", "bot"), name: "deny", vol: 0.5 },
  { at: abs("s4", "second"), name: "deny", vol: 0.5 },
  { at: S("s5") - 6, name: "whoosh", vol: 0.4 },
  { at: abs("s5", "mark"), name: "tap", vol: 0.55 },
  { at: abs("s5", "exact") - 6, name: "tick", vol: 0.4 },
  { at: abs("s5", "second") + 8, name: "mark", vol: 0.6 },
  { at: S("s6") - 6, name: "whoosh", vol: 0.4 },
  { at: abs("s6", "unlock"), name: "tap", vol: 0.55 },
  { at: abs("s6", "accept"), name: "mark", vol: 0.4 },
  { at: abs("s6", "pays"), name: "coin", vol: 0.6 },
  { at: abs("s6", "chain"), name: "mark", vol: 0.4 },
  { at: S("s7") - 6, name: "whoosh", vol: 0.4 },
  { at: abs("s7", "cap"), name: "tap", vol: 0.35 },
  { at: abs("s7", "allowlist"), name: "tap", vol: 0.35 },
  { at: abs("s7", "revoke"), name: "tap", vol: 0.35 },
  { at: abs("s7", "refused"), name: "deny", vol: 0.65 },
  { at: S("s8") - 6, name: "whoosh", vol: 0.4 },
  { at: abs("s8", "proof"), name: "mark", vol: 0.45 },
  { at: abs("s8", "pocketlab") - 4, name: "hit", vol: 0.6 },
];

function Sound() {
  const { fps } = useVideoConfig();
  const voiceFrames = SCENES.map((s) => [s.from + VO_LEAD, s.from + VO_LEAD + Math.round(words(s.id).at(-1)!.e * fps)] as const);
  const music = (f: number) => {
    const talking = voiceFrames.some(([a, b]) => f >= a - 6 && f <= b + 6);
    const base = talking ? 0.16 : 0.34;
    const fadeIn = interpolate(f, [0, 20], [0, 1], clamp);
    const fadeOut = interpolate(f, [TOTAL - 45, TOTAL], [1, 0], clamp);
    return base * fadeIn * fadeOut;
  };
  return (
    <>
      <Audio src={staticFile("music/score.mp3")} volume={music} />
      {SCENES.map((s) => (
        <Sequence key={s.id} from={s.from + VO_LEAD} durationInFrames={s.dur - VO_LEAD} name={`VO ${s.id}`}>
          <Audio src={staticFile(`vo/${s.id}.mp3`)} volume={1} />
        </Sequence>
      ))}
      {SFX.map((x, i) => (
        <Sequence key={i} from={Math.max(0, x.at)} durationInFrames={3 * fps} name={`SFX ${x.name}`}>
          <Audio src={staticFile(`sfx/${x.name}.mp3`)} volume={x.vol ?? 0.5} />
        </Sequence>
      ))}
    </>
  );
}

export const Demo = () => {
  return (
    <AbsoluteFill style={{ background: C.bg, overflow: "hidden" }}>
      <Backdrop />
      <Phone screens={SCREENS} enterAt={0} />
      <ColdOpen />
      <Intro />
      <StepOrder />
      <StepSelf />
      <StepRecord />
      <StepPaid />
      <StepLimits />
      <EndCard />
      <TopBar />
      <Captions />
      <Sound />
    </AbsoluteFill>
  );
};

// Keep `at` import used for word lookups in this file's helpers.
void at;

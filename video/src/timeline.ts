import s1 from "./vo/s1.json";
import s2 from "./vo/s2.json";
import s3 from "./vo/s3.json";
import s4 from "./vo/s4.json";
import s5 from "./vo/s5.json";
import s6 from "./vo/s6.json";
import s7 from "./vo/s7.json";
import s8 from "./vo/s8.json";

export const FPS = 30;
/** Voice starts this many frames into each scene. */
export const VO_LEAD = 12;

type Vo = { dur: number; words: { w: string; s: number; e: number }[] };
const VO: Record<string, Vo> = { s1, s2, s3, s4, s5, s6, s7, s8 };

/** Scene lengths in seconds (voice + breathing room). Total ≈ 78.6 s. */
const LENGTHS: [string, number][] = [
  ["s1", 7.2],
  ["s2", 8.6],
  ["s3", 11.0],
  ["s4", 10.0],
  ["s5", 7.8],
  ["s6", 10.4],
  ["s7", 13.6],
  ["s8", 10.0],
];

export const SCENES = (() => {
  let from = 0;
  return LENGTHS.map(([id, sec]) => {
    const dur = Math.round(sec * FPS);
    const s = { id, from, dur };
    from += dur;
    return s;
  });
})();
export const TOTAL = SCENES.reduce((n, s) => n + s.dur, 0);
export const scene = (id: string) => SCENES.find((s) => s.id === id)!;

/** Scene-relative frame where the narrator starts saying the first word that contains `needle` (from `after`). */
export function at(id: string, needle: string, after = 0): number {
  const ws = VO[id].words;
  const i = ws.findIndex((w, k) => k >= after && w.w.toLowerCase().replace(/[^a-z0-9₮]/g, "").includes(needle.toLowerCase()));
  if (i < 0) throw new Error(`"${needle}" not in ${id}`);
  return VO_LEAD + Math.round(ws[i].s * FPS);
}
/** Absolute frame of a word. */
export const abs = (id: string, needle: string, after = 0) => scene(id).from + at(id, needle, after);
export const words = (id: string) => VO[id].words;

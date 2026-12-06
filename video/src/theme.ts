import { loadFont as loadArchivo } from "@remotion/google-fonts/Archivo";
import { loadFont as loadGeist } from "@remotion/google-fonts/Geist";
import { loadFont as loadGeistMono } from "@remotion/google-fonts/GeistMono";

/** PocketLab's dark "Slate" palette (src/app/globals.css, dark theme). */
export const C = {
  bg: "#12110f",
  bg2: "#1a1816",
  card: "#1d1b18",
  line: "#2a2724",
  line2: "#3b3732",
  ink: "#efebe5",
  ink2: "#aba398",
  ink3: "#7d756c",
  cream: "#f7f5f0",
  accent: "#5fd3c0",
  accentDeep: "#1daf9c",
  fail: "#ff7d6e",
  failTint: "#3a1d19",
  warn: "#f08a4b",
};

export const display = loadArchivo("normal", { weights: ["600", "700", "800"], subsets: ["latin"] }).fontFamily;
export const sans = loadGeist("normal", { weights: ["400", "500", "600"], subsets: ["latin"] }).fontFamily;
export const mono = loadGeistMono("normal", { weights: ["400", "500", "600"], subsets: ["latin"] }).fontFamily;

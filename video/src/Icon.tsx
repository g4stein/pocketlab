import type { CSSProperties } from "react";

/** Line icons drawn as SVG (the display fonts have no check, cross or symbol glyphs). */
const PATHS: Record<string, string> = {
  check: "M5 12.5l4.5 4.5L19 7.5",
  x: "M6 6l12 12M18 6L6 18",
  ban: "M12 3a9 9 0 100 18 9 9 0 000-18zM5.6 5.6l12.8 12.8",
  phone: "M8 2.5h8a1.5 1.5 0 011.5 1.5v16a1.5 1.5 0 01-1.5 1.5H8A1.5 1.5 0 016.5 20V4A1.5 1.5 0 018 2.5zM11 18.5h2",
  coin: "M12 3a9 9 0 100 18 9 9 0 000-18zM9 8.5h6M12 8.5v8",
  globe: "M12 3a9 9 0 100 18 9 9 0 000-18zM3 12h18M12 3c2.5 3 2.5 15 0 18M12 3c-2.5 3-2.5 15 0 18",
  gauge: "M4 16a8 8 0 1116 0M12 16l4-5M8 20h8",
  list: "M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01",
  power: "M12 3v8M7.5 6.2a7 7 0 109 0",
};

export function Icon({ name, size = 28, color = "currentColor", stroke = 2.4, style }: { name: keyof typeof PATHS | string; size?: number; color?: string; stroke?: number; style?: CSSProperties }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={stroke} strokeLinecap="round" strokeLinejoin="round" style={{ flex: "none", ...style }}>
      <path d={PATHS[name]} />
    </svg>
  );
}

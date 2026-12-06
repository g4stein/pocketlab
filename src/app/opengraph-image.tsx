import { ImageResponse } from "next/og";

/** Link preview for X, LinkedIn, Telegram and Loops. Rendered once at build time. */
export const alt = "PocketLab: a Self-verified person tests your release on a real phone, paid on Celo";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

export default function OpengraphImage() {
  return new ImageResponse(
    (
      <div style={{ width: "100%", height: "100%", display: "flex", flexDirection: "column", justifyContent: "space-between", padding: "72px 80px", background: "#f7f5f0", color: "#12110f", fontFamily: "sans-serif" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 18, fontSize: 34, fontWeight: 700 }}>
          <div style={{ width: 44, height: 44, borderRadius: 10, background: "#12110f" }} />
          PocketLab
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: 24 }}>
          <div style={{ fontSize: 72, fontWeight: 700, lineHeight: 1.05, letterSpacing: -1.5 }}>A real person tests your release on a real phone</div>
          <div style={{ fontSize: 32, color: "#4a4741", lineHeight: 1.3 }}>Pay over x402 on Celo. A Self-verified tester records one task and marks the second it breaks. The agent pays them under an Altana spend cap.</div>
        </div>
        <div style={{ display: "flex", gap: 28, fontSize: 26, color: "#4a4741" }}>
          <span>x402</span>
          <span>Self Agent ID</span>
          <span>Altana</span>
          <span>Celo mainnet</span>
        </div>
      </div>
    ),
    size,
  );
}

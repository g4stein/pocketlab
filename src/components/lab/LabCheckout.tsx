"use client";

import { useState } from "react";

import { LAB_CHANGE, type LabBuild } from "@/lib/lab-builds";

/**
 * Fictional shop checkout used as a PocketLab test target. No payment happens:
 * "Pay" only shows a confirmation. The v1 bug is deliberate and mobile-only.
 */
export function LabCheckout({ build, commit }: { build: LabBuild; commit: string }) {
  const [qty, setQty] = useState(0);
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [done, setDone] = useState(false);
  const total = (qty * 4.5).toFixed(2);
  const ready = qty > 0 && name.trim().length > 0 && phone.replace(/\D/g, "").length >= 7;

  return (
    // overflow-x: clip, like many real checkouts: what spills off the side cannot be scrolled to.
    <div style={{ fontFamily: "system-ui, sans-serif", color: "#1d1b18", background: "#fbf8f2", minHeight: "100dvh", padding: "16px", overflowX: "clip" }}>
      <p style={{ fontSize: 12, letterSpacing: 0.5, color: "#6b655c", margin: 0 }}>Test fixture · version {build} · fictional shop, no real payment</p>
      {/* The commit is the PocketLab deployment serving this page, shared by v1 and v2: it does not identify the fixture version. */}
      <p style={{ fontSize: 11, color: "#8a8378", margin: "2px 0 0", overflowWrap: "anywhere" }}>served by PocketLab deployment {commit}</p>
      <h1 style={{ fontSize: 26, margin: "12px 0 4px" }}>Kettle &amp; Crumb</h1>
      <p style={{ margin: "0 0 16px", color: "#6b655c" }}>Small-batch tea boxes</p>

      {done ? (
        <div role="status" style={{ border: "2px solid #1f7a5a", borderRadius: 12, padding: 16, background: "#eaf6f0" }}>
          <p style={{ fontSize: 20, margin: 0, fontWeight: 600 }}>Order confirmed</p>
          <p style={{ margin: "6px 0 0" }}>
            {qty} × Masala Chai box for {name}. Total ${total}.
          </p>
        </div>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (ready) setDone(true);
          }}
          // minmax(0,1fr): the 520 px v1 row must not widen the column, so only that row overflows.
          style={{ display: "grid", gridTemplateColumns: "minmax(0,1fr)", gap: 14 }}
        >
          <div style={{ border: "1px solid #ddd6ca", borderRadius: 12, padding: 14, background: "#fff" }}>
            <p style={{ margin: 0, fontWeight: 600 }}>Masala Chai box</p>
            <p style={{ margin: "4px 0 10px", color: "#6b655c", fontSize: 14 }}>12 sachets · $4.50</p>
            <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
              <button type="button" onClick={() => setQty((q) => Math.max(0, q - 1))} aria-label="Remove one" style={qtyBtn}>
                −
              </button>
              <span aria-live="polite" style={{ minWidth: 24, textAlign: "center", fontSize: 18 }}>
                {qty}
              </span>
              <button type="button" onClick={() => setQty((q) => q + 1)} aria-label="Add one" style={qtyBtn}>
                +
              </button>
            </div>
          </div>

          <label style={{ display: "grid", gap: 6 }}>
            <span style={{ fontSize: 14 }}>Name</span>
            <input value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" style={field} />
          </label>
          <label style={{ display: "grid", gap: 6 }}>
            <span style={{ fontSize: 14 }}>Phone</span>
            <input value={phone} onChange={(e) => setPhone(e.target.value)} type="tel" inputMode="tel" autoComplete="tel" style={field} />
          </label>

          {/* v1 bug: this row cannot be narrower than 520 px, so on a phone Pay is pushed off-screen and clipped. */}
          <div
            data-expected-overflow={build === "v1" ? "v1-pay-row" : undefined}
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 12,
              flexWrap: build === "v2" ? "wrap" : "nowrap",
              minWidth: build === "v1" ? 520 : undefined,
              borderTop: "1px solid #ddd6ca",
              paddingTop: 14,
            }}
          >
            <span style={{ fontSize: 18, whiteSpace: "nowrap" }}>
              Total <strong>${total}</strong> · free delivery over $20
            </span>
            <button
              type="submit"
              disabled={!ready}
              style={{
                padding: "14px 28px",
                borderRadius: 999,
                border: 0,
                fontSize: 17,
                fontWeight: 600,
                color: "#fff",
                background: ready ? "#1d1b18" : "#a39d93",
                flexShrink: 0,
                width: build === "v2" ? "100%" : undefined,
              }}
            >
              Pay
            </button>
          </div>
        </form>
      )}

      {build === "v2" && <p style={{ marginTop: 24, fontSize: 12, color: "#6b655c" }}>Changed in v2: {LAB_CHANGE}</p>}
    </div>
  );
}

const field = { padding: "12px", borderRadius: 10, border: "1px solid #cfc7b9", fontSize: 16, background: "#fff", minWidth: 0, width: "100%", boxSizing: "border-box" } as const;
const qtyBtn = { width: 40, height: 40, borderRadius: 999, border: "1px solid #cfc7b9", background: "#fff", fontSize: 20 } as const;

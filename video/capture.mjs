import { chromium, devices } from "playwright";
const B = "https://pocketlab-eight.vercel.app";
const BUYER = "0x610cEDff3B69074F135282D22F78D4D80BBE0C12";
const b = await chromium.launch();
const phone = { ...devices["Pixel 7"], deviceScaleFactor: 2.5, colorScheme: "dark" };
const out = (n) => `public/cap/${n}.png`;
async function page(opts = {}) {
  const ctx = await b.newContext({ ...phone, ...opts });
  return ctx.newPage();
}
const settle = (p, ms = 1800) => p.waitForTimeout(ms);
const hideChrome = (p) => p.addStyleTag({ content: "nextjs-portal{display:none!important}" });

// 1. Home hero (after the timeline replay finishes)
{ const p = await page(); await p.goto(B + "/", { waitUntil: "networkidle" }); await hideChrome(p); await settle(p, 3500);
  await p.screenshot({ path: out("home") }); await p.screenshot({ path: out("home-full"), fullPage: true }); await p.context().close(); }

// 2. Order: filled form, then pay section with a read-only wallet (the real buyer's public address; it never signs)
const wallet = `(() => {
  const addr = "${BUYER}";
  const rpc = (method, params) => fetch("https://forno.celo.org", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) }).then((r) => r.json()).then((j) => j.result);
  window.ethereum = { isMetaMask: true, on() {}, removeListener() {},
    async request({ method, params }) {
      if (method === "eth_accounts" || method === "eth_requestAccounts") return [addr];
      if (method === "eth_chainId") return "0xa4ec";
      if (method === "net_version") return "42220";
      if (/^eth_sign|personal_sign|wallet_/.test(method)) throw Object.assign(new Error("read-only capture wallet"), { code: 4001 });
      return rpc(method, params ?? []);
    } };
})();`;
{ const p = await page(); await p.addInitScript(wallet); await p.goto(B + "/order", { waitUntil: "networkidle" }); await hideChrome(p); await settle(p);
  await p.fill("#order-url", "https://pocketlab-eight.vercel.app/lab/v1");
  await p.fill("#order-task", "Add one Masala Chai box, enter a name and a phone number, then tap Pay.");
  await p.fill("#order-team", "Kettle & Crumb");
  await settle(p, 1500);
  await p.screenshot({ path: out("order-full"), fullPage: true });
  await p.screenshot({ path: out("order-top") });
  const pay = await p.$("#pay"); if (pay) { await pay.scrollIntoViewIfNeeded(); await settle(p, 800); await p.screenshot({ path: out("order-pay") }); }
  const mine = await p.$("#my-orders"); if (mine) { await mine.scrollIntoViewIfNeeded(); await settle(p, 1200); await p.screenshot({ path: out("order-mine") }); await mine.screenshot({ path: out("order-mine-el") }); }
  await p.context().close(); }

// 3. Tester: Self ID step, then the practice workspace with a real recording and a marked second
{ const p = await page(); await p.goto(B + "/tester", { waitUntil: "networkidle" }); await hideChrome(p); await settle(p);
  await p.screenshot({ path: out("tester-top") }); await p.screenshot({ path: out("tester-full"), fullPage: true });
  const practice = await p.$("button:has-text('Practice with a sample job')"); if (practice) { await practice.click(); await settle(p, 1200); }
  const file = await p.$("input[type=file]");
  if (file) { await file.setInputFiles("public/rec/lab-v1.webm"); await settle(p, 3000); }
  const sec = await p.$("input[aria-label='Failure timestamp in seconds']"); if (sec) { await sec.fill("5.2"); }
  const broke = await p.$("input[placeholder^='e.g. The pay button']"); if (broke) await broke.fill("Pay button is off-screen on the phone");
  await settle(p, 1200);
  const rail = await p.$("text=Mark the second it broke"); if (rail) { await rail.scrollIntoViewIfNeeded(); await p.mouse.wheel(0, -120); await settle(p, 900); await p.screenshot({ path: out("tester-mark") }); }
  await p.screenshot({ path: out("tester-work-full"), fullPage: true });
  await p.context().close(); }

// 4. Lab v1 fixture: the bug itself, step by step
{ const p = await page(); await p.goto(B + "/lab/v1", { waitUntil: "networkidle" }); await settle(p, 1000);
  await p.screenshot({ path: out("lab-1") });
  await p.click("button:has-text('+')").catch(() => {}); await settle(p, 500);
  const ins = await p.$$("input"); if (ins[0]) await ins[0].fill("Asha"); if (ins[1]) await ins[1].fill("9876543210");
  await settle(p, 500); await p.screenshot({ path: out("lab-2") });
  await p.mouse.wheel(0, 900); await settle(p, 800); await p.screenshot({ path: out("lab-3") });
  await p.context().close(); }

// 5. Verify: verdict, ledger, limits, gate, tag decoder
{ const p = await page(); await p.goto(B + "/verify", { waitUntil: "networkidle" }); await hideChrome(p); await settle(p, 2500);
  await p.screenshot({ path: out("verify-full"), fullPage: true });
  for (const id of ["verdict", "ledger", "guardrails", "gate", "j3"]) {
    const el = await p.$("#" + id); if (!el) continue; await el.scrollIntoViewIfNeeded(); await settle(p, 900); await p.screenshot({ path: out("verify-" + id) });
  }
  const tag = await p.$("#tag-hash");
  if (tag) { await tag.scrollIntoViewIfNeeded(); await tag.fill("0x10d320402bb3c59b55892a7f8611915cf8f406ab58656ba33f8df5d6a39964cc"); await tag.press("Enter"); await settle(p, 4000); await p.screenshot({ path: out("verify-tag") }); }
  await p.context().close(); }
await b.close();
console.log("done");

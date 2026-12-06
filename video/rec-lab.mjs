// A real phone-sized screen recording of the team-owned /lab/v1 fixture (Pay row overflows on phones).
import { chromium, devices } from "playwright";
import fs from "node:fs";
const b = await chromium.launch();
const ctx = await b.newContext({ ...devices["Pixel 7"], recordVideo: { dir: "public/rec/raw", size: { width: 412, height: 915 } } });
const p = await ctx.newPage();
await p.goto("https://pocketlab-eight.vercel.app/lab/v1", { waitUntil: "networkidle" });
await p.waitForTimeout(1200);
const txt = await p.evaluate(() => document.body.innerText.slice(0, 600));
console.log(txt);
const inputs = await p.$$("input");
console.log("inputs", inputs.length);
// Add one box, type a name and phone, then try to reach Pay.
const add = await p.$("button:has-text('Add')"); if (add) { await add.tap(); await p.waitForTimeout(700); }
if (inputs[0]) { await inputs[0].tap(); await p.keyboard.type("Asha", { delay: 120 }); }
if (inputs[1]) { await inputs[1].tap(); await p.keyboard.type("9876543210", { delay: 90 }); }
await p.waitForTimeout(600);
await p.mouse.wheel(0, 500); await p.waitForTimeout(900);
await p.mouse.wheel(0, 400); await p.waitForTimeout(1500);
await p.close(); await ctx.close(); await b.close();
const f = fs.readdirSync("public/rec/raw").find((x) => x.endsWith(".webm"));
fs.renameSync(`public/rec/raw/${f}`, "public/rec/lab-v1.webm");
console.log("saved", fs.statSync("public/rec/lab-v1.webm").size);

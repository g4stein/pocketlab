/**
 * Tester agent: submits a real screen recording for a PocketLab job, signed
 * with a Self Agent ID key.
 *
 *   npm run tester:submit -- --job case_… --clip ./run.mp4 --duration 9.6 \
 *        --verdict fail --at 8.4 --label "CTA hidden by keyboard" \
 *        --device "Pixel 7 · Android 15 · Chrome 131" [--platform android] \
 *        --payout 0x… [--currency USDT|cNGN|wBRL|wARS|wMXN|wCOP|IDRX] \
 *        [--agent A|B] [--url https://your-host] [--blob] [--notes "…"]
 *
 * Transport: multipart for clips ≤ 4 MB (or any size against localhost);
 * otherwise (or with --blob) a Vercel Blob client upload: a Self-signed token
 * request, a direct PUT to Blob, then a signed JSON manifest. Keys come from
 * SELF_TESTER_A_KEY / SELF_TESTER_B_KEY in .env.local. No transaction is sent.
 */
import { argValue, envOrNull, hasFlag, requireEnv, run } from "./_env";

import { createHash, randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";

import { SelfAgent } from "@selfxyz/agent-sdk";
import { put } from "@vercel/blob/client";

import { CONTRACTS } from "@/lib/celo-config";
import { CLIP_EXT, MAX_CLIP_BYTES, MAX_MULTIPART_BYTES_ON_VERCEL, sniffClipType } from "@/lib/video";

const PAYOUTS = ["USDT", "cNGN", "wBRL", "wARS", "wMXN", "wCOP", "IDRX"];

async function show(res: Response) {
  const text = await res.text();
  console.log(`HTTP ${res.status}\n${text.length > 1500 ? `${text.slice(0, 1500)}…` : text}`);
  if (!res.ok) process.exitCode = 1;
  return text;
}

run(async () => {
  const base = (argValue("url") ?? envOrNull("POCKETLAB_URL") ?? "http://localhost:3000").replace(/\/+$/, "");
  const jobId = argValue("job");
  const clipPath = argValue("clip");
  const duration = Number(argValue("duration"));
  const verdict = argValue("verdict") ?? "fail";
  const payout = argValue("payout");
  const currency = argValue("currency") ?? "USDT";
  if (!jobId || !clipPath || !Number.isFinite(duration) || duration <= 0 || !payout) {
    throw new Error("Required: --job <caseId> --clip <file> --duration <sec> --payout <0x…> (see the header of this script)");
  }
  if (!PAYOUTS.includes(currency)) throw new Error(`--currency must be one of ${PAYOUTS.join(", ")}`);
  if (!["pass", "fail", "blocked"].includes(verdict)) throw new Error("--verdict must be pass, fail or blocked");

  const bytes = new Uint8Array(await readFile(clipPath));
  if (bytes.byteLength > MAX_CLIP_BYTES) throw new Error("Clip is over 25 MB");
  const mime = sniffClipType(bytes.subarray(0, 64));
  if (!mime) throw new Error(`${path.basename(clipPath)} is not an MP4 or WebM file (magic bytes)`);

  const keyName = (argValue("agent") ?? "A").toUpperCase() === "B" ? "SELF_TESTER_B_KEY" : "SELF_TESTER_A_KEY";
  const agent = new SelfAgent({ privateKey: requireEnv(keyName), network: "mainnet", registryAddress: CONTRACTS.selfAgentRegistry, rpcUrl: envOrNull("CELO_RPC_URL") ?? undefined });

  const atRaw = argValue("at");
  const label = argValue("label");
  const deviceText = argValue("device") ?? "Android phone";
  const manifest = {
    v: 1,
    jobId,
    verdict,
    ...(verdict !== "pass" ? { failure: { atSec: Number(atRaw ?? "0"), label: label ?? "Task blocked" } } : {}),
    durationSec: duration,
    device: deviceText,
    platform: argValue("platform") ?? "android",
    payoutAddress: payout,
    payoutToken: currency,
    mimeType: mime,
    clipBytes: bytes.byteLength,
    clipSha256: createHash("sha256").update(bytes).digest("hex"),
    ...(argValue("notes") ? { notes: argValue("notes")! } : {}),
  };

  const isLocal = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(base);
  const useBlob = hasFlag("blob") || (!isLocal && bytes.byteLength > MAX_MULTIPART_BYTES_ON_VERCEL);
  const submitUrl = `${base}/api/submissions`;

  console.log(`Agent   ${keyName} → ${agent.address}`);
  console.log(`Job     ${jobId} · ${mime} · ${(bytes.byteLength / 1024 / 1024).toFixed(2)} MB · sha256 ${manifest.clipSha256.slice(0, 16)}…`);
  console.log(`Route   ${useBlob ? "Vercel Blob client upload + signed JSON manifest" : "signed multipart"}\n`);

  if (!useBlob) {
    const manifestText = JSON.stringify(manifest);
    const headers = await agent.signRequest("POST", submitUrl, manifestText);
    const form = new FormData();
    form.set("manifest", manifestText);
    form.set("clip", new Blob([bytes], { type: mime }), `clip.${CLIP_EXT[mime]}`);
    await show(await fetch(submitUrl, { method: "POST", headers, body: form }));
    return;
  }

  // 1. Self-signed token request (the server's onBeforeGenerateToken runs the gate).
  const pathname = `clips/${jobId}/${randomBytes(8).toString("hex")}.${CLIP_EXT[mime]}`;
  const tokenUrl = `${base}/api/uploads/token`;
  const tokenBody = JSON.stringify({ type: "blob.generate-client-token", payload: { pathname, multipart: bytes.byteLength > 5 * 1024 * 1024, clientPayload: JSON.stringify({ jobId, clipSha256: manifest.clipSha256 }) } });
  const tokenRes = await agent.fetch(tokenUrl, { method: "POST", body: tokenBody, headers: { "content-type": "application/json" } });
  if (!tokenRes.ok) {
    console.log("Upload token refused:");
    await show(tokenRes);
    return;
  }
  const { clientToken, access } = (await tokenRes.json()) as { clientToken: string; access?: "public" | "private" };

  // 2. Upload straight to Vercel Blob ("private" when the server uses CLIP_BLOB_PRIVATE_TOKEN).
  const blob = await put(pathname, Buffer.from(bytes), { access: access === "private" ? "private" : "public", token: clientToken, contentType: mime, multipart: bytes.byteLength > 5 * 1024 * 1024 });
  console.log(`Blob    ${access === "private" ? "private" : "public"} · ${blob.pathname}`);

  // 3. Signed JSON manifest pointing at the blob.
  const manifestText = JSON.stringify({ ...manifest, clipUrl: blob.url });
  const headers = await agent.signRequest("POST", submitUrl, manifestText);
  await show(await fetch(submitUrl, { method: "POST", headers: { ...headers, "content-type": "application/json" }, body: manifestText }));
});

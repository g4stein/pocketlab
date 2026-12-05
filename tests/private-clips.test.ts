/**
 * Private clip storage: signed playback links, the streaming route, the
 * private Blob put, the buyer report and the config checks.
 * Every Blob call is an injected fake; no network.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { describe, it } from "node:test";

import type { PutCommandOptions } from "@vercel/blob";

import { listBenchCases } from "@/lib/server/bench";
import { CLIP_LINK_MAX_AHEAD_MS, clipPlaybackPath, isPrivateClip, signClipLink, verifyClipLink } from "@/lib/server/clip-links";
import { serveClip, type ClipPlaybackDeps } from "@/lib/server/clip-playback";
import { clipStorageMode, isOwnBlobClipUrl, saveClip, verifyRemoteClip, type PrivateClipReader } from "@/lib/server/clip-storage";
import { buildReport, privateClipNeedsSecret } from "@/lib/server/paid-flows";
import { clipPrivateTokenProblem, createAdapter, emptyDatabase, type Database, type Submission } from "@/lib/store";

import { NOW, seedSubmittedCase, unlockReceipt } from "./helpers/flow-fixtures";

const env = (e: Record<string, string>) => e as unknown as NodeJS.ProcessEnv;
const ORIGIN = "https://pocketlab.test";
const SECRET = "s".repeat(40);
const PRIVATE_TOKEN = "vercel_blob_rw_privstore_secretpart";
const PUBLIC_TOKEN = "vercel_blob_rw_pubstore_secretpart";
const PRIVATE_REF = "https://privstore.private.blob.vercel-storage.com/clips/case_1/clip-secret-abc123.mp4";
const PUBLIC_URL = "https://abc.public.blob.vercel-storage.com/clips/case_1/clip-secret.mp4";

/** 1000 bytes that sniff as MP4 (ftyp box, printable brand). */
const CLIP = (() => {
  const b = new Uint8Array(1000);
  for (let i = 0; i < b.length; i++) b[i] = i % 251;
  b.set([0, 0, 0, 0x18], 0);
  b.set([...Buffer.from("ftypisom")], 4);
  return b;
})();
const CLIP_SHA = createHash("sha256").update(CLIP).digest("hex");

function privateDb(): { db: Database; sub: Submission } {
  const db = emptyDatabase();
  const { sub } = seedSubmittedCase(db);
  Object.assign(sub, { clipUrl: PRIVATE_REF, clipStorage: "blob-private", clipBytes: CLIP.byteLength, clipMime: "video/mp4", clipSha256: CLIP_SHA });
  return { db, sub };
}

const streamOf = (bytes: Uint8Array, chunk = 64) =>
  new ReadableStream<Uint8Array>({
    start(c) {
      for (let i = 0; i < bytes.length; i += chunk) c.enqueue(bytes.slice(i, i + chunk));
      c.close();
    },
  });

/** Fake private store. `honourRange: false` mimics an upstream that ignores Range. */
function fakeReader(opts: { honourRange?: boolean } = {}): PrivateClipReader & { opened: (string | null)[] } {
  const opened: (string | null)[] = [];
  return {
    opened,
    async head(ref) {
      return ref === PRIVATE_REF ? { size: CLIP.byteLength, contentType: "video/mp4" } : null;
    },
    async open(ref, range) {
      if (ref !== PRIVATE_REF) return null;
      opened.push(range ? `${range.start}-${range.end}` : null);
      if (range && opts.honourRange !== false) return { stream: streamOf(CLIP.slice(range.start, range.end + 1)), partial: true };
      return { stream: streamOf(CLIP), partial: false };
    },
  };
}

function playbackDeps(over: Partial<ClipPlaybackDeps> = {}, reader: PrivateClipReader = fakeReader()): ClipPlaybackDeps {
  const { sub } = privateDb();
  return {
    env: env({ CLIP_URL_SECRET: SECRET, CLIP_BLOB_PRIVATE_TOKEN: PRIVATE_TOKEN }),
    nowMs: () => NOW,
    findSubmission: async (id) => (id === sub.id ? sub : null),
    reader: () => reader,
    ...over,
  };
}

const req = (path: string, headers: Record<string, string> = {}) => new Request(`${ORIGIN}${path}`, { headers });
const bytesOf = async (res: Response) => new Uint8Array(await res.arrayBuffer());

describe("signed playback links", () => {
  const link = (id = "sub_case_1", now = NOW) => clipPlaybackPath(id, SECRET, now).path;

  it("a fresh link streams the whole clip (200) with private, no-store headers", async () => {
    const res = await serveClip(req(link()), "sub_case_1", playbackDeps());
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("content-type"), "video/mp4");
    assert.equal(res.headers.get("accept-ranges"), "bytes");
    assert.equal(res.headers.get("cache-control"), "private, no-store");
    assert.equal(res.headers.get("x-content-type-options"), "nosniff");
    assert.equal(res.headers.get("content-disposition"), "inline");
    assert.equal(res.headers.get("content-length"), "1000");
    assert.deepEqual(await bytesOf(res), CLIP);
  });

  it("refuses a wrong signature, an expired link, a too-far-future link and another submission's link (403)", async () => {
    const good = new URL(`${ORIGIN}${link()}`);
    const exp = good.searchParams.get("exp")!;
    const wrongSig = `/api/clips/sub_case_1?exp=${exp}&sig=${"0".repeat(64)}`;
    const expired = clipPlaybackPath("sub_case_1", SECRET, NOW - 11 * 60_000).path;
    const farExp = NOW + CLIP_LINK_MAX_AHEAD_MS + 60_000;
    const tooFar = `/api/clips/sub_case_1?exp=${farExp}&sig=${signClipLink("sub_case_1", farExp, SECRET)}`;
    const otherSub = link("sub_other");
    const otherSecret = clipPlaybackPath("sub_case_1", "x".repeat(40), NOW).path;
    for (const [name, path] of Object.entries({ wrongSig, expired, tooFar, otherSub, otherSecret, noSig: `/api/clips/sub_case_1?exp=${exp}` })) {
      const res = await serveClip(req(path), "sub_case_1", playbackDeps());
      assert.equal(res.status, 403, name);
      assert.equal(res.headers.get("cache-control"), "no-store", name);
    }
  });

  it("verifyClipLink names the reason", () => {
    const exp = NOW + 60_000;
    assert.deepEqual(verifyClipLink("a", String(exp), signClipLink("a", exp, SECRET), SECRET, NOW), { ok: true, expMs: exp });
    assert.deepEqual(verifyClipLink("a", String(NOW), signClipLink("a", NOW, SECRET), SECRET, NOW), { ok: false, reason: "expired" });
    assert.deepEqual(verifyClipLink("b", String(exp), signClipLink("a", exp, SECRET), SECRET, NOW), { ok: false, reason: "bad_signature" });
    assert.deepEqual(verifyClipLink("a", "12", "zz", SECRET, NOW), { ok: false, reason: "malformed" });
  });

  it("fails closed (503 CONFIG_REQUIRED) without CLIP_URL_SECRET, or with one under 32 chars", async () => {
    for (const e of [{ CLIP_BLOB_PRIVATE_TOKEN: PRIVATE_TOKEN }, { CLIP_BLOB_PRIVATE_TOKEN: PRIVATE_TOKEN, CLIP_URL_SECRET: "short" }] as Record<string, string>[]) {
      const res = await serveClip(req(link()), "sub_case_1", playbackDeps({ env: env(e) }));
      assert.equal(res.status, 503);
      const body = (await res.json()) as { code: string; missing: string[] };
      assert.equal(body.code, "CONFIG_REQUIRED");
      assert.deepEqual(body.missing, ["CLIP_URL_SECRET"]);
    }
  });

  it("does not serve legacy public clips through the private route (404)", async () => {
    const db = emptyDatabase();
    const { sub } = seedSubmittedCase(db);
    const res = await serveClip(req(link()), "sub_case_1", playbackDeps({ findSubmission: async () => sub }));
    assert.equal(res.status, 404);
  });
});

describe("HTTP Range on private clips", () => {
  const path = () => clipPlaybackPath("sub_case_1", SECRET, NOW).path;

  for (const honourRange of [true, false]) {
    it(`bytes=0-99 → 206 with the right Content-Range (upstream ${honourRange ? "honours" : "ignores"} Range)`, async () => {
      const reader = fakeReader({ honourRange });
      const res = await serveClip(req(path(), { range: "bytes=0-99" }), "sub_case_1", playbackDeps({}, reader));
      assert.equal(res.status, 206);
      assert.equal(res.headers.get("content-range"), "bytes 0-99/1000");
      assert.equal(res.headers.get("content-length"), "100");
      assert.deepEqual(await bytesOf(res), CLIP.slice(0, 100));
      assert.deepEqual(reader.opened, ["0-99"]);
    });

    it(`a mid-file range is sliced exactly (upstream ${honourRange ? "honours" : "ignores"} Range)`, async () => {
      const res = await serveClip(req(path(), { range: "bytes=130-777" }), "sub_case_1", playbackDeps({}, fakeReader({ honourRange })));
      assert.equal(res.status, 206);
      assert.equal(res.headers.get("content-range"), "bytes 130-777/1000");
      assert.deepEqual(await bytesOf(res), CLIP.slice(130, 778));
    });
  }

  it("an unsatisfiable range → 416 with bytes */size", async () => {
    const reader = fakeReader();
    const res = await serveClip(req(path(), { range: "bytes=5000-" }), "sub_case_1", playbackDeps({}, reader));
    assert.equal(res.status, 416);
    assert.equal(res.headers.get("content-range"), "bytes */1000");
    assert.deepEqual(reader.opened, [], "nothing read from the store");
  });

  it("older private records without clipBytes take the size from the store", async () => {
    const { sub } = privateDb();
    delete sub.clipBytes;
    const res = await serveClip(req(path(), { range: "bytes=900-" }), "sub_case_1", playbackDeps({ findSubmission: async () => sub }));
    assert.equal(res.status, 206);
    assert.equal(res.headers.get("content-range"), "bytes 900-999/1000");
  });

  it("HEAD answers headers only", async () => {
    const reader = fakeReader();
    const res = await serveClip(req(path()), "sub_case_1", playbackDeps({}, reader), true);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("content-length"), "1000");
    assert.equal(res.body, null);
    assert.deepEqual(reader.opened, []);
  });
});

describe("saveClip", () => {
  function recordingPut() {
    const calls: { pathname: string; options: PutCommandOptions }[] = [];
    return {
      calls,
      put: async (pathname: string, _body: Buffer, options: PutCommandOptions) => {
        calls.push({ pathname, options });
        const host = options.access === "private" ? "privstore.private" : "pubstore.public";
        return { url: `https://${host}.blob.vercel-storage.com/${pathname}`, pathname };
      },
    };
  }

  it("with CLIP_BLOB_PRIVATE_TOKEN puts access: private into the private store and returns no public URL", async () => {
    const fake = recordingPut();
    const stored = await saveClip(CLIP, "video/mp4", "case_1", { env: env({ CLIP_BLOB_PRIVATE_TOKEN: PRIVATE_TOKEN, BLOB_READ_WRITE_TOKEN: PUBLIC_TOKEN }), put: fake.put });
    assert.equal(fake.calls.length, 1);
    assert.equal(fake.calls[0].options.access, "private");
    assert.equal(fake.calls[0].options.token, PRIVATE_TOKEN);
    assert.match(fake.calls[0].pathname, /^clips\/case_1\/[a-f0-9]{32}\.mp4$/);
    assert.equal(stored.storage, "blob-private");
    assert.ok(!stored.url.includes(".public."), "never a public blob URL");
    assert.equal(stored.sha256, CLIP_SHA);
  });

  it("without it keeps today's public store", async () => {
    const fake = recordingPut();
    const stored = await saveClip(CLIP, "video/mp4", "case_1", { env: env({ BLOB_READ_WRITE_TOKEN: PUBLIC_TOKEN }), put: fake.put });
    assert.equal(fake.calls[0].options.access, "public");
    assert.equal(fake.calls[0].options.token, PUBLIC_TOKEN);
    assert.equal(stored.storage, "blob");
  });

  it("client uploads are accepted only from the active store's host and access level", () => {
    const priv = env({ CLIP_BLOB_PRIVATE_TOKEN: PRIVATE_TOKEN, BLOB_READ_WRITE_TOKEN: PUBLIC_TOKEN });
    assert.equal(isOwnBlobClipUrl("https://privstore.private.blob.vercel-storage.com/clips/case_1/x.mp4", "case_1", priv), true);
    assert.equal(isOwnBlobClipUrl("https://pubstore.public.blob.vercel-storage.com/clips/case_1/x.mp4", "case_1", priv), false);
    assert.equal(isOwnBlobClipUrl("https://other.private.blob.vercel-storage.com/clips/case_1/x.mp4", "case_1", priv), false);
    assert.equal(isOwnBlobClipUrl("https://privstore.private.blob.vercel-storage.com/clips/case_2/x.mp4", "case_1", priv), false);
    assert.equal(isOwnBlobClipUrl("https://pubstore.public.blob.vercel-storage.com/clips/case_1/x.mp4", "case_1", env({ BLOB_READ_WRITE_TOKEN: PUBLIC_TOKEN })), true);
  });

  it("verifyRemoteClip checks magic bytes and the signed SHA-256 through the injected reader", async () => {
    const open = async () => ({ status: 200, body: streamOf(CLIP), contentLength: CLIP.byteLength });
    assert.deepEqual(await verifyRemoteClip(PRIVATE_REF, { mime: "video/mp4", sha256: CLIP_SHA }, open), { ok: true, bytes: 1000 });
    const bad = await verifyRemoteClip(PRIVATE_REF, { mime: "video/mp4", sha256: "0".repeat(64) }, open);
    assert.equal(bad.ok, false);
    const missing = await verifyRemoteClip(PRIVATE_REF, { mime: "video/mp4", sha256: CLIP_SHA }, async () => ({ status: 404, body: null, contentLength: null }));
    assert.equal(missing.ok, false);
  });
});

describe("buyer report for private clips", () => {
  it("returns a signed same-origin /api/clips link that expires within 15 minutes, never the blob reference", () => {
    const { db } = privateDb();
    const report = buildReport(db, "case_1", ORIGIN, { secret: SECRET, nowMs: NOW })!;
    const url = new URL(report.recording.clipUrl!);
    assert.equal(url.origin, ORIGIN);
    assert.equal(url.pathname, "/api/clips/sub_case_1");
    const exp = Number(url.searchParams.get("exp"));
    assert.ok(exp > NOW && exp - NOW <= 15 * 60_000);
    assert.equal(report.recording.clipAccess, "signed");
    assert.equal(report.recording.clipUrlExpiresAt, new Date(exp).toISOString());
    assert.equal(verifyClipLink("sub_case_1", url.searchParams.get("exp"), url.searchParams.get("sig"), SECRET, NOW).ok, true);
    assert.ok(!JSON.stringify(report).includes("blob.vercel-storage.com"), "no private blob reference in the report");
  });

  it("legacy public clips keep their original URL", () => {
    const db = emptyDatabase();
    seedSubmittedCase(db);
    const report = buildReport(db, "case_1", ORIGIN, { secret: SECRET, nowMs: NOW })!;
    assert.equal(report.recording.clipUrl, PUBLIC_URL);
    assert.equal(report.recording.clipAccess, "unlisted");
  });

  it("without CLIP_URL_SECRET a private clip has no URL, and the unlock is refused before payment", () => {
    const { db } = privateDb();
    const report = buildReport(db, "case_1", ORIGIN, { secret: null, nowMs: NOW })!;
    assert.equal(report.recording.clipUrl, null);
    assert.equal(privateClipNeedsSecret(db, "case_1", { secret: null, nowMs: NOW }), true);
    assert.equal(privateClipNeedsSecret(db, "case_1", { secret: SECRET, nowMs: NOW }), false);
    const legacy = emptyDatabase();
    seedSubmittedCase(legacy);
    assert.equal(privateClipNeedsSecret(legacy, "case_1", { secret: null, nowMs: NOW }), false);
  });

  it("the public bench never carries a private clip, even an unfunded dev case or after the buyer unlocked", () => {
    const { db } = privateDb();
    db.receipts.push(unlockReceipt("case_1"));
    const funded = listBenchCases(db);
    assert.equal(funded[0].before?.clipUrl, null);
    db.cases[0].fundingReceiptId = undefined;
    const dev = listBenchCases(db, { unpaidUnlocked: true });
    assert.equal(dev[0].before?.clipUrl, null);
    assert.equal(dev[0].before?.locked, true);
    for (const view of [funded, dev]) assert.ok(!JSON.stringify(view).includes("clip-secret"), "no clip reference in /api/cases");
  });

  it("isPrivateClip also recognises a private blob host on records without clipStorage", () => {
    assert.equal(isPrivateClip({ clipUrl: PRIVATE_REF }), true);
    assert.equal(isPrivateClip({ clipUrl: PUBLIC_URL }), false);
    assert.equal(isPrivateClip({ clipUrl: "/api/uploads/" + "a".repeat(32) }), false);
  });
});

describe("clip store config", () => {
  it("refuses a private clip token equal to the state or the public clip token", () => {
    assert.match(clipPrivateTokenProblem(env({ CLIP_BLOB_PRIVATE_TOKEN: "same", POCKETLAB_STATE_BLOB_TOKEN: "same" }))!, /not the state store token/);
    assert.match(clipPrivateTokenProblem(env({ CLIP_BLOB_PRIVATE_TOKEN: "same", BLOB_READ_WRITE_TOKEN: "same" }))!, /not the public clip store token/);
    assert.equal(clipPrivateTokenProblem(env({ CLIP_BLOB_PRIVATE_TOKEN: "a", POCKETLAB_STATE_BLOB_TOKEN: "b", BLOB_READ_WRITE_TOKEN: "c" })), null);
    assert.throws(() => clipStorageMode(env({ CLIP_BLOB_PRIVATE_TOKEN: "same", BLOB_READ_WRITE_TOKEN: "same" })), /separate PRIVATE clip store/);
    assert.throws(() => createAdapter(env({ POCKETLAB_STORE_DRIVER: "memory", CLIP_BLOB_PRIVATE_TOKEN: "same", POCKETLAB_STATE_BLOB_TOKEN: "same" })), /separate PRIVATE clip store/);
  });

  it("picks the store from the env: private, then public, then local", () => {
    assert.equal(clipStorageMode(env({ CLIP_BLOB_PRIVATE_TOKEN: PRIVATE_TOKEN, BLOB_READ_WRITE_TOKEN: PUBLIC_TOKEN })), "blob-private");
    assert.equal(clipStorageMode(env({ BLOB_READ_WRITE_TOKEN: PUBLIC_TOKEN })), "blob");
    assert.equal(clipStorageMode(env({})), "local");
  });
});

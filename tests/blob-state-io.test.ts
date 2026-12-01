/**
 * blobStateIO against a fake Blob service whose download ETag header can lag
 * behind the API ETag (the production failure: every save after the first
 * overwrite was refused). No network.
 */
import assert from "node:assert/strict";
import { after, describe, it } from "node:test";

import { BLOB_READ_ATTEMPTS, BlobAdapter, BlobStateConflictError, blobStateIO, normalizeEtag, Store, type BlobOps } from "@/lib/store";

class NotFound extends Error {}
class Precondition extends Error {}

/** Fake Blob service. `staleHeader` makes downloads report the PREVIOUS ETag, like the live store did. */
function fakeService(opts: { staleHeader?: boolean } = {}) {
  let doc: { text: string; etag: string; uploadedAt: Date } | null = null;
  let prevEtag = "";
  let n = 0;
  const calls = { heads: 0, downloads: 0, puts: [] as (string | null)[] };
  const hooks: { afterFirstHead?: () => void; } = {};
  const write = (text: string) => {
    prevEtag = doc?.etag ?? "";
    doc = { text, etag: `"api-${++n}"`, uploadedAt: new Date(Date.UTC(2026, 11, 2, 12, 0, n)) };
  };
  const ops: BlobOps = {
    async head() {
      calls.heads++;
      if (!doc) throw new NotFound();
      const h = { url: "https://store.private.blob.vercel-storage.com/state/pocketlab.json", etag: doc.etag, uploadedAt: doc.uploadedAt };
      if (calls.heads === 1 && hooks.afterFirstHead) {
        const f = hooks.afterFirstHead;
        hooks.afterFirstHead = undefined;
        f();
      }
      return h;
    },
    async download(url) {
      calls.downloads++;
      assert.match(url, /\?pl_read=[0-9a-f-]{36}$/, "every read is cache-busted");
      if (!doc) return { status: 404, text: null, etag: "", lastModified: null };
      return { status: 200, text: doc.text, etag: opts.staleHeader && prevEtag ? prevEtag : doc.etag, lastModified: doc.uploadedAt.toUTCString() };
    },
    async put(_p, body, ifMatch) {
      calls.puts.push(ifMatch);
      if (ifMatch === null ? doc !== null : normalizeEtag(doc?.etag) !== normalizeEtag(ifMatch)) throw new Precondition();
      write(body);
      return { etag: doc!.etag };
    },
    isNotFound: (e) => e instanceof NotFound,
    isPreconditionFailed: (e) => e instanceof Precondition,
  };
  return { ops, calls, hooks, write, peek: () => doc };
}

const noSleep = async () => {};

describe("blobStateIO", () => {
  it("keeps saving after overwrites even when the download ETag header lags (the production bug)", async () => {
    const svc = fakeService({ staleHeader: true });
    const warn = console.warn;
    console.warn = () => {};
    after(() => {
      console.warn = warn;
    });
    const store = new Store(new BlobAdapter(blobStateIO(svc.ops, noSleep)));
    for (let i = 0; i < 4; i++) {
      await store.update((db) => {
        db.sybilLog.push({ id: `l${i}`, at: "2026-12-02T12:00:00.000Z", decision: "allowed", codeRef: "x" });
      });
    }
    assert.equal((await store.read()).sybilLog.length, 4);
    assert.deepEqual(svc.calls.puts, [null, '"api-1"', '"api-2"', '"api-3"'], "if-match always uses the API ETag");
  });

  it("returns null when the blob does not exist", async () => {
    const svc = fakeService();
    assert.equal(await blobStateIO(svc.ops, noSleep).get("state/pocketlab.json"), null);
  });

  it("re-reads when the blob changes during the download", async () => {
    const svc = fakeService();
    svc.write("{\"v\":1}");
    svc.hooks.afterFirstHead = () => svc.write("{\"v\":2}");
    const got = await blobStateIO(svc.ops, noSleep).get("state/pocketlab.json");
    assert.equal(got?.text, "{\"v\":2}");
    assert.equal(got?.etag, '"api-2"');
    assert.ok(svc.calls.downloads >= 2);
  });

  it("gives up with a clear error when the blob changes during every read", async () => {
    const svc = fakeService();
    svc.write("{}");
    const io = blobStateIO(svc.ops, noSleep);
    const realHead = svc.ops.head;
    let k = 0;
    svc.ops.head = async (p) => {
      const h = await realHead(p);
      if (k++ % 2 === 0) svc.write(`{"k":${k}}`);
      return h;
    };
    await assert.rejects(() => io.get("state/pocketlab.json"), /kept changing/);
    assert.equal(svc.calls.downloads, BLOB_READ_ATTEMPTS);
  });

  it("a refused save reports the ETag it sent and the current one", async () => {
    const svc = fakeService();
    svc.write("{}");
    const io = blobStateIO(svc.ops, noSleep);
    const warn = console.warn;
    console.warn = () => {};
    try {
      await assert.rejects(
        () => io.put("state/pocketlab.json", "{}", '"api-0"'),
        (e: unknown) => e instanceof BlobStateConflictError && e.detail.ifMatch === '"api-0"' && e.detail.currentEtag === '"api-1"',
      );
    } finally {
      console.warn = warn;
    }
  });

  it("normalizes weak and quoted ETags", () => {
    assert.equal(normalizeEtag('W/"abc"'), "abc");
    assert.equal(normalizeEtag('"abc"'), "abc");
    assert.equal(normalizeEtag("abc"), "abc");
  });
});

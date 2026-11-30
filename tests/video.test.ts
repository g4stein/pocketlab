import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { clipMatchesDeclared, parseRange, rangeHeaders, sniffClipType } from "@/lib/video";

/** ISO BMFF: [size=24]["ftyp"]["isom"][minor][compatible brands…] */
function mp4Head(brand = "isom") {
  const b = Buffer.alloc(64);
  b.writeUInt32BE(24, 0);
  b.write("ftyp", 4, "ascii");
  b.write(brand, 8, "ascii");
  b.write("mp41", 16, "ascii");
  return new Uint8Array(b);
}

/** EBML header with DocType element (0x42 0x82), size 0x84, "webm" / "matroska". */
function ebmlHead(docType: string) {
  const bytes = [0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81, 0x01, 0x42, 0x82, 0x80 | docType.length, ...Buffer.from(docType, "ascii")];
  const out = new Uint8Array(64);
  out.set(bytes);
  return out;
}

describe("clip magic bytes", () => {
  it("recognises MP4 (ftyp) with common brands", () => {
    for (const brand of ["isom", "mp42", "iso6", "qt  "]) assert.equal(sniffClipType(mp4Head(brand)), "video/mp4");
  });

  it("recognises WebM and refuses plain Matroska", () => {
    assert.equal(sniffClipType(ebmlHead("webm")), "video/webm");
    assert.equal(sniffClipType(ebmlHead("matroska")), null);
  });

  it("refuses non-video files whatever their declared type", () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
    assert.equal(sniffClipType(png), null);
    assert.equal(sniffClipType(new TextEncoder().encode("<html><script>alert(1)</script>")), null);
    assert.equal(sniffClipType(new Uint8Array(4)), null);
    assert.equal(clipMatchesDeclared(png, "video/mp4"), false);
  });

  it("requires the sniffed type to match the declared MIME", () => {
    assert.equal(clipMatchesDeclared(mp4Head(), "video/mp4"), true);
    assert.equal(clipMatchesDeclared(mp4Head(), "video/webm"), false);
    assert.equal(clipMatchesDeclared(ebmlHead("webm"), "video/webm"), true);
  });
});

describe("HTTP Range", () => {
  const size = 1000;

  it("serves the whole file without a usable header", () => {
    assert.equal(parseRange(null, size), null);
    assert.equal(parseRange("", size), null);
    assert.equal(parseRange("items=0-1", size), null);
    assert.equal(parseRange("bytes=-", size), null);
  });

  it("parses open, closed and suffix ranges (inclusive)", () => {
    assert.deepEqual(parseRange("bytes=0-", size), { start: 0, end: 999 });
    assert.deepEqual(parseRange("bytes=0-1", size), { start: 0, end: 1 });
    assert.deepEqual(parseRange("bytes=100-199", size), { start: 100, end: 199 });
    assert.deepEqual(parseRange("bytes=900-5000", size), { start: 900, end: 999 });
    assert.deepEqual(parseRange("bytes=-100", size), { start: 900, end: 999 });
    assert.deepEqual(parseRange("bytes=-5000", size), { start: 0, end: 999 });
    assert.deepEqual(parseRange("bytes=0-0,50-60", size), { start: 0, end: 0 });
  });

  it("flags unsatisfiable ranges for a 416", () => {
    assert.equal(parseRange("bytes=1000-", size), "unsatisfiable");
    assert.equal(parseRange("bytes=500-100", size), "unsatisfiable");
    assert.equal(parseRange("bytes=-0", size), "unsatisfiable");
    assert.equal(parseRange("bytes=0-", 0), "unsatisfiable");
  });

  it("builds Content-Range and Content-Length for a 206", () => {
    assert.deepEqual(rangeHeaders({ start: 100, end: 199 }, size), { "Content-Range": "bytes 100-199/1000", "Content-Length": "100" });
  });
});

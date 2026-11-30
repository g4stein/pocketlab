import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { toDataSuffix } from "@celo/attribution-tags";
import { encodeFunctionData, erc20Abi } from "viem";

import { ALTANA_CODE, decodeAttributionSuffix, encodeAttributionSuffix, matchAttribution } from "@/lib/attribution";
import { CELO_ATTRIBUTION_DATA_SUFFIX, CELO_ATTRIBUTION_TAG } from "@/lib/celo-config";

const TAG = "celo_66e4368ef8c6";
/** Byte strings verified at runtime in docs/SDK_NOTES.md §2.1. */
const OURS = "0x63656c6f5f363665343336386566386336110080218021802180218021802180218021";
const ALTANA_MERGED = "0x616c74616e612c63656c6f5f363665343336386566386336180080218021802180218021802180218021";

const transferData = encodeFunctionData({
  abi: erc20Abi,
  functionName: "transfer",
  args: ["0x000000000000000000000000000000000000bEEF", BigInt(1_000_000)],
});

describe("ERC-8021 suffix", () => {
  it("encodes our tag to the documented Schema 0 bytes", () => {
    assert.equal(CELO_ATTRIBUTION_TAG, TAG);
    assert.equal(encodeAttributionSuffix(TAG), OURS);
    assert.equal(CELO_ATTRIBUTION_DATA_SUFFIX, OURS);
  });

  it("encodes Altana's merged form byte-identically", () => {
    assert.equal(encodeAttributionSuffix([ALTANA_CODE, TAG]), ALTANA_MERGED);
    assert.equal(toDataSuffix([ALTANA_CODE, TAG]), ALTANA_MERGED);
  });

  it("decodes the tag from the end of real calldata", () => {
    const d = decodeAttributionSuffix(`${transferData}${OURS.slice(2)}`);
    assert.deepEqual(d?.codes, [TAG]);
    assert.equal(d?.schemaId, 0);
  });

  it("decodes and matches the combined altana,celo_66e4368ef8c6 suffix", () => {
    const d = decodeAttributionSuffix(`${transferData}${ALTANA_MERGED.slice(2)}`);
    assert.deepEqual(d?.codes, [ALTANA_CODE, TAG]);
    const m = matchAttribution(d?.codes ?? []);
    assert.deepEqual(m, { tagPresent: true, combinedAltana: true, lastCodeIsOurs: true });
  });

  it("reports untagged and foreign-tag calldata", () => {
    assert.equal(decodeAttributionSuffix(transferData), null);
    assert.equal(decodeAttributionSuffix("0x"), null);
    assert.equal(decodeAttributionSuffix("not hex"), null);
    const foreign = decodeAttributionSuffix(`${transferData}${toDataSuffix("textile_api").slice(2)}`);
    assert.deepEqual(foreign?.codes, ["textile_api"]);
    assert.deepEqual(matchAttribution(foreign?.codes ?? []), { tagPresent: false, combinedAltana: false, lastCodeIsOurs: false });
  });

  it("refuses to encode a malformed tag", () => {
    assert.throws(() => encodeAttributionSuffix("Not-A-Tag"));
    assert.throws(() => encodeAttributionSuffix(""));
  });
});

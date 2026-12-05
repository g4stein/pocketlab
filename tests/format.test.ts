/** Money on screen is exact: PocketLab's prices are fractions of a cent. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { formatToken, formatUnits } from "@/lib/format";

describe("formatUnits", () => {
  it("shows the live prices exactly (USD₮, 6 decimals)", () => {
    assert.equal(formatUnits("1000", 6), "0.001", "unlock price");
    assert.equal(formatUnits("9000", 6), "0.009", "order price");
    assert.equal(formatUnits("68533", 6), "0.068533");
    assert.equal(formatToken("1000"), "0.001 USD₮");
  });

  it("keeps two decimals for round amounts and separates thousands", () => {
    assert.equal(formatUnits("2500000", 6), "2.50");
    assert.equal(formatUnits("5000000", 6), "5.00");
    assert.equal(formatUnits("0", 6), "0.00");
    assert.equal(formatUnits("1234567000000", 6), "1,234,567.00");
  });

  it("caps 18-decimal tokens at 6 decimals and truncates on request", () => {
    assert.equal(formatUnits("13971265804477733059", 18), "13.971265");
    assert.equal(formatUnits("1000", 6, 2), "0.00", "explicit precision still truncates");
    assert.equal(formatUnits("115000", 2, 0), "1,150");
  });
});

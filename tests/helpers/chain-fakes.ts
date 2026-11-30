/** Test doubles for Celo reads. No network: every RPC answer is built here. */
import { encodeAbiParameters, encodeEventTopics, erc20Abi, type Address, type Hex } from "viem";

import type { VerifyTagResult } from "@/lib/attribution";
import { TOKENS, type TokenSymbol } from "@/lib/celo-config";

export const WALLET = "0x1111111111111111111111111111111111111111" as Address;
export const TESTER = "0x2222222222222222222222222222222222222222" as Address;
export const OTHER = "0x3333333333333333333333333333333333333333" as Address;

export const hash = (n: number) => `0x${n.toString(16).padStart(64, "0")}` as Hex;

export function tagOk(h: Hex, over: Partial<Extract<VerifyTagResult, { ok: true }>> = {}): Extract<VerifyTagResult, { ok: true }> {
  return {
    ok: true,
    hash: h,
    chainId: 42220,
    celoscanUrl: `https://celoscan.io/tx/${h}`,
    verdict: "match",
    expectedTag: "celo_66e4368ef8c6",
    codes: ["altana", "celo_66e4368ef8c6"],
    schemaId: 0,
    sender: WALLET,
    method: "verifyTx",
    credited: true,
    from: "0x9999999999999999999999999999999999999999",
    to: "0xAF140d0416A994Aebb3fA6212B16CE6700f09751",
    receiptStatus: "success",
    blockNumber: "1",
    tagPresent: true,
    combinedAltana: true,
    lastCodeIsOurs: true,
    ...over,
  };
}

export function transferLog(token: TokenSymbol, from: Address, to: Address, value: bigint) {
  return {
    address: TOKENS[token].address,
    topics: encodeEventTopics({ abi: erc20Abi, eventName: "Transfer", args: { from, to } }) as [Hex, ...Hex[]],
    data: encodeAbiParameters([{ type: "uint256" }], [value]),
  };
}

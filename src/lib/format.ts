import { formatUnits } from "viem";

export const usdt = (atomic: string) => `${formatUnits(BigInt(atomic), 6)} USD₮`;

export const platformLabel = (p: "ios" | "android" | "any") =>
  p === "ios" ? "iPhone" : p === "android" ? "Android" : "Any phone";

export const hostOf = (url: string) => {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
};

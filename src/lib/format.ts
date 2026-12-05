/** Pure formatting helpers. Client-safe. */
import { CELO_EXPLORER_URL, TOKENS, type TokenSymbol } from "@/lib/celo-config";

const TX_HASH = /^0x[0-9a-fA-F]{64}$/;
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;

export const isTxHash = (v: unknown): v is string => typeof v === "string" && TX_HASH.test(v);
export const isAddress = (v: unknown): v is string => typeof v === "string" && ADDRESS.test(v);

/** Celoscan link, or null unless `hash` is a well-formed 32-byte hash. */
export function txUrl(hash: string | null | undefined): string | null {
  return isTxHash(hash) ? `${CELO_EXPLORER_URL}/tx/${hash}` : null;
}

export function addressUrl(address: string | null | undefined): string | null {
  return isAddress(address) ? `${CELO_EXPLORER_URL}/address/${address}` : null;
}

export function erc8004ScanUrl(agentId: string | null | undefined): string | null {
  return agentId && /^\d+$/.test(agentId) ? `https://www.8004scan.io/agents/celo/${agentId}` : null;
}

/** 0x48065fbB…3D5e */
export function truncateMiddle(value: string, head = 6, tail = 4): string {
  if (value.length <= head + tail + 1) return value;
  return `${value.slice(0, head)}…${value.slice(-tail)}`;
}

/** Atomic units → fixed-decimal string without floating point loss. */
/**
 * Atomic units → decimal string with thousands separators.
 *
 * Without `fractionDigits` the amount is exact: at least 2 decimals, more when
 * the value needs them (up to 6), so 1000 atomic USD₮ reads "0.001", never
 * "0.00". Pass `fractionDigits` to truncate to a fixed precision on purpose.
 */
export function formatUnits(atomic: string | bigint, decimals: number, fractionDigits?: number): string {
  const v = typeof atomic === "bigint" ? atomic : BigInt(atomic || "0");
  const neg = v < BigInt(0);
  const abs = neg ? -v : v;
  const base = BigInt(10) ** BigInt(decimals);
  const whole = abs / base;
  const frac = abs % base;
  const full = frac.toString().padStart(decimals, "0");
  let digits: number;
  if (fractionDigits !== undefined) digits = fractionDigits;
  else {
    const significant = full.replace(/0+$/, "").length;
    digits = Math.min(Math.max(significant, 2), Math.max(Math.min(decimals, 6), 2));
  }
  let fracStr = full.slice(0, digits);
  if (digits > 0) fracStr = fracStr.padEnd(digits, "0");
  const wholeStr = whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${neg ? "-" : ""}${wholeStr}${digits > 0 ? `.${fracStr}` : ""}`;
}

export function formatToken(atomic: string | undefined, token: TokenSymbol = "USDT", fractionDigits?: number) {
  if (!atomic) return "—";
  return `${formatUnits(atomic, TOKENS[token].decimals, fractionDigits)} ${TOKENS[token].displaySymbol}`;
}

/** USD amount (e.g. 2.5) → USD₮ atomic string (6 decimals). */
export function usdToAtomic(usd: number): string {
  return BigInt(Math.round(usd * 1_000_000)).toString();
}

/** Seconds → "00:08.4" */
export function timecode(sec: number): string {
  const s = Math.max(0, sec);
  const m = Math.floor(s / 60);
  const rest = s - m * 60;
  const tenths = Math.floor(rest * 10 + 1e-6) / 10;
  return `${String(m).padStart(2, "0")}:${tenths.toFixed(1).padStart(4, "0")}`;
}

/** Seconds → "71:59:58" */
export function countdown(totalSec: number): string {
  const s = Math.max(0, Math.floor(totalSec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`;
}

export function viewportLabel(viewport: string): string {
  return viewport.replace("x", "×");
}

export function networkLabel(network: string): string {
  return network === "wifi" ? "WI-FI" : network.toUpperCase();
}

export function platformLabel(platform: string): string {
  return platform === "ios" ? "iPhone" : platform === "android" ? "Android" : "Any phone";
}

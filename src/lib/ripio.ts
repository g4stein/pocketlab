/**
 * Ripio on/off-ramp links for LatAm wFIAT payouts.
 * Format (Loops House Textile FX track page):
 *   https://ramp.ripio.com/?country=AR&chain=42220&token=WARS&amount=10000&address=0x...
 */
import { CELO_CHAIN_ID, TOKENS, type TokenSymbol } from "@/lib/celo-config";
import { formatUnits, isAddress } from "@/lib/format";

const RIPIO_CORRIDORS = {
  wARS: { country: "AR", token: "WARS" },
  wBRL: { country: "BR", token: "WBRL" },
  wMXN: { country: "MX", token: "WMXN" },
  wCOP: { country: "CO", token: "WCOP" },
} as const satisfies Partial<Record<TokenSymbol, { country: string; token: string }>>;

export type RipioToken = keyof typeof RIPIO_CORRIDORS;

export function isRipioToken(token: string | undefined): token is RipioToken {
  return !!token && token in RIPIO_CORRIDORS;
}

/**
 * Builds the ramp URL for a settled payout. Returns null unless the token is a
 * Ripio corridor, the recipient is a valid address and the amount is positive.
 */
export function ripioRampUrl(input: {
  token: string | undefined;
  /** Atomic units (base-10 string). */
  amount: string | undefined;
  address: string | undefined;
}): string | null {
  const { token, amount, address } = input;
  if (!isRipioToken(token) || !isAddress(address) || !amount || !/^\d+$/.test(amount)) return null;
  if (BigInt(amount) === BigInt(0)) return null;
  const corridor = RIPIO_CORRIDORS[token];
  // Ripio expects whole token units.
  const units = formatUnits(amount, TOKENS[token].decimals, 0).replace(/,/g, "");
  const params = new URLSearchParams({
    country: corridor.country,
    chain: String(CELO_CHAIN_ID),
    token: corridor.token,
    amount: units,
    address,
  });
  return `https://ramp.ripio.com/?${params.toString()}`;
}

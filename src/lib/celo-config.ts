/**
 * Celo Mainnet (42220) configuration for PocketLab.
 *
 * Every address below was checked on 2026-11-30 against at least two sources
 * and confirmed to have contract code on Celo mainnet via forno.celo.org
 * (`eth_getCode`). Token decimals/symbol/name were read on-chain with
 * `decimals()`, `symbol()` and `name()`. See docs/SDK_NOTES.md §3 for the
 * full source table.
 *
 * This module holds public constants only. It is safe to import from client
 * components. Secrets live in env vars read by server-only modules.
 */
import { getAddress, stringToHex, type Address, type Hex } from "viem";
import { celo } from "viem/chains";

/* -------------------------------------------------------------------------- */
/* Network                                                                     */
/* -------------------------------------------------------------------------- */

export const CELO_CHAIN = celo;
export const CELO_CHAIN_ID = 42220 as const;
/** CAIP-2 network id used by x402 v2. */
export const CELO_CAIP2 = "eip155:42220" as const;
export const CELO_DEFAULT_RPC_URL = "https://forno.celo.org";
export const CELO_EXPLORER_URL = "https://celoscan.io";

/* -------------------------------------------------------------------------- */
/* ERC-8021 attribution                                                        */
/* -------------------------------------------------------------------------- */

/** Loops-issued tag for this entry. Lowercase letters, digits, underscore, 1-32 chars. */
const DEFAULT_ATTRIBUTION_TAG = "celo_66e4368ef8c6";
const ATTRIBUTION_TAG_PATTERN = /^[a-z0-9_]{1,32}$/;

/**
 * Resolves the tag and refuses to continue if it is blank or malformed.
 * An untagged mainnet transaction can never be credited later, so failing
 * loudly at import time is the safe default.
 */
function resolveAttributionTag(): string {
  const raw = process.env.CELO_ATTRIBUTION_TAG;
  const tag = (raw ?? "").trim() || DEFAULT_ATTRIBUTION_TAG;
  if (!ATTRIBUTION_TAG_PATTERN.test(tag)) {
    throw new Error(
      `CELO_ATTRIBUTION_TAG "${tag}" is invalid: expected 1-32 chars of a-z, 0-9, _`,
    );
  }
  return tag;
}

export const CELO_ATTRIBUTION_TAG: string = resolveAttributionTag();

/**
 * ERC-8021 Schema 0 suffix for `celo_66e4368ef8c6`:
 *   "celo_66e4368ef8c6" (17 bytes, hex) | 0x11 length | 0x00 schema | 16-byte 0x8021… marker.
 * Verified equal to `toDataSuffix("celo_66e4368ef8c6")` from @celo/attribution-tags 0.7.0.
 * Use only for non-viem senders. With viem, prefer `withAttribution(CELO_ATTRIBUTION_TAG)`.
 */
export const CELO_ATTRIBUTION_DATA_SUFFIX: Hex =
  "0x63656c6f5f363665343336386566386336110080218021802180218021802180218021";

if (
  CELO_ATTRIBUTION_TAG === DEFAULT_ATTRIBUTION_TAG &&
  !CELO_ATTRIBUTION_DATA_SUFFIX.startsWith(stringToHex(CELO_ATTRIBUTION_TAG))
) {
  throw new Error("CELO_ATTRIBUTION_DATA_SUFFIX does not encode CELO_ATTRIBUTION_TAG");
}

/** Throws unless `tag` is a non-blank, valid attribution code. Call before any send path. */
export function assertAttributionTag(tag: string | undefined | null = CELO_ATTRIBUTION_TAG): string {
  if (!tag || !tag.trim()) throw new Error("Attribution tag is blank; refusing to send");
  if (!ATTRIBUTION_TAG_PATTERN.test(tag)) throw new Error(`Attribution tag "${tag}" is invalid`);
  return tag;
}

/* -------------------------------------------------------------------------- */
/* Registries and protocol contracts                                           */
/* -------------------------------------------------------------------------- */

const a = (x: string): Address => getAddress(x);

export const CONTRACTS = {
  /** ERC-8004 Identity Registry. Sources: Loops event brief, docs.celo.org/build/agents/8004, @altananetwork/sdk ERC8004_ADDRESSES[42220]. */
  erc8004IdentityRegistry: a("0x8004A169FB4a3325136EB29fA0ceB6D2e539a432"),
  /** ERC-8004 Reputation Registry. Source: docs.celo.org/build/agents/8004 (Celo Mainnet table). */
  erc8004ReputationRegistry: a("0x8004BAa17C55a88189AE136b182e5fdA19dE9b63"),
  /** Self Agent ID registry. Sources: docs.celo.org/build/agents/self-agent-id, @selfxyz/agent-sdk NETWORKS.mainnet. */
  selfAgentRegistry: a("0xaC3DF9ABf80d0F5c020C06B04Cced27763355944"),
  /** Textile FX LimitOrderReactor. Sources: Loops House track page, fx-docs.textilecredit.com. */
  textileLimitOrderReactor: a("0xa9AA0a64769cBed4d3B1Ceb4Df01CdE915C235b3"),
  /**
   * Textile FX VaultOrderExecutor: the quote's `spender` (and swap target) when an RFQ fills
   * from an Operator Vault. Source: fx-docs.textilecredit.com address book + custody allowlist
   * section ("On ... Celo ... also allowlist the VaultOrderExecutor"). Code checked on 42220, 2026-11-30.
   */
  textileVaultOrderExecutor: a("0x01b006d5c687bde182aa36F542f1f014144742e2"),
  /** Altana KeyStore (session-key registry). Sources: @altananetwork/sdk CELO.keyStore, docs.altana.network (Sourcify-verified). */
  altanaKeyStore: a("0x83b30935f36d6ccf9B1ec3b5E47F2866b97cd27c"),
  /** Altana KeyStoreController. Source: @altananetwork/sdk CELO.keyStoreController, docs.altana.network. */
  altanaKeyStoreController: a("0x47bA5fc2A5b0CcB24BA3fAC9D4B59400eE9fd1D6"),
  /** Uniswap Permit2 (x402 permit2 rail for wFIAT / cNGN). Source: @altananetwork/sdk PERMIT2_ADDRESS, x402.celo.org/skill.md. */
  permit2: a("0x000000000022D473030F116dDEE9F6B43aC78BA3"),
} as const;

/* -------------------------------------------------------------------------- */
/* Tokens                                                                       */
/* -------------------------------------------------------------------------- */

export type TokenSymbol = "USDT" | "USDC" | "USAT" | "cNGN" | "IDRX" | "wARS" | "wBRL" | "wMXN" | "wCOP";

export interface TokenConfig {
  symbol: TokenSymbol;
  /** On-chain `symbol()` (USD₮ uses the ₮ glyph). */
  displaySymbol: string;
  address: Address;
  decimals: number;
  /** EIP-712 domain for x402 signing (`extra.name` / `extra.version`). Null where the facilitator does not list the token. */
  x402: { name: string; version: string; transferMethod: "eip3009" | "permit2" } | null;
  /** Fiat currency the token tracks (ISO 4217). */
  fiat: "USD" | "NGN" | "IDR" | "ARS" | "BRL" | "MXN" | "COP";
}

/**
 * Addresses: Loops House agents-open-for-business track page, cross-checked
 * with fx-docs.textilecredit.com and x402.celo.org/skill.md.
 * Decimals/symbol/name: read on-chain 2026-11-30.
 * x402 domain + transfer method: x402.celo.org/skill.md asset table.
 */
export const TOKENS: Record<TokenSymbol, TokenConfig> = {
  USDT: {
    symbol: "USDT",
    displaySymbol: "USD₮",
    address: a("0x48065fbBE25f71C9282ddf5e1cD6D6A887483D5e"),
    decimals: 6,
    x402: { name: "Tether USD", version: "1", transferMethod: "eip3009" },
    fiat: "USD",
  },
  // USDC and USA₮: accepted x402 payment assets only (see X402_ASSETS), not payout currencies.
  USDC: {
    symbol: "USDC",
    displaySymbol: "USDC",
    address: a("0xcebA9300f2b948710d2653dD7B07f33A8B32118C"),
    decimals: 6,
    // Celo's native USDC signs with name "USDC", version "2" (not "USD Coin").
    x402: { name: "USDC", version: "2", transferMethod: "eip3009" },
    fiat: "USD",
  },
  USAT: {
    symbol: "USAT",
    displaySymbol: "USA₮",
    address: a("0xD2ab3C9A02DBBAB236BfEC45D1d755DF4267F771"),
    decimals: 6,
    x402: { name: "Tether America USD", version: "1", transferMethod: "eip3009" },
    fiat: "USD",
  },
  cNGN: {
    symbol: "cNGN",
    displaySymbol: "cNGN",
    address: a("0xF6829D7393dAe24509eb1E52eE8e572e2E271a4f"),
    decimals: 6,
    // Permit2 without EIP-2612 gas sponsoring: first-time payers must approve Permit2 themselves.
    x402: { name: "cNGN", version: "1", transferMethod: "permit2" },
    fiat: "NGN",
  },
  IDRX: {
    symbol: "IDRX",
    displaySymbol: "IDRX",
    address: a("0x18Bc5bcC660cf2B9cE3cd51a404aFe1a0cBD3C22"),
    decimals: 2,
    // Not in the Celo x402 facilitator's asset list: payouts only, via Textile + ERC-20 transfer.
    x402: null,
    fiat: "IDR",
  },
  wARS: {
    symbol: "wARS",
    displaySymbol: "wARS",
    address: a("0x0DC4F92879B7670e5f4e4e6e3c801D229129D90D"),
    decimals: 18,
    x402: { name: "Peso Argentino", version: "1", transferMethod: "permit2" },
    fiat: "ARS",
  },
  wBRL: {
    symbol: "wBRL",
    displaySymbol: "wBRL",
    address: a("0xD76f5Faf6888e24D9F04Bf92a0c8B921FE4390e0"),
    decimals: 18,
    x402: { name: "Real Brasileño", version: "1", transferMethod: "permit2" },
    fiat: "BRL",
  },
  wMXN: {
    symbol: "wMXN",
    displaySymbol: "wMXN",
    address: a("0x337E7456B420bD3481e7FA61fA9850343d610d34"),
    decimals: 18,
    x402: { name: "Peso Mexicano", version: "1", transferMethod: "permit2" },
    fiat: "MXN",
  },
  wCOP: {
    symbol: "wCOP",
    displaySymbol: "wCOP",
    address: a("0x8a1D45e102e886510e891d2Ec656a708991e2D76"),
    decimals: 18,
    x402: { name: "Peso Colombiano", version: "1", transferMethod: "permit2" },
    fiat: "COP",
  },
};

/* -------------------------------------------------------------------------- */
/* x402 seller assets                                                           */
/* -------------------------------------------------------------------------- */

export interface X402AssetConfig {
  /** Facilitator symbol (USAT is shown as USA₮). */
  symbol: "USDT" | "USDC" | "USAT";
  displaySymbol: string;
  address: Address;
  decimals: 6;
  /** EIP-712 domain the payer signs (`extra.name` / `extra.version`). */
  eip712: { name: string; version: string };
  transferMethod: "eip3009";
}

/**
 * Assets PocketLab accepts over x402 on eip155:42220, listed in our preference
 * order (USD₮ first). Each entry was checked on 2026-11-30 three ways:
 *   1. GET https://api.x402.celo.org/supported lists it under `exact` / eip155:42220
 *      with this name, version, decimals and transfer method (scripts/check-x402-supported.ts);
 *   2. `symbol()`, `name()`, `decimals()` read on-chain via forno.celo.org;
 *   3. the on-chain `DOMAIN_SEPARATOR()` equals the EIP-712 hash of
 *      { name, version, chainId: 42220, verifyingContract: address }.
 * All three use EIP-3009 and 6 decimals, so one atomic price means the same USD amount.
 * IDRX is not on the facilitator and is never offered. wFIAT / cNGN (Permit2) are
 * payout currencies here, not accepted payment assets.
 */
export const X402_ASSETS: readonly X402AssetConfig[] = (["USDT", "USDC", "USAT"] as const).map((s) => {
  const t = TOKENS[s];
  if (!t.x402 || t.x402.transferMethod !== "eip3009" || t.decimals !== 6) throw new Error(`${s} is not a 6-decimal EIP-3009 x402 asset`);
  return { symbol: s, displaySymbol: t.displaySymbol, address: t.address, decimals: 6, eip712: { name: t.x402.name, version: t.x402.version }, transferMethod: "eip3009" };
});

export function x402AssetByAddress(address: string): X402AssetConfig | undefined {
  return X402_ASSETS.find((x) => x.address.toLowerCase() === address.toLowerCase());
}

/** Local stablecoins a tester may choose for payout (each converted from USD₮ via Textile FX RFQ v2). */
export const PAYOUT_LOCAL_TOKENS = ["cNGN", "wBRL", "wARS", "wMXN", "wCOP", "IDRX"] as const satisfies readonly TokenSymbol[];

/**
 * Wallets run or funded by the PocketLab team. Receipts that involve only
 * these are labelled "team-run" on the public pages, never counted as
 * independent use (Loops FAQ: a wallet outside the team and not funded by it).
 * Add any new team wallet here before it transacts.
 */
export const TEAM_ADDRESSES: readonly Address[] = [
  "0xC5635c2803c775eC65D61c6d86B2efF8B2b898bA", // agent wallet, x402 PayTo, ERC-8004 #10203
  "0xA52e666d71AE89a6656EE8b04b8Ee032D0a7ea4e", // retired test wallet, Self agent #252
  "0xEB2Dd12d83aee94B7D4F58C7CF1299f55eb820ae", // Self agent #254 (same human, Sybil demo)
  "0x45c8acC11A6B9AdE94B7C632c82bd3A3c205c3f7", // builder's own tester agent, Self #256
  "0x610cEDff3B69074F135282D22F78D4D80BBE0C12", // builder's own payout wallet (tester runs)
  "0x234dd71B775F8072cE5437879CB6ed1b83245c4a", // team-funded test buyer
];

export function isTeamAddress(a: string | null | undefined): boolean {
  return Boolean(a) && TEAM_ADDRESSES.some((t) => t.toLowerCase() === a!.toLowerCase());
}

/* -------------------------------------------------------------------------- */
/* Off-chain services                                                           */
/* -------------------------------------------------------------------------- */

export const SERVICES = {
  /** Celo native x402 facilitator (mainnet). Source: x402.celo.org/skill.md. */
  x402FacilitatorUrl: "https://api.x402.celo.org",
  /** Textile FX RFQ v2 base URL. Source: fx-docs.textilecredit.com. */
  textileApiV2Url: "https://api.textilecredit.com/v2",
  /** Altana relay (all mainnets). Source: @altananetwork/sdk RELAY_URL. */
  altanaRelayUrl: "https://relay.altana.network",
  /** Self Agent ID info API judges use: GET /api/agent/info/42220/<agentId>. Source: Loops track page. */
  selfAgentApiUrl: "https://agent-api.self.xyz",
} as const;

export function selfAgentInfoUrl(agentId: bigint | number | string): string {
  return `${SERVICES.selfAgentApiUrl}/api/agent/info/${CELO_CHAIN_ID}/${agentId}`;
}

export function celoscanTxUrl(hash: Hex): string {
  return `${CELO_EXPLORER_URL}/tx/${hash}`;
}

/* -------------------------------------------------------------------------- */
/* WalletConnect (browser checkout on /order)                                  */
/* -------------------------------------------------------------------------- */
/**
 * Reown (WalletConnect) Cloud project for the buyer wallet picker. Public by
 * design: it identifies the app to the WalletConnect relay and ships in the
 * browser bundle. Abuse is limited by the domain allowlist in the Reown
 * dashboard (pocketlab-eight.vercel.app, localhost), not by keeping it secret.
 */
export const WALLETCONNECT_PROJECT_ID = "70f16e366ed3e6f2cdf5f536a2ad8df6";

/**
 * Wallets shown first in the picker (WalletConnect explorer ids). Only wallets
 * that were tested end to end on Celo (connect + EIP-3009 x402 signature) belong
 * here; everything else stays under "All wallets".
 */
export const FEATURED_WALLETS = {
  metamask: "c57ca95b47569778a828d19178114f4db188b89b763c899ba0be274e97267d96",
  trust: "4622a2b2d6af1c9844944291e5e7351a6aa24cd7b23099efac1b2fd875da31a0",
} as const;

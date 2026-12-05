"use client";

/**
 * Browser-side Self Agent ID for testers.
 *
 * The tester's agent key is generated and kept in THIS browser (localStorage).
 * It never leaves the device: the page signs the Self registration challenge
 * and every submission with it, using the same functions as @selfxyz/agent-sdk
 * (computeSigningMessage, signRegistrationChallenge), so the server's
 * SelfAgentVerifier accepts the signatures exactly as from the SDK.
 *
 * Registration (Self docs, "Render the QR code without the API"): linked mode,
 * the human's wallet is the payout address, disclosures { minimumAge: 18 } so a
 * passport or an Aadhaar can satisfy it. The Self app proves it on the phone and
 * the on-chain Hub mints the agent in the SelfAgentRegistry on Celo mainnet.
 */
import { HEADERS } from "@selfxyz/agent-sdk/dist/constants";
import { buildAdvancedRegisterUserDataAscii, signRegistrationChallenge } from "@selfxyz/agent-sdk/dist/registration";
import { computeSigningMessage } from "@selfxyz/agent-sdk/dist/signing";
import { getBytes, Wallet } from "ethers";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";

import { CELO_CHAIN_ID, CONTRACTS } from "@/lib/celo-config";

const STORAGE_KEY = "pocketlab.tester.agent.v1";

export interface StoredAgent {
  privateKey: `0x${string}`;
  address: `0x${string}`;
  /** The wallet the agent is linked to (also the payout address). */
  humanAddress: `0x${string}` | null;
  createdAt: string;
}

export const REGISTRATION_DISCLOSURES = { minimumAge: 18 } as const;

export function loadAgent(): StoredAgent | null {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const a = JSON.parse(raw) as StoredAgent;
    return /^0x[0-9a-fA-F]{64}$/.test(a.privateKey) ? a : null;
  } catch {
    return null;
  }
}

export function saveAgent(a: StoredAgent) {
  window.localStorage.setItem(STORAGE_KEY, JSON.stringify(a));
}

export function forgetAgent() {
  window.localStorage.removeItem(STORAGE_KEY);
}

export function createAgent(humanAddress: `0x${string}` | null): StoredAgent {
  const privateKey = generatePrivateKey();
  const a: StoredAgent = { privateKey, address: privateKeyToAccount(privateKey).address, humanAddress, createdAt: new Date().toISOString() };
  saveAgent(a);
  return a;
}

/** Restores an agent from a backed-up key on a new device or browser. */
export function importAgent(privateKey: string, humanAddress: `0x${string}` | null): StoredAgent {
  if (!/^0x[0-9a-fA-F]{64}$/.test(privateKey.trim())) throw new Error("The key must be 0x followed by 64 hex characters");
  const key = privateKey.trim() as `0x${string}`;
  const a: StoredAgent = { privateKey: key, address: privateKeyToAccount(key).address, humanAddress, createdAt: new Date().toISOString() };
  saveAgent(a);
  return a;
}

/**
 * The Self app request that registers `agent` under `humanAddress` (linked mode).
 * `deeplinkCallback` is where the Self app sends the tester back after the proof
 * when it was opened from a link on the same phone.
 */
export async function buildRegistrationApp(agent: StoredAgent, humanAddress: `0x${string}`, nonce: string, deeplinkCallback = "") {
  const { SelfAppBuilder } = await import("@selfxyz/qrcode");
  const sig = await signRegistrationChallenge(agent.privateKey, {
    humanIdentifier: humanAddress,
    chainId: CELO_CHAIN_ID,
    registryAddress: CONTRACTS.selfAgentRegistry,
    nonce,
  });
  return new SelfAppBuilder({
    version: 2,
    appName: "PocketLab tester",
    scope: "self-agent-id",
    endpoint: CONTRACTS.selfAgentRegistry,
    endpointType: "celo",
    userId: humanAddress,
    userIdType: "hex",
    userDefinedData: buildAdvancedRegisterUserDataAscii({ agentAddress: agent.address, signature: sig, disclosures: REGISTRATION_DISCLOSURES }),
    disclosures: REGISTRATION_DISCLOSURES,
    deeplinkCallback,
  }).build();
}

/**
 * Same-phone path (Self docs, "Use deeplinking"): a universal link that opens
 * the Self app with the full request, so the tester never has to scan a QR
 * code shown on their own screen.
 */
export async function registrationLink(app: Awaited<ReturnType<typeof buildRegistrationApp>>): Promise<string> {
  const { getUniversalLink } = await import("@selfxyz/qrcode");
  return getUniversalLink(app);
}

/** Self Agent ID request headers, byte for byte what SelfAgent.signRequest produces. */
export async function signAgentRequest(agent: StoredAgent, method: string, url: string, body?: string): Promise<Record<string, string>> {
  const timestamp = Date.now().toString();
  const message = computeSigningMessage(timestamp, method, url, body);
  const signature = await new Wallet(agent.privateKey).signMessage(getBytes(message));
  return { [HEADERS.ADDRESS]: agent.address, [HEADERS.SIGNATURE]: signature, [HEADERS.TIMESTAMP]: timestamp };
}

export interface AgentStatus {
  agentId: string | null;
  verified: boolean;
  nonce: string;
}

export async function fetchAgentStatus(address: string): Promise<AgentStatus | null> {
  try {
    const res = await fetch(`/api/self/agent?address=${encodeURIComponent(address)}`, { cache: "no-store" });
    if (!res.ok) return null;
    return (await res.json()) as AgentStatus;
  } catch {
    return null;
  }
}

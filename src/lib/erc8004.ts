/**
 * Minimal ERC-8004 ABIs for the Celo mainnet registries.
 *
 * Taken from the Sourcify-verified implementations behind the EIP-1967 proxies
 * (read 2026-11-30; the proxies' implementation slots point at these):
 *   Identity   0x8004A169…a432 → IdentityRegistryUpgradeable   0x7274e874CA62410a93Bd8bf61c69d8045E399c02
 *   Reputation 0x8004BAa1…9b63 → ReputationRegistryUpgradeable 0x16e0FA7f7C56B9a767E34B192B51f921BE31dA34
 * Client-safe: constants only.
 */
import { parseAbi } from "viem";

export const IDENTITY_REGISTRY_ABI = parseAbi([
  "function ownerOf(uint256 tokenId) view returns (address)",
  "function balanceOf(address owner) view returns (uint256)",
  "function tokenURI(uint256 tokenId) view returns (string)",
  "function getAgentWallet(uint256 agentId) view returns (address)",
  "function getVersion() pure returns (string)",
  "event Registered(uint256 indexed agentId, string agentURI, address indexed owner)",
  "event Transfer(address indexed from, address indexed to, uint256 indexed tokenId)",
]);

export const REPUTATION_REGISTRY_ABI = parseAbi([
  "function giveFeedback(uint256 agentId, int128 value, uint8 valueDecimals, string tag1, string tag2, string endpoint, string feedbackURI, bytes32 feedbackHash)",
  "function getLastIndex(uint256 agentId, address clientAddress) view returns (uint64)",
  "function getSummary(uint256 agentId, address[] clientAddresses, string tag1, string tag2) view returns (uint64 count, int128 summaryValue, uint8 summaryValueDecimals)",
  "function getIdentityRegistry() view returns (address)",
  "function getVersion() pure returns (string)",
]);

/** Block that holds the first `Registered` event of the Celo Identity Registry (Blockscout). */
export const IDENTITY_REGISTRY_FIRST_BLOCK = BigInt(0x37b1cff);

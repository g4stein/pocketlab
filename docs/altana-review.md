# Draft: Altana product review (SDK - Bug Report channel)

Status: **draft, not posted.** Post it yourself in Altana's Telegram group
(t.me/+8nOYcIdypZliYjVh), "SDK - Bug Report" channel. Bounty: 5,000 Altana XP
per selected review, one per team, credited to the team's Keystore wallet
(PocketLab's agent wallet `0xC5635c2803c775eC65D61c6d86B2efF8B2b898bA`).

The reproduction below ran on a separate test wallet (`0xA52e…ea4e`), since
retired (see `docs/SDK_NOTES.md` §11). The hashes stay valid evidence.

---

**`appCode` attribution is not applied to `grantSession` or the automatic ERC-8004 registration (SDK 1.2.0, Celo mainnet)**

**Setup**
- `@altananetwork/sdk` 1.2.0 (build `dd71127`), Celo mainnet (42220)
- `createClient({ chains: [CELO], appCode: "celo_66e4368ef8c6", agentIdentity: { name: "PocketLab", ... } })`
- Wallet (private-key admin): `0xA52e666d71AE89a6656EE8b04b8Ee032D0a7ea4e`

**Steps**
1. `client.createWallet({ signer })`
2. `client.grantSession({ wallet, signer, permissions, expiry, sessionSigner, feeToken: NATIVE_TOKEN, x402Tokens: [USDT] })`. This was the wallet's first admin action, so the SDK then registered the ERC-8004 agent by itself.
3. `client.execute({ session, calls: [USDT.transfer(self, 10000)] })`

**Expected**
All three transactions end with the ERC-8021 tag `altana,celo_66e4368ef8c6`. The changelog says "Every transaction sent with `execute` carries a short public tag", and `appCode` is a client-level option, so I expected the client's own grant and identity transactions to carry it too.

**Actual**
| Tx | What | Tag |
|---|---|---|
| `0x0febe313d84951d2527fbcd8f2b1a17c1c398db75de3eac51733f0cfbd28f24c` | grant + Keystore registration | **none** (not even `altana`) |
| `0xbe7bda10e1045f3637012cc8be26bab8b619aaa93a5fd60d0a06f7f17ce786c3` | automatic ERC-8004 registration (agentId 10232) | **none** |
| `0x19932063b6148bcb822712fa4c59637971f6a096cbc3cc898f557844a74f88b2` | session `execute` | `altana,celo_66e4368ef8c6` ✅ |

Checked with `@celo/attribution-tags` 0.7.0 (`verifyTx` and `verifyIntents` return `attribution: null` for the first two), with Altana's own `parseAttribution(tx.input)` (`undefined`), and with a raw search of the calldata for the tag bytes.

**Cause (from the dist)**
`tagCalls` is only called from `execute.js:195`. The grant path and `afterFirstAction` / `registerAgentIdentity` build their intents without `clientAttributionTag(opts)`.

**Impact**
On Celo, attribution-scored programs (such as the Agents Open for Business hackathon) credit only tagged transactions, with no backfill. A wallet's most expensive transaction (the first grant, ~19 CELO in Keystore fees here) and its ERC-8004 registration are never credited to the app, and nothing warns about it.

**Suggested fix**
Apply the client tag in `grantSession`, `revokeSession`, `registerSessionKey`, `syncSessionToCache` and the agent-identity registration. Or document clearly that only `execute()` is tagged.

**Second, smaller finding (same session)**
Before `createWallet`, `quoteGrantSession` returned `complete: true` with a full fee quote, while the relay's `wallet_getKeys` answered `eoa not delegated: 0xA52e…ea4e`. A quote for an account the relay doesn't serve should probably fail, or say that `createWallet` is needed first.

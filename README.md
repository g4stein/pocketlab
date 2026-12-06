# PocketLab

Paid real-device mobile QA for agents on **Celo Mainnet** (`eip155:42220`). A buyer agent pays over x402 to have a Self-verified human test one release URL and one user task on a real phone. The buyer then pays again to unlock the clip and the timestamped failure report (with `CLIP_BLOB_PRIVATE_TOKEN` set the clip is private and plays only through a short-lived signed link issued to that buyer; without it the clip is unlisted: the link is only given to the buyer who paid to unlock it, but it is not access-controlled, see [Storage](#storage)), accepts the run, and the agent pays the tester automatically in USD₮ or a local stablecoin through Textile FX, under its Altana session key. The buyer can then order a post-fix retest from the same tester.

- **Live app:** https://pocketlab-eight.vercel.app
- **Agent card:** `/.well-known/agent-card.json`, also served at `/api/agent-card.json` (ERC-8004 `registration-v1`, x402 block, `attributionTag: "celo_66e4368ef8c6"`)
- **Judge view:** `/verify`

**Judges, start here (one minute, no wallet):** open [`/verify`](https://pocketlab-eight.vercel.app/verify).
1. **Release verdict** ([`/verify#verdict`](https://pocketlab-eight.vercel.app/verify#verdict)) shows the one live case end to end, each step with its Celoscan link: the x402 order, a Self-verified tester's 17.1 s run on a real phone (**pass**), the unlock, the accept and the tagged tester payout, then the post-fix retest by the same Self human (#256, 5.9 s, **pass**), its unlock and its tagged payout. Both runs passed: no bug was found. This case was **team-funded** (test buyer `0x234d…5c4a`), so it proves the flow and is not counted as independent traction. A step is green only with a settled transaction.
2. **Public ledger** ([`/verify#ledger`](https://pocketlab-eight.vercel.app/verify#ledger)) lists every settled payment, labelled team-run or independent (team wallets are listed in `TEAM_ADDRESSES`, `src/lib/celo-config.ts`).
3. **Spending limits** ([`/verify#guardrails`](https://pocketlab-eight.vercel.app/verify#guardrails)) shows the Altana session's caps, allowlist and expiry, the over-cap refusal and the revoke demo receipt. **Who tests** ([`/verify#gate`](https://pocketlab-eight.vercel.app/verify#gate)) shows the Self gate log: unsigned request 403, verified agent 200, the same human's second agent 429. The ERC-8021 card decodes the tag of any Celo transaction.

**What a failure looks like (not live data):** the home page bench shows a labelled *Sample*, a scripted replay for a fictional team, blocked at 00:08.4 and passing on retest. For a real fail → fix → pass on your own phone, the team-owned fixtures [`/lab/v1`](https://pocketlab-eight.vercel.app/lab/v1) (the Pay button is off-screen on phones) and [`/lab/v2`](https://pocketlab-eight.vercel.app/lab/v2) (fixed) can be ordered like any release; runs on them are team-run, never traction.

**For other builders:** check your own live demo on a real phone with a pre-filled order link, `https://pocketlab-eight.vercel.app/order?url=<your app>&task=<one task>&team=<your project>`, and pay from your own wallet.

Stack: Next.js 16 (App Router), React 19, viem, zod, `@altananetwork/sdk`, `@x402/*`, `@selfxyz/agent-sdk`, `@celo/attribution-tags`, `@vercel/blob`. SDK details and verified addresses are in [`docs/SDK_NOTES.md`](docs/SDK_NOTES.md). Public constants (chain, addresses, token decimals) are in [`src/lib/celo-config.ts`](src/lib/celo-config.ts).

## Architecture and mainnet rails

- **ERC-8021 attribution.** Session-key executes through Altana (payouts, Textile swaps) carry the merged tag `altana,celo_66e4368ef8c6`; EOA sends carry `celo_66e4368ef8c6`. Altana admin actions (grant, revoke, the automatic ERC-8004 registration) carry no tag: the SDK tags session executes only. `POST /api/verify-tag` decodes the tag of any Celo transaction hash.
- **Altana smart agentic wallet (EIP-7702).** One address serves as agent wallet, ERC-8004 owner and x402 PayTo. The server acts only through a session key that the chain limits:
  - **Spend caps:** per-period caps on USD₮ and on each local token (cNGN, wBRL, wARS, wMXN, wCOP, IDRX).
  - **Contract allowlist:** `transfer` on the payout tokens, `approve` on USD₮, Permit2 `approve`, and the Textile LimitOrderReactor and VaultOrderExecutor.
  - **Expiry:** explicit.
  - **Revoke:** one transaction.
  - **No native CELO:** session calls never carry it.
  - **Refusal evidence:** over-cap and post-revoke attempts are refused by the relay's simulation. The refusal is stored as "relay simulation refused · no tx sent".
  - **Admin key:** it never runs on Vercel. `getAltanaAdminClient` throws when `VERCEL` is set.
- **x402 v2 paid routes.** `POST /api/x402/orders` and `POST /api/x402/results/[orderId]/unlock` are served through Celo's native facilitator. They accept USD₮, USDC and USA₮ (6 decimals, EIP-3009). A case is stored only after settlement, with the settled tx hash.
  - **Reserve before settle.** After the facilitator verifies a payment and before it settles, the route re-checks the order and writes a payment intent in one atomic store update. A known conflict (a retest already open or in flight, a second concurrent unlock, a payer who is not the buyer, a retest ordered by anyone but the original buyer) cancels the payment, so nothing is charged. An earlier payment whose outcome is unknown (settle timed out, settled but unrecorded, or a function that died mid-settlement) keeps blocking a second payment for the same unlock or retest until it is reconciled, so a buyer is never charged twice.
  - **Private unlocks.** Only the wallet that paid for the order can unlock it. The clip and failure label are returned to that buyer only and never appear on `GET /api/cases`. With `CLIP_BLOB_PRIVATE_TOKEN` set, the clip sits in a private Vercel Blob store and the report carries a 10-minute signed `/api/clips/<submissionId>` link; without it, the clip sits in a public Blob store at an unguessable URL (unlisted, not access-controlled). The buyer re-reads the report for free by signing `PocketLab unlock` (headers `x-pocketlab-buyer`, `x-pocketlab-timestamp`, `x-pocketlab-signature`).
  - **Recovery.** If a settled payment cannot be stored after 3 attempts, its intent is marked `settled_unrecorded` with the tx hash. `POST /api/admin/reconcile` (bearer) with `{ intentId, txHash? }` checks the Transfer on Celo and replays the stored order; `{ intentId, release: true }` frees an unknown-outcome intent that has no tx hash, after the owner checked on Celoscan that nothing was sent. `GET` lists intents that need attention, including abandoned ones. Both x402 routes set `maxDuration = 60`, below the 3-minute reservation TTL.
- **Browser checkout on `/order`.** A buyer connects a wallet on Celo: the wallet in the browser (an extension, or the MetaMask / Trust Wallet app browser), or **WalletConnect** from plain Chrome or Safari (pick the wallet app, approve there, come back; a QR code on desktop). Phones without a wallet browser also get *Open in MetaMask* / *Open in Trust Wallet* links. WalletConnect asks for Celo mainnet only, has no email or social login, and signs the same EIP-3009 authorization and EIP-191 messages as an injected wallet; while a request waits in the wallet app the page shows *Approve in <wallet>* with a button that reopens it. Then the buyer pays the order in USD₮, USDC or USA₮ (an EIP-3009 authorization the facilitator settles, so no CELO is needed), then under **My orders** unlocks the report, plays the clip, accepts the run (EIP-191 `PocketLab accept`, which triggers the tester payout) and orders the post-fix retest. Without a wallet the page shows the 402 terms for agents.
- **Accept → automatic payout.** `POST /api/orders/[orderId]/accept` with `{ submissionId }`, signed by the buyer (`PocketLab accept`), pays the tester at the address they signed into the Self-gated manifest:
  - USD₮: one Altana session transfer.
  - Local token: Textile FX firm RFQ, Altana approve + swap, then an Altana transfer of the exact amount received.
  - Every call goes through the session key's caps, allowlist and expiry. The payout state (`paid`, `failed`, `partial`, `needs_review`) is stored. Calling accept again retries a payout that failed before broadcasting, or sends only the transfer after a partial swap.
  - **One funded order pays once.** The first accepted submission is locked to the order; any other recording on it is refused with 409. Submissions are re-checked inside the same atomic store update, so two testers racing cannot both land, and a late upload cannot reopen an accepted order. A payout whose result was lost (function timeout) becomes `needs_review` and is never resent automatically.
  - **Self is checked again at payout time.** Right before money moves, the agent re-reads `hasHumanProof` and `isProofFresh` for the tester's agent on the Self registry. A stale proof fails the payout before anything is simulated or sent (`SELF_PROOF_STALE`), and the buyer can accept again once the tester refreshes it.
  - Local-token payouts on Vercel need `TEXTILE_API_KEY` (the keyless TakerControl proof needs the admin key, which never runs on Vercel). The agent wallet must hold USD₮ for the payout: a buyer who pays in USDC or USA₮ funds the wallet in that token.
- **Self Agent ID Sybil gate.** Tester requests must be signed by a Self-registered agent. `SELF_MAX_AGENTS_PER_HUMAN` must be between `2` and `100`. One first-attempt reward is allowed per human nullifier. Responses: `200` allowed, `403` unverified agent, `429` the same human's other agent already took the job.
- **Browser tester flow on `/tester`.** The page creates the tester's agent key in the browser (localStorage, with a "Back up key" button), links it to the tester's wallet (the payout address) and shows the Self Agent ID registration as a QR code on desktop or an "open the Self app" button on a phone (linked mode, `minimumAge: 18`, so a chip passport or an Aadhaar works). It polls `GET /api/self/agent?address=` until the agent is verified on Celo, then signs the submission in the browser with the SDK's own signing functions: multipart up to 4 MB, otherwise a Self-signed Blob upload token, a direct upload and a signed manifest.
- **Textile FX RFQ v2.**
  - USD₮ is converted to cNGN, wARS, wBRL, wMXN, wCOP or IDRX.
  - Requests always send `includeAttribution: false`, so Altana's tag is the only one on the swap.
  - `POST /api/textile/quote` uses the keyless `/rfq/preview`.
  - Settlement needs `TEXTILE_API_KEY` on the server. Without the key, `npm run textile:payout` settles from your machine with a TakerControl proof signed by the local admin key (EIP-712, or `--eip191`).
  - LatAm payouts get a Ripio ramp link.
- **Storage:** see [Storage](#storage).

## Storage

State and recordings live in separate Vercel Blob stores, and every token must differ (the app refuses equal tokens at startup).

- **Private state store** (`POCKETLAB_STATE_BLOB_TOKEN`): holds the app state as `state/pocketlab.json`. Writes are ETag-guarded with up to 3 retries. Without the token, state is written to `.data/` locally, or to ephemeral `/tmp` on Vercel.
- **Private clip store** (`CLIP_BLOB_PRIVATE_TOKEN`, recommended): new recordings are stored with `access: "private"`, both from the multipart upload and from the browser's direct upload for clips over 4 MB (the upload token is issued for this store and the browser uploads with `access: "private"`). Nobody can open a clip by its blob URL. The buyer who paid the unlock gets a playback link `/api/clips/<submissionId>?exp=…&sig=…`: an HMAC-SHA256 over `submissionId|exp` with `CLIP_URL_SECRET` (32+ chars), valid 10 minutes, refused when expired or more than 15 minutes ahead. The route streams the clip with HTTP Range support and `Cache-Control: private, no-store`. Links are minted only by the unlock route, on the paid unlock or the free buyer-signed re-read; `/order` refreshes an expired link once by re-reading the report. Without `CLIP_URL_SECRET`, `/api/clips` answers 503 and private unlocks are refused before payment.
- **Public clip store** (`BLOB_READ_WRITE_TOKEN`, legacy): used for new recordings only while `CLIP_BLOB_PRIVATE_TOKEN` is unset. Clips sit at unguessable URLs: unlisted, not access-controlled. Recordings made before the switch keep working from their public URL until they are migrated.
- **Local** (neither token): clips go to `.data/uploads` and stream from `GET /api/uploads/<id>`.
- **Migrating existing clips:** `npm run clips:migrate` lists the funded submissions with public Blob clips (dry run). `-- --send` copies each into the private store, checks size and SHA-256 against the signed `clipSha256`, and repoints the submission in the state store. `-- --send --delete-public` also deletes each public blob once its private copy is verified; run later, it re-verifies clips migrated by an earlier `--send` and deletes their public blobs. It never prints full blob URLs or tokens.
- **WalletConnect project:** the public Reown project id is `WALLETCONNECT_PROJECT_ID` in `src/lib/celo-config.ts` (no env var). Its domain allowlist in the Reown dashboard (dashboard.reown.com) must contain every origin that serves `/order` (`pocketlab-eight.vercel.app`, and `localhost` for local tests); other origins are refused by the relay.
- `data/verified-mainnet.json` is an optional committed ledger (empty by default) merged into every read.

## Local setup

```bash
npm ci
cp .env.example .env.local   # fill in; .env.local is git-ignored
npm run dev
```

[`.env.example`](.env.example) documents every variable. All of them are server-only; never prefix a secret with `NEXT_PUBLIC_`.

- **Local only, never on Vercel:**
  - `AGENT_PRIVATE_KEY` (Altana admin key)
  - `BUYER_PRIVATE_KEY`
  - `SELF_TESTER_A_KEY` and `SELF_TESTER_B_KEY`
- **On Vercel:**
  - `AGENT_WALLET_ADDRESS`
  - `ALTANA_SESSION_PRIVATE_KEY` (printed once by `altana:setup`)
  - `POCKETLAB_ADMIN_TOKEN` (32+ chars)
  - `POCKETLAB_STATE_BLOB_TOKEN`, `CLIP_BLOB_PRIVATE_TOKEN` and `CLIP_URL_SECRET` (and `BLOB_READ_WRITE_TOKEN` while public clips remain)
  - `X402_API_KEY` and `PAYTO_ADDRESS`
  - optionally `TEXTILE_API_KEY`

### Scripts (`package.json`)

| Command | What it does |
|---|---|
| `npm run dev` / `build` / `start` | Next.js dev server, production build, production server |
| `npm run lint` | ESLint |
| `npm run typecheck` | `next typegen && tsc --noEmit` |
| `npm test` | Node test runner on `tests/**/*.test.ts` (sets the in-memory store itself; works in PowerShell) |
| `npm run check:8004` | Read-only ERC-8004 identity check |
| `npm run check:x402` | Read-only check of the facilitator's supported assets against on-chain metadata |
| `npm run store:diagnose` | Read-only: compares the state blob's API ETag with its download ETags and summarises the document |
| `npm run reputation` | ERC-8004 feedback; dry run, `--send` sends one tagged tx |
| `npm run self:demo` | Signed Self gate requests against `POCKETLAB_URL` (200 / 403 / 429 lanes) |
| `npm run x402:buy` | x402 buyer order, retest or unlock; dry run, `--pay` pays from `BUYER_PRIVATE_KEY`. `--accept <orderId> --submission <id> --send` signs the accept that triggers the tester payout (dry run without `--send`) |
| `npm run tester:submit` | Self-signed clip submission |
| `npm run altana:setup` | Sizes caps from live Textile previews and quotes the grant; `--send` grants the session key, `--sync` pushes it to the deployment |
| `npm run altana:sync` | Pushes the session saved in the local store (and its proofs) to the deployment without granting again; sends no transaction |
| `npm run altana:recover` | `--grant-tx 0x…` rebuilds the session from the grant's on-chain events (needs `ALTANA_SESSION_PRIVATE_KEY`) and stores it; `--sync` pushes it live; sends no transaction |
| `npm run altana:overcap` | Over-cap (or post-revoke) relay simulation with the session key; `--sync` pushes the proof |
| `npm run altana:demo-revoke` | Altana track demo on a **throwaway** session (the live payout session is untouched): `grant` → `use` (tagged) → `overcap` and `offlist` refused → `revoke` → `after` refused. No step argument = quote only; `grant`, `use` and `revoke` send only with `--send` |
| `npm run altana:revoke` | Quotes the revoke; `--send` revokes in one tx, verifies it and captures the post-revoke refusal |
| `npm run textile:payout` | Textile FX preview; `--send` settles swap and payout through the session key |
| `npm run clips:migrate` | Lists funded submissions with public Blob clips (dry run); `--send` copies them to the private clip store, verifies size and SHA-256 and repoints the submissions; `--send --delete-public` also deletes the verified public blobs. Sends no transaction |

Scripts that can move funds are dry runs unless given `--send` (or `--pay`). `--sync` sends verified state to `POST /api/admin/sync`, which re-checks every hash on Celo before saving.

## Verification and tests

```bash
npm run lint    # ESLint, including the repo safety rules in eslint.config.mjs
npm test        # no network calls (RPC, relay, Textile and Blob are injected fakes)
npm run build   # Next.js production build
```

The test files are `admin-sync-store`, `altana-policy`, `attribution`, `auto-payout`, `bench-retests`, `bench-ui-rules`, `blob-state-io`, `clips-migrate`, `format`, `paid-flows`, `private-clips`, `public-privacy`, `release-verdict`, `repo-refs`, `repo-rules`, `self-gate`, `submission-race`, `textile-fx`, `verify-tag-fallback`, `video`, `wallet-links` and `x402-config`. GitHub Actions (`.github/workflows/ci.yml`) runs lint, typecheck, tests and the build on every pull request and every push to `main`.

Repo rules are enforced in code, not prose:
- **ESLint** (`eslint.config.mjs`): no `createWalletClient` outside the tagged factory and the browser signer, no transaction sends from browser code, no `NEXT_PUBLIC_*` reads, no x402 `getDefaultAsset` (it picks USDC).
- **`tests/repo-rules.test.ts`**: the Altana admin client refuses to run on Vercel; every owner script that can move funds is a dry run unless given `--send` or `--pay`; every `npm run` command and relative link in the docs resolves.

Read-only checks against the live app:

```bash
curl -s https://pocketlab-eight.vercel.app/.well-known/agent-card.json
curl -s -X POST https://pocketlab-eight.vercel.app/api/textile/quote \
  -H 'content-type: application/json' -d '{"to":"wBRL","amountUsdt":"2500000"}'
```

## Mainnet proof receipts

Every entry below is filled only after the funded wallet produces a real, verifiable value on Celo mainnet.

| Proof | Value |
|---|---|
| Altana session grant tx | Live session [`0x876f…dbba`](https://celoscan.io/tx/0x876f1911ccdd4967acd0f4c3980a6e02db2d57333248107f6ef8b6956d87dbba): keyId `0x2ae6…95c6`, expires 2026-12-15 19:45 UTC. The first grant [`0xef48…5f3e`](https://celoscan.io/tx/0xef481c2ae78d0436fd9ee9d843326f5e9a06078a5141af2c500913a497f25f3e) is unused (its session key was not saved) |
| ERC-8004 agentId | [`10203`](https://www.8004scan.io/agents/celo/10203), owned by `0xC5635c2803c775eC65D61c6d86B2efF8B2b898bA`; registration tx [`0xf508…eefe`](https://celoscan.io/tx/0xf508cea64db0d2fdd2a6fabec52b1cc2d7e0b80b170e64963b83ef82b58beefe) |
| Self Agent ID | [`252`](https://agent-api.self.xyz/api/agent/info/42220/252) (`SELF_AGENT_ID`); same-human second agent `254`; production tester agent `256` |
| Self Sybil demo run (200 / 403 / 429) | Run 2026-12-03 on production with `npm run self:demo -- --url https://pocketlab-eight.vercel.app --job gate-demo-1203`: #252 → 200, unsigned → 403 `UNVERIFIED_AGENT`, #254 (same human) → 429 `SYBIL_SHARED_HUMAN_LIMIT_EXCEEDED`. Live log: `GET /api/self/test-gate` |
| x402 settlement tx (order) | [`0x4522…8b3f`](https://celoscan.io/tx/0x45223bfc98e1e12704aa27f376cfaa5b86d78f772a8f3ed4ad6dba76de208b3f): 0.01 USD₮ → PayTo, order `case_de660f6d…` |
| x402 settlement tx (unlock) | [`0x30df…4b36`](https://celoscan.io/tx/0x30df02167e239e0775a90624677ed7d82b1c2a489169b4e2445b2e258b6f4b36): 0.01 USD₮ → PayTo |
| Tester payout tx (USD₮, Altana session) | [`0x286c…f21d`](https://celoscan.io/tx/0x286cb731fb957234cb9b1fe0e178840b23b51765a7d0ec660a270bb26367f21d): 0.01 USD₮ → tester `0x610c…0C12` after the buyer accepted a real 17.1 s phone recording (Self #256, pass). Tagged `altana,celo_66e4368ef8c6`, `verifyTx` sender = agent wallet |
| Altana revoke demo (throwaway session, `npm run altana:demo-revoke`, 2026-12-03) | Grant [`0x3416…d137`](https://celoscan.io/tx/0x3416a70011624f6cb2fd84d35805b29c1940c4d60b5ab61166b3798a033fd137) (USD₮ only, 0.02/day, 24 h) → use 0.001 USD₮, tagged `altana,celo_66e4368ef8c6`: [`0x25d0…fc4c`](https://celoscan.io/tx/0x25d044b04c2fa3729ab9316b8a2ce7eef3cacaa4c8aae83f740b5e28e591fc4c) → 0.05 USD₮ refused (`spend_limit_exceeded`) → cNGN call refused (`call_not_permitted`) → **revoke** [`0xb4d9…711b`](https://celoscan.io/tx/0xb4d9703c971a50202755b1d642d806de0f35e145efdf532a7809663e9a1c711b) (`accountHasKey` = false) → same payment with the revoked key refused (key hash unknown). The live payout session stayed active. Grant and revoke are admin actions, which the Altana SDK does not tag |
| Post-fix retest, same human (Run #01 vs Run #02 on the diff bench) | Retest order [`0x1cb7…6767`](https://celoscan.io/tx/0x1cb7406dd8d2cfadbae94efcdf680e916a1dc247ecc0fa5e9dea7fb245786767) (0.009 USD₮) → same Self human (#256) records a 5.9 s pass on a real phone (Android 15 · Chrome 158) → unlock [`0x8f5f…10e2`](https://celoscan.io/tx/0x8f5f84bc4ef0569e84227f82f94498844bce23625b509ff9cc604a8343ec10e2) → accept → payout 0.009 USD₮ [`0xdd38…0359`](https://celoscan.io/tx/0xdd38e7066ae7b45c7b98a6d8dec3db788ff51d8ceb96a66b50c3776a06830359), tagged `altana,celo_66e4368ef8c6` |
| Textile FX payout tx | Pending (needs ≥ 1 USD₮ per swap: Textile's corridor minimum) |

The 2026-12-03 round trip was team-funded (test buyer `0x234d…5c4a`), so it proves the flow and is not counted as independent-user traction.

## License

MIT, see [`LICENSE`](LICENSE). The UI design patterns in `src/app/globals.css` are adapted from the MIT-licensed Ferrow template, which keeps its own copyright. The illustrations are original.

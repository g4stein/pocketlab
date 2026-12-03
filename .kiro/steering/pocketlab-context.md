# PocketLab: project context for agents

Read this before changing code or sending any Celo transaction.

## Git workflow
- Always start from the latest `origin/main` (`git fetch && git switch -c <branch> origin/main`).
- Before pushing, check `gh api "repos/g4stein/pocketlab/pulls?state=all&per_page=20"`. Never push to a branch whose PR is merged or closed.
- Vercel (project `pocketlab`, team `g4stein23-6231`) builds every push. Production `https://pocketlab-eight.vercel.app` deploys from `main`. Previews sit behind Vercel login.

## One agent wallet (do not create another)
- Agent wallet / x402 PayTo / Altana Keystore address: `0xC5635c2803c775eC65D61c6d86B2efF8B2b898bA`
- ERC-8004 agentId: `10203`
- Self Agent ID: `252` (second agent of the same human for the shared-limit demo: `254`)
- Attribution tag: `celo_66e4368ef8c6` (Schema 0 suffix `0x63656c6f5f363665343336386566386336110080218021802180218021802180218021`)
- `0xA52e666d71AE89a6656EE8b04b8Ee032D0a7ea4e` is a **retired test wallet** (ERC-8004 #10232). Do not use it for the entry. See `docs/SDK_NOTES.md` §11.

## Money rules
- The builder has a small budget. Quote every mainnet transaction first (`quoteGrantSession`, `quoteExecute`, `quoteRevokeSession`) and get an explicit "go" before sending.
- Each new Keystore-registered Altana session key costs ~9.7 CELO (twice on a wallet's first grant). Prefer reusing the live session.
- Altana tags only `execute()`. Grant, revoke and the automatic ERC-8004 registration are untagged.

## Deadlines
- Submissions close Mon 7 Dec 2026, 09:00 GMT. Winners are announced 11 Dec.

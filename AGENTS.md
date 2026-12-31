# PocketRisu agent guide

This fork extends [PocketRisu](https://github.com/PocketRisu/PocketRisu) for persistent, character-initiated messaging. The baseline is upstream PocketRisu v1.17.0 at `40851fc9`. Read [README.md](README.md) for architecture, the integration demo, and attribution. Human contribution handling stays in [CONTRIBUTING.md](CONTRIBUTING.md).

## Key areas

- `src/ts/process/*Core.ts` — shared character, request, lorebook, and Hypa memory processing used by both the browser and Node.
- `src/ts/headless/` — Node adapters that run those shared cores without a browser.
- `server/node/` — Node server, scheduler, durable chat writes, change feed, push delivery, and server tests.

When changing shared processing, update the core and both runtimes together. Prefer extending a `*Core.ts` module and its adapters over duplicating logic.

## Environment setup

Use Node.js 24 and pnpm 10.34.1.

```sh
corepack enable
pnpm install --frozen-lockfile
```

Copy settings from `.env.example` only into an untracked `.env`. Headless generation and proactive outreach stay off unless a disposable local run or a test opts in.

Cloud agents should boot from [`.cursor/environment.json`](.cursor/environment.json), which prepares Node 24, Corepack, pnpm 10.34.1, and a frozen install.

## Verification gates

A pull request is ready only after these commands pass:

- `pnpm check`
- `pnpm build`
- `pnpm test`
- `pnpm test:compat`
- `pnpm test:server` when the change touches server code

## Hard invariants

- Use synthetic fixtures only. Tracked files under `test/fixtures/characters/` are synthetic. Do not commit real character cards, backups, or user conversations.
- Never commit secrets, `.env`, user data, `save/`, or local development directories.
- Keep headless and proactive features off by default. `POCKETRISU_HEADLESS_ENABLED` and `POCKETRISU_PROACTIVE_ENABLED` remain false unless a test or an explicit local run opts in.
- Maintain browser/Node parity for character processing and Hypa memory processing.

## Pull requests

- Create a feature branch from `persistent-messaging` and open the pull request against `persistent-messaging`.
- Keep commits small and focused.
- In the pull request summary, cover the changes, the verification commands that ran, and remaining risks.

## Multi-agent workflow

- **Coordination** assigns work, tracks handoffs, and keeps scope stable.
- **Investigation** reports evidence and root cause. It does not land speculative edits.
- **Implementation** keeps the diff scoped to the assignment, runs every required gate, and opens or updates the pull request.
- **Review** audits invariants, browser/Node parity, leak safety, and tests.

Hand off with the branch name, files touched, gate results, and any remaining risk.

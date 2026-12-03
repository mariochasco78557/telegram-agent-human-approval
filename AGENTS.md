# AGENTS.md

Instructions for coding agents working in this repository.

## Commands
- Install: `npm ci --ignore-scripts` (no runtime dependencies; do not add any).
- Check everything: `npm run check` (lint, tests with coverage gate, mock demo).
- One scenario: `npm run demo -- <name>` (files in `mock/scenarios/`).

## Invariants you must not break
1. The model process never gets a write credential or the Telegram token (`src/agent/runner.js` env allowlist).
2. `src/agent/profile.js` is the only place the model argv is built; `assertReadOnlyProfile` must keep failing
   closed. If you add a flag, check it in `claude --help` and add it to `test/fixtures/claude-cli-flags.txt`.
3. Every write goes through a card: guards in `src/proposals.js`, claim and ledger in `src/cards/service.js`.
4. Executors (`src/executors/`) write local files only and must be idempotent by key.
5. Reads of third-party text must taint the turn before reading (`mcp/read-server.js`, `CLEAN_READS`).
6. Dates are computed in the configured IANA zone (`src/quiet.js`), never the host zone.

## Style
- ES modules, JSDoc types, no build step. Plain English in comments and docs; no em dashes.
- Fictional data only ("Riverside Secondary (fictional)", groups `TECH-1A`, `ROBOTICS-2`, `DIGITAL-3`).

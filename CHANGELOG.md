# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses [SemVer](https://semver.org/).

## [0.1.0] - 2026-12-03

### Added
- Long-polling bot with owner allowlist, Bot API method allowlist and persisted offset.
- Read-only `claude -p` profile with fail-closed argv check, flags pinned to CLI 2.1.326.
- Two stdio MCP servers over fictional data: `demo_read` (4 tools) and the credential-less `demo_actions` (3 tools).
- Action socket (0600, per-turn token), taint tracking, code-owned proposal guards.
- Proposal cards with approve, edit, reject, retry, 24 h TTL, crash recovery and an append-only ledger.
- Idempotent executors for notes, deadlines and reply drafts (drafts are never sent).
- Quiet hours with `/quiet`, outbox, metadata-only `OnFailure` alerts.
- Optional privacy bridge for a local pseudonymizer (JSON lines over stdio).
- Hardened systemd units with `LoadCredentialEncrypted=`; user-unit variant.
- Fake Telegram server, scripted model, 11 scenarios, `npm run demo`, 107 tests.
- CI (lint, coverage gate, demo, systemd verify, gitleaks, npm audit), CodeQL, dependabot with cooldown.

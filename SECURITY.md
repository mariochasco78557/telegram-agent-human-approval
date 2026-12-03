# Security policy

## Reporting a vulnerability

Please report it privately through GitHub: **Security > Report a vulnerability** on this repository.
Do not open a public issue. Do not include real tokens, chat ids or personal data in the report.
You can expect a first answer within 7 days.

## Supported versions

Only the latest release on `main` receives fixes.

## What the system handles

- A Telegram bot token (systemd encrypted credential in production; never in the repository).
- The owner's messages, and text written by third parties that the owner forwards or the tools read.
- Local files written after approval (notes, deadlines, reply drafts). Drafts are never sent.

All data in this repository is synthetic.

## Design summary

The model process holds no write credential and cannot send messages. Every change is a card that a human
approves; execution is idempotent and logged in an append-only ledger. Third-party text taints the turn before it
is read. See [docs/threat-model.md](docs/threat-model.md) and [docs/architecture.md](docs/architecture.md).

## Revoking credentials

| Credential | How to revoke |
|---|---|
| Telegram bot token | BotFather: revoke token, then re-encrypt the new one (`deploy/install.md`) |
| Model login or API key | Provider console; log in again as the service |
| Per-turn action token | Expires when the turn ends; nothing to revoke |

Full steps: [docs/incident-runbook.md](docs/incident-runbook.md).

## Repository hygiene

gitleaks runs on the full history in CI with custom rules (`.gitleaks.toml`). Enable GitHub secret scanning and
push protection on any fork. Actions are pinned by commit SHA and the workflow token is read-only.

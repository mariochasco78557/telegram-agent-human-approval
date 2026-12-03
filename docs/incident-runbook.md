# Incident runbook

## Bot token leaked or suspected

1. In Telegram, open BotFather, choose the bot, revoke the token. The old token stops working at once.
2. Encrypt the new one (`deploy/install.md`, step 2) and `sudo systemctl restart tg-agent`.
3. Search logs and backups for the old token's numeric prefix; the scrubber should have removed it.

## Model login or API key leaked

1. Revoke it in the provider console and log in again as the service (`deploy/install.md`, step 3).
2. Set a spend limit and an alert on the new key or account.

## Host compromised

1. Stop the service. Do not rotate secrets from the compromised host.
2. Rebuild from a clean image, reinstall from the repository, then rotate every credential above.
3. Review `state/ledger.jsonl` and `state/sinks/` for writes you did not approve.

## Unexpected card or write

1. `tg-agent cards` lists cards and states. `state/ledger.jsonl` shows every start and commit with timestamps.
2. A tainted card shows its reason on the card. Reject it.

# Install on a Linux host (systemd)

Tested design target: Debian 13 / Ubuntu 24.04, systemd 255 or newer, Node 22.

## 1. Code and config

```bash
sudo install -d -m 0755 /opt/tg-agent /etc/tg-agent
sudo cp -r bin src mcp data package.json /opt/tg-agent/
sudo cp config.example.json /etc/tg-agent/config.json   # set owner.chat_id and owner.user_id
```

Find your ids by sending a message to the bot and reading `getUpdates` once by hand, or with any id bot.
`owner.chat_id` and `owner.user_id` are the same number in a private chat.

## 2. Token as an encrypted credential

The token never goes in `.env`, in the config, or in the unit file.

```bash
sudo install -d -m 0700 /etc/credstore.encrypted
read -rs TOKEN && printf '%s' "$TOKEN" | \
  sudo systemd-creds encrypt --name=telegram-token - /etc/credstore.encrypted/tg-agent.telegram-token
unset TOKEN
```

The app reads `$CREDENTIALS_DIRECTORY/telegram-token`. It refuses a token from the environment unless
`TG_AGENT_MOCK=1`.

Honest note: on a host without a TPM, `systemd-creds` uses a host key in `/var/lib/systemd/credential.secret`.
That protects copies and backups of the credential file. It does not protect against root on the same machine.

## 3. Model CLI

Install the `claude` CLI system-wide (for example `/usr/local/bin/claude`), because `ProtectHome=yes` hides home
directories from the service. Log in once as the service so its state lands in `CLAUDE_CONFIG_DIR`:

```bash
sudo systemd-run --pty -p DynamicUser=yes -p User=tg-agent -p StateDirectory=tg-agent \
  -E CLAUDE_CONFIG_DIR=/var/lib/tg-agent/claude -E HOME=/var/lib/tg-agent claude
```

Trade-off: the model login lives in the service state dir. The model process gets only the allowlisted
environment (`src/agent/runner.js`) and never the Telegram token.

## 4. Enable and check

```bash
sudo cp deploy/systemd/tg-agent.service 'deploy/systemd/tg-agent-alert@.service' /etc/systemd/system/
sudo systemd-analyze verify /etc/systemd/system/tg-agent.service
sudo systemctl daemon-reload && sudo systemctl enable --now tg-agent
systemd-analyze security tg-agent.service | tail -n 3
```

Record the exposure score in `docs/assets/systemd-security.txt`. The target is 3.0 or lower ("OK").
The score in this repository is not filled in yet: it must come from a real host, not from a guess.

## 5. Egress

`IPAddressAllow=` takes addresses, not domain names, and Telegram and the model API change addresses.
If you want an egress allowlist, put an HTTP proxy with a domain allowlist (`api.telegram.org`, the model API)
in front of the service and set `IPAddressDeny=any` plus `IPAddressAllow=` for the proxy only.

## 6. Rotate or revoke

See `docs/incident-runbook.md`.

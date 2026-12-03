# ADR 0001: Long polling with a single consumer

Status: accepted (2026-12)

## Decision
Use `getUpdates` long polling from one process, with the offset persisted to disk and a lock file so a second
instance cannot start. If Telegram reports a webhook for the token, refuse to start instead of deleting it.

## Why
The bot runs on a small home server or VPS without public ingress. Long polling needs only outbound HTTPS.
Deleting a webhook silently could break another deployment of the same token, so the bot stops and says why.

## Rejected
- Webhook: needs a public endpoint, TLS and an always-reachable host.
- Several pollers for availability: Telegram answers 409 and updates get split between consumers.

# ADR 0003: Credential-less action MCP server

Status: accepted (2026-12)

## Decision
The model's process tree holds no write credential. Action tools (`propose_*`) only forward a proposal over a
0600 Unix socket, with a random per-turn token, to the bot. The bot applies guards, creates a card and returns
the real result ("card a1b2c3d4 pending approval" or "rejected: reason").

## Why
If the model is fooled, the worst outcome is a card the owner can reject. Returning the bot's answer verbatim
stops the model from claiming effects that did not happen.

## Rejected
- Write tools inside the MCP server: the model's process could write without a human.
- Letting the bot parse intents from the model's free text: brittle and easy to spoof.

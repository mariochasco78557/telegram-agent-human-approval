# ADR 0002: Zero runtime dependencies

Status: accepted (2026-12)

## Decision
Use only Node 22 built-ins: `fetch`, `node:test`, `node:net`, `node:crypto`, `node:child_process`.

## Why
A single-owner bot does not need a framework. Every dependency is code that runs with access to the token.
The Bot API subset used here is six methods; the MCP subset is four JSON-RPC methods.

## Rejected
- Telegraf or grammY: larger surface and transitive dependencies for features this bot does not use.
- The official MCP SDK: worth it for richer servers; here a 100-line stdio server is easier to audit.

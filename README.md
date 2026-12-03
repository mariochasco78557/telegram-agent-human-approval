<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/banner-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/banner-light.svg">
  <img alt="telegram-agent-human-approval: the model reads, you approve, each change runs exactly once" src="docs/assets/banner-light.svg" width="100%">
</picture>

**A single-owner Telegram agent where the LLM can read but never write: every change becomes a card you approve, edit or reject, executed exactly once.**

[![CI][ci-badge]][ci-url]
[![Node 22+][node-badge]][node-url]
[![Runtime dependencies: 0][deps-badge]](package.json)
[![License: MIT][license-badge]](LICENSE)

[Quickstart](#quickstart) · [How it works](#how-it-works) · [Security controls](#security-controls) · [Docs](docs/architecture.md) · [Limitations](#limitations)

</div>

<p align="center">
  <img src="docs/assets/demo.svg" alt="Output of npm run demo: a question, a proposal card, approval, a double tap answered with already done, an expired card and a forwarded injection attempt that only produces labelled cards" width="90%">
</p>

## Why

An assistant that can change things for you is useful only if a wrong answer, or a message written to fool it,
cannot do damage. This repository shows one way to get there with plain code: the model reads through
allowlisted tools, and every write goes through code-owned guards and a human tap.

- **The model holds no write credential.** Its action tools only forward a proposal to the bot over a local socket.
- **Exactly-once effect.** Double taps, concurrent callbacks and a crash mid-write still produce one write.
- **Injection is contained, not guessed.** Third-party text taints the turn before it is read; tainted cards are labelled and never run on their own.
- **Runs with no keys.** Mock Telegram and a scripted model drive the real MCP servers, socket, card store and ledger.

It is the pattern behind the assistant the author has used daily since September 2026 for his teaching work at a
public secondary school in Navarra, Spain. That system is private. This repository is a clean-room
reimplementation with fictional data ("Riverside Secondary", groups such as `TECH-1A` and `ROBOTICS-2`).

## Quickstart

```bash
git clone https://github.com/mariochasco78557/telegram-agent-human-approval.git && cd telegram-agent-human-approval
npm ci --ignore-scripts
npm run demo        # mock Telegram + mock model, no network, no keys
```

Other commands: `npm test` (107 tests), `npm run check-profile`, `npm run demo -- <scenario>` with any file in
[`mock/scenarios/`](mock/scenarios/). Real deployment: [`deploy/install.md`](deploy/install.md).

## The whole agent profile in one line

The model is started with this argv and nothing else. `assertReadOnlyProfile()` rejects any deviation before
spawning, and a test pins every flag against the output of `claude --help` (CLI 2.1.326).

```text
claude -p --output-format stream-json --verbose --model claude-sonnet-5-5 --setting-sources "" \
  --disable-slash-commands --no-session-persistence --restricted --permission-prompts none \
  --tools Read,Grep,Glob \
  --allowedTools Read,Grep,Glob,mcp__demo_read__<4 read tools>,mcp__demo_actions__<3 propose tools> \
  --disallowedTools Bash,Edit,Write,NotebookEdit,WebFetch,WebSearch,Task,Agent \
  --strict-mcp-config --mcp-config <per-turn file, 0600> --system-prompt <fixed in code> --max-budget-usd 0.5
```

The prompt goes on stdin. The child environment is an allowlist (`PATH`, `HOME`, `LANG`, `TZ`, the model login);
the Telegram token is never in it.

## How it works

```mermaid
flowchart LR
  O([Owner]) -->|message| B[Bot<br/>token + all writes]
  B -->|read-only argv| C[claude -p]
  C <-->|read| R[MCP demo_read<br/>fictional data]
  C -->|propose_*| A[MCP demo_actions<br/>no credentials]
  A -->|0600 socket + turn token| B
  R -.->|taint before<br/>third-party read| B
  B -->|card| O
  O -->|Approve| B
  B -->|CAS + ledger| X[Executor<br/>local files only]
```

1. **Owner allowlist.** Chat id and user id must both match. Anything else is counted and dropped before routing.
2. **Read-only model.** One `claude -p` per message, at most 2 at a time, 10 queued, 120 s timeout, 10 tool calls.
3. **Proposals, not writes.** `propose_note`, `propose_deadline` and `propose_reply_draft` return the bot's real answer.
4. **Cards.** Approve, Edit or Reject, 24 h TTL. Approval is a compare-and-set, then ledger `start`, idempotent write, ledger `commit`.
5. **Quiet hours.** Alerts and other bot-initiated messages wait for the window (Mon-Fri 08:00-20:00, holidays, `/quiet 3h`).

Full sequence diagram: [`docs/architecture.md`](docs/architecture.md#approval-flow).
Card states: [`docs/card-lifecycle.md`](docs/card-lifecycle.md).

<p align="center">
  <img src="docs/assets/approval-card.svg" alt="Hand-drawn illustration of a proposal card in Telegram with Approve, Edit and Reject buttons, fictional data" width="420">
</p>

## Security controls

| Control | Where | Proven by |
|---|---|---|
| Owner allowlist (chat id + user id, private chat) | `src/auth.js` | `auth.test.js`, scenario `stranger` |
| Bot API method allowlist (6 methods) | `src/telegram/api.js` | `api.test.js` |
| Read-only profile, fail closed, flags pinned to the real CLI | `src/agent/profile.js` | `profile.test.js` (17 widening cases) |
| Credential-less action server, 0600 socket, per-turn token | `mcp/action-server.js`, `src/action-socket.js` | `taint.test.js`, `no-write-path.test.js` |
| Code-owned guards on every proposal | `src/proposals.js` | `cards.test.js` |
| Human approval with TTL; exactly-once effect | `src/cards/` | `idempotency.test.js`, scenarios `double-tap`, `crash`, `expiry` |
| Taint tracking for forwarded and third-party text | `mcp/read-server.js`, `src/turn.js` | `taint.test.js`, scenario `tainted` |
| Drafts are saved, never sent; executors have no network path | `src/executors/` | `no-write-path.test.js` (static) |
| Token via `systemd-creds`; scrubbed from logs | `deploy/`, `src/log.js` | `api.test.js` |
| Hardened system unit, metadata-only `OnFailure` alerts | `deploy/systemd/`, `src/alert.js` | `alert.test.js`, CI `systemd-analyze verify` |
| Optional privacy bridge, fails closed | `src/privacy-bridge.js` | `privacy-bridge.test.js`, scenario `privacy` |
| Zero runtime deps, lockfile, `npm ci --ignore-scripts`, pinned actions, gitleaks, CodeQL, dependabot cooldown | `.github/` | CI |

Threat model: [`docs/threat-model.md`](docs/threat-model.md). Reporting: [`SECURITY.md`](SECURITY.md).

## Configuration

`config.example.json` is validated with strict keys: a typo fails at start instead of silently disabling a guard.

| Key | Default | Purpose |
|---|---|---|
| `owner.chat_id`, `owner.user_id` | (required) | The only sender the bot answers |
| `timezone` | `Europe/Madrid` | All date maths, quiet hours and the time given to the model |
| `limits.*` | 2 procs, queue 10, 120 s, 10 tool calls, 3 proposals, 200 calls/day | Cost and runaway caps |
| `cards.ttl_hours` | `24` | Card expiry |
| `autonomy.<type>` | `approve` | `auto` lets clean turns of that type run without a tap; tainted turns always wait |
| `model.name` | `claude-sonnet-5-5` | Any current model id, for example `claude-haiku-5-5` for lower cost |
| `privacy.command` | `null` | argv of a local pseudonymizer, for example `["pseudo", "serve", "--stdio"]` |

Environment: `TG_AGENT_CONFIG`, `TG_AGENT_STATE_DIR`, `TG_AGENT_RUNTIME_DIR` (see [`.env.example`](.env.example)).
The token is read from `$CREDENTIALS_DIRECTORY/telegram-token`; an environment token is accepted only with `TG_AGENT_MOCK=1`.

## What is measured, and what is not

- **Measured in CI, on every push:** 107 tests, including 11 end-to-end scenarios (fake Telegram, scripted model,
  real MCP servers over stdio, real socket, store, ledger and executors), with a coverage gate of 85 % lines and
  75 % branches. Current figures: 98 % lines, 85 % branches.
- **Not measured:** how a real model behaves. The scripted model in `bin/fake-claude.js` follows keyword rules; it
  shows that the plumbing holds even when the model obeys an injection, not that a real model resists one.
- **Not measured:** the `systemd-analyze security` score on a real host. CI prints it; it is not recorded here yet.

## Limitations

- One owner, one process. The exactly-once argument relies on a single writer of `cards.json`.
- Long polling only; the bot refuses to start if a webhook is set.
- The socket does not check the peer uid (Node does not expose `SO_PEERCRED`); file permissions and the per-turn token do that job.
- With the privacy bridge on, the owner's text, the model's answer and proposals are covered. Third-party text read by the MCP server is not redacted in this version.
- `systemd-creds` without a TPM protects copies and backups of the token, not the token against root on the host.
- Text messages only. No voice, photos or files.

## FAQ

<details>
<summary><b>Why not let the model write directly and log everything?</b></summary>

Logs tell you what went wrong afterwards. Here a fooled model can only produce a card that says where its text came from, and nothing happens until you tap.
</details>

<details>
<summary><b>Does it send my data anywhere?</b></summary>

In mock mode, no: everything is local. In live mode, the owner's messages and the tool results go to the model provider through the `claude` CLI, and messages go to Telegram. Use the privacy bridge to replace names with codes before they leave the host.
</details>

<details>
<summary><b>Can I use another model or the Anthropic SDK?</b></summary>

The runner only expects stream-json events on stdout. Another CLI that emits the same events would work behind the same profile check; an SDK adapter would need its own allowlist check.
</details>

## Ecosystem

Sibling repositories (in preparation) share the same style and connect like this:

```mermaid
flowchart LR
  CR[classroom-grading-pipeline<br/>read-only API, rules, radar] -- radar_latest.md<br/>initials only --> TG[telegram-agent-human-approval<br/>owner bot, proposal cards]
  TG -- optional: redact before LLM,<br/>restore after --> PII[llm-pii-pseudonymizer<br/>local, deterministic]
  PII -. same pattern .-> LLM[(LLM: claude -p / Anthropic SDK)]
  TG -- read-only tools --> LLM
```

## Contributing

Issues and pull requests are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md) and run `npm run check` first.
Coding agents: read [AGENTS.md](AGENTS.md).

## License

[MIT](LICENSE) © 2026 Mario Chasco

[ci-badge]: https://img.shields.io/github/actions/workflow/status/mariochasco78557/telegram-agent-human-approval/ci.yml?branch=main&style=flat-square&label=CI
[ci-url]: https://github.com/mariochasco78557/telegram-agent-human-approval/actions/workflows/ci.yml
[node-badge]: https://img.shields.io/badge/node-22%2B-339933?style=flat-square&logo=nodedotjs&logoColor=white
[node-url]: https://nodejs.org/
[deps-badge]: https://img.shields.io/badge/runtime%20deps-0-14b8a6?style=flat-square
[license-badge]: https://img.shields.io/badge/license-MIT-blue?style=flat-square

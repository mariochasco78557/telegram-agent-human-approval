# Architecture

One Node 22 process (the bot) owns every credential and every write. The model runs as a separate
`claude -p` process per message with a read-only profile. It reaches data through two local MCP servers
that hold no credential of their own.

## Components

```mermaid
flowchart LR
  subgraph phone[Owner's phone]
    TG[Telegram app]
  end
  subgraph bot[Bot process: holds the token and all write paths]
    P[Poller<br/>getUpdates, offset on disk] --> A[Auth<br/>owner chat + user id]
    A --> R[Router]
    R --> RUN[Runner<br/>2 procs, queue 10, 120 s]
    R --> CS[Card service<br/>approve / edit / reject]
    SOCK[Action socket<br/>0600, per-turn token] --> G[Guards<br/>validateProposal]
    G --> CS
    CS --> L[(Ledger JSONL<br/>start / commit)]
    CS --> EX[Executors<br/>local files only]
    EX --> SK[(Sinks<br/>notes, deadlines, drafts)]
    Q[Quiet hours + outbox]
  end
  subgraph model[Model process: no credentials]
    C[claude -p<br/>read-only profile]
    MR[MCP demo_read]
    MA[MCP demo_actions]
    C <--> MR
    C <--> MA
  end
  TG <--> P
  RUN -- spawn, prompt on stdin --> C
  MR -- taint before third-party read --> SOCK
  MA -- propose_* --> SOCK
  MR --> D[(data/ fictional<br/>read-only)]
  ALERT[tg-agent-alert@.service] --> Q
```

| Piece | File | Rule it enforces |
|---|---|---|
| Owner allowlist | `src/auth.js` | Chat id and user id must both match, private chat only. Others are counted, never answered. |
| Bot API client | `src/telegram/api.js` | Six methods only. No `deleteWebhook`, no file upload, no forwarding. |
| Poller | `src/telegram/poller.js` | Single consumer. Refuses to start if a webhook is set. 409 is fatal. |
| Read-only profile | `src/agent/profile.js` | `assertReadOnlyProfile(argv)` before every spawn; any extra flag or tool throws `UNSAFE_PROFILE`. |
| Runner | `src/agent/runner.js` | Concurrency 2, queue 10, timeout, tool-call cap, env allowlist, error codes with the real cause. |
| Action socket | `src/action-socket.js` | 0600 file in a 0700 dir, one request at a time, token of a turn in progress only. |
| Guards | `src/proposals.js` | Types, lengths, dates, known groups and contacts. The model gets the rejection reason verbatim. |
| Cards | `src/cards/*` | State machine with TTL, CAS claim, ledger, idempotent sinks. |
| Executors | `src/executors/*` | Local files under one directory. No network, no child process, no send path. |
| Quiet hours | `src/quiet.js`, `src/outbox.js` | Bot-initiated messages wait for the window; owner replies are never delayed. |
| Alerts | `src/alert.js` | Metadata only, once per unit per 6 h, deduped per day. |
| Privacy bridge | `src/privacy-bridge.js` | Optional. Redacts before the model, restores locally. Fails closed. |

## Approval flow

```mermaid
sequenceDiagram
  autonumber
  actor O as Owner
  participant T as Telegram
  participant B as Bot (token, writes)
  participant C as claude -p (read-only)
  participant R as MCP demo_read
  participant A as MCP demo_actions
  participant E as Executor + ledger

  O->>T: "Add a deadline: Robot arm report for ROBOTICS-2 on 2026-12-18"
  T->>B: getUpdates
  B->>B: auth check, daily cap, new turn token
  B->>C: spawn with read-only argv, prompt on stdin
  C->>R: deadlines_upcoming(days=30)
  R-->>C: fictional data
  C->>A: propose_deadline(title, due, group_id)
  A->>B: socket {op: propose, token}
  B->>B: token valid? guards pass? max 3 per turn?
  B->>T: card with [Approve] [Edit] [Reject]
  B-->>A: "card a1b2c3d4 pending approval"
  A-->>C: same text (the real result)
  C-->>B: final answer
  B->>T: answer
  O->>T: taps Approve
  T->>B: callback_query c:a1b2c3d4:a
  B->>B: CAS pending -> executing (fsync)
  B->>E: ledger start, sink write (idempotent), ledger commit
  B->>T: card edited: Done
  O->>T: taps Approve again
  T->>B: callback_query
  B->>T: popup "Already done. Nothing repeated."
```

## Untrusted text

`messages_search` is not in `CLEAN_READS`. Before it reads, the read server asks the bot (over the socket) to
taint the turn and waits for the answer. If that fails, it returns an error and reads nothing. A forwarded
message starts the turn tainted. Every card created in a tainted turn shows a warning and can never run
under `autonomy: auto`.

Third-party text reaches the model inside `<untrusted_text>` tags, with any envelope tags inside it escaped.
That is a mitigation, not a guarantee. The guarantee comes from containment: even a fully fooled model can
only create a labelled card.

## State on disk

| File | Written by | Format |
|---|---|---|
| `state/offset.json` | poller | atomic JSON |
| `state/cards.json` | card store | atomic JSON (temp file, fsync, rename) |
| `state/ledger.jsonl` | card service | append-only, `O_APPEND` + fsync per line |
| `state/sinks/` | executors | notes with `<!-- idem:KEY -->` markers, deadlines keyed by idempotency key, drafts named by key |
| `state/outbox/` | bot and alert unit | one file per queued message |
| `state/quiet.json`, `usage.json`, `alerts.json` | bot / alert unit | atomic JSON |

All files are 0600 in 0700 directories (`UMask=0077` in the unit as well).

See also: [card lifecycle](card-lifecycle.md), [threat model](threat-model.md), [ADRs](adr/).

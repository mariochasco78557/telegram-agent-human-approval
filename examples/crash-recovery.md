# Crash between sink write and ledger commit

Transcript of `npm run demo -- crash` (mock Telegram, mock model, real MCP servers, real card store and ledger). Fictional data; card ids are random per run.

```text
you      > Add a deadline: Lab safety form for TECH-1A on 2026-12-10
  model    tool demo_read.deadlines_upcoming {"days":30,"from":"2026-12-03"}
  model    tool demo_actions.propose_deadline {"title":"Lab safety form","due":"2026-12-10","group_id":"TECH-1A"}
bot      < Proposal c38963a0: Add a deadline
           Title: Lab safety form
           Due: 2026-12-10
           Group: TECH-1A
           
           Key 6e09789cfa73 · expires 2026-12-04 10:00
           Waiting for your decision.
           [ Approve ] [ Edit ] [ Reject ]
bot      < You have 4 deadlines in the next 30 days. I proposed the new one: card c38963a0 pending approval.
you        taps [ Approve ]
  disk     sinks: {"notes":0,"deadlines":1,"drafts":0}

## Process restarted (state kept on disk)
bot        card edited: Waiting for your decision.
           [ Approve ] [ Edit ] [ Reject ]
you        taps [ Approve ]
bot        popup: Approved and executed once.
bot        card edited: Done. (already applied)
  disk     sinks: {"notes":0,"deadlines":1,"drafts":0}
  disk     ledger: 2 start, 1 commit

PASS every check in the scenario held.
```

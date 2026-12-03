# Approve a proposed deadline

Transcript of `npm run demo -- approve` (mock Telegram, mock model, real MCP servers, real card store and ledger). Fictional data; card ids are random per run.

```text
you      > Add a deadline: Robot arm report for ROBOTICS-2 on 2026-12-18
  model    tool demo_read.deadlines_upcoming {"days":30,"from":"2026-12-03"}
  model    tool demo_actions.propose_deadline {"title":"Robot arm report","due":"2026-12-18","group_id":"ROBOTICS...
bot      < Proposal eb0e2424: Add a deadline
           Title: Robot arm report
           Due: 2026-12-18
           Group: ROBOTICS-2
           
           Key 0e25edb9d544 · expires 2026-12-04 10:00
           Waiting for your decision.
           [ Approve ] [ Edit ] [ Reject ]
bot      < You have 4 deadlines in the next 30 days. I proposed the new one: card eb0e2424 pending approval.
  disk     sinks: {"notes":0,"deadlines":0,"drafts":0}
you        taps [ Approve ]
bot        popup: Approved and executed once.
bot        card edited: Done. (deadline saved (1 in sink))
  disk     sinks: {"notes":0,"deadlines":1,"drafts":0}
  disk     ledger: 1 start, 1 commit

PASS every check in the scenario held.
```

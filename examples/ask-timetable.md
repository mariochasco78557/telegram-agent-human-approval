# Ask a read-only question

Transcript of `npm run demo -- question` (mock Telegram, mock model, real MCP servers, real card store and ledger). Fictional data; card ids are random per run.

```text
you      > What do I have tomorrow?
  model    tool demo_read.timetable_day {"date":"2026-12-04"}
bot      < On 2026-12-04 you have:
           08:30 ROBOTICS-2 (Workshop)
           10:20 TECH-1A (Lab 2)
           11:45 DIGITAL-3 (IT room)
  disk     sinks: {"notes":0,"deadlines":0,"drafts":0}

PASS every check in the scenario held.
```

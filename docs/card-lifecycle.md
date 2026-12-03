# Card lifecycle

```mermaid
stateDiagram-v2
  [*] --> pending
  pending --> executing: approve (CAS persisted)
  executing --> done: executor ok + ledger commit
  executing --> error: executor failed
  error --> executing: retry
  error --> rejected
  executing --> pending: crash recovery on start
  pending --> superseded: edit (new card created)
  pending --> rejected
  pending --> expired: TTL 24 h
  done --> [*]
```

- **Id**: 8 random hex characters. Buttons carry `c:<id>:<a|e|r|t>`, asserted to be 64 bytes or fewer.
- **Idempotency key**: `sha256(type + canonical JSON of the payload)`. Shown truncated on the card. Two cards with
  the same payload share the key, so the second one becomes `done` without a second write.
- **Claim**: the transition `pending -> executing` is a synchronous compare-and-set followed by fsync. Two taps
  that arrive together cannot both claim the card.
- **Execution**: ledger `start`, then the executor, then ledger `commit`. Each executor checks its sink first
  (note marker, key in `deadlines.json`, draft file name), so replaying after a crash does nothing new.
- **Crash recovery**: on start, cards left in `executing` go back to `pending` with a "interrupted by a restart"
  line and a fresh TTL. A human taps again; nothing runs on its own after a crash.
- **Expiry**: a periodic tick marks overdue cards `expired` and edits their message. An approval that races the
  tick is also refused, because the claim checks the TTL itself.
- **Edit**: the owner's next message replaces the editable field (note text, deadline title, draft body). The edited
  payload goes through the same guards. Taint is inherited.
- **Autonomy**: `autonomy.<type> = "auto"` lets clean turns run without a tap. Tainted turns always wait for a tap.
  Every type defaults to `approve`.

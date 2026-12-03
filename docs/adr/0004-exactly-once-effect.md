# ADR 0004: Exactly-once effect

Status: accepted (2026-12)

## Decision
Exactly-once effect = at-least-once execution + idempotent sinks + an append-only ledger. The claim is a
synchronous compare-and-set on the card file. Each sink checks for the idempotency key before writing.

## Why
True exactly-once execution is not possible across a crash. Making the effect idempotent is. A crash between
the sink write and the ledger commit is recovered by a human re-approval that writes nothing new.

## Rejected
- Distributed lock or database: overkill for one process and one owner.
- Automatic replay after a crash: a human tap is cheap, and it keeps the system from acting on its own.

# ADR 0005: Tainted turns instead of injection detection

Status: accepted (2026-12)

## Decision
Any forwarded message, or any read outside `CLEAN_READS`, marks the turn as tainted before the text is read.
Tainted proposals are labelled on the card and can never run under `autonomy: auto`.

## Why
Detecting injection text is unreliable. Tracking where text came from is simple and deterministic.

## Rejected
- Classifiers or keyword filters for injection: they miss paraphrases and give false confidence.
- Blocking third-party text entirely: the assistant would lose its main use (summarising messages).

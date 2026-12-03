# ADR 0006: systemd unit with encrypted credentials

Status: accepted (2026-12)

## Decision
Reference deployment is a system unit with `DynamicUser=yes`, `LoadCredentialEncrypted=` for the token and a
hardened sandbox (`ProtectSystem=strict`, empty capability set, syscall filter). A user-unit variant is
documented for hosts where that is not possible (needs systemd 256 or newer for user credentials).

## Why
The token is never stored in plain text on disk or in the environment. Backups of the credential file are useless
without the host key or TPM.

## Rejected
- `.env` file with the token: plain text on disk, ends up in backups and shell history.
- `MemoryDenyWriteExecute=yes`: V8's JIT needs writable and executable pages, so Node crashes.

## Limits
Without a TPM, root on the host can decrypt the credential.

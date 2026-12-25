# 0070. The enterprise packs check plans and carry none out

Status: accepted
Date: 2026-12-25
Changes: [ADR-0028](0028-rattle-antt-verification-backend-and-ts-ipc-bridge.md),
[ADR-0035](0035-shipwright-v10-se3-verified-reference-monitor.md),
[ADR-0036](0036-shipwright-v11-self-compiling-verifier-audited-factory.md),
[ADR-0041](0041-v16-universal-control-plane-enterprise-packs.md)

## Context

An audit looked for code that only its own tests call. It found writers for clusters, data tables and databases,
which reported success by default; a bridge to compiled Rattle programs; a proof repair and a symbolic path
explorer; and a second copy of the isolation of untrusted text. The docs described all of them as working, and
`ops verify` answered `fencedExecution.applied: true` although nothing had been applied anywhere.

## Decision

1. **`ops`, `data` and `migrate` check a plan and never carry it out.** Their writers and ports are removed. The words
   `apply`, `rollback` and `backfill` are refused, and the answer says to use your own tools.
2. **`ops verify` reports the check only.** The demo still shows on the ledger that a stale write is refused.
3. **Unused proof code is removed**: the Rattle bridge (`prove --backend rattle` stays), the Schwarz repair and the
   symbolic explorer. Git keeps them for the day a command needs them.
4. **One isolation of untrusted text**: `src/adapters/agent/untrusted.ts`, which every agent call uses.

The project's owner chose removal over connecting the writers on 2026-12-25.

## Consequences

- GitHub is the only outside system that Shipwright writes to by itself, through one fenced writer (F10).
- A later writer for another system starts with the command that needs it, and with an approval step.

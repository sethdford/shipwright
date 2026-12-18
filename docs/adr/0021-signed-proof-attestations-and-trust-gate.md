# 0021. Cryptographic SLSA ProofReceipt Attestations and 3-Tier Trust Gate

Status: accepted · Date: 2026-12-18

## Context

Unverified CI badges and mutable PR comments can drift behind force-pushes or be spoofed across retries. Autonomous merges require a tamper-evident cryptographic link between a specific patch digest, test output digest, mutation score, diff audit, and merge risk verdict.

## Decision

Every pipeline `ProofReceipt` is wrapped in a canonical **SLSA / in-toto v1 Statement** and signed with **Ed25519** (`node:crypto`, with deterministic HMAC-SHA256 fallback in restricted environments) via `shipwright trust sign|verify|gate`. Merge eligibility is evaluated deterministically against a 3-tier trust policy:

- **Tier 0 (Auto-merge):** low-risk docs/tests/config with valid signature and zero findings.
- **Tier 1 (Guarded auto-merge):** standard source files with valid signature, mutation kill ≥ 80%, and merge-risk verdict `allow`.
- **Tier 2 (Human-gated):** auth, workflows, architecture rules (`tools/arch/`), and security boundaries require explicit human approval.

Any signature mismatch, tampered field, or unreadable attestation fails closed.

## Consequences

- Agents cannot forge or retroactively edit proof evidence after running tests.
- Operators get auditable, reproducible cryptographic provenance for every autonomous PR in CLI (`shipwright trust`) and the Dashboard Frontier Control Plane.

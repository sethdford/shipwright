# Security Policy

Shipwright orchestrates autonomous coding agents against real repositories. Security is enforced structurally by executable fitness rules (`bun run arch`), not by prompt text alone.

## Supported Versions

| Version | Supported |
| --- | --- |
| Latest major version | Yes |
| The major version before it | Security fixes only |
| Older | No. Please [upgrade](docs/UPGRADING.md) |

## Reporting a Vulnerability

**Please do not open a public GitHub issue for security vulnerabilities.**

Use [GitHub Security Advisories](https://github.com/sethdford/shipwright/security/advisories/new) to submit a private report with:

1. Affected component, command, or endpoint.
2. Minimal reproduction steps or proof-of-concept payload.
3. Expected vs. actual trust-boundary behavior.

We acknowledge private reports within 48 hours and coordinate a fix + disclosure timeline before publishing details.

## Architectural Trust Boundaries

Every pull request in Shipwright is automatically gated against these enforced invariants (`bun run arch`):

| Rule / ADR | Guarantee |
| --- | --- |
| **F9 — Zero Agent Privilege** | Coding agents never receive `GH_TOKEN`/`GITHUB_TOKEN`, `bypassPermissions`, or `--dangerously-skip-permissions`. |
| **F10 — Fenced, Idempotent GitHub Writes** | All GitHub mutations flow exclusively through `src/adapters/github/gh-github-writer.ts` with a lease `FenceToken` and `IdempotencyKey`. |
| **ADR-0011 — Patch-Only Handoff** | Agent code crosses into the trusted checkout only as a unified patch judged by diff integrity, scoped blast-radius (`#8993`), and DecisionDiff auditors. |
| **ADR-0006 & ADR-0026 — Sandboxed Execution** | Agents execute in disposable worktrees with scrubbed git history and optional container / MicroVM isolation (`docker`, `podman`, `bwrap`, Firecracker/gVisor/Kata). |
| **ADR-0021 & ADR-0023 — Supply-Chain & Attestation** | Signed SLSA/Ed25519 or keyless Sigstore OIDC `ProofReceipt` envelopes, exploit-gated redteam checks, and SHA-256 lockfile pinning for skills and MCP manifests. |
| **ADR-0030 — Formal Safeguards** | Live Z3 SpecGuard anti-vacuity & Spec-Lock, PatchGuard 10-CVE symbolic verification, BFT-SpecGuard asymmetric deterministic veto, structural `<UNTRUSTED_DATA>` turn isolation (`#8995`), and model-family decorrelation (`#8994`). |
| **ADR-0031 — `<250`-LOC PCC Merge Kernel & Webhooks** | `246`-LOC zero-dependency Proof-Carrying Change merge kernel (`pcc-kernel.ts`) mathematically proved bypass-free by live Z3 theorem `PCC-001` (`6/6`), spec-first Review-by-Exception gating (`shipwright exception`), and fail-closed `X-Hub-Signature-256` HMAC-SHA256 webhook verification (`POST /api/webhook/github`). |
| **Dashboard Exposure & RBAC** | Default role is `viewer`; all mutating routes enforce RBAC; externally bound dashboards refuse PAT sign-in and require GitHub OAuth ([`docs/dashboard-exposure.md`](docs/dashboard-exposure.md)). |

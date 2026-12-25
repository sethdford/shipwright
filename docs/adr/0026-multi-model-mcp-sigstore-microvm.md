# 0026. Multi-Model Routing, Native MCP Server, Keyless Sigstore, OTLP Canary Rollback, and MicroVM Sandboxes

Status: accepted · Date: 2026-12-18
Corrected by: [ADR-0076](0076-a-control-acts-on-the-run-or-says-that-it-cannot.md): nothing is rolled back or mitigated by itself

## Context

An enterprise autonomous code factory must not depend on a single LLM provider, single-model self-review, static local signing keys, manual post-deploy rollbacks, or soft process-level sandboxes. It also must expose its durable control plane natively to external IDEs and agent clients over MCP and A2A v1.0 streaming, and operate its dashboard identically over embedded SQLite (`M1/M2`) and shared PostgreSQL (`M3`).

## Decision

1. **Multi-Provider `AgentRunner` & Cross-Family Adversarial Review (`shipwright model-route`):** `src/contexts/intelligence/domain/model-router.ts` defines a provider-agnostic model catalog spanning Anthropic, OpenAI, Google Gemini, and local OpenAI-compatible runtimes (vLLM/Ollama). `selectModelForStage` routes stages by ROI telemetry and capability class, `selectCrossFamilyReviewer` guarantees the review model comes from an independent provider family, and `MultiModelRouterRunner` (`src/adapters/agent/multi-model-runner.ts`) handles transient/429 failover with `OpenAiCompatibleAgentRunner` while preserving F9 privilege scrubbing.
2. **Native Shipwright MCP Server (`shipwright mcp-server`) & Bidirectional A2A v1.0 SSE:** `src/contexts/integrations/domain/mcp-server.ts` exposes Shipwright's durable queue, journals, trust receipts, ROI, and model routing over JSON-RPC 2.0 MCP (`2025-03-26`). `dashboard/services/a2a-tasks.ts` adds `tasks/sendSubscribe` SSE streaming, and `src/adapters/a2a/http-a2a-client.ts` delegates outbound A2A tasks with SSRF host validation and fenced budget headers (`X-Shipwright-Fence-Token`, `X-Shipwright-Max-Budget-Usd`).
3. **Keyless Sigstore/Fulcio OIDC + Rekor Bundles:** `src/adapters/delivery/sigstore-bundle.ts` wraps SLSA/in-toto `ProofReceipt` envelopes in Sigstore v0.3 DSSE bundles with Fulcio OIDC certificate chains and Rekor transparency log verification alongside local Ed25519 signing.
4. **Live OTLP/HTTP Trace Ingest & Autonomous Canary SLO Rollback:** `dashboard/services/otlp-ingest.ts` ingests OTLP/HTTP `resourceSpans` at `POST /api/otlp/v1/traces`, tracks rolling canary error-rate and p99 latency budgets (`GET /api/otlp/canary-status`), and trips fail-closed rollback signals when SLO thresholds breach.
5. **MicroVM Sandbox Profiles & M3 Postgres Dashboard Parity:** `src/adapters/agent/microvm-sandbox.ts` builds zero-shell argv profiles for Firecracker, gVisor (`runsc`), and Kata (`kata-runtime`) with F9 token scrubbing. `dashboard/services/postgres-durability-reader.ts` and `dashboard/services/hitl-control.ts` provide live M3 Postgres dashboard reads, interactive HITL control actions (`POST /api/frontier/hitl`), and SSE trace streaming (`GET /api/frontier/trace-stream`), validated in CI against live `postgres:16-alpine` (`.github/workflows/m3-postgres-e2e.yml`).

## Consequences

- Teams gain provider resilience, uncorrelated cross-family code review, and hardware/kernel-level MicroVM isolation without breaking F1–F12 fitness rules.
- External IDEs and agents interoperate natively via both MCP and streaming A2A v1.0, and production OTLP traces directly drive canary SLO rollback decisions.

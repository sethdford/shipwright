# 0024. Linux Foundation A2A v1.0 Protocol and Per-Model ROI Attribution

Status: accepted, task lifecycle superseded by [ADR-0071](0071-a-task-of-another-agent-is-an-issue.md) · Date: 2026-12-18

## Context

Autonomous software factories increasingly collaborate with external orchestrators, IDE agents, and multi-repo fleets. Proprietary HTTP endpoints hinder interoperability, and aggregate token spend hides which model tiers actually deliver low-rework merged PRs.

## Decision

1. **A2A v1.0 Discovery & Task Lifecycle:** Shipwright publishes a Linux Foundation **A2A `1.0.0`** Agent Card at `GET /.well-known/agent.json` (and `shipwright agent-card`) with a SHA-256 `cardIntegrity` digest and exposes JSON-RPC 2.0 `tasks/send`, `tasks/get`, and `tasks/cancel` at `POST /a2a` governed by the dashboard's `intervene` authorization tier (`dashboard/services/a2a-tasks.ts`, `dashboard/services/route-authz.ts`).
2. **Per-Model ROI Attribution:** `shipwright roi` and `GET /api/roi` compute per-model Cost per Merged PR, First-Pass Merge Rate, Rework Rate, Average Mutation Kill %, Risk Grade (`A`–`F`), and concrete routing recommendations (`src/contexts/observability/domain/model-roi.ts`).

## Consequences

- Any A2A v1.0-compliant client can discover Shipwright's capabilities, verify card integrity, and dispatch tasks securely.
- Model routing shifts from guesswork to auditable cost-per-merged-PR economics.

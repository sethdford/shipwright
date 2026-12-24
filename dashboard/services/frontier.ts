/** Dashboard service for Per-Model ROI attribution (/api/roi) and A2A v1.0 Agent Card (/.well-known/agent.json). */
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export interface DashboardModelRoiRow {
  readonly model: string;
  readonly runs: number;
  readonly merged: number;
  readonly failed: number;
  readonly reworkCount: number;
  readonly firstPassMergeRatePct: number;
  readonly reworkRatePct: number;
  readonly totalCostUsd: number;
  readonly costPerMergedPrUsd: number | null;
  readonly avgMutationKillPct: number | null;
  readonly riskGrade: "A" | "B" | "C" | "D" | "F" | null;
}

export interface DashboardRoiSummary {
  readonly schema: 1;
  readonly windowDays: number;
  readonly generatedAt: string;
  readonly totalRuns: number;
  readonly totalMerged: number;
  readonly totalCostUsd: number;
  readonly blendedCostPerMergedPrUsd: number | null;
  readonly models: readonly DashboardModelRoiRow[];
  readonly recommendations: readonly string[];
}

interface RawEvent {
  type?: string;
  ts?: string;
  ts_epoch?: number;
  model?: string;
  result?: string;
  outcome?: string;
  cost_usd?: number;
  costUsd?: number;
  amount_usd?: number;
  self_heal_cycles?: number;
  iteration?: number;
  scorePct?: number;
  mutation_score_pct?: number;
}

const r1 = (n: number) => Math.round(n * 10) / 10;
const r2 = (n: number) => Math.round(n * 100) / 100;

function eventEpoch(ev: RawEvent): number {
  if (typeof ev.ts_epoch === "number") return ev.ts_epoch;
  if (typeof ev.ts === "string") {
    const ms = Date.parse(ev.ts);
    if (!Number.isNaN(ms)) return Math.floor(ms / 1000);
  }
  return 0;
}

function gradeRow(firstPass: number, rework: number, mut: number | null): DashboardModelRoiRow["riskGrade"] {
  const mutOk = mut === null || mut >= 70;
  if (firstPass >= 85 && rework <= 10 && mutOk) return "A";
  if (firstPass >= 75 && rework <= 20) return "B";
  if (firstPass >= 60 && rework <= 35) return "C";
  if (firstPass >= 40) return "D";
  return "F";
}

interface RawBucket {
  runs: number;
  merged: number;
  failed: number;
  rework: number;
  cost: number;
  mSum: number;
  mN: number;
}

function accumulateRawEvents(events: readonly RawEvent[], cutoff: number): Map<string, RawBucket> {
  const map = new Map<string, RawBucket>();
  const get = (m: string) => {
    let b = map.get(m);
    if (!b) {
      b = { runs: 0, merged: 0, failed: 0, rework: 0, cost: 0, mSum: 0, mN: 0 };
      map.set(m, b);
    }
    return b;
  };
  for (const ev of events) {
    if (eventEpoch(ev) < cutoff) continue;
    const model = (typeof ev.model === "string" ? ev.model : "default").trim() || "default";
    const cost = Number(ev.costUsd ?? ev.cost_usd ?? ev.amount_usd ?? 0) || 0;
    if (ev.type === "pipeline.completed") {
      const b = get(model);
      b.runs++;
      // A run that ended well with its PR still open, or with none, has merged nothing.
      if (ev.outcome === "merged" || ev.result === "merged") b.merged++;
      else if (ev.result !== "success") b.failed++;
      if ((ev.self_heal_cycles ?? 0) > 0 || (ev.iteration ?? 1) > 1) b.rework++;
      b.cost += cost;
    } else if (ev.type === "cost.recorded" || ev.type === "token.cost") {
      get(model).cost += cost;
    } else if (ev.type === "quality.mutation_run") {
      const score = ev.scorePct ?? ev.mutation_score_pct;
      if (typeof score === "number") {
        const b = get(model);
        b.mSum += score;
        b.mN++;
      }
    }
  }
  return map;
}

function toRoiRows(map: Map<string, RawBucket>): DashboardModelRoiRow[] {
  return Array.from(map.entries())
    .sort((a, b) => b[1].runs - a[1].runs)
    .map(([model, b]) => {
      const firstPass = b.runs > 0 ? r1((b.merged / b.runs) * 100) : 0;
      const rework = b.runs > 0 ? r1((b.rework / b.runs) * 100) : 0;
      const mut = b.mN > 0 ? r1(b.mSum / b.mN) : null;
      return {
        model,
        runs: b.runs,
        merged: b.merged,
        failed: b.failed,
        reworkCount: b.rework,
        firstPassMergeRatePct: firstPass,
        reworkRatePct: rework,
        totalCostUsd: r2(b.cost),
        costPerMergedPrUsd: b.merged > 0 ? r2(b.cost / b.merged) : null,
        avgMutationKillPct: mut,
        riskGrade: b.runs > 0 ? gradeRow(firstPass, rework, mut) : null,
      };
    });
}

function readRawEvents(home: string): RawEvent[] {
  const eventsPath = join(home, ".shipwright", "events.jsonl");
  if (!existsSync(eventsPath)) return [];
  const events: RawEvent[] = [];
  for (const line of readFileSync(eventsPath, "utf8").split("\n")) {
    const t = line.trim();
    if (!t) continue;
    try {
      events.push(JSON.parse(t) as RawEvent);
    } catch {
      // Ignore malformed JSONL line
    }
  }
  return events;
}

function buildDashboardRecommendations(models: readonly DashboardModelRoiRow[]): string[] {
  const priced = models.filter((m) => m.costPerMergedPrUsd !== null && m.merged >= 2);
  if (priced.length < 2) return [];
  const sorted = [...priced].sort((a, b) => (a.costPerMergedPrUsd ?? 0) - (b.costPerMergedPrUsd ?? 0));
  const best = sorted[0];
  const priciest = sorted[sorted.length - 1];
  if (
    best &&
    priciest &&
    best.firstPassMergeRatePct >= 80 &&
    (priciest.costPerMergedPrUsd ?? 0) >= (best.costPerMergedPrUsd ?? 0) * 1.8
  ) {
    return [
      `Shift routine stages from '${priciest.model}' ($${priciest.costPerMergedPrUsd}/PR) to '${best.model}' ($${best.costPerMergedPrUsd}/PR).`,
    ];
  }
  return [];
}

export function loadModelRoiSummary(home: string, windowDays: number, now = new Date()): DashboardRoiSummary {
  const cutoff = Math.floor(now.getTime() / 1000) - windowDays * 86_400;
  const models = toRoiRows(accumulateRawEvents(readRawEvents(home), cutoff));
  const totalRuns = models.reduce((s, m) => s + m.runs, 0);
  const totalMerged = models.reduce((s, m) => s + m.merged, 0);
  const totalCostUsd = r2(models.reduce((s, m) => s + m.totalCostUsd, 0));
  return {
    schema: 1,
    windowDays,
    generatedAt: now.toISOString().replace(/\.\d{3}Z$/, "Z"),
    totalRuns,
    totalMerged,
    totalCostUsd,
    blendedCostPerMergedPrUsd: totalMerged > 0 ? r2(totalCostUsd / totalMerged) : null,
    models,
    recommendations: buildDashboardRecommendations(models),
  };
}

export function buildDashboardAgentCard(origin: string, version = "5.0.0") {
  const baseUrl = origin.replace(/\/+$/, "");
  const core = {
    protocolVersion: "1.0.0",
    name: "Shipwright Autonomous Software Factory",
    description:
      "Crash-safe, sandboxed, verification-first autonomous engineering factory with SLSA signed attestations, exploit-gated security, DST-verified durability, diff-scoped mutation testing, and per-model ROI attribution.",
    version,
    url: baseUrl,
    rpcEndpoint: `${baseUrl}/a2a`,
    provider: { organization: "Shipwright", url: "https://github.com/sethdford/shipwright" },
    capabilities: {
      streaming: true,
      pushNotifications: false,
      stateTransitionHistory: true,
      fencedSideEffects: true,
      sandboxedExecution: true,
      signedAttestations: true,
    },
    authentication: { schemes: ["bearer"] },
    defaultInputModes: ["application/json", "text/plain"],
    defaultOutputModes: ["application/json", "text/markdown"],
    skills: [
      { id: "spec-check", name: "Pre-Code Specification Verifier & Property Synthesizer", tags: ["planning", "verification"] },
      { id: "triage-and-decompose", name: "Issue Triage & Parallel DAG Planner", tags: ["planning", "dag"] },
      { id: "autonomous-pipeline", name: "Durable Delivery Pipeline", tags: ["delivery", "autonomous"] },
      { id: "mutate", name: "Diff-Scoped Mutation Testing Gate", tags: ["quality", "mutation"] },
      { id: "diff-verify", name: "Differential Behavior Prover", tags: ["quality", "differential"] },
      { id: "trust-attestation", name: "SLSA/in-toto Signed ProofReceipt & Trust Gate", tags: ["delivery", "slsa", "trust"] },
      { id: "exploit-redteam", name: "Exploit-Gated Security Verifier & MCP Pinning", tags: ["security", "redteam"] },
      { id: "model-roi", name: "Per-Model ROI & Risk Attribution", tags: ["observability", "roi"] },
    ],
  };
  const digest = createHash("sha256").update(JSON.stringify(core)).digest("hex");
  return { ...core, cardIntegrity: { alg: "sha256", digest } };
}

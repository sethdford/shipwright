/**
 * Shipwright v9.0 Pillar 5 (Counterfactual Multi-Agent Credit Assignment & ToM-SWE):
 * F2 application handler for `shipwright trace blame (--demo | --file <spans.json>) [--json]`.
 */
import type { WorkspaceStore } from "../../../shared/kernel/ports";
import { assignCounterfactualCredit, type CausalSpan } from "../domain/counterfactual-blame";
import { buildMaintainerProfile, scorePrTasteAlignment } from "../domain/maintainer-taste";

export interface BlameCliIO {
  out(text: string): void;
  err(text: string): void;
}

const DEMO_SPANS: readonly CausalSpan[] = [
  {
    spanId: "plan",
    stage: "plan",
    actor: "planner",
    modelFamily: "claude",
    tool: "spec",
    targetPath: "spec.md",
    outcome: "ok",
    anomalyScore: 0.05,
  },
  {
    spanId: "build",
    parentSpanId: "plan",
    stage: "build",
    actor: "builder",
    modelFamily: "sonnet",
    tool: "patch",
    targetPath: "src/auth.ts",
    outcome: "warn",
    anomalyScore: 0.82,
  },
  {
    spanId: "canary",
    parentSpanId: "build",
    stage: "canary",
    actor: "deployer",
    modelFamily: "deterministic",
    tool: "rollout",
    targetPath: "prod",
    outcome: "error",
    anomalyScore: 0.4,
  },
];

async function recordBlameTelemetry(ws: WorkspaceStore): Promise<void> {
  const path = `${ws.home}/.shipwright/v9-telemetry.json`;
  let prev: Record<string, unknown> = {};
  try {
    const raw = await ws.readText(path);
    if (raw) prev = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    prev = {};
  }
  const next = {
    ...prev,
    counterfactualReports: (Number(prev.counterfactualReports ?? 0) || 0) + 1,
    lastUpdatedAt: new Date().toISOString(),
  };
  await ws.writeText(path, `${JSON.stringify(next, null, 2)}\n`).catch(() => {});
}

async function loadBlameInput(
  args: readonly string[],
  ws: WorkspaceStore,
  io: BlameCliIO,
): Promise<{
  readonly incidentId: string;
  readonly failedSpanId: string;
  readonly spans: readonly CausalSpan[];
} | null> {
  if (args.includes("--demo")) {
    return { incidentId: "demo-inc", failedSpanId: "canary", spans: DEMO_SPANS };
  }
  const idx = args.indexOf("--file");
  const file = idx >= 0 ? args[idx + 1] : undefined;
  if (!file) {
    io.err("Usage: shipwright trace blame (--demo | --file <spans.json>) [--json]\n");
    return null;
  }
  const raw = await ws.readText(file);
  if (raw === null) {
    io.err(`Spans file not found: ${file}\n`);
    return null;
  }
  const parsed = JSON.parse(raw) as {
    incidentId?: string;
    failedSpanId?: string;
    spans?: CausalSpan[];
  };
  const spans = Array.isArray(parsed.spans) ? parsed.spans : [];
  return {
    incidentId: parsed.incidentId ?? "inc-1",
    failedSpanId: parsed.failedSpanId ?? spans.at(-1)?.spanId ?? "unknown",
    spans,
  };
}

/** Runs `shipwright trace blame` and updates live v9 telemetry. */
export async function runTraceBlameCommand(
  args: readonly string[],
  ws: WorkspaceStore,
  io: BlameCliIO,
): Promise<number> {
  const loaded = await loadBlameInput(args, ws, io);
  if (!loaded) return 1;
  const blame = assignCounterfactualCredit(loaded.incidentId, loaded.spans, loaded.failedSpanId);
  const profile = buildMaintainerProfile("shipwright", [
    {
      prId: "baseline",
      acceptedNamingStyle: "camel",
      maxPreferredDiffLines: 300,
      requiresAdrOnArchChange: true,
      rejectedPatterns: ["any-cast"],
    },
  ]);
  const taste = scorePrTasteAlignment(profile, {
    diffLines: 140,
    namingStyle: "camel",
    touchesArchitecture: false,
    includesAdr: false,
    detectedPatterns: [],
  });
  await recordBlameTelemetry(ws);
  const payload = { schema: 1, blame, maintainerTaste: taste };
  io.out(
    args.includes("--json")
      ? `${JSON.stringify(payload, null, 2)}\n`
      : `Counterfactual Blame (${blame.incidentId}): rootCause=${blame.rootCauseSpanId} target=${blame.recommendedFeedbackTarget} taste=${taste.score}/100\n`,
  );
  return 0;
}

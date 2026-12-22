/**
 * Wave E2: `shipwright sre` use case — Universal Event Trigger triage,
 * reversible mitigation planning, root-cause localization, and holdout repro synthesis.
 */

import type { WorkspaceStore } from "../../../shared/kernel/ports";
import {
  buildSreRemediationPlan,
  normalizeTriggerPayload,
  planReversibleMitigation,
  type SreRemediationPlan,
} from "../domain/sre-incident";

export interface SreIO {
  out(text: string): void;
  err(text: string): void;
}

export type SreSubcommand = "triage" | "mitigate" | "heal" | "status" | "help";

export interface SreArgs {
  readonly sub: SreSubcommand;
  readonly inputFile?: string;
  readonly service?: string;
  readonly title?: string;
  readonly source?: string;
  readonly errorRatePct?: number;
  readonly sloThresholdPct?: number;
  readonly writeRepro?: string;
  readonly json: boolean;
}

const HELP_TEXT = [
  "Usage: shipwright sre <triage|mitigate|heal|status> [options]",
  "",
  "Autonomous SRE & Universal Event Trigger loop (OTLP SLO, PagerDuty, CI, CVE, Webhook).",
  "",
  "Options:",
  "  --input <path>        JSON incident / OTLP trigger payload file",
  "  --service <name>      Target service name (inline trigger)",
  "  --title <text>        Incident summary (inline trigger)",
  "  --source <type>       otlp_slo | pagerduty | github_ci | cve_advisory | webhook",
  "  --error-pct <n>       Observed error rate percent (for OTLP SLO breach)",
  "  --slo-pct <n>         SLO error rate threshold percent (default 5)",
  "  --write-repro <path>  Write synthesized bun:test holdout reproducer to path",
  "  --json                Emit machine-readable JSON remediation plan",
].join("\n");

function subFor(first: string | undefined): SreSubcommand {
  if (first === "triage" || first === "mitigate" || first === "heal" || first === "status")
    return first;
  if (first === "--help" || first === "-h" || first === "help" || !first) return "help";
  return "triage";
}

export function parseSreArgs(argv: readonly string[]): SreArgs {
  const first = argv[0];
  const sub: SreSubcommand = subFor(first);
  const rest = first === sub ? argv.slice(1) : argv;
  let inputFile: string | undefined;
  let service: string | undefined;
  let title: string | undefined;
  let source: string | undefined;
  let errorRatePct: number | undefined;
  let sloThresholdPct: number | undefined;
  let writeRepro: string | undefined;
  let json = false;
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a === "--json") json = true;
    else if (a === "--input" && rest[i + 1]) inputFile = rest[++i];
    else if (a === "--service" && rest[i + 1]) service = rest[++i];
    else if (a === "--title" && rest[i + 1]) title = rest[++i];
    else if (a === "--source" && rest[i + 1]) source = rest[++i];
    else if (a === "--error-pct" && rest[i + 1]) errorRatePct = Number(rest[++i]);
    else if (a === "--slo-pct" && rest[i + 1]) sloThresholdPct = Number(rest[++i]);
    else if (a === "--write-repro" && rest[i + 1]) writeRepro = rest[++i];
  }
  return {
    sub,
    inputFile,
    service,
    title,
    source,
    errorRatePct,
    sloThresholdPct,
    writeRepro,
    json,
  };
}

async function loadRawPayload(args: SreArgs, ws: WorkspaceStore): Promise<unknown> {
  if (args.inputFile) {
    return JSON.parse((await ws.readText(args.inputFile)) ?? "");
  }
  return {
    source: args.source ?? (args.errorRatePct !== undefined ? "otlp_slo" : "webhook"),
    service: args.service ?? "shipwright-core",
    title: args.title ?? `Error rate ${args.errorRatePct}%`,
    errorRatePct: args.errorRatePct,
    sloThresholdPct: args.sloThresholdPct ?? 5,
  };
}

async function readRecentGitFiles(ws: WorkspaceStore): Promise<string[]> {
  const res = await ws.run(["git", "log", "--name-only", "--pretty=format:", "-n", "8"]);
  if (res.exitCode !== 0) return [];
  const seen = new Set<string>();
  for (const line of res.stdout.split("\n")) {
    const t = line.trim();
    if (t) seen.add(t);
  }
  return [...seen].slice(0, 20);
}

function formatHumanPlan(plan: SreRemediationPlan): string {
  const top = plan.rootCauseCandidates[0]?.path ?? "unknown";
  return [
    `SRE Incident ${plan.incident.id} [${plan.incident.severity}] (${plan.incident.source})`,
    `  Service:    ${plan.incident.service}`,
    `  Title:      ${plan.incident.title}`,
    `  Mitigation: ${plan.mitigation.action} (reversible=${plan.mitigation.reversible}, key=${plan.mitigation.idempotencyKey})`,
    `  Top Cause:  ${top}`,
    `  Repro Test: ${plan.reproTestPath}`,
  ].join("\n");
}

function writeSreStatus(json: boolean, io: SreIO): number {
  const status = {
    schema: 1,
    triggers: ["otlp_slo", "pagerduty", "github_ci", "cve_advisory", "webhook"],
    dashboardEndpoint: "/api/sre/trigger",
    fencedMitigation: true,
  };
  io.out(
    json
      ? `${JSON.stringify(status, null, 2)}\n`
      : "Autonomous SRE ready — triggers: otlp_slo, pagerduty, github_ci, cve_advisory, webhook\n",
  );
  return 0;
}

export async function runSre(
  argv: readonly string[],
  ws: WorkspaceStore,
  io: SreIO,
  nowIso = "2026-01-01T00:00:00.000Z",
): Promise<number> {
  const args = parseSreArgs(argv);
  if (args.sub === "help") {
    io.out(`${HELP_TEXT}\n`);
    return 0;
  }
  if (args.sub === "status") return writeSreStatus(args.json, io);
  if (!args.inputFile && !args.title && args.errorRatePct === undefined) {
    io.err(`✗ sre ${args.sub}: pass --input, --title or --error-pct\n`);
    return 2;
  }
  let payload: unknown;
  try {
    payload = await loadRawPayload(args, ws);
  } catch {
    io.err(`✗ sre ${args.sub}: ${args.inputFile} is not a readable JSON file\n`);
    return 2;
  }
  const incident = normalizeTriggerPayload(payload, nowIso);
  if (args.sub === "mitigate") {
    const mitigation = planReversibleMitigation(incident);
    io.out(
      args.json
        ? `${JSON.stringify({ incident, mitigation }, null, 2)}\n`
        : `Mitigation [${mitigation.action}] key=${mitigation.idempotencyKey}: ${mitigation.reason}\n`,
    );
    return 0;
  }
  const plan = buildSreRemediationPlan(incident, await readRecentGitFiles(ws));
  if (args.sub === "heal" && args.writeRepro)
    await ws.writeText(args.writeRepro, plan.reproTestCode);
  io.out(args.json ? `${JSON.stringify(plan, null, 2)}\n` : `${formatHumanPlan(plan)}\n`);
  return 0;
}

/** Application use case for `shipwright self-play` — SAGE 4-Agent Self-Play (F2). */
import type { WorkspaceStore } from "../../../shared/kernel/ports";
import {
  guardCurriculumDrift,
  renderSelfPlayReport,
  runSelfPlaySession,
  type SelfPlayDomain,
  type SelfPlayEvaluator,
  type SelfPlaySessionReport,
} from "../domain/self-play";

export interface SelfPlayIO {
  out(line: string): void;
  err(line: string): void;
}

export interface SelfPlayDeps {
  readonly evaluate: SelfPlayEvaluator;
  readonly workspace?: WorkspaceStore;
}

export interface PersistedDomainCurriculum {
  readonly difficulty: number;
  readonly rounds: number;
  readonly passed: number;
  readonly passRatePct: number;
}

export interface PersistedSelfPlayState {
  readonly schema: 1;
  readonly updatedAt: string;
  readonly totalSessions: number;
  readonly totalRounds: number;
  readonly totalPassed: number;
  readonly overallPassRatePct: number;
  readonly byDomain: Readonly<Partial<Record<SelfPlayDomain, PersistedDomainCurriculum>>>;
  readonly lastReport: SelfPlaySessionReport;
}

const HELP_TEXT = [
  "shipwright self-play — SAGE 4-Agent Adversarial Self-Play & Curriculum Drift Guard",
  "",
  "USAGE",
  "  shipwright self-play run [--domain delivery|quality|governance|security] [--difficulty 1..10] [--rounds N] [--json]",
  "  shipwright self-play curriculum [--difficulty 1..10] [--pass-rate 0..100] [--json]",
].join("\n");

function flagVal(args: readonly string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : undefined;
}

function parseDomain(raw: string | undefined): SelfPlayDomain {
  if (raw === "delivery" || raw === "quality" || raw === "governance" || raw === "security") {
    return raw;
  }
  return "governance";
}

function stateFilePath(ws: WorkspaceStore): string {
  return `${ws.home}/.shipwright/self-play-state.json`;
}

async function loadState(ws: WorkspaceStore | undefined): Promise<PersistedSelfPlayState | null> {
  if (!ws) return null;
  const raw = await ws.readText(stateFilePath(ws));
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<PersistedSelfPlayState>;
    if (parsed.schema === 1 && typeof parsed.totalRounds === "number") {
      return parsed as PersistedSelfPlayState;
    }
  } catch {
    // ignore corrupt state file
  }
  return null;
}

async function persistState(
  ws: WorkspaceStore | undefined,
  prev: PersistedSelfPlayState | null,
  report: SelfPlaySessionReport,
): Promise<void> {
  if (!ws) return;
  const totalSessions = (prev?.totalSessions ?? 0) + 1;
  const totalRounds = (prev?.totalRounds ?? 0) + report.roundsExecuted;
  const totalPassed = (prev?.totalPassed ?? 0) + report.passedRounds;
  const prevDom = prev?.byDomain?.[report.domain];
  const domRounds = (prevDom?.rounds ?? 0) + report.roundsExecuted;
  const domPassed = (prevDom?.passed ?? 0) + report.passedRounds;
  const next: PersistedSelfPlayState = {
    schema: 1,
    updatedAt: new Date().toISOString(),
    totalSessions,
    totalRounds,
    totalPassed,
    overallPassRatePct: Math.round((totalPassed / Math.max(1, totalRounds)) * 100),
    byDomain: {
      ...(prev?.byDomain ?? {}),
      [report.domain]: {
        difficulty: report.curriculum.recommendedNextDifficulty,
        rounds: domRounds,
        passed: domPassed,
        passRatePct: Math.round((domPassed / Math.max(1, domRounds)) * 100),
      },
    },
    lastReport: report,
  };
  await ws.writeText(stateFilePath(ws), `${JSON.stringify(next, null, 2)}\n`);
}

export async function runSelfPlay(
  args: readonly string[],
  deps: SelfPlayDeps,
  io: SelfPlayIO,
): Promise<number> {
  const sub = args[0] ?? "help";
  const json = args.includes("--json");
  if (sub === "help" || sub === "--help" || sub === "-h") {
    io.out(HELP_TEXT);
    return 0;
  }
  if (sub === "run") {
    const domain = parseDomain(flagVal(args, "--domain"));
    const prev = await loadState(deps.workspace);
    const explicitDiff = flagVal(args, "--difficulty");
    const difficulty =
      (explicitDiff ? Number(explicitDiff) : prev?.byDomain?.[domain]?.difficulty) || 5;
    const rounds = Number(flagVal(args, "--rounds") ?? "3") || 3;
    const report = await runSelfPlaySession(domain, difficulty, rounds, deps.evaluate);
    await persistState(deps.workspace, prev, report);
    io.out(json ? JSON.stringify(report, null, 2) : renderSelfPlayReport(report));
    return 0;
  }
  if (sub === "curriculum") {
    const difficulty = Number(flagVal(args, "--difficulty") ?? "5") || 5;
    const passRate = Math.min(100, Math.max(0, Number(flagVal(args, "--pass-rate") ?? "60")));
    const sample = Array.from({ length: 10 }, (_, idx) => idx < Math.round(passRate / 10));
    const state = guardCurriculumDrift(sample, difficulty);
    io.out(
      json
        ? JSON.stringify(state, null, 2)
        : `Curriculum [${state.status}]: L${state.difficulty} (${state.recentPassRatePct}% pass) -> recommended L${state.recommendedNextDifficulty}`,
    );
    return 0;
  }
  io.err(`✗ Unknown self-play subcommand: ${sub}`);
  return 1;
}

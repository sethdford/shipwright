/** Application use case for `shipwright self-play` — SAGE 4-Agent Self-Play (F2). */
import {
  guardCurriculumDrift,
  renderSelfPlayReport,
  runSelfPlaySession,
  type SelfPlayDomain,
} from "../domain/self-play";

export interface SelfPlayIO {
  out(line: string): void;
  err(line: string): void;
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

export async function runSelfPlay(args: readonly string[], io: SelfPlayIO): Promise<number> {
  const sub = args[0] ?? "help";
  const json = args.includes("--json");
  if (sub === "help" || sub === "--help" || sub === "-h") {
    io.out(HELP_TEXT);
    return 0;
  }
  if (sub === "run") {
    const domain = parseDomain(flagVal(args, "--domain"));
    const difficulty = Number(flagVal(args, "--difficulty") ?? "5") || 5;
    const rounds = Number(flagVal(args, "--rounds") ?? "3") || 3;
    const report = runSelfPlaySession(domain, difficulty, rounds);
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

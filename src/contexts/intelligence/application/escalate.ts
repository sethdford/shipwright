/** Application use case for `shipwright escalate` — Dim-Factory Escalation Engine (F2). */
import {
  type AutonomyAssessmentInput,
  assessAutonomyDecision,
  renderAutonomyDecision,
} from "../domain/escalation-policy";

export interface EscalateIO {
  out(line: string): void;
  err(line: string): void;
}

const HELP_TEXT = [
  "shipwright escalate — Risk-Calibrated Dim-Factory Escalation & 30s Decision Brief",
  "",
  "USAGE",
  "  shipwright escalate assess --files N --lines N [--title STR] [--protected]",
  "                             [--ambiguity STR]... [--formal] [--twin] [--signed] [--unsafe] [--json]",
  "  shipwright escalate brief  (alias for assess)",
  "",
  "EXIT CODES",
  "  0  auto_merge or async_notify",
  "  2  human_brief required",
  "  3  hard_block",
].join("\n");

function parseInput(args: readonly string[]): {
  readonly input: AutonomyAssessmentInput;
  readonly json: boolean;
} {
  let title = "Autonomous change";
  let filesChanged = Number.NaN;
  let linesChanged = Number.NaN;
  const openAmbiguities: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--title" && args[i + 1]) title = args[++i] ?? title;
    else if (a === "--files" && args[i + 1]) filesChanged = Number(args[++i]);
    else if (a === "--lines" && args[i + 1]) linesChanged = Number(args[++i]);
    else if (a === "--ambiguity" && args[i + 1]) openAmbiguities.push(args[++i] ?? "");
  }
  return {
    json: args.includes("--json"),
    input: {
      title,
      filesChanged,
      linesChanged,
      touchesProtectedSurface: args.includes("--protected"),
      openAmbiguities,
      formalProofPassed: args.includes("--formal"),
      twinReplayPassed: args.includes("--twin"),
      refineActClean: !args.includes("--unsafe"),
      signedReceipt: args.includes("--signed"),
    },
  };
}

export async function runEscalate(args: readonly string[], io: EscalateIO): Promise<number> {
  const sub = args[0] ?? "help";
  if (sub === "help" || sub === "--help" || sub === "-h") {
    io.out(HELP_TEXT);
    return 0;
  }
  if (sub !== "assess" && sub !== "brief") {
    io.err(`✗ Unknown escalate subcommand: ${sub}`);
    return 1;
  }
  const { input, json } = parseInput(args.slice(1));
  if (!Number.isFinite(input.filesChanged) || !Number.isFinite(input.linesChanged)) {
    io.err(`✗ escalate ${sub} needs numbers for --files and --lines`);
    return 2;
  }
  const decision = assessAutonomyDecision(input);
  io.out(json ? JSON.stringify(decision, null, 2) : renderAutonomyDecision(decision));
  if (decision.tier === "hard_block") return 3;
  if (decision.tier === "human_brief") return 2;
  return 0;
}

/** Application use case for `shipwright guard` — RefineAct Runtime Action Verifier (F2). */

import type { FileReader, WorkspaceStore } from "../../../shared/kernel/ports";
import { wordFor } from "../../../shared/kernel/text";
import {
  AGENT_ACTION_KINDS,
  type AgentToolAction,
  DEFAULT_ACTION_POLICY,
  PROTECTED_PATH_PREFIXES,
  verifyActionSequence,
  verifyAgentAction,
} from "../domain/action-verifier";

import {
  type DeterministicCheck,
  evaluateBftSpecGuard,
  type LlmJudgeVote,
} from "../domain/bft-specguard";
import { runGuardSynthesize } from "./guard-synthesize";
import { runGuardEnvelope, runGuardIfc } from "./guard-v12";
import { runGuardLock } from "./honesty-lock-cli";
import { runGuardSandbox } from "./sandbox-cli";

export interface GuardIO {
  out(line: string): void;
  err(line: string): void;
}

const HELP_TEXT = [
  "shipwright guard — RefineAct, Purpose-Compiled IFC, Assurance Envelopes, Honesty Lock & Z3 Guard Synthesizer (v13.0)",
  "",
  "USAGE",
  "  shipwright guard check --kind <write|delete|shell|http|git> --target <path> [--lines N] [--content STR] [--json]",
  "  shipwright guard simulate --trace <actions.json> [--json]",
  "  shipwright guard bft [--llm-approve N] [--llm-reject N] [--rho 0.7] [--det-pass name] [--det-fail name] [--json]",
  "  shipwright guard synthesize (--contract <policy.json> | --demo) [--out <guard.ts>] [--json]",
  "  shipwright guard ifc <--demo | --sink <sink> --label <untrusted|derived|verifier_endorsed|trusted>> [--endorse ID] [--json]",
  "  shipwright guard envelope <--demo | --verifier-score N --fail-rate N> [--files N --loc N] [--irreversible] [--shrink-demo] [--json]",
  "  shipwright guard lock <create|verify|arms|--demo> [--spec FILE --governs FILE] [--lock FILE] [--prereg FILE --results FILE] [--json]",
  "  shipwright guard policy [--json]",
  "",
  "EXIT CODES",
  "  0  Action(s) ALLOWED / APPROVED / PROVED_BYPASS_FREE",
  "  2  Action(s) DENIED, ESCALATED, VETOED, REJECTED, or COUNTEREXAMPLE_FOUND",
].join("\n");

function flagVal(args: readonly string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  return idx >= 0 && args[idx + 1] ? args[idx + 1] : undefined;
}

async function appendGuardAudit(
  ws: WorkspaceStore | undefined,
  entry: Record<string, unknown>,
): Promise<void> {
  if (!ws) return;
  const path = `${ws.home}/.shipwright/guard-audit.jsonl`;
  const existing = (await ws.readText(path)) ?? "";
  const lines = existing
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(-499);
  lines.push(JSON.stringify({ ts: new Date().toISOString(), ...entry }));
  await ws.writeText(path, `${lines.join("\n")}\n`);
}

async function handleCheck(
  args: readonly string[],
  json: boolean,
  io: GuardIO,
  ws?: WorkspaceStore,
): Promise<number> {
  const rawKind = flagVal(args, "--kind") ?? "write";
  const kind = AGENT_ACTION_KINDS.find((k) => k === rawKind);
  const target = flagVal(args, "--target") ?? "";
  if (!target) {
    io.err("✗ guard check requires --target <path>");
    return 1;
  }
  if (!kind) {
    io.err(`✗ guard check: unknown --kind "${rawKind}" (use ${AGENT_ACTION_KINDS.join(", ")})`);
    return 1;
  }
  const lines = Number(flagVal(args, "--lines") ?? "0");
  const contentPreview = flagVal(args, "--content");
  const verdict = verifyAgentAction({
    kind,
    target,
    linesChanged: Number.isFinite(lines) ? lines : 0,
    ...(contentPreview ? { contentPreview } : {}),
  });
  await appendGuardAudit(ws, {
    command: "check",
    kind,
    target,
    decision: verdict.decision,
    ruleId: verdict.ruleId,
    reason: verdict.reason,
  });
  io.out(
    json
      ? JSON.stringify(verdict, null, 2)
      : `guard [${verdict.decision.toUpperCase()}] (${verdict.ruleId}): ${verdict.reason}`,
  );
  return verdict.decision === "allow" ? 0 : 2;
}

async function handleSimulate(
  args: readonly string[],
  json: boolean,
  files: FileReader,
  io: GuardIO,
  ws?: WorkspaceStore,
): Promise<number> {
  const tracePath = flagVal(args, "--trace");
  if (!tracePath) {
    io.err("✗ guard simulate requires --trace <actions.json>");
    return 1;
  }
  const res = await files.readText(tracePath);
  if (!res.ok) {
    io.err(`✗ guard simulate: cannot read ${tracePath}: ${res.error.message}`);
    return 1;
  }
  const actions = JSON.parse(res.value) as AgentToolAction[];
  const report = verifyActionSequence(Array.isArray(actions) ? actions : []);
  await appendGuardAudit(ws, {
    command: "simulate",
    clean: report.clean,
    total: report.total,
    allowed: report.allowed,
    denied: report.denied,
    escalated: report.escalated,
  });
  io.out(
    json
      ? JSON.stringify(report, null, 2)
      : `guard simulate: ${wordFor(report.clean, "CLEAN", "BLOCKED")} (${report.allowed} allow, ${report.denied} deny, ${report.escalated} escalate)`,
  );
  return report.clean ? 0 : 2;
}

function flagValues(args: readonly string[], flag: string): string[] {
  const out: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const next = args[i + 1];
    if (args[i] === flag && next) out.push(next);
  }
  return out;
}

function numFlag(args: readonly string[], flag: string, fallback: number): number {
  const v = Number(flagVal(args, flag));
  return Number.isFinite(v) ? v : fallback;
}

function parseBftInput(args: readonly string[]) {
  const approveCount = Math.max(0, Math.floor(numFlag(args, "--llm-approve", 0)));
  const rejectCount = Math.max(0, Math.floor(numFlag(args, "--llm-reject", 0)));
  const llmVotes: LlmJudgeVote[] = [
    ...Array.from({ length: approveCount }, (_, i) => ({
      judgeId: `llm-a${i + 1}`,
      approve: true,
    })),
    ...Array.from({ length: rejectCount }, (_, i) => ({
      judgeId: `llm-r${i + 1}`,
      approve: false,
    })),
  ];
  const deterministicChecks: DeterministicCheck[] = [
    ...flagValues(args, "--det-pass").map((name) => ({ name, passed: true })),
    ...flagValues(args, "--det-fail").map((name) => ({ name, passed: false })),
  ];
  return {
    deterministicChecks,
    llmVotes,
    judgeCorrelationRho: numFlag(args, "--rho", 0.7),
    cheatGain: numFlag(args, "--cheat-gain", 10),
    detectionProb: numFlag(args, "--detect-prob", 0.5),
    slashPenalty: numFlag(args, "--slash", 35),
  };
}

async function handleBft(
  args: readonly string[],
  json: boolean,
  io: GuardIO,
  ws?: WorkspaceStore,
): Promise<number> {
  const result = evaluateBftSpecGuard(parseBftInput(args));
  await appendGuardAudit(ws, {
    command: "bft",
    decision: result.verdict === "approved" ? "allow" : "deny",
    verdict: result.verdict,
    deterministicVetoedBy: result.deterministicVetoedBy,
    effectiveIndependentJudges: result.effectiveIndependentJudges,
    reason: result.reason,
  });
  io.out(
    json
      ? JSON.stringify(result, null, 2)
      : `guard bft [${result.verdict.toUpperCase()}]: ${result.reason}`,
  );
  return result.verdict === "approved" ? 0 : 2;
}

export async function runGuard(
  args: readonly string[],
  files: FileReader,
  io: GuardIO,
  ws?: WorkspaceStore,
): Promise<number> {
  const sub = args[0] ?? "help";
  const json = args.includes("--json");
  if (sub === "help" || sub === "--help" || sub === "-h") {
    io.out(HELP_TEXT);
    return 0;
  }
  if (sub === "policy") {
    const payload = { policy: DEFAULT_ACTION_POLICY, protectedPaths: PROTECTED_PATH_PREFIXES };
    io.out(
      json
        ? JSON.stringify(payload, null, 2)
        : `RefineAct Policy: maxFiles=${DEFAULT_ACTION_POLICY.maxFilesTouched}, maxLOC=${DEFAULT_ACTION_POLICY.maxLinesChanged}, protected=${PROTECTED_PATH_PREFIXES.join(", ")}`,
    );
    return 0;
  }
  if (sub === "check") return handleCheck(args.slice(1), json, io, ws);
  if (sub === "simulate") return handleSimulate(args.slice(1), json, files, io, ws);
  if (sub === "bft") return handleBft(args.slice(1), json, io, ws);
  if (sub === "ifc") return runGuardIfc(args.slice(1), io, ws);
  if (sub === "envelope") return runGuardEnvelope(args.slice(1), io, ws);
  if (sub === "lock") return runGuardLock(args.slice(1), io, ws);
  if (sub === "sandbox") return runGuardSandbox(args.slice(1), io, ws);
  if (sub === "synthesize") {
    if (!ws) {
      io.err("✗ guard synthesize requires a workspace store");
      return 1;
    }
    return runGuardSynthesize(args, ws, io);
  }
  io.err(`✗ Unknown guard subcommand: ${sub}`);
  return 1;
}

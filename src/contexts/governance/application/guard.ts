/** Application use case for `shipwright guard` — RefineAct Runtime Action Verifier (F2). */
import type { FileReader, WorkspaceStore } from "../../../shared/kernel/ports";
import {
  type AgentActionKind,
  type AgentToolAction,
  DEFAULT_ACTION_POLICY,
  PROTECTED_PATH_PREFIXES,
  verifyActionSequence,
  verifyAgentAction,
} from "../domain/action-verifier";

export interface GuardIO {
  out(line: string): void;
  err(line: string): void;
}

const HELP_TEXT = [
  "shipwright guard — RefineAct Pre-Execution Runtime Action Verifier",
  "",
  "USAGE",
  "  shipwright guard check --kind <write|delete|shell|http|git> --target <path> [--lines N] [--content STR] [--json]",
  "  shipwright guard simulate --trace <actions.json> [--json]",
  "  shipwright guard policy [--json]",
  "",
  "EXIT CODES",
  "  0  Action(s) ALLOWED",
  "  2  Action(s) DENIED or ESCALATED by safety automaton",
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
  const kind = (flagVal(args, "--kind") ?? "write") as AgentActionKind;
  const target = flagVal(args, "--target") ?? "";
  if (!target) {
    io.err("✗ guard check requires --target <path>");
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
      : `guard simulate: ${report.clean ? "CLEAN" : "BLOCKED"} (${report.allowed} allow, ${report.denied} deny, ${report.escalated} escalate)`,
  );
  return report.clean ? 0 : 2;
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
  io.err(`✗ Unknown guard subcommand: ${sub}`);
  return 1;
}

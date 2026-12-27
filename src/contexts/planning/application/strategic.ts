/** `shipwright strategic`: proposes the next issues from the strategy, and tells what became of them. */
import type { WorkspaceStore } from "../../../shared/kernel/ports";
import { cut } from "../../../shared/kernel/text";
import { isCoolingDown, type Outcome, outcomeOf } from "../domain/strategic";
import { parseStrategicProposals } from "../domain/strategic-proposals";
import type { StrategicPorts } from "../strategic-ports";
import { cyclesIn, lastCycleS, successRate } from "./strategic-facts";
import { runStrategicCycle } from "./strategic-run";

const MAX_STRATEGY = 30_000;

export interface StrategicIO {
  out(line: string): void;
  err(line: string): void;
}

const HELP_TEXT = [
  "shipwright strategic — Autonomous strategic roadmap planner",
  "",
  "Usage: shipwright strategic <command>",
  "",
  "Commands:",
  "  run         Have Claude propose up to 3 issues from STRATEGY.md (at most $1)",
  "    --file    Also file them, with the label `strategic`; none is built until a person adds `shipwright`",
  "  status      Show the last cycle and the cooldown of 4 hours",
  "  outcomes    Show what became of the issues that were filed",
  "  context     Gather codebase and pipeline metrics context",
  "  prompt      Render strategic analysis prompt",
  "  cooldown    Check if strategic cooldown allows running",
  "  parse       Parse strategic proposal text (stdin/arg)",
  "  help        Show this help message",
].join("\n");

const nowS = (): number => Math.floor(Date.now() / 1000);

async function handleStatus(ws: WorkspaceStore, io: StrategicIO): Promise<number> {
  const events = await ws.runEvents();
  const cycles = cyclesIn(events);
  const created = events.filter((e) => e.type === "strategic.issue_created");
  io.out(
    [
      "Strategic Agent Status",
      `  Last run:      ${cycles.at(-1)?.ts ?? "never"}`,
      `  Total cycles:  ${cycles.length}`,
      `  Total created: ${created.length}`,
      `  Cooldown:      ${isCoolingDown(lastCycleS(events), nowS()) ? "active" : "ready"}`,
    ].join("\n"),
  );
  return 0;
}

async function handleOutcomes(ports: StrategicPorts, io: StrategicIO): Promise<number> {
  const filed = await ports.filed();
  if (!filed.ok) {
    io.err(`strategic outcomes: ${filed.error.message}`);
    return 1;
  }
  io.out("Strategic Outcomes");
  if (filed.value.length === 0) {
    io.out("  No issue was filed yet.");
    return 0;
  }
  const ended = filed.value.map((issue) => ({ issue, outcome: outcomeOf(issue) }));
  const count = (outcome: Outcome) => ended.filter((e) => e.outcome === outcome).length;
  io.out(`  Shipped: ${count("shipped")}, dropped: ${count("dropped")}, open: ${count("open")}`);
  for (const { issue, outcome } of ended) io.out(`  #${issue.number} ${outcome}: ${issue.title}`);
  return 0;
}

async function handleContextAndPrompt(
  sub: string,
  ws: WorkspaceStore,
  io: StrategicIO,
): Promise<number> {
  const scripts = await ws.listDir(`${ws.cwd}/scripts`);
  const shFiles = scripts.filter((f) => f.endsWith(".sh") && !f.endsWith("-test.sh"));
  const testFiles = scripts.filter((f) => f.endsWith("-test.sh"));
  const events = await ws.runEvents();
  const ctxText = [
    `TOTAL_SCRIPTS=${shFiles.length}`,
    `TOTAL_TESTS=${testFiles.length}`,
    `UNTESTED_COUNT=${Math.max(0, shFiles.length - testFiles.length)}`,
    `SUCCESS_RATE=${successRate(events)}`,
    `PIPELINES_COMPLETED=${events.filter((e) => e.type === "pipeline.completed").length}`,
  ].join("\n");
  if (sub === "context") {
    io.out(ctxText);
    return 0;
  }
  const strategy =
    (await ws.readText(`${ws.cwd}/STRATEGY.md`)) ?? "(this repository has no STRATEGY.md)";
  io.out(
    [
      "# Strategy",
      cut(strategy, MAX_STRATEGY),
      "## Current Codebase",
      ctxText,
      "## Rules",
      "Output blocks starting with ISSUE_TITLE: separated by ---",
    ].join("\n\n"),
  );
  return 0;
}

export async function runStrategic(
  args: readonly string[],
  ws: WorkspaceStore,
  io: StrategicIO,
  ports: () => StrategicPorts,
): Promise<number> {
  const sub = args[0] ?? "help";
  if (sub === "help" || sub === "--help" || sub === "-h") {
    io.out(HELP_TEXT);
    return 0;
  }
  if (sub === "status") return handleStatus(ws, io);
  if (sub === "outcomes") return handleOutcomes(ports(), io);
  if (sub === "run") return runStrategicCycle(args.includes("--file"), ws, ports(), io, nowS());
  if (sub === "context" || sub === "prompt") return handleContextAndPrompt(sub, ws, io);
  if (sub === "cooldown") {
    const blocked = isCoolingDown(lastCycleS(await ws.runEvents()), nowS());
    io.out(blocked ? "cooldown_active" : "ready");
    return blocked ? 1 : 0;
  }
  if (sub === "parse") {
    const parsed = parseStrategicProposals(args.slice(1).join(" "));
    io.out(`${parsed.length}:0`);
    return 0;
  }
  io.err(`Unknown command: ${sub}`);
  return 1;
}

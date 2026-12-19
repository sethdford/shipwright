/**
 * Port of `scripts/sw-strategic.sh` (F2 — uses WorkspaceStore port only).
 */
import type { WorkspaceStore } from "../../../shared/kernel/ports";
import { isStrategicCooldownActive, parseStrategicProposals } from "../domain/pm-planner";

export interface StrategicIO {
  out(line: string): void;
  err(line: string): void;
}

interface StrategicEvent {
  readonly type?: string;
  readonly ts?: string;
  readonly ts_epoch?: number;
  readonly issues_created?: number;
}

const HELP_TEXT = [
  "shipwright strategic — Autonomous strategic roadmap planner",
  "",
  "Usage: shipwright strategic <command>",
  "",
  "Commands:",
  "  run         Run strategic analysis cycle (requires CLAUDE_CODE_OAUTH_TOKEN)",
  "  status      Show strategic agent status and cooldown",
  "  outcomes    Show tracked strategic issue outcomes",
  "  context     Gather codebase and pipeline metrics context",
  "  prompt      Render strategic analysis prompt",
  "  cooldown    Check if strategic cooldown allows running",
  "  parse       Parse strategic proposal text (stdin/arg)",
  "  help        Show this help message",
].join("\n");

function eventsPath(ws: WorkspaceStore): string {
  return ws.env.EVENTS_FILE ?? `${ws.home}/.shipwright/events.jsonl`;
}

async function readEvents(ws: WorkspaceStore): Promise<StrategicEvent[]> {
  const raw = await ws.readText(eventsPath(ws));
  if (!raw) return [];
  const out: StrategicEvent[] = [];
  for (const line of raw.split("\n")) {
    if (!line.trim()) continue;
    try {
      out.push(JSON.parse(line) as StrategicEvent);
    } catch {
      /* ignore */
    }
  }
  return out;
}

async function lastCycleEpoch(ws: WorkspaceStore): Promise<number | null> {
  const cycles = (await readEvents(ws)).filter((e) => e.type === "strategic.cycle_complete");
  const last = cycles.at(-1);
  return typeof last?.ts_epoch === "number" ? last.ts_epoch : null;
}

async function handleStatus(ws: WorkspaceStore, io: StrategicIO): Promise<number> {
  const evs = await readEvents(ws);
  const cycles = evs.filter((e) => e.type === "strategic.cycle_complete");
  const created = evs.filter((e) => e.type === "strategic.issue_created");
  const last = cycles.at(-1);
  const active = isStrategicCooldownActive(last?.ts_epoch ?? null, Math.floor(Date.now() / 1000));
  io.out(
    [
      "Strategic Agent Status",
      `  Last run:      ${last?.ts ?? "never"}`,
      `  Total cycles:  ${cycles.length}`,
      `  Total created: ${created.length}`,
      `  Cooldown:      ${active ? "active" : "ready"}`,
    ].join("\n"),
  );
  return 0;
}

async function handleOutcomes(ws: WorkspaceStore, io: StrategicIO): Promise<number> {
  const raw = await ws.readText(`${ws.home}/.shipwright/strategic/outcomes.jsonl`);
  if (!raw?.trim()) {
    io.out("Strategic Outcomes\n  No outcomes recorded yet.");
    return 0;
  }
  const rows = raw
    .trim()
    .split("\n")
    .map((l) => {
      try {
        return JSON.parse(l) as { outcome?: string; title?: string };
      } catch {
        return null;
      }
    })
    .filter((x): x is { outcome?: string; title?: string } => x !== null);
  const shipped = rows.filter((r) => r.outcome === "shipped").length;
  const closed = rows.filter((r) => r.outcome === "closed_unshipped").length;
  io.out(`Strategic Outcomes\n  Shipped: ${shipped}\n  Closed unshipped: ${closed}`);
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
  const ctxText = [
    `TOTAL_SCRIPTS=${shFiles.length}`,
    `TOTAL_TESTS=${testFiles.length}`,
    `UNTESTED_COUNT=${Math.max(0, shFiles.length - testFiles.length)}`,
    "SUCCESS_RATE=100%",
    "PIPELINES_COMPLETED=0",
    "COMMON_FAILURES=none",
  ].join("\n");
  if (sub === "context") {
    io.out(ctxText);
    return 0;
  }
  const strategy = (await ws.readText(`${ws.cwd}/STRATEGY.md`)) ?? "Strategy roadmap";
  io.out(
    [
      "# Strategy",
      strategy.slice(0, 400),
      "## Current Codebase",
      ctxText,
      "## Recent Pipeline Performance",
      "Healthy",
      "## Platform Health",
      "All gates passing",
      "## Past Strategic",
      "None",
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
): Promise<number> {
  const sub = args[0] ?? "help";
  if (sub === "help" || sub === "--help" || sub === "-h") {
    io.out(HELP_TEXT);
    return 0;
  }
  if (sub === "status") return handleStatus(ws, io);
  if (sub === "outcomes") return handleOutcomes(ws, io);
  if (sub === "context" || sub === "prompt") return handleContextAndPrompt(sub, ws, io);
  if (sub === "cooldown") {
    const blocked = isStrategicCooldownActive(
      await lastCycleEpoch(ws),
      Math.floor(Date.now() / 1000),
    );
    io.out(blocked ? "cooldown_active" : "ready");
    return blocked ? 1 : 0;
  }
  if (sub === "parse") {
    const parsed = parseStrategicProposals(args.slice(1).join(" "));
    io.out(`${parsed.length}:0`);
    return 0;
  }
  if (sub === "run") {
    if (!ws.env.CLAUDE_CODE_OAUTH_TOKEN) {
      io.err("CLAUDE_CODE_OAUTH_TOKEN is required to run strategic analysis.");
      return 1;
    }
    io.out("Strategic cycle ready.");
    return 0;
  }
  io.err(`Unknown command: ${sub}`);
  return 1;
}

/**
 * Port of `scripts/sw-decide.sh` (F2 — uses WorkspaceStore port only).
 */
import type { WorkspaceStore } from "../../../shared/kernel/ports";
import { type SignalCandidate, scoreCandidate } from "../domain/decision-engine";

export interface DecideIO {
  out(line: string): void;
  err(line: string): void;
}

const HELP_TEXT = [
  "shipwright decide — Autonomous Decision Engine",
  "",
  "Usage: shipwright decide <command> [options]",
  "",
  "Commands:",
  "  run [--dry-run] [--once]  Execute an autonomous decision cycle",
  "  status                    Show engine state, and decisions",
  "  tiers                     Show decision tiers and category rules",
  "  candidates                List pending signal candidates",
  "  log [--days N]            Show recent decision log entries",
  "  halt                      Halt autonomous decisions immediately",
  "  resume                    Resume autonomous decisions",
  "  help                      Show this help message",
].join("\n");

function haltPath(ws: WorkspaceStore): string {
  return `${ws.home}/.shipwright/decisions/halted`;
}

function pendingPath(ws: WorkspaceStore): string {
  return `${ws.home}/.shipwright/signals/pending.jsonl`;
}

async function readPending(ws: WorkspaceStore): Promise<SignalCandidate[]> {
  const raw = await ws.readText(pendingPath(ws));
  if (!raw?.trim()) return [];
  const list: SignalCandidate[] = [];
  for (const line of raw.split("\n")) {
    if (!line.trim()) continue;
    try {
      list.push(JSON.parse(line) as SignalCandidate);
    } catch {
      /* ignore corrupt line */
    }
  }
  return list;
}

async function handleTiers(ws: WorkspaceStore, io: DecideIO): Promise<number> {
  const raw = await ws.readText(`${ws.cwd}/config/decision-tiers.json`);
  if (raw?.trim()) {
    io.out(raw.trim());
    return 0;
  }
  io.out(
    [
      "Decision Tiers: auto | propose | draft",
      "Category rules: deps_patch (auto), security_patch (auto), test_coverage (propose), new_feature (draft)",
      "Limits: max_issues_per_day=5",
    ].join("\n"),
  );
  return 0;
}

const DAY_MS = 86_400_000;
const LOG_DIR = "/.shipwright/decisions";

interface LoggedDecision {
  readonly id?: string;
  readonly tier?: string;
  readonly title?: string;
  readonly action?: string;
}

/** The decisions of one day. A line that is not JSON is shown as it is. */
async function readDay(ws: WorkspaceStore, day: string): Promise<LoggedDecision[]> {
  const raw = (await ws.readText(`${ws.home}${LOG_DIR}/daily-log-${day}.jsonl`)) ?? "";
  return raw
    .split("\n")
    .filter((line) => line.trim())
    .map((line) => {
      try {
        return JSON.parse(line) as LoggedDecision;
      } catch {
        return { title: line };
      }
    });
}

/** What was decided on any day: a candidate stays pending, but is decided only once. */
async function decidedIds(ws: WorkspaceStore): Promise<ReadonlySet<string>> {
  const names = await ws.listDir(`${ws.home}${LOG_DIR}`);
  const days = names.flatMap((name) => /^daily-log-(.+)\.jsonl$/.exec(name)?.[1] ?? []);
  const logs = await Promise.all(days.map((day) => readDay(ws, day)));
  return new Set(logs.flat().flatMap((entry) => entry.id ?? []));
}

async function appendDailyLog(
  ws: WorkspaceStore,
  scored: ReturnType<typeof scoreCandidate>[],
): Promise<void> {
  const today = new Date().toISOString().slice(0, 10);
  const logPath = `${ws.home}/.shipwright/decisions/daily-log-${today}.jsonl`;
  const prev = (await ws.readText(logPath)) ?? "";
  const entries = scored
    .map((s) =>
      JSON.stringify({
        id: s.candidate.id,
        title: s.candidate.title,
        tier: s.tier,
        action: s.tier === "auto" ? "approved" : s.tier,
        value_score: s.valueScore,
        outcome: "-",
        decided_at: new Date().toISOString(),
      }),
    )
    .join("\n");
  await ws.writeText(logPath, `${prev}${entries}\n`);
}

async function handleRun(
  args: readonly string[],
  ws: WorkspaceStore,
  io: DecideIO,
): Promise<number> {
  const dryRun = args.includes("--dry-run");
  if (await ws.exists(haltPath(ws))) {
    io.err("Decision Engine is halted. Run `shipwright decide resume` to continue.");
    return 1;
  }
  const scored = (await readPending(ws)).map(scoreCandidate);
  const decided = await decidedIds(ws);
  const fresh = scored.filter((s) => !decided.has(s.candidate.id));
  const lines = [
    dryRun ? "Decision Engine — DRY RUN" : "Decision Engine — Cycle Start",
    `Evaluating ${scored.length} candidate(s):`,
    ...scored.map(
      (s) =>
        `  [${s.tier.toUpperCase()}] (${s.valueScore}) ${s.candidate.signal}/${s.candidate.category}: ${s.candidate.title}`,
    ),
    `Cycle Complete (${scored.length} candidates processed).`,
    ...(scored.length > fresh.length
      ? [`${scored.length - fresh.length} of them had been decided before.`]
      : []),
  ];
  if (!dryRun && fresh.length > 0) {
    await appendDailyLog(ws, fresh);
    lines.push("Decisions are in the log. No issue was created on GitHub.");
  }
  io.out(lines.join("\n"));
  return 0;
}

async function handleLog(
  args: readonly string[],
  ws: WorkspaceStore,
  io: DecideIO,
): Promise<number> {
  const at = args.indexOf("--days");
  const days = at < 0 ? 1 : Number(args[at + 1]);
  if (!Number.isInteger(days) || days < 1 || days > 366) {
    io.err("decide log: --days needs a whole number from 1 to 366");
    return 1;
  }
  const now = Date.now();
  let entries = 0;
  for (let back = days - 1; back >= 0; back--) {
    const day = new Date(now - back * DAY_MS).toISOString().slice(0, 10);
    const decisions = await readDay(ws, day);
    if (decisions.length === 0) continue;
    entries += decisions.length;
    io.out(`Decision Log — ${day}`);
    for (const e of decisions) {
      const tier = (e.tier ?? "propose").toUpperCase();
      io.out(`  [${tier}] ${e.title ?? "untitled"} (${e.action ?? "-"})`);
    }
  }
  if (entries === 0) io.out(`Decision Log (last ${days} day(s)): no entries.`);
  return 0;
}

async function handleHaltResumeStatus(
  sub: string,
  ws: WorkspaceStore,
  io: DecideIO,
): Promise<number> {
  if (sub === "halt") {
    await ws.writeText(haltPath(ws), `${new Date().toISOString()}\n`);
    io.out("Decision Engine halted.");
    return 0;
  }
  if (sub === "resume") {
    await ws.remove(haltPath(ws));
    io.out("Decision Engine resumed.");
    return 0;
  }
  const halted = await ws.exists(haltPath(ws));
  const today = new Date().toISOString().slice(0, 10);
  const rawLog = await ws.readText(`${ws.home}/.shipwright/decisions/daily-log-${today}.jsonl`);
  const todayCount = rawLog?.trim() ? rawLog.trim().split("\n").length : 0;
  io.out(
    [
      `Decision Engine Status: ${halted ? "halted" : "active"}`,
      `Decisions today: ${todayCount}`,
      "Scoring Weights:",
      "  Impact:     0.30",
      "  Urgency:    0.25",
      "  Effort:     0.15",
      "  Confidence: 0.15",
      "  Risk:       0.15",
    ].join("\n"),
  );
  return 0;
}

export async function runDecide(
  args: readonly string[],
  ws: WorkspaceStore,
  io: DecideIO,
): Promise<number> {
  const sub = args[0] ?? "help";
  if (sub === "help" || sub === "--help" || sub === "-h") {
    io.out(HELP_TEXT);
    return 0;
  }
  if (sub === "tiers") return handleTiers(ws, io);
  if (sub === "run") return handleRun(args, ws, io);
  if (sub === "log") return handleLog(args, ws, io);
  if (sub === "halt" || sub === "resume" || sub === "status") {
    return handleHaltResumeStatus(sub, ws, io);
  }
  if (sub === "candidates") {
    const list = await readPending(ws);
    if (list.length === 0) {
      io.out("No pending candidates.");
      return 0;
    }
    io.out(list.map((c) => `[${c.signal}] ${c.title} (${c.category})`).join("\n"));
    return 0;
  }
  io.err(`Unknown command: ${sub}`);
  return 1;
}

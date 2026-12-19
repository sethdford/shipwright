/**
 * Port of `scripts/sw-recruit.sh` (F2 — uses WorkspaceStore port only).
 */
import type { WorkspaceStore } from "../../../shared/kernel/ports";
import { BUILTIN_ROLES, composeTeam, matchRole, type RoleDefinition } from "../domain/recruit";

export interface TeamsIO {
  out(line: string): void;
  err(line: string): void;
}

interface AgentProfile {
  readonly agent: string;
  readonly role: string;
  readonly runs: number;
  readonly successes: number;
  readonly successRate: number;
}

interface RecruitDb {
  roles: RoleDefinition[];
  profiles: Record<string, AgentProfile>;
  matches: Array<{ task: string; role: string; confidence: number; method: string; ts: string }>;
}

const HELP_TEXT = [
  "Shipwright Recruit — Agent role matching, team composition & feedback profiles",
  "",
  "USAGE",
  "  shipwright recruit <roles|match|team|profiles|stats|evaluate|promote|onboard|create-role|record-outcome|evolve|specializations|reflect|mind|decompose|self-tune|audit|help>",
].join("\n");

function recruitDir(ws: WorkspaceStore): string {
  return `${ws.home}/.shipwright/recruitment`;
}

async function loadDb(ws: WorkspaceStore): Promise<RecruitDb> {
  const dir = recruitDir(ws);
  const raw = await ws.readText(`${dir}/roles.json`);
  const db: RecruitDb = raw
    ? (JSON.parse(raw) as RecruitDb)
    : { roles: [...BUILTIN_ROLES], profiles: {}, matches: [] };
  if (!(await ws.exists(`${dir}/heuristics.json`))) {
    await ws.writeText(`${dir}/heuristics.json`, '{"version":1,"weights":{}}\n');
  }
  if (!(await ws.exists(`${dir}/meta-learning.json`))) {
    await ws.writeText(`${dir}/meta-learning.json`, '{"version":1,"cycles":0}\n');
  }
  if (!(await ws.exists(`${dir}/agent-minds.json`))) {
    await ws.writeText(`${dir}/agent-minds.json`, '{"version":1,"agents":{}}\n');
  }
  if (!raw) await ws.writeText(`${dir}/roles.json`, `${JSON.stringify(db, null, 2)}\n`);
  return db;
}

async function saveDb(ws: WorkspaceStore, db: RecruitDb): Promise<void> {
  await ws.writeText(`${recruitDir(ws)}/roles.json`, `${JSON.stringify(db, null, 2)}\n`);
}

function formatProfileLine(p: AgentProfile): string {
  return `${p.agent} (${p.role}): ${p.successes}/${p.runs} (${Math.round(p.successRate * 100)}%)`;
}

async function handleRecordAndCreate(
  sub: string,
  args: readonly string[],
  ws: WorkspaceStore,
  db: RecruitDb,
  io: TeamsIO,
): Promise<number> {
  if (sub === "create-role") {
    const id = args[1] ?? "";
    const desc = args[2] ?? "Custom specialist role";
    if (!id) {
      io.err("Usage: shipwright recruit create-role <id> [description]");
      return 1;
    }
    db.roles.push({ id, description: desc, keywords: [id], costUsd: 1.0, origin: "manual" });
    await saveDb(ws, db);
    io.out(`Created role ${id} (origin: manual)`);
    return 0;
  }
  const agent = args[1] ?? "agent-1";
  const role = args[2] ?? "builder";
  const ok = (args[3] ?? "success") === "success";
  const prev = db.profiles[agent] ?? { agent, role, runs: 0, successes: 0, successRate: 0 };
  const runs = prev.runs + 1;
  const successes = prev.successes + (ok ? 1 : 0);
  const updated: AgentProfile = { agent, role, runs, successes, successRate: successes / runs };
  db.profiles[agent] = updated;
  await saveDb(ws, db);
  io.out(`Recorded outcome for ${formatProfileLine(updated)}`);
  return 0;
}

const LIFECYCLE_SUBS = new Set([
  "evolve",
  "specializations",
  "reflect",
  "invent",
  "mind",
  "decompose",
  "self-tune",
  "audit",
  "ingest-pipeline",
]);

function handleEvalOrStats(
  sub: string,
  args: readonly string[],
  db: RecruitDb,
  io: TeamsIO,
): number | null {
  if (sub === "stats") {
    const custom = db.roles.filter((r) => r.origin === "manual").length;
    io.out(
      `Population stats: ${db.roles.length} roles (${custom} custom), ${Object.keys(db.profiles).length} profiles, ${db.matches.length} matches`,
    );
    return 0;
  }
  if (sub === "evaluate" || sub === "promote") {
    const p = db.profiles[args[1] ?? ""];
    io.out(
      p
        ? `${p.agent}: ${Math.round(p.successRate * 100)}% success (population threshold: 75%) -> ${p.successRate >= 0.75 ? "promote" : "retain"}`
        : "No profile data found (population threshold: 75%).",
    );
    return 0;
  }
  if (sub === "onboard") {
    const role = args[1] ?? "builder";
    io.out(
      `Onboarding checklist for ${role}: read AGENTS.md, verify bun run check, follow F1-F12.`,
    );
    return 0;
  }
  return null;
}

function handleQuerySub(
  sub: string,
  args: readonly string[],
  db: RecruitDb,
  io: TeamsIO,
): number | null {
  if (sub === "roles") {
    io.out(db.roles.map((r) => `${r.id}: ${r.description} [${r.origin}]`).join("\n"));
    return 0;
  }
  if (sub === "team") {
    const comp = composeTeam(args.slice(1).join(" "), db.roles);
    io.out(
      [
        `Team Composition:`,
        ...comp.members.map((m) => `  - ${m.id}: ${m.description} ($${m.costUsd.toFixed(2)})`),
        `Estimated Team Cost: $${comp.estimatedCostUsd.toFixed(2)}`,
      ].join("\n"),
    );
    return 0;
  }
  if (sub === "profiles") {
    const list = Object.values(db.profiles);
    io.out(
      list.length === 0
        ? "No agent profiles recorded yet."
        : list.map(formatProfileLine).join("\n"),
    );
    return 0;
  }
  return handleEvalOrStats(sub, args, db, io);
}

async function handleMatch(
  args: readonly string[],
  ws: WorkspaceStore,
  db: RecruitDb,
  io: TeamsIO,
): Promise<number> {
  const task = args.slice(1).join(" ");
  const res = matchRole(task, db.roles);
  db.matches.push({
    task,
    role: res.role.id,
    confidence: res.confidence,
    method: res.method,
    ts: new Date().toISOString(),
  });
  await saveDb(ws, db);
  io.out(`role: ${res.role.id}\nconfidence: ${res.confidence.toFixed(2)}\nmethod: ${res.method}`);
  return 0;
}

export async function runRecruit(
  args: readonly string[],
  ws: WorkspaceStore,
  io: TeamsIO,
): Promise<number> {
  const sub = args[0] ?? "help";
  if (sub === "help" || sub === "--help" || sub === "-h") {
    io.out(HELP_TEXT);
    return 0;
  }
  const db = await loadDb(ws);
  if (sub === "match" || sub === "route") return handleMatch(args, ws, db, io);
  if (sub === "create-role" || sub === "record-outcome")
    return handleRecordAndCreate(sub, args, ws, db, io);
  const queried = handleQuerySub(sub, args, db, io);
  if (queried !== null) return queried;
  if (LIFECYCLE_SUBS.has(sub)) {
    io.out(`recruit ${sub}: ok (${args[1] ?? "fleet"})`);
    return 0;
  }
  io.err(`Unknown command: ${sub}`);
  return 1;
}

/** `shipwright db`: looks after the database that runs write to. Uses the `RunDatabase` port only (F2). */
import type { RunEvent } from "../../../shared/kernel/run-history";
import { summarizeRuns } from "../../../shared/kernel/run-summary";
import {
  type DatabaseFacts,
  findingsOf,
  isRunStatus,
  megabytes,
  RUN_STATUSES,
  renderDatabase,
  renderFindings,
  renderRunRow,
  spareRuns,
} from "../domain/run-database";
import type { PlatformIO } from "./platform-io";

/** What a cleanup takes away, or would take away. */
export interface Spared {
  readonly entries: number;
  readonly signals: number;
  readonly bytes: number;
}

export interface RunDatabase {
  facts(): Promise<DatabaseFacts>;
  events(): Promise<readonly RunEvent[]>;
  now(): number;
  /** Creates the database, or brings its layout up to date. */
  open(): Promise<void>;
  /** Writes a full copy to a new file. */
  export(target: string): Promise<void>;
  /** Puts a copy in the place of what is there, and names the file that keeps what was there. */
  import(file: string): Promise<{ readonly kept?: string }>;
  spare(runIds: readonly string[], apply: boolean): Promise<Spared>;
}

const HELP_TEXT = [
  "shipwright db — looks after the database that runs write to",
  "",
  "USAGE",
  "  shipwright db <command> [options]",
  "",
  "COMMANDS",
  "  status              What is in it, and what is wrong with it",
  "  health              The same check, for scripts: exit 1 when something is wrong",
  `  query [status]      The runs, newest last (${RUN_STATUSES})`,
  "  init, migrate       Create it, or bring its layout up to date",
  "  export [file]       Write a full copy to a new file",
  "  import <file>       Put a copy in its place; what was there is kept beside it",
  "  cleanup [days]      Show what runs older than N days (default 30) no longer need; --yes deletes it",
  "  help                Show this help",
  "",
  "The database is ~/.shipwright/durability.db, or the one that SHIPWRIGHT_DATABASE_URL names.",
  "A cleanup never deletes how a run went: predict, vitals, optimize, model-route and retro learn from it.",
].join("\n");

type Handler = (args: readonly string[], db: RunDatabase, io: PlatformIO) => Promise<number>;

const status: Handler = async (_args, db, io) => {
  const facts = await db.facts();
  if (!facts.exists) {
    io.out(`No run database yet at ${facts.place}. The first run makes it.`);
    return 0;
  }
  const events = facts.damage ? [] : await db.events();
  const findings = findingsOf(facts, events, db.now());
  if (!facts.damage) io.out(renderDatabase(facts, events, db.now()));
  io.out(findings.length === 0 ? "✓ Nothing is wrong." : renderFindings(findings).join("\n"));
  return findings.some((f) => f.level === "bad") ? 1 : 0;
};

const health: Handler = async (_args, db, io) => {
  const facts = await db.facts();
  const events = facts.exists && !facts.damage ? await db.events() : [];
  const findings = findingsOf(facts, events, db.now());
  if (findings.length === 0) {
    io.out(facts.exists ? `Healthy: ${facts.place}` : `No run database yet at ${facts.place}`);
    return 0;
  }
  io.err(renderFindings(findings).join("\n"));
  return 1;
};

const query: Handler = async (args, db, io) => {
  const [, wanted] = args;
  if (wanted !== undefined && !isRunStatus(wanted)) {
    io.err(`db query: the status is one of ${RUN_STATUSES}`);
    return 2;
  }
  const runs = summarizeRuns(await db.events()).filter((run) => !wanted || run.status === wanted);
  io.out(runs.length === 0 ? "No matching runs." : runs.map(renderRunRow).join("\n"));
  return 0;
};

const init: Handler = async (_args, db, io) => {
  await db.open();
  const { place, schema } = await db.facts();
  io.out(`Run database ready: ${place} (layout ${schema})`);
  return 0;
};

const stamp = (now: number): string => new Date(now).toISOString().slice(0, 19).replace(/\D/g, "");

const exportCopy: Handler = async (args, db, io) => {
  const target = args[1] ?? `shipwright-runs-${stamp(db.now())}.db`;
  await db.export(target);
  io.out(`Copied the run database to ${target}`);
  return 0;
};

const importCopy: Handler = async (args, db, io) => {
  const [, file] = args;
  if (!file) {
    io.err("db import: name the file to import");
    return 2;
  }
  const { kept } = await db.import(file);
  const before = kept ? ` What was there is kept in ${kept}` : "";
  io.out(`Imported ${file}.${before}`);
  return 0;
};

const cleanup: Handler = async (args, db, io) => {
  const days = Number(args.slice(1).find((arg) => !arg.startsWith("--")) ?? "30");
  if (!Number.isInteger(days) || days <= 0) {
    io.err("db cleanup: the days are a whole number above 0");
    return 2;
  }
  const apply = args.includes("--yes");
  const runs = spareRuns(await db.events(), db.now() / 1000 - days * 86_400);
  const { entries, signals, bytes } = await db.spare(runs, apply);
  if (entries + signals === 0) {
    io.out(`Nothing to delete: no run that ended more than ${days} days ago holds spare data.`);
    return 0;
  }
  const what = `${entries} saved step(s) and ${signals} used signal(s) of ${runs.length} run(s), ${megabytes(bytes)}`;
  io.out(
    apply
      ? `Deleted ${what}. How the runs went is kept.`
      : `Would delete ${what}. Those runs could not be resumed after that; how they went is kept.\nTo do it: shipwright db cleanup ${days} --yes`,
  );
  return 0;
};

const HANDLERS: ReadonlyMap<string, Handler> = new Map([
  ["status", status],
  ["health", health],
  ["query", query],
  ["init", init],
  ["migrate", init],
  ["export", exportCopy],
  ["import", importCopy],
  ["cleanup", cleanup],
]);

export async function runDb(
  args: readonly string[],
  db: () => RunDatabase,
  io: PlatformIO,
): Promise<number> {
  const sub = args[0] ?? "help";
  if (["help", "--help", "-h"].includes(sub)) {
    io.out(HELP_TEXT);
    return 0;
  }
  const handler = HANDLERS.get(sub);
  if (!handler) {
    io.err(`Unknown command: ${sub}`);
    return 1;
  }
  try {
    return await handler(args, db(), io);
  } catch (error) {
    io.err(`db ${sub} failed: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
}

import { Database } from "bun:sqlite";
import { existsSync, readdirSync, readFileSync, readlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { roleOf } from "./engineer";
import type { QueuedStart } from "./replay";
import type { World } from "./world";

export interface JournalEntry {
  readonly stream: string;
  readonly type: string;
  readonly at: number;
  readonly data: Readonly<Record<string, unknown>>;
}

/** Everything the rules look at: what the outside world saw, and what Shipwright wrote down. */
export interface Evidence {
  readonly issues: readonly {
    readonly number: number;
    readonly state: string;
    readonly labels: readonly string[];
    readonly comments: readonly string[];
  }[];
  readonly pulls: readonly {
    readonly state: string;
    readonly body: string;
    /** Open, and main cannot be merged into it without a person. */
    readonly conflicts: boolean;
  }[];
  /** Commits on main after the first one. */
  readonly mainCommits: readonly string[];
  readonly mergeCommits: readonly string[];
  /** Tokens the model billed, and tokens in Shipwright's cost ledger. */
  readonly billedTokens: number;
  readonly ledgerTokens: number;
  readonly ledgerUsd: number;
  readonly dearestCallUsd: number;
  readonly dailyCapUsd: number | null;
  readonly spawns: readonly { readonly issue: number; readonly at: number }[];
  /** The most pipelines seen alive at one moment, per issue. */
  readonly liveAtOnce: ReadonlyMap<string, number>;
  readonly unknownPrompts: readonly string[];
  readonly refusedGhCalls: readonly string[];
  /** Whether the daemon ended by itself when asked to stop. */
  readonly stoppedCleanly: boolean;
}

/** Rows of a table. A daemon that is just starting has the file before it has the tables. */
function rowsOf<Row>(state: string, table: string, query: string): readonly Row[] {
  const file = join(state, "durability.db");
  if (!existsSync(file)) return [];
  const db = new Database(file, { readonly: true });
  db.run("PRAGMA busy_timeout = 5000");
  try {
    const known = db.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?");
    return known.get(table) === null ? [] : (db.query(query).all() as Row[]);
  } finally {
    db.close();
  }
}

export function readJournal(state: string): readonly JournalEntry[] {
  type Row = { run_id: string; type: string; at: string; data: string };
  const query = "SELECT run_id, type, at, data FROM journal_entries ORDER BY at, run_id, seq";
  return rowsOf<Row>(state, "journal_entries", query).map((r) => ({
    stream: r.run_id,
    type: r.type,
    at: Date.parse(r.at),
    data: JSON.parse(r.data),
  }));
}

/** The daemon's own queue: one row for each start or retry of an issue. */
export function readQueue(state: string): readonly QueuedStart[] {
  type Row = { payload: string; outcome: string | null; epoch: number };
  const query =
    "SELECT payload, outcome, epoch FROM work_items WHERE run_id LIKE 'issue-%' ORDER BY seq";
  return rowsOf<Row>(state, "work_items", query).map(({ payload, outcome, epoch }) => {
    const { issue, retryAttempt } = JSON.parse(payload);
    return { issue, attempt: retryAttempt, outcome, claims: epoch };
  });
}

const read = (path: string): string => {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return ""; // the process ended while we looked
  }
};

/** Where the pipeline works, without the part that names its issue: the same for one repository. */
const placeOf = (pid: string): string => {
  try {
    return dirname(readlinkSync(`/proc/${pid}/cwd`));
  } catch {
    return ""; // the process ended while we looked
  }
};

/** The issues of the pipelines alive now in the world whose home is `home` (Linux: /proc). */
export function livePipelines(home: string): readonly string[] {
  const found = readdirSync("/proc").flatMap((pid) => {
    if (!/^\d+$/.test(pid)) return [];
    const argv = read(`/proc/${pid}/cmdline`).split("\0");
    const start = argv.indexOf("pipeline");
    // The router (`bash sw pipeline …`) and the program it starts are one pipeline.
    if (start < 0 || argv[start + 1] !== "start" || !argv.some((a) => a.endsWith("/src/cli.ts"))) {
      return [];
    }
    if (!read(`/proc/${pid}/environ`).split("\0").includes(`HOME=${home}`)) return [];
    const issue = Number(argv[argv.indexOf("--issue") + 1]);
    const parent = /^PPid:\s+(\d+)/m.exec(read(`/proc/${pid}/status`))?.[1];
    return Number.isInteger(issue) ? [{ pid, parent, issue: `${placeOf(pid)}#${issue}` }] : [];
  });
  // While a pipeline starts a program, its child looks like the pipeline for a moment.
  const pids = new Set(found.map((p) => p.pid));
  return found.filter((p) => !pids.has(p.parent ?? "")).map((p) => p.issue);
}

/** Watches the processes until stopped, and keeps the highest count per issue. */
export function watchPipelines(home: string) {
  const most = new Map<string, number>();
  const timer = setInterval(() => {
    const now = new Map<string, number>();
    for (const issue of livePipelines(home)) now.set(issue, (now.get(issue) ?? 0) + 1);
    for (const [issue, n] of now) most.set(issue, Math.max(most.get(issue) ?? 0, n));
  }, 200);
  return { most, stop: () => clearInterval(timer) };
}

/** What each stage of each run cost, failed ones too: one line for each time that a stage ran. */
export function stageCosts(journal: readonly JournalEntry[]): readonly string[] {
  return journal.flatMap(({ stream, type, data }) => {
    if (type !== "stage.completed" && type !== "stage.failed") return [];
    if (num(data.costUsd) === 0) return [];
    const ended = type === "stage.failed" ? ", failed" : "";
    return [`${stream} ${data.stage}: $${num(data.costUsd).toFixed(2)}${ended}`];
  });
}

const num = (x: unknown): number => (typeof x === "number" ? x : 0);

function readLedger(journal: readonly JournalEntry[]) {
  const costs = journal.filter((e) => e.stream === "intelligence:costs").map((e) => e.data);
  const tokens = (d: Readonly<Record<string, unknown>>) =>
    num(d.inputTokens ?? d.input_tokens) + num(d.outputTokens ?? d.output_tokens);
  const usd = costs.map((d) => num(d.costUsd ?? d.cost_usd));
  return {
    ledgerTokens: costs.reduce((sum, d) => sum + tokens(d), 0),
    ledgerUsd: usd.reduce((a, b) => a + b, 0),
    dearestCallUsd: Math.max(0, ...usd),
  };
}

export function collect(
  world: World,
  liveAtOnce: ReadonlyMap<string, number>,
  stoppedCleanly: boolean,
): Evidence {
  const journal = readJournal(world.state);
  const { store } = world.github;
  const pulls = store.listPulls("all");
  return {
    issues: store.listIssues({ state: "all" }).map((i) => ({
      number: i.number,
      state: i.state,
      labels: i.labels,
      comments: i.comments.map((c) => c.body),
    })),
    pulls: pulls.map((p) => ({
      state: p.state,
      body: p.body,
      conflicts: p.state === "open" && world.git.conflicts("main", p.headRef),
    })),
    mainCommits: world.git.newOnMain(),
    mergeCommits: pulls.flatMap((p) => (p.mergeSha ? [p.mergeSha] : [])),
    billedTokens: world.billed.tokens,
    ...readLedger(journal),
    dailyCapUsd: world.dailyCapUsd,
    spawns: journal
      .filter((e) => e.stream === "daemon:events" && e.type === "daemon.spawn")
      .filter((e) => (e.data.repo ?? store.repo) === store.repo)
      .map((e) => ({ issue: num(e.data.issue), at: e.at })),
    liveAtOnce,
    unknownPrompts: world.calls
      .filter(({ call }) => roleOf(call.prompt) === "unknown")
      .map(({ call }) => call.prompt.slice(0, 200)),
    refusedGhCalls: world.github.calls
      .filter((c) => /unsupported|unhandled|Unknown JSON field/i.test(c.stderr))
      .map((c) => `${c.argv.join(" ").slice(0, 160)}: ${c.stderr.trim().slice(0, 160)}`),
    stoppedCleanly,
  };
}

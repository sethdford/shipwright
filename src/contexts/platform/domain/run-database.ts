/**
 * The run database as `shipwright db` and `shipwright doctor` see it: what is in it, and what is wrong
 * with it. A run is called silent by how long earlier runs were silent, not by a fixed limit. Pure (F1).
 */
import { quantile } from "../../../shared/kernel/odds";
import type { RunEvent } from "../../../shared/kernel/run-history";
import { type RunSummary, summarizeRuns } from "../../../shared/kernel/run-summary";

export interface OpenWork {
  readonly id: string;
  readonly runId: string;
  readonly pool: string;
  /** How often a worker took it. */
  readonly epoch: number;
  readonly worker: string;
  /** Milliseconds since 1970; 0 when nobody ever held it. */
  readonly expiresAt: number;
  readonly notBefore: number;
}

export interface DatabaseFacts {
  readonly backend: "sqlite" | "postgres";
  /** The file, or the address without its password. */
  readonly place: string;
  readonly exists: boolean;
  /** Why it can't be read or trusted, if so. */
  readonly damage?: string;
  readonly schema: number;
  readonly schemaWanted: number;
  readonly bytes: number;
  readonly entries: number;
  /** Characters written to the journal in the last seven days, to tell how fast it grows. */
  readonly weekBytes: number;
  readonly work: readonly OpenWork[];
  /** GitHub writes that were begun and never confirmed. */
  readonly unconfirmed: readonly string[];
}

export interface Finding {
  readonly level: "bad" | "look";
  readonly text: string;
  readonly next: string;
}

const MB = 1_048_576;
const HOUR = 3600;
/** With fewer gaps than this, one hour counts as too long. */
const MIN_GAPS = 20;
/** An item that is ready for so long without a worker has none coming. */
const UNCLAIMED_MS = 10 * 60_000;

export const megabytes = (bytes: number): string => `${(bytes / MB).toFixed(1)} MB`;

export function span(seconds: number): string {
  if (seconds < 90) return `${Math.max(0, Math.round(seconds))} s`;
  if (seconds < 90 * 60) return `${Math.round(seconds / 60)} min`;
  return seconds < 48 * HOUR
    ? `${Math.round(seconds / HOUR)} h`
    : `${Math.round(seconds / (24 * HOUR))} days`;
}

/** The longest silence that is still normal: only 1 in 100 gaps between two events was longer. */
export function usualSilence(events: readonly RunEvent[]): number {
  const last = new Map<string, number>();
  const gaps: number[] = [];
  for (const { run_id, ts_epoch } of events) {
    if (!run_id) continue;
    const before = last.get(run_id);
    if (before !== undefined && ts_epoch > before) gaps.push(ts_epoch - before);
    last.set(run_id, ts_epoch);
  }
  return gaps.length < MIN_GAPS ? HOUR : Math.max(5 * 60, 2 * (quantile(gaps, 0.99) ?? HOUR));
}

const nameOf = (run: RunSummary): string => (run.issue ? `the run of issue ${run.issue}` : run.id);

function silentRuns(
  facts: DatabaseFacts,
  events: readonly RunEvent[],
  runs: readonly RunSummary[],
  now: number,
): Finding[] {
  const limit = usualSilence(events);
  const held = new Set(facts.work.filter((w) => w.expiresAt > now).map((w) => w.runId));
  return runs.flatMap((run) => {
    const quiet = (now - (Date.parse(run.lastTs) || now)) / 1000;
    if (run.status !== "running" || held.has(run.id) || quiet <= limit) return [];
    const where = run.lastStage ? ` in ${run.lastStage}` : "";
    return [
      {
        level: "look" as const,
        text: `${nameOf(run)} stopped${where} without an end: silent for ${span(quiet)}, when ${span(limit)} is already unusual, and no worker holds it`,
        next: "shipwright pipeline resume, in its folder; or start it again",
      },
    ];
  });
}

function queueFindings(facts: DatabaseFacts, now: number): Finding[] {
  const ready = facts.work.filter(
    (w) => /^daemon:/.test(w.pool) && w.expiresAt <= now && w.notBefore <= now,
  );
  const working = facts.work.some((w) => w.expiresAt > now);
  const since = Math.max(0, ...ready.map((w) => now - Math.max(w.expiresAt, w.notBefore)));
  if (ready.length === 0 || working || since < UNCLAIMED_MS) return [];
  return [
    {
      level: "look",
      text: `${ready.length} issue(s) wait for a worker and none is running`,
      next: "shipwright daemon start",
    },
  ];
}

function storeFindings(facts: DatabaseFacts): Finding[] {
  const found: Finding[] = [];
  if (facts.schema < facts.schemaWanted) {
    found.push({
      level: "look",
      text: `its layout is version ${facts.schema}, this Shipwright uses ${facts.schemaWanted}`,
      next: "shipwright db migrate",
    });
  }
  if (facts.schema > facts.schemaWanted) {
    found.push({
      level: "bad",
      text: `a newer Shipwright made it (layout ${facts.schema}, this one knows ${facts.schemaWanted})`,
      next: "shipwright upgrade",
    });
  }
  return found;
}

/** A write that another live worker is just doing is not a finding. */
function writeFindings(facts: DatabaseFacts, now: number): Finding[] {
  if (facts.unconfirmed.length === 0 || facts.work.some((w) => w.expiresAt > now)) return [];
  const [first] = facts.unconfirmed;
  return [
    {
      level: "look",
      text: `${facts.unconfirmed.length} GitHub write(s) were begun and never confirmed, such as ${first}`,
      next: "Look on GitHub whether it happened; a resumed run checks that by itself",
    },
  ];
}

export function findingsOf(
  facts: DatabaseFacts,
  events: readonly RunEvent[],
  now: number,
): readonly Finding[] {
  if (facts.damage) {
    return [
      {
        level: "bad",
        text: `it can't be read: ${facts.damage}`,
        next: "shipwright db import <a copy made by db export>; the damaged file is kept",
      },
    ];
  }
  if (!facts.exists) return [];
  return [
    ...storeFindings(facts),
    ...writeFindings(facts, now),
    ...silentRuns(facts, events, summarizeRuns(events), now),
    ...queueFindings(facts, now),
  ];
}

export const renderFindings = (findings: readonly Finding[]): readonly string[] =>
  findings.flatMap(({ level, text, next }) => [
    `${level === "bad" ? "✗" : "⚠"} ${text}`,
    `  Next: ${next}`,
  ]);

function countLine(runs: readonly RunSummary[]): string {
  const count = (status: RunSummary["status"]) => runs.filter((r) => r.status === status).length;
  const parts = [
    `${count("success")} shipped`,
    `${count("failure")} failed`,
    `${count("stopped")} replaced`,
    `${count("running")} open`,
    `${count("waiting")} waiting for a person`,
  ];
  return `Runs:    ${runs.length} (${parts.join(", ")})`;
}

export function renderDatabase(
  facts: DatabaseFacts,
  events: readonly RunEvent[],
  now: number,
): string {
  const last = Math.max(0, ...events.map((e) => e.ts_epoch));
  const held = facts.work.filter((w) => w.expiresAt > now).length;
  return [
    `Run database: ${facts.place} (${facts.backend}, layout ${facts.schema})`,
    `Size:    ${megabytes(facts.bytes)}, ${facts.entries} journal entries, ${megabytes(facts.weekBytes)} written in the last 7 days`,
    countLine(summarizeRuns(events)),
    `Work:    ${held} held by a worker, ${facts.work.length - held} not`,
    last > 0 ? `Last:    ${span(now / 1000 - last)} ago` : "Last:    nothing written yet",
  ].join("\n");
}

const STATUSES: readonly RunSummary["status"][] = [
  "running",
  "waiting",
  "success",
  "failure",
  "stopped",
];
export const isRunStatus = (word: string): word is RunSummary["status"] =>
  (STATUSES as readonly string[]).includes(word);
export const RUN_STATUSES = STATUSES.join("|");

export const renderRunRow = (run: RunSummary): string =>
  [
    run.startedAt.slice(0, 16).replace("T", " "),
    run.status.padEnd(7),
    (run.issue ? `#${run.issue}` : "-").padEnd(7),
    (run.lastStage ?? "-").padEnd(18),
    span(run.durationS).padStart(8),
    `$${run.costUsd.toFixed(2)}`.padStart(8),
    run.prUrl ?? "",
  ]
    .join("  ")
    .trimEnd();

/** The runs that ended before `cutoff` (seconds): only what a resume of them needs can go. */
export const spareRuns = (events: readonly RunEvent[], cutoff: number): readonly string[] =>
  summarizeRuns(events)
    .filter((run) => run.status !== "running" && run.status !== "waiting")
    .filter((run) => Date.parse(run.lastTs) / 1000 < cutoff)
    .map((run) => run.id);

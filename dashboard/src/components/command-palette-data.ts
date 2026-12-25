// Pure scoring, filtering, and command construction for the command palette.

import { issueLabel } from "../core/helpers";
import type { FleetState, IssueRef } from "../types/api";

export type CommandKind = "destination" | "run" | "action";

export interface Command {
  id: string;
  label: string;
  kind: CommandKind;
  keys?: string[];
  keywords?: string;
  needsQuery?: boolean;
  danger?: boolean;
  run(): void;
}

export interface CommandContext {
  destinations: ReadonlyArray<{ id: string; label: string; key: string }>;
  fleet: FleetState | null;
  canAct: boolean;
  go(dest: string): void;
  openRun(issue: IssueRef): void;
  isPaused(issue: IssueRef): boolean;
  pauseRun(issue: IssueRef): void;
  resumeRun(issue: IssueRef): void;
  stopRun(issue: IssueRef, stage: string): void;
  emergencyBrake(): void;
  brakeEngaged?: boolean;
  toggleTheme(): void;
  showShortcuts(): void;
}

const MAX_RESULTS = 50;

/** Fuzzy score of `query` against `text`, higher is better, -1 when it does not match. */
export function scoreMatch(query: string, text: string): number {
  const q = query.trim().toLowerCase();
  const t = text.toLowerCase();
  if (!q) return 0;
  const at = t.indexOf(q);
  if (at !== -1) {
    const wordStart = at === 0 || /[\s#:/-]/.test(t[at - 1]);
    return 1000 - at + (wordStart ? 200 : 0);
  }
  let score = 0;
  let pos = -1;
  for (const ch of q) {
    if (ch === " ") continue;
    const next = t.indexOf(ch, pos + 1);
    if (next === -1) return -1;
    score += next === pos + 1 ? 5 : 1;
    pos = next;
  }
  return score;
}

export function filterCommands(
  commands: readonly Command[],
  query: string,
): Command[] {
  const q = query.trim();
  if (!q) return commands.filter((c) => !c.needsQuery).slice(0, MAX_RESULTS);
  return commands
    .map((c, i) => ({
      c,
      i,
      s: scoreMatch(q, `${c.label} ${c.keywords ?? ""}`),
    }))
    .filter((x) => x.s >= 0)
    .sort((a, b) => b.s - a.s || a.i - b.i)
    .slice(0, MAX_RESULTS)
    .map((x) => x.c);
}

function runActionCommands(
  ctx: CommandContext,
  p: { issue: IssueRef; stage: string },
): Command[] {
  const n = p.issue;
  const toggle: Command = ctx.isPaused(n)
    ? {
        id: `resume-${n}`,
        label: `Resume run ${issueLabel(n)}`,
        kind: "action",
        needsQuery: true,
        run: () => ctx.resumeRun(n),
      }
    : {
        id: `pause-${n}`,
        label: `Pause run ${issueLabel(n)}`,
        kind: "action",
        needsQuery: true,
        run: () => ctx.pauseRun(n),
      };
  const stop: Command = {
    id: `stop-${n}`,
    label: `Stop run ${issueLabel(n)}…`,
    kind: "action",
    needsQuery: true,
    danger: true,
    run: () => ctx.stopRun(n, p.stage),
  };
  return [toggle, stop];
}

function buildActionCommands(
  ctx: CommandContext,
  runs: NonNullable<FleetState["pipelines"]>,
): Command[] {
  const brake: Command = {
    id: "brake",
    label: ctx.brakeEngaged
      ? "Release the emergency brake…"
      : "Engage the emergency brake…",
    kind: "action",
    danger: true,
    keywords: "pause all stop release",
    run: ctx.emergencyBrake,
  };
  return [brake, ...runs.flatMap((p) => runActionCommands(ctx, p))];
}

function baseCommands(ctx: CommandContext): Command[] {
  const dests: Command[] = ctx.destinations.map((d) => ({
    id: `go-${d.id}`,
    label: `Go to ${d.label}`,
    kind: "destination",
    keys: ["g", d.key],
    run: () => ctx.go(d.id),
  }));
  const globals: Command[] = [
    {
      id: "audit",
      label: "Open the audit log",
      kind: "action",
      keywords: "safety activity",
      run: () => ctx.go("safety"),
    },
    {
      id: "theme",
      label: "Change theme",
      kind: "action",
      keywords: "dark light system",
      run: ctx.toggleTheme,
    },
    {
      id: "keys",
      label: "Show keyboard shortcuts",
      kind: "action",
      keys: ["?"],
      keywords: "help",
      run: ctx.showShortcuts,
    },
  ];
  return [...dests, ...globals];
}

/** Builds the command list from the current state. Actions are left out for viewers. */
export function buildCommands(ctx: CommandContext): Command[] {
  const runs = ctx.fleet?.pipelines ?? [];
  const runCmds: Command[] = runs.map((p) => ({
    id: `open-${p.issue}`,
    label: `Open run ${issueLabel(p.issue)} ${p.title || "Untitled"}`,
    kind: "run",
    keywords: p.stage,
    run: () => ctx.openRun(p.issue),
  }));
  const [dests, globals] = [
    baseCommands(ctx).slice(0, ctx.destinations.length),
    baseCommands(ctx).slice(ctx.destinations.length),
  ];
  const out = [...dests, ...runCmds, ...globals];
  return ctx.canAct ? [...out, ...buildActionCommands(ctx, runs)] : out;
}

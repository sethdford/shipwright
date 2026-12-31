/**
 * A big issue as small ones (ADR-0064): what a piece looks like, which one is next, and what the
 * whole issue has spent. GitHub holds the state, because a CI machine is gone after its run. Pure (F1).
 */
import type { DecomposeSubtask } from "./decompose";

export const SPLIT_LABELS = {
  /** A person allows this one issue to be split. */
  allowed: "split:ok",
  parent: "split:parent",
  piece: "split:piece",
  /** The piece was handed to the pipeline once; retries are the pipeline's own business. */
  started: "split:started",
  /** Set on the parent while a person has to act. */
  stuck: "split:stuck",
} as const;
/** The label that hands an issue to the pipeline. */
export const QUEUE_LABEL = "shipwright";
/** On GitHub Actions the pipeline leaves the first three, a daemon the last. */
const HOLD_LABELS = [
  "shipwright-stuck",
  "shipwright-failed",
  "shipwright-infra-issue",
  "pipeline/failed",
];
/** A daemon's label for the issue it works on. */
const AT_WORK = "in-progress";

/** What one split issue may spend: its plan and every run of every piece. */
export const SPLIT_BUDGET_USD = 36;
/** What one pipeline run may spend; also what a run counts as when nobody recorded its cost. */
export const RUN_BUDGET_USD = 12;
/** The most that planning the split may cost. */
export const PLAN_COST_USD = 1;

export interface SplitIssue {
  readonly number: number;
  readonly title: string;
  readonly body: string;
  readonly open: boolean;
  /** Closed as completed, not as "not planned" or a duplicate. */
  readonly completed: boolean;
  readonly labels: readonly string[];
}

export interface Piece extends SplitIssue {
  readonly parent: number;
  readonly index: number;
  readonly of: number;
}

/** One recorded end or pause of a pipeline run. */
export interface RunCost {
  readonly issue: number;
  /** The GitHub Actions run, when it was one. */
  readonly runId: string | null;
  readonly costUsd: number | null;
  readonly waiting: boolean;
}

export type SplitStep =
  | { readonly kind: "done" }
  | { readonly kind: "running"; readonly piece: Piece }
  | { readonly kind: "start"; readonly piece: Piece }
  | { readonly kind: "stuck"; readonly why: string };

const MARKER = /<!-- shipwright-piece: parent=(\d{1,9}) index=(\d{1,2}) of=(\d{1,2}) -->/;

export const hasLabel = (issue: Pick<SplitIssue, "labels">, label: string): boolean =>
  issue.labels.some((l) => l.toLowerCase() === label);

/** The issue as a piece, or null. Only the label makes one: anybody can type the marker. */
export function asPiece(issue: SplitIssue): Piece | null {
  const found = hasLabel(issue, SPLIT_LABELS.piece) ? MARKER.exec(issue.body) : null;
  if (!found) return null;
  return { ...issue, parent: Number(found[1]), index: Number(found[2]), of: Number(found[3]) };
}

export const piecesOf = (issues: readonly SplitIssue[], parent: number): readonly Piece[] =>
  issues
    .map(asPiece)
    .filter((p): p is Piece => p?.parent === parent)
    .sort((a, b) => a.index - b.index);

/** The subtasks in an order in which each one comes after all that it depends on. */
export function inOrder(subtasks: readonly DecomposeSubtask[]): readonly DecomposeSubtask[] {
  const done = new Set<number>();
  const order: DecomposeSubtask[] = [];
  const visit = (i: number): void => {
    const task = subtasks[i];
    if (!task || done.has(i)) return;
    done.add(i);
    for (const d of task.depends_on) visit(d);
    order.push(task);
  };
  subtasks.forEach((_, i) => {
    visit(i);
  });
  return order;
}

const bullets = (lines: readonly string[]): string => lines.map((l) => `- ${l}`).join("\n");
/** Model text that came from an issue: it may not form a marker of ours. */
const plain = (text: string): string => text.replaceAll("<!--", "").replaceAll("-->", "").trim();

/** The planner, the writer of the acceptance tests and the engineer all read it in the issue. */
const PIECE_LIMIT =
  "**Size limit:** the whole pull request changes at most 150 lines in 6 files. A larger one cannot merge by itself. Lines added to test files don't count, and removed ones do. Keep the acceptance tests short all the same: one table of cases instead of many tests, and nothing that is not in the criteria above.";

export function renderPiece(
  parent: Pick<SplitIssue, "number" | "title">,
  order: readonly DecomposeSubtask[],
  at: number,
): { readonly title: string; readonly body: string } {
  const task = order[at] as DecomposeSubtask;
  const others = order.map(
    (t, i) => `${i + 1}. ${plain(t.title)}${i === at ? " (this issue)" : ""}`,
  );
  const criteria = (task.acceptance_criteria ?? []).map(plain).filter(Boolean);
  const body = [
    plain(task.description),
    ...(criteria.length > 0 ? ["## Acceptance criteria", bullets(criteria)] : []),
    ...(task.test_approach ? ["## How to test", plain(task.test_approach)] : []),
    "## Scope",
    [
      `This is piece ${at + 1} of ${order.length} of #${parent.number}. Do only this piece. The pieces before it are already merged; leave the later ones alone.`,
      ...others,
    ].join("\n"),
    PIECE_LIMIT,
    `<!-- shipwright-piece: parent=${parent.number} index=${at + 1} of=${order.length} -->`,
  ].join("\n\n");
  return {
    title: `${plain(task.title)} (#${parent.number}, piece ${at + 1} of ${order.length})`,
    body,
  };
}

function whyHeld(piece: Piece, costs: readonly RunCost[]): string | null {
  const held = HOLD_LABELS.find((l) => hasLabel(piece, l));
  if (held) return `Piece #${piece.number} stopped and carries the label \`${held}\`.`;
  if (hasLabel(piece, AT_WORK)) return null;
  if (!hasLabel(piece, QUEUE_LABEL))
    return `The pipeline handed piece #${piece.number} back; its last comment says why.`;
  if (costs.filter((c) => c.issue === piece.number).at(-1)?.waiting)
    return `Piece #${piece.number} waits for a person; its pull request or last comment says why.`;
  return null;
}

/** What to do for a split issue now. Its pieces run one at a time, each on the merged ones before it. */
export function nextStep(pieces: readonly Piece[], costs: readonly RunCost[]): SplitStep {
  const total = pieces[0]?.of ?? 0;
  if (total === 0 || pieces.length !== total || pieces.some((p, i) => p.index !== i + 1))
    return { kind: "stuck", why: "Its pieces are not complete: some are missing or there twice." };
  const piece = pieces.find((p) => !p.completed);
  if (!piece) return { kind: "done" };
  if (!piece.open) {
    const why = `Piece #${piece.number} was closed without being done. Reopen it, or close it as completed to go on without it.`;
    return { kind: "stuck", why };
  }
  if (!hasLabel(piece, SPLIT_LABELS.started)) return { kind: "start", piece };
  const why = whyHeld(piece, costs);
  return why ? { kind: "stuck", why } : { kind: "running", piece };
}

/**
 * What the split issue has spent. `runs` are the pipeline runs that the bot announced on the pieces;
 * one without a recorded cost counts as a full run budget, so a lost record never makes room.
 */
export function spentUsd(
  pieces: readonly Piece[],
  costs: readonly RunCost[],
  runs: readonly string[],
): number {
  const own = costs.filter((c) => pieces.some((p) => p.number === c.issue));
  const known = new Set(own.map((c) => c.runId));
  const lost = [...new Set(runs)].filter((id) => !known.has(id)).length;
  const told = own.reduce((sum, c) => sum + (c.costUsd ?? RUN_BUDGET_USD), 0);
  return PLAN_COST_USD + told + lost * RUN_BUDGET_USD;
}

/** Another run fits only when all of its own budget does. */
export const canAffordRun = (spent: number): boolean => spent + RUN_BUDGET_USD <= SPLIT_BUDGET_USD;

export const overBudget = (spent: number, piece: number): string =>
  `This issue has spent $${spent.toFixed(2)} of its $${SPLIT_BUDGET_USD}, and one more run may take $${RUN_BUDGET_USD}. To go on, start the run for piece #${piece} yourself: \`gh workflow run shipwright-pipeline.yml -f issue_number=${piece}\`.`;

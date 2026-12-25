/** `decompose split`, `advance` and `afford`: a big issue as small ones, each through the pipeline (ADR-0064). */
import type { AdapterError } from "../../../shared/kernel/ports";
import { err, ok, type Result } from "../../../shared/kernel/result";
import type { DecomposeRunOutcome } from "../domain/decompose";
import {
  asPiece,
  canAffordRun,
  hasLabel,
  inOrder,
  nextStep,
  overBudget,
  type Piece,
  piecesOf,
  QUEUE_LABEL,
  renderPiece,
  SPLIT_BUDGET_USD,
  SPLIT_LABELS,
  type SplitIssue,
  spentUsd,
} from "../domain/split";
import type { DecomposePort } from "../ports";
import type { SplitPort } from "../split-ports";
import { analyzeIssue } from "./decompose-analysis";

/** The answer "no" of `split` (fits one pull request) and `afford` (no budget left). */
export const SPLIT_NO = 3;
/** Aims below the merge rule's 150 lines and 6 files, because an estimate is often too low. */
const PIECE_SIZE =
  "at most 150 changed lines in 6 files, tests and wiring included; a larger one always waits for a person. " +
  "Tests are usually two thirds of those lines, so plan about 50 lines of code for each subtask. " +
  "Reading new data through a port touches five files or more: make that a subtask of its own";

type Step<T> = Promise<Result<T, AdapterError>>;

const say = (stdout: string, exitCode = 0): DecomposeRunOutcome => ({
  exitCode,
  stdout: `${stdout}\n`,
  stderr: "",
});
const fail = (why: string): DecomposeRunOutcome => ({
  exitCode: 1,
  stdout: "",
  stderr: `✗ ${why}\n`,
});

/** Why this issue may not be split, or null. */
function refusal(issue: SplitIssue): string | null {
  if (!issue.open) return `Issue #${issue.number} is closed`;
  if (hasLabel(issue, SPLIT_LABELS.piece))
    return `Issue #${issue.number} is itself a piece, and pieces are not split again`;
  if (!hasLabel(issue, SPLIT_LABELS.allowed))
    return `Nobody allowed a split of #${issue.number}: add the label ${SPLIT_LABELS.allowed} (up to $${SPLIT_BUDGET_USD} in total)`;
  return null;
}

/** A try that stopped halfway left pieces whose parent was never marked. None was started: close them. */
async function closeLeftovers(port: SplitPort, parent: number): Step<void> {
  const all = await port.labelled(SPLIT_LABELS.piece);
  if (!all.ok) return all;
  const open = piecesOf(all.value, parent).filter((p) => p.open);
  const busy = open.find((p) => hasLabel(p, SPLIT_LABELS.started));
  if (busy)
    return err({ kind: "failed", message: `its piece #${busy.number} was already started` });
  for (const piece of open) {
    const closed = await port.close(
      piece.number,
      `Left over from a split of #${parent} that did not finish.`,
    );
    if (!closed.ok) return closed;
    const off = await port.relabel(piece.number, [], [SPLIT_LABELS.piece]);
    if (!off.ok) return off;
  }
  return ok(undefined);
}

async function filePieces(
  port: SplitPort,
  drafts: readonly { readonly title: string; readonly body: string }[],
): Step<readonly number[]> {
  const numbers: number[] = [];
  for (const { title, body } of drafts) {
    const made = await port.createIssue(title, body, [SPLIT_LABELS.piece]);
    if (!made.ok) return made;
    numbers.push(made.value);
  }
  return ok(numbers);
}

/** Files the pieces and only then marks the parent: `advance` looks at marked parents alone. */
async function file(
  port: SplitPort,
  parent: SplitIssue,
  drafts: readonly { readonly title: string; readonly body: string }[],
  why: string,
): Step<readonly number[]> {
  const labels = await port.ensureLabels();
  if (!labels.ok) return labels;
  const cleared = await closeLeftovers(port, parent.number);
  if (!cleared.ok) return cleared;
  const refused = await port.refusedByIntake(drafts.map((d) => d.title));
  if (!refused.ok) return refused;
  if (refused.value) return err({ kind: "failed", message: refused.value });
  const filed = await filePieces(port, drafts);
  if (!filed.ok) return filed;
  const marked = await port.relabel(
    parent.number,
    [SPLIT_LABELS.parent],
    hasLabel(parent, QUEUE_LABEL) ? [QUEUE_LABEL] : [],
  );
  if (!marked.ok) return marked;
  const list = filed.value.map((n, i) => `${i + 1}. #${n}`).join("\n");
  const note = `Split into ${filed.value.length} pieces. Each one is built, tested and merged as its own pull request before the next one starts. Together they may spend $${SPLIT_BUDGET_USD}.\n\n${why}\n\n${list}`;
  const told = await port.comment(parent.number, note);
  return told.ok ? filed : told;
}

export async function splitIssue(
  number: number,
  port: SplitPort,
  planner: DecomposePort,
): Promise<DecomposeRunOutcome> {
  const issue = await port.issue(number);
  if (!issue.ok) return fail(issue.error.message);
  if (hasLabel(issue.value, SPLIT_LABELS.parent)) return say(`✓ Issue #${number} is already split`);
  const no = refusal(issue.value);
  if (no) return fail(no);
  const plan = await analyzeIssue(planner, number, PIECE_SIZE);
  if (!plan.ok) return fail(plan.error);
  if (!plan.value.should_decompose)
    return say(`✓ Issue #${number} fits one pull request: ${plan.value.reasoning}`, SPLIT_NO);
  const order = inOrder(plan.value.subtasks);
  const drafts = order.map((_, i) => renderPiece(issue.value, order, i));
  const filed = await file(port, issue.value, drafts, plan.value.reasoning.replaceAll("<!--", ""));
  if (!filed.ok) return fail(`Issue #${number} was not split: ${filed.error.message}`);
  return say(
    [
      `✓ Issue #${number} is split into ${filed.value.length} pieces:`,
      ...drafts.map((d, i) => `  #${filed.value[i]} ${d.title}`),
    ].join("\n"),
  );
}

async function spentOn(port: SplitPort, pieces: readonly Piece[]): Step<number> {
  const runs: string[] = [];
  for (const piece of pieces.filter((p) => hasLabel(p, SPLIT_LABELS.started))) {
    const announced = await port.announcedRuns(piece.number);
    if (!announced.ok) return announced;
    runs.push(...announced.value);
  }
  return ok(spentUsd(pieces, await port.runCosts(), runs));
}

/** Tells the parent's readers once; the label remembers that they were told. */
async function tellStuck(port: SplitPort, parent: SplitIssue, why: string): Step<string> {
  if (hasLabel(parent, SPLIT_LABELS.stuck)) return ok(`#${parent.number}: still waits. ${why}`);
  const told = await port.comment(parent.number, `⏸ **The split waits for a person.** ${why}`);
  if (!told.ok) return told;
  const marked = await port.relabel(parent.number, [SPLIT_LABELS.stuck], []);
  return marked.ok ? ok(`#${parent.number}: waits for a person. ${why}`) : marked;
}

async function unstick(port: SplitPort, parent: SplitIssue): Step<void> {
  if (!hasLabel(parent, SPLIT_LABELS.stuck)) return ok(undefined);
  return port.relabel(parent.number, [], [SPLIT_LABELS.stuck]);
}

async function start(
  port: SplitPort,
  parent: SplitIssue,
  piece: Piece,
  spent: number,
): Step<string> {
  if (!canAffordRun(spent)) return tellStuck(port, parent, overBudget(spent, piece.number));
  const free = await unstick(port, parent);
  if (!free.ok) return free;
  const queued = await port.relabel(piece.number, [QUEUE_LABEL, SPLIT_LABELS.started], []);
  if (!queued.ok) return queued;
  return ok(
    `#${parent.number}: started piece ${piece.index} of ${piece.of}, #${piece.number} ($${spent.toFixed(2)} spent)`,
  );
}

async function finish(
  port: SplitPort,
  parent: SplitIssue,
  pieces: readonly Piece[],
  spent: number,
): Step<string> {
  const list = pieces.map((p) => `- #${p.number}`).join("\n");
  const note = `✅ All ${pieces.length} pieces are done, for at most $${spent.toFixed(2)}:\n\n${list}`;
  const closed = await port.close(parent.number, note);
  if (!closed.ok) return closed;
  // A person who reopens the issue wants something else: it is no longer a split to follow.
  const off = await port.relabel(parent.number, [], [SPLIT_LABELS.parent, SPLIT_LABELS.stuck]);
  return off.ok ? ok(`#${parent.number}: all ${pieces.length} pieces are done; closed`) : off;
}

async function advanceOne(
  port: SplitPort,
  parent: SplitIssue,
  all: readonly SplitIssue[],
): Step<string> {
  const pieces = piecesOf(all, parent.number);
  const step = nextStep(pieces, await port.runCosts());
  if (step.kind === "stuck") return tellStuck(port, parent, step.why);
  if (step.kind === "running") {
    const free = await unstick(port, parent);
    return free.ok
      ? ok(`#${parent.number}: piece #${step.piece.number} is with the pipeline`)
      : free;
  }
  const spent = await spentOn(port, pieces);
  if (!spent.ok) return spent;
  return step.kind === "done"
    ? finish(port, parent, pieces, spent.value)
    : start(port, parent, step.piece, spent.value);
}

/** Moves every split issue one step on. One that cannot be read does not hold up the others. */
export async function advanceSplits(port: SplitPort): Promise<DecomposeRunOutcome> {
  const marked = await port.labelled(SPLIT_LABELS.parent);
  if (!marked.ok) return fail(`Cannot list the split issues: ${marked.error.message}`);
  const parents = marked.value.filter((p) => p.open);
  if (parents.length === 0) return say("✓ No split issue is open");
  const all = await port.labelled(SPLIT_LABELS.piece);
  if (!all.ok) return fail(`Cannot list the pieces: ${all.error.message}`);
  const lines: string[] = [];
  const failed: string[] = [];
  for (const parent of parents) {
    const res = await advanceOne(port, parent, all.value);
    if (res.ok) lines.push(res.value);
    else failed.push(`✗ #${parent.number}: ${res.error.message}`);
  }
  return {
    exitCode: failed.length > 0 ? 1 : 0,
    stdout: lines.map((l) => `${l}\n`).join(""),
    stderr: failed.map((l) => `${l}\n`).join(""),
  };
}

/** May the pipeline start one more run for this issue? Always, unless it is a piece without budget. */
export async function affordRun(number: number, port: SplitPort): Promise<DecomposeRunOutcome> {
  const issue = await port.issue(number);
  if (!issue.ok) return fail(issue.error.message);
  if (!hasLabel(issue.value, SPLIT_LABELS.piece)) return say(`✓ Issue #${number} is not a piece`);
  const piece = asPiece(issue.value);
  if (!piece) return fail(`Issue #${number} is a piece that names no parent`);
  const all = await port.labelled(SPLIT_LABELS.piece);
  if (!all.ok) return fail(all.error.message);
  const spent = await spentOn(port, piecesOf(all.value, piece.parent));
  if (!spent.ok) return fail(spent.error.message);
  return canAffordRun(spent.value)
    ? say(`✓ #${piece.parent} has spent $${spent.value.toFixed(2)} of $${SPLIT_BUDGET_USD}`)
    : say(overBudget(spent.value, number), SPLIT_NO);
}

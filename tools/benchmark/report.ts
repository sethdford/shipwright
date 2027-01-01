/**
 * Writes the result of the public benchmark from Harbor's job folders.
 *
 *   bun tools/benchmark/report.ts <job folder…>
 *
 * Other arms (docs/benchmark/public.md) each get a comparison of their own with plain Claude Code.
 */
import { type Comparison, type Contestant, compare, type Estimate } from "./compare";
import { allReady, asReady, notReady } from "./ready";
import { type Trial, trialsIn } from "./trials";
import { renderVouching } from "./vouching";

const percent = (n: number): string => `${(n * 100).toFixed(1)}%`;
const points = (n: number): string => `${n < 0 ? "−" : "+"}${Math.abs(n * 100).toFixed(1)}`;
const dollars = (n: number): string => (Number.isFinite(n) ? `$${n.toFixed(2)}` : "no limit");
const range = (e: Estimate, show: (n: number) => string): string =>
  `${show(e.value)} (${show(e.low)} to ${show(e.high)})`;

const verdictOn = (name: string): Readonly<Record<Comparison["verdict"], string>> => ({
  wins: `${name} solves more, and the two ranges do not overlap.`,
  ahead: `${name} solves more task by task, but the two ranges overlap, so this is not the win we set out for.`,
  "no difference shown": "The runs do not show a difference in either direction.",
  behind: "Plain Claude Code solves more task by task, though the two ranges overlap.",
  loses: "Plain Claude Code solves more, and the two ranges do not overlap.",
});

function row(label: string, c: Comparison, cell: (x: Contestant) => string | number): string {
  return `| ${label} | ${cell(c.ours)} | ${cell(c.theirs)} |`;
}

const cost = (x: Contestant): string => {
  if (x.costPerSolved) return range(x.costPerSolved, dollars);
  return x.unknownCosts > 0 ? `unknown for ${x.unknownCosts} tries` : "solved none";
};

export function renderComparison(c: Comparison, name = "Shipwright"): string {
  const lines = [
    `**${verdictOn(name)[c.verdict]}**`,
    "",
    `| | ${name} | Plain Claude Code |`,
    "| --- | --- | --- |",
    row("Solved, with the 95% range", c, (x) => range(x.solveRate, percent)),
    row("Cost per solved issue", c, cost),
    row("Tries solved", c, (x) => `${x.solved} of ${x.tries}`),
    row("Handed in a wrong change", c, (x) => x.wrong),
    row("Handed in nothing", c, (x) => x.gaveUp),
    row("Median minutes", c, (x) => x.medianMinutes ?? "unknown"),
    row("Broken tries, not counted", c, (x) => x.invalid),
    "",
    `Task by task, ${name} solves ${range(c.difference, points)} percentage points against plain Claude Code, on ${c.ours.tasks} tasks.`,
  ];
  if (c.leftOut.length > 0) lines.push("", `Left out for both: ${c.leftOut.join(", ")}.`);
  return lines.join("\n");
}

/** The second number: of the solved tries, which a person could merge as they are. It decides no claim. */
export function renderReady(
  ours: readonly Trial[],
  theirs: readonly Trial[],
  name = "Shipwright",
): string {
  const unsaved = [...ours, ...theirs].filter((t) => t.outcome === "solved" && !t.faults).length;
  if (unsaved > 0)
    return `Ready to merge: not scored, because ${unsaved} solved tries have no saved change.`;
  const each = compare(asReady(ours), asReady(theirs));
  const every = compare(allReady(ours), allReady(theirs));
  const why = (trials: readonly Trial[]): string =>
    notReady(trials)
      .map(([fault, n]) => `${fault} (${n})`)
      .join(", ") || "nothing";
  return [
    `| | ${name} | Plain Claude Code |`,
    "| --- | --- | --- |",
    row("Ready to merge, with the 95% range", each, (x) => range(x.solveRate, percent)),
    row("Ready in every try of a task", every, (x) => `${x.solved} of ${x.tasks} tasks`),
    `| What kept solved tries from it | ${why(ours)} | ${why(theirs)} |`,
    "",
    `Task by task, ${name} is ready in every try on ${range(every.difference, points)} percentage points more tasks than plain Claude Code.`,
  ].join("\n");
}

/** Pi has nothing of Shipwright in it, and it never says whether it is sure. */
const nameOf = (agent: string): string => (agent === "plain-pi" ? "Pi" : "Shipwright");

if (import.meta.main) {
  const trials = process.argv.slice(2).flatMap((dir) => trialsIn(dir));
  const by = (agent: string): readonly Trial[] => trials.filter((t) => t.agent === agent);
  const models = new Set(trials.map((t) => t.model));
  if (models.size !== 1) {
    console.error(
      `the tries must use one model, and these use ${[...models].join(", ") || "none"}`,
    );
    process.exit(2);
  }
  const ours = [...new Set(trials.map((t) => t.agent))].filter((a) => a !== "plain-claude").sort();
  for (const agent of ours) {
    if (agent !== "shipwright") console.log(`\n## ${agent}\n`);
    console.log(renderComparison(compare(by(agent), by("plain-claude")), nameOf(agent)));
    console.log(`\n${renderReady(by(agent), by("plain-claude"), nameOf(agent))}`);
    if (agent !== "shipwright" && agent !== "plain-pi")
      console.log(`\n${renderVouching(by(agent))}`);
  }
}

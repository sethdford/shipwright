/**
 * Trains the verifier on graded changes and says whether it may be believed (ADR-0099). Costs nothing.
 *
 *   bun tools/verifier/train.ts <job folder…> [--final <job folder>]…
 *
 * A final folder gives the last word, and only once: a set that was looked at has begun to shape the next try.
 */
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { byRepository, type Hidden, type Judgement, judge, RULE } from "./judge-hidden";
import { labelsIn } from "./labels";

const three = (n: number): string => n.toFixed(3);

const row = (h: Hidden): string =>
  `| ${h.set} | ${three(h.brier)} | ${h.auc === null ? "unknown" : three(h.auc)} | ${h.wouldMerge} | ${h.wrongMerges} |`;

export function renderJudgement(j: Judgement): string {
  const { value, low, high } = j.gain;
  const repos = byRepository(j.full).map(
    (r) => `| ${r.repo} | ${r.changes} | ${three(r.miss)} | ${r.wouldMerge} | ${r.wrongMerges} |`,
  );
  return [
    `**${j.verdict}**: ${j.why}.`,
    "",
    `${j.full.scored.length} graded changes. Each repository is judged by a model that never saw a change of it.`,
    "",
    `| Learns from | Miss (Brier, lower is better) | Orders right (AUC) | Would merge at ${RULE.mergeAt * 100}% | Wrong among them |`,
    "| --- | --- | --- | --- | --- |",
    row(j.baseline),
    row(j.full),
    "",
    `Everything misses by ${three(value)} less than size and tests (${three(low)} to ${three(high)}).`,
    "",
    "| Repository, worst first | Changes | Miss | Would merge | Wrong among them |",
    "| --- | --- | --- | --- | --- |",
    ...repos,
  ].join("\n");
}

const seal = (folder: string): string => join(folder, "final-word.md");

/** Judges on the final folders, and seals them. */
export function finalWord(jobs: readonly string[], final: readonly string[]): string {
  const used = final.find((f) => existsSync(seal(f)));
  if (used)
    throw new Error(`${used} gave its final word already: take tasks that nobody looked at`);
  const said = renderJudgement(judge(labelsIn(jobs), labelsIn(final)));
  for (const folder of final) writeFileSync(seal(folder), `${said}\n`);
  return said;
}

if (import.meta.main) {
  const options = { final: { type: "string", multiple: true } } as const;
  const { values, positionals: jobs } = parseArgs({ options, allowPositionals: true });
  const data = labelsIn(jobs);
  if (data.length === 0) {
    console.error(
      "Usage: train.ts <job folder…> [--final <job folder>]…   (they hold no graded change)",
    );
    process.exit(2);
  }
  console.log(values.final ? finalWord(jobs, values.final) : renderJudgement(judge(data)));
}

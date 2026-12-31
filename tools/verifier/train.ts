/**
 * Trains the verifier on graded changes and says whether it may be believed (ADR-0098). Costs nothing.
 *
 *   bun tools/verifier/train.ts <job folder…>
 */
import { type Hidden, type Judgement, judge, RULE } from "./judge-hidden";
import { labelsIn } from "./labels";

const three = (n: number): string => n.toFixed(3);

const row = (h: Hidden): string =>
  `| ${h.set} | ${three(h.brier)} | ${h.auc === null ? "unknown" : three(h.auc)} | ${h.wouldMerge} | ${h.wrongMerges} |`;

export function renderJudgement(j: Judgement, changes: number): string {
  const { value, low, high } = j.gain;
  return [
    `**${j.verdict}**: ${j.why}.`,
    "",
    `${changes} graded changes. Each repository is judged by a model that never saw a change of it.`,
    "",
    `| Learns from | Miss (Brier, lower is better) | Orders right (AUC) | Would merge at ${RULE.mergeAt * 100}% | Wrong among them |`,
    "| --- | --- | --- | --- | --- |",
    row(j.baseline),
    row(j.full),
    "",
    `Everything misses by ${three(value)} less than size and tests (${three(low)} to ${three(high)}).`,
  ].join("\n");
}

if (import.meta.main) {
  const data = labelsIn(process.argv.slice(2));
  if (data.length === 0) {
    console.error("Usage: train.ts <job folder…>   (they hold no graded change)");
    process.exit(2);
  }
  console.log(renderJudgement(judge(data), data.length));
}

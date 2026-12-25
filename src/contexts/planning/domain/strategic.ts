/** Rules of `shipwright strategic`: when a cycle may run, what it files, and how that ended (F1). */
import type { SplitIssue } from "./split";

/** Marks an issue that a strategic cycle filed. A person adds `shipwright` to have it built. */
export const STRATEGIC_LABEL = "strategic";
export const MAX_PROPOSALS = 3;
/** Nothing new is filed while this many are open: a person looks at those first. */
export const MAX_OPEN_STRATEGIC = 6;
const COOLDOWN_S = 4 * 60 * 60;

export interface Proposal {
  readonly title: string;
  /** The line or section of the strategy that it serves. */
  readonly strategy: string;
  readonly problem: string;
  readonly acceptance: readonly string[];
  /** Files of today that it changes. */
  readonly files: readonly string[];
}

export const isCoolingDown = (lastCycleS: number | null, nowS: number): boolean =>
  lastCycleS !== null && nowS - lastCycleS < COOLDOWN_S;

/** Why a proposal is not worth filing, or null. A model that names no real file has not looked. */
export function weakness(p: Proposal, repoFiles: ReadonlySet<string>): string | null {
  if (p.acceptance.length === 0) return "it does not say when it is done";
  if (!p.files.some((file) => repoFiles.has(file))) return "it names no file of this repository";
  return null;
}

export function renderProposal(p: Proposal): string {
  const criteria = p.acceptance.map((line) => `- [ ] ${line}`);
  const files = p.files.map((file) => `- \`${file}\``);
  return [
    p.problem,
    `**Strategy:** ${p.strategy}`,
    ["## Acceptance criteria", ...criteria].join("\n"),
    ["## Files", ...files].join("\n"),
    "Proposed by `shipwright strategic run`. Add the label `shipwright` to have it built.",
  ].join("\n\n");
}

export type Outcome = "shipped" | "dropped" | "open";
export const outcomeOf = (issue: Pick<SplitIssue, "open" | "completed">): Outcome => {
  if (issue.open) return "open";
  return issue.completed ? "shipped" : "dropped";
};
